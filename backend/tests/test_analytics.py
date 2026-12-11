import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import datetime, timezone
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.analytics import (
    compute_match_analytics,
    compute_passing_networks,
    compute_possession,
    compute_shot_xg,
    compute_spatial_heatmaps,
)
from app.core.database import Base, create_async_engine_from_url, get_db
from app.engine.simulator import DeterministicMatchSimulator
from app.main import app
from app.models.match_models import MatchAnalytics
from app.schemas.analytics_schemas import (
    HEATMAP_COLS_X,
    HEATMAP_ROWS_Z,
    MatchAnalyticsResponse,
)
from app.schemas.match_contract import (
    BallFrame,
    DataSourceType,
    MatchEvent,
    MatchEventType,
    MatchTickFrame,
    PitchPosition,
    PlayerFrame,
    RuleVerdict,
    TeamSide,
)


def _make_player_frame(
    player_id: str,
    team: TeamSide,
    jersey: int,
    x: float,
    z: float,
    has_ball: bool = False,
) -> PlayerFrame:
    return PlayerFrame(
        player_id=player_id,
        team=team,
        jersey_number=jersey,
        role="FW" if team == TeamSide.HOME else "DF",
        position=PitchPosition(x=x, y=0.0, z=z),
        has_ball=has_ball,
    )


def _make_tick_frame(
    tick: int,
    players: list[PlayerFrame],
    ball_x: float = 0.0,
    ball_z: float = 0.0,
    in_play: bool = True,
    last_touch_team: TeamSide | None = None,
) -> MatchTickFrame:
    return MatchTickFrame(
        match_id="test-match",
        tick=tick,
        timestamp_ms=tick * 100,
        period=1,
        match_clock_seconds=round(tick * 0.1, 2),
        home_score=0,
        away_score=0,
        ball=BallFrame(
            position=PitchPosition(x=ball_x, y=0.11, z=ball_z),
            in_play=in_play,
            last_touch_team=last_touch_team,
        ),
        players=players,
        data_source=DataSourceType.SIMULATED,
    )


def _run_with_isolated_db(
    coro_fn: Callable[[httpx.AsyncClient, async_sessionmaker[AsyncSession]], Awaitable[Any]],
) -> None:
    """Execute async API test against an isolated in-memory SQLite DB."""

    async def _runner() -> None:
        test_engine = create_async_engine_from_url("sqlite+aiosqlite:///:memory:")
        async with test_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        session_factory = async_sessionmaker(
            bind=test_engine,
            class_=AsyncSession,
            expire_on_commit=False,
        )

        async def _override_get_db() -> AsyncGenerator[AsyncSession, None]:
            async with session_factory() as session:
                yield session

        app.dependency_overrides[get_db] = _override_get_db
        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as client:
                await coro_fn(client, session_factory)
        finally:
            app.dependency_overrides.clear()
            await test_engine.dispose()

    asyncio.run(_runner())


def test_possession_normalization_and_zero_tick_fallback() -> None:
    # 7 home-controlled ticks vs 3 away-controlled ticks -> 70.0 / 30.0 summing to 100.0
    frames: list[MatchTickFrame] = []
    for tick in range(10):
        home_controls = tick < 7
        p_home = _make_player_frame(
            "home-9", TeamSide.HOME, 9, 10.0, 0.0, has_ball=home_controls
        )
        p_away = _make_player_frame(
            "away-4", TeamSide.AWAY, 4, 15.0, 0.0, has_ball=not home_controls
        )
        frames.append(_make_tick_frame(tick, [p_home, p_away]))

    pos_home, pos_away, h_ticks, a_ticks = compute_possession(frames)
    assert h_ticks == 7
    assert a_ticks == 3
    assert pos_home == 70.0
    assert pos_away == 30.0
    assert pos_home + pos_away == pytest.approx(100.0)

    # Fallback 50.0 / 50.0 when no active ticks exist
    idle_frames = [
        _make_tick_frame(
            0,
            [_make_player_frame("home-9", TeamSide.HOME, 9, 0.0, 0.0, has_ball=False)],
            in_play=True,
            last_touch_team=None,
        ),
        _make_tick_frame(
            1,
            [_make_player_frame("away-4", TeamSide.AWAY, 4, 0.0, 0.0, has_ball=True)],
            in_play=False,
            last_touch_team=TeamSide.AWAY,
        ),
    ]
    z_home, z_away, zh_ticks, za_ticks = compute_possession(idle_frames)
    assert zh_ticks == 0 and za_ticks == 0
    assert z_home == 50.0 and z_away == 50.0
    assert z_home + z_away == pytest.approx(100.0)


