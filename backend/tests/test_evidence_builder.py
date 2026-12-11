import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
import json
from typing import Any
import uuid

import httpx
from pydantic import ValidationError
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ai import (
    EventNotFoundError,
    MatchNotFoundError,
    build_evidence_packet,
    compute_question_hash,
)
from app.core.database import Base, create_async_engine_from_url, get_db
from app.main import app
from app.models.match_models import AIExplanation
from app.schemas.ai_schemas import (
    AIAnalystResponse,
    AIExplainAPIResponse,
    AIExplainRequest,
    IFABCitation,
)
from app.schemas.match_contract import DataSourceType


def _run_with_isolated_db(
    coro_fn: Callable[
        [httpx.AsyncClient, async_sessionmaker[AsyncSession]], Awaitable[Any]
    ],
) -> None:
    """Execute async DB + FastAPI test against an isolated in-memory SQLite DB."""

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
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://testserver",
            ) as client:
                await coro_fn(client, session_factory)
        finally:
            app.dependency_overrides.clear()
            await test_engine.dispose()

    asyncio.run(_runner())


def test_ai_schemas_validation_and_gemini_schema_compatibility() -> None:
    # Accepts UMDC prefixed IDs and UUID values cleanly
    req_umdc = AIExplainRequest(
        match_id="sim-42-120s-abc123",
        event_id="sim-42-120s-abc123-evt-0001",
        tick=42,
        question="   Why was   the attacker offside?   ",
    )
    assert req_umdc.match_id == "sim-42-120s-abc123"
    assert req_umdc.question == "Why was   the attacker offside?"

    uid = uuid.uuid4()
    req_uuid = AIExplainRequest(match_id=str(uid), question="Summarize tactical xG")
    assert req_uuid.match_id == str(uid)
    assert req_uuid.event_id is None

    # Rejects short/whitespace-only or oversized questions and unknown fields
    with pytest.raises(ValidationError):
        AIExplainRequest(match_id="sim-1", question="  hi  ")
    with pytest.raises(ValidationError):
        AIExplainRequest(match_id="sim-1", question="x" * 501)
    with pytest.raises(ValidationError):
        AIExplainRequest(
            match_id="sim-1",
            question="Valid prompt",
            unexpected_field=True,  # type: ignore[call-arg]
        )

    analysis = AIAnalystResponse(
        headline="Offside Confirmed (+35cm)",
        explanation="Attacker #9 was ahead of the second-last defender at pass release.",
        evidence_grounded=True,
        ifab_citations=[
            IFABCitation(
                law_id="LAW_11",
                law_number="Law 11",
                title="Offside",
                relevance="Assessed at the moment of teammate pass release.",
            )
        ],
        referenced_event_ids=["evt-1"],
        suggested_camera_preset="TOUCHLINE_VAR",
    )
    wrapped = AIExplainAPIResponse(
        cached=False,
        model_name="gemini-2.5-flash",
        data_source=DataSourceType.SIMULATED,
        analysis=analysis,
    )
    assert wrapped.analysis.suggested_camera_preset == "TOUCHLINE_VAR"
    assert wrapped.data_source == DataSourceType.SIMULATED

    # Ensure JSON Schema generates cleanly for LLM constrained decoding
    json_schema = AIAnalystResponse.model_json_schema()
    assert "properties" in json_schema
    assert "ifab_citations" in json_schema["properties"]


def test_question_hash_determinism_and_scope_isolation() -> None:
    h1 = compute_question_hash("  Why was   this OFFSIDE? ", event_id="evt-2")
    h2 = compute_question_hash("why was this offside?", event_id="evt-2")
    h3 = compute_question_hash("why was this offside?", event_id="evt-3")
    h4 = compute_question_hash("why was this offside?", event_id=None, tick=50)

    assert len(h1) == 64
    assert h1 == h2
    assert h1 != h3
    assert h1 != h4


