"""API v1 routers."""

from app.api.v1.ai import router as ai_router
from app.api.v1.historical import router as historical_router
from app.api.v1.matches import router as matches_router
from app.api.v1.rules import router as rules_router

__all__ = ["ai_router", "historical_router", "matches_router", "rules_router"]
