"""Built-in read-only capabilities. The caller must scope the project before dispatch."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from agent_engine.knowledge import retrieve


class ToolRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Literal["source_catalog", "search_sources", "acceptance_matrix"]
    query: str = Field(default="", max_length=200)


def invoke(data, request):
    docs = data.get("sources", [])
    if request.name == "source_catalog":
        return [{"name": d["name"], "summary": d["summary"]} for d in docs]
    if request.name == "search_sources":
        return retrieve(docs, request.query, 8)
    if request.name == "acceptance_matrix":
        work = data.get("work", [])
        return [
            {
                "number": i + 1,
                "title": task["title"],
                "acceptance": task["acceptance"],
                "status": work[i]["status"] if work else "draft",
            }
            for i, task in enumerate(data.get("plan", {}).get("tasks", []))
        ]
    raise ValueError("unknown tool")
