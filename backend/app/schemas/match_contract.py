from datetime import datetime
from enum import Enum
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class _StrictUMDCModel(BaseModel):
    """Base model enforcing strict UMDC serialization and validation rules."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        validate_assignment=True,
        str_strip_whitespace=True,
    )


class DataSourceType(str, Enum):
    """Origin and fidelity classification for UMDC match telemetry."""

    SIMULATED = "SIMULATED"
    HISTORICAL_RECONSTRUCTED = "HISTORICAL_RECONSTRUCTED"
    LIVE_EVENTS = "LIVE_EVENTS"


class AnimationState(str, Enum):
    """Canonical skeletal animation states for 60Hz frontend blending."""

    IDLE = "IDLE"
    WALK = "WALK"
    JOG = "JOG"
    SPRINT = "SPRINT"
    PASS = "PASS"
    SHOOT = "SHOOT"
    TACKLE = "TACKLE"
    STUMBLE = "STUMBLE"
    DRIBBLE = "DRIBBLE"
    HEADER = "HEADER"
    SAVE = "SAVE"
    CELEBRATE = "CELEBRATE"


class TeamSide(str, Enum):
    """Side designation aligned with the UMDC pitch orientation."""

    HOME = "HOME"
    AWAY = "AWAY"


class MatchStatus(str, Enum):
    """Lifecycle status of a match entry."""

    SCHEDULED = "SCHEDULED"
    LIVE = "LIVE"
    FINISHED = "FINISHED"
    SIMULATED = "SIMULATED"


class MatchEventType(str, Enum):
    """Discrete football match event taxonomy."""

    KICKOFF = "KICKOFF"
    PASS = "PASS"
    DRIBBLE = "DRIBBLE"
    SHOT = "SHOT"
    GOAL = "GOAL"
    SAVE = "SAVE"
    TACKLE = "TACKLE"
    INTERCEPTION = "INTERCEPTION"
    FOUL = "FOUL"
    OFFSIDE = "OFFSIDE"
    YELLOW_CARD = "YELLOW_CARD"
    RED_CARD = "RED_CARD"
    CORNER = "CORNER"
    THROW_IN = "THROW_IN"
    GOAL_KICK = "GOAL_KICK"
    FREE_KICK = "FREE_KICK"
    PENALTY = "PENALTY"
    SUBSTITUTION = "SUBSTITUTION"
    PERIOD_START = "PERIOD_START"
    PERIOD_END = "PERIOD_END"
    OTHER = "OTHER"


class Vector3(_StrictUMDCModel):
    """3D Cartesian vector in Y-up metric coordinates."""

    x: float
    y: float
    z: float


class PitchPosition(_StrictUMDCModel):
    """3D position on a 105m x 68m FIFA pitch centered at (0, 0, 0) with Y-up.

    Canonical in-bounds pitch dimensions are X in [-52.5, +52.5], Y >= 0,
    and Z in [-34.0, +34.0]. Technical run-off margins allow up to +/-65m (X)
    and +/-45m (Z) for throw-ins, goal nets, and out-of-bounds play.
    """

    x: float = Field(..., ge=-65.0, le=65.0)
    y: float = Field(..., ge=0.0, le=60.0)
    z: float = Field(..., ge=-45.0, le=45.0)


class PlayerFrame(_StrictUMDCModel):
    """Per-player state at a single 10Hz backend keyframe."""

    player_id: str = Field(..., min_length=1)
    team: TeamSide
    jersey_number: int = Field(..., ge=1, le=99)
    role: str | None = Field(default=None, min_length=1)
    position: PitchPosition
    velocity: Vector3 = Field(default_factory=lambda: Vector3(x=0.0, y=0.0, z=0.0))
    facing_yaw_rad: float = Field(default=0.0, ge=-2.0 * math.pi, le=2.0 * math.pi)
    stamina: float = Field(default=1.0, ge=0.0, le=1.0)
    animation_state: AnimationState = AnimationState.IDLE
    has_ball: bool = False


class BallFrame(_StrictUMDCModel):
    """Ball kinematic state at a single 10Hz backend keyframe."""

    position: PitchPosition
    velocity: Vector3 = Field(default_factory=lambda: Vector3(x=0.0, y=0.0, z=0.0))
    spin: Vector3 = Field(default_factory=lambda: Vector3(x=0.0, y=0.0, z=0.0))
    in_play: bool = True
    last_touch_player_id: str | None = Field(default=None, min_length=1)
    last_touch_team: TeamSide | None = None


class RuleVerdict(_StrictUMDCModel):
    """Deterministic officiating or Laws of the Game rule evaluation."""

    verdict_id: str = Field(..., min_length=1)
    rule_code: str = Field(..., min_length=1)
    is_infringement: bool
    outcome: str = Field(..., min_length=1)
    benefiting_team: TeamSide | None = None
    offending_player_id: str | None = Field(default=None, min_length=1)
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    explanation: str = Field(..., min_length=1)
    cited_laws: list[str] = Field(default_factory=list)
    key_metrics: dict[str, float | int | str | bool] = Field(default_factory=dict)


class MatchEvent(_StrictUMDCModel):
    """Discrete match event anchored to UMDC time, coordinates, and provenance."""

    event_id: str = Field(..., min_length=1)
    match_id: str = Field(..., min_length=1)
    tick: int = Field(..., ge=0)
    timestamp_ms: int = Field(..., ge=0)
    period: int = Field(..., ge=1, le=5)
    match_clock_seconds: float = Field(..., ge=0.0)
    event_type: MatchEventType
    team: TeamSide | None = None
    primary_player_id: str | None = Field(default=None, min_length=1)
    secondary_player_id: str | None = Field(default=None, min_length=1)
    position: PitchPosition | None = None
    xg: float | None = Field(default=None, ge=0.0, le=1.0)
    is_key_incident: bool = False
    verdict: RuleVerdict | None = None
    description: str = Field(..., min_length=1)
    data_source: DataSourceType


class MatchTickFrame(_StrictUMDCModel):
    """Complete 10Hz match snapshot consumed by the 60Hz interpolating frontend."""

    match_id: str = Field(..., min_length=1)
    tick: int = Field(..., ge=0)
    timestamp_ms: int = Field(..., ge=0)
    period: int = Field(..., ge=1, le=5)
    match_clock_seconds: float = Field(..., ge=0.0)
    home_score: int = Field(..., ge=0)
    away_score: int = Field(..., ge=0)
    ball: BallFrame
    players: list[PlayerFrame] = Field(default_factory=list, max_length=22)
    events: list[MatchEvent] = Field(default_factory=list)
    verdicts: list[RuleVerdict] = Field(default_factory=list)
    data_source: DataSourceType

    @model_validator(mode="after")
    def validate_unique_players(self) -> "MatchTickFrame":
        """Ensure each player_id appears at most once in a single tick frame."""
        seen_ids: set[str] = set()
        for player in self.players:
            if player.player_id in seen_ids:
                raise ValueError(f"Duplicate player_id in frame: {player.player_id}")
            seen_ids.add(player.player_id)
        return self


class MatchSummary(_StrictUMDCModel):
    """Catalog metadata describing an available Football Vision match."""

    match_id: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    competition: str = Field(..., min_length=1)
    season: str | None = Field(default=None, min_length=1)
    kickoff_utc: datetime
    home_team: str = Field(..., min_length=1)
    away_team: str = Field(..., min_length=1)
    home_score: int = Field(..., ge=0)
    away_score: int = Field(..., ge=0)
    status: MatchStatus
    duration_seconds: float = Field(..., ge=0.0)
    frame_rate_hz: int = Field(default=10, ge=1, le=60)
    total_frames: int = Field(..., ge=0)
    data_source: DataSourceType


class HealthResponse(_StrictUMDCModel):
    """Health check response contract."""

    status: Literal["ok"]
    service: str = Field(..., min_length=1)
    version: str = Field(..., min_length=1)


class MatchListResponse(_StrictUMDCModel):
    """Collection response for match listing endpoint."""

    matches: list[MatchSummary] = Field(default_factory=list)
    total: int = Field(..., ge=0)

    @model_validator(mode="after")
    def validate_total_matches_count(self) -> "MatchListResponse":
        """Keep total synchronized with returned matches length."""
        if self.total != len(self.matches):
            raise ValueError("total must equal len(matches)")
        return self
