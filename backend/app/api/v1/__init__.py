"""API v1 routers."""

from app.api.v1.matches import router as matches_router
from app.api.v1.rules import router as rules_router

__all__ = ["matches_router", "rules_router"]
