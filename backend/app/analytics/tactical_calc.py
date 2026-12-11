from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import datetime, timezone
import math
from typing import Literal

from app.schemas.analytics_schemas import (
    HEATMAP_COLS_X,
    HEATMAP_ROWS_Z,
    MatchAnalyticsResponse,
    PassingNetworksPayload,
    PassNetworkEdge,
    PassNetworkNode,
    PITCH_LENGTH_M,
    PITCH_WIDTH_M,
    ShotMapEntry,
    SpatialHeatmaps,
    TeamPassingNetwork,
    TeamSummaryStats,
)
from app.schemas.match_contract import (
    DataSourceType,
    MatchEvent,
    MatchEventType,
    MatchTickFrame,
    TeamSide,
)

PITCH_HALF_LENGTH: float = PITCH_LENGTH_M / 2.0  # 52.5m
PITCH_HALF_WIDTH: float = PITCH_WIDTH_M / 2.0  # 34.0m
GOAL_POST_HALF_WIDTH: float = 3.66  # 7.32m goal width / 2

# Calibrated logistic xG model parameters (distance d in meters, angle theta in radians)
XG_INTERCEPT: float = -1.25
XG_ANGLE_WEIGHT: float = 2.60
XG_DISTANCE_WEIGHT: float = 0.095
XG_MIN: float = 0.01
XG_MAX: float = 0.95

_TOUCH_PRIMARY_EVENTS: frozenset[MatchEventType] = frozenset(
    {
        MatchEventType.KICKOFF,
        MatchEventType.PASS,
        MatchEventType.DRIBBLE,
        MatchEventType.SHOT,
        MatchEventType.GOAL,
        MatchEventType.SAVE,
        MatchEventType.TACKLE,
        MatchEventType.INTERCEPTION,
        MatchEventType.THROW_IN,
        MatchEventType.GOAL_KICK,
        MatchEventType.CORNER,
        MatchEventType.FREE_KICK,
    }
)


def _infer_team_from_player_id(player_id: str | None) -> TeamSide | None:
    """Infer TeamSide cleanly when ID uses canonical home-/away- prefixes."""
    if not player_id:
        return None
    lower = player_id.lower()
    if lower.startswith("home-") or lower.startswith("home_"):
        return TeamSide.HOME
    if lower.startswith("away-") or lower.startswith("away_"):
        return TeamSide.AWAY
    return None


def _infer_jersey_from_player_id(player_id: str) -> int:
    """Extract jersey number suffix if formatted like 'home-9', falling back to 1."""
    tail = player_id.rsplit("-", 1)[-1]
    if tail.isdigit():
        num = int(tail)
        if 1 <= num <= 99:
            return num
    return 1


def _build_player_team_lookup(
    frames: Sequence[MatchTickFrame],
    events: Sequence[MatchEvent],
) -> dict[str, TeamSide]:
    """Map every observed player_id to its TeamSide deterministically."""
    team_by_player: dict[str, TeamSide] = {}
    for frame in frames:
        for player in frame.players:
            team_by_player[player.player_id] = player.team
    for event in events:
        if event.primary_player_id and event.primary_player_id not in team_by_player:
            inferred = _infer_team_from_player_id(event.primary_player_id)
            if inferred is not None:
                team_by_player[event.primary_player_id] = inferred
            elif event.team is not None and event.event_type in _TOUCH_PRIMARY_EVENTS:
                team_by_player[event.primary_player_id] = event.team
        if (
            event.secondary_player_id
            and event.secondary_player_id not in team_by_player
        ):
            inferred = _infer_team_from_player_id(event.secondary_player_id)
            if inferred is not None:
                team_by_player[event.secondary_player_id] = inferred
            elif event.team is not None and event.event_type == MatchEventType.PASS:
                team_by_player[event.secondary_player_id] = event.team
    return team_by_player