def test_spatial_heatmap_shape_and_bounds() -> None:
    frames = [
        _make_tick_frame(
            0,
            [
                _make_player_frame("home-1", TeamSide.HOME, 1, -52.5, -34.0),
                _make_player_frame("home-9", TeamSide.HOME, 9, 0.0, 0.0),
                _make_player_frame("away-1", TeamSide.AWAY, 1, 52.5, 34.0),
            ],
        ),
        _make_tick_frame(
            1,
            [
                _make_player_frame("home-1", TeamSide.HOME, 1, -52.5, -34.0),
                _make_player_frame("home-9", TeamSide.HOME, 9, 12.0, 4.0),
                _make_player_frame("away-1", TeamSide.AWAY, 1, 52.5, 34.0),
            ],
        ),
    ]
    heatmaps = compute_spatial_heatmaps(frames)

    assert heatmaps.cols_x == HEATMAP_COLS_X == 21
    assert heatmaps.rows_z == HEATMAP_ROWS_Z == 14

    for name, matrix in [
        ("home_team", heatmaps.home_team),
        ("away_team", heatmaps.away_team),
        *heatmaps.players.items(),
    ]:
        assert len(matrix) == 21, f"{name} must have 21 X columns"
        for col in matrix:
            assert len(col) == 14, f"{name} must have 14 Z rows"
            for val in col:
                assert 0.0 <= val <= 1.0

    # Peak bin should normalize exactly to 1.0
    assert max(max(col) for col in heatmaps.home_team) == 1.0
    assert max(max(col) for col in heatmaps.away_team) == 1.0
    assert set(heatmaps.players.keys()) == {"away-1", "home-1", "home-9"}


def test_geometric_xg_ordering_and_clamping() -> None:
    xg_central_close = compute_shot_xg(46.0, 0.0, TeamSide.HOME)
    xg_tight_wide = compute_shot_xg(48.0, 18.0, TeamSide.HOME)
    xg_long_shot = compute_shot_xg(22.0, 0.0, TeamSide.HOME)

    assert 0.01 <= xg_central_close <= 0.95
    assert 0.01 <= xg_tight_wide <= 0.95
    assert 0.01 <= xg_long_shot <= 0.95

    # Close-range central shot (x=46, z=0) must carry dramatically higher xG
    assert xg_central_close > xg_tight_wide * 4.0
    assert xg_central_close > xg_long_shot * 5.0

    # Away symmetry (-X goal) should match identically
    assert compute_shot_xg(-46.0, 0.0, TeamSide.AWAY) == xg_central_close
    assert compute_shot_xg(-48.0, -18.0, TeamSide.AWAY) == xg_tight_wide

    # Clamping bounds check at extremes
    assert compute_shot_xg(51.5, 0.0, TeamSide.HOME) == 0.95
    assert compute_shot_xg(-40.0, 0.0, TeamSide.HOME) == 0.01


