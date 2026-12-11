import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
import json
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai import gemini_analyst, validate_and_prune_citations
from app.core.config import Settings
from app.core.database import Base, create_async_engine_from_url, get_db
from app.core.rate_limit import limiter
from app.main import app
from app.models.match_models import AIExplanation
from app.schemas.ai_schemas import (
    AIAnalystResponse,
    AIExplainAPIResponse,
    IFABCitation,
)
from app.schemas.match_contract import DataSourceType


@dataclass
class _MockInteraction:
    output_text: str


class _MockInteractionsResource:
    def __init__(self, handler: Callable[..., _MockInteraction]) -> None:
        self._handler = handler
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> _MockInteraction:
        self.calls.append(kwargs)
        return self._handler(**kwargs)


class _MockGenAIClient:
    def __init__(
        self,
        handler: Callable[..., _MockInteraction],
        captured_keys: list[str],
        api_key: str,
    ) -> None:
        captured_keys.append(api_key)
        self.interactions = _MockInteractionsResource(handler)


def _run_with_isolated_db(
    coro_fn: Callable[
        [httpx.AsyncClient, async_sessionmaker[AsyncSession]], Awaitable[Any]
    ],
) -> None:
    """Execute an async AI API test against an isolated in-memory SQLite DB."""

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

        async def _override_get_db() -> AsyncGenerator[AsyncSession, None]:
            async with session_factory() as session:
                yield session

        app.dependency_overrides[get_db] = _override_get_db
        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as client:
                await coro_fn(client, session_factory)
        finally:
            app.dependency_overrides.clear()
            limiter.reset()
            await test_engine.dispose()

    asyncio.run(_runner())


def test_default_ai_settings_have_no_hardcoded_secret() -> None:
    fresh = Settings(_env_file=None)
    assert fresh.gemini_api_key == ""
    assert fresh.gemini_model == "gemini-4-hydrogen"
    assert fresh.ai_rate_limit == "15/minute"


def test_validate_and_prune_citations_strips_fabricated_ids() -> None:
    raw = AIAnalystResponse(
        headline="Law 11 Offside",
        explanation="Attacker was ahead of the second-last defender.",
        evidence_grounded=True,
        ifab_citations=[
            IFABCitation(
                law_id="law_11",
                law_number="11",
                title="Offside",
                relevance="Assessed at pass release.",
            ),
            IFABCitation(
                law_id="LAW_99",
                law_number="99",
                title="Invented Law",
                relevance="Should be stripped.",
            ),
            IFABCitation(
                law_id="LAW_11",
                law_number="11",
                title="Duplicate Law 11",
                relevance="Duplicates should collapse.",
            ),
        ],
        referenced_event_ids=["evt-real-1", "fake-uuid-999", "evt-real-1"],
        suggested_camera_preset="TOUCHLINE_VAR",
    )

    pruned = validate_and_prune_citations(
        raw,
        valid_event_ids={"evt-real-1"},
        valid_law_ids={"LAW_11"},
    )
    assert pruned.referenced_event_ids == ["evt-real-1"]
    assert len(pruned.ifab_citations) == 1
    assert pruned.ifab_citations[0].law_id == "LAW_11"