def compute_possession(
    frames: Sequence[MatchTickFrame],
) -> tuple[float, float, int, int]:
    """Compute normalized ball possession percentages and raw controlled tick counts.

    Counts active in-play ticks controlled by HOME vs AWAY (via active carrier
    `has_ball`, falling back to `ball.last_touch_team` during in-play ball flight).
    Guarantees `home + away == 100.0` (with 50.0 / 50.0 fallback if zero active ticks).
    """
    home_ticks = 0
    away_ticks = 0

    for frame in frames:
        if not frame.ball.in_play:
            continue

        controlling_team: TeamSide | None = None
        for player in frame.players:
            if player.has_ball:
                controlling_team = player.team
                break

        if controlling_team is None:
            controlling_team = frame.ball.last_touch_team

        if controlling_team == TeamSide.HOME:
            home_ticks += 1
        elif controlling_team == TeamSide.AWAY:
            away_ticks += 1

    total = home_ticks + away_ticks
    if total == 0:
        return 50.0, 50.0, 0, 0

    home_pct = round((home_ticks / total) * 100.0, 1)
    away_pct = round(100.0 - home_pct, 1)
    return home_pct, away_pct, home_ticks, away_ticks


def _empty_count_grid() -> list[list[int]]:
    """Allocate a fresh 21 x 14 integer grid initialized to zero."""
    return [[0] * HEATMAP_ROWS_Z for _ in range(HEATMAP_COLS_X)]


def _normalize_count_grid(counts: list[list[int]]) -> list[list[float]]:
    """Normalize a 21 x 14 integer count matrix into [0.0, 1.0] floats."""
    max_count = max(
        counts[ix][iz]
        for ix in range(HEATMAP_COLS_X)
        for iz in range(HEATMAP_ROWS_Z)
    )
    if max_count <= 0:
        return [[0.0] * HEATMAP_ROWS_Z for _ in range(HEATMAP_COLS_X)]
    return [
        [round(counts[ix][iz] / max_count, 4) for iz in range(HEATMAP_ROWS_Z)]
        for ix in range(HEATMAP_COLS_X)
    ]


def _bin_pitch_coords(x: float, z: float) -> tuple[int, int]:
    """Map metric FIFA pitch (x, z) coordinates to clamped (21 x 14) grid indices."""
    nx = (x + PITCH_HALF_LENGTH) / PITCH_LENGTH_M
    nz = (z + PITCH_HALF_WIDTH) / PITCH_WIDTH_M
    ix = min(HEATMAP_COLS_X - 1, max(0, int(math.floor(nx * HEATMAP_COLS_X))))
    iz = min(HEATMAP_ROWS_Z - 1, max(0, int(math.floor(nz * HEATMAP_ROWS_Z))))
    return ix, iz


def compute_spatial_heatmaps(frames: Sequence[MatchTickFrame]) -> SpatialHeatmaps:
    """Compute normalized 21 x 14 density matrices for Home, Away, and every player."""
    home_counts = _empty_count_grid()
    away_counts = _empty_count_grid()
    player_counts: dict[str, list[list[int]]] = {}

    for frame in frames:
        for player in frame.players:
            ix, iz = _bin_pitch_coords(player.position.x, player.position.z)
            if player.team == TeamSide.HOME:
                home_counts[ix][iz] += 1
            else:
                away_counts[ix][iz] += 1

            grid = player_counts.get(player.player_id)
            if grid is None:
                grid = _empty_count_grid()
                player_counts[player.player_id] = grid
            grid[ix][iz] += 1

    normalized_players = {
        pid: _normalize_count_grid(player_counts[pid])
        for pid in sorted(player_counts.keys())
    }

    return SpatialHeatmaps(
        cols_x=HEATMAP_COLS_X,
        rows_z=HEATMAP_ROWS_Z,
        pitch_length_m=PITCH_LENGTH_M,
        pitch_width_m=PITCH_WIDTH_M,
        home_team=_normalize_count_grid(home_counts),
        away_team=_normalize_count_grid(away_counts),
        players=normalized_players,
    )


