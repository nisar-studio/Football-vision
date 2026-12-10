import asyncio
from datetime import datetime, timezone

from fastapi.testclient import TestClient
import httpx
import pytest
from pydantic import ValidationError

import app.models.match_models  # noqa: F401
from app.core.config import Settings
from app.core.database import Base, create_async_engine_from_url, get_db
from app.main import app
from app.schemas.match_contract import (
    AnimationState,
    BallFrame,
    DataSourceType,
    MatchEvent,
    MatchEventType,
    MatchListResponse,
    MatchStatus,
    MatchSummary,
    MatchTickFrame,
    PitchPosition,
    PlayerFrame,
    RuleVerdict,
    TeamSide,
    Vector3,
)

client = TestClient(app)


def test_health_endpoint() -> None:
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "football-vision-api",
        "version": "0.1.0",
    }


def test_matches_endpoint_returns_empty_list() -> None:
    async def _check_empty_matches() -> None:
        from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

        test_engine = create_async_engine_from_url("sqlite+aiosqlite:///:memory:")
        async with test_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        session_factory = async_sessionmaker(
            bind=test_engine,
            class_=AsyncSession,
            expire_on_commit=False,
        )

        async def _override_get_db():
            async with session_factory() as session:
                yield session

        app.dependency_overrides[get_db] = _override_get_db
        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as async_client:
                response = await async_client.get("/api/v1/matches")
            assert response.status_code == 200
            payload = response.json()
            assert payload == {"matches": [], "total": 0}
            validated = MatchListResponse.model_validate(payload)
            assert validated.total == 0
            assert validated.matches == []
        finally:
            app.dependency_overrides.clear()
            await test_engine.dispose()

    asyncio.run(_check_empty_matches())


def test_cors_header_for_local_vite_origin() -> None:
    response = client.get(
        "/api/v1/health",
        headers={"Origin": "http://localhost:5173"},
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_settings_parses_comma_separated_cors_origins() -> None:
    cfg = Settings(
        _env_file=None,
        APP_ENV="development",
        CORS_ORIGINS="http://localhost:5173,http://127.0.0.1:5173",
    )
    assert cfg.app_env == "development"
    assert cfg.cors_origins == ["http://localhost:5173", "http://127.0.0.1:5173"]


def test_umdc_tick_frame_and_summary_valid_roundtrip() -> None:
    verdict = RuleVerdict(
        verdict_id="vrd-001",
        rule_code="LAW_11_OFFSIDE",
        is_infringement=False,
        outcome="ONSIDE",
        benefiting_team=TeamSide.HOME,
        confidence=0.98,
        explanation="Attacker level with second-last defender at pass release.",
        key_metrics={"offside_margin_m": 0.18},
    )
    event = MatchEvent(
        event_id="evt-001",
        match_id="match-001",
        tick=10,
        timestamp_ms=1000,
        period=1,
        match_clock_seconds=1.0,
        event_type=MatchEventType.PASS,
        team=TeamSide.HOME,
        primary_player_id="home-9",
        secondary_player_id="home-10",
        position=PitchPosition(x=12.5, y=0.0, z=-4.2),
        xg=0.05,
        verdict=verdict,
        description="Through pass into half-space.",
        data_source=DataSourceType.SIMULATED,
    )
    player = PlayerFrame(
        player_id="home-9",
        team=TeamSide.HOME,
        jersey_number=9,
        role="ST",
        position=PitchPosition(x=12.5, y=0.0, z=-4.2),
        velocity=Vector3(x=6.4, y=0.0, z=1.1),
        facing_yaw_rad=0.17,
        stamina=0.95,
        animation_state=AnimationState.SPRINT,
        has_ball=True,
    )
    ball = BallFrame(
        position=PitchPosition(x=13.0, y=0.11, z=-4.1),
        velocity=Vector3(x=18.2, y=1.4, z=2.0),
        spin=Vector3(x=0.0, y=4.5, z=0.0),
        in_play=True,
        last_touch_player_id="home-9",
        last_touch_team=TeamSide.HOME,
    )
    frame = MatchTickFrame(
        match_id="match-001",
        tick=10,
        timestamp_ms=1000,
        period=1,
        match_clock_seconds=1.0,
        home_score=0,
        away_score=0,
        ball=ball,
        players=[player],
        events=[event],
        verdicts=[verdict],
        data_source=DataSourceType.SIMULATED,
    )
    summary = MatchSummary(
        match_id="match-001",
        title="Home FC vs Away United",
        competition="Tactical Lab",
        season="2026/27",
        kickoff_utc=datetime(2026, 12, 10, 14, 0, tzinfo=timezone.utc),
        home_team="Home FC",
        away_team="Away United",
        home_score=0,
        away_score=0,
        status=MatchStatus.SIMULATED,
        duration_seconds=5400.0,
        frame_rate_hz=10,
        total_frames=54000,
        data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
    )

    assert MatchTickFrame.model_validate_json(frame.model_dump_json()) == frame
    assert MatchSummary.model_validate_json(summary.model_dump_json()) == summary
    assert DataSourceType.LIVE_EVENTS.value == "LIVE_EVENTS"


def test_umdc_rejects_invalid_coordinates_extra_fields_and_duplicate_players() -> None:
    with pytest.raises(ValidationError):
        PitchPosition(x=100.0, y=0.0, z=0.0)

    with pytest.raises(ValidationError):
        PitchPosition(x=0.0, y=-0.5, z=0.0)

    with pytest.raises(ValidationError):
        BallFrame(
            position=PitchPosition(x=0.0, y=0.11, z=0.0),
            unexpected_field="reject-me",  # type: ignore[call-arg]
        )

    player = PlayerFrame(
        player_id="home-1",
        team=TeamSide.HOME,
        jersey_number=1,
        position=PitchPosition(x=-48.0, y=0.0, z=0.0),
    )
    with pytest.raises(ValidationError):
        MatchTickFrame(
            match_id="match-001",
            tick=0,
            timestamp_ms=0,
            period=1,
            match_clock_seconds=0.0,
            home_score=0,
            away_score=0,
            ball=BallFrame(position=PitchPosition(x=0.0, y=0.11, z=0.0)),
            players=[player, player],
            data_source=DataSourceType.SIMULATED,
        )
