"""Independent advice on a proposed delivery change. Only the FDE can revise scope."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from agent_engine.knowledge import grounding

MAX_TASKS = 8
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class Suggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: int = Field(strict=True, ge=0)
    reason: Text
    proposal: Text


class Impact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    summary: Text
    suggestions: list[Suggestion] = Field(max_length=MAX_TASKS)


async def analyze_impact(call, data, request, role):
    tasks = data["plan"]["tasks"]
    context = {
        "brief": data["brief"],
        "answers": data["answers"],
        "goal": data["plan"]["goal"],
        "tasks": [
            {"index": i, **task, "status": work["status"], "fixed_baseline": bool(work.get("scores"))}
            for i, (task, work) in enumerate(zip(tasks, data["work"], strict=True))
        ],
        "change_request": request,
        **grounding(data, request),
    }
    prompt = {
        "architecture": "交付架构师。评估依赖、数据与权限影响。proposal 给出可直接替换的完整实现路径。",
        "quality": "测试工程师。评估边界与回归风险。proposal 给出可直接替换的完整、可复现验收条件。",
    }[role]
    result = await call(
        prompt + "当前任务优先于旧访谈。仅列出有影响的现有任务，沿用输入的零基 index，每项至多一次，"
        "给出具体理由。无影响可返回空列表。超出本轮范围或需变更评测基准时在概述中说明，禁止宣称已执行。",
        context,
        Impact,
    )
    impact = Impact.model_validate(result)
    indices = {item.index for item in impact.suggestions}
    if len(indices) != len(impact.suggestions) or any(i >= len(tasks) for i in indices):
        raise ValueError("变更建议引用了重复或不存在的任务")
    return {role: impact.model_dump()}
