"""One human-directed transition per invocation. Only structured drafts leave the model."""

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
from typing import Annotated, Literal, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field, StringConstraints

from agent_engine.knowledge import Source, grounding, profile
from agent_engine.replay import Replay
from agent_engine.structured import structured_call

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class Brief(BaseModel):
    title: Title
    request: Text
    constraints: Text


class Interview(BaseModel):
    story: Text
    questions: list[Text] = Field(min_length=1, max_length=5)


class Task(BaseModel):
    title: Title
    implementation: Text
    acceptance: Text


class Plan(BaseModel):
    goal: Text
    tasks: list[Task] = Field(min_length=1, max_length=8)


class Draft(BaseModel):
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]


class Revision(BaseModel):
    code: Annotated[str, StringConstraints(min_length=1, max_length=8000)]
    tests: Annotated[str, StringConstraints(min_length=1, max_length=8000)]


class Action(BaseModel):
    version: int = Field(ge=0)
    action: Literal[
        "score",
        "upload",
        "remove",
        "discover",
        "plan",
        "confirm",
        "assist",
        "edit",
        "pass",
        "fail",
        "accept",
        "reopen",
    ]
    source: Source | None = None
    revision: Revision | None = None
    replay: Replay | None = None
    note: Text | None = None
    plan: Plan | None = None
    index: int | None = Field(default=None, ge=0)


class State(TypedDict):
    project: dict
    command: Action


class InvalidAction(Exception):
    pass


def require(condition, message):
    if not condition:
        raise InvalidAction(message)


def build_graph(call=structured_call):
    async def discover(state):
        data = state["project"]
        result = await call(
            "业务分析师。提炼一条用户故事，针对权限、输入、业务口径、成功指标提出关键澄清问题。",
            {"brief": data["brief"], **grounding(data, data["brief"]["request"])},
            Interview,
        )
        return {
            "project": {
                **data,
                "interview": Interview.model_validate(result).model_dump(),
                "stage": "clarify",
            }
        }

    async def plan(state):
        data = {**state["project"], "answers": state["command"].note}
        result = await call(
            "交付架构师。按客户答复规划一个最小可演示迭代。任务按依赖顺序排列，逐项写明实现路径和可复现的验收条件，覆盖异常及权限。",
            {
                **{key: data[key] for key in ("brief", "interview", "answers")},
                **grounding(data, data["answers"] + " " + data["brief"]["request"]),
            },
            Plan,
        )
        return {"project": {**data, "plan": Plan.model_validate(result).model_dump(), "stage": "review"}}

    async def draft(state, role, prompt):
        data = state["project"]
        i = state["command"].index
        context = {k: data[k] for k in ("brief", "answers", "plan")}
        context["current_task"] = data["plan"]["tasks"][i]
        context.update(grounding(data, " ".join(context["current_task"].values())))
        context["previous_draft"] = data["work"][i].get(role)
        context["last_replay"] = data["work"][i].get("scores", [None])[-1]
        context["feedback"] = [e for e in data["events"] if e["index"] == i and e["note"]][-3:]
        result = await call(prompt + " 只提供待验证草案，不得声称已经执行。", context, Draft)
        return {role: Draft.model_validate(result).content}

    async def develop(state):
        return await draft(
            state,
            "code",
            "开发工程师。仅为当前任务提供具体文件路径、最小代码示例和集成步骤，根据失败反馈修正。",
        )

    async def test_design(state):
        return await draft(
            state,
            "tests",
            "测试工程师。根据当前任务验收条件独立给出可运行测试代码、命令、边界输入和预期结果。",
        )

    def merge(state):
        data = deepcopy(state["project"])
        item = data["work"][state["command"].index]
        item.update(code=state["code"], tests=state["tests"])
        return {"project": data}

    class GraphState(State, total=False):
        code: str
        tests: str

    graph = StateGraph(GraphState)
    for node in (discover, plan, develop, test_design, merge):
        graph.add_node(node)
    graph.add_conditional_edges(
        START,
        lambda s: ["develop", "test_design"] if s["command"].action == "assist" else s["command"].action,
    )
    graph.add_edge(["develop", "test_design"], "merge")
    for node in ("discover", "plan", "merge"):
        graph.add_edge(node, END)
    return graph.compile()


