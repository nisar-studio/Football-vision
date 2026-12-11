import asyncio
import re

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
    status,
)

from app.adapters.live_provider import (
    LiveEventProvider,
    LiveFixtureNotFoundError,
    LiveNotConfiguredError,
    LiveRateLimitError,
    LiveUpstreamError,
    get_live_provider,
)
from app.schemas.live_schemas import LiveFeedResponse, LiveMatchDetail
from app.schemas.match_contract import DataSourceType

router = APIRouter(tags=["live"])

_EXTERNAL_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _validate_external_id(external_match_id: str) -> str:
    cleaned = external_match_id.strip()
    if not _EXTERNAL_ID_PATTERN.fullmatch(cleaned):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid external_match_id parameter.",
        )
    return cleaned


@router.get("/live/matches", response_model=LiveFeedResponse)
async def get_live_matches(
    provider: LiveEventProvider = Depends(get_live_provider),
) -> LiveFeedResponse:
    """Return cached live match scoreboard fixtures (or honest unconfigured response)."""
    try:
        return await provider.get_live_matches()
    except LiveRateLimitError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        ) from exc
    except LiveUpstreamError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc


@router.get("/live/matches/{external_match_id}", response_model=LiveMatchDetail)
async def get_live_match_detail(
    external_match_id: str,
    provider: LiveEventProvider = Depends(get_live_provider),
) -> LiveMatchDetail:
    """Return cached live score, events, and team stats for a single fixture."""
    clean_id = _validate_external_id(external_match_id)
    try:
        return await provider.get_live_match_detail(clean_id)
    except LiveNotConfiguredError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except LiveFixtureNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except LiveRateLimitError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        ) from exc
    except LiveUpstreamError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc


async def _build_ws_snapshot_payload(
    provider: LiveEventProvider, external_match_id: str
) -> dict:
    try:
        detail = await provider.get_live_match_detail(external_match_id)
        return detail.model_dump(mode="json")
    except LiveNotConfiguredError as exc:
        return {
            "configured": False,
            "data_source": DataSourceType.LIVE_EVENTS.value,
            "tracking_available": False,
            "provider": provider.provider_name,
            "notice": str(exc),
            "error": str(exc),
        }
    except (LiveFixtureNotFoundError, LiveRateLimitError, LiveUpstreamError) as exc:
        return {
            "configured": True,
            "data_source": DataSourceType.LIVE_EVENTS.value,
            "tracking_available": False,
            "provider": provider.provider_name,
            "notice": str(exc),
            "error": str(exc),
        }


@router.websocket("/ws/live/{external_match_id}")
async def stream_live_match_updates(
    websocket: WebSocket,
    external_match_id: str,
    provider: LiveEventProvider = Depends(get_live_provider),
) -> None:
    """Push cached live scoreboard & event snapshots at safe TTL intervals."""
    cleaned = external_match_id.strip()
    if not _EXTERNAL_ID_PATTERN.fullmatch(cleaned):
        await websocket.close(code=1008)
        return

    await websocket.accept()
    push_interval = max(15.0, float(provider.cache_ttl_seconds))

    try:
        initial_payload = await _build_ws_snapshot_payload(provider, cleaned)
        await websocket.send_json(initial_payload)

        while True:
            try:
                client_msg = await asyncio.wait_for(
                    websocket.receive_text(), timeout=push_interval
                )
            except TimeoutError:
                snapshot = await _build_ws_snapshot_payload(provider, cleaned)
                await websocket.send_json(snapshot)
                continue

            if client_msg.strip().lower() == "ping":
                await websocket.send_json(
                    {
                        "type": "pong",
                        "data_source": DataSourceType.LIVE_EVENTS.value,
                        "tracking_available": False,
                    }
                )
            else:
                snapshot = await _build_ws_snapshot_payload(provider, cleaned)
                await websocket.send_json(snapshot)
    except WebSocketDisconnect:
        return
