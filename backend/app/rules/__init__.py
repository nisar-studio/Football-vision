"""Deterministic IFAB Rule Vision engine and Laws of the Game registry."""

from app.rules.ifab_registry import IfabLawEntry, get_catalog_version, get_law, list_laws
from app.rules.rule_engine import (
    OFFSIDE_EXEMPT_RESTARTS,
    PENALTY_AREA_HALF_Z,
    PENALTY_AREA_X_MIN,
    evaluate_handball,
    evaluate_offside,
    evaluate_tackle_foul,
    is_in_penalty_area,
)

__all__ = [
    "IfabLawEntry",
    "OFFSIDE_EXEMPT_RESTARTS",
    "PENALTY_AREA_HALF_Z",
    "PENALTY_AREA_X_MIN",
    "evaluate_handball",
    "evaluate_offside",
    "evaluate_tackle_foul",
    "get_catalog_version",
    "get_law",
    "is_in_penalty_area",
    "list_laws",
]
