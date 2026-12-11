"""External match data adapters normalizing provider payloads into UMDC schemas."""

from app.adapters.base import (
    BaseMatchAdapter,
    FrameChunkPayload,
    HistoricalMatchDescriptor,
    LineupPlayerPayload,
    MatchPayload,
    NormalizedTeamPayload,
)
from app.adapters.statsbomb_adapter import (
    CURATED_HISTORICAL_MATCHES,
    StatsBombAdapter,
    scale_statsbomb_coordinates,
)

__all__ = [
    "BaseMatchAdapter",
    "CURATED_HISTORICAL_MATCHES",
    "FrameChunkPayload",
    "HistoricalMatchDescriptor",
    "LineupPlayerPayload",
    "MatchPayload",
    "NormalizedTeamPayload",
    "StatsBombAdapter",
    "scale_statsbomb_coordinates",
]
