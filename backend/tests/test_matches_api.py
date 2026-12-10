import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

import app.models.match_models  # noqa: F401
from app.api.v1.matches import (
    MatchDetailResponse,
    MatchEventsResponse,
    MatchFramesResponse,
)
from app.core.database import Base, create_async_engine_from_url, get_db
from app.main import app
from app.schemas.match_contract import (
    DataSourceType,
    MatchListResponse,
    MatchSummary,
    TeamSide,
)


def _run_with_isolated_db(
    coro_fn: Callable[[httpx.AsyncClient], Awaitable[Any]],
) -> None:
    """Execute an async API test cleanly against an isolated in-memory SQLite DB."""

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
                await coro_fn(client)
        finally:
            app.dependency_overrides.clear()
            await test_engine.dispose()

    asyncio.run(_runner())


def test_simulate_list_detail_frames_and_events_flow() -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        # 1. Database starts empty
        initial_list = await client.get("/api/v1/matches")
        assert initial_list.status_code == 200
        assert initial_list.json() == {"matches": [], "total": 0}

        # 2. Simulate and persist a 30-second match (3 x 10s chunks = 300 ticks)
        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={
                "seed": 42,
                "duration_seconds": 30,
                "home_formation": "4-3-3",
                "away_formation": "4-2-3-1",
                "title": "Test Seed 42 Showcase",
            },
        )
        assert sim_resp.status_code == 201
        summary = MatchSummary.model_validate(sim_resp.json())
        assert summary.data_source == DataSourceType.SIMULATED
        assert summary.title == "Test Seed 42 Showcase"
        assert summary.duration_seconds == 30.0
        assert summary.frame_rate_hz == 10
        assert summary.total_frames == 300

        match_id = summary.match_id

        # 3. List persisted matches
        list_resp = await client.get("/api/v1/matches")
        assert list_resp.status_code == 200
        listed = MatchListResponse.model_validate(list_resp.json())
        assert listed.total == 1
        assert listed.matches[0].match_id == match_id
        assert listed.matches[0].data_source == DataSourceType.SIMULATED

        # 4. Fetch match detail + 22-player lineup
        detail_resp = await client.get(f"/api/v1/matches/{match_id}")
        assert detail_resp.status_code == 200
        detail = MatchDetailResponse.model_validate(detail_resp.json())
        assert detail.match.match_id == match_id
        assert detail.home_team.formation == "4-3-3"
        assert detail.away_team.formation == "4-2-3-1"
        assert detail.total_chunks == 3
        assert detail.ticks_per_chunk == 100
        assert detail.data_source == DataSourceType.SIMULATED
        assert len(detail.players) == 22
        home_players = [p for p in detail.players if p.team == TeamSide.HOME]
        away_players = [p for p in detail.players if p.team == TeamSide.AWAY]
        assert len(home_players) == 11
        assert len(away_players) == 11

        # 5. Fetch chunk range [0, 1] -> 2 chunks x 100 frames
        partial_frames_resp = await client.get(
            f"/api/v1/matches/{match_id}/frames",
            params={"from_chunk": 0, "to_chunk": 1},
        )
        assert partial_frames_resp.status_code == 200
        partial_frames = MatchFramesResponse.model_validate(partial_frames_resp.json())
        assert partial_frames.total_chunks == 3
        assert partial_frames.data_source == DataSourceType.SIMULATED
        assert [c.chunk_index for c in partial_frames.chunks] == [0, 1]
        assert partial_frames.chunks[0].frame_count == 100
        assert partial_frames.chunks[0].start_tick == 0
        assert partial_frames.chunks[0].end_tick == 99
        assert partial_frames.chunks[1].start_tick == 100
        assert partial_frames.chunks[1].end_tick == 199
        assert len(partial_frames.chunks[0].frames[0].players) == 22

        # 6. Fetch full default range [0, 12] -> all 300 ticks across 3 chunks
        all_frames_resp = await client.get(
            f"/api/v1/matches/{match_id}/frames",
            params={"from_chunk": 0, "to_chunk": 12},
        )
        assert all_frames_resp.status_code == 200
        all_frames = MatchFramesResponse.model_validate(all_frames_resp.json())
        collected_ticks = [
            frame.tick for chunk in all_frames.chunks for frame in chunk.frames
        ]
        assert collected_ticks == list(range(300))

        # 7. Fetch chronological events
        events_resp = await client.get(f"/api/v1/matches/{match_id}/events")
        assert events_resp.status_code == 200
        events_payload = MatchEventsResponse.model_validate(events_resp.json())
        assert events_payload.match_id == match_id
        assert events_payload.total == len(events_payload.events)
        assert events_payload.total >= 2
        assert events_payload.data_source == DataSourceType.SIMULATED
        ticks = [ev.tick for ev in events_payload.events]
        assert ticks == sorted(ticks)
        assert all(ev.data_source == DataSourceType.SIMULATED for ev in events_payload.events)

    _run_with_isolated_db(_scenario)


def test_simulate_validation_and_404_errors() -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        bad_formation = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 7, "duration_seconds": 20, "home_formation": "3-5-2"},
        )
        assert bad_formation.status_code == 422

        assert (await client.get("/api/v1/matches/does-not-exist")).status_code == 404
        assert (await client.get("/api/v1/matches/does-not-exist/frames")).status_code == 404
        assert (await client.get("/api/v1/matches/does-not-exist/events")).status_code == 404

        sim_resp = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 9, "duration_seconds": 10},
        )
        assert sim_resp.status_code == 201
        match_id = sim_resp.json()["match_id"]

        bad_range = await client.get(
            f"/api/v1/matches/{match_id}/frames",
            params={"from_chunk": 5, "to_chunk": 2},
        )
        assert bad_range.status_code == 422

    _run_with_isolated_db(_scenario)


def test_simulate_same_seed_twice_persists_distinct_records_with_identical_play() -> None:
    async def _scenario(client: httpx.AsyncClient) -> None:
        r1 = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 42, "duration_seconds": 20},
        )
        r2 = await client.post(
            "/api/v1/matches/simulate",
            json={"seed": 42, "duration_seconds": 20},
        )
        assert r1.status_code == 201
        assert r2.status_code == 201
        m1 = MatchSummary.model_validate(r1.json())
        m2 = MatchSummary.model_validate(r2.json())
        assert m1.match_id != m2.match_id
        assert (m1.home_score, m1.away_score) == (m2.home_score, m2.away_score)

        listed = MatchListResponse.model_validate((await client.get("/api/v1/matches")).json())
        assert listed.total == 2

        f1 = MatchFramesResponse.model_validate(
            (await client.get(f"/api/v1/matches/{m1.match_id}/frames")).json()
        )
        f2 = MatchFramesResponse.model_validate(
            (await client.get(f"/api/v1/matches/{m2.match_id}/frames")).json()
        )
        ball1 = [fr.ball.position.model_dump() for ch in f1.chunks for fr in ch.frames]
        ball2 = [fr.ball.position.model_dump() for ch in f2.chunks for fr in ch.frames]
        assert ball1 == ball2

    _run_with_isolated_db(_scenario)
