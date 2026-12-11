from functools import lru_cache
import json
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.engine.scenarios import SCENARIOS_BY_ID
from app.rules.ifab_registry import IfabLawEntry, get_law

_DEFAULT_QUIZZES_PATH = (
    Path(__file__).resolve().parents[3] / "data" / "ifab_quizzes.json"
)

router = APIRouter(prefix="/learning", tags=["learning"])


class _StrictLearningModel(BaseModel):
    """Strict response model validating IFAB learning guides & quizzes."""

    model_config = ConfigDict(extra="forbid")


class RawLearningModule(_StrictLearningModel):
    """Module definition stored inside backend/data/ifab_quizzes.json."""

    module_id: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    law_ids: list[str] = Field(..., min_length=1)
    scenario_id: str | None = None
    summary: str = Field(..., min_length=1)
    key_takeaways: list[str] = Field(..., min_length=1)
    pitch_landmark: str = Field(..., min_length=1)
    key_criteria_focus: str | None = None

    @model_validator(mode="after")
    def validate_references(self) -> "RawLearningModule":
        for lid in self.law_ids:
            if get_law(lid) is None:
                raise ValueError(f"Unknown IFAB law_id in learning module: {lid}")
        if self.scenario_id is not None and self.scenario_id not in SCENARIOS_BY_ID:
            raise ValueError(
                f"Unknown scenario_id in learning module: {self.scenario_id}"
            )
        return self


class LearningQuizQuestion(_StrictLearningModel):
    """Referee decision quiz question grounded in official IFAB Laws."""

    id: str = Field(..., min_length=1)
    question: str = Field(..., min_length=1)
    options: list[str] = Field(..., min_length=2, max_length=6)
    correct_index: int = Field(..., ge=0)
    explanation: str = Field(..., min_length=1)
    law_id: str = Field(..., min_length=1)
    linked_scenario_id: str | None = None

    @model_validator(mode="after")
    def validate_question_integrity(self) -> "LearningQuizQuestion":
        if self.correct_index >= len(self.options):
            raise ValueError(
                f"Quiz '{self.id}' correct_index {self.correct_index} out of bounds."
            )
        if get_law(self.law_id) is None:
            raise ValueError(f"Quiz '{self.id}' references unknown law_id '{self.law_id}'.")
        if (
            self.linked_scenario_id is not None
            and self.linked_scenario_id not in SCENARIOS_BY_ID
        ):
            raise ValueError(
                f"Quiz '{self.id}' references unknown scenario_id '{self.linked_scenario_id}'."
            )
        return self


class _RawQuizzesCatalog(_StrictLearningModel):
    version: str = Field(..., min_length=1)
    modules: list[RawLearningModule] = Field(..., min_length=1)
    quizzes: list[LearningQuizQuestion] = Field(..., min_length=8)


class LearningModuleResponse(_StrictLearningModel):
    """Hydrated interactive learning guide with live IFAB law records & 3D scenario metadata."""

    module_id: str
    title: str
    law_ids: list[str]
    laws: list[IfabLawEntry]
    scenario_id: str | None = None
    scenario_title: str | None = None
    summary: str
    key_takeaways: list[str]
    pitch_landmark: str


class LearningModulesResponse(_StrictLearningModel):
    """Catalog of IFAB referee learning modules."""

    version: str
    modules: list[LearningModuleResponse]
    total: int


class LearningQuizzesResponse(_StrictLearningModel):
    """Catalog of IFAB referee decision quiz questions."""

    version: str
    quizzes: list[LearningQuizQuestion]
    total: int


@lru_cache(maxsize=1)
def _load_learning_catalog() -> _RawQuizzesCatalog:
    raw = json.loads(_DEFAULT_QUIZZES_PATH.read_text(encoding="utf-8"))
    return _RawQuizzesCatalog.model_validate(raw)


@router.get("/modules", response_model=LearningModulesResponse)
async def get_learning_modules() -> LearningModulesResponse:
    """Return structured IFAB learning modules linked directly to laws and 3D scenarios."""
    catalog = _load_learning_catalog()
    hydrated: list[LearningModuleResponse] = []
    for mod in catalog.modules:
        laws = [law for lid in mod.law_ids if (law := get_law(lid)) is not None]
        scenario = SCENARIOS_BY_ID.get(mod.scenario_id) if mod.scenario_id else None
        hydrated.append(
            LearningModuleResponse(
                module_id=mod.module_id,
                title=mod.title,
                law_ids=mod.law_ids,
                laws=laws,
                scenario_id=mod.scenario_id,
                scenario_title=scenario.title if scenario else None,
                summary=mod.summary,
                key_takeaways=mod.key_takeaways,
                pitch_landmark=mod.pitch_landmark,
            )
        )
    return LearningModulesResponse(
        version=catalog.version,
        modules=hydrated,
        total=len(hydrated),
    )


@router.get("/quizzes", response_model=LearningQuizzesResponse)
async def get_learning_quizzes() -> LearningQuizzesResponse:
    """Return IFAB referee decision quizzes grounded strictly in official Laws."""
    catalog = _load_learning_catalog()
    return LearningQuizzesResponse(
        version=catalog.version,
        quizzes=list(catalog.quizzes),
        total=len(catalog.quizzes),
    )
