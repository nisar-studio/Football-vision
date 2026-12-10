import asyncio
from datetime import datetime, timezone
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.engine.formations import FORMATIONS_BY_NAME
from app.engine.simulator import DeterministicMatchSimulator
from app.models.match_models import (
    Match,
    MatchEventRecord,
    MatchFrameChunk,
    MatchPlayer,
    Team,
)
from app.schemas.match_contract import (
    DataSourceType,
    MatchEvent,
    MatchEventType,
    MatchListResponse,
    MatchStatus,
    MatchSummary,
    MatchTickFrame,
    PitchPosition,
    RuleVerdict,
    TeamSide,
)

TICKS_PER_CHUNK: int = 100  # 10 seconds at 10Hz UMDC keyframe cadence
CHUNK_DURATION_SECONDS: int = 10

router = APIRouter(prefix="/matches", tags=["matches"])


class _StrictAPIModel(BaseModel):
    """Strict request/response contract rejecting unknown fields."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        str_strip_whitespace=True,
    )


class SimulateMatchRequest(_StrictAPIModel):
    """Parameters accepted by POST /api/v1/matches/simulate."""

    seed: int = Field(default=42, ge=0, le=2_147_483_647)
    duration_seconds: int = Field(default=120, ge=10, le=600)
    home_formation: str = Field(default="4-3-3")
    away_formation: str = Field(default="4-2-3-1")
    title: str | None = Field(default=None, min_length=1, max_length=200)

    @field_validator("home_formation", "away_formation")
    @classmethod
    def validate_formation_supported(cls, value: str) -> str:
        """Ensure requested tactical formation exists in engine presets."""
        if value not in FORMATIONS_BY_NAME:
            supported = ", ".join(sorted(FORMATIONS_BY_NAME.keys()))
            raise ValueError(f"Unsupported formation '{value}'. Supported: {supported}")
        return value


class TeamDetail(_StrictAPIModel):
    """Team metadata returned inside match detail payloads."""

    team_id: str
    name: str
    short_code: str
    primary_color: str
    secondary_color: str
    formation: str


class MatchPlayerDetail(_StrictAPIModel):
    """Registered squad member returned inside match detail payloads."""

    player_id: str
    team_id: str
    team: TeamSide
    jersey_number: int
    full_name: str
    position_role: str


class MatchDetailResponse(_StrictAPIModel):
    """Detailed match metadata, clubs, and 22-player lineup."""

    match: MatchSummary
    home_team: TeamDetail
    away_team: TeamDetail
    players: list[MatchPlayerDetail]
    total_chunks: int = Field(..., ge=0)
    chunk_duration_seconds: int = Field(default=CHUNK_DURATION_SECONDS, ge=1)
    ticks_per_chunk: int = Field(default=TICKS_PER_CHUNK, ge=1)
    data_source: DataSourceType


class MatchFrameChunkPayload(_StrictAPIModel):
    """Single 10-second chunk of ordered 10Hz UMDC match frames."""

    chunk_index: int = Field(..., ge=0)
    start_tick: int = Field(..., ge=0)
    end_tick: int = Field(..., ge=0)
    frame_count: int = Field(..., ge=0)
    data_source: DataSourceType
    frames: list[MatchTickFrame]


class MatchFramesResponse(_StrictAPIModel):
    """Ordered range of 10-second match frame chunks for progressive playback."""

    match_id: str
    from_chunk: int = Field(..., ge=0)
    to_chunk: int = Field(..., ge=0)
    total_chunks: int = Field(..., ge=0)
    frame_rate_hz: int = Field(..., ge=1)
    data_source: DataSourceType
    chunks: list[MatchFrameChunkPayload]


class MatchEventsResponse(_StrictAPIModel):
    """Chronological discrete events for a persisted match."""

    match_id: str
    total: int = Field(..., ge=0)
    data_source: DataSourceType
    events: list[MatchEvent]


def _ensure_utc(dt: datetime) -> datetime:
    """Ensure SQLite naive datetimes normalize cleanly to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _to_match_summary(record: Match) -> MatchSummary:
    """Convert an ORM Match row into a strict UMDC MatchSummary."""
    return MatchSummary(
        match_id=record.match_id,
        title=record.title,
        competition=record.competition,
        season=record.season,
        kickoff_utc=_ensure_utc(record.kickoff_utc),
        home_team=record.home_team_name,
        away_team=record.away_team_name,
        home_score=record.home_score,
        away_score=record.away_score,
        status=MatchStatus(record.status),
        duration_seconds=record.duration_seconds,
        frame_rate_hz=record.frame_rate_hz,
        total_frames=record.total_frames,
        data_source=DataSourceType(record.data_source),
    )


async def _get_or_create_team(
    db: AsyncSession,
    team_id: str,
    name: str,
    short_code: str,
    primary_color: str,
    secondary_color: str,
) -> Team:
    """Fetch an existing Team row or insert it into the active session."""
    result = await db.execute(select(Team).where(Team.team_id == team_id))
    existing = result.scalar_one_or_none()
    if existing is not None:
        return existing

    team = Team(
        team_id=team_id,
        name=name,
        short_code=short_code,
        primary_color=primary_color,
        secondary_color=secondary_color,
    )
    db.add(team)
    await db.flush()
    return team


