"""One durable business stage per invocation; persistence is owned by the service."""

import asyncio
import json
from datetime import datetime, timezone
from typing import Literal, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field

from agent_engine.structured import structured_call


class Finding(BaseModel):
    severity: Literal["high", "medium", "low"]
    issue: str = Field(min_length=1, max_length=1500)
    recommendation: str = Field(min_length=1, max_length=1500)


class Artifact(BaseModel):
    summary: str = Field(min_length=1, max_length=12000)
    findings: list[Finding] = Field(default_factory=list, max_length=20)


class State(TypedDict):
    stage: str
    brief: dict
    artifacts: dict
    feedback: str
    previous: dict


ROLES = {
    "analysis": "产品分析师：明确目标、范围、验收标准、缺失信息和假设。",
    "design": "企业架构师：给出候选方案、取舍、数据流、部署方式与实施步骤。回应修改意见。",
    "quality": "质量评审员：独立检查可测试性、性能、可靠性、边界条件与交付风险。",
    "security": "安全评审员：独立检查认证授权、数据隔离、隐私和外部依赖风险。",
    "report": "评估协调者：汇总取舍与分歧、阻塞问题、实施计划和待人工决策事项。不得掩盖高风险。",
}


async def model_call(role: str, context: dict) -> dict:
    return await structured_call(ROLES[role], context, Artifact)


def build_graph(call=model_call):
    async def produce(state, roles, next_stage):
        context = {"brief": state["brief"], "artifacts": state["artifacts"], "feedback": state["feedback"]}
        if "design" in roles:
            context["previous_revision"] = state.get("previous", {})
        results = await asyncio.gather(*(call(role, context) for role in roles))
        validated = {
            role: Artifact.model_validate(result).model_dump()
            for role, result in zip(roles, results, strict=True)
        }
        return {"artifacts": {**state["artifacts"], **validated}, "stage": next_stage}

    async def analysis(state: State):
        return await produce(state, ["analysis"], "design")

    async def design(state: State):
        return await produce(state, ["design"], "review")

    async def review(state: State):
        return await produce(state, ["quality", "security"], "report")

    async def report(state: State):
        return await produce(state, ["report"], "awaiting_decision")

    graph = StateGraph(State)
    for name, node in [("analysis", analysis), ("design", design), ("review", review), ("report", report)]:
        graph.add_node(name, node)
        graph.add_edge(name, END)
    graph.add_conditional_edges(
        START, lambda state: state["stage"], {key: key for key in ["analysis", "design", "review", "report"]}
    )
    return graph.compile()


async def advance(state: State, call=model_call, timeout=90):
    return await asyncio.wait_for(build_graph(call).ainvoke(state), timeout=timeout)


def apply_decision(data: dict, action: str, note: str) -> dict:
    if data["stage"] != "awaiting_decision":
        raise ValueError("仅待确认的评估可提交决策")
    if action not in {"approve", "reject", "revise"}:
        raise ValueError("无效决策")
    if action == "revise" and (not note.strip() or data["round"] >= 3):
        raise ValueError("修改需要填写意见，且最多三个方案版本")
    updated = {
        **data,
        "decisions": [
            *data["decisions"],
            {
                "action": action,
                "note": note,
                "round": data["round"],
                "at": datetime.now(timezone.utc).isoformat(),
            },
        ],
    }
    if action == "revise":
        updated.update(
            stage="design",
            round=data["round"] + 1,
            feedback=note,
            previous=data["artifacts"],
            artifacts={"analysis": data["artifacts"]["analysis"]},
        )
    else:
        updated["stage"] = "approved" if action == "approve" else "rejected"
    return updated


def markdown(data: dict) -> str:
    lines = [f"# {data['brief']['title']}", "", f"状态：{data['stage']} · 方案版本：{data['round']}", ""]
    for key, value in data["brief"].items():
        lines += [f"## {key}", "", value, ""]
    for entry in data["history"]:
        lines += [
            f"## 版本 {entry['round']} · {entry['stage']}",
            "",
            json.dumps(entry, ensure_ascii=False, indent=2),
            "",
        ]
    for role, artifact in data["artifacts"].items():
        lines += [f"## {role}", "", artifact["summary"], ""]
        for finding in artifact["findings"]:
            lines += [f"- [{finding['severity']}] {finding['issue']}；建议：{finding['recommendation']}"]
    lines += ["", "## 人工决策", "", json.dumps(data["decisions"], ensure_ascii=False, indent=2)]
    return "\n".join(lines)
