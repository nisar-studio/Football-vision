from collections.abc import AsyncGenerator
from typing import Any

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


def create_async_engine_from_url(database_url: str) -> AsyncEngine:
    """Create a configured SQLAlchemy AsyncEngine for PostgreSQL or SQLite."""
    kwargs: dict[str, Any] = {
        "echo": False,
        "pool_pre_ping": True,
    }
    if database_url.startswith("sqlite"):
        kwargs["connect_args"] = {"check_same_thread": False}
        if ":memory:" in database_url:
            kwargs["poolclass"] = StaticPool
            kwargs.pop("pool_pre_ping", None)

    return create_async_engine(database_url, **kwargs)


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
