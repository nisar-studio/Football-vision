import math

from app.engine.formations import (
    FORMATION_4231,
    FORMATION_433,
    PossessionPhase,
    compute_dynamic_anchor,
)
from app.engine.simulator import DeterministicMatchSimulator
from app.schemas.match_contract import MatchEventType, TeamSide


def test_dynamic_formation_anchors_shift_without_bunching() -> None:
    home_attack = [
        compute_dynamic_anchor(t, TeamSide.HOME, 25.0, 12.0, PossessionPhase.ATTACKING)
        for t in FORMATION_433
    ]
    home_defend = [
        compute_dynamic_anchor(t, TeamSide.HOME, -25.0, -12.0, PossessionPhase.DEFENDING)
        for t in FORMATION_433
    ]

    # Average outfield X must shift forward when attacking vs defending
    avg_att_x = sum(x for x, _ in home_attack[1:]) / 10.0
    avg_def_x = sum(x for x, _ in home_defend[1:]) / 10.0
    assert avg_att_x > avg_def_x + 15.0

    # All anchors remain within playable pitch bounds and maintain separation
    for x, z in home_attack + home_defend:
        assert -52.5 <= x <= 52.5
        assert -34.0 <= z <= 34.0

    # Outfield anchors in 4-2-3-1 stay spread out (no beehive bunching)
    away_anchors = [
        compute_dynamic_anchor(t, TeamSide.AWAY, 0.0, 0.0, PossessionPhase.TRANSITION)
        for t in FORMATION_4231
    ]
    for i in range(len(away_anchors)):
        for j in range(i + 1, len(away_anchors)):
            d = math.hypot(
                away_anchors[i][0] - away_anchors[j][0],
                away_anchors[i][1] - away_anchors[j][1],
            )
            assert d >= 6.0


def test_seeded_simulator_30s_determinism_and_constraints() -> None:
    sim_a = DeterministicMatchSimulator(seed=42, duration_seconds=30)
    sim_b = DeterministicMatchSimulator(seed=42, duration_seconds=30)

    res_a = sim_a.simulate()
    res_b = sim_b.simulate()

    assert len(res_a.frames) == 300
    assert res_a.summary == res_b.summary
    assert [f.model_dump() for f in res_a.frames] == [f.model_dump() for f in res_b.frames]
    assert [e.model_dump() for e in res_a.events] == [e.model_dump() for e in res_b.events]

    pass_count = sum(1 for e in res_a.events if e.event_type == MatchEventType.PASS)
    assert pass_count >= 5
    assert res_a.events[0].event_type == MatchEventType.KICKOFF

    for frame in res_a.frames:
        assert len(frame.players) == 22
        assert not math.isnan(frame.ball.position.x)
        assert not math.isnan(frame.ball.position.y)
        assert not math.isnan(frame.ball.position.z)
        for player in frame.players:
            assert -65.0 <= player.position.x <= 65.0
            assert -45.0 <= player.position.z <= 45.0
            speed = math.hypot(player.velocity.x, player.velocity.z)
            assert speed <= 9.5


def test_120s_simulation_performance_and_activity() -> None:
    sim = DeterministicMatchSimulator(seed=42, duration_seconds=120)
    result = sim.simulate()

    assert len(result.frames) == 1200
    assert result.generation_time_ms < 2000.0
    assert len(result.events) >= 15