workflow = build_graph()
ALLOWED = {
    "new": {"discover", "upload", "remove"},
    "clarify": {"plan"},
    "review": {"confirm", "plan"},
    "build": {"assist", "edit", "score", "pass", "fail", "reopen"},
    "verify": {"accept", "reopen"},
    "done": set(),
}


async def advance(data, cmd, graph=workflow):
    action = cmd.action
    require(action in ALLOWED[data["stage"]], "当前阶段不支持此操作")
    data = deepcopy(data)
    if action in {"plan", "pass", "fail", "accept", "reopen"}:
        require(cmd.note, "请填写答复、验证记录或验收意见")
    if action in {"assist", "edit", "score", "pass", "fail", "reopen"}:
        require(cmd.index is not None and cmd.index < len(data["work"]), "任务不存在")
        item = data["work"][cmd.index]
        require((item["status"] == "passed") == (action == "reopen"), "任务状态已改变")
    elif cmd.index is not None:
        raise InvalidAction("当前操作无需任务编号")

    if action in {"assist", "edit"} and item.get("code"):
        previous = {k: item[k] for k in ("code", "tests")}
        previous.update(origin=item.get("origin", "assist"), version=item.get("version", cmd.version))
        item["history"] = [*item.get("history", []), previous][-5:]
    if action == "score":
        require(cmd.replay, "请导入实测记录")
        baseline = {row.id: row.expected for row in cmd.replay.rows}
        require(item.setdefault("baseline", baseline) == baseline, "样例 ID 和预期结果须与首轮一致")
        result = cmd.replay.score(cmd.version + 1)
        item["scores"] = [*item.get("scores", []), result][-10:]
        item["status"] = "failed" if result["failed"] else "pending"
        item["needs_replay"] = False
    elif action == "edit":
        require(
            cmd.revision and cmd.revision.code.strip() and cmd.revision.tests.strip(), "请填写开发和测试草案"
        )
        require(
            (item.get("code"), item.get("tests")) != (cmd.revision.code, cmd.revision.tests), "草案没有改动"
        )
        item.update(cmd.revision.model_dump())
    elif action == "upload":
        require(cmd.source, "请选择资料")
        sources = data.setdefault("sources", [])
        require(len(sources) < 8, "每个项目最多 8 份资料")
        require(all(s["name"] != cmd.source.name for s in sources), "已有同名文件")
        try:
            sources.append(profile(cmd.source))
        except ValueError as exc:
            raise InvalidAction(str(exc)) from exc
    elif action == "remove":
        sources = data.get("sources", [])
        require(any(s["name"] == cmd.note for s in sources), "资料不存在")
        data["sources"] = [s for s in sources if s["name"] != cmd.note]
    elif action in {"discover", "plan", "assist"}:
        result = await asyncio.wait_for(graph.ainvoke({"project": data, "command": cmd}), timeout=85)
        data = result["project"]
    elif action == "confirm":
        require(cmd.plan, "请确认迭代范围")
        data["plan"] = cmd.plan.model_dump()
        data["work"] = [{"status": "pending"} for _ in cmd.plan.tasks]
        data["stage"] = "build"
    elif action == "accept":
        data["stage"] = "done"
    else:
        if action == "pass" and item.get("scores"):
            require(
                not item.get("needs_replay") and not item["scores"][-1]["failed"],
                "请先重新评测并通过全部样例",
            )
        item["status"] = "passed" if action == "pass" else "failed"
        data["stage"] = "verify" if all(t["status"] == "passed" for t in data["work"]) else "build"
    if action in {"assist", "edit"}:
        data["work"][cmd.index].update(origin=action, version=cmd.version + 1)
    if action in {"assist", "edit", "fail", "reopen"} and data["work"][cmd.index].get("scores"):
        data["work"][cmd.index]["needs_replay"] = True
    data["events"].append(
        {
            "action": action,
            "index": cmd.index,
            "note": cmd.source.name if action == "upload" else cmd.note,
            "at": datetime.now(timezone.utc).isoformat(),
        }
    )
    return data
