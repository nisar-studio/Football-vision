from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai import (
    AIServiceUnavailableError,
    AIUpstreamError,
    EventNotFoundError,
    MatchNotFoundError,
    build_evidence_packet,
    compute_question_hash,
    generate_grounded_explanation,
)
from app.core.config import settings
from app.core.database import get_db
from app.core.rate_limit import limiter
from app.models.match_models import AIExplanation, Match
from app.schemas.ai_schemas import (
    AIAnalystResponse,
    AIExplainAPIResponse,
    AIExplainRequest,
)
from app.schemas.match_contract import DataSourceType

router = APIRouter(prefix="/ai", tags=["ai-analyst"])


@router.post("/explain", response_model=AIExplainAPIResponse)
@limiter.limit(lambda: settings.ai_rate_limit)
async def explain_match_or_incident(
    request: Request,
    payload: AIExplainRequest,
    db: AsyncSession = Depends(get_db),
) -> AIExplainAPIResponse:
    """Explain a match phase or officiating incident strictly from verified UMDC evidence."""
    del request  # Consumed by slowapi rate-limiting decorator

    match_data_source = (
        await db.execute(
            select(Match.data_source).where(Match.match_id == payload.match_id)
        )
    ).scalar_one_or_none()
    if match_data_source is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{payload.match_id}' not found.",
        )

    question_hash = compute_question_hash(
        payload.question,
        event_id=payload.event_id,
        tick=payload.tick,
    )

    event_filter = (
        AIExplanation.event_id.is_(None)
        if payload.event_id is None
        else AIExplanation.event_id == payload.event_id
    )
    cached_row = (
        await db.execute(
            select(AIExplanation)
            .where(
                AIExplanation.match_id == payload.match_id,
                event_filter,
                AIExplanation.question_hash == question_hash,
            )
            .order_by(AIExplanation.created_at.desc(), AIExplanation.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    if cached_row is not None:
        cached_analysis = AIAnalystResponse.model_validate(cached_row.response_payload)
        return AIExplainAPIResponse(
            cached=True,
            model_name=cached_row.model_name,
            data_source=DataSourceType(match_data_source),
            analysis=cached_analysis,
        )

    try:
        evidence = await build_evidence_packet(
            db,
            match_id=payload.match_id,
            event_id=payload.event_id,
            tick=payload.tick,
        )
    except MatchNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except EventNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc

    try:
        analysis, used_model = await generate_grounded_explanation(
            question=payload.question,
            evidence=evidence,
        )
    except (AIServiceUnavailableError, AIUpstreamError) as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    audit_row = AIExplanation(
        match_id=payload.match_id,
        event_id=payload.event_id,
        question_hash=question_hash,
        question_text=payload.question,
        evidence_packet=evidence.evidence_packet,
        response_payload=analysis.model_dump(mode="json"),
        model_name=used_model,
    )
    db.add(audit_row)
    await db.commit()

    return AIExplainAPIResponse(
        cached=False,
        model_name=used_model,
        data_source=evidence.data_source,
        analysis=analysis,
    )
