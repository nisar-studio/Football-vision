from collections.abc import Mapping
from dataclasses import dataclass
import hashlib
import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.analytics import compute_match_analytics
from app.models.match_models import (
    Match,
    MatchAnalytics,
    MatchEventRecord,
    MatchFrameChunk,
    MatchPlayer,
)
from app.rules.ifab_registry import IfabLawEntry, get_law
from app.schemas.match_contract import (
    DataSourceType,
    MatchEvent,
    MatchEventType,
    MatchTickFrame,
    PitchPosition,
    RuleVerdict,
    TeamSide,
)

SURROUNDING_TICK_WINDOW: int = 50  # +-5.0 seconds at 10Hz UMDC cadence
MAX_RECENT_EVENTS: int = 24

_EVENT_TYPE_DEFAULT_LAWS: dict[str, tuple[str, ...]] = {
    "GOAL": ("LAW_10",),
    "OFFSIDE": ("LAW_11",),
    "FOUL": ("LAW_12",),
    "YELLOW_CARD": ("LAW_12",),
    "RED_CARD": ("LAW_12",),
    "FREE_KICK": ("LAW_13",),
    "PENALTY": ("LAW_12", "LAW_14"),
}

_SALIENT_EVENT_TYPES: frozenset[str] = frozenset(
    {
        "GOAL",
        "SHOT",
        "SAVE",
        "PENALTY",
        "FOUL",
        "OFFSIDE",
        "YELLOW_CARD",
        "RED_CARD",
        "TACKLE",
    }
)


class MatchNotFoundError(LookupError):
    """Raised when the requested match_id does not exist in persistence."""


class EventNotFoundError(LookupError):
    """Raised when a scoped event_id does not belong to the specified match."""


@dataclass(slots=True)
class EvidenceBuildResult:
    """Deterministic grounded context packet plus validation allowlists."""

    match_id: str
    data_source: DataSourceType
    evidence_packet: dict[str, Any]
    valid_event_ids: set[str]
    valid_law_ids: set[str]
    packet_bytes: int