def compute_shot_geometry(
    x: float,
    z: float,
    attacking_team: TeamSide,
) -> tuple[float, float, float]:
    """Compute distance to goal center, goal-mouth opening angle, and logistic xG.

    HOME attacks +X goal centered at (+52.5, 0) with posts at z = +/-3.66.
    AWAY attacks -X goal centered at (-52.5, 0) with posts at z = +/-3.66.
    """
    goal_x = PITCH_HALF_LENGTH if attacking_team == TeamSide.HOME else -PITCH_HALF_LENGTH
    dx = goal_x - x
    distance_m = math.hypot(dx, z)

    # Vectors from shot location to left/right goal posts
    ux = dx
    uz = -GOAL_POST_HALF_WIDTH - z
    vx = dx
    vz = GOAL_POST_HALF_WIDTH - z
    dot = ux * vx + uz * vz
    cross = abs(ux * vz - uz * vx)
    theta_rad = math.atan2(cross, dot)

    logit = XG_INTERCEPT + XG_ANGLE_WEIGHT * theta_rad - XG_DISTANCE_WEIGHT * distance_m
    if logit <= -60.0:
        raw_xg = 0.0
    elif logit >= 60.0:
        raw_xg = 1.0
    else:
        raw_xg = 1.0 / (1.0 + math.exp(-logit))

    clamped_xg = min(XG_MAX, max(XG_MIN, raw_xg))
    return round(distance_m, 3), round(theta_rad, 4), round(clamped_xg, 4)


def compute_shot_xg(x: float, z: float, attacking_team: TeamSide) -> float:
    """Convenience wrapper returning geometric xG in [0.01, 0.95]."""
    _, _, xg = compute_shot_geometry(x, z, attacking_team)
    return xg


def compute_shot_map(
    frames: Sequence[MatchTickFrame],
    events: Sequence[MatchEvent],
) -> tuple[list[ShotMapEntry], float, float]:
    """Compute shot map entries and team xG totals from SHOT and GOAL events."""
    frame_by_tick: dict[int, MatchTickFrame] = {frame.tick: frame for frame in frames}
    team_by_player = _build_player_team_lookup(frames, events)
    sorted_events = sorted(
        events, key=lambda e: (e.tick, e.timestamp_ms, e.event_id)
    )

    def _resolve_event_coords(event: MatchEvent) -> tuple[float, float]:
        if event.position is not None:
            return event.position.x, event.position.z
        frame = frame_by_tick.get(event.tick)
        if frame is not None:
            if event.primary_player_id:
                for p in frame.players:
                    if p.player_id == event.primary_player_id:
                        return p.position.x, p.position.z
            return frame.ball.position.x, frame.ball.position.z
        return 0.0, 0.0

    def _resolve_attacking_team(event: MatchEvent, x: float) -> TeamSide:
        if event.team is not None:
            return event.team
        if event.primary_player_id and event.primary_player_id in team_by_player:
            return team_by_player[event.primary_player_id]
        inferred = _infer_team_from_player_id(event.primary_player_id)
        if inferred is not None:
            return inferred
        return TeamSide.HOME if x >= 0.0 else TeamSide.AWAY

    shot_records: list[dict[str, object]] = []
    last_shot_idx_by_team: dict[TeamSide, int] = {}

    for event in sorted_events:
        if event.event_type in (
            MatchEventType.KICKOFF,
            MatchEventType.PERIOD_START,
            MatchEventType.PERIOD_END,
        ):
            last_shot_idx_by_team.clear()
            continue

        if event.event_type == MatchEventType.SHOT:
            sx, sz = _resolve_event_coords(event)
            team = _resolve_attacking_team(event, sx)
            dist_m, angle_rad, xg = compute_shot_geometry(sx, sz, team)
            shot_records.append(
                {
                    "event_id": event.event_id,
                    "tick": event.tick,
                    "match_clock_seconds": event.match_clock_seconds,
                    "team": team,
                    "player_id": event.primary_player_id,
                    "x": round(sx, 3),
                    "z": round(sz, 3),
                    "distance_to_goal_m": dist_m,
                    "goal_angle_rad": angle_rad,
                    "xg": xg,
                    "is_goal": False,
                    "is_on_target": False,
                    "outcome": "OFF_TARGET",
                }
            )
            last_shot_idx_by_team[team] = len(shot_records) - 1
            continue

        if event.event_type == MatchEventType.SAVE:
            save_team = _resolve_attacking_team(
                event, event.position.x if event.position else 0.0
            )
            shooting_team = (
                TeamSide.AWAY if save_team == TeamSide.HOME else TeamSide.HOME
            )
            pending_idx = last_shot_idx_by_team.get(shooting_team)
            if pending_idx is not None:
                rec = shot_records[pending_idx]
                shot_tick = int(rec["tick"])  # type: ignore[arg-type]
                if event.tick - shot_tick <= 40 and not rec["is_goal"]:
                    rec["is_on_target"] = True
                    rec["outcome"] = "SAVED"
                    last_shot_idx_by_team.pop(shooting_team, None)
            continue

        if event.event_type == MatchEventType.GOAL:
            gx, gz = _resolve_event_coords(event)
            scoring_team = _resolve_attacking_team(event, gx)
            pending_idx = last_shot_idx_by_team.get(scoring_team)
            matched = False
            if pending_idx is not None:
                rec = shot_records[pending_idx]
                shot_tick = int(rec["tick"])  # type: ignore[arg-type]
                shot_pid = rec["player_id"]
                same_player = (
                    shot_pid is None
                    or event.primary_player_id is None
                    or shot_pid == event.primary_player_id
                )
                if event.tick - shot_tick <= 40 and same_player:
                    rec["is_goal"] = True
                    rec["is_on_target"] = True
                    rec["outcome"] = "GOAL"
                    last_shot_idx_by_team.pop(scoring_team, None)
                    matched = True

            if not matched:
                dist_m, angle_rad, xg = compute_shot_geometry(gx, gz, scoring_team)
                shot_records.append(
                    {
                        "event_id": event.event_id,
                        "tick": event.tick,
                        "match_clock_seconds": event.match_clock_seconds,
                        "team": scoring_team,
                        "player_id": event.primary_player_id,
                        "x": round(gx, 3),
                        "z": round(gz, 3),
                        "distance_to_goal_m": dist_m,
                        "goal_angle_rad": angle_rad,
                        "xg": xg,
                        "is_goal": True,
                        "is_on_target": True,
                        "outcome": "GOAL",
                    }
                )

    entries: list[ShotMapEntry] = []
    xg_home = 0.0
    xg_away = 0.0

    for rec in shot_records:
        outcome: Literal["GOAL", "SAVED", "OFF_TARGET"] = rec["outcome"]  # type: ignore[assignment]
        team: TeamSide = rec["team"]  # type: ignore[assignment]
        xg_val = float(rec["xg"])  # type: ignore[arg-type]
        entry = ShotMapEntry(
            event_id=str(rec["event_id"]),
            tick=int(rec["tick"]),  # type: ignore[arg-type]
            match_clock_seconds=float(rec["match_clock_seconds"]),  # type: ignore[arg-type]
            team=team,
            player_id=rec["player_id"],  # type: ignore[arg-type]
            x=float(rec["x"]),  # type: ignore[arg-type]
            z=float(rec["z"]),  # type: ignore[arg-type]
            distance_to_goal_m=float(rec["distance_to_goal_m"]),  # type: ignore[arg-type]
            goal_angle_rad=float(rec["goal_angle_rad"]),  # type: ignore[arg-type]
            xg=xg_val,
            is_goal=bool(rec["is_goal"]),
            is_on_target=bool(rec["is_on_target"]),
            outcome=outcome,
        )
        entries.append(entry)
        if team == TeamSide.HOME:
            xg_home += xg_val
        else:
            xg_away += xg_val

    return entries, round(xg_home, 4), round(xg_away, 4)


