from abc import ABC, abstractmethod
from collections.abc import AsyncIterator, Mapping, Sequence
from datetime import datetime, timezone
import json
import logging
import time
from typing import Any

import httpx

from app.core.config import settings
from app.schemas.live_schemas import (
    LiveEventType,
    LiveFeedResponse,
    LiveFixtureSummary,
    LiveMatchDetail,
    LiveMatchEvent,
    LiveTeamInfo,
    LiveTeamStats,
)
from app.schemas.match_contract import DataSourceType, MatchTickFrame, TeamSide

logger = logging.getLogger(__name__)

API_FOOTBALL_BASE_URL: str = "https://v3.football.api-sports.io"
LIVE_NOTICE_HONEST: str = (
    "Live scoreboard, events, and team stats sourced from match event feeds "
    "(25Hz optical player tracking is not available without a licensed optical provider)."
)


class LiveNotConfiguredError(RuntimeError):
    """Raised when live feed credentials (e.g. API_FOOTBALL_KEY) are not configured."""


class LiveRateLimitError(RuntimeError):
    """Raised when upstream live provider rate limit is exceeded and no cached copy exists."""


class LiveUpstreamError(RuntimeError):
    """Raised when upstream live provider request fails and no stale fallback exists."""


class LiveFixtureNotFoundError(LookupError):
    """Raised when requested external fixture ID does not exist upstream."""


class LiveTrackingAdapter(ABC):
    """Extension hook for future licensed 25Hz optical tracking providers.

    Standard public/free football APIs only provide discrete event feeds and stats;
    implementations that connect to licensed optical tracking providers (e.g., TRACAB,
    Second Spectrum, SkillCorner live streams) implement this interface honestly.
    """

    @property
    @abstractmethod
    def provider_name(self) -> str:
        """Optical tracking vendor identifier."""

    @abstractmethod
    def is_tracking_available(self) -> bool:
        """Return True only when real live 25Hz coordinates are available."""

    @abstractmethod
    def stream_tracking_frames(
        self, external_match_id: str
    ) -> AsyncIterator[MatchTickFrame]:
        """Yield real UMDC frames anchored cleanly to optical tracking coordinates."""


class _LiveTTLCache:
    """In-memory TTL cache with optional Redis backing and stale fallback storage."""

    def __init__(self, redis_url: str = "") -> None:
        self._redis_url = redis_url.strip()
        self._fresh: dict[str, tuple[float, str]] = {}
        self._stale: dict[str, str] = {}
        self._redis_client: Any | None = None

    async def _get_redis(self) -> Any | None:
        if not self._redis_url:
            return None
        if self._redis_client is not None:
            return self._redis_client
        try:
            import redis.asyncio as aioredis  # type: ignore

            self._redis_client = aioredis.from_url(
                self._redis_url, encoding="utf-8", decode_responses=True
            )
            return self._redis_client
        except Exception:
            return None

    async def get_fresh(self, key: str) -> str | None:
        now = time.monotonic()
        entry = self._fresh.get(key)
        if entry is not None:
            expires_at, payload = entry
            if now < expires_at:
                return payload
            self._fresh.pop(key, None)

        redis_client = await self._get_redis()
        if redis_client is not None:
            try:
                raw = await redis_client.get(key)
                if isinstance(raw, str):
                    return raw
            except Exception:
                pass
        return None

    def get_stale(self, key: str) -> str | None:
        return self._stale.get(key)

    async def set(self, key: str, payload: str, ttl_seconds: int) -> None:
        expires_at = time.monotonic() + max(1, ttl_seconds)
        self._fresh[key] = (expires_at, payload)
        self._stale[key] = payload
        redis_client = await self._get_redis()
        if redis_client is not None:
            try:
                await redis_client.setex(key, max(1, ttl_seconds), payload)
                await redis_client.setex(f"{key}:stale", max(3600, ttl_seconds * 10), payload)
            except Exception:
                pass

    def clear(self) -> None:
        self._fresh.clear()
        self._stale.clear()


