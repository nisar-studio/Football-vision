from dataclasses import dataclass
from datetime import datetime, timezone
import math
import random
import time

from app.engine.formations import (
    PlayerTemplate,
    PossessionPhase,
    compute_dynamic_anchor,
    compute_kickoff_anchor,
    get_formation_templates,
)
from app.engine.physics import (
    BALL_RADIUS,
    BoundaryStatus,
    BallPhysicsEngine,
    GOAL_HALF_WIDTH,
    GOAL_HEIGHT,
    PITCH_HALF_LENGTH,
    PITCH_HALF_WIDTH,
)
from app.rules.rule_engine import evaluate_offside, evaluate_tackle_foul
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

TICK_RATE_HZ: int = 10
TICK_DT: float = 0.1
MAX_PLAYER_SPEED: float = 8.4  # <= 9.5 m/s realistic athlete sprint ceiling
MAX_PLAYER_ACCEL: float = 13.0  # m/s^2
MIN_TEAMMATE_SEPARATION: float = 3.2  # m


def _clamp(value: float, low: float, high: float) -> float:
    if value < low:
        return low
    if value > high:
        return high
    return value


def _normalize_angle(rad: float) -> float:
    while rad > math.pi:
        rad -= 2.0 * math.pi
    while rad < -math.pi:
        rad += 2.0 * math.pi
    return rad


@dataclass(slots=True)
class SimPlayer:
    """Lightweight mutable simulation state for one player."""

    player_id: str
    team: TeamSide
    jersey_number: int
    role: str
    full_name: str
    template: PlayerTemplate
    x: float
    z: float
    vx: float = 0.0
    vz: float = 0.0
    yaw: float = 0.0
    stamina: float = 1.0
    anim_state: AnimationState = AnimationState.IDLE
    has_ball: bool = False
    kick_cooldown_ticks: int = 0
    action_ticks_remaining: int = 0
    action_anim: AnimationState = AnimationState.IDLE


@dataclass(slots=True)
class SimulationResult:
    """Complete deterministic 10Hz match payload."""

    summary: MatchSummary
    frames: list[MatchTickFrame]
    events: list[MatchEvent]
    generation_time_ms: float


