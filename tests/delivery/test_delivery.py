"""Use real HTTP routes, SQL snapshots and graph with deterministic model responses."""

import asyncio
import io
import json
import os
from functools import partial
from uuid import UUID, uuid4
from zipfile import ZipFile

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from agent_engine.delivery import Interview, Plan, advance, build_graph
from backend.models.delivery import DeliveryProject, ToolRun
from backend.models.user import User
from backend.services import delivery

BRIEF = {"title": "查询", "request": "查库存", "constraints": "只读"}
PLAN = {"goal": "只读查询", "tasks": [{"title": "库存", "implementation": "视图", "acceptance": "返回数量"}]}


async def fake(prompt, context, schema):
    if schema is Interview:
        return {"story": "销售查询", "questions": ["是否只读？"]}
    if schema is Plan:
        assert context["answers"] == "只读"
        return PLAN
    if context["feedback"]:
        assert context["feedback"][-1]["note"] == "缺货"
        assert context["previous_draft"] == prompt[:2]
        return {"content": "已更新草案"}
    return {"content": prompt[:2]}


@pytest.fixture
async def api(monkeypatch):
    app = FastAPI()
    app.include_router(delivery.router)
    app.dependency_overrides[delivery.require_user] = lambda: owner
    owner = str(uuid4())
    url = os.getenv("MADF_SPRINT_TEST_URL", "sqlite+aiosqlite://")
    engine = create_async_engine(url)
    async with engine.begin() as conn:
        if engine.dialect.name == "sqlite":
            await conn.run_sync(DeliveryProject.__table__.create)
            await conn.run_sync(ToolRun.__table__.create)
        else:
            assert engine.url.database == "madf_sprint_test"
            await conn.execute(
                User.__table__.insert().values(id=UUID(owner), username=owner, password_hash="disabled")
            )
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def database():
        async with sessions() as session:
            yield session

    app.dependency_overrides[delivery.get_db] = database
    monkeypatch.setattr(delivery, "advance", partial(advance, graph=build_graph(fake)))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test/api/v1/") as client:
        result = await client.post("delivery", json=BRIEF)
        assert result.status_code == 200, result.text
        yield client, "delivery/" + result.json()["data"]["id"], app
    await engine.dispose()


async def test_sprint(api):
    client, path, _ = api
    version = 0

    async def step(action, expected=200, **kwargs):
        nonlocal version
        r = await client.post(path + "/actions", json={"action": action, "version": version, **kwargs})
        assert r.status_code == expected, r.text
        if expected == 200:
            version += 1
            assert r.json()["data"]["version"] == version
            return r.json()["data"]

    await step("accept", 409, note="跳过")
    assert (await client.get(path + "/bundle")).status_code == 409
    assert (await client.post(path + "/next", json=BRIEF)).status_code == 409
    await step("discover")
    await step("plan", 409)
    await step("plan", note="只读")
    await step("confirm", 422, plan={"goal": " ", "tasks": []})
    await step("confirm", plan=PLAN)
    await step("assist", 409, index=1)
    r = await step("assist", index=0)
    assert r["work"] == [
        {"status": "pending", "code": "开发", "tests": "测试", "origin": "assist", "version": 4}
    ]
    await step("pass", 409, index=0)
    await step("fail", index=0, note="缺货")
    revised = await step("assist", index=0)
    assert revised["work"][0]["code"] == "已更新草案"
    assert revised["work"][0]["status"] == "failed"
    await step("accept", 409, note="提前交付")
    await step("pass", index=0, note="修复")
    await step("reopen", index=0, note="回归")
    await step("pass", index=0, note="回归通过")
    await step("accept", note="客户确认")
    await step("reopen", 409, index=0, note="已归档")
    snapshot = (await client.get(path)).json()["data"]
    assert snapshot["stage"] == "done"
    assert len(snapshot["events"]) == version
    assert (await client.get("delivery")).json()["data"][0]["stage"] == "done"
    with ZipFile(io.BytesIO((await client.get(path + "/bundle")).content)) as package:
        assert package.read("tasks/01/code.txt").decode() == "已更新草案"
        assert json.loads(package.read("decisions.json"))[-1]["note"] == "客户确认"
        assert "sources" not in json.loads(package.read("manifest.json"))
    next_id = (await client.post(path + "/next", json=BRIEF)).json()["data"]["id"]
    assert (await client.post(path + "/next", json=BRIEF)).status_code == 409
    child = (await client.get("delivery/" + next_id)).json()["data"]
    assert child["iteration"] == 2 and child["previous_id"] == snapshot["id"]
    assert not child["events"] and "work" not in child
    parent = (await client.get(path)).json()["data"]
    assert parent.pop("next_id") == next_id and parent == snapshot


