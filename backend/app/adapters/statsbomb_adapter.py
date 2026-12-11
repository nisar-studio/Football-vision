from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import math
from pathlib import Path
from typing import Any

import httpx

from app.adapters.base import (
    AdaptedMatchTuple,
    BaseMatchAdapter,
    FrameChunkPayload,
    HistoricalMatchDescriptor,
    LineupPlayerPayload,
    MatchPayload,
    NormalizedTeamPayload,
)
from app.engine.formations import (
    PlayerTemplate,
    PossessionPhase,
    compute_dynamic_anchor,
    get_formation_templates,
)
from app.rules.rule_engine import (
    evaluate_tackle_foul,
    is_in_penalty_area,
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

STATSBOMB_LENGTH_YARDS: float = 120.0
STATSBOMB_WIDTH_YARDS: float = 80.0
FV_PITCH_LENGTH_M: float = 105.0
FV_PITCH_WIDTH_M: float = 68.0
FV_HALF_LENGTH_M: float = 52.5
FV_HALF_WIDTH_M: float = 34.0

FRAME_RATE_HZ: int = 10
TICK_DT: float = 0.1
TICKS_PER_CHUNK: int = 100
MAX_REPLAY_ANCHORS: int = 140
YARD_TO_METER: float = 0.9144

RAW_STATSBOMB_BASE_URL: str = (
    "https://raw.githubusercontent.com/hudl/open-data/master/data"
)
DEFAULT_CACHE_DIR: Path = (
    Path(__file__).resolve().parents[2] / "data" / "statsbomb_cache"
)
RECONSTRUCTION_NOTE: str = (
    "Event-reconstructed 3D visualization using StatsBomb event logs "
    "and 360 freeze-frames (not 25Hz optical tracking)."
)

CURATED_HISTORICAL_MATCHES: tuple[HistoricalMatchDescriptor, ...] = (
    HistoricalMatchDescriptor(
        source_match_id="3869685",
        slug="wc2022_arg_fra",
        title="Argentina vs France — FIFA World Cup 2022 Final",
        competition="FIFA World Cup 2022",
        season="2022",
        competition_id=43,
        season_id=106,
        kickoff_utc=datetime(2022, 12, 18, 15, 0, 0, tzinfo=timezone.utc),
        home_team="Argentina",
        away_team="France",
        home_short_code="ARG",
        away_short_code="FRA",
        home_primary_color="#75AADB",
        home_secondary_color="#FFFFFF",
        away_primary_color="#1D3C82",
        away_secondary_color="#FFFFFF",
        expected_home_score=3,
        expected_away_score=3,
        has_360_freeze_frames=True,
        description=(
            "World Cup Final in Lusail with StatsBomb 360 freeze-frames "
            "(3-3 after extra time; 4-2 on penalties)."
        ),
    ),
    HistoricalMatchDescriptor(
        source_match_id="3869519",
        slug="wc2022_arg_cro",
        title="Argentina vs Croatia — FIFA World Cup 2022 Semi-Final",
        competition="FIFA World Cup 2022",
        season="2022",
        competition_id=43,
        season_id=106,
        kickoff_utc=datetime(2022, 12, 13, 19, 0, 0, tzinfo=timezone.utc),
        home_team="Argentina",
        away_team="Croatia",
        home_short_code="ARG",
        away_short_code="CRO",
        home_primary_color="#75AADB",
        home_secondary_color="#FFFFFF",
        away_primary_color="#E11D48",
        away_secondary_color="#FFFFFF",
        expected_home_score=3,
        expected_away_score=0,
        has_360_freeze_frames=True,
        description=(
            "World Cup Semi-Final counter-attacking masterclass reconstructed "
            "with StatsBomb event streams and 360 freeze-frames."
        ),
    ),
    HistoricalMatchDescriptor(
        source_match_id="3795506",
        slug="euro2020_ita_eng",
        title="Italy vs England — UEFA Euro 2020 Final",
        competition="UEFA Euro 2020",
        season="2020",
        competition_id=55,
        season_id=43,
        kickoff_utc=datetime(2021, 7, 11, 19, 0, 0, tzinfo=timezone.utc),
        home_team="Italy",
        away_team="England",
        home_short_code="ITA",
        away_short_code="ENG",
        home_primary_color="#0066CC",
        home_secondary_color="#FFFFFF",
        away_primary_color="#F4F4F5",
        away_secondary_color="#0F172A",
        expected_home_score=1,
        expected_away_score=1,
        has_360_freeze_frames=True,
        description=(
            "Wembley Euro Final tactical battle with StatsBomb event data and "
            "360 player visibility frames (1-1; 3-2 Italy on penalties)."
        ),
    ),
)

_CURATED_BY_ID: dict[str, HistoricalMatchDescriptor] = {
    item.source_match_id: item for item in CURATED_HISTORICAL_MATCHES
}
_CURATED_BY_SLUG: dict[str, HistoricalMatchDescriptor] = {
    item.slug: item for item in CURATED_HISTORICAL_MATCHES
}

_POSITION_ROLE_MAP: dict[str, str] = {
    "goalkeeper": "GK",
    "right back": "RB",
    "right wing back": "RWB",
    "right center back": "RCB",
    "center back": "CB",
    "left center back": "LCB",
    "left back": "LB",
    "left wing back": "LWB",
    "center defensive midfield": "CDM",
    "right defensive midfield": "RDM",
    "left defensive midfield": "LDM",
    "right center midfield": "RCM",
    "center midfield": "CM",
    "left center midfield": "LCM",
    "right midfield": "RM",
    "left midfield": "LM",
    "center attacking midfield": "CAM",
    "right attacking midfield": "RAM",
    "left attacking midfield": "LAM",
    "right wing": "RW",
    "left wing": "LW",
    "right center forward": "RCF",
    "center forward": "ST",
    "left center forward": "LCF",
    "secondary striker": "SS",
}

_ACTION_EVENT_TYPES: frozenset[str] = frozenset(
    {
        "Pass",
        "Carry",
        "Shot",
        "Own Goal For",
        "Goal Keeper",
        "Foul Committed",
        "Offside",
        "Interception",
        "Duel",
        "Ball Recovery",
        "Clearance",
        "Block",
        "Miscontrol",
        "Dispossessed",
    }
)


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


def _short_code_from_name(name: str) -> str:
    letters = [ch for ch in name.upper() if ch.isalpha()]
    return "".join(letters[:3]) if len(letters) >= 3 else name.upper()[:3].ljust(3, "X")


def _abbreviate_position(pos_name: str | None) -> str:
    if not pos_name:
        return "CM"
    key = pos_name.strip().lower()
    if key in _POSITION_ROLE_MAP:
        return _POSITION_ROLE_MAP[key]
    initials = "".join(part[0].upper() for part in key.split() if part)
    return initials[:4] or "CM"


def _format_formation_code(raw_formation: Any, default: str) -> str:
    if raw_formation is None:
        return default
    digits = "".join(ch for ch in str(raw_formation) if ch.isdigit())
    if len(digits) in (3, 4):
        return "-".join(digits)
    return default


def scale_statsbomb_coordinates(
    sb_x: float,
    sb_y: float,
    *,
    flip_orientation: bool = False,
) -> tuple[float, float]:
    """Scale StatsBomb (120x80 yards) coordinates to UMDC pitch (105x68 meters).

    Transform:
      fv_x = (sb_x / 120.0) * 105.0 - 52.5
      fv_z = (sb_y / 80.0) * 68.0 - 34.0
    When ``flip_orientation=True`` (away-team actions / directional inversion),
    rotates the pitch 180 degrees around (0, 0) so Away consistently attacks -X
    and Home consistently attacks +X.
    """
    fv_x = (float(sb_x) / STATSBOMB_LENGTH_YARDS) * FV_PITCH_LENGTH_M - FV_HALF_LENGTH_M
    fv_z = (float(sb_y) / STATSBOMB_WIDTH_YARDS) * FV_PITCH_WIDTH_M - FV_HALF_WIDTH_M
    if flip_orientation:
        fv_x = -fv_x
        fv_z = -fv_z
    return (
        round(_clamp(fv_x, -FV_HALF_LENGTH_M, FV_HALF_LENGTH_M), 4),
        round(_clamp(fv_z, -FV_HALF_WIDTH_M, FV_HALF_WIDTH_M), 4),
    )


def _scale_height_y(location: Sequence[Any] | None) -> float:
    if not location or len(location) < 3:
        return 0.0
    try:
        z_yards = float(location[2])
    except (TypeError, ValueError):
        return 0.0
    return round(_clamp(z_yards * YARD_TO_METER, 0.0, 12.0), 3)


def _statsbomb_event_clock_seconds(event: Mapping[str, Any]) -> float:
    minute = float(event.get("minute") or 0.0)
    second = float(event.get("second") or 0.0)
    return max(0.0, round(minute * 60.0 + second, 2))


def _resolve_descriptor(match_key: str) -> HistoricalMatchDescriptor | None:
    cleaned = match_key.strip()
    return _CURATED_BY_ID.get(cleaned) or _CURATED_BY_SLUG.get(cleaned)


@dataclass(slots=True)
class _SlotPlayer:
    player_id: str
    team: TeamSide
    jersey_number: int
    full_name: str
    position_role: str
    template: PlayerTemplate
    source_player_id: int | None


@dataclass(slots=True)
class _EventAnchor:
    raw_idx: int
    raw_event: Mapping[str, Any]
    event_id: str
    tick: int
    period: int
    event_type: MatchEventType
    team: TeamSide
    primary_player_id: str | None
    secondary_player_id: str | None
    ball_x: float
    ball_z: float
    target_x: float
    target_z: float
    peak_y: float
    end_y: float
    xg: float | None
    is_key_incident: bool
    verdict: RuleVerdict | None
    description: str
    action_anim: AnimationState
    is_break_before: bool


class StatsBombAdapter(BaseMatchAdapter):
    """ETL adapter translating StatsBomb Open Data + 360 freeze-frames to UMDC."""

    def __init__(
        self,
        *,
        cache_dir: Path | None = None,
        base_url: str = RAW_STATSBOMB_BASE_URL,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.cache_dir = Path(cache_dir) if cache_dir is not None else DEFAULT_CACHE_DIR
        self.base_url = base_url.rstrip("/")
        self._http_client = http_client

    @property
    def provider_name(self) -> str:
        return "Hudl StatsBomb Open Data"

    @property
    def data_source(self) -> DataSourceType:
        return DataSourceType.HISTORICAL_RECONSTRUCTED

    def list_available_matches(self) -> list[HistoricalMatchDescriptor]:
        return list(CURATED_HISTORICAL_MATCHES)

    async def _fetch_json_cached(
        self,
        relative_path: str,
        *,
        force_refresh: bool = False,
        optional: bool = False,
    ) -> Any:
        cache_path = self.cache_dir / relative_path
        if cache_path.exists() and not force_refresh:
            return json.loads(cache_path.read_text(encoding="utf-8"))

        url = f"{self.base_url}/{relative_path.lstrip('/')}"
        owns_client = self._http_client is None
        client = self._http_client or httpx.AsyncClient(timeout=30.0)
        try:
            response = await client.get(url)
            if response.status_code == 404 and optional:
                return []
            response.raise_for_status()
            payload = response.json()
        finally:
            if owns_client:
                await client.aclose()

        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(payload), encoding="utf-8")
        return payload

    async def load_match(
        self,
        source_match_id: str,
        *,
        force_refresh: bool = False,
    ) -> AdaptedMatchTuple:
        descriptor = _resolve_descriptor(source_match_id)
        sb_match_id = descriptor.source_match_id if descriptor else source_match_id.strip()

        raw_lineups = await self._fetch_json_cached(
            f"lineups/{sb_match_id}.json",
            force_refresh=force_refresh,
        )
        raw_events = await self._fetch_json_cached(
            f"events/{sb_match_id}.json",
            force_refresh=force_refresh,
        )
        raw_three_sixty = await self._fetch_json_cached(
            f"three-sixty/{sb_match_id}.json",
            force_refresh=force_refresh,
            optional=True,
        )

        match_meta: dict[str, Any] | None = None
        if descriptor is not None:
            raw_matches = await self._fetch_json_cached(
                f"matches/{descriptor.competition_id}/{descriptor.season_id}.json",
                force_refresh=force_refresh,
                optional=True,
            )
            if isinstance(raw_matches, list):
                for item in raw_matches:
                    if str(item.get("match_id")) == sb_match_id:
                        match_meta = item
                        break

        return self.adapt_raw_match(
            source_match_id=sb_match_id,
            raw_lineups=raw_lineups,
            raw_events=raw_events,
            raw_three_sixty=raw_three_sixty,
            descriptor=descriptor,
            match_meta=match_meta,
        )

    def adapt_raw_match(
        self,
        *,
        source_match_id: str,
        raw_lineups: Sequence[Mapping[str, Any]],
        raw_events: Sequence[Mapping[str, Any]],
        raw_three_sixty: Sequence[Mapping[str, Any]] | None = None,
        descriptor: HistoricalMatchDescriptor | None = None,
        match_meta: Mapping[str, Any] | None = None,
        match_id_override: str | None = None,
    ) -> AdaptedMatchTuple:
        """Deterministically convert StatsBomb payloads into normalized UMDC tuples."""
        if len(raw_lineups) < 2:
            raise ValueError("StatsBomb lineups payload must include two teams.")

        resolved_descriptor = descriptor or _resolve_descriptor(source_match_id)
        umdc_match_id = match_id_override or (
            f"hist-{resolved_descriptor.slug}"
            if resolved_descriptor
            else f"hist-sb-{source_match_id}"
        )

        home_team, away_team, raw_home_entry, raw_away_entry, team_side_by_id = (
            self._resolve_teams(
                raw_lineups=raw_lineups,
                raw_events=raw_events,
                descriptor=resolved_descriptor,
                match_meta=match_meta,
            )
        )

        slots, source_player_map = self._build_roster_slots(
            raw_home_entry=raw_home_entry,
            raw_away_entry=raw_away_entry,
            raw_events=raw_events,
            home_team=home_team,
            away_team=away_team,
        )

        three_sixty_map: dict[str, Mapping[str, Any]] = {}
        for frame_entry in raw_three_sixty or ():
            event_uuid = str(frame_entry.get("event_uuid") or "").strip()
            if event_uuid:
                three_sixty_map[event_uuid] = frame_entry

        home_score, away_score = self._compute_match_scores(raw_events, team_side_by_id)
        if match_meta is not None:
            if isinstance(match_meta.get("home_score"), int):
                home_score = int(match_meta["home_score"])
            if isinstance(match_meta.get("away_score"), int):
                away_score = int(match_meta["away_score"])

        anchors = self._build_replay_anchors(
            umdc_match_id=umdc_match_id,
            raw_events=raw_events,
            team_side_by_id=team_side_by_id,
            source_player_map=source_player_map,
            slots=slots,
        )

        frames, events = self._reconstruct_frames_and_events(
            umdc_match_id=umdc_match_id,
            anchors=anchors,
            slots=slots,
            three_sixty_map=three_sixty_map,
        )

        total_frames = len(frames)
        chunks = self._chunk_frames(umdc_match_id, frames)
        kickoff_utc = self._resolve_kickoff_utc(resolved_descriptor, match_meta)
        competition = (
            (match_meta.get("competition") or {}).get("competition_name")
            if isinstance(match_meta, Mapping)
            else None
        ) or (resolved_descriptor.competition if resolved_descriptor else "StatsBomb Open Data")
        season = (
            (match_meta.get("season") or {}).get("season_name")
            if isinstance(match_meta, Mapping)
            else None
        ) or (resolved_descriptor.season if resolved_descriptor else "Historical")
        title = (
            resolved_descriptor.title
            if resolved_descriptor
            else f"{home_team.name} vs {away_team.name}"
        )

        summary = MatchSummary(
            match_id=umdc_match_id,
            title=title,
            competition=str(competition),
            season=str(season) if season else None,
            kickoff_utc=kickoff_utc,
            home_team=home_team.name,
            away_team=away_team.name,
            home_score=home_score,
            away_score=away_score,
            status=MatchStatus.FINISHED,
            duration_seconds=round(total_frames * TICK_DT, 2),
            frame_rate_hz=FRAME_RATE_HZ,
            total_frames=total_frames,
            data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
        )

        has_360 = len(three_sixty_map) > 0
        match_payload = MatchPayload(
            summary=summary,
            home_team=home_team,
            away_team=away_team,
            metadata={
                "provider": self.provider_name,
                "source_match_id": str(source_match_id),
                "has_360_freeze_frames": has_360,
                "attribution_required": True,
                "reconstruction_note": RECONSTRUCTION_NOTE,
                "reconstructed_anchor_count": len(anchors),
                "three_sixty_matched_frames": sum(
                    1
                    for a in anchors
                    if str(a.raw_event.get("id") or "") in three_sixty_map
                ),
                "total_raw_events": len(raw_events),
            },
        )

        lineups = [
            LineupPlayerPayload(
                player_id=slot.player_id,
                team_id=home_team.team_id if slot.team == TeamSide.HOME else away_team.team_id,
                team=slot.team,
                jersey_number=slot.jersey_number,
                full_name=slot.full_name,
                position_role=slot.position_role,
            )
            for slot in slots
        ]

        return match_payload, lineups, events, chunks

    def _resolve_teams(
        self,
        *,
        raw_lineups: Sequence[Mapping[str, Any]],
        raw_events: Sequence[Mapping[str, Any]],
        descriptor: HistoricalMatchDescriptor | None,
        match_meta: Mapping[str, Any] | None,
    ) -> tuple[
        NormalizedTeamPayload,
        NormalizedTeamPayload,
        Mapping[str, Any],
        Mapping[str, Any],
        dict[int, TeamSide],
    ]:
        expected_home_name: str | None = None
        if isinstance(match_meta, Mapping) and isinstance(match_meta.get("home_team"), Mapping):
            expected_home_name = str(match_meta["home_team"].get("home_team_name") or "").strip()
        elif descriptor is not None:
            expected_home_name = descriptor.home_team.strip()

        first, second = raw_lineups[0], raw_lineups[1]
        if (
            expected_home_name
            and str(second.get("team_name") or "").strip().lower()
            == expected_home_name.lower()
            and str(first.get("team_name") or "").strip().lower()
            != expected_home_name.lower()
        ):
            raw_home, raw_away = second, first
        else:
            raw_home, raw_away = first, second

        home_id_int = int(raw_home.get("team_id") or 1)
        away_id_int = int(raw_away.get("team_id") or 2)
        home_name = str(raw_home.get("team_name") or (descriptor.home_team if descriptor else "Home Team"))
        away_name = str(raw_away.get("team_name") or (descriptor.away_team if descriptor else "Away Team"))

        home_formation = "4-3-3"
        away_formation = "4-2-3-1"
        for ev in raw_events:
            if (ev.get("type") or {}).get("name") != "Starting XI":
                continue
            ev_team_id = (ev.get("team") or {}).get("id")
            raw_form = (ev.get("tactics") or {}).get("formation")
            if ev_team_id == home_id_int:
                home_formation = _format_formation_code(raw_form, "4-3-3")
            elif ev_team_id == away_id_int:
                away_formation = _format_formation_code(raw_form, "4-2-3-1")

        home_payload = NormalizedTeamPayload(
            team_id=f"sb-team-{home_id_int}",
            name=home_name,
            short_code=(
                descriptor.home_short_code
                if descriptor
                else _short_code_from_name(home_name)
            ),
            primary_color=descriptor.home_primary_color if descriptor else "#00A3FF",
            secondary_color=descriptor.home_secondary_color if descriptor else "#0F172A",
            formation=home_formation,
        )
        away_payload = NormalizedTeamPayload(
            team_id=f"sb-team-{away_id_int}",
            name=away_name,
            short_code=(
                descriptor.away_short_code
                if descriptor
                else _short_code_from_name(away_name)
            ),
            primary_color=descriptor.away_primary_color if descriptor else "#F4F4F5",
            secondary_color=descriptor.away_secondary_color if descriptor else "#18181B",
            formation=away_formation,
        )
        return (
            home_payload,
            away_payload,
            raw_home,
            raw_away,
            {home_id_int: TeamSide.HOME, away_id_int: TeamSide.AWAY},
        )

    def _build_roster_slots(
        self,
        *,
        raw_home_entry: Mapping[str, Any],
        raw_away_entry: Mapping[str, Any],
        raw_events: Sequence[Mapping[str, Any]],
        home_team: NormalizedTeamPayload,
        away_team: NormalizedTeamPayload,
    ) -> tuple[list[_SlotPlayer], dict[int, _SlotPlayer]]:
        starting_xi_ids_by_team: dict[int, list[int]] = {}
        starting_pos_by_player: dict[int, str] = {}
        for ev in raw_events:
            if (ev.get("type") or {}).get("name") != "Starting XI":
                continue
            tid = int((ev.get("team") or {}).get("id") or 0)
            tactics_lineup = (ev.get("tactics") or {}).get("lineup") or []
            pid_list: list[int] = []
            for entry in tactics_lineup:
                pid = int((entry.get("player") or {}).get("id") or 0)
                if pid:
                    pid_list.append(pid)
                    pos_name = (entry.get("position") or {}).get("name")
                    if pos_name:
                        starting_pos_by_player[pid] = str(pos_name)
            if tid and pid_list:
                starting_xi_ids_by_team[tid] = pid_list

        home_slots, home_map = self._build_team_slots(
            raw_team_entry=raw_home_entry,
            side=TeamSide.HOME,
            formation_key="4-3-3",
            starting_ids=starting_xi_ids_by_team.get(int(raw_home_entry.get("team_id") or 0), []),
            starting_pos_map=starting_pos_by_player,
        )
        away_slots, away_map = self._build_team_slots(
            raw_team_entry=raw_away_entry,
            side=TeamSide.AWAY,
            formation_key="4-2-3-1",
            starting_ids=starting_xi_ids_by_team.get(int(raw_away_entry.get("team_id") or 0), []),
            starting_pos_map=starting_pos_by_player,
        )

        source_map = {**home_map, **away_map}
        self._register_substitutes(raw_events, source_map, home_slots, away_slots)
        return home_slots + away_slots, source_map

    def _build_team_slots(
        self,
        *,
        raw_team_entry: Mapping[str, Any],
        side: TeamSide,
        formation_key: str,
        starting_ids: Sequence[int],
        starting_pos_map: Mapping[int, str],
    ) -> tuple[list[_SlotPlayer], dict[int, _SlotPlayer]]:
        templates = list(get_formation_templates(formation_key))
        raw_players = list(raw_team_entry.get("lineup") or [])
        starters: list[Mapping[str, Any]] = []
        subs: list[Mapping[str, Any]] = []
        starting_id_set = set(starting_ids)

        for player in raw_players:
            pid = int(player.get("player_id") or 0)
            positions = player.get("positions") or []
            is_starter = (pid in starting_id_set) or any(
                str(pos.get("start_reason") or "").strip().lower() == "starting xi"
                for pos in positions
            )
            (starters if is_starter else subs).append(player)

        selected = (starters + subs)[:11]
        prefix = side.value.lower()
        used_jerseys: set[int] = set()
        slots: list[_SlotPlayer] = []
        source_map: dict[int, _SlotPlayer] = {}

        # Put Goalkeeper first so slot 0 matches GK template
        def _is_gk(p: Mapping[str, Any]) -> int:
            pid = int(p.get("player_id") or 0)
            pos_name = starting_pos_map.get(pid) or (
                (p.get("positions") or [{}])[0].get("position") if p.get("positions") else ""
            )
            return 0 if "goalkeeper" in str(pos_name).lower() else 1

        selected.sort(key=_is_gk)

        for idx in range(11):
            tpl = templates[idx]
            raw_p = selected[idx] if idx < len(selected) else None
            if raw_p is not None:
                sb_pid = int(raw_p.get("player_id") or 0) or None
                raw_jersey = int(raw_p.get("jersey_number") or tpl.jersey_number)
                jersey = raw_jersey if 1 <= raw_jersey <= 99 and raw_jersey not in used_jerseys else tpl.jersey_number
                while jersey in used_jerseys:
                    jersey = (jersey % 99) + 1
                used_jerseys.add(jersey)

                positions = raw_p.get("positions") or []
                raw_pos_name = starting_pos_map.get(sb_pid or -1) or (
                    positions[0].get("position") if positions else None
                )
                role = _abbreviate_position(raw_pos_name) if raw_pos_name else tpl.role
                name = str(
                    raw_p.get("player_nickname")
                    or raw_p.get("player_name")
                    or f"{side.value.title()} #{jersey}"
                ).strip()
            else:
                sb_pid = None
                jersey = tpl.jersey_number
                while jersey in used_jerseys:
                    jersey = (jersey % 99) + 1
                used_jerseys.add(jersey)
                role = tpl.role
                name = tpl.full_name

            slot = _SlotPlayer(
                player_id=f"{prefix}-{jersey}",
                team=side,
                jersey_number=jersey,
                full_name=name,
                position_role=role,
                template=tpl,
                source_player_id=sb_pid,
            )
            slots.append(slot)
            if sb_pid is not None:
                source_map[sb_pid] = slot

        return slots, source_map

    def _register_substitutes(
        self,
        raw_events: Sequence[Mapping[str, Any]],
        source_map: dict[int, _SlotPlayer],
        home_slots: Sequence[_SlotPlayer],
        away_slots: Sequence[_SlotPlayer],
    ) -> None:
        for ev in raw_events:
            if (ev.get("type") or {}).get("name") != "Substitution":
                continue
            out_id = int((ev.get("player") or {}).get("id") or 0)
            rep = (ev.get("substitution") or {}).get("replacement") or {}
            in_id = int(rep.get("id") or 0)
            if in_id and in_id not in source_map:
                if out_id in source_map:
                    source_map[in_id] = source_map[out_id]
                else:
                    fallback = home_slots[-1] if out_id == 0 else away_slots[-1]
                    source_map[in_id] = fallback

    def _compute_match_scores(
        self,
        raw_events: Sequence[Mapping[str, Any]],
        team_side_by_id: Mapping[int, TeamSide],
    ) -> tuple[int, int]:
        home_goals = 0
        away_goals = 0
        for ev in raw_events:
            period = int(ev.get("period") or 1)
            if period > 4:
                continue  # Penalty shootouts do not add to open/extra-time match score
            ev_type = (ev.get("type") or {}).get("name")
            tid = int((ev.get("team") or {}).get("id") or 0)
            side = team_side_by_id.get(tid)
            if side is None:
                continue
            is_goal = (
                ev_type == "Shot"
                and str(((ev.get("shot") or {}).get("outcome") or {}).get("name") or "")
                == "Goal"
            ) or ev_type == "Own Goal For"
            if is_goal:
                if side == TeamSide.HOME:
                    home_goals += 1
                else:
                    away_goals += 1
        return home_goals, away_goals

    def _select_anchor_indices(
        self,
        spatial_events: Sequence[tuple[int, Mapping[str, Any]]],
    ) -> list[int]:
        if len(spatial_events) <= MAX_REPLAY_ANCHORS:
            return list(range(len(spatial_events)))

        tier1_goals: list[int] = []
        tier2_incidents: list[int] = []
        tier3_shots: list[int] = []

        for idx, (_, ev) in enumerate(spatial_events):
            ev_type = str((ev.get("type") or {}).get("name") or "")
            period = int(ev.get("period") or 1)
            if ev_type == "Own Goal For" and period <= 4:
                tier1_goals.append(idx)
            elif ev_type == "Shot":
                outcome = str(((ev.get("shot") or {}).get("outcome") or {}).get("name") or "")
                if outcome == "Goal" and period <= 4:
                    tier1_goals.append(idx)
                elif outcome in ("Saved", "Post") and period <= 4:
                    tier2_incidents.append(idx)
                else:
                    tier3_shots.append(idx)
            elif ev_type == "Offside" and period <= 4:
                tier2_incidents.append(idx)
            elif ev_type == "Foul Committed" and period <= 4:
                fc = ev.get("foul_committed") or {}
                if fc.get("penalty") or fc.get("card"):
                    tier2_incidents.append(idx)
            elif ev_type == "Goal Keeper" and period <= 4:
                gk_type = str(((ev.get("goalkeeper") or {}).get("type") or {}).get("name") or "")
                if "saved" in gk_type.lower():
                    tier2_incidents.append(idx)

        selected_set: set[int] = set(tier1_goals[:MAX_REPLAY_ANCHORS])

        def _expand_tier(indices: Sequence[int], window: range) -> None:
            for key_idx in indices:
                if len(selected_set) >= MAX_REPLAY_ANCHORS:
                    return
                if key_idx not in selected_set:
                    selected_set.add(key_idx)
                for offset in window:
                    if len(selected_set) >= MAX_REPLAY_ANCHORS:
                        return
                    cand = key_idx + offset
                    if 0 <= cand < len(spatial_events):
                        selected_set.add(cand)

        _expand_tier(tier1_goals, range(-3, 1))
        _expand_tier(tier2_incidents, range(-3, 2))
        _expand_tier(tier3_shots, range(-2, 1))

        if len(selected_set) < min(40, len(spatial_events)):
            step = max(1, len(spatial_events) // min(MAX_REPLAY_ANCHORS, len(spatial_events)))
            for idx in range(0, len(spatial_events), step):
                if len(selected_set) >= MAX_REPLAY_ANCHORS:
                    break
                selected_set.add(idx)

        return sorted(selected_set)

    def _build_replay_anchors(
        self,
        *,
        umdc_match_id: str,
        raw_events: Sequence[Mapping[str, Any]],
        team_side_by_id: Mapping[int, TeamSide],
        source_player_map: Mapping[int, _SlotPlayer],
        slots: Sequence[_SlotPlayer],
    ) -> list[_EventAnchor]:
        spatial_events: list[tuple[int, Mapping[str, Any]]] = []
        for raw_idx, ev in enumerate(raw_events):
            ev_type = str((ev.get("type") or {}).get("name") or "")
            loc = ev.get("location")
            if (
                ev_type in _ACTION_EVENT_TYPES
                and isinstance(loc, list)
                and len(loc) >= 2
            ):
                spatial_events.append((raw_idx, ev))
            elif ev_type == "Bad Behaviour" and spatial_events:
                spatial_events.append((raw_idx, ev))

        chosen_positions = self._select_anchor_indices(spatial_events)
        if not chosen_positions:
            return []

        anchors: list[_EventAnchor] = []
        current_tick = 0
        prev_pos_idx = chosen_positions[0]
        prev_end_x, prev_end_z = 0.0, 0.0

        for step_num, pos_idx in enumerate(chosen_positions):
            raw_idx, ev = spatial_events[pos_idx]
            ev_team_id = int((ev.get("team") or {}).get("id") or 0)
            side = team_side_by_id.get(ev_team_id, TeamSide.HOME)
            flip = side == TeamSide.AWAY

            loc = ev.get("location")
            if isinstance(loc, list) and len(loc) >= 2:
                ball_x, ball_z = scale_statsbomb_coordinates(
                    float(loc[0]), float(loc[1]), flip_orientation=flip
                )
            else:
                ball_x, ball_z = prev_end_x, prev_end_z

            is_clip_jump = step_num > 0 and (pos_idx - prev_pos_idx) > 2
            if step_num > 0:
                dist = math.hypot(ball_x - prev_end_x, ball_z - prev_end_z)
                gap_ticks = 14 if is_clip_jump else max(4, min(18, round(dist / 1.6)))
                current_tick += gap_ticks

            parsed = self._parse_event_fields(
                umdc_match_id=umdc_match_id,
                ev=ev,
                side=side,
                flip=flip,
                ball_x=ball_x,
                ball_z=ball_z,
                tick=current_tick,
                source_player_map=source_player_map,
                slots=slots,
            )
            anchors.append(
                _EventAnchor(
                    raw_idx=raw_idx,
                    raw_event=ev,
                    event_id=str(ev.get("id") or f"{umdc_match_id}-sb-{step_num:04d}"),
                    tick=current_tick,
                    period=int(ev.get("period") or 1),
                    event_type=parsed["event_type"],
                    team=side,
                    primary_player_id=parsed["primary_player_id"],
                    secondary_player_id=parsed["secondary_player_id"],
                    ball_x=ball_x,
                    ball_z=ball_z,
                    target_x=parsed["target_x"],
                    target_z=parsed["target_z"],
                    peak_y=parsed["peak_y"],
                    end_y=parsed["end_y"],
                    xg=parsed["xg"],
                    is_key_incident=parsed["is_key_incident"],
                    verdict=parsed["verdict"],
                    description=parsed["description"],
                    action_anim=parsed["action_anim"],
                    is_break_before=is_clip_jump,
                )
            )
            prev_pos_idx = pos_idx
            prev_end_x, prev_end_z = parsed["target_x"], parsed["target_z"]

        return anchors

    def _resolve_player_slot(
        self,
        sb_player_obj: Mapping[str, Any] | None,
        source_player_map: Mapping[int, _SlotPlayer],
        slots: Sequence[_SlotPlayer],
        side: TeamSide,
    ) -> str | None:
        if isinstance(sb_player_obj, Mapping):
            pid = int(sb_player_obj.get("id") or 0)
            if pid in source_player_map:
                return source_player_map[pid].player_id
        for slot in slots:
            if slot.team == side and slot.template.line != "GK":
                return slot.player_id
        return slots[0].player_id if slots else None

    def _parse_event_fields(
        self,
        *,
        umdc_match_id: str,
        ev: Mapping[str, Any],
        side: TeamSide,
        flip: bool,
        ball_x: float,
        ball_z: float,
        tick: int,
        source_player_map: Mapping[int, _SlotPlayer],
        slots: Sequence[_SlotPlayer],
    ) -> dict[str, Any]:
        raw_type = str((ev.get("type") or {}).get("name") or "Other")
        player_obj = ev.get("player")
        player_name = str((player_obj or {}).get("name") or f"{side.value.title()} Player")
        primary_id = self._resolve_player_slot(player_obj, source_player_map, slots, side)
        secondary_id: str | None = None
        target_x, target_z = ball_x, ball_z
        peak_y, end_y = 0.0, 0.0
        xg: float | None = None
        is_key_incident = False
        verdict: RuleVerdict | None = None
        action_anim = AnimationState.IDLE
        event_type = MatchEventType.OTHER
        description = f"{player_name} — {raw_type}"

        if raw_type == "Pass":
            pass_data = ev.get("pass") or {}
            outcome_name = str(((pass_data.get("outcome") or {}).get("name") or ""))
            end_loc = pass_data.get("end_location")
            if isinstance(end_loc, list) and len(end_loc) >= 2:
                target_x, target_z = scale_statsbomb_coordinates(
                    float(end_loc[0]), float(end_loc[1]), flip_orientation=flip
                )
            height_name = str(((pass_data.get("height") or {}).get("name") or ""))
            peak_y = 2.4 if height_name == "High Pass" else (0.5 if height_name == "Low Pass" else 0.0)
            action_anim = AnimationState.PASS
            if outcome_name == "Pass Offside":
                event_type = MatchEventType.OFFSIDE
                is_key_incident = True
                description = f"{player_name} — Offside pass"
            else:
                event_type = MatchEventType.PASS
                if not outcome_name:
                    secondary_id = self._resolve_player_slot(
                        pass_data.get("recipient"), source_player_map, slots, side
                    )
                description = (
                    f"{player_name} — Pass ({outcome_name})"
                    if outcome_name
                    else f"{player_name} — Completed pass"
                )
        elif raw_type == "Carry":
            carry_data = ev.get("carry") or {}
            end_loc = carry_data.get("end_location")
            if isinstance(end_loc, list) and len(end_loc) >= 2:
                target_x, target_z = scale_statsbomb_coordinates(
                    float(end_loc[0]), float(end_loc[1]), flip_orientation=flip
                )
            event_type = MatchEventType.DRIBBLE
            action_anim = AnimationState.DRIBBLE
            description = f"{player_name} — Ball carry"
        elif raw_type == "Shot":
            shot_data = ev.get("shot") or {}
            outcome_name = str(((shot_data.get("outcome") or {}).get("name") or "Off Target"))
            end_loc = shot_data.get("end_location")
            if isinstance(end_loc, list) and len(end_loc) >= 2:
                target_x, target_z = scale_statsbomb_coordinates(
                    float(end_loc[0]), float(end_loc[1]), flip_orientation=flip
                )
                end_y = _scale_height_y(end_loc)
            peak_y = max(end_y, 1.35)
            raw_xg = shot_data.get("statsbomb_xg")
            if isinstance(raw_xg, (int, float)) and math.isfinite(raw_xg):
                xg = round(_clamp(float(raw_xg), 0.0, 1.0), 4)
            action_anim = AnimationState.SHOOT
            period = int(ev.get("period") or 1)
            if outcome_name == "Goal" and period <= 4:
                event_type = MatchEventType.GOAL
                is_key_incident = True
                description = f"{player_name} — GOAL (StatsBomb xG {xg or 0.0:.2f})"
            elif outcome_name == "Goal" and period > 4:
                event_type = MatchEventType.SHOT
                is_key_incident = True
                description = f"{player_name} — Penalty Shootout Goal (StatsBomb xG {xg or 0.0:.2f})"
            else:
                event_type = MatchEventType.SHOT
                is_key_incident = (xg is not None and xg >= 0.25) or outcome_name in (
                    "Saved",
                    "Post",
                )
                description = f"{player_name} — Shot ({outcome_name})"
        elif raw_type == "Own Goal For":
            event_type = MatchEventType.GOAL
            is_key_incident = True
            description = f"{player_name} — Own Goal"
        elif raw_type == "Goal Keeper":
            gk_data = ev.get("goalkeeper") or {}
            gk_type = str(((gk_data.get("type") or {}).get("name") or "Action"))
            end_loc = gk_data.get("end_location")
            if isinstance(end_loc, list) and len(end_loc) >= 2:
                target_x, target_z = scale_statsbomb_coordinates(
                    float(end_loc[0]), float(end_loc[1]), flip_orientation=flip
                )
            event_type = MatchEventType.SAVE
            action_anim = AnimationState.SAVE
            is_key_incident = "saved" in gk_type.lower()
            description = f"{player_name} — {gk_type}"
        elif raw_type == "Foul Committed":
            fc = ev.get("foul_committed") or {}
            card_name = str(((fc.get("card") or {}).get("name") or ""))
            in_box = bool(fc.get("penalty")) or is_in_penalty_area(
                ball_x,
                ball_z,
                TeamSide.AWAY if side == TeamSide.AWAY else TeamSide.HOME,
            )
            verdict = evaluate_tackle_foul(
                contact_x=ball_x,
                contact_z=ball_z,
                defending_side=side,
                ball_contact_first=False,
                impact_speed=6.5 if card_name else 4.2,
                from_behind="Red" in card_name,
                is_dogso="Red" in card_name,
                freeze_tick=tick,
                offending_player_id=primary_id,
                verdict_id=f"{umdc_match_id}-verdict-{tick}",
            )
            if card_name == "Yellow Card":
                event_type = MatchEventType.YELLOW_CARD
            elif card_name in ("Red Card", "Second Yellow"):
                event_type = MatchEventType.RED_CARD
            elif in_box or fc.get("penalty"):
                event_type = MatchEventType.PENALTY
            else:
                event_type = MatchEventType.FOUL
            action_anim = AnimationState.TACKLE
            is_key_incident = bool(card_name or fc.get("penalty") or in_box)
            description = (
                f"{player_name} — Foul ({card_name})"
                if card_name
                else f"{player_name} — Foul committed"
            )
        elif raw_type == "Offside":
            event_type = MatchEventType.OFFSIDE
            action_anim = AnimationState.SPRINT
            is_key_incident = True
            description = f"{player_name} — Offside offence"
        elif raw_type == "Bad Behaviour":
            card_name = str(
                (((ev.get("bad_behaviour") or {}).get("card") or {}).get("name")) or "Yellow Card"
            )
            event_type = (
                MatchEventType.RED_CARD
                if "Red" in card_name or "Second" in card_name
                else MatchEventType.YELLOW_CARD
            )
            is_key_incident = True
            description = f"{player_name} — {card_name}"
        elif raw_type == "Interception":
            event_type = MatchEventType.INTERCEPTION
            action_anim = AnimationState.TACKLE
            description = f"{player_name} — Interception"
        elif raw_type == "Duel":
            event_type = MatchEventType.TACKLE
            action_anim = AnimationState.TACKLE
            description = f"{player_name} — Duel / tackle"

        return {
            "event_type": event_type,
            "primary_player_id": primary_id,
            "secondary_player_id": secondary_id,
            "target_x": target_x,
            "target_z": target_z,
            "peak_y": peak_y,
            "end_y": end_y,
            "xg": xg,
            "is_key_incident": is_key_incident,
            "verdict": verdict,
            "description": description,
            "action_anim": action_anim,
        }

    def _compute_anchor_player_positions(
        self,
        *,
        anchor: _EventAnchor,
        slots: Sequence[_SlotPlayer],
        three_sixty_entry: Mapping[str, Any] | None,
    ) -> dict[str, tuple[float, float]]:
        home_phase = (
            PossessionPhase.ATTACKING
            if anchor.team == TeamSide.HOME
            else PossessionPhase.DEFENDING
        )
        away_phase = (
            PossessionPhase.ATTACKING
            if anchor.team == TeamSide.AWAY
            else PossessionPhase.DEFENDING
        )

        # Baseline tactical formation anchors for every player
        positions: dict[str, tuple[float, float]] = {}
        for slot in slots:
            phase = home_phase if slot.team == TeamSide.HOME else away_phase
            ax, az = compute_dynamic_anchor(
                slot.template, slot.team, anchor.ball_x, anchor.ball_z, phase
            )
            positions[slot.player_id] = (
                round(_clamp(ax, -FV_HALF_LENGTH_M, FV_HALF_LENGTH_M), 4),
                round(_clamp(az, -FV_HALF_WIDTH_M, FV_HALF_WIDTH_M), 4),
            )

        # Anchor primary actor onto the event location cleanly
        if anchor.primary_player_id and anchor.primary_player_id in positions:
            positions[anchor.primary_player_id] = (anchor.ball_x, anchor.ball_z)

        if three_sixty_entry is None:
            return positions

        freeze_items = list(three_sixty_entry.get("freeze_frame") or [])
        if not freeze_items:
            return positions

        flip = anchor.team == TeamSide.AWAY
        opposing_team = (
            TeamSide.AWAY if anchor.team == TeamSide.HOME else TeamSide.HOME
        )

        assigned_ids: set[str] = set()
        if anchor.primary_player_id and anchor.primary_player_id in positions:
            assigned_ids.add(anchor.primary_player_id)

        def _claim_best_slot(
            side: TeamSide,
            target_x: float,
            target_z: float,
            *,
            prefer_keeper: bool,
        ) -> str | None:
            candidates = [
                s
                for s in slots
                if s.team == side
                and s.player_id not in assigned_ids
                and (not prefer_keeper or s.template.line == "GK")
            ]
            if not candidates and prefer_keeper:
                candidates = [
                    s for s in slots if s.team == side and s.player_id not in assigned_ids
                ]
            if not candidates:
                return None
            best = min(
                candidates,
                key=lambda s: math.hypot(
                    positions[s.player_id][0] - target_x,
                    positions[s.player_id][1] - target_z,
                ),
            )
            assigned_ids.add(best.player_id)
            return best.player_id

        # First place explicit actor/keepers, then greedy nearest match for remaining 360 players
        remaining_items: list[tuple[TeamSide, bool, float, float]] = []
        for item in freeze_items:
            loc = item.get("location")
            if not isinstance(loc, list) or len(loc) < 2:
                continue
            fx, fz = scale_statsbomb_coordinates(
                float(loc[0]), float(loc[1]), flip_orientation=flip
            )
            is_teammate = bool(item.get("teammate"))
            is_actor = bool(item.get("actor"))
            is_keeper = bool(item.get("keeper"))
            side = anchor.team if is_teammate else opposing_team

            if is_actor and anchor.primary_player_id and anchor.primary_player_id in positions:
                positions[anchor.primary_player_id] = (fx, fz)
                continue
            remaining_items.append((side, is_keeper, fx, fz))

        # Assign keepers before outfielders so GKs lock cleanly to goal line slots
        for side, is_keeper, fx, fz in sorted(remaining_items, key=lambda r: (not r[1])):
            claimed_id = _claim_best_slot(side, fx, fz, prefer_keeper=is_keeper)
            if claimed_id is not None:
                positions[claimed_id] = (fx, fz)

        return positions

    def _reconstruct_frames_and_events(
        self,
        *,
        umdc_match_id: str,
        anchors: Sequence[_EventAnchor],
        slots: Sequence[_SlotPlayer],
        three_sixty_map: Mapping[str, Mapping[str, Any]],
    ) -> tuple[list[MatchTickFrame], list[MatchEvent]]:
        if not anchors:
            idle_players = [
                PlayerFrame(
                    player_id=slot.player_id,
                    team=slot.team,
                    jersey_number=slot.jersey_number,
                    role=slot.position_role,
                    position=PitchPosition(
                        x=round(slot.template.kickoff_x * (1.0 if slot.team == TeamSide.HOME else -1.0), 3),
                        y=0.0,
                        z=round(slot.template.kickoff_z * (1.0 if slot.team == TeamSide.HOME else -1.0), 3),
                    ),
                    facing_yaw_rad=math.pi / 2.0 if slot.team == TeamSide.HOME else -math.pi / 2.0,
                    animation_state=AnimationState.IDLE,
                    has_ball=False,
                )
                for slot in slots
            ]
            return [
                MatchTickFrame(
                    match_id=umdc_match_id,
                    tick=0,
                    timestamp_ms=0,
                    period=1,
                    match_clock_seconds=0.0,
                    home_score=0,
                    away_score=0,
                    ball=BallFrame(
                        position=PitchPosition(x=0.0, y=0.11, z=0.0),
                        in_play=True,
                    ),
                    players=idle_players,
                    events=[],
                    verdicts=[],
                    data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
                )
            ], []

        anchor_positions: list[dict[str, tuple[float, float]]] = []
        for anchor in anchors:
            raw_uuid = str(anchor.raw_event.get("id") or "")
            entry_360 = three_sixty_map.get(raw_uuid)
            anchor_positions.append(
                self._compute_anchor_player_positions(
                    anchor=anchor,
                    slots=slots,
                    three_sixty_entry=entry_360,
                )
            )

        umdc_events: list[MatchEvent] = []
        events_by_tick: dict[int, list[MatchEvent]] = {}
        goal_ticks: list[tuple[int, TeamSide]] = []

        for idx, anchor in enumerate(anchors):
            ev = MatchEvent(
                event_id=anchor.event_id,
                match_id=umdc_match_id,
                tick=anchor.tick,
                timestamp_ms=anchor.tick * 100,
                period=min(5, max(1, anchor.period)),
                match_clock_seconds=round(anchor.tick * TICK_DT, 2),
                event_type=anchor.event_type,
                team=anchor.team,
                primary_player_id=anchor.primary_player_id,
                secondary_player_id=anchor.secondary_player_id,
                position=PitchPosition(x=anchor.ball_x, y=0.0, z=anchor.ball_z),
                xg=anchor.xg,
                is_key_incident=anchor.is_key_incident,
                verdict=anchor.verdict,
                description=anchor.description,
                data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
            )
            umdc_events.append(ev)
            events_by_tick.setdefault(anchor.tick, []).append(ev)
            if anchor.event_type == MatchEventType.GOAL and anchor.period <= 4:
                goal_ticks.append((anchor.tick, anchor.team))

        tail_ticks = 10
        total_ticks = anchors[-1].tick + tail_ticks + 1
        frames: list[MatchTickFrame] = []
        home_score = 0
        away_score = 0
        goal_idx = 0

        for seg_idx, a0 in enumerate(anchors):
            pos0 = anchor_positions[seg_idx]
            if seg_idx + 1 < len(anchors):
                a1 = anchors[seg_idx + 1]
                pos1 = anchor_positions[seg_idx + 1]
                end_tick = a1.tick
                end_ball_x = a0.ball_x if a1.is_break_before else a0.target_x
                end_ball_z = a0.ball_z if a1.is_break_before else a0.target_z
            else:
                end_tick = total_ticks
                pos1 = pos0
                end_ball_x = a0.target_x
                end_ball_z = a0.target_z

            span = max(1, end_tick - a0.tick)
            seg_dt = span * TICK_DT
            in_play = not (seg_idx + 1 < len(anchors) and anchors[seg_idx + 1].is_break_before)

            for tick in range(a0.tick, end_tick):
                while goal_idx < len(goal_ticks) and goal_ticks[goal_idx][0] <= tick:
                    if goal_ticks[goal_idx][1] == TeamSide.HOME:
                        home_score += 1
                    else:
                        away_score += 1
                    goal_idx += 1

                alpha = _clamp((tick - a0.tick) / span, 0.0, 1.0)
                bx = _clamp(a0.ball_x + (end_ball_x - a0.ball_x) * alpha, -FV_HALF_LENGTH_M, FV_HALF_LENGTH_M)
                bz = _clamp(a0.ball_z + (end_ball_z - a0.ball_z) * alpha, -FV_HALF_WIDTH_M, FV_HALF_WIDTH_M)
                parabolic = 4.0 * a0.peak_y * alpha * (1.0 - alpha)
                linear_y = 0.11 + a0.end_y * alpha
                by = _clamp(max(0.11, linear_y + parabolic), 0.11, 20.0)

                bvx = round((end_ball_x - a0.ball_x) / seg_dt, 3)
                bvz = round((end_ball_z - a0.ball_z) / seg_dt, 3)
                bvy = round((4.0 * a0.peak_y * (1.0 - 2.0 * alpha)) / seg_dt, 3)

                tick_players: list[PlayerFrame] = []
                for slot in slots:
                    p0x, p0z = pos0[slot.player_id]
                    p1x, p1z = pos1[slot.player_id]
                    px = _clamp(p0x + (p1x - p0x) * alpha, -FV_HALF_LENGTH_M, FV_HALF_LENGTH_M)
                    pz = _clamp(p0z + (p1z - p0z) * alpha, -FV_HALF_WIDTH_M, FV_HALF_WIDTH_M)
                    vx = (p1x - p0x) / seg_dt
                    vz = (p1z - p0z) / seg_dt
                    speed = math.hypot(vx, vz)

                    # Cap nominal velocity magnitude to keep playback natural
                    if speed > 9.5 and speed > 1e-6:
                        scale = 9.5 / speed
                        vx *= scale
                        vz *= scale
                        speed = 9.5

                    is_actor_tick = (
                        tick <= a0.tick + 2
                        and slot.player_id == a0.primary_player_id
                        and a0.action_anim != AnimationState.IDLE
                    )
                    if is_actor_tick:
                        anim = a0.action_anim
                    elif speed > 5.2:
                        anim = AnimationState.SPRINT
                    elif speed > 2.2:
                        anim = AnimationState.JOG
                    elif speed > 0.4:
                        anim = AnimationState.WALK
                    else:
                        anim = AnimationState.IDLE

                    if speed > 0.25:
                        yaw = _normalize_angle(math.atan2(vx, vz))
                    else:
                        to_bx = bx - px
                        to_bz = bz - pz
                        yaw = (
                            _normalize_angle(math.atan2(to_bx, to_bz))
                            if math.hypot(to_bx, to_bz) > 0.05
                            else (math.pi / 2.0 if slot.team == TeamSide.HOME else -math.pi / 2.0)
                        )

                    tick_players.append(
                        PlayerFrame(
                            player_id=slot.player_id,
                            team=slot.team,
                            jersey_number=slot.jersey_number,
                            role=slot.position_role,
                            position=PitchPosition(x=round(px, 4), y=0.0, z=round(pz, 4)),
                            velocity=Vector3(x=round(vx, 3), y=0.0, z=round(vz, 3)),
                            facing_yaw_rad=round(yaw, 4),
                            stamina=1.0,
                            animation_state=anim,
                            has_ball=(
                                slot.player_id == a0.primary_player_id
                                and tick <= a0.tick + 3
                            ),
                        )
                    )

                tick_events = events_by_tick.get(tick, [])
                tick_verdicts = [e.verdict for e in tick_events if e.verdict is not None]

                frames.append(
                    MatchTickFrame(
                        match_id=umdc_match_id,
                        tick=tick,
                        timestamp_ms=tick * 100,
                        period=min(5, max(1, a0.period)),
                        match_clock_seconds=round(tick * TICK_DT, 2),
                        home_score=home_score,
                        away_score=away_score,
                        ball=BallFrame(
                            position=PitchPosition(x=round(bx, 4), y=round(by, 4), z=round(bz, 4)),
                            velocity=Vector3(x=bvx, y=bvy, z=bvz),
                            spin=Vector3(x=round(-bvz * 0.25, 3), y=0.0, z=round(bvx * 0.25, 3)),
                            in_play=in_play,
                            last_touch_player_id=a0.primary_player_id,
                            last_touch_team=a0.team,
                        ),
                        players=tick_players,
                        events=tick_events,
                        verdicts=tick_verdicts,
                        data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
                    )
                )

        return frames, umdc_events

    def _chunk_frames(
        self,
        umdc_match_id: str,
        frames: Sequence[MatchTickFrame],
    ) -> list[FrameChunkPayload]:
        del umdc_match_id
        chunks: list[FrameChunkPayload] = []
        for chunk_index, start_idx in enumerate(range(0, len(frames), TICKS_PER_CHUNK)):
            slice_frames = list(frames[start_idx : start_idx + TICKS_PER_CHUNK])
            chunks.append(
                FrameChunkPayload(
                    chunk_index=chunk_index,
                    start_tick=slice_frames[0].tick,
                    end_tick=slice_frames[-1].tick,
                    frame_count=len(slice_frames),
                    data_source=DataSourceType.HISTORICAL_RECONSTRUCTED,
                    frames=slice_frames,
                )
            )
        return chunks

    def _resolve_kickoff_utc(
        self,
        descriptor: HistoricalMatchDescriptor | None,
        match_meta: Mapping[str, Any] | None,
    ) -> datetime:
        if isinstance(match_meta, Mapping) and match_meta.get("match_date"):
            date_str = str(match_meta["match_date"]).strip()
            time_str = str(match_meta.get("kick_off") or "15:00:00.000").split(".")[0]
            try:
                return datetime.fromisoformat(f"{date_str}T{time_str}").replace(
                    tzinfo=timezone.utc
                )
            except ValueError:
                pass
        if descriptor is not None:
            return descriptor.kickoff_utc
        return datetime(2022, 12, 18, 15, 0, 0, tzinfo=timezone.utc)
