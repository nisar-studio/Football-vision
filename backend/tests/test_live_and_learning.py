import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi.testclient import TestClient
import httpx
import pytest

from app.adapters.live_provider import (
    LiveEventProvider,
    LiveTrackingAdapter,
    _LiveTTLCache,
    get_live_provider,
)
from app.core.config import Settings, settings
from app.engine.scenarios import SCENARIOS_BY_ID
from app.main import app
from app.rules.ifab_registry import get_law
from app.schemas.live_schemas import LiveFeedResponse, LiveMatchDetail
from app.schemas.match_contract import DataSourceType, TeamSide


def _sample_api_football_fixture() -> dict[str, Any]:
    return {
        "fixture": {
            "id": 1035012,
            "date": "2026-12-11T19:45:00+00:00",
            "venue": {"name": "North London Stadium"},
            "status": {"long": "Second Half", "short": "2H", "elapsed": 67},
        },
        "league": {
            "id": 39,
            "name": "Premier League",
            "round": "Regular Season - 16",
        },
        "teams": {
            "home": {"id": 42, "name": "Northbridge FC", "code": "NBC", "logo": None},
            "away": {"id": 50, "name": "Weston City", "code": "WST", "logo": None},
        },
        "goals": {"home": 2, "away": 1},
        "events": [
            {
                "time": {"elapsed": 18, "extra": None},
                "team": {"id": 42, "name": "Northbridge FC"},
                "player": {"id": 901, "name": "L. Sterling"},
                "assist": {"id": 902, "name": "M. Ode"},
                "type": "Goal",
                "detail": "Normal Goal",
                "comments": None,
            },
            {
                "time": {"elapsed": 34, "extra": None},
                "team": {"id": 50, "name": "Weston City"},
                "player": {"id": 801, "name": "R. Dias"},
                "assist": {"id": None, "name": None},
                "type": "Card",
                "detail": "Yellow Card",
                "comments": "Reckless challenge",
            },
            {
                "time": {"elapsed": 55, "extra": None},
                "team": {"id": 50, "name": "Weston City"},
                "player": {"id": 809, "name": "K. Walker"},
                "assist": {"id": None, "name": None},
                "type": "Card",
                "detail": "Red Card",
                "comments": "DOGSO foul",
            },
            {
                "time": {"elapsed": 62, "extra": None},
                "team": {"id": 42, "name": "Northbridge FC"},
                "player": {"id": 908, "name": "D. Rice"},
                "assist": {"id": 914, "name": "J. Timber"},
                "type": "subst",
                "detail": "Substitution 1",
                "comments": None,
            },
        ],
        "statistics": [
            {
                "team": {"id": 42, "name": "Northbridge FC"},
                "statistics": [
                    {"type": "Ball Possession", "value": "58%"},
                    {"type": "Total Shots", "value": 14},
                    {"type": "Shots on Goal", "value": 6},
                    {"type": "Corner Kicks", "value": 5},
                    {"type": "Fouls", "value": 8},
                    {"type": "Yellow Cards", "value": 1},
                    {"type": "expected_goals", "value": "1.84"},
                ],
            },
            {
                "team": {"id": 50, "name": "Weston City"},
                "statistics": [
                    {"type": "Ball Possession", "value": "42%"},
                    {"type": "Total Shots", "value": 7},
                    {"type": "Shots on Goal", "value": 3},
                    {"type": "Corner Kicks", "value": 2},
                    {"type": "Fouls", "value": 11},
                    {"type": "Yellow Cards", "value": 2},
                    {"type": "expected_goals", "value": "0.79"},
                ],
            },
        ],
    }


def _run_async(coro_fn: Callable[[httpx.AsyncClient], Awaitable[Any]]) -> None:
    async def _runner() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
        ) as client:
            await coro_fn(client)

    asyncio.run(_runner())


