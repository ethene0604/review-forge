"""FDE project business snapshots."""

from alembic import op
import sqlalchemy as sa

revision = "20261220_01"
down_revision = "20261205_01"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "delivery_projects",
        sa.Column("id", sa.UUID(), primary_key=True),
        sa.Column("owner_id", sa.UUID(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_delivery_projects_owner_id", "delivery_projects", ["owner_id"])


def downgrade():
    op.drop_table("delivery_projects")