def compute_passing_networks(
    frames: Sequence[MatchTickFrame],
    events: Sequence[MatchEvent],
    player_names: Mapping[str, str] | None = None,
) -> PassingNetworksPayload:
    """Compute Home and Away spatial node positions, touches, and pass edges."""
    names = player_names or {}
    pos_sums: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0, 0.0])
    player_meta: dict[str, tuple[TeamSide, int, str | None]] = {}
    touches_by_player: dict[str, set[int]] = defaultdict(set)
    prev_has_ball: dict[str, bool] = {}

    for frame in frames:
        for player in frame.players:
            pid = player.player_id
            acc = pos_sums[pid]
            acc[0] += player.position.x
            acc[1] += player.position.z
            acc[2] += 1.0
            player_meta[pid] = (player.team, player.jersey_number, player.role)

            had_ball = prev_has_ball.get(pid, False)
            if player.has_ball and not had_ball:
                touches_by_player[pid].add(frame.tick)
            prev_has_ball[pid] = player.has_ball

    edge_counts: dict[TeamSide, dict[tuple[str, str], int]] = {
        TeamSide.HOME: defaultdict(int),
        TeamSide.AWAY: defaultdict(int),
    }
    passes_made: dict[str, int] = defaultdict(int)
    passes_received: dict[str, int] = defaultdict(int)
    total_passes_by_team: dict[TeamSide, int] = {
        TeamSide.HOME: 0,
        TeamSide.AWAY: 0,
    }

    for event in events:
        if event.event_type in _TOUCH_PRIMARY_EVENTS and event.primary_player_id:
            touches_by_player[event.primary_player_id].add(event.tick)

        if event.event_type == MatchEventType.PASS:
            passer = event.primary_player_id
            receiver = event.secondary_player_id
            team = event.team
            if team is None and passer in player_meta:
                team = player_meta[passer][0]
            if team is None:
                team = _infer_team_from_player_id(passer)
            if team is None:
                continue

            total_passes_by_team[team] += 1
            if passer:
                if passer not in player_meta:
                    player_meta[passer] = (
                        team,
                        _infer_jersey_from_player_id(passer),
                        None,
                    )
                passes_made[passer] += 1
            if receiver:
                if receiver not in player_meta:
                    recv_team = _infer_team_from_player_id(receiver) or team
                    player_meta[receiver] = (
                        recv_team,
                        _infer_jersey_from_player_id(receiver),
                        None,
                    )
                touches_by_player[receiver].add(event.tick)
                passes_received[receiver] += 1
            if passer and receiver:
                edge_counts[team][(passer, receiver)] += 1

    def _build_team_network(team: TeamSide) -> TeamPassingNetwork:
        team_pids = [
            pid for pid, (p_team, _, _) in player_meta.items() if p_team == team
        ]
        team_pids.sort(key=lambda pid: (player_meta[pid][1], pid))

        nodes: list[PassNetworkNode] = []
        for pid in team_pids:
            _, jersey, role = player_meta[pid]
            sx, sz, count = pos_sums[pid]
            avg_x = round(sx / count, 3) if count > 0 else 0.0
            avg_z = round(sz / count, 3) if count > 0 else 0.0
            nodes.append(
                PassNetworkNode(
                    player_id=pid,
                    team=team,
                    jersey_number=jersey,
                    role=role,
                    full_name=names.get(pid),
                    avg_x=avg_x,
                    avg_z=avg_z,
                    touch_count=len(touches_by_player[pid]),
                    passes_made=passes_made[pid],
                    passes_received=passes_received[pid],
                )
            )

        edges = [
            PassNetworkEdge(
                from_player_id=src,
                to_player_id=dst,
                pass_count=cnt,
            )
            for (src, dst), cnt in sorted(
                edge_counts[team].items(),
                key=lambda item: (-item[1], item[0][0], item[0][1]),
            )
        ]

        return TeamPassingNetwork(
            team=team,
            total_passes=total_passes_by_team[team],
            nodes=nodes,
            edges=edges,
        )

    return PassingNetworksPayload(
        home=_build_team_network(TeamSide.HOME),
        away=_build_team_network(TeamSide.AWAY),
    )


