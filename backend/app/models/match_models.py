from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    false,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.schemas.match_contract import DataSourceType, MatchStatus

# Native JSONB on PostgreSQL, standard JSON on SQLite for isolated async tests.
JSONPayload = JSON().with_variant(JSONB(), "postgresql")


class Team(Base):
    """Club / tactical squad metadata persisted across matches."""

    __tablename__ = "teams"

    team_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    short_code: Mapped[str] = mapped_column(String(12), nullable=False)
    primary_color: Mapped[str] = mapped_column(String(16), nullable=False)
    secondary_color: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )


class Match(Base):
    """Persisted UMDC match header linking teams, chunked frames, and events."""

    __tablename__ = "matches"

    match_id: Mapped[str] = mapped_column(String(96), primary_key=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    competition: Mapped[str] = mapped_column(String(120), nullable=False)
    season: Mapped[str | None] = mapped_column(String(32), nullable=True)
    kickoff_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    home_team_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("teams.team_id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    away_team_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("teams.team_id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    home_team_name: Mapped[str] = mapped_column(String(120), nullable=False)
    away_team_name: Mapped[str] = mapped_column(String(120), nullable=False)
    home_formation: Mapped[str] = mapped_column(String(16), nullable=False, default="4-3-3")
    away_formation: Mapped[str] = mapped_column(String(16), nullable=False, default="4-2-3-1")
    home_score: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    away_score: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=MatchStatus.SIMULATED.value,
    )
    duration_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    frame_rate_hz: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    total_frames: Mapped[int] = mapped_column(Integer, nullable=False)
    total_chunks: Mapped[int] = mapped_column(Integer, nullable=False)
    seed: Mapped[int | None] = mapped_column(Integer, nullable=True)
    data_source: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=DataSourceType.SIMULATED.value,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
        index=True,
    )

    home_team_rel: Mapped["Team"] = relationship(foreign_keys=[home_team_id])
    away_team_rel: Mapped["Team"] = relationship(foreign_keys=[away_team_id])
    players: Mapped[list["MatchPlayer"]] = relationship(
        back_populates="match",
        cascade="all, delete-orphan",
        order_by="(MatchPlayer.team_side, MatchPlayer.jersey_number)",
    )
    frame_chunks: Mapped[list["MatchFrameChunk"]] = relationship(
        back_populates="match",
        cascade="all, delete-orphan",
        order_by="MatchFrameChunk.chunk_index",
    )
    events: Mapped[list["MatchEventRecord"]] = relationship(
        back_populates="match",
        cascade="all, delete-orphan",
        order_by="(MatchEventRecord.tick, MatchEventRecord.id)",
    )
    analytics: Mapped["MatchAnalytics | None"] = relationship(
        back_populates="match",
        cascade="all, delete-orphan",
        uselist=False,
    )
    ai_explanations: Mapped[list["AIExplanation"]] = relationship(
        back_populates="match",
        cascade="all, delete-orphan",
        order_by="AIExplanation.created_at.desc()",
    )


