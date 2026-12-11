"""External match data adapters normalizing provider payloads into UMDC schemas."""

from app.adapters.base import (
    BaseMatchAdapter,
    FrameChunkPayload,
    HistoricalMatchDescriptor,
    LineupPlayerPayload,
    MatchPayload,
    NormalizedTeamPayload,
)
from app.adapters.live_provider import (
    LiveEventProvider,
    LiveFixtureNotFoundError,
    LiveNotConfiguredError,
    LiveRateLimitError,
    LiveTrackingAdapter,
    LiveUpstreamError,
    get_live_provider,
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
    "LiveEventProvider",
    "LiveFixtureNotFoundError",
    "LiveNotConfiguredError",
    "LiveRateLimitError",
    "LiveTrackingAdapter",
    "LiveUpstreamError",
    "MatchPayload",
    "NormalizedTeamPayload",
    "StatsBombAdapter",
    "get_live_provider",
    "scale_statsbomb_coordinates",
]