async def test_isolation_version_and_retry(api, monkeypatch):
    client, path, app = api
    url = path + "/actions"
    cmd = {"version": 0, "action": "discover"}

    async def invalid(*args):
        return {}

    with monkeypatch.context() as m:
        m.setattr(delivery, "advance", partial(advance, graph=build_graph(invalid)))
        assert (await client.post(url, json=cmd)).status_code == 502
    assert (await client.post(url, json=cmd)).status_code == 200
    assert (await client.post(url, json=cmd)).status_code == 409
    app.dependency_overrides[delivery.require_user] = lambda: str(uuid4())
    assert (await client.get("delivery")).json()["data"] == []
    assert (await client.get(path)).status_code == 404
    assert (await client.get(path + "/bundle")).status_code == 404
    assert (await client.post(path + "/next", json=BRIEF)).status_code == 404
    assert (await client.post(url, json=cmd)).status_code == 404


async def test_knowledge_isolation(api):
    client, path, app = api
    upload = {
        "action": "upload",
        "source": {"name": "schema.sql", "text": "CREATE TABLE orders (id int)"},
        "version": 0,
    }
    assert (await client.post(path + "/actions", json=upload)).status_code == 200
    upload["version"] = 1
    assert (await client.post(path + "/actions", json=upload)).status_code == 409
    search = path + "/search?q=orders"
    assert (await client.get(search)).json()["data"][0]["ref"] == "schema.sql#1"
    assert (
        await client.post(path + "/actions", json={"action": "discover", "version": 1})
    ).status_code == 200
    upload.update(version=2, action="remove", note="schema.sql")
    assert (await client.post(path + "/actions", json=upload)).status_code == 409
    app.dependency_overrides[delivery.require_user] = lambda: str(uuid4())
    assert (await client.get(search)).status_code == 404


async def test_tool_scope(api):
    client, path, app = api
    url = path + "/tools"
    for request in (
        {"name": "sql"},
        {"name": "source_catalog", "project_id": "other"},
        {"name": "search_sources", "query": "x" * 201},
    ):
        assert (await client.post(url, json=request)).status_code == 422
    for name in ("source_catalog", "acceptance_matrix", "search_sources"):
        response = await client.post(url, json={"name": name, "query": "sensitive"})
        assert response.json()["data"] == []
    logs = (await client.get(path + "/tool-runs")).json()["data"]
    assert len(logs) == 3
    assert "sensitive" not in str(logs)
    assert (await client.get(path)).json()["data"]["version"] == 0
    app.dependency_overrides[delivery.require_user] = lambda: str(uuid4())
    assert (await client.post(url, json={"name": "source_catalog"})).status_code == 404
    assert (await client.get(path + "/tool-runs")).status_code == 404


async def test_edits_and_history():
    from agent_engine.delivery import Action, InvalidAction

    data = {"stage": "build", "events": [], "work": [{"status": "pending"}, {"status": "passed"}]}
    for i in range(7):
        cmd = Action(action="edit", version=i, index=0, revision={"code": str(i), "tests": "assert True"})
        data = await advance(data, cmd)
    item = data["work"][0]
    assert item["code"] == "6"
    assert [h["version"] for h in item["history"]] == [2, 3, 4, 5, 6]
    with pytest.raises(InvalidAction):
        await advance(data, cmd.model_copy(update={"index": 1}))
    with pytest.raises(InvalidAction):
        await advance(data, cmd)