class MatchPlayer(Base):
    """22-player squad sheet registered for a specific match."""

    __tablename__ = "match_players"
    __table_args__ = (
        UniqueConstraint("match_id", "player_id", name="uq_match_player_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    match_id: Mapped[str] = mapped_column(
        String(96),
        ForeignKey("matches.match_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    player_id: Mapped[str] = mapped_column(String(64), nullable=False)
    team_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("teams.team_id", ondelete="RESTRICT"),
        nullable=False,
    )
    team_side: Mapped[str] = mapped_column(String(8), nullable=False)
    jersey_number: Mapped[int] = mapped_column(Integer, nullable=False)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    position_role: Mapped[str] = mapped_column(String(16), nullable=False)

    match: Mapped["Match"] = relationship(back_populates="players")


class MatchFrameChunk(Base):
    """Chunked 10-second windows (up to 100 UMDC frames per row) for progressive playback."""

    __tablename__ = "match_frame_chunks"
    __table_args__ = (
        UniqueConstraint("match_id", "chunk_index", name="uq_match_chunk_index"),
        Index("ix_match_frame_chunks_match_chunk", "match_id", "chunk_index"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    match_id: Mapped[str] = mapped_column(
        String(96),
        ForeignKey("matches.match_id", ondelete="CASCADE"),
        nullable=False,
    )
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    start_tick: Mapped[int] = mapped_column(Integer, nullable=False)
    end_tick: Mapped[int] = mapped_column(Integer, nullable=False)
    frame_count: Mapped[int] = mapped_column(Integer, nullable=False)
    data_source: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=DataSourceType.SIMULATED.value,
    )
    frames_json: Mapped[list[dict[str, Any]]] = mapped_column(JSONPayload, nullable=False)

    match: Mapped["Match"] = relationship(back_populates="frame_chunks")


class MatchEventRecord(Base):
    """Discrete UMDC match events indexed by match and simulation tick."""

    __tablename__ = "match_events"
    __table_args__ = (
        UniqueConstraint("match_id", "event_id", name="uq_match_event_id"),
        Index("ix_match_events_match_tick", "match_id", "tick"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    event_id: Mapped[str] = mapped_column(String(96), nullable=False)
    match_id: Mapped[str] = mapped_column(
        String(96),
        ForeignKey("matches.match_id", ondelete="CASCADE"),
        nullable=False,
    )
    tick: Mapped[int] = mapped_column(Integer, nullable=False)
    timestamp_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    period: Mapped[int] = mapped_column(Integer, nullable=False)
    match_clock_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    team_side: Mapped[str | None] = mapped_column(String(8), nullable=True)
    primary_player_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    secondary_player_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    position_json: Mapped[dict[str, Any] | None] = mapped_column(JSONPayload, nullable=True)
    xg: Mapped[float | None] = mapped_column(Float, nullable=True)
    is_key_incident: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    verdict_json: Mapped[dict[str, Any] | None] = mapped_column(JSONPayload, nullable=True)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=DataSourceType.SIMULATED.value,
    )

    match: Mapped["Match"] = relationship(back_populates="events")


class MatchAnalytics(Base):
    """Persisted deterministic tactical analytics computed from UMDC frames and events."""

    __tablename__ = "match_analytics"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    match_id: Mapped[str] = mapped_column(
        String(96),
        ForeignKey("matches.match_id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    possession_home: Mapped[float] = mapped_column(Float, nullable=False)
    possession_away: Mapped[float] = mapped_column(Float, nullable=False)
    xg_home: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    xg_away: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    total_ticks_analyzed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    heatmaps_json: Mapped[dict[str, Any]] = mapped_column(JSONPayload, nullable=False)
    passing_networks_json: Mapped[dict[str, Any]] = mapped_column(
        JSONPayload, nullable=False
    )
    shot_map_json: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONPayload, nullable=False
    )
    team_stats_json: Mapped[dict[str, Any]] = mapped_column(
        JSONPayload, nullable=False
    )
    data_source: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=DataSourceType.SIMULATED.value,
    )
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    match: Mapped["Match"] = relationship(back_populates="analytics")


class AIExplanation(Base):
    """Cached, auditable AI analyst explanations grounded in deterministic evidence packets."""

    __tablename__ = "ai_explanations"
    __table_args__ = (
        Index(
            "ix_ai_explanations_match_event_hash",
            "match_id",
            "event_id",
            "question_hash",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    match_id: Mapped[str] = mapped_column(
        String(96),
        ForeignKey("matches.match_id", ondelete="CASCADE"),
        nullable=False,
    )
    event_id: Mapped[str | None] = mapped_column(String(96), nullable=True)
    question_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    question_text: Mapped[str] = mapped_column(Text, nullable=False)
    evidence_packet: Mapped[dict[str, Any]] = mapped_column(JSONPayload, nullable=False)
    response_payload: Mapped[dict[str, Any]] = mapped_column(JSONPayload, nullable=False)
    model_name: Mapped[str] = mapped_column(String(120), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    match: Mapped["Match"] = relationship(back_populates="ai_explanations")
