from abc import ABC, abstractmethod
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.match_contract import (
    DataSourceType,
    MatchEvent,
    MatchSummary,
    MatchTickFrame,
    TeamSide,
)


class _StrictAdapterModel(BaseModel):
    """Strict adapter boundary contract rejecting NaN/Inf and unexpected keys."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        str_strip_whitespace=True,
    )


class NormalizedTeamPayload(_StrictAdapterModel):
    """Normalized club/national squad metadata ready for DB persistence."""

    team_id: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=120)
    short_code: str = Field(..., min_length=2, max_length=12)
    primary_color: str = Field(..., min_length=4, max_length=16)
    secondary_color: str = Field(..., min_length=4, max_length=16)
    formation: str = Field(default="4-3-3", min_length=3, max_length=16)


class MatchPayload(_StrictAdapterModel):
    """Normalized match header, teams, and source provenance metadata."""

    summary: MatchSummary
    home_team: NormalizedTeamPayload
    away_team: NormalizedTeamPayload
    metadata: dict[str, Any] = Field(default_factory=dict)


class LineupPlayerPayload(_StrictAdapterModel):
    """Normalized squad member mapped to a canonical HOME/AWAY tactical slot."""

    player_id: str = Field(..., min_length=1, max_length=64)
    team_id: str = Field(..., min_length=1, max_length=64)
    team: TeamSide
    jersey_number: int = Field(..., ge=1, le=99)
    full_name: str = Field(..., min_length=1, max_length=120)
    position_role: str = Field(..., min_length=1, max_length=16)


class FrameChunkPayload(_StrictAdapterModel):
    """Chunked 10Hz UMDC keyframes aligned with match_frame_chunks persistence."""

    chunk_index: int = Field(..., ge=0)
    start_tick: int = Field(..., ge=0)
    end_tick: int = Field(..., ge=0)
    frame_count: int = Field(..., ge=0)
    data_source: DataSourceType
    frames: list[MatchTickFrame] = Field(default_factory=list)


class HistoricalMatchDescriptor(_StrictAdapterModel):
    """Catalog descriptor for a curated public historical match."""

    source_match_id: str = Field(..., min_length=1)
    slug: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    competition: str = Field(..., min_length=1)
    season: str = Field(..., min_length=1)
    competition_id: int
    season_id: int
    kickoff_utc: datetime
    home_team: str = Field(..., min_length=1)
    away_team: str = Field(..., min_length=1)
    home_short_code: str = Field(..., min_length=2, max_length=12)
    away_short_code: str = Field(..., min_length=2, max_length=12)
    home_primary_color: str = Field(..., min_length=4, max_length=16)
    home_secondary_color: str = Field(..., min_length=4, max_length=16)
    away_primary_color: str = Field(..., min_length=4, max_length=16)
    away_secondary_color: str = Field(..., min_length=4, max_length=16)
    expected_home_score: int = Field(..., ge=0)
    expected_away_score: int = Field(..., ge=0)
    has_360_freeze_frames: bool = True
    provider: str = Field(default="Hudl StatsBomb Open Data")
    description: str = Field(..., min_length=1)


AdaptedMatchTuple = tuple[
    MatchPayload,
    list[LineupPlayerPayload],
    list[MatchEvent],
    list[FrameChunkPayload],
]


class BaseMatchAdapter(ABC):
    """Abstract match adapter contract normalizing external feeds into UMDC outputs."""

    @property
    @abstractmethod
    def provider_name(self) -> str:
        """Human-readable upstream data provider identifier."""

    @property
    @abstractmethod
    def data_source(self) -> DataSourceType:
        """Canonical UMDC DataSourceType tag applied to adapted records."""

    @abstractmethod
    def list_available_matches(self) -> list[HistoricalMatchDescriptor]:
        """Return curated matches supported by this adapter."""

    @abstractmethod
    async def load_match(
        self,
        source_match_id: str,
        *,
        force_refresh: bool = False,
    ) -> AdaptedMatchTuple:
        """Fetch/load a match and return (MatchPayload, Lineups, Events, FrameChunks)."""