@pytest.fixture
async def change_step(api):
    client, path, _ = api
    version = 0

    async def step(action, expected=200, **fields):
        nonlocal version
        body = {"action": action, "version": version, **fields}
        response = await client.post(path + "/actions", json=body)
        assert response.status_code == expected, response.text
        if expected == 200:
            version += 1
            data = response.json()["data"]
            assert data["version"] == version
            return data

    await step("propose_change", 409, note="计划尚未确认")
    await step("discover")
    await step("plan", note="只读")
    extra = {"title": "导出", "implementation": "CSV", "acceptance": "含表头"}
    await step("confirm", plan={**PLAN, "tasks": [*PLAN["tasks"], extra]})
    return step


async def test_change_reopens_only_affected_work_and_exports_decision(api, change_step):
    client, path, _ = api
    step = change_step
    row = {"id": "empty", "expected": "0", "actual": "0", "latency_ms": 20, "tokens": 2}
    await step("assist", index=0)
    await step("edit", index=0, revision={"code": "查询视图", "tests": "验证零库存"})
    await step("score", index=0, replay={"rows": [row]})
    await step("pass", index=0, note="库存通过")
    before = await step("pass", index=1, note="导出通过")
    assert before["stage"] == "verify"
    await step("propose_change", 409)
    pending = await step("propose_change", note="按仓过滤")
    assert pending["pending_change"]["request"] == "按仓过滤"
    assert pending["pending_change"]["version"] == pending["version"]
    assert pending["work"] == before["work"] and pending["plan"] == before["plan"]
    await step("accept", 409, note="试图跳过审批")
    await step("reopen", 409, index=1, note="审批中")
    await step("propose_change", 409, note="覆盖申请")
    update = {"index": 0, "implementation": "按仓查询", "acceptance": "仅返回本仓数量"}
    unchanged = {"index": 0, "implementation": "视图", "acceptance": "返回数量"}
    await step("approve_change", 409, updates=[update])
    await step("reject_change", 409, note="不能在驳回时修改范围", updates=[update])
    await step("approve_change", 422, updates=[], note="空变更")
    for invalid in ({**update, "index": 2}, update):
        await step("approve_change", 409, updates=[update, invalid], note="无效批次")
    await step("approve_change", 409, updates=[unchanged], note="无变化")
    approved = await step("approve_change", note="客户确认", updates=[update])
    assert "pending_change" not in approved and approved["stage"] == "build"
    assert approved["work"][0] == {**before["work"][0], "status": "pending", "needs_replay": True}
    assert approved["work"][1] == before["work"][1]
    assert approved["plan"]["tasks"][1] == before["plan"]["tasks"][1]
    assert approved["plan"]["tasks"][0] == {
        "title": "库存",
        "implementation": "按仓查询",
        "acceptance": "仅返回本仓数量",
    }
    await step("accept", 409, note="旧结论")
    await step("pass", 409, index=0, note="未重测")
    await step("score", 409, index=0, replay={"rows": [{**row, "expected": "1"}]})
    await step("score", index=0, replay={"rows": [row]})
    await step("accept", 409, note="未人工复核")
    await step("pass", index=0, note="按仓查询通过")
    await step("accept", note="复验完成")
    await step("propose_change", 409, note="已归档")
    with ZipFile(io.BytesIO((await client.get(path + "/bundle")).content)) as package:
        (decision,) = json.loads(package.read("changes.json"))
        assert decision["decision"] == "approved" and decision["request"] == "按仓过滤"
        assert decision["note"] == "客户确认" and decision["version"] == approved["version"]
        (diff,) = decision["updates"]
        assert diff["index"] == 0 and diff["before"]["acceptance"] == "返回数量"
        assert diff["after"]["acceptance"] == "仅返回本仓数量"