def test_default_live_settings_and_unconfigured_endpoints_never_fake_matches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fresh = Settings(_env_file=None)
    assert fresh.live_data_provider == "api_football"
    assert fresh.api_football_key == ""
    assert fresh.live_cache_ttl_seconds == 60
    assert fresh.redis_url == ""

    monkeypatch.setattr(settings, "api_football_key", "")
    provider = LiveEventProvider(cache=_LiveTTLCache())
    app.dependency_overrides[get_live_provider] = lambda: provider

    async def _scenario(client: httpx.AsyncClient) -> None:
        list_resp = await client.get("/api/v1/live/matches")
        assert list_resp.status_code == 200
        feed = LiveFeedResponse.model_validate(list_resp.json())
        assert feed.configured is False
        assert feed.fixtures == []
        assert feed.data_source == DataSourceType.LIVE_EVENTS
        assert feed.tracking_available is False
        assert "not configured" in feed.notice.lower()

        detail_resp = await client.get("/api/v1/live/matches/1035012")
        assert detail_resp.status_code == 503

    try:
        _run_async(_scenario)

        # WebSocket also responds honestly without fake coordinates when unconfigured
        with TestClient(app) as sync_client:
            with sync_client.websocket_connect("/api/v1/ws/live/1035012") as ws:
                msg = ws.receive_json()
                assert msg["configured"] is False
                assert msg["data_source"] == "LIVE_EVENTS"
                assert msg["tracking_available"] is False
    finally:
        app.dependency_overrides.clear()


def test_live_api_football_normalization_ttl_cache_and_429_stale_handling() -> None:
    sample_fixture = _sample_api_football_fixture()
    secret_key = "test-api-football-secret-never-leak"
    upstream_calls: list[str] = []
    rate_limit_next = False

    def _handler(request: httpx.Request) -> httpx.Response:
        assert request.headers.get("x-apisports-key") == secret_key
        upstream_calls.append(f"{request.url.path}?{request.url.query.decode()}")
        if rate_limit_next:
            return httpx.Response(429, json={"message": "Too Many Requests"})
        return httpx.Response(200, json={"errors": {}, "response": [sample_fixture]})

    cache = _LiveTTLCache()
    mock_http = httpx.AsyncClient(transport=httpx.MockTransport(_handler))
    provider = LiveEventProvider(
        provider="api_football",
        api_key=secret_key,
        cache_ttl_seconds=60,
        cache=cache,
        http_client=mock_http,
    )
    app.dependency_overrides[get_live_provider] = lambda: provider

    async def _scenario(client: httpx.AsyncClient) -> None:
        nonlocal rate_limit_next

        # 1. First list call hits upstream cleanly
        r1 = await client.get("/api/v1/live/matches")
        assert r1.status_code == 200
        assert secret_key not in r1.text
        feed1 = LiveFeedResponse.model_validate(r1.json())
        assert feed1.configured is True
        assert feed1.cached is False
        assert feed1.data_source == DataSourceType.LIVE_EVENTS
        assert feed1.tracking_available is False
        assert len(feed1.fixtures) == 1
        assert feed1.fixtures[0].home_team.name == "Northbridge FC"
        assert feed1.fixtures[0].home_score == 2
        assert feed1.fixtures[0].away_score == 1
        assert len(upstream_calls) == 1

        # 2. Second list call serves strictly from 60s cache
        r2 = await client.get("/api/v1/live/matches")
        assert r2.status_code == 200
        feed2 = LiveFeedResponse.model_validate(r2.json())
        assert feed2.cached is True
        assert len(upstream_calls) == 1

        # 3. Detail call normalizes GOAL / YELLOW_CARD / RED_CARD / SUBSTITUTION + stats
        d1 = await client.get("/api/v1/live/matches/1035012")
        assert d1.status_code == 200
        assert secret_key not in d1.text
        detail1 = LiveMatchDetail.model_validate(d1.json())
        assert detail1.cached is False
        assert detail1.data_source == DataSourceType.LIVE_EVENTS
        assert detail1.tracking_available is False
        assert [ev.event_type for ev in detail1.events] == [
            "GOAL",
            "YELLOW_CARD",
            "RED_CARD",
            "SUBSTITUTION",
        ]
        assert detail1.events[0].team_side == TeamSide.HOME
        assert detail1.events[2].team_side == TeamSide.AWAY
        assert detail1.stats.possession_home == 58
        assert detail1.stats.xg_home == 1.84
        assert len(upstream_calls) == 2

        # 4. Cache hit on second detail request
        d2 = await client.get("/api/v1/live/matches/1035012")
        assert d2.status_code == 200
        assert LiveMatchDetail.model_validate(d2.json()).cached is True
        assert len(upstream_calls) == 2

        # 5. Simulate fresh cache expiry + upstream HTTP 429 -> serves stale cached payload
        cache._fresh.clear()
        rate_limit_next = True
        r_stale = await client.get("/api/v1/live/matches")
        assert r_stale.status_code == 200
        stale_feed = LiveFeedResponse.model_validate(r_stale.json())
        assert stale_feed.cached is True
        assert stale_feed.stale is True
        assert len(stale_feed.fixtures) == 1

        # 6. HTTP 429 with NO stale backup returns clean 429 error
        cache.clear()
        r_429 = await client.get("/api/v1/live/matches/1035012")
        assert r_429.status_code == 429
        assert secret_key not in r_429.text

        # 7. Populate cache once cleanly and verify WebSocket pushes cached snapshot + pong
        rate_limit_next = False
        warm = await client.get("/api/v1/live/matches/1035012")
        assert warm.status_code == 200

    try:
        _run_async(_scenario)

        with TestClient(app) as sync_client:
            with sync_client.websocket_connect("/api/v1/ws/live/1035012") as ws:
                snapshot = ws.receive_json()
                assert snapshot["fixture"]["external_match_id"] == "1035012"
                assert snapshot["cached"] is True
                assert snapshot["tracking_available"] is False
                ws.send_text("ping")
                pong = ws.receive_json()
                assert pong["type"] == "pong"
                assert pong["tracking_available"] is False
    finally:
        app.dependency_overrides.clear()
        asyncio.run(mock_http.aclose())