def test_ai_explain_prunes_hallucinations_and_caches_responses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured_keys: list[str] = []
    call_counter = {"count": 0}
    captured_requests: list[dict[str, Any]] = []

    async def _scenario(
        client: httpx.AsyncClient,
        session_factory: async_sessionmaker[AsyncSession],
    ) -> None:
        scen_resp = await client.post("/api/v1/matches/scenarios/marginal_offside_trap")
        assert scen_resp.status_code == 201
        match_id = scen_resp.json()["match_id"]

        events_resp = await client.get(f"/api/v1/matches/{match_id}/events")
        events = events_resp.json()["events"]
        offside_evt = next(ev for ev in events if ev["event_type"] == "OFFSIDE")
        valid_eid = offside_evt["event_id"]

        def _fake_create(**kwargs: Any) -> _MockInteraction:
            call_counter["count"] += 1
            captured_requests.append(kwargs)
            payload = {
                "headline": "Offside Infringement at Pass Release",
                "explanation": "Striker #9 stood ahead of the second-last defender at pass release.",
                "evidence_grounded": True,
                "ifab_citations": [
                    {
                        "law_id": "LAW_11",
                        "law_number": "11",
                        "title": "Offside",
                        "relevance": "Offside position is judged when the teammate touches the ball.",
                    },
                    {
                        "law_id": "LAW_99",
                        "law_number": "99",
                        "title": "Fabricated Rule",
                        "relevance": "Must be pruned deterministically.",
                    },
                ],
                "referenced_event_ids": [valid_eid, "fake-uuid-999"],
                "suggested_camera_preset": "TOUCHLINE_VAR",
            }
            return _MockInteraction(output_text=json.dumps(payload))

        def _fake_client(*, api_key: str) -> _MockGenAIClient:
            return _MockGenAIClient(_fake_create, captured_keys, api_key)

        monkeypatch.setattr(gemini_analyst.settings, "gemini_api_key", "unit-test-gemini-key")
        monkeypatch.setattr(gemini_analyst.settings, "gemini_model", "gemini-4-hydrogen")
        monkeypatch.setattr(gemini_analyst.genai, "Client", _fake_client)

        # 1. First request invokes Gemini once, strips fabricated IDs, caches in DB
        resp1 = await client.post(
            "/api/v1/ai/explain",
            json={
                "match_id": match_id,
                "event_id": valid_eid,
                "question": "Why was this goal-scoring run flagged offside?",
            },
        )
        assert resp1.status_code == 200
        parsed1 = AIExplainAPIResponse.model_validate(resp1.json())
        assert parsed1.cached is False
        assert parsed1.model_name == "gemini-4-hydrogen"
        assert parsed1.data_source == DataSourceType.SIMULATED
        assert parsed1.analysis.evidence_grounded is True
        assert parsed1.analysis.referenced_event_ids == [valid_eid]
        assert "fake-uuid-999" not in parsed1.analysis.referenced_event_ids
        assert [c.law_id for c in parsed1.analysis.ifab_citations] == ["LAW_11"]
        assert call_counter["count"] == 1
        assert captured_keys == ["unit-test-gemini-key"]
        assert captured_requests[0]["model"] == "gemini-4-hydrogen"
        assert captured_requests[0]["generation_config"] == {
            "temperature": 0.2,
            "thinking_level": "low",
            "max_output_tokens": 2048,
        }
        assert captured_requests[0]["response_format"]["mime_type"] == "application/json"

        # 2. Second identical (even casing/spacing variant) request hits DB cache cleanly
        resp2 = await client.post(
            "/api/v1/ai/explain",
            json={
                "match_id": match_id,
                "event_id": valid_eid,
                "question": "  why WAS this   goal-scoring run flagged offside? ",
            },
        )
        assert resp2.status_code == 200
        parsed2 = AIExplainAPIResponse.model_validate(resp2.json())
        assert parsed2.cached is True
        assert parsed2.analysis == parsed1.analysis
        assert call_counter["count"] == 1  # No extra Gemini call

        # Verify audit record in ai_explanations table stores pruned response
        async with session_factory() as session:
            rows = (await session.execute(select(AIExplanation))).scalars().all()
            assert len(rows) == 1
            assert rows[0].response_payload["referenced_event_ids"] == [valid_eid]
            assert [c["law_id"] for c in rows[0].response_payload["ifab_citations"]] == [
                "LAW_11"
            ]

    _run_with_isolated_db(_scenario)


def test_ai_explain_missing_key_and_upstream_error_return_clean_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _scenario(
        client: httpx.AsyncClient,
        _: async_sessionmaker[AsyncSession],
    ) -> None:
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 42, "duration_seconds": 20},
        )
        assert sim_resp.status_code == 201
        match_id = sim_resp.json()["match_id"]

        # Missing API key -> HTTP 503 with zero secret/trace leakage
        monkeypatch.setattr(gemini_analyst.settings, "gemini_api_key", "")
        missing_resp = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": match_id, "question": "Summarize the match possession."},
        )
        assert missing_resp.status_code == 503
        detail = missing_resp.json()["detail"]
        assert "not configured" in detail.lower()
        assert "traceback" not in detail.lower()

        # Upstream error -> HTTP 503 without exposing fake secret key in response
        secret_sentinel = "super-secret-gemini-token-xyz"

        class _FailingClient:
            def __init__(self, *, api_key: str) -> None:
                del api_key
                self.interactions = self

            def create(self, **kwargs: Any) -> Any:
                raise RuntimeError(f"Connection failed with key={secret_sentinel}")

        monkeypatch.setattr(gemini_analyst.settings, "gemini_api_key", secret_sentinel)
        monkeypatch.setattr(gemini_analyst.genai, "Client", _FailingClient)
        err_resp = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": match_id, "question": "Summarize the match possession."},
        )
        assert err_resp.status_code == 503
        assert secret_sentinel not in err_resp.text

    _run_with_isolated_db(_scenario)


def test_ai_explain_validation_422_and_not_found_404_and_rate_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _scenario(
        client: httpx.AsyncClient,
        _: async_sessionmaker[AsyncSession],
    ) -> None:
        # > 500 characters rejected cleanly with 422
        too_long = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": "sim-1", "question": "q" * 501},
        )
        assert too_long.status_code == 422

        # Too short / whitespace rejected cleanly with 422
        too_short = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": "sim-1", "question": "  a  "},
        )
        assert too_short.status_code == 422

        # Unknown match_id returns 404
        not_found = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": "non-existent-match", "question": "Summarize the match."},
        )
        assert not_found.status_code == 404

        # Verify slowapi rate limit enforces configurable threshold
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 7, "duration_seconds": 20},
        )
        assert sim_resp.status_code == 201
        match_id = sim_resp.json()["match_id"]

        monkeypatch.setattr(gemini_analyst.settings, "ai_rate_limit", "2/minute")
        monkeypatch.setattr(gemini_analyst.settings, "gemini_api_key", "")
        r1 = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": match_id, "question": "Question one"},
        )
        r2 = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": match_id, "question": "Question two"},
        )
        r3 = await client.post(
            "/api/v1/ai/explain",
            json={"match_id": match_id, "question": "Question three"},
        )
        assert r1.status_code == 503
        assert r2.status_code == 503
        assert r3.status_code == 429

    _run_with_isolated_db(_scenario)
