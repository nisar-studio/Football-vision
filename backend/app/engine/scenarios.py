from dataclasses import dataclass
from datetime import datetime, timezone
import math
import time

from app.engine.formations import get_formation_templates
from app.engine.physics import (
    BALL_RADIUS,
    BallPhysicsEngine,
    BoundaryStatus,
    PITCH_HALF_LENGTH,
    PITCH_HALF_WIDTH,
)
from app.engine.simulator import (
    MAX_PLAYER_ACCEL,
    MAX_PLAYER_SPEED,
    SimPlayer,
    SimulationResult,
    TICK_DT,
    TICK_RATE_HZ,
)
from app.rules.rule_engine import (
    evaluate_handball,
    evaluate_offside,
    evaluate_tackle_foul,
)
from app.schemas.match_contract import (
    AnimationState,
    BallFrame,
    DataSourceType,
    MatchEvent,
    MatchEventType,
    MatchStatus,
    MatchSummary,
    MatchTickFrame,
    PitchPosition,
    PlayerFrame,
    RuleVerdict,
    TeamSide,
    Vector3,
)

SCENARIO_DURATION_SECONDS: int = 16  # 160 ticks at 10Hz (~2 chunk windows)


@dataclass(frozen=True, slots=True)
class ScenarioDescriptor:
    """Metadata describing a curated deterministic Rule Vision scenario."""

    id: str
    title: str
    law_ids: tuple[str, ...]
    description: str
    duration_seconds: int = SCENARIO_DURATION_SECONDS


RULE_VISION_SCENARIOS: tuple[ScenarioDescriptor, ...] = (
    ScenarioDescriptor(
        id="marginal_offside_trap",
        title="Marginal Offside Trap (~35cm Release Margin)",
        law_ids=("LAW_11",),
        description=(
            "Midfielder threads a diagonal through-ball behind a high defensive line "
            "as the striker sprints ~35cm beyond the second-last defender at the exact release freeze tick."
        ),
    ),
    ScenarioDescriptor(
        id="penalty_box_slide_tackle",
        title="Penalty Area Slide Tackle Foul",
        law_ids=("LAW_12", "LAW_14"),
        description=(
            "Inverted winger cuts inside the right side of the penalty box (x > 36.0m) "
            "before a late lunging challenge misses the ball and concedes a penalty kick."
        ),
    ),
    ScenarioDescriptor(
        id="dogso_red_card",
        title="DOGSO Clip Outside Penalty Box",
        law_ids=("LAW_12", "LAW_13"),
        description=(
            "Striker breaks clean through on goal along the central channel; last recovering "
            "defender clips from behind just outside x = 36.0m, denying an obvious goalscoring opportunity."
        ),
    ),
    ScenarioDescriptor(
        id="penalty_area_handball",
        title="Penalty Area Unnatural Silhouette Handball",
        law_ids=("LAW_12", "LAW_14"),
        description=(
            "Rising shot toward goal strikes a defending center-back's unnaturally extended arm "
            "at chest height inside the 16.5m box, deflecting the shot and yielding a penalty kick."
        ),
    ),
)

SCENARIOS_BY_ID: dict[str, ScenarioDescriptor] = {
    s.id: s for s in RULE_VISION_SCENARIOS
}


def _clamp(value: float, low: float, high: float) -> float:
    return low if value < low else high if value > high else value


def _step_player_toward(
    player: SimPlayer,
    target_x: float,
    target_z: float,
    desired_max_speed: float,
    ball_x: float,
    ball_z: float,
    *,
    force_anim: AnimationState | None = None,
) -> None:
    """Advance a scenario player smoothly with capped velocity & realistic anim state."""
    dx = target_x - player.x
    dz = target_z - player.z
    dist = math.hypot(dx, dz)

    if dist < 0.08:
        dvx, dvz = 0.0, 0.0
    else:
        max_spd = min(MAX_PLAYER_SPEED, desired_max_speed)
        desired_spd = min(max_spd, dist / TICK_DT)
        dvx = (dx / dist) * desired_spd
        dvz = (dz / dist) * desired_spd

    ddx = dvx - player.vx
    ddz = dvz - player.vz
    dv_mag = math.hypot(ddx, ddz)
    max_dv = MAX_PLAYER_ACCEL * TICK_DT
    if dv_mag > max_dv and dv_mag > 1e-9:
        scale = max_dv / dv_mag
        player.vx += ddx * scale
        player.vz += ddz * scale
    else:
        player.vx = dvx
        player.vz = dvz

    speed = math.hypot(player.vx, player.vz)
    if speed > MAX_PLAYER_SPEED:
        s = MAX_PLAYER_SPEED / speed
        player.vx *= s
        player.vz *= s
        speed = MAX_PLAYER_SPEED

    player.x = _clamp(player.x + player.vx * TICK_DT, -54.0, 54.0)
    player.z = _clamp(player.z + player.vz * TICK_DT, -35.5, 35.5)

    if player.action_ticks_remaining > 0:
        player.action_ticks_remaining -= 1
        player.anim_state = player.action_anim
    elif force_anim is not None:
        player.anim_state = force_anim
    elif player.has_ball and speed > 0.6:
        player.anim_state = AnimationState.DRIBBLE
    elif speed >= 6.0:
        player.anim_state = AnimationState.SPRINT
    elif speed >= 2.2:
        player.anim_state = AnimationState.JOG
    elif speed >= 0.4:
        player.anim_state = AnimationState.WALK
    else:
        player.anim_state = AnimationState.IDLE

    if speed > 0.35:
        player.yaw = math.atan2(player.vx, player.vz)
    elif player.action_ticks_remaining == 0:
        to_bx = ball_x - player.x
        to_bz = ball_z - player.z
        if math.hypot(to_bx, to_bz) > 0.2:
            player.yaw = math.atan2(to_bx, to_bz)


