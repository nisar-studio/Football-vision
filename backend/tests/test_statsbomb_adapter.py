import asyncio
import json
import math
from pathlib import Path

import httpx

from app.adapters import (
    BaseMatchAdapter,
    CURATED_HISTORICAL_MATCHES,
    StatsBombAdapter,
    scale_statsbomb_coordinates,
)
from app.analytics import compute_match_analytics
from app.schemas.match_contract import (
    DataSourceType,
    MatchEventType,
    MatchTickFrame,
    TeamSide,
)

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def _load_fixture_bundle() -> tuple[dict, list, list]:
    match_doc = json.loads(
        (FIXTURES_DIR / "sample_statsbomb_match.json").read_text(encoding="utf-8")
    )
    lineups = json.loads(
        (FIXTURES_DIR / "sample_statsbomb_lineups.json").read_text(encoding="utf-8")
    )
    three_sixty = json.loads(
        (FIXTURES_DIR / "sample_statsbomb_three_sixty.json").read_text(encoding="utf-8")
    )
    return match_doc, lineups, three_sixty


def test_scale_statsbomb_coordinates_exact_landmarks() -> None:
    assert scale_statsbomb_coordinates(0.0, 0.0) == (-52.5, -34.0)
    assert scale_statsbomb_coordinates(60.0, 40.0) == (0.0, 0.0)
    assert scale_statsbomb_coordinates(120.0, 80.0) == (52.5, 34.0)


def test_scale_statsbomb_coordinates_flip_and_clamping() -> None:
    # Away team attacking x=120 in StatsBomb coords maps to -52.5 goal in UMDC
    assert scale_statsbomb_coordinates(120.0, 40.0, flip_orientation=True) == (
        -52.5,
        0.0,
    )
    assert scale_statsbomb_coordinates(120.0, 80.0, flip_orientation=True) == (
        -52.5,
        -34.0,
    )
    # Out-of-bounds jitter clamps cleanly within [-52.5, 52.5] x [-34.0, 34.0]
    assert scale_statsbomb_coordinates(-10.0, 95.0) == (-52.5, 34.0)
    assert scale_statsbomb_coordinates(130.0, -5.0) == (52.5, -34.0)


def test_curated_historical_matches_manifest_and_adapter_interface() -> None:
    adapter = StatsBombAdapter()
    assert isinstance(adapter, BaseMatchAdapter)
    assert adapter.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
    available = adapter.list_available_matches()
    assert len(available) == len(CURATED_HISTORICAL_MATCHES) == 3
    assert all(item.has_360_freeze_frames for item in available)


def test_statsbomb_adapter_converts_fixture_and_preserves_bounds_score_events() -> None:
    match_doc, lineups, three_sixty = _load_fixture_bundle()
    adapter = StatsBombAdapter()

    match_payload, adapted_lineups, events, chunks = adapter.adapt_raw_match(
        source_match_id="9900001",
        raw_lineups=lineups,
        raw_events=match_doc["events"],
        raw_three_sixty=three_sixty,
        match_meta=match_doc["match"],
    )

    # Provenance & honest metadata attribution
    assert match_payload.summary.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
    assert match_payload.summary.home_team == "Fixture Athletic"
    assert match_payload.summary.away_team == "Fixture United"
    assert match_payload.summary.home_score == 2
    assert match_payload.summary.away_score == 1
    assert match_payload.metadata["provider"] == "Hudl StatsBomb Open Data"
    assert match_payload.metadata["has_360_freeze_frames"] is True
    assert match_payload.metadata["attribution_required"] is True
    assert "not 25Hz optical tracking" in match_payload.metadata["reconstruction_note"]

    # Lineups: 11 Home + 11 Away
    assert len(adapted_lineups) == 22
    assert sum(1 for p in adapted_lineups if p.team == TeamSide.HOME) == 11
    assert sum(1 for p in adapted_lineups if p.team == TeamSide.AWAY) == 11

    # Event counts & official xG preservation match fixture truth (12 actionable spatial events)
    assert len(events) == 12
    assert all(ev.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED for ev in events)
    goals = [ev for ev in events if ev.event_type == MatchEventType.GOAL]
    assert len(goals) == 3
    assert sum(1 for g in goals if g.team == TeamSide.HOME) == 2
    assert sum(1 for g in goals if g.team == TeamSide.AWAY) == 1
    assert [round(g.xg or 0.0, 2) for g in goals] == [0.42, 0.35, 0.78]

    offside_events = [ev for ev in events if ev.event_type == MatchEventType.OFFSIDE]
    assert len(offside_events) == 1

    # Away team event coordinates are mirrored consistently so Away attacks -X
    away_goal = next(g for g in goals if g.team == TeamSide.AWAY)
    assert away_goal.position is not None
    assert away_goal.position.x < -40.0

    # Strict UMDC frame & pitch boundary check across all ticks
    all_frames: list[MatchTickFrame] = [
        frame for chunk in chunks for frame in chunk.frames
    ]
    assert len(all_frames) == match_payload.summary.total_frames
    assert len(all_frames) > 20
    assert all(chunk.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED for chunk in chunks)
    assert all_frames[-1].home_score == 2
    assert all_frames[-1].away_score == 1

    for idx, frame in enumerate(all_frames):
        assert frame.tick == idx
        assert frame.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
        assert len(frame.players) == 22
        assert -52.5 <= frame.ball.position.x <= 52.5
        assert -34.0 <= frame.ball.position.z <= 34.0
        assert 0.0 <= frame.ball.position.y <= 20.0
        assert math.isfinite(frame.ball.velocity.x)

        for player in frame.players:
            assert -52.5 <= player.position.x <= 52.5
            assert -34.0 <= player.position.z <= 34.0
            assert player.position.y == 0.0
            assert math.isfinite(player.facing_yaw_rad)


