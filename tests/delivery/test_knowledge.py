import pytest

from agent_engine.knowledge import Source, grounding, profile, retrieve


def test_data_minimization_and_lookup():
    csv = profile(Source(name="orders.csv", text="id,客户\n1,PRIVATE\n2,"))
    assert "PRIVATE" not in str(csv)
    assert "客户 · 空值 1" in csv["summary"]
    ddl = profile(Source(name="schema.sql", text="CREATE TABLE orders (sales_id integer)"))
    doc = profile(Source(name="notes.md", text="无" * 800 + "客户权限"))
    sources = [csv, ddl, doc]
    assert retrieve(sources, "sales_id")[0]["ref"] == "schema.sql#1"
    assert retrieve(sources, "客户权限")[0]["ref"] == "notes.md#2"
    assert not retrieve(sources, "no_match")
    assert len(grounding({"sources": sources}, "sales_id")["evidence"]) == 1


@pytest.mark.parametrize(
    ("name", "text"),
    [("x.csv", "a,a"), ("x.csv", "a,b\n1"), ("x.json", "{"), ("x.exe", "x"), ("x.txt", "中" * 22000)],
)
def test_invalid(name, text):
    with pytest.raises(ValueError):
        profile(Source(name=name, text=text))