def _create_base_players() -> tuple[list[SimPlayer], dict[str, SimPlayer]]:
    home_tpls = get_formation_templates("4-3-3")
    away_tpls = get_formation_templates("4-2-3-1")
    players: list[SimPlayer] = []
    by_id: dict[str, SimPlayer] = {}

    for team, templates in ((TeamSide.HOME, home_tpls), (TeamSide.AWAY, away_tpls)):
        sign = 1.0 if team == TeamSide.HOME else -1.0
        yaw = math.pi / 2.0 if team == TeamSide.HOME else -math.pi / 2.0
        for tpl in templates:
            pid = f"{team.value.lower()}-{tpl.jersey_number}"
            sp = SimPlayer(
                player_id=pid,
                team=team,
                jersey_number=tpl.jersey_number,
                role=tpl.role,
                full_name=tpl.full_name,
                template=tpl,
                x=tpl.base_x * sign,
                z=tpl.base_z * sign,
                yaw=yaw,
            )
            players.append(sp)
            by_id[pid] = sp
    return players, by_id


def _shift_phase_positions(players: list[SimPlayer], offset_x: float) -> None:
    """Shift default formation blocks cleanly into the active tactical half."""
    for p in players:
        if p.role == "GK":
            continue
        p.x = _clamp(p.x + offset_x, -46.0, 46.0)


def _make_event(
    match_id: str,
    event_counter: int,
    tick: int,
    event_type: MatchEventType,
    team: TeamSide | None,
    description: str,
    bx: float,
    by: float,
    bz: float,
    primary_player_id: str | None = None,
    secondary_player_id: str | None = None,
    xg: float | None = None,
    is_key_incident: bool = False,
    verdict: RuleVerdict | None = None,
) -> MatchEvent:
    return MatchEvent(
        event_id=f"{match_id}-evt-{event_counter:04d}",
        match_id=match_id,
        tick=tick,
        timestamp_ms=tick * 100,
        period=1,
        match_clock_seconds=round(tick * TICK_DT, 2),
        event_type=event_type,
        team=team,
        primary_player_id=primary_player_id,
        secondary_player_id=secondary_player_id,
        position=PitchPosition(
            x=_clamp(bx, -64.5, 64.5),
            y=_clamp(by, 0.0, 59.5),
            z=_clamp(bz, -44.5, 44.5),
        ),
        xg=xg,
        is_key_incident=is_key_incident,
        verdict=verdict,
        description=description,
        data_source=DataSourceType.SIMULATED,
    )