def test_passing_network_edges_and_simulation_telemetry_accuracy() -> None:
    sim = DeterministicMatchSimulator(seed=42, duration_seconds=60)
    res = sim.simulate()

    analytics = compute_match_analytics(
        match_id=res.summary.match_id,
        frames=res.frames,
        events=res.events,
        data_source=DataSourceType.SIMULATED,
        player_names={p.player_id: p.full_name for p in sim.players},
    )

    assert analytics.possession_home + analytics.possession_away == pytest.approx(100.0)
    assert analytics.total_ticks_analyzed == len(res.frames) == 600

    # Pass network edge totals must match raw PASS event counts per team and overall
    raw_home_passes = sum(
        1 for ev in res.events if ev.event_type == MatchEventType.PASS and ev.team == TeamSide.HOME
    )
    raw_away_passes = sum(
        1 for ev in res.events if ev.event_type == MatchEventType.PASS and ev.team == TeamSide.AWAY
    )
    home_edge_sum = sum(edge.pass_count for edge in analytics.passing_networks.home.edges)
    away_edge_sum = sum(edge.pass_count for edge in analytics.passing_networks.away.edges)

    assert home_edge_sum == raw_home_passes == analytics.home_stats.total_passes
    assert away_edge_sum == raw_away_passes == analytics.away_stats.total_passes
    assert home_edge_sum + away_edge_sum == sum(
        1 for ev in res.events if ev.event_type == MatchEventType.PASS
    )

    # Average node positions should stay within FIFA pitch dims and heatmaps strictly 21x14
    for node in analytics.passing_networks.home.nodes + analytics.passing_networks.away.nodes:
        assert -52.5 <= node.avg_x <= 52.5
        assert -34.0 <= node.avg_z <= 34.0
        assert node.player_id in analytics.heatmaps.players


def test_synthetic_passing_network_and_foul_team_attribution() -> None:
    frames = [
        _make_tick_frame(
            0,
            [
                _make_player_frame("home-6", TeamSide.HOME, 6, 5.0, -5.0, has_ball=True),
                _make_player_frame("home-8", TeamSide.HOME, 8, 15.0, 5.0),
                _make_player_frame("home-9", TeamSide.HOME, 9, 46.0, 0.0),
                _make_player_frame("away-4", TeamSide.AWAY, 4, 34.0, 1.0),
            ],
        ),
        _make_tick_frame(
            5,
            [
                _make_player_frame("home-6", TeamSide.HOME, 6, 7.0, -3.0),
                _make_player_frame("home-8", TeamSide.HOME, 8, 19.0, 7.0, has_ball=True),
                _make_player_frame("home-9", TeamSide.HOME, 9, 46.0, 0.0),
                _make_player_frame("away-4", TeamSide.AWAY, 4, 34.0, 1.0),
            ],
        ),
    ]
    events = [
        MatchEvent(
            event_id="e1",
            match_id="m1",
            tick=1,
            timestamp_ms=100,
            period=1,
            match_clock_seconds=0.1,
            event_type=MatchEventType.PASS,
            team=TeamSide.HOME,
            primary_player_id="home-6",
            secondary_player_id="home-8",
            description="Pass 1",
            data_source=DataSourceType.SIMULATED,
        ),
        MatchEvent(
            event_id="e2",
            match_id="m1",
            tick=4,
            timestamp_ms=400,
            period=1,
            match_clock_seconds=0.4,
            event_type=MatchEventType.PASS,
            team=TeamSide.HOME,
            primary_player_id="home-6",
            secondary_player_id="home-8",
            description="Pass 2",
            data_source=DataSourceType.SIMULATED,
        ),
        MatchEvent(
            event_id="e3",
            match_id="m1",
            tick=6,
            timestamp_ms=600,
            period=1,
            match_clock_seconds=0.6,
            event_type=MatchEventType.FOUL,
            team=TeamSide.HOME,
            primary_player_id="home-9",
            secondary_player_id="away-4",
            verdict=RuleVerdict(
                verdict_id="v1",
                rule_code="TACKLE_FOUL",
                is_infringement=True,
                outcome="DIRECT_FREE_KICK",
                benefiting_team=TeamSide.HOME,
                offending_player_id="away-4",
                confidence=1.0,
                explanation="Foul by away defender",
                cited_laws=["LAW_12"],
            ),
            description="Foul on home-9",
            data_source=DataSourceType.SIMULATED,
        ),
    ]

    nets = compute_passing_networks(frames, events)
    assert len(nets.home.edges) == 1
    assert nets.home.edges[0].from_player_id == "home-6"
    assert nets.home.edges[0].to_player_id == "home-8"
    assert nets.home.edges[0].pass_count == 2

    analytics = compute_match_analytics("m1", frames, events)
    assert analytics.home_stats.fouls_committed == 0
    assert analytics.away_stats.fouls_committed == 1
    node_map = {n.player_id: n for n in analytics.passing_networks.home.nodes}
    assert node_map["home-6"].avg_x == 6.0
    assert node_map["home-6"].avg_z == -4.0


