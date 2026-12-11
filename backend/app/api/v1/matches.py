import asyncio
from collections.abc import Sequence
from datetime import datetime, timezone
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.adapters.base import (
    FrameChunkPayload,
    LineupPlayerPayload,
    NormalizedTeamPayload,
)
from app.analytics import compute_match_analytics
from app.core.database import get_db
from app.engine.formations import FORMATIONS_BY_NAME
from app.engine.scenarios import SCENARIOS_BY_ID, run_rule_vision_scenario
from app.engine.simulator import (
    DeterministicMatchSimulator,
    SimPlayer,
    SimulationResult,
)
from app.models.match_models import (
    Match,
    MatchAnalytics,
    MatchEventRecord,
    MatchFrameChunk,
    MatchPlayer,
    Team,
)
from app.rules.ifab_registry import IfabLawEntry, get_law
from app.schemas.analytics_schemas import (
    MatchAnalyticsResponse,
    PassingNetworksPayload,
    ShotMapEntry,
    SpatialHeatmaps,
    TeamSummaryStats,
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


class ReplayWindow(_StrictAPIModel):
    """Recommended 10Hz tick window and freeze frame for VAR / Rule Vision replay."""

    start_tick: int = Field(..., ge=0)
    end_tick: int = Field(..., ge=0)
    freeze_tick: int = Field(..., ge=0)


class RuleVerdictDetail(_StrictAPIModel):
    """Normalized rule verdict geometry and decision payload for incident inspection."""

    verdict_id: str
    rule_code: str
    is_infringement: bool
    decision: str
    outcome: str
    sanction: str
    benefiting_team: TeamSide | None = None
    offending_player_id: str | None = None
    confidence: float = Field(..., ge=0.0, le=1.0)
    explanation: str
    ifab_laws: list[str]
    cited_laws: list[str]
    freeze_tick: int = Field(..., ge=0)
    defender_line_x: float | None = None
    attacker_x: float | None = None
    margin_cm: float | None = None
    contact_x: float | None = None
    contact_z: float | None = None
    in_penalty_area: bool | None = None
    key_metrics: dict[str, float | int | str | bool] = Field(default_factory=dict)


class IncidentInspectionResponse(_StrictAPIModel):
    """Complete Rule Vision breakdown returned by GET /matches/{id}/incidents/{event_id}."""

    match_id: str
    event: MatchEvent
    rule_verdict: RuleVerdictDetail | None = None
    ifab_laws: list[IfabLawEntry]
    replay_window: ReplayWindow
    data_source: DataSourceType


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


def _record_to_match_event(record: MatchEventRecord) -> MatchEvent:
    """Hydrate a persisted MatchEventRecord ORM row into a strict UMDC MatchEvent."""
    return MatchEvent(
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
        is_key_incident=record.is_key_incident,
        verdict=(
            RuleVerdict.model_validate(record.verdict_json)
            if record.verdict_json
            else None
        ),
        description=record.description,
        data_source=DataSourceType(record.data_source),
    )


def _analytics_to_orm_row(analytics: MatchAnalyticsResponse) -> MatchAnalytics:
    """Serialize a strict MatchAnalyticsResponse into a MatchAnalytics ORM row."""
    return MatchAnalytics(
        match_id=analytics.match_id,
        possession_home=analytics.possession_home,
        possession_away=analytics.possession_away,
        xg_home=analytics.xg_home,
        xg_away=analytics.xg_away,
        total_ticks_analyzed=analytics.total_ticks_analyzed,
        heatmaps_json=analytics.heatmaps.model_dump(mode="json"),
        passing_networks_json=analytics.passing_networks.model_dump(mode="json"),
        shot_map_json=[entry.model_dump(mode="json") for entry in analytics.shot_map],
        team_stats_json={
            "home": analytics.home_stats.model_dump(mode="json"),
            "away": analytics.away_stats.model_dump(mode="json"),
        },
        data_source=analytics.data_source.value,
        computed_at=analytics.computed_at,
    )


def _orm_row_to_analytics(row: MatchAnalytics) -> MatchAnalyticsResponse:
    """Hydrate a persisted MatchAnalytics ORM row into a MatchAnalyticsResponse."""
    return MatchAnalyticsResponse(
        match_id=row.match_id,
        possession_home=row.possession_home,
        possession_away=row.possession_away,
        xg_home=row.xg_home,
        xg_away=row.xg_away,
        heatmaps=SpatialHeatmaps.model_validate(row.heatmaps_json),
        passing_networks=PassingNetworksPayload.model_validate(
            row.passing_networks_json
        ),
        shot_map=[ShotMapEntry.model_validate(item) for item in row.shot_map_json],
        home_stats=TeamSummaryStats.model_validate(row.team_stats_json["home"]),
        away_stats=TeamSummaryStats.model_validate(row.team_stats_json["away"]),
        total_ticks_analyzed=row.total_ticks_analyzed,
        computed_at=_ensure_utc(row.computed_at),
        data_source=DataSourceType(row.data_source),
    )


async def _get_or_create_team(
    db: AsyncSession,
    team_id: str,
    name: str,
    short_code: str,
    primary_color: str,
    secondary_color: str,
) -> Team:
    """Fetch an existing Team row by ID or unique name, or insert it cleanly."""
    result = await db.execute(select(Team).where(Team.team_id == team_id))
    existing = result.scalar_one_or_none()
    if existing is not None:
        return existing

    by_name = await db.execute(select(Team).where(Team.name == name))
    existing_by_name = by_name.scalar_one_or_none()
    if existing_by_name is not None:
        return existing_by_name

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


async def persist_umdc_bundle(
    db: AsyncSession,
    *,
    summary: MatchSummary,
    home_team_info: NormalizedTeamPayload,
    away_team_info: NormalizedTeamPayload,
    lineups: Sequence[LineupPlayerPayload],
    chunks: Sequence[FrameChunkPayload],
    events: Sequence[MatchEvent],
    frames: Sequence[MatchTickFrame] | None = None,
    seed: int | None = None,
) -> MatchSummary:
    """Persist any normalized UMDC match bundle plus precomputed analytics."""
    match_id = summary.match_id
    flat_frames = (
        list(frames)
        if frames is not None
        else [frame for chunk in chunks for frame in chunk.frames]
    )

    home_team = await _get_or_create_team(
        db=db,
        team_id=home_team_info.team_id,
        name=home_team_info.name,
        short_code=home_team_info.short_code,
        primary_color=home_team_info.primary_color,
        secondary_color=home_team_info.secondary_color,
    )
    away_team = await _get_or_create_team(
        db=db,
        team_id=away_team_info.team_id,
        name=away_team_info.name,
        short_code=away_team_info.short_code,
        primary_color=away_team_info.primary_color,
        secondary_color=away_team_info.secondary_color,
    )

    chunk_rows = [
        MatchFrameChunk(
            match_id=match_id,
            chunk_index=chunk.chunk_index,
            start_tick=chunk.start_tick,
            end_tick=chunk.end_tick,
            frame_count=chunk.frame_count,
            data_source=chunk.data_source.value,
            frames_json=[frame.model_dump(mode="json") for frame in chunk.frames],
        )
        for chunk in chunks
    ]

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
        home_formation=home_team_info.formation,
        away_formation=away_team_info.formation,
        home_score=summary.home_score,
        away_score=summary.away_score,
        status=summary.status.value,
        duration_seconds=summary.duration_seconds,
        frame_rate_hz=summary.frame_rate_hz,
        total_frames=summary.total_frames,
        total_chunks=len(chunk_rows),
        seed=seed,
        data_source=summary.data_source.value,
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
            position_role=player.position_role,
        )
        for player in lineups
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
            is_key_incident=event.is_key_incident,
            verdict_json=event.verdict.model_dump(mode="json") if event.verdict else None,
            description=event.description,
            data_source=event.data_source.value,
        )
        for event in events
    ]
    db.add_all(event_rows)

    analytics = await asyncio.to_thread(
        compute_match_analytics,
        match_id=match_id,
        frames=flat_frames,
        events=events,
        data_source=summary.data_source,
        player_names={player.player_id: player.full_name for player in lineups},
    )
    db.add(_analytics_to_orm_row(analytics))

    await db.commit()
    return summary


