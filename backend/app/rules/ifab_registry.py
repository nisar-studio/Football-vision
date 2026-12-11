from functools import lru_cache
import json
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

_DEFAULT_LAWS_PATH = Path(__file__).resolve().parents[2] / "data" / "ifab_laws.json"


class IfabLawEntry(BaseModel):
    """Structured representation of an official IFAB Law reference entry."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    law_id: str = Field(..., min_length=1)
    law_number: int = Field(..., ge=1, le=17)
    title: str = Field(..., min_length=1)
    summary: str = Field(..., min_length=1)
    key_criteria: list[str] = Field(..., min_length=1)
    official_source_url: str = Field(..., min_length=1)


class IfabLawsCatalog(BaseModel):
    """Versioned root container for curated IFAB Laws metadata."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    version: str = Field(..., min_length=1)
    governing_body: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    laws: list[IfabLawEntry] = Field(..., min_length=1)


@lru_cache(maxsize=1)
def _load_catalog() -> tuple[IfabLawsCatalog, dict[str, IfabLawEntry]]:
    """Read, validate, and index `backend/data/ifab_laws.json` once into memory."""
    raw = json.loads(_DEFAULT_LAWS_PATH.read_text(encoding="utf-8"))
    catalog = IfabLawsCatalog.model_validate(raw)
    ordered = sorted(catalog.laws, key=lambda entry: entry.law_number)
    by_id = {entry.law_id.upper(): entry for entry in ordered}
    return catalog, by_id


def get_law(law_id: str) -> IfabLawEntry | None:
    """Look up an IFAB Law entry by its canonical `law_id` (e.g., `LAW_11`)."""
    if not law_id:
        return None
    _, by_id = _load_catalog()
    return by_id.get(law_id.strip().upper())


def list_laws() -> list[IfabLawEntry]:
    """Return all curated IFAB Law entries ordered by official Law number."""
    _, by_id = _load_catalog()
    return list(by_id.values())


def get_catalog_version() -> str:
    """Return the curated IFAB reference catalog version string."""
    catalog, _ = _load_catalog()
    return catalog.version