@router.post(
    "/simulate",
    response_model=MatchSummary,
    status_code=status.HTTP_201_CREATED,
)
async def simulate_match(
    payload: SimulateMatchRequest,
    db: AsyncSession = Depends(get_db),
) -> MatchSummary:
    """Run deterministic 10Hz match simulation and persist match, lineups, chunks, and events."""
    match_id = f"sim-{payload.seed}-{payload.duration_seconds}s-{uuid.uuid4().hex[:8]}"
    simulator = DeterministicMatchSimulator(
        seed=payload.seed,
        duration_seconds=payload.duration_seconds,
        home_formation=payload.home_formation,
        away_formation=payload.away_formation,
        match_id=match_id,
    )
    sim_result = await asyncio.to_thread(simulator.simulate)

    summary = sim_result.summary
    if payload.title:
        summary = summary.model_copy(update={"title": payload.title})
    summary = summary.model_copy(update={"data_source": DataSourceType.SIMULATED})

    home_slug = payload.home_formation.replace("-", "")
    away_slug = payload.away_formation.replace("-", "")
    home_team = await _get_or_create_team(
        db=db,
        team_id=f"home-{home_slug}",
        name=summary.home_team,
        short_code="HOM",
        primary_color="#00A3FF",
        secondary_color="#0F172A",
    )
    away_team = await _get_or_create_team(
        db=db,
        team_id=f"away-{away_slug}",
        name=summary.away_team,
        short_code="AWY",
        primary_color="#F4F4F5",
        secondary_color="#18181B",
    )

    chunk_rows: list[MatchFrameChunk] = []
    for chunk_index, start_idx in enumerate(range(0, len(sim_result.frames), TICKS_PER_CHUNK)):
        slice_frames = sim_result.frames[start_idx : start_idx + TICKS_PER_CHUNK]
        chunk_rows.append(
            MatchFrameChunk(
                match_id=match_id,
                chunk_index=chunk_index,
                start_tick=slice_frames[0].tick,
                end_tick=slice_frames[-1].tick,
                frame_count=len(slice_frames),
                data_source=DataSourceType.SIMULATED.value,
                frames_json=[frame.model_dump(mode="json") for frame in slice_frames],
            )
        )

    match_row = Match(
        match_id=match_id,
        title=summary.title,
        competition=summary.competition,
        season=summary.season,
        kickoff_utc=summary.kickoff_utc,
        home_team_id=home_team.team_id,
        away_team_id=away_team.team_id,
        home_team_name=summary.home_team,
        away_team_name=summary.away_team,
        home_formation=payload.home_formation,
        away_formation=payload.away_formation,
        home_score=summary.home_score,
        away_score=summary.away_score,
        status=summary.status.value,
        duration_seconds=summary.duration_seconds,
        frame_rate_hz=summary.frame_rate_hz,
        total_frames=summary.total_frames,
        total_chunks=len(chunk_rows),
        seed=payload.seed,
        data_source=DataSourceType.SIMULATED.value,
    )
    db.add(match_row)

    player_rows = [
        MatchPlayer(
            match_id=match_id,
            player_id=player.player_id,
            team_id=home_team.team_id if player.team == TeamSide.HOME else away_team.team_id,
            team_side=player.team.value,
            jersey_number=player.jersey_number,
            full_name=player.full_name,
            position_role=player.role,
        )
        for player in simulator.players
    ]
    db.add_all(player_rows)
    db.add_all(chunk_rows)

    event_rows = [
        MatchEventRecord(
            event_id=event.event_id,
            match_id=match_id,
            tick=event.tick,
            timestamp_ms=event.timestamp_ms,
            period=event.period,
            match_clock_seconds=event.match_clock_seconds,
            event_type=event.event_type.value,
            team_side=event.team.value if event.team else None,
            primary_player_id=event.primary_player_id,
            secondary_player_id=event.secondary_player_id,
            position_json=event.position.model_dump(mode="json") if event.position else None,
            xg=event.xg,
            verdict_json=event.verdict.model_dump(mode="json") if event.verdict else None,
            description=event.description,
            data_source=DataSourceType.SIMULATED.value,
        )
        for event in sim_result.events
    ]
    db.add_all(event_rows)

    await db.commit()
    return summary


@router.get("", response_model=MatchListResponse)
async def list_matches(
    db: AsyncSession = Depends(get_db),
) -> MatchListResponse:
    """Return all persisted Football Vision matches ordered newest first."""
    result = await db.execute(
        select(Match).order_by(Match.created_at.desc(), Match.match_id.desc())
    )
    rows = result.scalars().all()
    summaries = [_to_match_summary(row) for row in rows]
    return MatchListResponse(matches=summaries, total=len(summaries))


