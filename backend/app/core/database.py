from collections.abc import AsyncGenerator
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import StaticPool

from app.core.config import settings


class Base(DeclarativeBase):
    """Declarative base class for all Football Vision ORM models."""


def normalize_async_database_url(database_url: str) -> tuple[str, dict[str, Any]]:
    """Normalize managed PostgreSQL URLs (e.g. Render/Neon) for SQLAlchemy asyncpg."""
    cleaned = database_url.strip()
    connect_args: dict[str, Any] = {}

    if cleaned.startswith("postgres://"):
        cleaned = "postgresql+asyncpg://" + cleaned[len("postgres://") :]
    elif cleaned.startswith("postgresql://"):
        cleaned = "postgresql+asyncpg://" + cleaned[len("postgresql://") :]

    if cleaned.startswith("postgresql+asyncpg://"):
        parts = urlsplit(cleaned)
        if parts.query:
            kept_params: list[tuple[str, str]] = []
            for key, val in parse_qsl(parts.query, keep_blank_values=True):
                lower_key = key.lower()
                if lower_key == "sslmode":
                    if val.lower() not in {"disable", "allow"}:
                        connect_args["ssl"] = "require"
                elif lower_key == "channel_binding":
                    continue
                else:
                    kept_params.append((key, val))
            cleaned = urlunsplit(
                (
                    parts.scheme,
                    parts.netloc,
                    parts.path,
                    urlencode(kept_params),
                    parts.fragment,
                )
            )
        return cleaned, connect_args

    if cleaned.startswith("sqlite"):
        connect_args["check_same_thread"] = False

    return cleaned, connect_args


def create_async_engine_from_url(database_url: str) -> AsyncEngine:
    """Create a configured SQLAlchemy AsyncEngine for PostgreSQL or SQLite."""
    normalized_url, connect_args = normalize_async_database_url(database_url)
    kwargs: dict[str, Any] = {
        "echo": False,
        "pool_pre_ping": True,
    }
    if connect_args:
        kwargs["connect_args"] = connect_args

    if normalized_url.startswith("sqlite") and ":memory:" in normalized_url:
        kwargs["poolclass"] = StaticPool
        kwargs.pop("pool_pre_ping", None)

    return create_async_engine(normalized_url, **kwargs)


engine: AsyncEngine = create_async_engine_from_url(settings.database_url)
async_session_factory: async_sessionmaker[AsyncSession] = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def init_db(target_engine: AsyncEngine | None = None) -> None:
    """Ensure ORM tables exist on the target database engine."""
    import app.models.match_models  # noqa: F401  # Register ORM metadata tables

    eng = target_engine or engine
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


async def dispose_db(target_engine: AsyncEngine | None = None) -> None:
    """Dispose database connection pool cleanly."""
    eng = target_engine or engine
    await eng.dispose()


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield an async SQLAlchemy session per request."""
    async with async_session_factory() as session:
        yield session