def test_build_evidence_packet_for_offside_incident_and_cache_row() -> None:
    async def _scenario(
        client: httpx.AsyncClient,
        session_factory: async_sessionmaker[AsyncSession],
    ) -> None:
        scen_resp = await client.post("/api/v1/matches/scenarios/marginal_offside_trap")
        assert scen_resp.status_code == 201
        match_id = scen_resp.json()["match_id"]

        events_resp = await client.get(f"/api/v1/matches/{match_id}/events")
        assert events_resp.status_code == 200
        events = events_resp.json()["events"]
        offside_evt = next(ev for ev in events if ev["event_type"] == "OFFSIDE")

        async with session_factory() as session:
            res = await build_evidence_packet(
                session,
                match_id=match_id,
                event_id=offside_evt["event_id"],
            )

        pkt = res.evidence_packet
        assert res.match_id == match_id
        assert res.data_source == DataSourceType.SIMULATED
        assert pkt["match"]["data_source"] == "SIMULATED"
        assert len(pkt["lineup"]) == 22
        assert pkt["focus_scope"]["mode"] == "INCIDENT"

        # Exact Rule Verdict geometry/margins must appear in evidence_packet
        target = pkt["target_event"]
        assert target["event_id"] == offside_evt["event_id"]
        verdict = target["rule_verdict"]
        assert verdict["decision"] == "OFFSIDE"
        assert verdict["defender_line_x"] is not None
        assert verdict["attacker_x"] is not None
        assert verdict["attacker_x"] > verdict["defender_line_x"]
        assert verdict["margin_cm"] is not None and 25.0 <= verdict["margin_cm"] <= 45.0
        assert verdict["freeze_tick"] is not None

        # Surrounding events within +-50 ticks must include the pass release event
        surrounding_types = {ev["event_type"] for ev in pkt["surrounding_events"]}
        assert "PASS" in surrounding_types

        # LAW_11 must appear cleanly in both packet["ifab_laws"] and valid_law_ids
        law_ids = {law["law_id"] for law in pkt["ifab_laws"]}
        assert "LAW_11" in law_ids
        assert "LAW_11" in res.valid_law_ids
        assert offside_evt["event_id"] in res.valid_event_ids
        assert len(res.valid_event_ids) >= 2

        # Must remain compact (no bulky 21x14 heatmaps) and contain zero secrets / DB URLs
        serialized = json.dumps(pkt, separators=(",", ":"))
        lowered = serialized.lower()
        assert res.packet_bytes == len(serialized.encode("utf-8"))
        assert res.packet_bytes < 16_384
        for forbidden in ("sqlite", "postgresql", "database_url", "api_key", "secret"):
            assert forbidden not in lowered

        # Persist an AIExplanation cache/audit record and verify lookup
        q_hash = compute_question_hash(
            "Why was the striker flagged offside?",
            event_id=offside_evt["event_id"],
        )
        sample_resp = AIAnalystResponse(
            headline="Offside by +35.0 cm at Pass Release",
            explanation="Striker #9 was ahead of the second-last defender when #10 played the pass.",
            evidence_grounded=True,
            ifab_citations=[
                IFABCitation(
                    law_id="LAW_11",
                    law_number="11",
                    title="Offside",
                    relevance="Evaluated at moment teammate touches the ball.",
                )
            ],
            referenced_event_ids=[offside_evt["event_id"]],
            suggested_camera_preset="TOUCHLINE_VAR",
        )
        async with session_factory() as session:
            row = AIExplanation(
                match_id=match_id,
                event_id=offside_evt["event_id"],
                question_hash=q_hash,
                question_text="Why was the striker flagged offside?",
                evidence_packet=pkt,
                response_payload=sample_resp.model_dump(mode="json"),
                model_name="gemini-2.5-flash",
            )
            session.add(row)
            await session.commit()

            fetched = (
                await session.execute(
                    select(AIExplanation).where(
                        AIExplanation.match_id == match_id,
                        AIExplanation.event_id == offside_evt["event_id"],
                        AIExplanation.question_hash == q_hash,
                    )
                )
            ).scalar_one_or_none()
            assert fetched is not None
            assert fetched.model_name == "gemini-2.5-flash"

    _run_with_isolated_db(_scenario)


def test_build_evidence_packet_match_scope_and_not_found_errors() -> None:
    async def _scenario(
        client: httpx.AsyncClient,
        session_factory: async_sessionmaker[AsyncSession],
    ) -> None:
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 42, "duration_seconds": 60},
        )
        assert sim_resp.status_code == 201
        match_id = sim_resp.json()["match_id"]

        async with session_factory() as session:
            match_res = await build_evidence_packet(session, match_id=match_id, tick=200)
            pkt = match_res.evidence_packet
            assert pkt["focus_scope"]["mode"] == "MATCH"
            assert pkt["focus_scope"]["requested_tick"] == 200
            assert "analytics_summary" in pkt
            assert (
                pkt["analytics_summary"]["possession_home"]
                + pkt["analytics_summary"]["possession_away"]
                == pytest.approx(100.0)
            )
            assert "key_incidents" in pkt
            assert "recent_events" in pkt
            assert len(match_res.valid_law_ids) >= 1
            assert len(match_res.valid_event_ids) >= 1

            with pytest.raises(MatchNotFoundError):
                await build_evidence_packet(session, match_id="missing-match-id")

            with pytest.raises(EventNotFoundError):
                await build_evidence_packet(
                    session, match_id=match_id, event_id="missing-event-id"
                )

    _run_with_isolated_db(_scenario)