async def _persist_simulation_result(
    db: AsyncSession,
    sim_result: SimulationResult,
    players: list[SimPlayer],
    home_formation: str,
    away_formation: str,
    seed: int | None,
    title_override: str | None = None,
) -> MatchSummary:
    """Persist any SimulationResult (free-play or curated scenario) into DB cleanly."""
    summary = sim_result.summary
    if title_override:
        summary = summary.model_copy(update={"title": title_override})
    summary = summary.model_copy(update={"data_source": DataSourceType.SIMULATED})

    home_slug = home_formation.replace("-", "")
    away_slug = away_formation.replace("-", "")
    home_info = NormalizedTeamPayload(
        team_id=f"home-{home_slug}",
        name=summary.home_team,
        short_code="HOM",
        primary_color="#00A3FF",
        secondary_color="#0F172A",
        formation=home_formation,
    )
    away_info = NormalizedTeamPayload(
        team_id=f"away-{away_slug}",
        name=summary.away_team,
        short_code="AWY",
        primary_color="#F4F4F5",
        secondary_color="#18181B",
        formation=away_formation,
    )
    chunks = [
        FrameChunkPayload(
            chunk_index=chunk_index,
            start_tick=slice_frames[0].tick,
            end_tick=slice_frames[-1].tick,
            frame_count=len(slice_frames),
            data_source=DataSourceType.SIMULATED,
            frames=slice_frames,
        )
        for chunk_index, start_idx in enumerate(
            range(0, len(sim_result.frames), TICKS_PER_CHUNK)
        )
        for slice_frames in [sim_result.frames[start_idx : start_idx + TICKS_PER_CHUNK]]
    ]
    lineups = [
        LineupPlayerPayload(
            player_id=player.player_id,
            team_id=home_info.team_id if player.team == TeamSide.HOME else away_info.team_id,
            team=player.team,
            jersey_number=player.jersey_number,
            full_name=player.full_name,
            position_role=player.role,
        )
        for player in players
    ]

    return await persist_umdc_bundle(
        db=db,
        summary=summary,
        home_team_info=home_info,
        away_team_info=away_info,
        lineups=lineups,
        chunks=chunks,
        events=sim_result.events,
        frames=sim_result.frames,
        seed=seed,
    )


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

    return await _persist_simulation_result(
        db=db,
        sim_result=sim_result,
        players=simulator.players,
        home_formation=payload.home_formation,
        away_formation=payload.away_formation,
        seed=payload.seed,
        title_override=payload.title,
    )