async def test_parallel_change_analysis_and_rejection(api, change_step, monkeypatch):
    _, _, app = api
    step = change_step
    barrier = asyncio.Barrier(2)
    suggestion = {"index": 1, "reason": "导出格式限制", "proposal": "增加格式选择"}

    async def analyze(prompt, context, schema):
        await asyncio.wait_for(barrier.wait(), timeout=3)
        assert context["change_request"] == "新增 XLSX"
        assert [(t["index"], t["status"]) for t in context["tasks"]] == [(0, "passed"), (1, "pending")]
        if prompt.startswith("交付架构师"):
            return {"summary": "导出受影响", "suggestions": [suggestion]}
        assert prompt.startswith("测试工程师")
        return {"summary": "无需变更", "suggestions": []}

    monkeypatch.setattr(delivery, "advance", partial(advance, graph=build_graph(analyze)))
    before = await step("pass", index=0, note="库存核对完成")
    pending = await step("analyze_change", note="新增 XLSX")
    proposal = pending["pending_change"]
    assert proposal["architecture"]["suggestions"] == [suggestion]
    assert proposal["quality"]["suggestions"] == []
    await step("pass", 409, index=1, note="审批中")
    await step("reject_change", 409, note="过期决定", version=before["version"])
    await step("reject_change", 409)
    with monkeypatch.context() as other:
        other.setitem(app.dependency_overrides, delivery.require_user, lambda: str(uuid4()))
        await step("reject_change", 404, note="越权")
    rejected = await step("reject_change", note="延期")
    assert "pending_change" not in rejected and rejected["stage"] == before["stage"]
    assert rejected["plan"] == before["plan"] and rejected["work"] == before["work"]
    assert rejected["changes"][-1]["decision"] == "rejected"
    assert rejected["changes"][-1]["updates"] == []
    await step("pass", index=1, note="按原计划验证")


@pytest.mark.parametrize("indices", [[2], [1, 1], None], ids=["out-of-range", "duplicate", "model-error"])
async def test_failed_change_analysis_preserves_snapshot(api, change_step, monkeypatch, indices):
    client, path, _ = api

    async def analyze(prompt, context, schema):
        if prompt.startswith("交付架构师"):
            return {"summary": "分析完成", "suggestions": []}
        if indices is None:
            raise RuntimeError("模型不可用")
        suggestions = [{"index": i, "reason": "格式", "proposal": "兼容 CSV"} for i in indices]
        return {"summary": "需要调整", "suggestions": suggestions}

    monkeypatch.setattr(delivery, "advance", partial(advance, graph=build_graph(analyze)))
    before = (await client.get(path)).json()["data"]
    await change_step("analyze_change", 502, note="新增 XLSX")
    assert (await client.get(path)).json()["data"] == before
    await change_step("propose_change", note="改用人工评估")


async def test_slow_change_analysis_cannot_overwrite_newer_proposal(api, change_step, monkeypatch):
    client, path, _ = api
    started, release = asyncio.Event(), asyncio.Event()

    async def analyze(prompt, context, schema):
        started.set()
        await release.wait()
        return {"summary": "无需变更", "suggestions": []}

    monkeypatch.setattr(delivery, "advance", partial(advance, graph=build_graph(analyze)))
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(change_step("analyze_change", 409, note="较早的请求"))
        await asyncio.wait_for(started.wait(), timeout=3)
        pending = await change_step("propose_change", note="人工提交")
        release.set()
    assert (await client.get(path)).json()["data"] == pending