def compute_question_hash(
    question: str,
    event_id: str | None = None,
    tick: int | None = None,
) -> str:
    """Return canonical SHA-256 hex digest of normalized prompt text and query scope."""
    normalized_q = " ".join(question.strip().lower().split())
    canonical = json.dumps(
        {
            "q": normalized_q,
            "event_id": event_id.strip() if event_id else None,
            "tick": tick,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _format_player_ref(
    player_id: str | None,
    player_lookup: Mapping[str, MatchPlayer],
) -> dict[str, Any] | None:
    if not player_id:
        return None
    row = player_lookup.get(player_id)
    if row is None:
        return {"player_id": player_id}
    return {
        "player_id": row.player_id,
        "name": row.full_name,
        "jersey": row.jersey_number,
        "team": row.team_side,
        "role": row.position_role,
    }


def _normalize_verdict_dict(verdict_json: dict[str, Any]) -> dict[str, Any]:
    """Expose both canonical RuleVerdict fields and unpacked key geometric metrics."""
    km = verdict_json.get("key_metrics") or {}
    defender_line_x = km.get("defender_line_x")
    if defender_line_x is None:
        defender_line_x = km.get("offside_line_x")

    return {
        "verdict_id": verdict_json.get("verdict_id"),
        "rule_code": verdict_json.get("rule_code"),
        "is_infringement": verdict_json.get("is_infringement"),
        "decision": verdict_json.get("outcome"),
        "outcome": verdict_json.get("outcome"),
        "sanction": km.get("sanction", "NONE"),
        "benefiting_team": verdict_json.get("benefiting_team"),
        "offending_player_id": verdict_json.get("offending_player_id"),
        "confidence": verdict_json.get("confidence"),
        "explanation": verdict_json.get("explanation"),
        "cited_laws": list(verdict_json.get("cited_laws") or []),
        "freeze_tick": km.get("freeze_tick"),
        "defender_line_x": defender_line_x,
        "attacker_x": km.get("attacker_x"),
        "margin_cm": km.get("margin_cm"),
        "contact_x": km.get("contact_x"),
        "contact_z": km.get("contact_z"),
        "in_penalty_area": km.get("in_penalty_area"),
        "key_metrics": dict(km),
    }


def _serialize_event(
    record: MatchEventRecord,
    player_lookup: Mapping[str, MatchPlayer],
    include_full_verdict: bool = True,
) -> dict[str, Any]:
    pos = None
    if record.position_json:
        pos = {
            "x": round(float(record.position_json["x"]), 3),
            "y": round(float(record.position_json["y"]), 3),
            "z": round(float(record.position_json["z"]), 3),
        }

    payload: dict[str, Any] = {
        "event_id": record.event_id,
        "tick": record.tick,
        "match_clock_seconds": round(record.match_clock_seconds, 2),
        "period": record.period,
        "event_type": record.event_type,
        "team": record.team_side,
        "primary_player": _format_player_ref(record.primary_player_id, player_lookup),
        "secondary_player": _format_player_ref(
            record.secondary_player_id, player_lookup
        ),
        "position": pos,
        "xg": round(record.xg, 4) if record.xg is not None else None,
        "is_key_incident": bool(record.is_key_incident),
        "description": record.description,
    }
    if record.verdict_json and include_full_verdict:
        payload["rule_verdict"] = _normalize_verdict_dict(record.verdict_json)
    return payload


def _serialize_ifab_law(law: IfabLawEntry) -> dict[str, Any]:
    return {
        "law_id": law.law_id,
        "law_number": law.law_number,
        "title": law.title,
        "summary": law.summary,
        "key_criteria": list(law.key_criteria),
    }


def _collect_law_ids_from_events(records: list[MatchEventRecord]) -> list[str]:
    seen: list[str] = []
    seen_set: set[str] = set()

    def _add(law_id: str) -> None:
        norm = law_id.strip().upper()
        if norm and norm not in seen_set:
            seen_set.add(norm)
            seen.append(norm)

    for rec in records:
        if rec.verdict_json:
            for cited in rec.verdict_json.get("cited_laws") or []:
                _add(str(cited))
        for fallback_id in _EVENT_TYPE_DEFAULT_LAWS.get(rec.event_type, ()):
            _add(fallback_id)

    return seen


def _record_to_event(record: MatchEventRecord) -> MatchEvent:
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


async def _load_compact_analytics_summary(
    db: AsyncSession,
    match_row: Match,
    event_rows: list[MatchEventRecord],
    player_lookup: Mapping[str, MatchPlayer],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return compact MatchAnalytics team summary + shot map without bulky heatmaps."""
    analytics_row = (
        await db.execute(
            select(MatchAnalytics).where(MatchAnalytics.match_id == match_row.match_id)
        )
    ).scalar_one_or_none()

    if analytics_row is not None:
        team_stats = dict(analytics_row.team_stats_json)
        shot_map = [
            {
                "event_id": s.get("event_id"),
                "tick": s.get("tick"),
                "match_clock_seconds": s.get("match_clock_seconds"),
                "team": s.get("team"),
                "player_id": s.get("player_id"),
                "x": s.get("x"),
                "z": s.get("z"),
                "distance_to_goal_m": s.get("distance_to_goal_m"),
                "xg": s.get("xg"),
                "outcome": s.get("outcome"),
            }
            for s in analytics_row.shot_map_json
        ]
        summary = {
            "possession_home": analytics_row.possession_home,
            "possession_away": analytics_row.possession_away,
            "xg_home": analytics_row.xg_home,
            "xg_away": analytics_row.xg_away,
            "total_ticks_analyzed": analytics_row.total_ticks_analyzed,
            "home_stats": team_stats.get("home", {}),
            "away_stats": team_stats.get("away", {}),
            "shot_map": shot_map,
        }
        return summary, shot_map

    # Fallback cleanly if precomputed analytics row does not exist yet
    chunk_rows = (
        await db.execute(
            select(MatchFrameChunk)
            .where(MatchFrameChunk.match_id == match_row.match_id)
            .order_by(MatchFrameChunk.chunk_index.asc())
        )
    ).scalars().all()
    frames = [
        MatchTickFrame.model_validate(frame)
        for chunk in chunk_rows
        for frame in chunk.frames_json
    ]
    events = [_record_to_event(rec) for rec in event_rows]
    computed = compute_match_analytics(
        match_id=match_row.match_id,
        frames=frames,
        events=events,
        data_source=DataSourceType(match_row.data_source),
        player_names={pid: p.full_name for pid, p in player_lookup.items()},
    )
    shot_map = [
        {
            "event_id": s.event_id,
            "tick": s.tick,
            "match_clock_seconds": s.match_clock_seconds,
            "team": s.team.value,
            "player_id": s.player_id,
            "x": s.x,
            "z": s.z,
            "distance_to_goal_m": s.distance_to_goal_m,
            "xg": s.xg,
            "outcome": s.outcome,
        }
        for s in computed.shot_map
    ]
    summary = {
        "possession_home": computed.possession_home,
        "possession_away": computed.possession_away,
        "xg_home": computed.xg_home,
        "xg_away": computed.xg_away,
        "total_ticks_analyzed": computed.total_ticks_analyzed,
        "home_stats": computed.home_stats.model_dump(mode="json"),
        "away_stats": computed.away_stats.model_dump(mode="json"),
        "shot_map": shot_map,
    }
    return summary, shot_map


async def build_evidence_packet(
    db: AsyncSession,
    match_id: str,
    event_id: str | None = None,
    tick: int | None = None,
) -> EvidenceBuildResult:
    """Assemble a deterministic, bounded, secret-free JSON evidence packet for a match or incident."""
    match_stmt = (
        select(Match)
        .options(
            selectinload(Match.home_team_rel),
            selectinload(Match.away_team_rel),
            selectinload(Match.players),
        )
        .where(Match.match_id == match_id)
    )
    match_row = (await db.execute(match_stmt)).scalar_one_or_none()
    if match_row is None:
        raise MatchNotFoundError(f"Match '{match_id}' not found.")

    event_rows = list(
        (
            await db.execute(
                select(MatchEventRecord)
                .where(MatchEventRecord.match_id == match_id)
                .order_by(MatchEventRecord.tick.asc(), MatchEventRecord.id.asc())
            )
        )
        .scalars()
        .all()
    )

    player_lookup: dict[str, MatchPlayer] = {
        p.player_id: p for p in match_row.players
    }

    analytics_summary, shot_map = await _load_compact_analytics_summary(
        db=db,
        match_row=match_row,
        event_rows=event_rows,
        player_lookup=player_lookup,
    )

    lineup = [
        {
            "player_id": p.player_id,
            "team_side": p.team_side,
            "jersey_number": p.jersey_number,
            "full_name": p.full_name,
            "position_role": p.position_role,
        }
        for p in match_row.players
    ]

    valid_event_ids: set[str] = {
        str(s["event_id"]) for s in shot_map if s.get("event_id")
    }
    packet: dict[str, Any] = {
        "match": {
            "match_id": match_row.match_id,
            "title": match_row.title,
            "competition": match_row.competition,
            "season": match_row.season,
            "data_source": match_row.data_source,
            "status": match_row.status,
            "duration_seconds": match_row.duration_seconds,
            "frame_rate_hz": match_row.frame_rate_hz,
            "total_frames": match_row.total_frames,
            "home_team": {
                "team_id": match_row.home_team_rel.team_id,
                "name": match_row.home_team_name,
                "short_code": match_row.home_team_rel.short_code,
                "formation": match_row.home_formation,
                "score": match_row.home_score,
            },
            "away_team": {
                "team_id": match_row.away_team_rel.team_id,
                "name": match_row.away_team_name,
                "short_code": match_row.away_team_rel.short_code,
                "formation": match_row.away_formation,
                "score": match_row.away_score,
            },
        },
        "lineup": lineup,
        "analytics_summary": analytics_summary,
        "focus_scope": {
            "mode": "INCIDENT" if event_id else "MATCH",
            "target_event_id": event_id,
            "requested_tick": tick,
        },
    }

    relevant_law_ids: list[str]
    if event_id is not None:
        target_record = next(
            (ev for ev in event_rows if ev.event_id == event_id),
            None,
        )
        if target_record is None:
            raise EventNotFoundError(
                f"Event '{event_id}' not found in match '{match_id}'."
            )

        verdict_freeze = (
            target_record.verdict_json.get("key_metrics", {}).get("freeze_tick")
            if target_record.verdict_json
            else None
        )
        freeze_tick = (
            int(verdict_freeze)
            if isinstance(verdict_freeze, (int, float))
            and not isinstance(verdict_freeze, bool)
            else target_record.tick
        )
        window_min = max(0, min(target_record.tick, freeze_tick) - SURROUNDING_TICK_WINDOW)
        window_max = max(target_record.tick, freeze_tick) + SURROUNDING_TICK_WINDOW

        surrounding_records = [
            ev
            for ev in event_rows
            if ev.event_id != target_record.event_id
            and window_min <= ev.tick <= window_max
        ]

        packet["target_event"] = _serialize_event(
            target_record, player_lookup, include_full_verdict=True
        )
        packet["surrounding_events"] = [
            _serialize_event(ev, player_lookup, include_full_verdict=ev.is_key_incident)
            for ev in surrounding_records
        ]

        valid_event_ids.add(target_record.event_id)
        for ev in surrounding_records:
            valid_event_ids.add(ev.event_id)

        relevant_law_ids = _collect_law_ids_from_events(
            [target_record, *surrounding_records]
        )
    else:
        key_incident_records = [ev for ev in event_rows if ev.is_key_incident]

        if tick is not None:
            tick_min = max(0, tick - SURROUNDING_TICK_WINDOW)
            tick_max = tick + SURROUNDING_TICK_WINDOW
            recent_records = [
                ev for ev in event_rows if tick_min <= ev.tick <= tick_max
            ][:MAX_RECENT_EVENTS]
        else:
            salient = [
                ev for ev in event_rows if ev.event_type in _SALIENT_EVENT_TYPES
            ]
            if len(salient) >= 6:
                recent_records = salient[-MAX_RECENT_EVENTS:]
            else:
                recent_records = event_rows[-MAX_RECENT_EVENTS:]

        packet["key_incidents"] = [
            _serialize_event(ev, player_lookup, include_full_verdict=True)
            for ev in key_incident_records
        ]
        packet["recent_events"] = [
            _serialize_event(ev, player_lookup, include_full_verdict=ev.is_key_incident)
            for ev in recent_records
        ]

        for ev in key_incident_records:
            valid_event_ids.add(ev.event_id)
        for ev in recent_records:
            valid_event_ids.add(ev.event_id)

        relevant_law_ids = _collect_law_ids_from_events(
            [*key_incident_records, *recent_records]
        )
        if not relevant_law_ids:
            relevant_law_ids = ["LAW_9", "LAW_10", "LAW_11", "LAW_12"]

    ifab_entries: list[dict[str, Any]] = []
    valid_law_ids: set[str] = set()
    for law_id in relevant_law_ids:
        law = get_law(law_id)
        if law is not None and law.law_id not in valid_law_ids:
            valid_law_ids.add(law.law_id)
            ifab_entries.append(_serialize_ifab_law(law))

    packet["ifab_laws"] = ifab_entries

    serialized_bytes = len(
        json.dumps(packet, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    )
    return EvidenceBuildResult(
        match_id=match_row.match_id,
        data_source=DataSourceType(match_row.data_source),
        evidence_packet=packet,
        valid_event_ids=valid_event_ids,
        valid_law_ids=valid_law_ids,
        packet_bytes=serialized_bytes,
    )
