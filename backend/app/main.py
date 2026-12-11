from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.api.v1 import (
    ai_router,
    historical_router,
    learning_router,
    live_router,
    matches_router,
    rules_router,
)
from app.core.config import settings
from app.core.database import dispose_db, init_db
from app.core.rate_limit import limiter
from app.schemas.match_contract import HealthResponse


@asynccontextmanager
async def _lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Initialize database schema on startup and dispose pools on shutdown."""
    await init_db()
    try:
        yield
    finally:
        await dispose_db()


def create_app() -> FastAPI:
    """Construct and configure the Football Vision FastAPI application."""
    application = FastAPI(
        title="Football Vision API",
        description="Unified Match Data Contract (UMDC) backend for Football Vision.",
        version=settings.app_version,
        lifespan=_lifespan,
    )

    application.state.limiter = limiter
    application.add_exception_handler(
        RateLimitExceeded,
        _rate_limit_exceeded_handler,  # type: ignore[arg-type]
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get(
        f"{settings.api_v1_prefix}/health",
        response_model=HealthResponse,
        tags=["system"],
    )
    async def health_check() -> HealthResponse:
        """Service liveness endpoint."""
        return HealthResponse(
            status="ok",
            service=settings.app_name,
            version=settings.app_version,
        )

    application.include_router(matches_router, prefix=settings.api_v1_prefix)
    application.include_router(historical_router, prefix=settings.api_v1_prefix)
    application.include_router(live_router, prefix=settings.api_v1_prefix)
    application.include_router(learning_router, prefix=settings.api_v1_prefix)
    application.include_router(rules_router, prefix=settings.api_v1_prefix)
    application.include_router(ai_router, prefix=settings.api_v1_prefix)

    return application


app = create_app()
