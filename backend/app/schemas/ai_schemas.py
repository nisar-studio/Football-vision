from typing import Literal
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.match_contract import DataSourceType

SuggestedCameraPreset = Literal[
    "BROADCAST",
    "TACTICAL_TOP",
    "TOUCHLINE_VAR",
    "GOAL_END",
]


def _coerce_id_str(value: object) -> object:
    """Normalize UUID instances or stripped strings for UMDC/UUID match and event IDs."""
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, str):
        stripped = value.strip()
        return stripped if stripped else None
    return value


class AIExplainRequest(BaseModel):
    """Request contract for POST /api/v1/ai/explain."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        str_strip_whitespace=True,
    )

    match_id: str = Field(..., min_length=1, max_length=96)
    event_id: str | None = Field(default=None, min_length=1, max_length=96)
    tick: int | None = Field(default=None, ge=0)
    question: str = Field(..., min_length=3, max_length=500)

    @field_validator("match_id", mode="before")
    @classmethod
    def coerce_match_id(cls, value: object) -> object:
        """Accept both canonical UMDC match IDs and UUID values cleanly."""
        if value is None:
            return value
        return _coerce_id_str(value) or ""

    @field_validator("event_id", mode="before")
    @classmethod
    def coerce_event_id(cls, value: object) -> object:
        """Accept optional canonical UMDC event IDs or UUID values."""
        if value is None:
            return None
        return _coerce_id_str(value)

    @field_validator("question")
    @classmethod
    def validate_question_non_blank(cls, value: str) -> str:
        """Reject whitespace-only or trivially short prompts after stripping."""
        normalized = value.strip()
        if len(normalized) < 3:
            raise ValueError("Question must be at least 3 non-whitespace characters.")
        if len(normalized) > 500:
            raise ValueError("Question must not exceed 500 characters.")
        return normalized


class IFABCitation(BaseModel):
    """Structured IFAB Law citation emitted by the grounded AI analyst."""

    law_id: str
    law_number: str
    title: str
    relevance: str


class AIAnalystResponse(BaseModel):
    """Flat structured LLM output contract compatible with Gemini JSON Schema mode."""

    headline: str
    explanation: str
    evidence_grounded: bool
    ifab_citations: list[IFABCitation]
    referenced_event_ids: list[str]
    suggested_camera_preset: SuggestedCameraPreset | None = None


class AIExplainAPIResponse(BaseModel):
    """Public FastAPI response wrapper adding provenance and cache metadata."""

    model_config = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
        str_strip_whitespace=True,
    )

    cached: bool
    model_name: str = Field(..., min_length=1)
    data_source: DataSourceType
    analysis: AIAnalystResponse
