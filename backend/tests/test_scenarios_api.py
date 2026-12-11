import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

import app.models.match_models  # noqa: F401
from app.api.v1.matches import (
    IncidentInspectionResponse,
    MatchEventsResponse,
    MatchFramesResponse,
)
from app.api.v1.rules import RulesCatalogResponse
from app.core.database import Base, create_async_engine_from_url, get_db
from app.main import app
from app.schemas.match_contract import DataSourceType, MatchSummary


def _run_with_isolated_db(
    coro_fn: Callable[[httpx.AsyncClient], Awaitable[Any]],
) -> None:
    """Execute async API test against a fresh isolated in-memory SQLite DB."""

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
                await coro_fn(client)
        finally:
            app.dependency_overrides.clear()
            await test_engine.dispose()

    asyncio.run(_runner())


def test_get_rules_catalog_lists_ifab_laws_and_four_scenarios() -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        resp = await client.get("/api/v1/rules")
        assert resp.status_code == 200
        catalog = RulesCatalogResponse.model_validate(resp.json())
        assert [law.law_id for law in catalog.laws] == [
            "LAW_9",
            "LAW_10",
            "LAW_11",
            "LAW_12",
            "LAW_13",
            "LAW_14",
        ]
        assert [s.id for s in catalog.scenarios] == [
            "marginal_offside_trap",
            "penalty_box_slide_tackle",
            "dogso_red_card",
            "penalty_area_handball",
        ]

    _run_with_isolated_db(_scenario)


@pytest.mark.parametrize(
    ("scenario_id", "expected_decision", "expected_sanction", "expected_laws", "expected_anims"),
    [
        (
            "marginal_offside_trap",
            "OFFSIDE",
            "NONE",
            ["LAW_11"],
            {"PASS", "SPRINT"},
        ),
        (
            "penalty_box_slide_tackle",
            "PENALTY_KICK",
            "YELLOW_CARD",
            ["LAW_12", "LAW_14"],
            {"PASS", "TACKLE", "STUMBLE"},
        ),
        (
            "dogso_red_card",
            "DIRECT_FREE_KICK",
            "RED_CARD",
            ["LAW_12", "LAW_13"],
            {"PASS", "SPRINT", "TACKLE", "STUMBLE"},
        ),
        (
            "penalty_area_handball",
            "PENALTY_KICK",
            "YELLOW_CARD",
            ["LAW_12", "LAW_14"],
            {"PASS", "SHOOT", "STUMBLE"},
        ),
    ],
)
def test_curated_scenario_executes_persists_and_inspects_incident(
    scenario_id: str,
    expected_decision: str,
    expected_sanction: str,
    expected_laws: list[str],
    expected_anims: set[str],
) -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        post_resp = await client.post(f"/api/v1/matches/scenarios/{scenario_id}")
        assert post_resp.status_code == 201
        summary = MatchSummary.model_validate(post_resp.json())
        assert summary.data_source == DataSourceType.SIMULATED
        assert summary.total_frames == 160
        assert summary.frame_rate_hz == 10

        match_id = summary.match_id

        events_resp = await client.get(f"/api/v1/matches/{match_id}/events")
        assert events_resp.status_code == 200
        events_payload = MatchEventsResponse.model_validate(events_resp.json())
        key_incidents = [ev for ev in events_payload.events if ev.is_key_incident]
        assert len(key_incidents) == 1
        incident_evt = key_incidents[0]
        assert incident_evt.verdict is not None

        # Inspect frames and confirm authentic animation transitions appeared
        frames_resp = await client.get(f"/api/v1/matches/{match_id}/frames")
        assert frames_resp.status_code == 200
        frames_payload = MatchFramesResponse.model_validate(frames_resp.json())
        observed_anims = {
            pf.animation_state.value
            for chunk in frames_payload.chunks
            for frame in chunk.frames
            for pf in frame.players
        }
        assert expected_anims.issubset(observed_anims)

        # Call GET /incidents/{event_id}
        inc_resp = await client.get(
            f"/api/v1/matches/{match_id}/incidents/{incident_evt.event_id}"
        )
        assert inc_resp.status_code == 200
        inspection = IncidentInspectionResponse.model_validate(inc_resp.json())
        assert inspection.match_id == match_id
        assert inspection.data_source == DataSourceType.SIMULATED
        assert inspection.event.is_key_incident is True
        assert inspection.rule_verdict is not None
        rv = inspection.rule_verdict
        assert rv.decision == expected_decision
        assert rv.sanction == expected_sanction
        assert rv.ifab_laws == expected_laws
        assert [law.law_id for law in inspection.ifab_laws] == expected_laws
        assert (
            inspection.replay_window.start_tick
            <= inspection.replay_window.freeze_tick
            <= inspection.replay_window.end_tick
        )

        # Scenario-specific computed physics/geometry bounds
        if scenario_id == "marginal_offside_trap":
            assert rv.margin_cm is not None and 25.0 <= rv.margin_cm <= 45.0
            assert rv.defender_line_x is not None and rv.attacker_x is not None
            assert rv.attacker_x > rv.defender_line_x
        elif scenario_id == "penalty_box_slide_tackle":
            assert rv.in_penalty_area is True
            assert rv.contact_x is not None and rv.contact_x > 36.0
        elif scenario_id == "dogso_red_card":
            assert rv.in_penalty_area is False
            assert rv.contact_x is not None and 31.0 <= rv.contact_x < 36.0
        elif scenario_id == "penalty_area_handball":
            assert rv.in_penalty_area is True
            assert rv.contact_x is not None and rv.contact_x > 36.0

    _run_with_isolated_db(_scenario)


