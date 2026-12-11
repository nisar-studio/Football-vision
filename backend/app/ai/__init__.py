"""Grounded AI Tactical & Rule Analyst services and deterministic evidence builder."""

from app.ai.evidence_builder import (
    EvidenceBuildResult,
    EventNotFoundError,
    MatchNotFoundError,
    build_evidence_packet,
    compute_question_hash,
)
from app.ai.gemini_analyst import (
    AIServiceUnavailableError,
    AIUpstreamError,
    generate_grounded_explanation,
    validate_and_prune_citations,
)

__all__ = [
    "AIServiceUnavailableError",
    "AIUpstreamError",
    "EvidenceBuildResult",
    "EventNotFoundError",
    "MatchNotFoundError",
    "build_evidence_packet",
    "compute_question_hash",
    "generate_grounded_explanation",
    "validate_and_prune_citations",
]
