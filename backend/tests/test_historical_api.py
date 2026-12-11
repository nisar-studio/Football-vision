import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
import json
from pathlib import Path
import tempfile
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

import app.models.match_models  # noqa: F401
from app.adapters.statsbomb_adapter import StatsBombAdapter
from app.ai import build_evidence_packet, gemini_analyst
from app.api.v1.historical import get_statsbomb_adapter
from app.core.config import settings
from app.core.database import Base, create_async_engine_from_url, get_db
from app.core.rate_limit import limiter
from app.main import app
from app.models.match_models import Match, MatchFrameChunk
from app.schemas.ai_schemas import AIExplainAPIResponse
from app.schemas.match_contract import (
    DataSourceType,
    MatchListResponse,
    MatchSummary,
)

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def _load_fixture_bundle() -> tuple[dict, list, list]:
    match_doc = json.loads(
        (FIXTURES_DIR / "sample_statsbomb_match.json").read_text(encoding="utf-8")
    )
    lineups = json.loads(
        (FIXTURES_DIR / "sample_statsbomb_lineups.json").read_text(encoding="utf-8")
    )
    three_sixty = json.loads(
        (FIXTURES_DIR / "sample_statsbomb_three_sixty.json").read_text(encoding="utf-8")
    )
    return match_doc, lineups, three_sixty


def _run_with_isolated_db(
    coro_fn: Callable[
        [httpx.AsyncClient, async_sessionmaker[AsyncSession], Path], Awaitable[Any]
    ],
    mock_transport_factory: Callable[[list[str]], httpx.AsyncBaseTransport],
) -> None:
    """Execute async historical API tests against an isolated in-memory SQLite DB."""

    async def _runner() -> None:
        limiter.reset()
        test_engine = create_async_engine_from_url("sqlite+aiosqlite:///:memory:")
        async with test_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        session_factory = async_sessionmaker(
            bind=test_engine,
            class_=AsyncSession,
            expire_on_commit=False,
        )

        fetch_log: list[str] = []
        cache_dir = Path(tempfile.mkdtemp(prefix="fv_hist_cache_"))
        mock_http = httpx.AsyncClient(transport=mock_transport_factory(fetch_log))

        async def _override_get_db() -> AsyncGenerator[AsyncSession, None]:
            async with session_factory() as session:
                yield session

        def _override_adapter() -> StatsBombAdapter:
            return StatsBombAdapter(cache_dir=cache_dir, http_client=mock_http)

        app.dependency_overrides[get_db] = _override_get_db
        app.dependency_overrides[get_statsbomb_adapter] = _override_adapter

        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as client:
                await coro_fn(client, session_factory, cache_dir)
        finally:
            app.dependency_overrides.clear()
            await mock_http.aclose()
            await test_engine.dispose()
            for p in sorted(cache_dir.rglob("*"), reverse=True):
                if p.is_file():
                    p.unlink(missing_ok=True)
                else:
                    p.rmdir()
            if cache_dir.exists():
                cache_dir.rmdir()

    asyncio.run(_runner())