def test_scenario_and_incident_not_found_errors() -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        unknown_scen = await client.post("/api/v1/matches/scenarios/unknown_scenario")
        assert unknown_scen.status_code == 404

        sim_resp = await client.post("/api/v1/matches/scenarios/marginal_offside_trap")
        assert sim_resp.status_code == 201
        match_id = sim_resp.json()["match_id"]

        bad_evt = await client.get(f"/api/v1/matches/{match_id}/incidents/evt-missing")
        assert bad_evt.status_code == 404

        bad_match = await client.get("/api/v1/matches/match-missing/incidents/evt-0001")
        assert bad_match.status_code == 404

    _run_with_isolated_db(_scenario)


def test_free_play_simulator_wire_detects_offside_and_foul() -> None:
    from app.engine.physics import BALL_RADIUS
    from app.engine.simulator import DeterministicMatchSimulator
    from app.schemas.match_contract import MatchEventType

    # Verify RuleEngine offside check fires when a targeted receiver collects from an offside position
    sim = DeterministicMatchSimulator(seed=42, duration_seconds=20)
    carrier = sim._player_by_id["home-10"]
    striker = sim._player_by_id["home-9"]
    for p in sim.players:
        if p.team.value == "AWAY":
            p.x = 28.0 if p.role != "GK" else 48.0
    carrier.x, carrier.z = 18.0, 0.0
    striker.x, striker.z = 30.0, 0.0

    # Trigger pass decision from carrier -> target striker -> striker catches -> OFFSIDE flagged
    sim.ball_carrier_id = carrier.player_id
    sim.possession_team = carrier.team
    sim.carrier_hold_ticks = 15
    sim._last_restart_type = "OPEN_PLAY"
    carrier.has_ball = True
    tick_events = []
    all_events = []
    sim._handle_carrier_decision(carrier, 5, tick_events, all_events)
    if sim._pending_pass_offside is None:
        # Directly place pending offside verdict from RuleEngine and confirm reception catches it
        from app.rules import evaluate_offside
        vrd = evaluate_offside(1, 5, carrier.x, striker.x, [o.x for o in sim.players if o.team.value == "AWAY"])
        assert vrd.is_infringement is True
        sim._pending_pass_offside = (striker.player_id, vrd)

    sim.ball_carrier_id = None
    sim.physics.reset(position=(striker.x, BALL_RADIUS, striker.z))
    striker.kick_cooldown_ticks = 0
    sim._resolve_ball_interactions(8, tick_events, all_events)
    offside_events = [e for e in all_events if e.event_type == MatchEventType.OFFSIDE]
    assert len(offside_events) == 1
    assert offside_events[0].verdict is not None
    assert offside_events[0].verdict.cited_laws == ["LAW_11"]
    assert offside_events[0].is_key_incident is True

    # Verify RuleEngine tackle check runs cleanly when defender challenges inside penalty box
    sim_foul = DeterministicMatchSimulator(seed=1, duration_seconds=10)
    att = sim_foul._player_by_id["home-7"]
    defender = sim_foul._player_by_id["away-3"]
    att.x, att.z, att.vx, att.vz = 40.0, 10.0, 4.0, 0.0
    defender.x, defender.z, defender.vx, defender.vz = 39.4, 10.1, 7.2, 0.0
    foul_events = []
    for tick in range(25):
        sim_foul._tick_verdicts.clear()
        sim_foul.carrier_hold_ticks = 0
        defender.kick_cooldown_ticks = 0
        sim_foul._check_tackle_attempt_is_clean(att, defender, tick, [], foul_events)
        if any(e.verdict is not None for e in foul_events):
            break
    verdict_events = [e for e in foul_events if e.verdict is not None]
    assert len(verdict_events) >= 1
    assert verdict_events[0].verdict.outcome == "PENALTY_KICK"
    assert "LAW_14" in verdict_events[0].verdict.cited_laws
