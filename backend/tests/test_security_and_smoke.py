import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

import app.models.match_models  # noqa: F401
from app.adapters.live_provider import (
    LiveEventProvider,
    _LiveTTLCache,
    get_live_provider,
)
from app.core.config import Settings
from app.core.database import Base, create_async_engine_from_url, get_db, normalize_async_database_url
from app.main import app
from app.schemas.live_schemas import LiveFeedResponse
from app.schemas.match_contract import DataSourceType, MatchSummary


def _run_with_isolated_db(
    coro_fn: Callable[[httpx.AsyncClient], Awaitable[Any]],
    *,
    raise_app_exceptions: bool = True,
) -> None:
    """Execute async smoke test against an isolated in-memory async SQLite database."""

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
            transport = httpx.ASGITransport(
                app=app,
                raise_app_exceptions=raise_app_exceptions,
            )
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as client:
                await coro_fn(client)
        finally:
            app.dependency_overrides.clear()
            await test_engine.dispose()

    asyncio.run(_runner())


def test_full_backend_lifecycle_smoke() -> None:
    async def _smoke(client: httpx.AsyncClient) -> None:
        unconfigured_provider = LiveEventProvider(
            provider="api_football",
            api_key="",
            cache_ttl_seconds=60,
            cache=_LiveTTLCache(),
        )
        app.dependency_overrides[get_live_provider] = lambda: unconfigured_provider

        # 1. Health probe with active DB check
        health = await client.get("/api/v1/health")
        assert health.status_code == 200
        assert health.json() == {
            "status": "ok",
            "service": "football-vision-api",
            "version": "0.1.0",
        }

        # 2. Simulate match
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 11, "duration_seconds": 30, "title": "Smoke Test Match"},
        )
        assert sim_resp.status_code == 201
        sim_match = MatchSummary.model_validate(sim_resp.json())
        assert sim_match.data_source == DataSourceType.SIMULATED

        # 3. Frame chunks & deterministic tactical analytics
        frames_resp = await client.get(
            f"/api/v1/matches/{sim_match.match_id}/frames?from_chunk=0&to_chunk=3"
        )
        assert frames_resp.status_code == 200
        assert frames_resp.json()["total_chunks"] >= 1

        analytics_resp = await client.get(f"/api/v1/matches/{sim_match.match_id}/analytics")
        assert analytics_resp.status_code == 200
        analytics_json = analytics_resp.json()
        assert analytics_json["match_id"] == sim_match.match_id
        assert round(analytics_json["possession_home"] + analytics_json["possession_away"], 1) == 100.0

        # 4. Run curated Rule Vision scenario & inspect incident + IFAB catalog
        scen_resp = await client.post("/api/v1/matches/scenarios/marginal_offside_trap")
        assert scen_resp.status_code == 201
        scen_match = MatchSummary.model_validate(scen_resp.json())

        events_resp = await client.get(f"/api/v1/matches/{scen_match.match_id}/events")
        assert events_resp.status_code == 200
        key_events = [e for e in events_resp.json()["events"] if e.get("is_key_incident")]
        assert len(key_events) >= 1

        inc_resp = await client.get(
            f"/api/v1/matches/{scen_match.match_id}/incidents/{key_events[0]['event_id']}"
        )
        assert inc_resp.status_code == 200
        inc_json = inc_resp.json()
        assert inc_json["rule_verdict"]["decision"] == "OFFSIDE"
        assert any(law["law_id"] == "LAW_11" for law in inc_json["ifab_laws"])

        rules_resp = await client.get("/api/v1/rules")
        assert rules_resp.status_code == 200
        assert len(rules_resp.json()["laws"]) >= 6
        assert len(rules_resp.json()["scenarios"]) == 4

        # 5. Learning Centre & honest unconfigured Live fallback
        mods_resp = await client.get("/api/v1/learning/modules")
        assert mods_resp.status_code == 200
        assert mods_resp.json()["total"] >= 5

        quiz_resp = await client.get("/api/v1/learning/quizzes")
        assert quiz_resp.status_code == 200
        assert quiz_resp.json()["total"] >= 8

        live_resp = await client.get("/api/v1/live/matches")
        assert live_resp.status_code == 200
        live_payload = LiveFeedResponse.model_validate(live_resp.json())
        assert live_payload.configured is False
        assert live_payload.fixtures == []
        assert live_payload.tracking_available is False

    _run_with_isolated_db(_smoke)