def _build_tick_frame(
    match_id: str,
    tick: int,
    players: list[SimPlayer],
    physics: BallPhysicsEngine,
    last_touch_player_id: str | None,
    last_touch_team: TeamSide | None,
    tick_events: list[MatchEvent],
    tick_verdicts: list[RuleVerdict],
) -> MatchTickFrame:
    bs = physics.state
    return MatchTickFrame(
        match_id=match_id,
        tick=tick,
        timestamp_ms=tick * 100,
        period=1,
        match_clock_seconds=round(tick * TICK_DT, 2),
        home_score=0,
        away_score=0,
        ball=BallFrame(
            position=PitchPosition(
                x=_clamp(bs.x, -64.9, 64.9),
                y=_clamp(bs.y, 0.0, 59.9),
                z=_clamp(bs.z, -44.9, 44.9),
            ),
            velocity=Vector3(x=bs.vx, y=bs.vy, z=bs.vz),
            spin=Vector3(x=bs.wx, y=bs.wy, z=bs.wz),
            in_play=physics.boundary_status == BoundaryStatus.IN_PLAY,
            last_touch_player_id=last_touch_player_id,
            last_touch_team=last_touch_team,
        ),
        players=[
            PlayerFrame(
                player_id=p.player_id,
                team=p.team,
                jersey_number=p.jersey_number,
                role=p.role,
                position=PitchPosition(x=p.x, y=0.0, z=p.z),
                velocity=Vector3(x=p.vx, y=0.0, z=p.vz),
                facing_yaw_rad=p.yaw,
                stamina=p.stamina,
                animation_state=p.anim_state,
                has_ball=p.has_ball,
            )
            for p in players
        ],
        events=tick_events,
        verdicts=tick_verdicts,
        data_source=DataSourceType.SIMULATED,
    )


