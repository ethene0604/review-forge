"""Agent construction must not fail on Windows redirected GBK stdout."""
import io
import sys

import pytest

from agent_engine.skill_gen.agent import create_nvwa_agent


@pytest.mark.parametrize("search_key", ["", "test-search-key"])
def test_create_agent_with_strict_gbk_stdout(monkeypatch, tmp_path, search_key):
    monkeypatch.setenv("TAVILY_API_KEY", search_key)
    monkeypatch.delenv("LANGSMITH_API_KEY", raising=False)
    output = io.BytesIO()
    stream = io.TextIOWrapper(output, encoding="gbk", errors="strict")
    with monkeypatch.context() as patch:
        patch.setattr(sys, "stdout", stream)
        agent = create_nvwa_agent(
            model="test-model", api_key="test-key", base_url="http://localhost:9999/v1",
            root_dir=str(tmp_path), enable_langsmith=True,
        )
        stream.flush()
    assert agent is not None