def test_live_tracking_adapter_abstract_contract() -> None:
    with pytest.raises(TypeError):
        LiveTrackingAdapter()  # type: ignore[abstract]


def test_learning_modules_and_quizzes_grounded_in_ifab_and_scenarios() -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        mod_resp = await client.get("/api/v1/learning/modules")
        assert mod_resp.status_code == 200
        mod_json = mod_resp.json()
        assert mod_json["total"] >= 4
        for mod in mod_json["modules"]:
            assert len(mod["law_ids"]) >= 1
            for lid in mod["law_ids"]:
                assert get_law(lid) is not None
            assert len(mod["laws"]) == len(mod["law_ids"])
            if mod["scenario_id"] is not None:
                assert mod["scenario_id"] in SCENARIOS_BY_ID

        quiz_resp = await client.get("/api/v1/learning/quizzes")
        assert quiz_resp.status_code == 200
        quiz_json = quiz_resp.json()
        assert 8 <= quiz_json["total"] <= 12
        covered_laws = set()
        linked_scenarios = set()
        for q in quiz_json["quizzes"]:
            assert 0 <= q["correct_index"] < len(q["options"])
            assert get_law(q["law_id"]) is not None
            covered_laws.add(q["law_id"])
            if q["linked_scenario_id"] is not None:
                assert q["linked_scenario_id"] in SCENARIOS_BY_ID
                linked_scenarios.add(q["linked_scenario_id"])

        assert {"LAW_11", "LAW_12", "LAW_13", "LAW_14"}.issubset(covered_laws)
        assert set(SCENARIOS_BY_ID.keys()).issubset(linked_scenarios)

    _run_async(_scenario)