def _short_code(team_obj: Mapping[str, Any] | None) -> str:
    if isinstance(team_obj, Mapping):
        code = str(team_obj.get("code") or "").strip().upper()
        if len(code) >= 2:
            return code[:12]
        name = str(team_obj.get("name") or "").strip().upper()
        letters = [ch for ch in name if ch.isalpha()]
        if len(letters) >= 2:
            return "".join(letters[:3])
    return "TBD"


def _parse_optional_iso(raw: Any) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def _parse_int_stat(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return max(0, int(raw))
    text = str(raw).strip().rstrip("%").strip()
    if not text:
        return None
    try:
        return max(0, int(float(text)))
    except ValueError:
        return None


def _parse_float_stat(raw: Any) -> float | None:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return max(0.0, round(float(raw), 3))
    text = str(raw).strip()
    if not text:
        return None
    try:
        return max(0.0, round(float(text), 3))
    except ValueError:
        return None


def _map_api_football_event_type(raw_type: str, raw_detail: str) -> LiveEventType | None:
    t_norm = raw_type.strip().lower()
    d_norm = raw_detail.strip().lower()
    if t_norm == "goal":
        return "GOAL"
    if t_norm == "card":
        if "red" in d_norm or "second yellow" in d_norm:
            return "RED_CARD"
        return "YELLOW_CARD"
    if t_norm == "subst":
        return "SUBSTITUTION"
    return None


def _normalize_fixture_summary(item: Mapping[str, Any]) -> LiveFixtureSummary:
    fixture = item.get("fixture") or {}
    league = item.get("league") or {}
    teams = item.get("teams") or {}
    goals = item.get("goals") or {}
    status_obj = fixture.get("status") or {}
    venue_obj = fixture.get("venue") or {}

    home_obj = teams.get("home") or {}
    away_obj = teams.get("away") or {}

    status_short = str(status_obj.get("short") or "NS").strip()
    status_long = str(status_obj.get("long") or status_short).strip()
    elapsed_raw = status_obj.get("elapsed")
    elapsed = (
        int(elapsed_raw)
        if isinstance(elapsed_raw, (int, float)) and not isinstance(elapsed_raw, bool)
        else None
    )

    return LiveFixtureSummary(
        external_match_id=str(fixture.get("id") or "0"),
        competition=str(league.get("name") or "Live Football"),
        round_label=str(league.get("round")) if league.get("round") else None,
        status_short=status_short,
        status_label=status_long,
        elapsed_minutes=elapsed,
        home_team=LiveTeamInfo(
            team_id=str(home_obj["id"]) if home_obj.get("id") is not None else None,
            name=str(home_obj.get("name") or "Home Team"),
            short_code=_short_code(home_obj),
            logo_url=str(home_obj["logo"]) if home_obj.get("logo") else None,
        ),
        away_team=LiveTeamInfo(
            team_id=str(away_obj["id"]) if away_obj.get("id") is not None else None,
            name=str(away_obj.get("name") or "Away Team"),
            short_code=_short_code(away_obj),
            logo_url=str(away_obj["logo"]) if away_obj.get("logo") else None,
        ),
        home_score=int(goals.get("home") or 0),
        away_score=int(goals.get("away") or 0),
        kickoff_utc=_parse_optional_iso(fixture.get("date")),
        venue=str(venue_obj["name"]) if venue_obj.get("name") else None,
        data_source=DataSourceType.LIVE_EVENTS,
        tracking_available=False,
    )


def _normalize_events(
    raw_events: Sequence[Mapping[str, Any]],
    *,
    home_team_id: str | None,
    away_team_id: str | None,
    home_name: str,
) -> list[LiveMatchEvent]:
    normalized: list[LiveMatchEvent] = []
    for idx, ev in enumerate(raw_events):
        raw_type = str(ev.get("type") or "")
        raw_detail = str(ev.get("detail") or raw_type or "Match Event")
        mapped_type = _map_api_football_event_type(raw_type, raw_detail)
        if mapped_type is None:
            continue

        ev_team = ev.get("team") or {}
        ev_tid = str(ev_team.get("id")) if ev_team.get("id") is not None else None
        ev_tname = str(ev_team.get("name") or "")
        if ev_tid is not None and away_team_id is not None and ev_tid == away_team_id:
            side = TeamSide.AWAY
        elif ev_tid is not None and home_team_id is not None and ev_tid == home_team_id:
            side = TeamSide.HOME
        elif ev_tname.strip().lower() == home_name.strip().lower():
            side = TeamSide.HOME
        else:
            side = TeamSide.AWAY

        time_obj = ev.get("time") or {}
        minute = max(0, int(time_obj.get("elapsed") or 0))
        extra_raw = time_obj.get("extra")
        extra_min = (
            max(0, int(extra_raw))
            if isinstance(extra_raw, (int, float)) and not isinstance(extra_raw, bool)
            else None
        )
        player_name = str(((ev.get("player") or {}).get("name")) or "Squad Player").strip()
        assist_raw = (ev.get("assist") or {}).get("name")
        assist_name = str(assist_raw).strip() if assist_raw else None
        comments_raw = ev.get("comments")

        normalized.append(
            LiveMatchEvent(
                event_id=f"live-evt-{minute}-{idx}",
                minute=minute,
                extra_minute=extra_min,
                team_side=side,
                event_type=mapped_type,
                player_name=player_name,
                assist_player_name=assist_name,
                detail=raw_detail,
                comments=str(comments_raw).strip() if comments_raw else None,
                data_source=DataSourceType.LIVE_EVENTS,
            )
        )
    return normalized


def _normalize_team_stats(
    raw_stats: Sequence[Mapping[str, Any]],
    *,
    home_team_id: str | None,
    away_team_id: str | None,
) -> LiveTeamStats:
    by_side: dict[TeamSide, dict[str, Any]] = {TeamSide.HOME: {}, TeamSide.AWAY: {}}
    for idx, entry in enumerate(raw_stats):
        team_obj = entry.get("team") or {}
        tid = str(team_obj.get("id")) if team_obj.get("id") is not None else None
        if tid is not None and tid == away_team_id:
            side = TeamSide.AWAY
        elif tid is not None and tid == home_team_id:
            side = TeamSide.HOME
        else:
            side = TeamSide.HOME if idx == 0 else TeamSide.AWAY

        stat_map: dict[str, Any] = {}
        for item in entry.get("statistics") or []:
            stat_type = str(item.get("type") or "").strip().lower()
            if stat_type:
                stat_map[stat_type] = item.get("value")
        by_side[side] = stat_map

    h = by_side[TeamSide.HOME]
    a = by_side[TeamSide.AWAY]
    return LiveTeamStats(
        possession_home=_parse_int_stat(h.get("ball possession")),
        possession_away=_parse_int_stat(a.get("ball possession")),
        shots_total_home=_parse_int_stat(h.get("total shots")),
        shots_total_away=_parse_int_stat(a.get("total shots")),
        shots_on_target_home=_parse_int_stat(h.get("shots on goal")),
        shots_on_target_away=_parse_int_stat(a.get("shots on goal")),
        corners_home=_parse_int_stat(h.get("corner kicks")),
        corners_away=_parse_int_stat(a.get("corner kicks")),
        fouls_home=_parse_int_stat(h.get("fouls")),
        fouls_away=_parse_int_stat(a.get("fouls")),
        yellow_cards_home=_parse_int_stat(h.get("yellow cards")),
        yellow_cards_away=_parse_int_stat(a.get("yellow cards")),
        xg_home=_parse_float_stat(h.get("expected_goals")),
        xg_away=_parse_float_stat(a.get("expected_goals")),
    )


class LiveEventProvider:
    """Rate-limit-safe live match events & stats adapter backed by API-Football v3."""

    def __init__(
        self,
        *,
        provider: str | None = None,
        api_key: str | None = None,
        cache_ttl_seconds: int | None = None,
        redis_url: str | None = None,
        cache: _LiveTTLCache | None = None,
        http_client: httpx.AsyncClient | None = None,
        base_url: str = API_FOOTBALL_BASE_URL,
    ) -> None:
        self._provider_override = provider
        self._api_key_override = api_key
        self._ttl_override = cache_ttl_seconds
        self._cache = cache or _LiveTTLCache(
            redis_url=settings.redis_url if redis_url is None else redis_url
        )
        self._http_client = http_client
        self._base_url = base_url.rstrip("/")

    @property
    def provider_name(self) -> str:
        raw = (
            settings.live_data_provider
            if self._provider_override is None
            else self._provider_override
        )
        return raw.strip().lower() or "api_football"

    @property
    def api_key(self) -> str:
        raw = (
            settings.api_football_key
            if self._api_key_override is None
            else self._api_key_override
        )
        return raw.strip()

    @property
    def cache_ttl_seconds(self) -> int:
        val = (
            settings.live_cache_ttl_seconds
            if self._ttl_override is None
            else self._ttl_override
        )
        return max(5, int(val))

    def _is_configured(self) -> bool:
        return bool(self.api_key)

    async def _request_upstream(
        self, path: str, params: dict[str, Any]
    ) -> dict[str, Any]:
        url = f"{self._base_url}/{path.lstrip('/')}"
        headers = {
            "Accept": "application/json",
            "x-apisports-key": self.api_key,
        }
        owns_client = self._http_client is None
        client = self._http_client or httpx.AsyncClient(timeout=10.0)
        try:
            response = await client.get(url, params=params, headers=headers)
            if response.status_code == 429:
                raise LiveRateLimitError(
                    "Live data provider rate limit reached (HTTP 429)."
                )
            response.raise_for_status()
            payload = response.json()
        except httpx.TimeoutException as exc:
            raise LiveUpstreamError(
                "Timed out contacting live football data provider."
            ) from exc
        except httpx.HTTPStatusError as exc:
            raise LiveUpstreamError(
                f"Live football data provider failed with HTTP {exc.response.status_code}."
            ) from exc
        except httpx.HTTPError as exc:
            raise LiveUpstreamError(
                "Unable to reach live football data provider."
            ) from exc
        except json.JSONDecodeError as exc:
            raise LiveUpstreamError(
                "Live football data provider returned malformed JSON."
            ) from exc
        finally:
            if owns_client:
                await client.aclose()

        errors = payload.get("errors")
        if isinstance(errors, Mapping) and errors:
            joined = "; ".join(f"{k}: {v}" for k, v in errors.items())
            if "ratelimit" in joined.lower() or "requests" in joined.lower():
                raise LiveRateLimitError(
                    "Live data provider rate limit exceeded; try again shortly."
                )
            raise LiveUpstreamError("Live data provider returned an upstream error.")
        return payload

    async def get_live_matches(self) -> LiveFeedResponse:
        """Fetch live in-play scoreboard fixtures using strict TTL caching."""
        now = datetime.now(timezone.utc)
        if not self._is_configured():
            return LiveFeedResponse(
                provider=self.provider_name,
                configured=False,
                cached=False,
                stale=False,
                fetched_at=now,
                cache_ttl_seconds=self.cache_ttl_seconds,
                data_source=DataSourceType.LIVE_EVENTS,
                tracking_available=False,
                fixtures=[],
                notice=(
                    "API_FOOTBALL_KEY is not configured. Live scoreboard updates are "
                    "disabled; Football Vision never fabricates fake live scores."
                ),
            )

        cache_key = f"live:matches:{self.provider_name}"
        cached_raw = await self._cache.get_fresh(cache_key)
        if cached_raw is not None:
            cached_model = LiveFeedResponse.model_validate_json(cached_raw)
            return cached_model.model_copy(update={"cached": True, "stale": False})

        try:
            payload = await self._request_upstream("fixtures", {"live": "all"})
        except (LiveRateLimitError, LiveUpstreamError) as exc:
            stale_raw = self._cache.get_stale(cache_key)
            if stale_raw is not None:
                stale_model = LiveFeedResponse.model_validate_json(stale_raw)
                return stale_model.model_copy(
                    update={
                        "cached": True,
                        "stale": True,
                        "notice": f"Serving cached live feed ({exc})",
                    }
                )
            raise

        fixtures = [
            _normalize_fixture_summary(item)
            for item in (payload.get("response") or [])
            if isinstance(item, Mapping)
        ]
        result = LiveFeedResponse(
            provider=self.provider_name,
            configured=True,
            cached=False,
            stale=False,
            fetched_at=now,
            cache_ttl_seconds=self.cache_ttl_seconds,
            data_source=DataSourceType.LIVE_EVENTS,
            tracking_available=False,
            fixtures=fixtures,
            notice=LIVE_NOTICE_HONEST,
        )
        await self._cache.set(
            cache_key, result.model_dump_json(), self.cache_ttl_seconds
        )
        return result

    async def get_live_match_detail(
        self, external_match_id: str
    ) -> LiveMatchDetail:
        """Fetch live score, discrete events, and stats for one match with caching."""
        if not self._is_configured():
            raise LiveNotConfiguredError(
                "API_FOOTBALL_KEY is not configured; live match telemetry is unavailable."
            )

        cache_key = f"live:detail:{self.provider_name}:{external_match_id}"
        cached_raw = await self._cache.get_fresh(cache_key)
        if cached_raw is not None:
            cached_model = LiveMatchDetail.model_validate_json(cached_raw)
            return cached_model.model_copy(update={"cached": True, "stale": False})

        try:
            payload = await self._request_upstream("fixtures", {"id": external_match_id})
        except (LiveRateLimitError, LiveUpstreamError) as exc:
            stale_raw = self._cache.get_stale(cache_key)
            if stale_raw is not None:
                stale_model = LiveMatchDetail.model_validate_json(stale_raw)
                return stale_model.model_copy(
                    update={
                        "cached": True,
                        "stale": True,
                        "notice": f"Serving stale cached live snapshot ({exc})",
                    }
                )
            raise

        items = payload.get("response") or []
        if not items:
            raise LiveFixtureNotFoundError(
                f"Live fixture '{external_match_id}' was not found."
            )

        item = items[0]
        fixture = _normalize_fixture_summary(item)
        events = _normalize_events(
            item.get("events") or [],
            home_team_id=fixture.home_team.team_id,
            away_team_id=fixture.away_team.team_id,
            home_name=fixture.home_team.name,
        )
        stats = _normalize_team_stats(
            item.get("statistics") or [],
            home_team_id=fixture.home_team.team_id,
            away_team_id=fixture.away_team.team_id,
        )
        detail = LiveMatchDetail(
            fixture=fixture,
            events=events,
            stats=stats,
            configured=True,
            cached=False,
            stale=False,
            fetched_at=datetime.now(timezone.utc),
            provider=self.provider_name,
            data_source=DataSourceType.LIVE_EVENTS,
            tracking_available=False,
            notice=LIVE_NOTICE_HONEST,
        )
        await self._cache.set(
            cache_key, detail.model_dump_json(), self.cache_ttl_seconds
        )
        return detail


_default_cache = _LiveTTLCache()


def get_live_provider() -> LiveEventProvider:
    """FastAPI dependency returning a LiveEventProvider backed by shared TTL cache."""
    return LiveEventProvider(cache=_default_cache)