class DeterministicMatchSimulator:
    """Seeded 10Hz football match simulator using analytical 3D ball physics."""

    def __init__(
        self,
        seed: int = 42,
        duration_seconds: int = 120,
        home_formation: str = "4-3-3",
        away_formation: str = "4-2-3-1",
        match_id: str | None = None,
    ) -> None:
        self.seed = seed
        self.duration_seconds = duration_seconds
        self.home_formation = home_formation
        self.away_formation = away_formation
        self.match_id = match_id or f"sim-{seed}-{duration_seconds}s"
        self.rng = random.Random(seed)
        self.physics = BallPhysicsEngine()

        self.home_templates = get_formation_templates(home_formation)
        self.away_templates = get_formation_templates(away_formation)
        self.players: list[SimPlayer] = []
        self._player_by_id: dict[str, SimPlayer] = {}

        self.home_score = 0
        self.away_score = 0
        self.possession_team: TeamSide | None = TeamSide.HOME
        self.ball_carrier_id: str | None = None
        self.last_touch_player_id: str | None = None
        self.last_touch_team: TeamSide | None = None
        self.carrier_hold_ticks: int = 0
        self.goal_celebration_ticks: int = 0
        self.pending_kickoff_team: TeamSide = TeamSide.HOME
        self.event_counter: int = 0
        self._pending_pass_offside: tuple[str, RuleVerdict] | None = None
        self._last_restart_type: str = "KICKOFF"
        self._tick_verdicts: list[RuleVerdict] = []

        self._init_players()

    def _init_players(self) -> None:
        self.players.clear()
        self._player_by_id.clear()
        for team, templates in (
            (TeamSide.HOME, self.home_templates),
            (TeamSide.AWAY, self.away_templates),
        ):
            yaw = math.pi / 2.0 if team == TeamSide.HOME else -math.pi / 2.0
            for tpl in templates:
                kx, kz = compute_kickoff_anchor(tpl, team)
                pid = f"{team.value.lower()}-{tpl.jersey_number}"
                sp = SimPlayer(
                    player_id=pid,
                    team=team,
                    jersey_number=tpl.jersey_number,
                    role=tpl.role,
                    full_name=tpl.full_name,
                    template=tpl,
                    x=kx,
                    z=kz,
                    yaw=yaw,
                )
                self.players.append(sp)
                self._player_by_id[pid] = sp

    def _reset_for_kickoff(self, kickoff_team: TeamSide) -> None:
        self.physics.reset(position=(0.0, BALL_RADIUS, 0.0))
        self.possession_team = kickoff_team
        self.ball_carrier_id = None
        self.carrier_hold_ticks = 0
        for p in self.players:
            kx, kz = compute_kickoff_anchor(p.template, p.team)
            p.x = kx
            p.z = kz
            p.vx = 0.0
            p.vz = 0.0
            p.yaw = math.pi / 2.0 if p.team == TeamSide.HOME else -math.pi / 2.0
            p.anim_state = AnimationState.IDLE
            p.has_ball = False
            p.kick_cooldown_ticks = 0
            p.action_ticks_remaining = 0

        # Give kickoff to the team's #9 striker (or first ATT player)
        striker = next(
            (p for p in self.players if p.team == kickoff_team and p.jersey_number == 9),
            next(p for p in self.players if p.team == kickoff_team and p.template.line == "ATT"),
        )
        striker.x = -0.5 if kickoff_team == TeamSide.HOME else 0.5
        self._pending_pass_offside = None
        self._last_restart_type = "KICKOFF"
        self._tick_verdicts.clear()
        striker.z = 0.0
        self.ball_carrier_id = striker.player_id
        self.last_touch_player_id = striker.player_id
        self.last_touch_team = kickoff_team
        striker.has_ball = True

    def _emit_event(
        self,
        tick_events: list[MatchEvent],
        all_events: list[MatchEvent],
        tick: int,
        event_type: MatchEventType,
        team: TeamSide | None,
        description: str,
        primary_player_id: str | None = None,
        secondary_player_id: str | None = None,
        xg: float | None = None,
        is_key_incident: bool = False,
        verdict: RuleVerdict | None = None,
    ) -> None:
        self.event_counter += 1
        bx = _clamp(self.physics.state.x, -64.5, 64.5)
        by = _clamp(self.physics.state.y, 0.0, 59.5)
        bz = _clamp(self.physics.state.z, -44.5, 44.5)
        evt = MatchEvent(
            event_id=f"{self.match_id}-evt-{self.event_counter:04d}",
            match_id=self.match_id,
            tick=tick,
            timestamp_ms=tick * 100,
            period=1,
            match_clock_seconds=round(tick * TICK_DT, 2),
            event_type=event_type,
            team=team,
            primary_player_id=primary_player_id,
            secondary_player_id=secondary_player_id,
            position=PitchPosition(x=bx, y=by, z=bz),
            xg=xg,
            is_key_incident=is_key_incident,
            verdict=verdict,
            description=description,
            data_source=DataSourceType.SIMULATED,
        )
        tick_events.append(evt)
        all_events.append(evt)
        if verdict is not None:
            self._tick_verdicts.append(verdict)

    def _select_pressers(self, team: TeamSide) -> set[str]:
        """Select up to 1 primary presser (+ optional cover) to prevent bunching."""
        bx, bz = self.physics.state.x, self.physics.state.z
        candidates = [
            p
            for p in self.players
            if p.team == team and p.template.line != "GK"
        ]
        candidates.sort(key=lambda p: (p.x - bx) ** 2 + (p.z - bz) ** 2)
        if not candidates:
            return set()
        return {candidates[0].player_id}

    def _is_lane_blocked(
        self,
        ax: float,
        az: float,
        tx: float,
        tz: float,
        defending_team: TeamSide,
        corridor_radius: float = 2.0,
    ) -> float:
        """Return minimum opponent clearance distance to pass segment (a -> t)."""
        seg_x = tx - ax
        seg_z = tz - az
        seg_len_sq = seg_x * seg_x + seg_z * seg_z
        if seg_len_sq < 1e-6:
            return 99.0
        min_clearance = 99.0
        for opp in self.players:
            if opp.team != defending_team:
                continue
            proj = ((opp.x - ax) * seg_x + (opp.z - az) * seg_z) / seg_len_sq
            if proj <= 0.08 or proj >= 0.95:
                continue
            cx = ax + proj * seg_x
            cz = az + proj * seg_z
            dist = math.hypot(opp.x - cx, opp.z - cz)
            if dist < min_clearance:
                min_clearance = dist
            if dist < corridor_radius:
                return dist
        return min_clearance

    def _compute_xg(self, sx: float, sz: float, attack_dir: float) -> float:
        goal_x = PITCH_HALF_LENGTH * attack_dir
        dx = abs(goal_x - sx)
        dist = math.hypot(dx, sz)
        angle_factor = _clamp(dx / max(1.0, dist), 0.15, 1.0)
        xg = math.exp(-0.115 * max(0.0, dist - 5.0)) * angle_factor * 0.68
        return round(_clamp(xg, 0.02, 0.85), 3)

    def _handle_carrier_decision(
        self,
        carrier: SimPlayer,
        tick: int,
        tick_events: list[MatchEvent],
        all_events: list[MatchEvent],
    ) -> None:
        attack_dir = 1.0 if carrier.team == TeamSide.HOME else -1.0
        defending_team = TeamSide.AWAY if carrier.team == TeamSide.HOME else TeamSide.HOME
        opp_goal_x = PITCH_HALF_LENGTH * attack_dir

        dist_to_goal = math.hypot(opp_goal_x - carrier.x, carrier.z)
        nearest_opp_dist = min(
            (
                math.hypot(o.x - carrier.x, o.z - carrier.z)
                for o in self.players
                if o.team == defending_team
            ),
            default=99.0,
        )

        # Goalkeeper immediately distributes to open defender/midfielder
        min_hold = 2 if carrier.role == "GK" else 3
        if self.carrier_hold_ticks < min_hold:
            return

        # 1. Evaluate Shooting Utility (evaluate open goal corners excluding GK)
        best_shot_target_z = 0.0
        best_shot_clearance = -1.0
        if carrier.role != "GK" and dist_to_goal <= 30.0:
            for cand_z in (-2.6, 0.0, 2.6):
                # Check defender blocks along shot line (excluding opponent GK near goal line)
                seg_x = opp_goal_x - carrier.x
                seg_z = cand_z - carrier.z
                seg_len_sq = seg_x * seg_x + seg_z * seg_z or 1.0
                min_def_clear = 99.0
                for opp in self.players:
                    if opp.team != defending_team or opp.role == "GK":
                        continue
                    proj = ((opp.x - carrier.x) * seg_x + (opp.z - carrier.z) * seg_z) / seg_len_sq
                    if 0.05 < proj < 0.95:
                        cx = carrier.x + proj * seg_x
                        cz = carrier.z + proj * seg_z
                        d = math.hypot(opp.x - cx, opp.z - cz)
                        if d < min_def_clear:
                            min_def_clear = d
                if min_def_clear > best_shot_clearance:
                    best_shot_clearance = min_def_clear
                    best_shot_target_z = cand_z

        shoot_score = -1.0
        if carrier.role != "GK" and dist_to_goal <= 30.0 and best_shot_clearance > 1.05:
            shoot_score = (
                (32.0 - dist_to_goal) / 32.0 * 0.92
                + (0.28 if abs(carrier.z) < 15.0 else 0.08)
                + self.rng.uniform(-0.04, 0.14)
            )

        if shoot_score >= 0.48:
            target_z = _clamp(best_shot_target_z + self.rng.uniform(-1.1, 1.1), -3.55, 3.55)
            target_y = self.rng.uniform(0.3, 2.1)
            flight_t = _clamp(dist_to_goal / 28.0, 0.35, 1.2)
            vx, vy, vz = self.physics.solve_kick_velocity(
                (carrier.x, BALL_RADIUS, carrier.z),
                (opp_goal_x + 0.45 * attack_dir, target_y, target_z),
                flight_t,
                loft_y=target_y,
            )
            spin_y = self.rng.uniform(-14.0, 14.0)
            self.physics.kick((vx, vy, vz), spin=(0.0, spin_y, 0.0))
            carrier.has_ball = False
            carrier.kick_cooldown_ticks = 4
            carrier.action_anim = AnimationState.SHOOT
            carrier.action_ticks_remaining = 4
            carrier.yaw = math.atan2(vx, vz)
            self.ball_carrier_id = None
            self.carrier_hold_ticks = 0
            self.possession_team = None
            self.last_touch_player_id = carrier.player_id
            self.last_touch_team = carrier.team

            self._pending_pass_offside = None
            self._last_restart_type = "OPEN_PLAY"
            xg = self._compute_xg(carrier.x, carrier.z, attack_dir)
            self._emit_event(
                tick_events,
                all_events,
                tick,
                MatchEventType.SHOT,
                carrier.team,
                f"{carrier.full_name} shoots toward goal (xG {xg:.2f}).",
                primary_player_id=carrier.player_id,
                xg=xg,
            )
            return

        # 2. Evaluate Passing Utility across teammates
        best_target: SimPlayer | None = None
        best_pass_score = -999.0

        for mate in self.players:
            if mate.team != carrier.team or mate.player_id == carrier.player_id:
                continue
            if mate.role == "GK" and carrier.role != "GK" and (carrier.x * attack_dir) > -10.0:
                continue

            dist = math.hypot(mate.x - carrier.x, mate.z - carrier.z)
            if dist < 5.0 or dist > 44.0:
                continue

            progress = ((mate.x - carrier.x) * attack_dir) / 35.0
            opp_near_mate = min(
                (
                    math.hypot(o.x - mate.x, o.z - mate.z)
                    for o in self.players
                    if o.team == defending_team
                ),
                default=20.0,
            )
            lane_clear = self._is_lane_blocked(
                carrier.x, carrier.z, mate.x, mate.z, defending_team, 1.9
            )
            if lane_clear < 1.5:
                continue

            sweet_dist = 1.0 - abs(dist - 17.0) / 32.0
            score = (
                progress * 0.65
                + min(opp_near_mate, 12.0) * 0.06
                + min(lane_clear, 8.0) * 0.05
                + sweet_dist * 0.35
                + self.rng.uniform(-0.04, 0.04)
            )
            if carrier.role == "GK" and mate.role == "GK":
                continue
            if score > best_pass_score:
                best_pass_score = score
                best_target = mate

        dribble_score = (
            0.78
            if nearest_opp_dist > 5.0 and carrier.role != "GK" and dist_to_goal > 14.0
            else 0.12
        )
        if best_target is not None and (
            carrier.role == "GK"
            or nearest_opp_dist < 5.0
            or self.carrier_hold_ticks >= 14
            or best_pass_score > dribble_score
        ):
            dist = math.hypot(best_target.x - carrier.x, best_target.z - carrier.z)
            lead_t = _clamp(dist / 20.0, 0.25, 0.75)
            tx = _clamp(
                best_target.x + best_target.vx * lead_t + 1.4 * attack_dir,
                -49.0,
                49.0,
            )
            tz = _clamp(best_target.z + best_target.vz * lead_t, -31.5, 31.5)
            flight_t = _clamp(dist / 16.5, 0.45, 1.85)
            loft_y = 2.4 if dist >= 25.0 else 0.0

            vx, vy, vz = self.physics.solve_kick_velocity(
                (carrier.x, BALL_RADIUS, carrier.z),
                (tx, BALL_RADIUS, tz),
                flight_t,
                loft_y=loft_y,
            )
            self.physics.kick((vx, vy, vz), spin=(0.0, self.rng.uniform(-4.0, 4.0), 0.0))
            carrier.has_ball = False
            carrier.kick_cooldown_ticks = 4
            carrier.action_anim = AnimationState.PASS
            offside_verdict = evaluate_offside(
                attacking_dir=int(attack_dir),
                pass_tick=tick,
                ball_x=carrier.x,
                attacker_x=best_target.x,
                defender_xs=[o.x for o in self.players if o.team == defending_team],
                restart_type=self._last_restart_type,
                active_play=True,
                verdict_id=f"{self.match_id}-vrd-off-{tick}",
                offending_player_id=best_target.player_id,
            )
            self._last_restart_type = "OPEN_PLAY"
            self._pending_pass_offside = (
                (best_target.player_id, offside_verdict)
                if offside_verdict.is_infringement
                else None
            )
            carrier.action_ticks_remaining = 3
            carrier.yaw = math.atan2(vx, vz)
            self.ball_carrier_id = None
            self.carrier_hold_ticks = 0
            self.possession_team = None
            self.last_touch_player_id = carrier.player_id
            self.last_touch_team = carrier.team

            self._emit_event(
                tick_events,
                all_events,
                tick,
                MatchEventType.PASS,
                carrier.team,
                f"{carrier.full_name} passes to {best_target.full_name}.",
                primary_player_id=carrier.player_id,
                secondary_player_id=best_target.player_id,
            )

    def _update_players(self) -> None:
        bx, bz = self.physics.state.x, self.physics.state.z
        bvx, bvz = self.physics.state.vx, self.physics.state.vz

        home_phase = (
            PossessionPhase.ATTACKING
            if self.possession_team == TeamSide.HOME
            else PossessionPhase.DEFENDING
            if self.possession_team == TeamSide.AWAY
            else PossessionPhase.TRANSITION
        )
        away_phase = (
            PossessionPhase.ATTACKING
            if self.possession_team == TeamSide.AWAY
            else PossessionPhase.DEFENDING
            if self.possession_team == TeamSide.HOME
            else PossessionPhase.TRANSITION
        )

        home_pressers = (
            self._select_pressers(TeamSide.HOME)
            if self.possession_team != TeamSide.HOME
            else set()
        )
        away_pressers = (
            self._select_pressers(TeamSide.AWAY)
            if self.possession_team != TeamSide.AWAY
            else set()
        )
        pressers = home_pressers | away_pressers

        # Detect if ball is a live shot flying toward Home or Away goal
        ball_speed_x = self.physics.state.vx
        home_gk_shot_threat = ball_speed_x < -10.0 and self.physics.state.x < -15.0
        away_gk_shot_threat = ball_speed_x > 10.0 and self.physics.state.x > 15.0

        for p in self.players:
            if p.kick_cooldown_ticks > 0:
                p.kick_cooldown_ticks -= 1
            if p.action_ticks_remaining > 0:
                p.action_ticks_remaining -= 1

            attack_dir = 1.0 if p.team == TeamSide.HOME else -1.0
            phase = home_phase if p.team == TeamSide.HOME else away_phase
            tx, tz = compute_dynamic_anchor(p.template, p.team, bx, bz, phase)
            desired_speed = 4.6

            if p.player_id == self.ball_carrier_id:
                # Dribble toward opponent goal while steering slightly away from nearest opponent
                goal_x = PITCH_HALF_LENGTH * attack_dir
                dx_g = goal_x - p.x
                dz_g = -p.z * 0.25
                norm = math.hypot(dx_g, dz_g) or 1.0
                dir_x, dir_z = dx_g / norm, dz_g / norm

                # Gentle obstacle avoidance
                for opp in self.players:
                    if opp.team == p.team:
                        continue
                    ox, oz = p.x - opp.x, p.z - opp.z
                    od = math.hypot(ox, oz)
                    if 0.1 < od < 6.0:
                        dir_x += (ox / od) * 0.45
                        dir_z += (oz / od) * 0.45

                tx = _clamp(p.x + dir_x * 6.0, -49.5, 49.5)
                tz = _clamp(p.z + dir_z * 6.0, -32.0, 32.0)
                desired_speed = 5.4
            elif p.player_id in pressers:
                # Single nearest defender closes down ball/intercept point
                tx = _clamp(bx + bvx * 0.25, -51.0, 51.0)
                tz = _clamp(bz + bvz * 0.25, -33.0, 33.0)
                desired_speed = 7.6
            elif p.role == "GK":
                if p.team == TeamSide.HOME and home_gk_shot_threat:
                    t_goal = max(0.05, (-PITCH_HALF_LENGTH - bx) / min(-0.1, bvx))
                    pred_z = _clamp(bz + bvz * t_goal, -GOAL_HALF_WIDTH, GOAL_HALF_WIDTH)
                    tx = -50.2
                    tz = pred_z
                    desired_speed = 7.4
                    if t_goal < 0.45 and p.action_ticks_remaining == 0:
                        p.action_anim = AnimationState.SAVE
                        p.action_ticks_remaining = 5
                elif p.team == TeamSide.AWAY and away_gk_shot_threat:
                    t_goal = max(0.05, (PITCH_HALF_LENGTH - bx) / max(0.1, bvx))
                    pred_z = _clamp(bz + bvz * t_goal, -GOAL_HALF_WIDTH, GOAL_HALF_WIDTH)
                    tx = 50.2
                    tz = pred_z
                    desired_speed = 7.4
                    if t_goal < 0.45 and p.action_ticks_remaining == 0:
                        p.action_anim = AnimationState.SAVE
                        p.action_ticks_remaining = 5
                else:
                    desired_speed = 3.8
            elif phase == PossessionPhase.ATTACKING and p.template.line == "ATT":
                # Support runs ahead of the ball in wide channels
                tx = _clamp(tx + 5.5 * attack_dir, -48.0, 48.0)
                desired_speed = 6.2

            # Pairwise minimum separation among teammates to prevent bunching
            sep_x = 0.0
            sep_z = 0.0
            for mate in self.players:
                if mate.team != p.team or mate.player_id == p.player_id:
                    continue
                dx = p.x - mate.x
                dz = p.z - mate.z
                d = math.hypot(dx, dz)
                if 1e-4 < d < MIN_TEAMMATE_SEPARATION:
                    push = (MIN_TEAMMATE_SEPARATION - d) / MIN_TEAMMATE_SEPARATION
                    sep_x += (dx / d) * push * 4.0
                    sep_z += (dz / d) * push * 4.0

            to_tx = tx + sep_x - p.x
            to_tz = tz + sep_z - p.z
            dist_to_target = math.hypot(to_tx, to_tz)

            if dist_to_target < 0.25:
                dvx = 0.0
                dvz = 0.0
            else:
                target_speed = min(desired_speed, dist_to_target * 2.5, MAX_PLAYER_SPEED)
                dvx = (to_tx / dist_to_target) * target_speed
                dvz = (to_tz / dist_to_target) * target_speed

            # Smooth acceleration clamp
            ddx = dvx - p.vx
            ddz = dvz - p.vz
            dv_mag = math.hypot(ddx, ddz)
            max_dv = MAX_PLAYER_ACCEL * TICK_DT
            if dv_mag > max_dv and dv_mag > 1e-9:
                scale = max_dv / dv_mag
                p.vx += ddx * scale
                p.vz += ddz * scale
            else:
                p.vx = dvx
                p.vz = dvz

            speed = math.hypot(p.vx, p.vz)
            if speed > MAX_PLAYER_SPEED:
                scale = MAX_PLAYER_SPEED / speed
                p.vx *= scale
                p.vz *= scale
                speed = MAX_PLAYER_SPEED

            p.x = _clamp(p.x + p.vx * TICK_DT, -54.0, 54.0)
            p.z = _clamp(p.z + p.vz * TICK_DT, -35.5, 35.5)

            # Update facing yaw and animation state
            if p.action_ticks_remaining > 0:
                p.anim_state = p.action_anim
            elif p.has_ball and speed > 0.6:
                p.anim_state = AnimationState.DRIBBLE
            elif speed >= 6.1:
                p.anim_state = AnimationState.SPRINT
            elif speed >= 2.2:
                p.anim_state = AnimationState.JOG
            elif speed >= 0.45:
                p.anim_state = AnimationState.WALK
            else:
                p.anim_state = AnimationState.IDLE

            if speed > 0.35:
                p.yaw = _normalize_angle(math.atan2(p.vx, p.vz))
            elif p.action_ticks_remaining == 0:
                # Face toward ball when stationary
                to_bx = bx - p.x
                to_bz = bz - p.z
                if math.hypot(to_bx, to_bz) > 0.2:
                    p.yaw = _normalize_angle(math.atan2(to_bx, to_bz))

            # Subtle stamina decay during high-intensity sprinting
            if p.anim_state == AnimationState.SPRINT:
                p.stamina = max(0.15, p.stamina - 0.0005)
            else:
                p.stamina = min(1.0, p.stamina + 0.0001)

    def _check_tackle_attempt_is_clean(
        self,
        carrier: SimPlayer,
        opp: SimPlayer,
        tick: int,
        tick_events: list[MatchEvent],
        all_events: list[MatchEvent],
    ) -> bool:
        """Evaluate defender tackle attempt via RuleEngine; returns True only on legal tackle."""
        if self.rng.random() >= 0.32:
            return False

        impact_speed = math.hypot(opp.vx - carrier.vx, opp.vz - carrier.vz)
        from_behind = (
            (carrier.x - opp.x) * math.sin(carrier.yaw)
            + (carrier.z - opp.z) * math.cos(carrier.yaw)
        ) > 0.2
        ball_first = self.rng.random() < 0.80

        verdict = evaluate_tackle_foul(
            contact_x=carrier.x,
            contact_z=carrier.z,
            defending_side=opp.team,
            ball_contact_first=ball_first,
            impact_speed=impact_speed,
            from_behind=from_behind,
            is_dogso=False,
            verdict_id=f"{self.match_id}-vrd-tkl-{tick}",
            offending_player_id=opp.player_id,
            freeze_tick=tick,
        )
        if not verdict.is_infringement:
            self._pending_pass_offside = None
            self._last_restart_type = "OPEN_PLAY"
            return True

        opp.action_anim = AnimationState.TACKLE
        opp.action_ticks_remaining = 4
        opp.kick_cooldown_ticks = 8
        carrier.action_anim = AnimationState.STUMBLE
        carrier.action_ticks_remaining = 5
        self.carrier_hold_ticks = 0
        self._pending_pass_offside = None

        is_pen = verdict.outcome == "PENALTY_KICK"
        self._last_restart_type = "PENALTY" if is_pen else "FREE_KICK"
        if is_pen:
            spot_x = 41.5 if carrier.team == TeamSide.HOME else -41.5
            carrier.x = spot_x
            carrier.z = 0.0
            carrier.vx = 0.0
            carrier.vz = 0.0
            self.physics.reset(position=(spot_x, BALL_RADIUS, 0.0))

        sanction = str(verdict.key_metrics.get("sanction", "NONE"))
        self._emit_event(
            tick_events,
            all_events,
            tick,
            MatchEventType.PENALTY if is_pen else MatchEventType.FOUL,
            carrier.team,
            verdict.explanation,
            primary_player_id=carrier.player_id,
            secondary_player_id=opp.player_id,
            is_key_incident=is_pen or sanction in ("YELLOW_CARD", "RED_CARD"),
            verdict=verdict,
        )
        if sanction == "YELLOW_CARD":
            self._emit_event(
                tick_events,
                all_events,
                tick,
                MatchEventType.YELLOW_CARD,
                opp.team,
                f"Yellow card shown to {opp.full_name}.",
                primary_player_id=opp.player_id,
            )
        elif sanction == "RED_CARD":
            self._emit_event(
                tick_events,
                all_events,
                tick,
                MatchEventType.RED_CARD,
                opp.team,
                f"Red card shown to {opp.full_name}.",
                primary_player_id=opp.player_id,
            )
        return False

    def _apply_offside_trap_check(
        self,
        catcher: SimPlayer | None,
        tick: int,
        tick_events: list[MatchEvent],
        all_events: list[MatchEvent],
    ) -> SimPlayer | None:
        """Enforce pending Law 11 offside verdict when the targeted attacker touches the ball."""
        if catcher is None:
            return None
        if self._pending_pass_offside is None:
            return catcher

        offside_pid, offside_verdict = self._pending_pass_offside
        self._pending_pass_offside = None
        if catcher.player_id != offside_pid:
            return catcher

        defending_team = TeamSide.AWAY if catcher.team == TeamSide.HOME else TeamSide.HOME
        nearest_def = min(
            (p for p in self.players if p.team == defending_team),
            key=lambda p: math.hypot(p.x - catcher.x, p.z - catcher.z),
        )
        catcher.has_ball = False
        catcher.kick_cooldown_ticks = 6
        self.ball_carrier_id = nearest_def.player_id
        self.possession_team = defending_team
        self.carrier_hold_ticks = 0
        self.last_touch_player_id = nearest_def.player_id
        self.last_touch_team = defending_team
        self._last_restart_type = "FREE_KICK"
        nearest_def.has_ball = True
        self.physics.reset(position=(nearest_def.x, BALL_RADIUS, nearest_def.z))

        self._emit_event(
            tick_events,
            all_events,
            tick,
            MatchEventType.OFFSIDE,
            catcher.team,
            offside_verdict.explanation,
            primary_player_id=catcher.player_id,
            secondary_player_id=nearest_def.player_id,
            is_key_incident=True,
            verdict=offside_verdict,
        )
        return None

    def _resolve_ball_interactions(
        self,
        tick: int,
        tick_events: list[MatchEvent],
        all_events: list[MatchEvent],
    ) -> None:
        if self.ball_carrier_id is not None:
            carrier = self._player_by_id[self.ball_carrier_id]
            self.carrier_hold_ticks += 1

            # Position ball cleanly 0.55m ahead of carrier boots
            self.physics.state.x = _clamp(
                carrier.x + math.sin(carrier.yaw) * 0.55, -52.4, 52.4
            )
            self.physics.state.y = BALL_RADIUS
            self.physics.state.z = _clamp(
                carrier.z + math.cos(carrier.yaw) * 0.55, -33.9, 33.9
            )
            self.physics.state.vx = carrier.vx
            self.physics.state.vy = 0.0
            self.physics.state.vz = carrier.vz

            # Check defender tackle challenge
            for opp in self.players:
                if opp.team == carrier.team or opp.kick_cooldown_ticks > 0:
                    continue
                dist = math.hypot(opp.x - carrier.x, opp.z - carrier.z)
                if dist < 1.05:
                    if self._check_tackle_attempt_is_clean(carrier, opp, tick, tick_events, all_events):
                        carrier.has_ball = False
                        carrier.kick_cooldown_ticks = 6
                        opp.action_anim = AnimationState.TACKLE
                        opp.action_ticks_remaining = 4
                        opp.has_ball = True
                        self.ball_carrier_id = opp.player_id
                        self.possession_team = opp.team
                        self.last_touch_player_id = opp.player_id
                        self.last_touch_team = opp.team
                        self.carrier_hold_ticks = 0
                        self._emit_event(
                            tick_events,
                            all_events,
                            tick,
                            MatchEventType.TACKLE,
                            opp.team,
                            f"{opp.full_name} wins possession with a clean tackle.",
                            primary_player_id=opp.player_id,
                            secondary_player_id=carrier.player_id,
                        )
                        return
                    break

            self._handle_carrier_decision(carrier, tick, tick_events, all_events)
            return

        # Free ball: step physics 5x (5 * 0.02s = 0.1s) and check reception / boundaries
        boundary = self.physics.step_tick()

        if boundary == BoundaryStatus.IN_PLAY:
            bs = self.physics.state
            if bs.y <= 1.65:
                # Check if any eligible player intercepts or collects the ball
                best_catcher: SimPlayer | None = None
                best_dist = 99.0
                for p in self.players:
                    if p.kick_cooldown_ticks > 0:
                        continue
                    reach = 1.45 if p.role == "GK" else 0.95
                    height_cap = 2.1 if p.role == "GK" else 1.35
                    if bs.y > height_cap:
                        continue
                    d = math.hypot(p.x - bs.x, p.z - bs.z)
                    if d <= reach and d < best_dist:
                        best_dist = d
                        best_catcher = p

                best_catcher = self._apply_offside_trap_check(best_catcher, tick, tick_events, all_events)
                if best_catcher is not None:
                    prev_team = self.last_touch_team
                    is_fast_shot = bs.speed > 12.0 and best_catcher.role == "GK" and prev_team != best_catcher.team
                    is_interception = (
                        prev_team is not None
                        and prev_team != best_catcher.team
                        and not is_fast_shot
                    )

                    self.ball_carrier_id = best_catcher.player_id
                    self.possession_team = best_catcher.team
                    self.carrier_hold_ticks = 0
                    best_catcher.has_ball = True
                    self.physics.state.y = BALL_RADIUS
                    self.physics.state.vx = best_catcher.vx
                    self.physics.state.vy = 0.0
                    self.physics.state.vz = best_catcher.vz

                    if is_fast_shot:
                        best_catcher.action_anim = AnimationState.SAVE
                        best_catcher.action_ticks_remaining = 5
                        self._emit_event(
                            tick_events,
                            all_events,
                            tick,
                            MatchEventType.SAVE,
                            best_catcher.team,
                            f"{best_catcher.full_name} makes a diving save!",
                            primary_player_id=best_catcher.player_id,
                        )
                    elif is_interception:
                        self._emit_event(
                            tick_events,
                            all_events,
                            tick,
                            MatchEventType.INTERCEPTION,
                            best_catcher.team,
                            f"{best_catcher.full_name} intercepts the ball.",
                            primary_player_id=best_catcher.player_id,
                        )

                    self.last_touch_player_id = best_catcher.player_id
                    self.last_touch_team = best_catcher.team
            return

        # Boundary crossed -> GOAL or RESTART
        if boundary in (BoundaryStatus.GOAL_HOME, BoundaryStatus.GOAL_AWAY):
            scoring_team = (
                TeamSide.HOME if boundary == BoundaryStatus.GOAL_HOME else TeamSide.AWAY
            )
            conceding_team = (
                TeamSide.AWAY if scoring_team == TeamSide.HOME else TeamSide.HOME
            )
            if scoring_team == TeamSide.HOME:
                self.home_score += 1
            else:
                self.away_score += 1

            scorer = (
                self._player_by_id.get(self.last_touch_player_id)
                if self.last_touch_player_id and self.last_touch_team == scoring_team
                else None
            )
            scorer_name = scorer.full_name if scorer else scoring_team.value
            self._emit_event(
                tick_events,
                all_events,
                tick,
                MatchEventType.GOAL,
                scoring_team,
                f"GOAL for {scoring_team.value} by {scorer_name}!",
                primary_player_id=scorer.player_id if scorer else None,
            )

            for p in self.players:
                p.has_ball = False
                if p.team == scoring_team:
                    p.action_anim = AnimationState.CELEBRATE
                    p.action_ticks_remaining = 8

            self.goal_celebration_ticks = 8
            self.pending_kickoff_team = conceding_team
            self.ball_carrier_id = None
            return

        # Out of bounds -> Throw-in, Goal kick, or Corner restart
        bs = self.physics.state
        restarting_team = (
            TeamSide.AWAY if self.last_touch_team == TeamSide.HOME else TeamSide.HOME
        )

        if boundary == BoundaryStatus.OUT_TOUCHLINE:
            rz = (PITCH_HALF_WIDTH - 0.5) if bs.z > 0 else -(PITCH_HALF_WIDTH - 0.5)
            rx = _clamp(bs.x, -50.5, 50.5)
            self._pending_pass_offside = None
            self._last_restart_type = "THROW_IN"
            taker = min(
                (p for p in self.players if p.team == restarting_team and p.role != "GK"),
                key=lambda p: math.hypot(p.x - rx, p.z - rz),
            )
            taker.x = rx
            taker.z = rz
            taker.vx = 0.0
            taker.vz = 0.0
            self.physics.reset(position=(rx, BALL_RADIUS, rz))
            self.ball_carrier_id = taker.player_id
            self.possession_team = restarting_team
            self.last_touch_player_id = taker.player_id
            self.last_touch_team = restarting_team
            self.carrier_hold_ticks = 2
            taker.has_ball = True
            self._emit_event(
                tick_events,
                all_events,
                tick,
                MatchEventType.THROW_IN,
                restarting_team,
                f"Throw-in awarded to {restarting_team.value}.",
                primary_player_id=taker.player_id,
            )
        else:
            # OUT_GOAL_LINE
            crossed_right_end = bs.x > 0
            defending_end_team = TeamSide.AWAY if crossed_right_end else TeamSide.HOME

            if self.last_touch_team != defending_end_team:
                # Goal kick by defending goalkeeper
                gk = next(
                    p for p in self.players if p.team == defending_end_team and p.role == "GK"
                )
                gx = 47.0 if crossed_right_end else -47.0
                self._pending_pass_offside = None
                self._last_restart_type = "GOAL_KICK"
                gz = 4.0 if bs.z >= 0 else -4.0
                gk.x = gx
                gk.z = gz
                gk.vx = 0.0
                gk.vz = 0.0
                self.physics.reset(position=(gx, BALL_RADIUS, gz))
                self.ball_carrier_id = gk.player_id
                self.possession_team = defending_end_team
                self.last_touch_player_id = gk.player_id
                self.last_touch_team = defending_end_team
                self.carrier_hold_ticks = 2
                gk.has_ball = True
                self._emit_event(
                    tick_events,
                    all_events,
                    tick,
                    MatchEventType.GOAL_KICK,
                    defending_end_team,
                    f"Goal kick for {defending_end_team.value}.",
                    primary_player_id=gk.player_id,
                )
            else:
                # Corner kick for attacking team
                attacking_team = (
                    TeamSide.HOME if defending_end_team == TeamSide.AWAY else TeamSide.AWAY
                )
                cx = 51.8 if crossed_right_end else -51.8
                self._pending_pass_offside = None
                self._last_restart_type = "CORNER_KICK"
                cz = 33.2 if bs.z >= 0 else -33.2
                taker = min(
                    (p for p in self.players if p.team == attacking_team and p.role != "GK"),
                    key=lambda p: math.hypot(p.x - cx, p.z - cz),
                )
                taker.x = cx
                taker.z = cz
                taker.vx = 0.0
                taker.vz = 0.0
                self.physics.reset(position=(cx, BALL_RADIUS, cz))
                self.ball_carrier_id = taker.player_id
                self.possession_team = attacking_team
                self.last_touch_player_id = taker.player_id
                self.last_touch_team = attacking_team
                self.carrier_hold_ticks = 2
                taker.has_ball = True
                self._emit_event(
                    tick_events,
                    all_events,
                    tick,
                    MatchEventType.CORNER,
                    attacking_team,
                    f"Corner kick for {attacking_team.value}.",
                    primary_player_id=taker.player_id,
                )

    def _build_frame(self, tick: int, tick_events: list[MatchEvent]) -> MatchTickFrame:
        bs = self.physics.state
        player_frames = [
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
            for p in self.players
        ]

        ball_frame = BallFrame(
            position=PitchPosition(
                x=_clamp(bs.x, -64.9, 64.9),
                y=_clamp(bs.y, 0.0, 59.9),
                z=_clamp(bs.z, -44.9, 44.9),
            ),
            velocity=Vector3(x=bs.vx, y=bs.vy, z=bs.vz),
            spin=Vector3(x=bs.wx, y=bs.wy, z=bs.wz),
            in_play=self.physics.boundary_status == BoundaryStatus.IN_PLAY,
            last_touch_player_id=self.last_touch_player_id,
            last_touch_team=self.last_touch_team,
        )

        return MatchTickFrame(
            match_id=self.match_id,
            tick=tick,
            timestamp_ms=tick * 100,
            period=1,
            match_clock_seconds=round(tick * TICK_DT, 2),
            home_score=self.home_score,
            away_score=self.away_score,
            ball=ball_frame,
            players=player_frames,
            events=tick_events,
            verdicts=list(self._tick_verdicts),
            data_source=DataSourceType.SIMULATED,
        )

    def simulate(self) -> SimulationResult:
        """Run full deterministic 10Hz match simulation and return UMDC frames & events."""
        t0 = time.perf_counter()
        total_ticks = max(1, self.duration_seconds * TICK_RATE_HZ)
        frames: list[MatchTickFrame] = []
        all_events: list[MatchEvent] = []

        self._reset_for_kickoff(TeamSide.HOME)

        for tick in range(total_ticks):
            tick_events: list[MatchEvent] = []
            self._tick_verdicts.clear()

            if tick == 0:
                self._emit_event(
                    tick_events,
                    all_events,
                    tick,
                    MatchEventType.KICKOFF,
                    TeamSide.HOME,
                    "Match kickoff by HOME.",
                    primary_player_id=self.ball_carrier_id,
                )

            if self.goal_celebration_ticks > 0:
                self.goal_celebration_ticks -= 1
                self.physics.step_tick()
                for p in self.players:
                    if p.action_ticks_remaining > 0:
                        p.action_ticks_remaining -= 1
                        p.anim_state = p.action_anim
                    else:
                        p.anim_state = AnimationState.IDLE
                if self.goal_celebration_ticks == 0:
                    self._reset_for_kickoff(self.pending_kickoff_team)
                    self._emit_event(
                        tick_events,
                        all_events,
                        tick,
                        MatchEventType.KICKOFF,
                        self.pending_kickoff_team,
                        f"Kickoff restart by {self.pending_kickoff_team.value}.",
                        primary_player_id=self.ball_carrier_id,
                    )
            else:
                self._update_players()
                self._resolve_ball_interactions(tick, tick_events, all_events)

            frames.append(self._build_frame(tick, tick_events))

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        summary = MatchSummary(
            match_id=self.match_id,
            title=f"Tactical Simulation (Seed {self.seed})",
            competition="Football Vision Tactical Lab",
            season="2026/27",
            kickoff_utc=datetime(2026, 12, 10, 20, 0, tzinfo=timezone.utc),
            home_team=f"Home FC ({self.home_formation})",
            away_team=f"Away United ({self.away_formation})",
            home_score=self.home_score,
            away_score=self.away_score,
            status=MatchStatus.SIMULATED,
            duration_seconds=float(self.duration_seconds),
            frame_rate_hz=TICK_RATE_HZ,
            total_frames=total_ticks,
            data_source=DataSourceType.SIMULATED,
        )

        return SimulationResult(
            summary=summary,
            frames=frames,
            events=all_events,
            generation_time_ms=elapsed_ms,
        )
