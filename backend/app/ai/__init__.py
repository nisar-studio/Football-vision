"""Grounded AI Tactical & Rule Analyst services and deterministic evidence builder."""

from app.ai.evidence_builder import (
    EvidenceBuildResult,
    EventNotFoundError,
    MatchNotFoundError,
    build_evidence_packet,
    compute_question_hash,
)

__all__ = [
    "EvidenceBuildResult",
    "EventNotFoundError",
    "MatchNotFoundError",
    "build_evidence_packet",
    "compute_question_hash",
]