def test_three_sixty_freeze_frame_placement_and_analytics_compatibility() -> None:
    match_doc, lineups, three_sixty = _load_fixture_bundle()
    adapter = StatsBombAdapter()

    match_payload, _, events, chunks = adapter.adapt_raw_match(
        source_match_id="9900001",
        raw_lineups=lineups,
        raw_events=match_doc["events"],
        raw_three_sixty=three_sixty,
        match_meta=match_doc["match"],
    )

    all_frames = [frame for chunk in chunks for frame in chunk.frames]
    first_pass_event = events[0]
    tick0_frame = all_frames[first_pass_event.tick]
    by_id = {p.player_id: p for p in tick0_frame.players}

    # Actor at [60, 40] => (0.0, 0.0); opposing 360 keeper at [117, 40] => (+49.875, 0.0)
    assert first_pass_event.primary_player_id == "home-10"
    assert (by_id["home-10"].position.x, by_id["home-10"].position.z) == (0.0, 0.0)
    assert math.isclose(by_id["away-1"].position.x, 49.875, abs_tol=1e-3)
    assert math.isclose(by_id["away-1"].position.z, 0.0, abs_tol=1e-3)

    # Confirm reconstructed UMDC outputs feed cleanly into tactical analytics
    analytics = compute_match_analytics(
        match_payload.summary.match_id,
        all_frames,
        events,
        data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
    )
    assert math.isclose(
        analytics.possession_home + analytics.possession_away, 100.0, abs_tol=0.05
    )
    assert len(analytics.shot_map) == 4
    assert analytics.home_stats.goals == 2
    assert analytics.away_stats.goals == 1


def test_statsbomb_adapter_uses_disk_cache_offline_after_initial_fetch(
    tmp_path: Path,
) -> None:
    match_doc, lineups, three_sixty = _load_fixture_bundle()
    fetch_calls: list[str] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        fetch_calls.append(request.url.path)
        if request.url.path.endswith("/lineups/9900001.json"):
            return httpx.Response(200, json=lineups)
        if request.url.path.endswith("/events/9900001.json"):
            return httpx.Response(200, json=match_doc["events"])
        if request.url.path.endswith("/three-sixty/9900001.json"):
            return httpx.Response(200, json=three_sixty)
        return httpx.Response(404, json={"detail": "not found"})

    def _failing_handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"Unexpected network call on cached match: {request.url}")

    async def _run() -> None:
        mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_handler))
        try:
            adapter = StatsBombAdapter(cache_dir=tmp_path, http_client=mock_client)
            payload1, _, events1, _ = await adapter.load_match("9900001")
        finally:
            await mock_client.aclose()

        assert payload1.summary.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
        assert len(events1) == 12
        assert (tmp_path / "lineups" / "9900001.json").exists()
        assert (tmp_path / "events" / "9900001.json").exists()
        assert (tmp_path / "three-sixty" / "9900001.json").exists()
        assert len(fetch_calls) == 3

        # Second load must succeed offline strictly from cached files without touching transport
        offline_client = httpx.AsyncClient(
            transport=httpx.MockTransport(_failing_handler)
        )
        try:
            cached_adapter = StatsBombAdapter(
                cache_dir=tmp_path, http_client=offline_client
            )
            payload2, _, events2, _ = await cached_adapter.load_match("9900001")
        finally:
            await offline_client.aclose()

        assert payload2.summary.match_id == payload1.summary.match_id
        assert len(events2) == len(events1)

    asyncio.run(_run())