def _resolve_foul_committing_team(
    event: MatchEvent,
    team_by_player: Mapping[str, TeamSide],
) -> TeamSide | None:
    """Identify the offending team (not benefiting team) for FOUL / foul-PENALTY events."""
    verdict = event.verdict
    if verdict is not None:
        if verdict.offending_player_id:
            if verdict.offending_player_id in team_by_player:
                return team_by_player[verdict.offending_player_id]
            inferred = _infer_team_from_player_id(verdict.offending_player_id)
            if inferred is not None:
                return inferred
        if verdict.benefiting_team is not None:
            return (
                TeamSide.AWAY
                if verdict.benefiting_team == TeamSide.HOME
                else TeamSide.HOME
            )
    return event.team


def compute_team_summary_stats(
    frames: Sequence[MatchTickFrame],
    events: Sequence[MatchEvent],
    possession_home: float,
    possession_away: float,
    home_ticks: int,
    away_ticks: int,
    shot_map: Sequence[ShotMapEntry],
    xg_home: float,
    xg_away: float,
) -> tuple[TeamSummaryStats, TeamSummaryStats]:
    """Count team summary telemetry strictly from frame and MatchEvent records."""
    team_by_player = _build_player_team_lookup(frames, events)

    counts: dict[TeamSide, dict[str, int]] = {
        TeamSide.HOME: defaultdict(int),
        TeamSide.AWAY: defaultdict(int),
    }

    for shot in shot_map:
        counts[shot.team]["shots"] += 1
        if shot.is_on_target:
            counts[shot.team]["shots_on_target"] += 1

    for event in events:
        if event.event_type == MatchEventType.PASS and event.team is not None:
            counts[event.team]["passes"] += 1
        elif event.event_type == MatchEventType.GOAL and event.team is not None:
            counts[event.team]["goals"] += 1
        elif event.event_type == MatchEventType.OFFSIDE:
            off_team = event.team
            if (
                off_team is None
                and event.verdict is not None
                and event.verdict.offending_player_id
            ):
                off_team = team_by_player.get(event.verdict.offending_player_id)
            if off_team is not None:
                counts[off_team]["offsides"] += 1
        elif event.event_type == MatchEventType.YELLOW_CARD and event.team is not None:
            counts[event.team]["yellow_cards"] += 1
        elif event.event_type == MatchEventType.RED_CARD and event.team is not None:
            counts[event.team]["red_cards"] += 1
        elif event.event_type == MatchEventType.FOUL:
            committing_team = _resolve_foul_committing_team(event, team_by_player)
            if committing_team is not None:
                counts[committing_team]["fouls_committed"] += 1
        elif event.event_type == MatchEventType.PENALTY:
            if event.verdict is not None and event.verdict.is_infringement:
                committing_team = _resolve_foul_committing_team(event, team_by_player)
                if committing_team is not None:
                    counts[committing_team]["fouls_committed"] += 1

    home_stats = TeamSummaryStats(
        possession_pct=possession_home,
        possession_ticks=home_ticks,
        xg=xg_home,
        goals=counts[TeamSide.HOME]["goals"],
        total_passes=counts[TeamSide.HOME]["passes"],
        shots=counts[TeamSide.HOME]["shots"],
        shots_on_target=counts[TeamSide.HOME]["shots_on_target"],
        fouls_committed=counts[TeamSide.HOME]["fouls_committed"],
        offsides=counts[TeamSide.HOME]["offsides"],
        yellow_cards=counts[TeamSide.HOME]["yellow_cards"],
        red_cards=counts[TeamSide.HOME]["red_cards"],
    )
    away_stats = TeamSummaryStats(
        possession_pct=possession_away,
        possession_ticks=away_ticks,
        xg=xg_away,
        goals=counts[TeamSide.AWAY]["goals"],
        total_passes=counts[TeamSide.AWAY]["passes"],
        shots=counts[TeamSide.AWAY]["shots"],
        shots_on_target=counts[TeamSide.AWAY]["shots_on_target"],
        fouls_committed=counts[TeamSide.AWAY]["fouls_committed"],
        offsides=counts[TeamSide.AWAY]["offsides"],
        yellow_cards=counts[TeamSide.AWAY]["yellow_cards"],
        red_cards=counts[TeamSide.AWAY]["red_cards"],
    )
    return home_stats, away_stats