def test_historical_catalog_import_idempotency_filter_analytics_and_ai(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    match_doc, lineups, three_sixty = _load_fixture_bundle()
    fetch_calls: list[str] = []

    def _make_transport(log: list[str]) -> httpx.MockTransport:
        def _handler(request: httpx.Request) -> httpx.Response:
            log.append(request.url.path)
            fetch_calls.append(request.url.path)
            if "/lineups/" in request.url.path:
                return httpx.Response(200, json=lineups)
            if "/events/" in request.url.path:
                return httpx.Response(200, json=match_doc["events"])
            if "/three-sixty/" in request.url.path:
                return httpx.Response(200, json=three_sixty)
            if "/matches/" in request.url.path:
                return httpx.Response(200, json=[{**match_doc["match"], "match_id": 3869685}])
            return httpx.Response(404, json={"detail": "not found"})

        return httpx.MockTransport(_handler)

    async def _scenario(
        client: httpx.AsyncClient,
        session_factory: async_sessionmaker[AsyncSession],
        _cache_dir: Path,
    ) -> None:
        # 1. Catalog initially shows all curated matches unimported
        cat_resp = await client.get("/api/v1/historical/statsbomb/catalog")
        assert cat_resp.status_code == 200
        cat_json = cat_resp.json()
        assert cat_json["total"] == 3
        first_item = cat_json["matches"][0]
        assert first_item["external_match_id"] == "3869685"
        assert first_item["has_360"] is True
        assert first_item["already_imported"] is False
        assert first_item["imported_match_id"] is None
        for required_key in (
            "external_match_id",
            "title",
            "competition",
            "season",
            "match_date",
            "home_team",
            "away_team",
            "has_360",
            "already_imported",
            "imported_match_id",
        ):
            assert required_key in first_item

        # 2. First import persists match, lineups, chunks, events, and analytics
        imp1 = await client.post(
            "/api/v1/historical/statsbomb/import",
            json={"external_match_id": "3869685"},
        )
        assert imp1.status_code == 201
        summary1 = MatchSummary.model_validate(imp1.json())
        assert summary1.match_id == "hist-wc2022_arg_fra"
        assert summary1.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
        assert summary1.home_score == 2
        assert summary1.away_score == 1
        assert len(fetch_calls) == 4  # lineups + events + 360 + match metadata

        # 3. Catalog now reflects already_imported=True and imported_match_id
        cat_after = await client.get("/api/v1/historical/statsbomb/catalog")
        assert cat_after.status_code == 200
        imported_entry = cat_after.json()["matches"][0]
        assert imported_entry["already_imported"] is True
        assert imported_entry["imported_match_id"] == summary1.match_id

        # 4. Second import is idempotent and performs zero extra upstream fetches or DB inserts
        calls_before_repeat = len(fetch_calls)
        imp2 = await client.post(
            "/api/v1/historical/statsbomb/import",
            json={"external_match_id": "3869685"},
        )
        assert imp2.status_code == 200
        summary2 = MatchSummary.model_validate(imp2.json())
        assert summary2 == summary1
        assert len(fetch_calls) == calls_before_repeat

        async with session_factory() as session:
            match_count = (
                await session.execute(select(func.count()).select_from(Match))
            ).scalar_one()
            chunk_count = (
                await session.execute(select(func.count()).select_from(MatchFrameChunk))
            ).scalar_one()
            assert match_count == 1
            assert chunk_count >= 1

        # 5. Also simulate a SIMULATED match and verify ?data_source= filtering
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 7, "duration_seconds": 20},
        )
        assert sim_resp.status_code == 201

        hist_list = MatchListResponse.model_validate(
            (
                await client.get(
                    "/api/v1/matches",
                    params={"data_source": "HISTORICAL_RECONSTRUCTED"},
                )
            ).json()
        )
        assert hist_list.total == 1
        assert hist_list.matches[0].match_id == summary1.match_id

        sim_list = MatchListResponse.model_validate(
            (
                await client.get(
                    "/api/v1/matches",
                    params={"data_source": "SIMULATED"},
                )
            ).json()
        )
        assert sim_list.total == 1
        assert sim_list.matches[0].data_source == DataSourceType.SIMULATED

        # 6. Precomputed analytics endpoint & frames/events endpoints work seamlessly
        analytics_resp = await client.get(f"/api/v1/matches/{summary1.match_id}/analytics")
        assert analytics_resp.status_code == 200
        analytics_json = analytics_resp.json()
        assert analytics_json["data_source"] == "HISTORICAL_RECONSTRUCTED"
        assert analytics_json["home_stats"]["goals"] == 2
        assert analytics_json["away_stats"]["goals"] == 1
        assert len(analytics_json["shot_map"]) == 4

        events_resp = await client.get(f"/api/v1/matches/{summary1.match_id}/events")
        assert events_resp.status_code == 200
        events_json = events_resp.json()
        assert events_json["total"] == 12
        goal_event_id = next(
            ev["event_id"] for ev in events_json["events"] if ev["event_type"] == "GOAL"
        )

        # 7. Evidence builder + POST /api/v1/ai/explain work on imported historical match
        async with session_factory() as session:
            evidence = await build_evidence_packet(
                session, match_id=summary1.match_id, event_id=goal_event_id
            )
            assert evidence.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
            assert goal_event_id in evidence.valid_event_ids
            assert evidence.evidence_packet["match"]["data_source"] == "HISTORICAL_RECONSTRUCTED"

        @dataclass
        class _StubInteraction:
            output_text: str

        class _StubInteractions:
            def create(self, **kwargs: Any) -> _StubInteraction:
                del kwargs
                return _StubInteraction(
                    output_text=json.dumps(
                        {
                            "headline": "Reconstructed Goal Summary",
                            "explanation": "Shot confirmed goal inside penalty zone.",
                            "evidence_grounded": True,
                            "ifab_citations": [
                                {
                                    "law_id": "LAW_10",
                                    "law_number": "10",
                                    "title": "Determining the Outcome of a Match",
                                    "relevance": "Valid goal counted cleanly.",
                                }
                            ],
                            "referenced_event_ids": [goal_event_id],
                            "suggested_camera_preset": "BROADCAST",
                        }
                    )
                )

        class _StubClient:
            def __init__(self, *, api_key: str) -> None:
                del api_key
                self.interactions = _StubInteractions()

        monkeypatch.setattr(settings, "gemini_api_key", "test-key")
        monkeypatch.setattr(gemini_analyst.genai, "Client", _StubClient)

        ai_resp = await client.post(
            "/api/v1/ai/explain",
            json={
                "match_id": summary1.match_id,
                "event_id": goal_event_id,
                "question": "Explain this historical goal event.",
            },
        )
        assert ai_resp.status_code == 200
        parsed_ai = AIExplainAPIResponse.model_validate(ai_resp.json())
        assert parsed_ai.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED
        assert parsed_ai.analysis.referenced_event_ids == [goal_event_id]

    _run_with_isolated_db(_scenario, _make_transport)


