"""Project-scoped tool metadata, without arguments or document contents."""

import sqlalchemy as sa

from alembic import op

revision = "20261220_02"
down_revision = "20261220_01"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "delivery_tool_runs",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column(
            "project_id", sa.UUID(), sa.ForeignKey("delivery_projects.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_delivery_tool_runs_project_id", "delivery_tool_runs", ["project_id"])


def downgrade():
    op.drop_table("delivery_tool_runs")