def test_api_persists_analytics_and_lazy_caches() -> None:
    async def _scenario(
        client: httpx.AsyncClient,
        session_factory: async_sessionmaker[AsyncSession],
    ) -> None:
        # 1. Missing match returns 404
        missing_resp = await client.get("/api/v1/matches/does-not-exist/analytics")
        assert missing_resp.status_code == 404

        # 2. Simulate a 30s match -> MatchAnalytics stored automatically
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 42, "duration_seconds": 30},
        )
        assert sim_resp.status_code == 201
        match_id = sim_resp.json()["match_id"]

        analytics_resp = await client.get(f"/api/v1/matches/{match_id}/analytics")
        assert analytics_resp.status_code == 200
        parsed = MatchAnalyticsResponse.model_validate(analytics_resp.json())
        assert parsed.match_id == match_id
        assert parsed.data_source == DataSourceType.SIMULATED
        assert parsed.total_ticks_analyzed == 300
        assert parsed.possession_home + parsed.possession_away == pytest.approx(100.0)
        assert len(parsed.heatmaps.home_team) == 21
        assert len(parsed.heatmaps.home_team[0]) == 14
        assert len(parsed.heatmaps.players) == 22

        # Verify pass edge sums match events endpoint
        events_resp = await client.get(f"/api/v1/matches/{match_id}/events")
        assert events_resp.status_code == 200
        raw_passes = sum(
            1 for ev in events_resp.json()["events"] if ev["event_type"] == "PASS"
        )
        edge_sum = sum(
            e.pass_count
            for e in (
                parsed.passing_networks.home.edges
                + parsed.passing_networks.away.edges
            )
        )
        assert edge_sum == raw_passes

        # 3. Delete cached MatchAnalytics row to verify lazy recomputation + re-cache
        async with session_factory() as session:
            await session.execute(
                delete(MatchAnalytics).where(MatchAnalytics.match_id == match_id)
            )
            await session.commit()

        lazy_resp = await client.get(f"/api/v1/matches/{match_id}/analytics")
        assert lazy_resp.status_code == 200
        lazy_parsed = MatchAnalyticsResponse.model_validate(lazy_resp.json())
        assert lazy_parsed.possession_home == parsed.possession_home
        assert lazy_parsed.xg_home == parsed.xg_home
        assert lazy_parsed.xg_away == parsed.xg_away
        assert lazy_parsed.home_stats == parsed.home_stats
        assert lazy_parsed.away_stats == parsed.away_stats

        async with session_factory() as session:
            cached_row = (
                await session.execute(
                    select(MatchAnalytics).where(MatchAnalytics.match_id == match_id)
                )
            ).scalar_one_or_none()
            assert cached_row is not None

        # 4. Run Rule Vision DOGSO scenario -> verify fouls_committed and red card accuracy
        scen_resp = await client.post("/api/v1/matches/scenarios/dogso_red_card")
        assert scen_resp.status_code == 201
        scen_id = scen_resp.json()["match_id"]
        scen_analytics_resp = await client.get(f"/api/v1/matches/{scen_id}/analytics")
        assert scen_analytics_resp.status_code == 200
        scen_analytics = MatchAnalyticsResponse.model_validate(scen_analytics_resp.json())
        assert scen_analytics.home_stats.total_passes == 1
        assert scen_analytics.home_stats.fouls_committed == 0
        assert scen_analytics.away_stats.fouls_committed == 1
        assert scen_analytics.away_stats.red_cards == 1

    _run_with_isolated_db(_scenario)
