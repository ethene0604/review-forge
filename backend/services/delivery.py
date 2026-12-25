"""Project snapshots use compare-and-swap so model latency never holds a database lock."""

import logging
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from agent_engine.delivery import Action, Brief, InvalidAction, advance
from agent_engine.handoff import bundle
from agent_engine.impact import MAX_TASKS
from agent_engine.project_tools import ToolRequest, invoke
from backend.core.responses import Result
from backend.deps import get_db, require_user
from backend.models.delivery import DeliveryProject as Project
from backend.models.delivery import ToolRun

router = APIRouter(prefix="/api/v1/delivery", tags=["delivery"])
logger = logging.getLogger(__name__)


def owned(user_id):
    return (Project.owner_id == UUID(user_id)) & Project.deleted_at.is_(None)


@router.post("")
async def create(brief: Brief, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)):
    data = {"stage": "new", "brief": brief.model_dump(), "events": []}
    row = Project(owner_id=UUID(user_id), title=brief.title, data=data)
    db.add(row)
    await db.commit()
    return Result.ok({"id": str(row.id), "version": row.version, **data})


@router.get("")
async def projects(user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)):
    # Project only bounded scalar paths. Drafts, baselines and source bodies stay in the database.
    data = Project.data
    query = (
        select(
            Project.id,
            Project.title,
            Project.updated_at,
            data["stage"].as_string().label("stage"),
            data["iteration"].as_integer().label("iteration"),
            data[("pending_change", "version")].as_integer().is_not(None).label("pending_change"),
            *(data[("work", i, "status")].as_string().label(f"status_{i}") for i in range(MAX_TASKS)),
            *(data[("work", i, "needs_replay")].as_boolean().label(f"replay_{i}") for i in range(MAX_TASKS)),
        )
        .where(owned(user_id))
        .order_by(Project.updated_at.desc())
    )
    rows = []
    for row in (await db.execute(query)).mappings():
        statuses = [row[f"status_{i}"] for i in range(MAX_TASKS)]
        rows.append(
            {
                "id": row.id,
                "title": row.title,
                "updated_at": row.updated_at,
                "stage": row.stage,
                "iteration": row.iteration or 1,
                "pending_change": row.pending_change,
                "progress": {
                    "total": sum(status is not None for status in statuses),
                    "passed": statuses.count("passed"),
                    "failed": statuses.count("failed"),
                    "replay_due": sum(bool(row[f"replay_{i}"]) for i in range(MAX_TASKS)),
                },
            }
        )
    return Result.ok(rows)


async def snapshot(db, project_id, user_id):
    row = await db.scalar(select(Project).where(owned(user_id), Project.id == project_id))
    if row is None:
        raise HTTPException(404, "项目不存在")
    return {"id": str(row.id), "version": row.version, **row.data}


@router.get("/{project_id}")
async def detail(project_id: UUID, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)):
    data = await snapshot(db, project_id, user_id)
    if data["stage"] == "done":
        child = await db.scalar(
            select(Project.id).where(owned(user_id), Project.id == uuid5(project_id, "next"))
        )
        if child:
            data["next_id"] = str(child)
    return Result.ok(data)


async def archived(db, project_id, user_id):
    data = await snapshot(db, project_id, user_id)
    if data["stage"] != "done":
        raise HTTPException(409, "请先完成验收")
    return data


@router.get("/{project_id}/bundle")
async def download(
    project_id: UUID, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)
):
    data = await archived(db, project_id, user_id)
    return Response(
        bundle(data),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="delivery.zip"', "Cache-Control": "no-store"},
    )


@router.post("/{project_id}/next")
async def next_iteration(
    project_id: UUID, brief: Brief, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)
):
    previous = await archived(db, project_id, user_id)
    child = uuid5(project_id, "next")
    data = {
        "stage": "new",
        "brief": brief.model_dump(),
        "events": [],
        "previous_id": str(project_id),
        "iteration": previous.get("iteration", 1) + 1,
    }
    db.add(Project(id=child, owner_id=UUID(user_id), title=brief.title, data=data))
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        if await db.scalar(select(Project.id).where(owned(user_id), Project.id == child)):
            raise HTTPException(409, "下一轮已创建，请刷新后打开") from exc
        raise
    return Result.ok({"id": str(child)})


@router.post("/{project_id}/tools")
async def tools(
    project_id: UUID,
    req: ToolRequest,
    user_id: str = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    data = await snapshot(db, project_id, user_id)
    items = invoke(data, req)
    db.add(ToolRun(project_id=project_id, name=req.name, version=data["version"], count=len(items)))
    await db.commit()
    return Result.ok(items)


@router.get("/{project_id}/tool-runs")
async def runs(project_id: UUID, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)):
    await snapshot(db, project_id, user_id)
    query = (
        select(ToolRun.at, ToolRun.name, ToolRun.version, ToolRun.count)
        .where(ToolRun.project_id == project_id)
        .order_by(ToolRun.at.desc())
        .limit(25)
    )
    return Result.ok([dict(row) for row in (await db.execute(query)).mappings()])


@router.get("/{project_id}/search")
async def search(
    project_id: UUID,
    q: str = Query(max_length=200),
    user_id: str = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    return await tools(project_id, ToolRequest(name="search_sources", query=q), user_id, db)


@router.post("/{project_id}/actions")
async def execute(
    project_id: UUID, cmd: Action, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)
):
    data = await snapshot(db, project_id, user_id)
    await db.rollback()
    conflict = "项目已更新，请刷新后重试"
    if data.pop("version") != cmd.version:
        raise HTTPException(409, conflict)
    data.pop("id")
    try:
        result = await advance(data, cmd)
    except InvalidAction as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        logger.warning("Delivery action %s failed (%s)", cmd.action, type(exc).__name__)
        raise HTTPException(502, "生成失败，进度已保留。请检查模型配置和结构化输出支持后重试。") from exc
    stmt = (
        update(Project)
        .where(owned(user_id), Project.id == project_id, Project.version == cmd.version)
        .values(data=result, version=cmd.version + 1)
        .returning(Project.id)
    )
    if await db.scalar(stmt) is None:
        raise HTTPException(409, conflict)
    await db.commit()
    return Result.ok({"id": str(project_id), "version": cmd.version + 1, **result})
