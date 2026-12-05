import logging
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from agent_engine.evaluation.workflow import advance, apply_decision, markdown
from backend.core.responses import Result
from backend.deps import get_db, require_user
from backend.models.evaluation import Evaluation

router = APIRouter(prefix="/api/v1/evaluations", tags=["evaluation"])
logger = logging.getLogger(__name__)


class Brief(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=200)
    objective: str = Field(min_length=10, max_length=10000)
    constraints: str = Field(min_length=1, max_length=10000)
    proposal: str = Field(default="", max_length=20000)


class Version(BaseModel):
    version: int = Field(ge=0)


class Decision(Version):
    action: str = Field(pattern="^(approve|reject|revise)$")
    note: str = Field(default="", max_length=4000)


def serialize(row):
    return {"id": str(row.id), "version": row.version, **row.data}


async def owned(db, evaluation_id, user_id, lock=False):
    query = select(Evaluation).where(Evaluation.id == evaluation_id, Evaluation.owner_id == UUID(user_id))
    if lock:
        query = query.with_for_update()
    row = (await db.execute(query)).scalar_one_or_none()
    if row is None:
        raise HTTPException(404, "评估不存在")
    return row


def check_version(row, version):
    if row.version != version:
        raise HTTPException(409, "评估已更新，请刷新后重试")


@router.post("")
async def create(req: Brief, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)):
    row = Evaluation(
        owner_id=UUID(user_id),
        title=req.title,
        version=0,
        data={
            "brief": req.model_dump(),
            "stage": "analysis",
            "round": 1,
            "artifacts": {},
            "feedback": "",
            "previous": {},
            "history": [],
            "decisions": [],
            "error": None,
        },
    )
    db.add(row)
    await db.commit()
    return Result.ok(serialize(row))


@router.get("")
async def listing(user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(
            select(Evaluation)
            .where(Evaluation.owner_id == UUID(user_id))
            .order_by(Evaluation.created_at.desc())
            .limit(100)
        )
    ).scalars()
    return Result.ok(
        [
            {"id": str(r.id), "title": r.title, "stage": r.data["stage"], "round": r.data["round"]}
            for r in rows
        ]
    )


@router.get("/{evaluation_id}")
async def detail(
    evaluation_id: UUID, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)
):
    return Result.ok(serialize(await owned(db, evaluation_id, user_id)))


@router.post("/{evaluation_id}/advance")
async def run(
    evaluation_id: UUID,
    req: Version,
    user_id: str = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    row = await owned(db, evaluation_id, user_id, lock=True)
    check_version(row, req.version)
    if row.data["stage"] not in {"analysis", "design", "review", "report"}:
        raise HTTPException(409, "当前阶段不可执行")
    data = row.data
    try:
        result = await advance(
            {key: data[key] for key in ["stage", "brief", "artifacts", "feedback", "previous"]}
        )
        entry = {
            "stage": data["stage"],
            "round": data["round"],
            "at": datetime.now(timezone.utc).isoformat(),
            "artifacts": result["artifacts"],
        }
        row.data = {**data, **result, "history": [*data["history"], entry], "error": None}
    except Exception:
        logger.exception("Evaluation stage failed: %s", row.id)
        row.data = {
            **data,
            "error": "阶段执行失败，请检查模型配置或稍后重试",
            "history": [
                *data["history"],
                {
                    "stage": data["stage"],
                    "round": data["round"],
                    "at": datetime.now(timezone.utc).isoformat(),
                    "error": "stage_failed",
                },
            ],
        }
    row.version += 1
    await db.commit()
    return Result.ok(serialize(row))


@router.post("/{evaluation_id}/decision")
async def decide(
    evaluation_id: UUID,
    req: Decision,
    user_id: str = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    row = await owned(db, evaluation_id, user_id, lock=True)
    check_version(row, req.version)
    try:
        row.data = {**apply_decision(row.data, req.action, req.note), "error": None}
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    row.version += 1
    await db.commit()
    return Result.ok(serialize(row))


@router.get("/{evaluation_id}/export")
async def export(
    evaluation_id: UUID, user_id: str = Depends(require_user), db: AsyncSession = Depends(get_db)
):
    row = await owned(db, evaluation_id, user_id)
    return Response(
        markdown(row.data),
        media_type="text/markdown",
        headers={"Content-Disposition": 'attachment; filename="evaluation.md"'},
    )