@router.get("/{match_id}", response_model=MatchDetailResponse)
async def get_match_detail(
    match_id: str,
    db: AsyncSession = Depends(get_db),
) -> MatchDetailResponse:
    """Return persisted match metadata, club details, and 22-player squad sheet."""
    stmt = (
        select(Match)
        .options(
            selectinload(Match.home_team_rel),
            selectinload(Match.away_team_rel),
            selectinload(Match.players),
        )
        .where(Match.match_id == match_id)
    )
    result = await db.execute(stmt)
    row = result.scalar_one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found.",
        )

    return MatchDetailResponse(
        match=_to_match_summary(row),
        home_team=TeamDetail(
            team_id=row.home_team_rel.team_id,
            name=row.home_team_rel.name,
            short_code=row.home_team_rel.short_code,
            primary_color=row.home_team_rel.primary_color,
            secondary_color=row.home_team_rel.secondary_color,
            formation=row.home_formation,
        ),
        away_team=TeamDetail(
            team_id=row.away_team_rel.team_id,
            name=row.away_team_rel.name,
            short_code=row.away_team_rel.short_code,
            primary_color=row.away_team_rel.primary_color,
            secondary_color=row.away_team_rel.secondary_color,
            formation=row.away_formation,
        ),
        players=[
            MatchPlayerDetail(
                player_id=player.player_id,
                team_id=player.team_id,
                team=TeamSide(player.team_side),
                jersey_number=player.jersey_number,
                full_name=player.full_name,
                position_role=player.position_role,
            )
            for player in row.players
        ],
        total_chunks=row.total_chunks,
        chunk_duration_seconds=CHUNK_DURATION_SECONDS,
        ticks_per_chunk=TICKS_PER_CHUNK,
        data_source=DataSourceType(row.data_source),
    )


@router.get("/{match_id}/frames", response_model=MatchFramesResponse)
async def get_match_frames(
    match_id: str,
    from_chunk: int = Query(default=0, ge=0),
    to_chunk: int = Query(default=12, ge=0),
    db: AsyncSession = Depends(get_db),
) -> MatchFramesResponse:
    """Return ordered 10-second UMDC frame chunks within [from_chunk, to_chunk]."""
    if to_chunk < from_chunk:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Query parameter 'to_chunk' must be greater than or equal to 'from_chunk'.",
        )

    match_row = (
        await db.execute(select(Match).where(Match.match_id == match_id))
    ).scalar_one_or_none()
    if match_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found.",
        )

    chunk_stmt = (
        select(MatchFrameChunk)
        .where(
            MatchFrameChunk.match_id == match_id,
            MatchFrameChunk.chunk_index >= from_chunk,
            MatchFrameChunk.chunk_index <= to_chunk,
        )
        .order_by(MatchFrameChunk.chunk_index.asc())
    )
    chunks = (await db.execute(chunk_stmt)).scalars().all()

    return MatchFramesResponse(
        match_id=match_id,
        from_chunk=from_chunk,
        to_chunk=to_chunk,
        total_chunks=match_row.total_chunks,
        frame_rate_hz=match_row.frame_rate_hz,
        data_source=DataSourceType(match_row.data_source),
        chunks=[
            MatchFrameChunkPayload(
                chunk_index=chunk.chunk_index,
                start_tick=chunk.start_tick,
                end_tick=chunk.end_tick,
                frame_count=chunk.frame_count,
                data_source=DataSourceType(chunk.data_source),
                frames=[MatchTickFrame.model_validate(frame) for frame in chunk.frames_json],
            )
            for chunk in chunks
        ],
    )


@router.get("/{match_id}/events", response_model=MatchEventsResponse)
async def get_match_events(
    match_id: str,
    db: AsyncSession = Depends(get_db),
) -> MatchEventsResponse:
    """Return chronological discrete match events for a persisted match."""
    match_row = (
        await db.execute(select(Match).where(Match.match_id == match_id))
    ).scalar_one_or_none()
    if match_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found.",
        )

    event_stmt = (
        select(MatchEventRecord)
        .where(MatchEventRecord.match_id == match_id)
        .order_by(MatchEventRecord.tick.asc(), MatchEventRecord.id.asc())
    )
    records = (await db.execute(event_stmt)).scalars().all()

    events = [
        MatchEvent(
            event_id=record.event_id,
            match_id=record.match_id,
            tick=record.tick,
            timestamp_ms=record.timestamp_ms,
            period=record.period,
            match_clock_seconds=record.match_clock_seconds,
            event_type=MatchEventType(record.event_type),
            team=TeamSide(record.team_side) if record.team_side else None,
            primary_player_id=record.primary_player_id,
            secondary_player_id=record.secondary_player_id,
            position=(
                PitchPosition.model_validate(record.position_json)
                if record.position_json
                else None
            ),
            xg=record.xg,
            verdict=(
                RuleVerdict.model_validate(record.verdict_json)
                if record.verdict_json
                else None
            ),
            description=record.description,
            data_source=DataSourceType(record.data_source),
        )
        for record in records
    ]

    return MatchEventsResponse(
        match_id=match_id,
        total=len(events),
        data_source=DataSourceType(match_row.data_source),
        events=events,
    )