def compute_match_analytics(
    match_id: str,
    frames: Sequence[MatchTickFrame],
    events: Sequence[MatchEvent],
    data_source: DataSourceType = DataSourceType.SIMULATED,
    player_names: Mapping[str, str] | None = None,
    computed_at: datetime | None = None,
) -> MatchAnalyticsResponse:
    """Compute complete deterministic tactical analytics for a persisted match."""
    possession_home, possession_away, home_ticks, away_ticks = compute_possession(
        frames
    )
    heatmaps = compute_spatial_heatmaps(frames)
    passing_networks = compute_passing_networks(
        frames, events, player_names=player_names
    )
    shot_map, xg_home, xg_away = compute_shot_map(frames, events)
    home_stats, away_stats = compute_team_summary_stats(
        frames=frames,
        events=events,
        possession_home=possession_home,
        possession_away=possession_away,
        home_ticks=home_ticks,
        away_ticks=away_ticks,
        shot_map=shot_map,
        xg_home=xg_home,
        xg_away=xg_away,
    )

    return MatchAnalyticsResponse(
        match_id=match_id,
        possession_home=possession_home,
        possession_away=possession_away,
        xg_home=xg_home,
        xg_away=xg_away,
        heatmaps=heatmaps,
        passing_networks=passing_networks,
        shot_map=shot_map,
        home_stats=home_stats,
        away_stats=away_stats,
        total_ticks_analyzed=len(frames),
        computed_at=computed_at or datetime.now(timezone.utc),
        data_source=data_source,
    )
