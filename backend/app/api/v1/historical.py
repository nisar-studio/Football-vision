import json
import re

from fastapi import APIRouter, Depends, HTTPException, Response, status
import httpx
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.adapters.statsbomb_adapter import (
    CURATED_HISTORICAL_MATCHES,
    RECONSTRUCTION_NOTE,
    StatsBombAdapter,
)
from app.api.v1.matches import _to_match_summary, persist_umdc_bundle
from app.core.database import get_db
from app.models.match_models import Match
from app.schemas.match_contract import DataSourceType, MatchSummary

router = APIRouter(prefix="/historical", tags=["historical"])

_MATCH_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_CURATED_BY_KEY = {
    **{item.source_match_id: item for item in CURATED_HISTORICAL_MATCHES},
    **{item.slug: item for item in CURATED_HISTORICAL_MATCHES},
}


class _StrictHistoricalModel(BaseModel):
    """Strict request/response schema for Historical Match API endpoints."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        str_strip_whitespace=True,
    )


class StatsBombCatalogItem(_StrictHistoricalModel):
    """Catalog metadata entry for an importable Hudl StatsBomb Open Data match."""

    external_match_id: str
    title: str
    competition: str
    season: str
    match_date: str
    home_team: str
    away_team: str
    home_short_code: str
    away_short_code: str
    expected_home_score: int
    expected_away_score: int
    has_360: bool
    already_imported: bool
    imported_match_id: str | None = None
    provider: str
    description: str


class StatsBombCatalogResponse(_StrictHistoricalModel):
    """Curated list of importable public StatsBomb Open Data 360 matches."""

    provider: str
    attribution_required: bool = True
    attribution_note: str
    matches: list[StatsBombCatalogItem]
    total: int


class StatsBombImportRequest(_StrictHistoricalModel):
    """Request body accepted by POST /api/v1/historical/statsbomb/import."""

    external_match_id: str = Field(..., min_length=1, max_length=64)

    @field_validator("external_match_id")
    @classmethod
    def validate_external_match_id(cls, value: str) -> str:
        """Allow only clean StatsBomb match IDs or curated slugs (no path traversal)."""
        cleaned = value.strip()
        if not _MATCH_ID_PATTERN.fullmatch(cleaned):
            raise ValueError(
                "external_match_id must be 1-64 alphanumeric, underscore, or hyphen characters."
            )
        return cleaned


def get_statsbomb_adapter() -> StatsBombAdapter:
    """FastAPI dependency returning a StatsBomb Open Data adapter."""
    return StatsBombAdapter()


def resolve_imported_match_id(external_match_id: str) -> str:
    """Resolve deterministic UMDC match_id for idempotent historical imports."""
    descriptor = _CURATED_BY_KEY.get(external_match_id.strip())
    if descriptor is not None:
        return f"hist-{descriptor.slug}"
    return f"hist-sb-{external_match_id.strip()}"


@router.get("/statsbomb/catalog", response_model=StatsBombCatalogResponse)
async def get_statsbomb_catalog(
    db: AsyncSession = Depends(get_db),
    adapter: StatsBombAdapter = Depends(get_statsbomb_adapter),
) -> StatsBombCatalogResponse:
    """Return curated importable StatsBomb 360 matches annotated with local import state."""
    existing_rows = (
        await db.execute(
            select(Match.match_id).where(
                Match.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED.value
            )
        )
    ).scalars().all()
    imported_ids = set(existing_rows)

    catalog_items: list[StatsBombCatalogItem] = []
    for desc in adapter.list_available_matches():
        slug_id = f"hist-{desc.slug}"
        raw_id = f"hist-sb-{desc.source_match_id}"
        matched_id = (
            slug_id
            if slug_id in imported_ids
            else (raw_id if raw_id in imported_ids else None)
        )
        catalog_items.append(
            StatsBombCatalogItem(
                external_match_id=desc.source_match_id,
                title=desc.title,
                competition=desc.competition,
                season=desc.season,
                match_date=desc.kickoff_utc.date().isoformat(),
                home_team=desc.home_team,
                away_team=desc.away_team,
                home_short_code=desc.home_short_code,
                away_short_code=desc.away_short_code,
                expected_home_score=desc.expected_home_score,
                expected_away_score=desc.expected_away_score,
                has_360=desc.has_360_freeze_frames,
                already_imported=matched_id is not None,
                imported_match_id=matched_id,
                provider=desc.provider,
                description=desc.description,
            )
        )

    return StatsBombCatalogResponse(
        provider=adapter.provider_name,
        attribution_required=True,
        attribution_note=RECONSTRUCTION_NOTE,
        matches=catalog_items,
        total=len(catalog_items),
    )


@router.post("/statsbomb/import", response_model=MatchSummary)
async def import_statsbomb_match(
    payload: StatsBombImportRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    adapter: StatsBombAdapter = Depends(get_statsbomb_adapter),
) -> MatchSummary:
    """Fetch, normalize, and persist a StatsBomb historical match idempotently."""
    expected_match_id = resolve_imported_match_id(payload.external_match_id)

    existing_row = (
        await db.execute(
            select(Match).where(
                Match.match_id == expected_match_id,
                Match.data_source == DataSourceType.HISTORICAL_RECONSTRUCTED.value,
            )
        )
    ).scalar_one_or_none()

    if existing_row is not None:
        response.status_code = status.HTTP_200_OK
        return _to_match_summary(existing_row)

    try:
        match_payload, lineups, events, chunks = await adapter.load_match(
            payload.external_match_id
        )
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Timed out fetching StatsBomb Open Data for match "
                f"'{payload.external_match_id}' from upstream repository."
            ),
        ) from exc
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Upstream StatsBomb Open Data request failed with HTTP "
                f"{exc.response.status_code} for match '{payload.external_match_id}'."
            ),
        ) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Unable to reach StatsBomb Open Data repository for match "
                f"'{payload.external_match_id}'."
            ),
        ) from exc
    except (json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Received invalid StatsBomb payload while importing match "
                f"'{payload.external_match_id}': {exc}"
            ),
        ) from exc

    persisted_summary = await persist_umdc_bundle(
        db=db,
        summary=match_payload.summary,
        home_team_info=match_payload.home_team,
        away_team_info=match_payload.away_team,
        lineups=lineups,
        chunks=chunks,
        events=events,
        seed=None,
    )
    response.status_code = status.HTTP_201_CREATED
    return persisted_summary
