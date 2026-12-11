from datetime import datetime
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.match_contract import DataSourceType, TeamSide

HEATMAP_COLS_X: int = 21
HEATMAP_ROWS_Z: int = 14
PITCH_LENGTH_M: float = 105.0
PITCH_WIDTH_M: float = 68.0


class _StrictAnalyticsModel(BaseModel):
    """Strict analytics response contract rejecting unknown fields or NaN values."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        validate_assignment=True,
        str_strip_whitespace=True,
    )


def _validate_heatmap_matrix(
    name: str,
    matrix: list[list[float]],
    expected_cols_x: int,
    expected_rows_z: int,
) -> None:
    """Validate 21 x 14 matrix dimensions and [0.0, 1.0] normalized bounds."""
    if len(matrix) != expected_cols_x:
        raise ValueError(
            f"Heatmap '{name}' expected {expected_cols_x} X-columns, got {len(matrix)}."
        )
    for ix, col in enumerate(matrix):
        if len(col) != expected_rows_z:
            raise ValueError(
                f"Heatmap '{name}' column {ix} expected {expected_rows_z} Z-rows, got {len(col)}."
            )
        for iz, val in enumerate(col):
            if val < 0.0 or val > 1.0:
                raise ValueError(
                    f"Heatmap '{name}' cell [{ix}][{iz}] value {val} outside [0.0, 1.0]."
                )


class SpatialHeatmaps(_StrictAnalyticsModel):
    """Normalized 21 x 14 pitch density grids for teams and individual players."""

    cols_x: int = Field(default=HEATMAP_COLS_X, ge=1)
    rows_z: int = Field(default=HEATMAP_ROWS_Z, ge=1)
    pitch_length_m: float = Field(default=PITCH_LENGTH_M, gt=0.0)
    pitch_width_m: float = Field(default=PITCH_WIDTH_M, gt=0.0)
    home_team: list[list[float]]
    away_team: list[list[float]]
    players: dict[str, list[list[float]]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_matrices(self) -> "SpatialHeatmaps":
        """Enforce exact cols_x x rows_z dimensions and [0.0, 1.0] range on every grid."""
        _validate_heatmap_matrix("home_team", self.home_team, self.cols_x, self.rows_z)
        _validate_heatmap_matrix("away_team", self.away_team, self.cols_x, self.rows_z)
        for player_id, matrix in self.players.items():
            _validate_heatmap_matrix(
                f"players[{player_id}]",
                matrix,
                self.cols_x,
                self.rows_z,
            )
        return self


class PassNetworkNode(_StrictAnalyticsModel):
    """Per-player spatial node anchored at average pitch position."""

    player_id: str = Field(..., min_length=1)
    team: TeamSide
    jersey_number: int = Field(..., ge=1, le=99)
    role: str | None = None
    full_name: str | None = None
    avg_x: float
    avg_z: float
    touch_count: int = Field(..., ge=0)
    passes_made: int = Field(..., ge=0)
    passes_received: int = Field(..., ge=0)


class PassNetworkEdge(_StrictAnalyticsModel):
    """Directed pass volume between two teammates computed from PASS events."""

    from_player_id: str = Field(..., min_length=1)
    to_player_id: str = Field(..., min_length=1)
    pass_count: int = Field(..., ge=1)


class TeamPassingNetwork(_StrictAnalyticsModel):
    """Single-team passing graph containing average player nodes and weighted edges."""

    team: TeamSide
    total_passes: int = Field(..., ge=0)
    nodes: list[PassNetworkNode] = Field(default_factory=list)
    edges: list[PassNetworkEdge] = Field(default_factory=list)


class PassingNetworksPayload(_StrictAnalyticsModel):
    """Paired Home and Away team passing networks."""

    home: TeamPassingNetwork
    away: TeamPassingNetwork


class ShotMapEntry(_StrictAnalyticsModel):
    """Shot coordinate, geometric goal-mouth angle, distance, and deterministic xG."""

    event_id: str = Field(..., min_length=1)
    tick: int = Field(..., ge=0)
    match_clock_seconds: float = Field(..., ge=0.0)
    team: TeamSide
    player_id: str | None = None
    x: float
    z: float
    distance_to_goal_m: float = Field(..., ge=0.0)
    goal_angle_rad: float = Field(..., ge=0.0, le=math.pi + 1e-6)
    xg: float = Field(..., ge=0.01, le=0.95)
    is_goal: bool = False
    is_on_target: bool = False
    outcome: Literal["GOAL", "SAVED", "OFF_TARGET"]


class TeamSummaryStats(_StrictAnalyticsModel):
    """Deterministic team telemetry aggregates derived strictly from frames and events."""

    possession_pct: float = Field(..., ge=0.0, le=100.0)
    possession_ticks: int = Field(..., ge=0)
    xg: float = Field(..., ge=0.0)
    goals: int = Field(..., ge=0)
    total_passes: int = Field(..., ge=0)
    shots: int = Field(..., ge=0)
    shots_on_target: int = Field(..., ge=0)
    fouls_committed: int = Field(..., ge=0)
    offsides: int = Field(..., ge=0)
    yellow_cards: int = Field(..., ge=0)
    red_cards: int = Field(..., ge=0)


class MatchAnalyticsResponse(_StrictAnalyticsModel):
    """Canonical match tactical analytics payload persisted and served by FastAPI."""

    match_id: str = Field(..., min_length=1)
    possession_home: float = Field(..., ge=0.0, le=100.0)
    possession_away: float = Field(..., ge=0.0, le=100.0)
    xg_home: float = Field(..., ge=0.0)
    xg_away: float = Field(..., ge=0.0)
    heatmaps: SpatialHeatmaps
    passing_networks: PassingNetworksPayload
    shot_map: list[ShotMapEntry] = Field(default_factory=list)
    home_stats: TeamSummaryStats
    away_stats: TeamSummaryStats
    total_ticks_analyzed: int = Field(..., ge=0)
    computed_at: datetime
    data_source: DataSourceType

    @model_validator(mode="after")
    def validate_possession_sum(self) -> "MatchAnalyticsResponse":
        """Guarantee possession_home + possession_away equals 100.0."""
        total = self.possession_home + self.possession_away
        if abs(total - 100.0) > 1e-6:
            raise ValueError(
                f"Possession percentages must sum to 100.0, got {total}."
            )
        return self
