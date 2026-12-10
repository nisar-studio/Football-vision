from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import settings
from app.schemas.match_contract import HealthResponse, MatchListResponse


def create_app() -> FastAPI:
    """Construct and configure the Football Vision FastAPI application."""
    application = FastAPI(
        title="Football Vision API",
        description="Unified Match Data Contract (UMDC) backend for Football Vision.",
        version=settings.app_version,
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

    @application.get(
        f"{settings.api_v1_prefix}/matches",
        response_model=MatchListResponse,
        tags=["matches"],
    )
    async def list_matches() -> MatchListResponse:
        """Return available matches (empty until match adapters are registered)."""
        return MatchListResponse(matches=[], total=0)

    return application


app = create_app()
