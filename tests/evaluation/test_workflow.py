import asyncio
import copy
from uuid import uuid4

import pytest
from pydantic import ValidationError

from agent_engine.evaluation.workflow import advance, apply_decision, markdown


def initial():
    return {
        "brief": {
            "title": "订单系统评估",
            "objective": "设计订单系统并支持故障恢复",
            "constraints": "两个月交付",
            "proposal": "",
        },
        "stage": "analysis",
        "artifacts": {},
        "feedback": "",
        "round": 1,
        "decisions": [],
        "history": [],
        "error": None,
        "previous": {},
    }


async def fake(role, context):
    return {
        "summary": f"{role} 结论",
        "findings": [{"severity": "high", "issue": "待验证", "recommendation": "补充测试"}],
    }


async def test_graph_full_flow_and_export():
    data = initial()
    for expected in ["design", "review", "report", "awaiting_decision"]:
        data.update(await advance(data, fake))
        assert data["stage"] == expected
    assert set(data["artifacts"]) == {"analysis", "design", "quality", "security", "report"}
    data = apply_decision(data, "approve", "由负责人确认")
    report = markdown(data)
    assert "由负责人确认" in report and data["stage"] == "approved"
    assert "[high] 待验证" in report and "订单系统评估" in report


async def test_review_is_parallel():
    arrived = set()
    both = asyncio.Event()

    async def reviewer(role, context):
        arrived.add(role)
        if len(arrived) == 2:
            both.set()
        await asyncio.wait_for(both.wait(), 1)
        return await fake(role, context)

    state = {**initial(), "stage": "review"}
    result = await advance(state, reviewer)
    assert arrived == {"quality", "security"} and result["stage"] == "report"


async def test_invalid_output_and_timeout_do_not_mutate_input():
    state = initial()
    before = copy.deepcopy(state)

    async def invalid(*args):
        return {"summary": "", "findings": []}

    with pytest.raises(ValidationError):
        await advance(state, invalid)
    assert state == before

    async def slow(*args):
        await asyncio.sleep(1)

    with pytest.raises(TimeoutError):
        await advance(state, slow, timeout=0.01)
    assert state == before


def test_decision_boundaries():
    with pytest.raises(ValueError):
        apply_decision(initial(), "approve", "")
    state = {**initial(), "stage": "awaiting_decision", "artifacts": {"analysis": {"summary": "需求"}}}
    with pytest.raises(ValueError):
        apply_decision(state, "revise", "  ")
    revised = apply_decision(state, "revise", "降低成本")
    assert revised["round"] == 2 and revised["stage"] == "design" and revised["feedback"] == "降低成本"
    assert state["round"] == 1
    assert revised["previous"] == state["artifacts"]
    with pytest.raises(ValueError):
        apply_decision({**state, "round": 3}, "revise", "修改")
    assert apply_decision(state, "reject", "")["stage"] == "rejected"


@pytest.fixture
async def api():
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from backend.deps import get_db, require_user
    from backend.models.base import Base
    from backend.models.evaluation import Evaluation
    from backend.models.user import User
    from backend.services.evaluation.router import router

    engine = create_async_engine("sqlite+aiosqlite://")
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: Base.metadata.create_all(sync, tables=[User.__table__, Evaluation.__table__])
        )
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    owner = uuid4()
    async with sessions() as db:
        db.add(User(id=owner, username="owner", password_hash="test"))
        await db.commit()

    async def database():
        async with sessions() as db:
            yield db

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = database
    app.dependency_overrides[require_user] = lambda: str(owner)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client, app
    await engine.dispose()


async def test_api_persistence_conflicts_failure_and_owner_isolation(api, monkeypatch):
    import importlib

    module = importlib.import_module("backend.services.evaluation.router")
    from backend.deps import require_user

    client, app = api
    result = await client.post("/api/v1/evaluations", json=initial()["brief"])
    assert result.status_code == 200
    item = result.json()["data"]
    path = "/api/v1/evaluations/" + item["id"]

    async def broken(state):
        raise RuntimeError("secret upstream detail")

    monkeypatch.setattr(module, "advance", broken)
    failed = (await client.post(path + "/advance", json={"version": 0})).json()["data"]
    assert failed["stage"] == "analysis" and failed["error"] and failed["version"] == 1
    assert "secret" not in str(failed)
    assert (await client.post(path + "/advance", json={"version": 0})).status_code == 409
    assert (
        await client.post(path + "/decision", json={"version": 1, "action": "approve"})
    ).status_code == 409

    async def success(state):
        return await advance(state, fake)

    monkeypatch.setattr(module, "advance", success)
    for version in range(1, 5):
        response = await client.post(path + "/advance", json={"version": version})
        assert response.status_code == 200
    saved = (await client.get(path)).json()["data"]
    assert saved["stage"] == "awaiting_decision" and len(saved["history"]) == 5
    approved = await client.post(path + "/decision", json={"version": 5, "action": "approve", "note": "确认"})
    assert approved.json()["data"]["stage"] == "approved"
    assert (await client.post(path + "/advance", json={"version": 6})).status_code == 409
    assert "确认" in (await client.get(path + "/export")).text
    app.dependency_overrides[require_user] = lambda: str(uuid4())
    for suffix in ["", "/export"]:
        assert (await client.get(path + suffix)).status_code == 404
    for suffix, body in [("/advance", {"version": 6}), ("/decision", {"version": 6, "action": "reject"})]:
        assert (await client.post(path + suffix, json=body)).status_code == 404
    assert (await client.get("/api/v1/evaluations")).json()["data"] == []
    app.dependency_overrides.pop(require_user)
    assert (await client.get(path)).status_code == 401
