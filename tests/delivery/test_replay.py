import pytest
from pydantic import ValidationError

from agent_engine.delivery import Action, InvalidAction, advance
from agent_engine.replay import Replay

ROWS = [{"id": str(i), "expected": "ok", "actual": "ok", "latency_ms": i, "tokens": 2} for i in range(1, 21)]


def test_exact_match_metrics():
    report = Replay(rows=ROWS).score(1)
    assert report == {"p95": 19, "tokens": 40, "passed": 20, "total": 20, "failed": [], "version": 1}


@pytest.mark.parametrize(
    "rows", [[], ROWS * 2, [{**ROWS[0], "latency_ms": -1}], [{**ROWS[0], "actual": False}]]
)
def test_invalid(rows):
    with pytest.raises(ValidationError):
        Replay(rows=rows)


async def test_replay_gate():
    state = {"stage": "build", "work": [{"status": "pending"}], "events": []}

    async def step(action, **kw):
        nonlocal state
        state = await advance(state, Action(action=action, version=len(state["events"]), index=0, **kw))

    await step("score", replay={"rows": [{**ROWS[0], "actual": "bad"}, *ROWS[1:]]})
    assert state["work"][0]["scores"][-1]["failed"] == ["1"]
    assert "bad" not in str(state)
    with pytest.raises(InvalidAction):
        await step("pass", note="跳过")
    with pytest.raises(InvalidAction):
        await step("score", replay={"rows": ROWS[1:]})
    await step("score", replay={"rows": ROWS[::-1]})
    await step("edit", revision={"code": "a", "tests": "b"})
    with pytest.raises(InvalidAction):
        await step("pass", note="过期")
    await step("score", replay={"rows": ROWS})
    await step("pass", note="通过")
    assert state["stage"] == "verify"
