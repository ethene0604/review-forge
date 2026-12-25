"""Use real HTTP routes, SQL snapshots and graph with deterministic model responses."""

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