async def test_manual_delivery_and_minimal_project_summary(api, monkeypatch):
    client, path, _ = api

    async def no_model(*args):
        pytest.fail("manual flow attempted to call a model")

    monkeypatch.setattr(delivery, "advance", partial(advance, graph=build_graph(no_model)))

    async def step(action, status=200, **fields):
        project = (await client.get(path)).json()["data"]
        payload = {"action": action, "version": project["version"], **fields}
        r = await client.post(path + "/actions", json=payload)
        assert r.status_code == status, r.text
        if status != 200:
            assert (await client.get(path)).json()["data"] == project
        else:
            return r.json()["data"]

    async def summary():
        (row,) = (await client.get("delivery")).json()["data"]
        assert set(row) == {"id", "title", "stage", "iteration", "updated_at", "pending_change", "progress"}
        assert row["iteration"] == 1
        return row

    assert (await summary())["progress"]["total"] == 0
    await step("record_plan", 409, note="跳过访谈", plan=PLAN)
    await step("record_interview", 422, interview={"story": "查库存", "questions": [" "]})
    interview = {"story": "销售确认可用数量", "questions": ["数据范围？", "能否写入？"]}
    assert (await step("record_interview", interview=interview))["stage"] == "clarify"
    await step("record_plan", 409, plan=PLAN)
    await step("record_plan", 409, note="全仓只读")
    await step("confirm", 409, plan=PLAN)
    plan = {**PLAN, "tasks": [dict(PLAN["tasks"][0], title=f"仓库 {i}") for i in range(8)]}
    review = await step("record_plan", note="全仓只读", plan=plan)
    assert review["stage"] == "review" and review["interview"] == interview
    assert review["answers"] == "全仓只读" and "work" not in review
    locked = await step("confirm", plan=plan, note="客户更正为八个仓库只读")
    assert locked["answers"] == "客户更正为八个仓库只读"
    await step("record_plan", 409, note="覆盖", plan=PLAN)
    await step("pass", index=0, note="已复核")
    row = {"id": "row", "expected": "5", "actual": "5", "latency_ms": 3, "tokens": 1}
    await step("score", index=7, replay={"rows": [row]})
    await step("fail", index=7, note="仓库条件缺失")
    await step("propose_change", note="补充仓库范围")
    pending = await summary()
    assert pending["pending_change"] is True
    assert pending["progress"] == {"total": 8, "passed": 1, "failed": 1, "replay_due": 1}
    await step("reject_change", note="按原要求修复")
    await step("edit", index=7, revision={"code": "按仓库过滤", "tests": "验证库存"})
    await step("score", index=7, replay={"rows": [row]})
    for i in range(1, 8):
        await step("pass", index=i, note="通过")
    ready = await summary()
    assert ready["pending_change"] is False and ready["stage"] == "verify"
    assert ready["progress"] == {"total": 8, "passed": 8, "failed": 0, "replay_due": 0}
    await step("accept", note="确认交付")
    await step("record_interview", 409, interview=interview)
    child_id = (await client.post(path + "/next", json=BRIEF)).json()["data"]["id"]
    rows = (await client.get("delivery")).json()["data"]
    assert {r["id"]: r["iteration"] for r in rows} == {child_id: 2, path.split("/")[-1]: 1}


async def test_draft_context_only_carries_approved_changes_for_current_task(api, change_step, monkeypatch):
    contexts = []

    async def draft(prompt, context, schema):
        contexts.append(context)
        return {"content": "修订草案"}

    monkeypatch.setattr(delivery, "advance", partial(advance, graph=build_graph(draft)))
    await change_step("propose_change", note="取消导出")
    await change_step("reject_change", note="保留")
    await change_step("propose_change", note="按仓过滤")
    update = {"index": 0, "implementation": "按仓查询", "acceptance": "仅返回本仓数量"}
    await change_step("approve_change", note="客户同意", updates=[update])
    await change_step("assist", index=0)
    await change_step("assist", index=1)
    assert len(contexts) == 4
    for ctx in contexts[:2]:
        assert ctx["current_task"]["acceptance"] == "仅返回本仓数量"
        assert ctx["approved_changes"] == [{"request": "按仓过滤", "decision": "客户同意"}]
    assert all(not ctx["approved_changes"] for ctx in contexts[2:])