def test_health_db_failure_returns_503_without_leaking_dsn() -> None:
    class _BrokenSession:
        async def execute(self, *_args: Any, **_kwargs: Any) -> Any:
            raise RuntimeError(
                "could not connect to postgresql://admin:UltraSecretPass99@internal-db.host:5432/football_vision"
            )

    async def _run() -> None:
        async def _override_broken_db() -> AsyncGenerator[Any, None]:
            yield _BrokenSession()

        app.dependency_overrides[get_db] = _override_broken_db
        try:
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as client:
                resp = await client.get("/api/v1/health")
                assert resp.status_code == 503
                body_text = resp.text
                assert resp.json() == {"detail": "Database connectivity check failed."}
                assert "UltraSecretPass99" not in body_text
                assert "internal-db.host" not in body_text
                assert "postgresql://" not in body_text
                assert "Traceback" not in body_text
        finally:
            app.dependency_overrides.clear()

    asyncio.run(_run())


def test_error_responses_404_422_500_never_leak_secrets_or_tracebacks() -> None:
    async def _check(client: httpx.AsyncClient) -> None:
        # 404 cases
        r_missing_match = await client.get(
            "/api/v1/matches/00000000-0000-0000-0000-000000000000"
        )
        assert r_missing_match.status_code == 404
        assert "Traceback" not in r_missing_match.text
        assert ".py" not in r_missing_match.text

        r_missing_scenario = await client.post(
            "/api/v1/matches/scenarios/unknown_scenario_id"
        )
        assert r_missing_scenario.status_code == 404
        assert "Traceback" not in r_missing_scenario.text

        # 422 validation cases
        r_bad_sim = await client.post(
            "/api/v1/matches/simulate",
            json={"duration_seconds": -5},
        )
        assert r_bad_sim.status_code == 422
        assert "GEMINI_API_KEY" not in r_bad_sim.text
        assert "Traceback" not in r_bad_sim.text

        r_bad_ai = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": "00000000-0000-0000-0000-000000000000", "question": "a"},
        )
        assert r_bad_ai.status_code == 422
        assert "Traceback" not in r_bad_ai.text

        # 500 unhandled exception case containing simulated secrets
        class _ExplodingSession:
            async def execute(self, *_args: Any, **_kwargs: Any) -> Any:
                raise RuntimeError(
                    "boom GEMINI_API_KEY=AIzaFakeSecretToken999 API_FOOTBALL_KEY=deadbeef"
                )

        async def _override_exploding_db() -> AsyncGenerator[Any, None]:
            yield _ExplodingSession()

        app.dependency_overrides[get_db] = _override_exploding_db
        r_500 = await client.get("/api/v1/matches")
        assert r_500.status_code == 500
        assert r_500.json() == {"detail": "Internal server error."}
        assert "AIzaFakeSecretToken999" not in r_500.text
        assert "GEMINI_API_KEY" not in r_500.text
        assert "API_FOOTBALL_KEY" not in r_500.text
        assert "Traceback" not in r_500.text

    _run_with_isolated_db(_check, raise_app_exceptions=False)


def test_render_database_url_and_cors_normalization() -> None:
    norm_render, connect_args = normalize_async_database_url(
        "postgres://user:pass@pg.render.com:5432/football_vision?sslmode=require&channel_binding=require"
    )
    assert norm_render == "postgresql+asyncpg://user:pass@pg.render.com:5432/football_vision"
    assert connect_args == {"ssl": "require"}

    norm_plain, args_plain = normalize_async_database_url(
        "postgresql://user:pass@localhost:5432/football_vision"
    )
    assert norm_plain == "postgresql+asyncpg://user:pass@localhost:5432/football_vision"
    assert args_plain == {}

    cfg = Settings(
        _env_file=None,
        CORS_ORIGINS="https://football-vision.vercel.app/, http://localhost:5173/",
    )
    assert cfg.cors_origins == [
        "https://football-vision.vercel.app",
        "http://localhost:5173",
    ]
