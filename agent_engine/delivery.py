"""One human-directed transition per invocation. Only structured drafts leave the model."""

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
from typing import Annotated, Literal, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from agent_engine.impact import MAX_TASKS, Text, analyze_impact
from agent_engine.knowledge import Source, grounding, profile
from agent_engine.replay import Replay
from agent_engine.structured import structured_call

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
    tasks: list[Task] = Field(min_length=1, max_length=MAX_TASKS)


class ChangeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: int = Field(strict=True, ge=0)
    implementation: Text
    acceptance: Text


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
        "record_interview",
        "plan",
        "record_plan",
        "confirm",
        "assist",
        "edit",
        "pass",
        "fail",
        "accept",
        "reopen",
        "analyze_change",
        "propose_change",
        "approve_change",
        "reject_change",
    ]
    updates: list[ChangeUpdate] | None = Field(default=None, min_length=1, max_length=MAX_TASKS)
    source: Source | None = None
    revision: Revision | None = None
    replay: Replay | None = None
    note: Text | None = None
    interview: Interview | None = None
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
        context["approved_changes"] = [
            {"request": change["request"], "decision": change["note"]}
            for change in data.get("changes", [])
            if any(update["index"] == i for update in change["updates"])
        ][-3:]
        result = await call(
            prompt
            + " 以当前已确认的任务和验收条件为准，旧访谈、旧草案和历史记录仅供参考。只提供待验证草案，不得声称已经执行。",
            context,
            Draft,
        )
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

    async def architecture(state):
        return await analyze_impact(call, state["project"], state["command"].note, "architecture")

    async def quality(state):
        return await analyze_impact(call, state["project"], state["command"].note, "quality")

    def route(state):
        action = state["command"].action
        if action == "assist":
            return ["develop", "test_design"]
        if action == "analyze_change":
            return ["architecture", "quality"]
        return action

    class GraphState(State, total=False):
        code: str
        tests: str
        architecture: dict
        quality: dict

    graph = StateGraph(GraphState)
    for node in (discover, plan, develop, test_design, merge, architecture, quality):
        graph.add_node(node)
    graph.add_conditional_edges(START, route)
    graph.add_edge(["develop", "test_design"], "merge")
    for node in ("discover", "plan", "merge", "architecture", "quality"):
        graph.add_edge(node, END)
    return graph.compile()


workflow = build_graph()
PROPOSALS = {"propose_change", "analyze_change"}
DECISIONS = {"approve_change", "reject_change"}
ALLOWED = {
    "new": {"discover", "record_interview", "upload", "remove"},
    "clarify": {"plan", "record_plan"},
    "review": {"confirm", "plan"},
    "build": {"assist", "edit", "score", "pass", "fail", "reopen"} | PROPOSALS,
    "verify": {"accept", "reopen"} | PROPOSALS,
    "done": set(),
}


def decide_change(data, cmd, at):
    proposal = data.pop("pending_change")
    approved = cmd.action == "approve_change"
    updates = []
    if approved:
        require(cmd.updates, "请选择受影响任务")
        seen = set()
        for update in cmd.updates:
            i = update.index
            require(i < len(data["work"]) and i not in seen, "任务不存在或重复")
            seen.add(i)
            task = data["plan"]["tasks"][i]
            after = update.model_dump(exclude={"index"})
            before = {key: task[key] for key in after}
            require(before != after, "受影响任务的实现路径或验收条件必须有改动")
            updates.append({"index": i, "before": before, "after": after})
            task.update(after)
            item = data["work"][i]
            item["status"] = "pending"
            if item.get("scores"):
                item["needs_replay"] = True
        data["stage"] = "build"
    data.setdefault("changes", []).append(
        {
            "request": proposal["request"],
            "proposal_version": proposal["version"],
            "version": cmd.version + 1,
            "decision": "approved" if approved else "rejected",
            "note": cmd.note,
            "updates": updates,
            "at": at,
        }
    )


async def advance(data, cmd, graph=workflow):
    action = cmd.action
    allowed = ALLOWED[data["stage"]]
    if data.get("pending_change") and data["stage"] in {"build", "verify"}:
        require(action in DECISIONS, "请先批准或驳回待评审变更")
    else:
        require(action in allowed, "当前阶段不支持此操作")
    require(action == "approve_change" or cmd.updates is None, "只有批准变更时可修改任务")
    data = deepcopy(data)
    if action in PROPOSALS | DECISIONS:
        require(cmd.note, "请填写变更要求或决策意见")
    if action in {"plan", "record_plan", "pass", "fail", "accept", "reopen"}:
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
    at = datetime.now(timezone.utc).isoformat()
    if action in PROPOSALS:
        advice = {role: {"summary": "", "suggestions": []} for role in ("architecture", "quality")}
        if action == "analyze_change":
            result = await asyncio.wait_for(graph.ainvoke({"project": data, "command": cmd}), timeout=85)
            advice = {role: result[role] for role in advice}
        data["pending_change"] = {"request": cmd.note, "version": cmd.version + 1, **advice}
    elif action in DECISIONS:
        decide_change(data, cmd, at)
    elif action == "score":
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
    elif action == "record_interview":
        require(cmd.interview, "请填写用户故事和访谈问题")
        data.update(interview=cmd.interview.model_dump(), stage="clarify")
    elif action == "record_plan":
        require(cmd.plan, "请填写迭代目标和任务")
        data.update(answers=cmd.note, plan=cmd.plan.model_dump(), stage="review")
    elif action in {"discover", "plan", "assist"}:
        result = await asyncio.wait_for(graph.ainvoke({"project": data, "command": cmd}), timeout=85)
        data = result["project"]
    elif action == "confirm":
        require(cmd.plan, "请确认迭代范围")
        if cmd.note:
            data["answers"] = cmd.note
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
            "at": at,
        }
    )
    return data