def run_rule_vision_scenario(
    scenario_id: str,
    match_id: str | None = None,
) -> tuple[SimulationResult, list[SimPlayer]]:
    """Execute a curated deterministic Rule Vision scenario through Physics + RuleEngine."""
    descriptor = SCENARIOS_BY_ID.get(scenario_id)
    if descriptor is None:
        available = ", ".join(sorted(SCENARIOS_BY_ID.keys()))
        raise ValueError(
            f"Unknown scenario '{scenario_id}'. Available: {available}"
        )

    t0 = time.perf_counter()
    resolved_match_id = match_id or f"scen-{scenario_id}"
    total_ticks = SCENARIO_DURATION_SECONDS * TICK_RATE_HZ
    players, by_id = _create_base_players()
    physics = BallPhysicsEngine()

    frames: list[MatchTickFrame] = []
    all_events: list[MatchEvent] = []
    event_counter = 0

    carrier_id: str | None = None
    last_touch_id: str | None = None
    last_touch_team: TeamSide | None = TeamSide.HOME

    # Per-scenario initial tactical geometry tuned for authentic 10Hz physics
    if scenario_id == "marginal_offside_trap":
        _shift_phase_positions(players, 12.0)
        by_id["home-10"].x, by_id["home-10"].z = 13.0, -7.2
        by_id["home-9"].x, by_id["home-9"].z = 26.2, 2.2
        by_id["home-7"].x, by_id["home-7"].z = 24.0, 17.0
        by_id["home-11"].x, by_id["home-11"].z = 23.0, -17.5
        by_id["away-4"].x, by_id["away-4"].z = 30.8, 3.0
        by_id["away-5"].x, by_id["away-5"].z = 30.6, -5.5
        by_id["away-2"].x, by_id["away-2"].z = 30.4, -18.5
        by_id["away-3"].x, by_id["away-3"].z = 30.4, 18.0
        by_id["away-1"].x, by_id["away-1"].z = 48.5, 0.0
        carrier_id = "home-10"
        by_id["home-10"].has_ball = True
        physics.reset(position=(by_id["home-10"].x + 0.55, BALL_RADIUS, by_id["home-10"].z))
        offside_verdict: RuleVerdict | None = None

    elif scenario_id == "penalty_box_slide_tackle":
        _shift_phase_positions(players, 18.0)
        by_id["home-8"].x, by_id["home-8"].z = 24.0, 14.5
        by_id["home-7"].x, by_id["home-7"].z = 31.2, 18.0
        by_id["home-9"].x, by_id["home-9"].z = 37.5, -1.5
        by_id["away-3"].x, by_id["away-3"].z = 37.2, 19.8
        by_id["away-4"].x, by_id["away-4"].z = 40.5, 4.0
        by_id["away-5"].x, by_id["away-5"].z = 41.0, -5.0
        by_id["away-1"].x, by_id["away-1"].z = 49.5, 1.5
        carrier_id = "home-8"
        by_id["home-8"].has_ball = True
        physics.reset(position=(by_id["home-8"].x + 0.55, BALL_RADIUS, by_id["home-8"].z))

    elif scenario_id == "dogso_red_card":
        _shift_phase_positions(players, 14.0)
        by_id["home-6"].x, by_id["home-6"].z = 11.0, -2.5
        by_id["home-9"].x, by_id["home-9"].z = 18.5, 0.6
        by_id["away-4"].x, by_id["away-4"].z = 21.8, 3.2
        by_id["away-5"].x, by_id["away-5"].z = 25.0, -14.5
        by_id["away-2"].x, by_id["away-2"].z = 26.0, -22.0
        by_id["away-3"].x, by_id["away-3"].z = 26.5, 22.0
        by_id["away-1"].x, by_id["away-1"].z = 47.0, 0.0
        carrier_id = "home-6"
        by_id["home-6"].has_ball = True
        physics.reset(position=(by_id["home-6"].x + 0.55, BALL_RADIUS, by_id["home-6"].z))

    elif scenario_id == "penalty_area_handball":
        _shift_phase_positions(players, 18.0)
        by_id["home-10"].x, by_id["home-10"].z = 24.5, -8.5
        by_id["home-9"].x, by_id["home-9"].z = 30.8, -4.6
        by_id["away-5"].x, by_id["away-5"].z = 41.2, 3.5
        by_id["away-4"].x, by_id["away-4"].z = 41.8, -9.0
        by_id["away-1"].x, by_id["away-1"].z = 50.0, 0.5
        carrier_id = "home-10"
        by_id["home-10"].has_ball = True
        physics.reset(position=(by_id["home-10"].x + 0.55, BALL_RADIUS, by_id["home-10"].z))

    # Store resting phase anchors so non-primary players track naturally without bunching
    base_targets = {p.player_id: (p.x, p.z) for p in players}

    for tick in range(total_ticks):
        tick_events: list[MatchEvent] = []
        tick_verdicts: list[RuleVerdict] = []

        if tick == 0:
            event_counter += 1
            evt = _make_event(
                resolved_match_id,
                event_counter,
                tick,
                MatchEventType.KICKOFF,
                TeamSide.HOME,
                f"Scenario kickoff: {descriptor.title}.",
                physics.state.x,
                physics.state.y,
                physics.state.z,
                primary_player_id=carrier_id,
            )
            tick_events.append(evt)
            all_events.append(evt)

        bs = physics.state

        if scenario_id == "marginal_offside_trap":
            p10 = by_id["home-10"]
            p9 = by_id["home-9"]
            d4 = by_id["away-4"]
            d5 = by_id["away-5"]

            if tick <= 40:
                _step_player_toward(p10, 21.0, -3.5, 2.5, bs.x, bs.z)
                # Back line steps up to hold offside trap right on x = 32.00m at tick 40
                _step_player_toward(d4, 32.0, 3.0, 1.5, bs.x, bs.z)
                _step_player_toward(d5, 31.8, -5.5, 1.5, bs.x, bs.z)
                _step_player_toward(by_id["away-2"], 31.6, -18.5, 1.5, bs.x, bs.z)
                _step_player_toward(by_id["away-3"], 31.6, 18.0, 1.5, bs.x, bs.z)

                # Striker times run from x=27.37 -> crosses x=32.36m (~36cm offside) at freeze_tick=40
                if tick < 32:
                    _step_player_toward(p9, 27.37, 2.2, 1.5, bs.x, bs.z)
                else:
                    _step_player_toward(p9, 43.0, 2.4, 7.6, bs.x, bs.z)
            elif tick <= 58:
                _step_player_toward(p10, 24.5, -2.5, 2.2, bs.x, bs.z)
                _step_player_toward(p9, 43.0, 2.4, 7.6, bs.x, bs.z)
                _step_player_toward(d4, 35.5, 2.5, 4.5, bs.x, bs.z)
                _step_player_toward(d5, 35.0, -4.0, 4.5, bs.x, bs.z)
                _step_player_toward(by_id["away-2"], 35.0, -16.0, 4.0, bs.x, bs.z)
                _step_player_toward(by_id["away-3"], 35.0, 16.0, 4.0, bs.x, bs.z)
            else:
                # Whistle stops play cleanly after offside flag
                for pid in ("home-10", "home-9", "away-4", "away-5", "away-2", "away-3"):
                    sp = by_id[pid]
                    _step_player_toward(sp, sp.x, sp.z, 0.0, bs.x, bs.z)

            if tick == 40:
                vx, vy, vz = physics.solve_kick_velocity(
                    (p10.x, BALL_RADIUS, p10.z),
                    (41.5, BALL_RADIUS, 2.3),
                    1.35,
                )
                physics.kick((vx, vy, vz), spin=(0.0, 2.2, 0.0))
                p10.has_ball = False
                p10.action_anim = AnimationState.PASS
                p10.action_ticks_remaining = 4
                carrier_id = None
                last_touch_id = p10.player_id
                last_touch_team = TeamSide.HOME

                event_counter += 1
                pass_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.PASS,
                    TeamSide.HOME,
                    f"{p10.full_name} threads a through-pass toward {p9.full_name}.",
                    bs.x,
                    bs.y,
                    bs.z,
                    primary_player_id=p10.player_id,
                    secondary_player_id=p9.player_id,
                )
                tick_events.append(pass_evt)
                all_events.append(pass_evt)

                # Evaluate offside deterministically using actual freeze_tick coordinates
                offside_verdict = evaluate_offside(
                    attacking_dir=1,
                    pass_tick=tick,
                    ball_x=p10.x,
                    attacker_x=p9.x,
                    defender_xs=[o.x for o in players if o.team == TeamSide.AWAY],
                    restart_type="OPEN_PLAY",
                    active_play=True,
                    verdict_id=f"{resolved_match_id}-vrd-offside",
                    offending_player_id=p9.player_id,
                )

            elif tick == 52:
                # Striker reaches & touches ball -> active play triggers Law 11 verdict
                carrier_id = p9.player_id
                p9.has_ball = True
                physics.reset(position=(p9.x + 0.5, BALL_RADIUS, p9.z))
                assert offside_verdict is not None
                event_counter += 1
                flag_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.OFFSIDE,
                    TeamSide.HOME,
                    f"Offside offence against {p9.full_name}: {offside_verdict.explanation}",
                    p9.x,
                    BALL_RADIUS,
                    p9.z,
                    primary_player_id=p9.player_id,
                    secondary_player_id=d4.player_id,
                    is_key_incident=True,
                    verdict=offside_verdict,
                )
                tick_events.append(flag_evt)
                all_events.append(flag_evt)
                tick_verdicts.append(offside_verdict)
            elif tick == 58:
                p9.has_ball = False
                carrier_id = None
                physics.kick((0.8, 0.0, 0.1))

        elif scenario_id == "penalty_box_slide_tackle":
            p8 = by_id["home-8"]
            p7 = by_id["home-7"]
            d3 = by_id["away-3"]

            if tick < 16:
                _step_player_toward(p8, 25.5, 15.0, 2.2, bs.x, bs.z)
                _step_player_toward(p7, 31.8, 17.8, 2.5, bs.x, bs.z)
                _step_player_toward(d3, 37.5, 19.2, 2.0, bs.x, bs.z)
            elif tick < 27:
                _step_player_toward(p8, 27.5, 13.0, 2.2, bs.x, bs.z)
                _step_player_toward(p7, 33.2, 17.2, 3.8, bs.x, bs.z)
                _step_player_toward(d3, 38.0, 17.8, 3.5, bs.x, bs.z)
            elif tick <= 60:
                _step_player_toward(p8, 30.0, 10.0, 2.5, bs.x, bs.z)
                # Winger drives diagonally across x=36.0 line well into right box
                _step_player_toward(p7, 43.0, 8.2, 6.2, bs.x, bs.z)
                # Defender sprints across from right flank arriving late behind/angle at tick=60
                _step_player_toward(d3, p7.x - 0.35, p7.z + 0.35, 6.8, bs.x, bs.z)
            else:
                _step_player_toward(p7, p7.x, p7.z, 0.0, bs.x, bs.z)
                _step_player_toward(d3, d3.x, d3.z, 0.0, bs.x, bs.z)
                _step_player_toward(p8, p8.x, p8.z, 0.0, bs.x, bs.z)

            if tick == 16:
                vx, vy, vz = physics.solve_kick_velocity(
                    (p8.x, BALL_RADIUS, p8.z), (33.0, BALL_RADIUS, 17.2), 0.9
                )
                physics.kick((vx, vy, vz))
                p8.has_ball = False
                p8.action_anim = AnimationState.PASS
                p8.action_ticks_remaining = 4
                carrier_id = None
                event_counter += 1
                evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.PASS,
                    TeamSide.HOME,
                    f"{p8.full_name} feeds {p7.full_name} down the right flank.",
                    bs.x,
                    bs.y,
                    bs.z,
                    primary_player_id=p8.player_id,
                    secondary_player_id=p7.player_id,
                )
                tick_events.append(evt)
                all_events.append(evt)
            elif tick == 27:
                carrier_id = p7.player_id
                p7.has_ball = True
                last_touch_id = p7.player_id
                last_touch_team = TeamSide.HOME
            elif tick == 60:
                impact_spd = max(6.4, math.hypot(d3.vx, d3.vz))
                verdict = evaluate_tackle_foul(
                    contact_x=p7.x,
                    contact_z=p7.z,
                    defending_side=TeamSide.AWAY,
                    ball_contact_first=False,
                    impact_speed=impact_spd,
                    from_behind=True,
                    is_dogso=False,
                    verdict_id=f"{resolved_match_id}-vrd-tackle",
                    offending_player_id=d3.player_id,
                    freeze_tick=tick,
                )
                d3.action_anim = AnimationState.TACKLE
                d3.action_ticks_remaining = 6
                p7.action_anim = AnimationState.STUMBLE
                p7.action_ticks_remaining = 10
                p7.has_ball = False
                carrier_id = None
                physics.kick((5.2, 0.4, -3.6))

                event_counter += 1
                pen_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.PENALTY,
                    TeamSide.HOME,
                    f"Penalty kick! {d3.full_name} brings down {p7.full_name} inside the box.",
                    p7.x,
                    BALL_RADIUS,
                    p7.z,
                    primary_player_id=p7.player_id,
                    secondary_player_id=d3.player_id,
                    is_key_incident=True,
                    verdict=verdict,
                )
                tick_events.append(pen_evt)
                all_events.append(pen_evt)
                tick_verdicts.append(verdict)

                event_counter += 1
                card_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.YELLOW_CARD,
                    TeamSide.AWAY,
                    f"Yellow card shown to {d3.full_name} for a reckless challenge in the box.",
                    d3.x,
                    BALL_RADIUS,
                    d3.z,
                    primary_player_id=d3.player_id,
                )
                tick_events.append(card_evt)
                all_events.append(card_evt)

        elif scenario_id == "dogso_red_card":
            p6 = by_id["home-6"]
            p9 = by_id["home-9"]
            d4 = by_id["away-4"]

            if tick < 12:
                _step_player_toward(p6, 13.0, -1.8, 2.5, bs.x, bs.z)
                _step_player_toward(p9, 20.5, 0.5, 4.5, bs.x, bs.z)
                _step_player_toward(d4, 22.8, 2.2, 3.0, bs.x, bs.z)
            elif tick < 23:
                _step_player_toward(p6, 15.0, -1.5, 2.2, bs.x, bs.z)
                _step_player_toward(p9, 24.5, 0.5, 7.6, bs.x, bs.z)
                _step_player_toward(d4, 25.0, 1.4, 6.4, bs.x, bs.z)
            elif tick <= 58:
                _step_player_toward(p6, 20.0, -1.5, 3.0, bs.x, bs.z)
                # Striker sprints toward goal reaching ~33.55m outside 36.0m box at tick 58
                _step_player_toward(p9, 34.0, 0.5, 6.2, bs.x, bs.z)
                # Last defender chases from behind clipping striker just outside penalty arc
                _step_player_toward(d4, p9.x - 0.55, p9.z + 0.25, 6.8, bs.x, bs.z)
            else:
                _step_player_toward(p9, p9.x, p9.z, 0.0, bs.x, bs.z)
                _step_player_toward(d4, d4.x, d4.z, 0.0, bs.x, bs.z)
                _step_player_toward(p6, p6.x, p6.z, 0.0, bs.x, bs.z)

            if tick == 12:
                vx, vy, vz = physics.solve_kick_velocity(
                    (p6.x, BALL_RADIUS, p6.z), (24.5, BALL_RADIUS, 0.5), 1.0
                )
                physics.kick((vx, vy, vz))
                p6.has_ball = False
                p6.action_anim = AnimationState.PASS
                p6.action_ticks_remaining = 4
                carrier_id = None
                event_counter += 1
                evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.PASS,
                    TeamSide.HOME,
                    f"{p6.full_name} plays {p9.full_name} through on goal.",
                    bs.x,
                    bs.y,
                    bs.z,
                    primary_player_id=p6.player_id,
                    secondary_player_id=p9.player_id,
                )
                tick_events.append(evt)
                all_events.append(evt)
            elif tick == 23:
                carrier_id = p9.player_id
                p9.has_ball = True
                last_touch_id = p9.player_id
                last_touch_team = TeamSide.HOME
            elif tick == 58:
                impact_spd = max(6.6, math.hypot(d4.vx, d4.vz))
                verdict = evaluate_tackle_foul(
                    contact_x=p9.x,
                    contact_z=p9.z,
                    defending_side=TeamSide.AWAY,
                    ball_contact_first=False,
                    impact_speed=impact_spd,
                    from_behind=True,
                    is_dogso=True,
                    verdict_id=f"{resolved_match_id}-vrd-dogso",
                    offending_player_id=d4.player_id,
                    freeze_tick=tick,
                )
                d4.action_anim = AnimationState.TACKLE
                d4.action_ticks_remaining = 6
                p9.action_anim = AnimationState.STUMBLE
                p9.action_ticks_remaining = 10
                p9.has_ball = False
                carrier_id = None
                physics.kick((7.0, 0.2, -0.5))

                event_counter += 1
                foul_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.FOUL,
                    TeamSide.HOME,
                    f"DOGSO foul just outside penalty area! {d4.full_name} clips {p9.full_name}.",
                    p9.x,
                    BALL_RADIUS,
                    p9.z,
                    primary_player_id=p9.player_id,
                    secondary_player_id=d4.player_id,
                    is_key_incident=True,
                    verdict=verdict,
                )
                tick_events.append(foul_evt)
                all_events.append(foul_evt)
                tick_verdicts.append(verdict)

                event_counter += 1
                red_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.RED_CARD,
                    TeamSide.AWAY,
                    f"Red card! {d4.full_name} sent off for denying an obvious goalscoring opportunity.",
                    d4.x,
                    BALL_RADIUS,
                    d4.z,
                    primary_player_id=d4.player_id,
                )
                tick_events.append(red_evt)
                all_events.append(red_evt)

        elif scenario_id == "penalty_area_handball":
            p10 = by_id["home-10"]
            p9 = by_id["home-9"]
            d5 = by_id["away-5"]

            if tick < 14:
                _step_player_toward(p10, 26.0, -7.5, 2.4, bs.x, bs.z)
                _step_player_toward(p9, 31.2, -4.6, 2.0, bs.x, bs.z)
                _step_player_toward(d5, 41.2, 0.8, 3.2, bs.x, bs.z)
            elif tick < 27:
                _step_player_toward(p10, 27.5, -7.0, 1.5, bs.x, bs.z)
                _step_player_toward(p9, 32.0, -4.2, 2.2, bs.x, bs.z)
                _step_player_toward(d5, 41.2, -0.6, 3.4, bs.x, bs.z)
            elif tick <= 48:
                _step_player_toward(p10, 29.0, -6.5, 1.5, bs.x, bs.z)
                if tick <= 42:
                    _step_player_toward(p9, 33.4, -3.1, 3.2, bs.x, bs.z)
                else:
                    _step_player_toward(p9, 34.0, -2.8, 1.2, bs.x, bs.z)
                # Center-back slides across inside box to (41.2, -1.6) to block shot
                _step_player_toward(d5, 41.2, -1.6, 4.2, bs.x, bs.z)
            else:
                _step_player_toward(p9, p9.x, p9.z, 0.0, bs.x, bs.z)
                _step_player_toward(d5, d5.x, d5.z, 0.0, bs.x, bs.z)
                _step_player_toward(p10, p10.x, p10.z, 0.0, bs.x, bs.z)

            if tick == 14:
                vx, vy, vz = physics.solve_kick_velocity(
                    (p10.x, BALL_RADIUS, p10.z), (32.0, BALL_RADIUS, -4.2), 1.0
                )
                physics.kick((vx, vy, vz))
                p10.has_ball = False
                p10.action_anim = AnimationState.PASS
                p10.action_ticks_remaining = 4
                carrier_id = None
                event_counter += 1
                evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.PASS,
                    TeamSide.HOME,
                    f"{p10.full_name} tees up {p9.full_name} just outside the box.",
                    bs.x,
                    bs.y,
                    bs.z,
                    primary_player_id=p10.player_id,
                    secondary_player_id=p9.player_id,
                )
                tick_events.append(evt)
                all_events.append(evt)
            elif tick == 27:
                carrier_id = p9.player_id
                p9.has_ball = True
                last_touch_id = p9.player_id
                last_touch_team = TeamSide.HOME
            elif tick == 42:
                # Shot struck cleanly through defender position (41.2, 1.28, -1.6) in 0.60s (tick 48)
                vx, vy, vz = physics.solve_kick_velocity(
                    (p9.x, BALL_RADIUS, p9.z), (41.2, 1.28, -1.6), 0.60
                )
                physics.kick((vx, vy, vz), spin=(0.0, -3.5, 0.0))
                p9.has_ball = False
                p9.action_anim = AnimationState.SHOOT
                p9.action_ticks_remaining = 5
                carrier_id = None
                event_counter += 1
                shot_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.SHOT,
                    TeamSide.HOME,
                    f"{p9.full_name} hits a fierce drive toward goal.",
                    bs.x,
                    bs.y,
                    bs.z,
                    primary_player_id=p9.player_id,
                    xg=0.22,
                )
                tick_events.append(shot_evt)
                all_events.append(shot_evt)
            elif tick == 48:
                # Shot strikes center-back's extended arm inside box -> deflects outward
                physics.kick((-7.5, 2.0, -4.8), spin=(2.0, 4.0, 0.0))
                d5.action_anim = AnimationState.STUMBLE
                d5.action_ticks_remaining = 5
                last_touch_id = d5.player_id
                last_touch_team = TeamSide.AWAY

                verdict = evaluate_handball(
                    contact_x=d5.x,
                    contact_z=d5.z,
                    defending_side=TeamSide.AWAY,
                    arm_extension_deg=72.0,
                    unnatural_silhouette=True,
                    immediate_goal_by_attacker=False,
                    verdict_id=f"{resolved_match_id}-vrd-handball",
                    offending_player_id=d5.player_id,
                    stops_promising_attack=True,
                    freeze_tick=tick,
                )

                event_counter += 1
                pen_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.PENALTY,
                    TeamSide.HOME,
                    f"Handball penalty! Shot strikes {d5.full_name}'s extended arm inside the penalty box.",
                    d5.x,
                    bs.y,
                    d5.z,
                    primary_player_id=d5.player_id,
                    secondary_player_id=p9.player_id,
                    is_key_incident=True,
                    verdict=verdict,
                )
                tick_events.append(pen_evt)
                all_events.append(pen_evt)
                tick_verdicts.append(verdict)

                event_counter += 1
                card_evt = _make_event(
                    resolved_match_id,
                    event_counter,
                    tick,
                    MatchEventType.YELLOW_CARD,
                    TeamSide.AWAY,
                    f"Yellow card shown to {d5.full_name} for stopping a goalbound shot by handball.",
                    d5.x,
                    BALL_RADIUS,
                    d5.z,
                    primary_player_id=d5.player_id,
                )
                tick_events.append(card_evt)
                all_events.append(card_evt)

        # Keep remaining players subtly breathing/tracking ball naturally
        handled_ids = {
            "marginal_offside_trap": {"home-10", "home-9", "away-4", "away-5", "away-2", "away-3"},
            "penalty_box_slide_tackle": {"home-8", "home-7", "away-3"},
            "dogso_red_card": {"home-6", "home-9", "away-4"},
            "penalty_area_handball": {"home-10", "home-9", "away-5"},
        }[scenario_id]

        for p in players:
            if p.player_id in handled_ids:
                continue
            bx_base, bz_base = base_targets[p.player_id]
            if p.role == "GK":
                goal_x = -48.5 if p.team == TeamSide.HOME else 48.5
                gz = _clamp(bs.z * 0.25, -3.1, 3.1)
                _step_player_toward(p, goal_x, gz, 3.5, bs.x, bs.z)
            else:
                shift_x = _clamp((bs.x - 15.0) * 0.14, -4.0, 4.0)
                shift_z = _clamp(bs.z * 0.12, -2.5, 2.5)
                tx = _clamp(bx_base + shift_x, -47.0, 47.0)
                tz = _clamp(bz_base + shift_z, -PITCH_HALF_WIDTH + 1.5, PITCH_HALF_WIDTH - 1.5)
                _step_player_toward(p, tx, tz, 2.8, bs.x, bs.z)

        # Advance ball physics or glue to carrier feet cleanly
        if carrier_id is not None:
            carrier = by_id[carrier_id]
            physics.state.x = _clamp(
                carrier.x + math.sin(carrier.yaw) * 0.55,
                -PITCH_HALF_LENGTH + 0.15,
                PITCH_HALF_LENGTH - 0.15,
            )
            physics.state.y = BALL_RADIUS
            physics.state.z = _clamp(
                carrier.z + math.cos(carrier.yaw) * 0.55,
                -PITCH_HALF_WIDTH + 0.15,
                PITCH_HALF_WIDTH - 0.15,
            )
            physics.state.vx = carrier.vx
            physics.state.vy = 0.0
            physics.state.vz = carrier.vz
        else:
            physics.step_tick()

        frames.append(
            _build_tick_frame(
                resolved_match_id,
                tick,
                players,
                physics,
                last_touch_id,
                last_touch_team,
                tick_events,
                tick_verdicts,
            )
        )

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    summary = MatchSummary(
        match_id=resolved_match_id,
        title=f"Rule Vision: {descriptor.title}",
        competition="Football Vision Rule Lab",
        season="2026/27",
        kickoff_utc=datetime(2026, 12, 10, 20, 0, tzinfo=timezone.utc),
        home_team="Home FC (4-3-3)",
        away_team="Away United (4-2-3-1)",
        home_score=0,
        away_score=0,
        status=MatchStatus.SIMULATED,
        duration_seconds=float(SCENARIO_DURATION_SECONDS),
        frame_rate_hz=TICK_RATE_HZ,
        total_frames=total_ticks,
        data_source=DataSourceType.SIMULATED,
    )

    return (
        SimulationResult(
            summary=summary,
            frames=frames,
            events=all_events,
            generation_time_ms=elapsed_ms,
        ),
        players,
    )