@router.post(
    "/scenarios/{scenario_id}",
    response_model=MatchSummary,
    status_code=status.HTTP_201_CREATED,
)
async def run_scenario_endpoint(
    scenario_id: str,
    db: AsyncSession = Depends(get_db),
) -> MatchSummary:
    """Run a curated deterministic Rule Vision scenario and persist to DB."""
    if scenario_id not in SCENARIOS_BY_ID:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Rule Vision scenario '{scenario_id}' not found.",
        )

    match_id = f"scen-{scenario_id}-{uuid.uuid4().hex[:8]}"
    sim_result, players = await asyncio.to_thread(
        run_rule_vision_scenario,
        scenario_id,
        match_id,
    )

    return await _persist_simulation_result(
        db=db,
        sim_result=sim_result,
        players=players,
        home_formation="4-3-3",
        away_formation="4-2-3-1",
        seed=None,
    )


@router.get("", response_model=MatchListResponse)
async def list_matches(
    data_source: DataSourceType | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> MatchListResponse:
    """Return persisted Football Vision matches ordered newest first."""
    stmt = select(Match)
    if data_source is not None:
        stmt = stmt.where(Match.data_source == data_source.value)
    stmt = stmt.order_by(Match.created_at.desc(), Match.match_id.desc())
    result = await db.execute(stmt)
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
    events = [_record_to_match_event(record) for record in records]

    return MatchEventsResponse(
        match_id=match_id,
        total=len(events),
        data_source=DataSourceType(match_row.data_source),
        events=events,
    )


@router.get("/{match_id}/analytics", response_model=MatchAnalyticsResponse)
async def get_match_analytics(
    match_id: str,
    db: AsyncSession = Depends(get_db),
) -> MatchAnalyticsResponse:
    """Return tactical analytics for a match, computing and caching lazily if absent."""
    match_row = (
        await db.execute(select(Match).where(Match.match_id == match_id))
    ).scalar_one_or_none()
    if match_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found.",
        )

    existing = (
        await db.execute(
            select(MatchAnalytics).where(MatchAnalytics.match_id == match_id)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return _orm_row_to_analytics(existing)

    player_rows = (
        await db.execute(select(MatchPlayer).where(MatchPlayer.match_id == match_id))
    ).scalars().all()
    player_names = {p.player_id: p.full_name for p in player_rows}

    chunk_rows = (
        await db.execute(
            select(MatchFrameChunk)
            .where(MatchFrameChunk.match_id == match_id)
            .order_by(MatchFrameChunk.chunk_index.asc())
        )
    ).scalars().all()
    frames = [
        MatchTickFrame.model_validate(frame)
        for chunk in chunk_rows
        for frame in chunk.frames_json
    ]

    event_rows = (
        await db.execute(
            select(MatchEventRecord)
            .where(MatchEventRecord.match_id == match_id)
            .order_by(MatchEventRecord.tick.asc(), MatchEventRecord.id.asc())
        )
    ).scalars().all()
    events = [_record_to_match_event(record) for record in event_rows]

    analytics = await asyncio.to_thread(
        compute_match_analytics,
        match_id=match_id,
        frames=frames,
        events=events,
        data_source=DataSourceType(match_row.data_source),
        player_names=player_names,
    )
    db.add(_analytics_to_orm_row(analytics))
    await db.commit()
    return analytics


@router.get(
    "/{match_id}/incidents/{event_id}",
    response_model=IncidentInspectionResponse,
)
async def get_match_incident_detail(
    match_id: str,
    event_id: str,
    db: AsyncSession = Depends(get_db),
) -> IncidentInspectionResponse:
    """Inspect a Rule Vision incident event with full rule geometry, IFAB laws, and replay window."""
    match_row = (
        await db.execute(select(Match).where(Match.match_id == match_id))
    ).scalar_one_or_none()
    if match_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found.",
        )

    record = (
        await db.execute(
            select(MatchEventRecord).where(
                MatchEventRecord.match_id == match_id,
                MatchEventRecord.event_id == event_id,
            )
        )
    ).scalar_one_or_none()
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Incident event '{event_id}' not found in match '{match_id}'.",
        )

    event = _record_to_match_event(record)
    verdict = event.verdict
    km = verdict.key_metrics if verdict else {}

    def _float_metric(key: str) -> float | None:
        val = km.get(key)
        return float(val) if isinstance(val, (int, float)) and not isinstance(val, bool) else None

    def _bool_metric(key: str) -> bool | None:
        val = km.get(key)
        return val if isinstance(val, bool) else None

    raw_freeze = km.get("freeze_tick", event.tick)
    freeze_tick = int(raw_freeze) if isinstance(raw_freeze, (int, float)) and not isinstance(raw_freeze, bool) else event.tick

    max_tick = max(0, match_row.total_frames - 1)
    start_tick = max(0, min(freeze_tick, event.tick) - 20)
    end_tick = min(max_tick, max(freeze_tick, event.tick) + 30)

    law_entries: list[IfabLawEntry] = []
    rule_verdict_detail: RuleVerdictDetail | None = None
    if verdict is not None:
        for law_id in verdict.cited_laws:
            law = get_law(law_id)
            if law is not None:
                law_entries.append(law)

        d_line = _float_metric("defender_line_x")
        sanction_val = km.get("sanction", "NONE")
        rule_verdict_detail = RuleVerdictDetail(
            verdict_id=verdict.verdict_id,
            rule_code=verdict.rule_code,
            is_infringement=verdict.is_infringement,
            decision=verdict.outcome,
            outcome=verdict.outcome,
            sanction=str(sanction_val),
            benefiting_team=verdict.benefiting_team,
            offending_player_id=verdict.offending_player_id,
            confidence=verdict.confidence,
            explanation=verdict.explanation,
            ifab_laws=list(verdict.cited_laws),
            cited_laws=list(verdict.cited_laws),
            freeze_tick=freeze_tick,
            defender_line_x=d_line if d_line is not None else _float_metric("offside_line_x"),
            attacker_x=_float_metric("attacker_x"),
            margin_cm=_float_metric("margin_cm"),
            contact_x=_float_metric("contact_x"),
            contact_z=_float_metric("contact_z"),
            in_penalty_area=_bool_metric("in_penalty_area"),
            key_metrics=dict(km),
        )

    return IncidentInspectionResponse(
        match_id=match_id,
        event=event,
        rule_verdict=rule_verdict_detail,
        ifab_laws=law_entries,
        replay_window=ReplayWindow(
            start_tick=start_tick,
            end_tick=end_tick,
            freeze_tick=freeze_tick,
        ),
        data_source=DataSourceType(match_row.data_source),
    )