def test_historical_import_upstream_timeout_and_http_error_return_502() -> None:
    def _timeout_transport(_log: list[str]) -> httpx.MockTransport:
        def _handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("Simulated GitHub timeout", request=request)

        return httpx.MockTransport(_handler)

    async def _timeout_case(
        client: httpx.AsyncClient,
        _session_factory: async_sessionmaker[AsyncSession],
        _cache_dir: Path,
    ) -> None:
        resp = await client.post(
            "/api/v1/historical/statsbomb/import",
            json={"external_match_id": "3869685"},
        )
        assert resp.status_code == 502
        assert "timed out" in resp.json()["detail"].lower()

        bad_id = await client.post(
            "/api/v1/historical/statsbomb/import",
            json={"external_match_id": "../etc/passwd"},
        )
        assert bad_id.status_code == 422

    _run_with_isolated_db(_timeout_case, _timeout_transport)

    def _error_transport(_log: list[str]) -> httpx.MockTransport:
        def _handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(503, json={"message": "GitHub unavailable"})

        return httpx.MockTransport(_handler)

    async def _http_error_case(
        client: httpx.AsyncClient,
        _session_factory: async_sessionmaker[AsyncSession],
        _cache_dir: Path,
    ) -> None:
        resp = await client.post(
            "/api/v1/historical/statsbomb/import",
            json={"external_match_id": "3869685"},
        )
        assert resp.status_code == 502
        assert "503" in resp.json()["detail"]

    _run_with_isolated_db(_http_error_case, _error_transport)
