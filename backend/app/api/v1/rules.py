from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from app.engine.scenarios import RULE_VISION_SCENARIOS
from app.rules.ifab_registry import IfabLawEntry, get_catalog_version, list_laws

router = APIRouter(prefix="/rules", tags=["rules"])


class _StrictRulesModel(BaseModel):
    """Strict response model rejecting unmodeled fields."""

    model_config = ConfigDict(extra="forbid")


class ScenarioDescriptorResponse(_StrictRulesModel):
    """Metadata describing an executable deterministic Rule Vision scenario."""

    id: str
    title: str
    law_ids: list[str]
    description: str
    duration_seconds: int = Field(..., ge=1)


class RulesCatalogResponse(_StrictRulesModel):
    """Combined IFAB Laws registry and curated Rule Vision scenario catalog."""

    version: str
    laws: list[IfabLawEntry]
    scenarios: list[ScenarioDescriptorResponse]


@router.get("", response_model=RulesCatalogResponse)
async def get_rules_catalog() -> RulesCatalogResponse:
    """Return the versioned IFAB Laws registry and curated Rule Vision scenarios."""
    return RulesCatalogResponse(
        version=get_catalog_version(),
        laws=list_laws(),
        scenarios=[
            ScenarioDescriptorResponse(
                id=s.id,
                title=s.title,
                law_ids=list(s.law_ids),
                description=s.description,
                duration_seconds=s.duration_seconds,
            )
            for s in RULE_VISION_SCENARIOS
        ],
    )
