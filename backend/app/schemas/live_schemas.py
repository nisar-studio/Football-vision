from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.match_contract import DataSourceType, TeamSide

LiveEventType = Literal["GOAL", "YELLOW_CARD", "RED_CARD", "SUBSTITUTION"]


class _StrictLiveModel(BaseModel):
    """Strict schema enforcing UMDC honesty & provenance invariants for live feeds."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        str_strip_whitespace=True,
    )


class LiveTeamInfo(_StrictLiveModel):
    """Club identity summary normalized from upstream live football feeds."""

    team_id: str | None = None
    name: str = Field(..., min_length=1)
    short_code: str = Field(..., min_length=2, max_length=12)
    logo_url: str | None = None


class LiveFixtureSummary(_StrictLiveModel):
    """Honest live scoreboard fixture header without fabricated 25Hz coordinates."""

    external_match_id: str = Field(..., min_length=1)
    competition: str = Field(..., min_length=1)
    round_label: str | None = None
    status_short: str = Field(..., min_length=1)
    status_label: str = Field(..., min_length=1)
    elapsed_minutes: int | None = Field(default=None, ge=0, le=180)
    home_team: LiveTeamInfo
    away_team: LiveTeamInfo
    home_score: int = Field(default=0, ge=0)
    away_score: int = Field(default=0, ge=0)
    kickoff_utc: datetime | None = None
    venue: str | None = None
    data_source: Literal[DataSourceType.LIVE_EVENTS] = DataSourceType.LIVE_EVENTS
    tracking_available: bool = False


class LiveMatchEvent(_StrictLiveModel):
    """Discrete real-time match event (goal, booking, or substitution)."""

    event_id: str = Field(..., min_length=1)
    minute: int = Field(..., ge=0, le=180)
    extra_minute: int | None = Field(default=None, ge=0, le=45)
    team_side: TeamSide
    event_type: LiveEventType
    player_name: str = Field(..., min_length=1)
    assist_player_name: str | None = None
    detail: str = Field(..., min_length=1)
    comments: str | None = None
    data_source: Literal[DataSourceType.LIVE_EVENTS] = DataSourceType.LIVE_EVENTS


class LiveTeamStats(_StrictLiveModel):
    """Match statistics reported by the upstream live events provider."""

    possession_home: int | None = Field(default=None, ge=0, le=100)
    possession_away: int | None = Field(default=None, ge=0, le=100)
    shots_total_home: int | None = Field(default=None, ge=0)
    shots_total_away: int | None = Field(default=None, ge=0)
    shots_on_target_home: int | None = Field(default=None, ge=0)
    shots_on_target_away: int | None = Field(default=None, ge=0)
    corners_home: int | None = Field(default=None, ge=0)
    corners_away: int | None = Field(default=None, ge=0)
    fouls_home: int | None = Field(default=None, ge=0)
    fouls_away: int | None = Field(default=None, ge=0)
    yellow_cards_home: int | None = Field(default=None, ge=0)
    yellow_cards_away: int | None = Field(default=None, ge=0)
    xg_home: float | None = Field(default=None, ge=0.0)
    xg_away: float | None = Field(default=None, ge=0.0)


class LiveMatchDetail(_StrictLiveModel):
    """Detailed live match feed payload (scores, events, stats — zero fake 3D frames)."""

    fixture: LiveFixtureSummary
    events: list[LiveMatchEvent] = Field(default_factory=list)
    stats: LiveTeamStats = Field(default_factory=LiveTeamStats)
    configured: bool = True
    cached: bool = False
    stale: bool = False
    fetched_at: datetime
    provider: str = Field(..., min_length=1)
    data_source: Literal[DataSourceType.LIVE_EVENTS] = DataSourceType.LIVE_EVENTS
    tracking_available: bool = False
    notice: str = Field(..., min_length=1)


class LiveFeedResponse(_StrictLiveModel):
    """Top-level response for live fixtures catalog endpoint."""

    provider: str = Field(..., min_length=1)
    configured: bool
    cached: bool = False
    stale: bool = False
    fetched_at: datetime
    cache_ttl_seconds: int = Field(..., ge=1)
    data_source: Literal[DataSourceType.LIVE_EVENTS] = DataSourceType.LIVE_EVENTS
    tracking_available: bool = False
    fixtures: list[LiveFixtureSummary] = Field(default_factory=list)
    notice: str = Field(..., min_length=1)
