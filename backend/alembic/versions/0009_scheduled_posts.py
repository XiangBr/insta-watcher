"""scheduled posts: the calendar's posts and their uploaded media

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-05 18:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "scheduled_post",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("caption", sa.Text(), nullable=False),
        sa.Column("scheduled_at", sa.String(27), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("locked_until", sa.String(27), nullable=True),
        sa.Column("container_id", sa.String(length=64), nullable=True),
        sa.Column("publish_started_at", sa.String(27), nullable=True),
        sa.Column("ig_media_id", sa.String(length=64), nullable=True),
        sa.Column("permalink", sa.String(length=2048), nullable=True),
        sa.Column("published_at", sa.String(27), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.String(27), nullable=False),
        sa.Column("updated_at", sa.String(27), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_scheduled_post_status_at", "scheduled_post", ["status", "scheduled_at"], unique=False
    )
    op.create_index(
        op.f("ix_scheduled_post_scheduled_at"), "scheduled_post", ["scheduled_at"], unique=False
    )
    op.create_table(
        "media_asset",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("post_id", sa.Integer(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("public_token", sa.String(length=64), nullable=False),
        sa.Column("content_type", sa.String(length=32), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("public_until", sa.String(27), nullable=True),
        sa.Column("created_at", sa.String(27), nullable=False),
        sa.ForeignKeyConstraint(["post_id"], ["scheduled_post.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("public_token"),
    )
    op.create_index("ix_media_asset_post", "media_asset", ["post_id", "position"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_media_asset_post", table_name="media_asset")
    op.drop_table("media_asset")
    op.drop_index(op.f("ix_scheduled_post_scheduled_at"), table_name="scheduled_post")
    op.drop_index("ix_scheduled_post_status_at", table_name="scheduled_post")
    op.drop_table("scheduled_post")
