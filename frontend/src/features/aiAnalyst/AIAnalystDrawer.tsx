import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { frameBuffer } from "../../store/frameBuffer";
import { CameraPreset, usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore, type AIExchangeEntry } from "../../store/useUIStore";
import type { IFABCitation, SuggestedCameraPreset } from "../../types/ai";
import {
  DataSourceType,
  type IFABLaw,
  type MatchEvent,
} from "../../types/matchContract";
import { formatMatchClock } from "../arena/ScoreboardHUD";

function formatDataSourceLabel(source: DataSourceType | undefined): string {
  switch (source) {
    case DataSourceType.SIMULATED:
      return "SIMULATED ENGINE";
    case DataSourceType.HISTORICAL_RECONSTRUCTED:
      return "HISTORICAL";
    case DataSourceType.LIVE_EVENTS:
      return "LIVE EVENTS";
    default:
      return "STANDBY · NO MATCH";
  }
}

function formatLawChipTitle(citation: IFABCitation): string {
  const rawNum = String(citation.law_number ?? "").trim();
  const numPart = rawNum.toLowerCase().startsWith("law")
    ? rawNum
    : `Law ${rawNum}`;
  const cleanTitle = citation.title
    .replace(/^law\s+\d+\s*[-:•—]?\s*/i, "")
    .trim();
  return cleanTitle ? `${numPart} • ${cleanTitle}` : numPart;
}

function mapSuggestedCameraPreset(
  preset: SuggestedCameraPreset | null | undefined
): CameraPreset | null {
  switch (preset) {
    case "BROADCAST":
      return CameraPreset.BROADCAST;
    case "TACTICAL_TOP":
      return CameraPreset.TACTICAL_TOP;
    case "TOUCHLINE_VAR":
      return CameraPreset.TOUCHLINE_VAR;
    case "GOAL_END":
      return CameraPreset.GOAL_END;
    default:
      return null;
  }
}

function formatCameraPresetLabel(preset: SuggestedCameraPreset): string {
  switch (preset) {
    case "BROADCAST":
      return "Broadcast";
    case "TACTICAL_TOP":
      return "Tactical Top";
    case "TOUCHLINE_VAR":
      return "VAR Touchline";
    case "GOAL_END":
      return "Goal End";
  }
}

function formatEventChipLabel(event: MatchEvent, hz: number): string {
  const timeStr = formatMatchClock(event.tick / hz);
  const typeLabel = event.event_type.replace(/_/g, " ");
  return `${typeLabel} · ${timeStr} (T${event.tick})`;
}

function formatFriendlyError(
  status: number | undefined,
  message: string
): { title: string; detail: string } {
  if (status === 503) {
    return {
      title: "AI Analyst Unavailable (503)",
      detail:
        "The backend Gemini Analyst service is not configured or temporarily unreachable. Match playback, Rule Vision, and Tactical Vision continue to run normally.",
    };
  }
  if (status === 429) {
    return {
      title: "Rate Limit Reached (429)",
      detail:
        "Too many AI requests in a short window. Please wait a few moments before asking another question.",
    };
  }
  return {
    title: status ? `AI Analyst Error (${status})` : "AI Analyst Request Failed",
    detail: message,
  };
}

interface CitationChipProps {
  citation: IFABCitation;
  lawDetail?: IFABLaw;
}

function CitationChip({ citation, lawDetail }: CitationChipProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-lg border border-sky-400/25 bg-sky-500/8">
      <button
        type="button"
        aria-expanded={expanded}
        data-testid={`ai-law-chip-${citation.law_id}`}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-sky-200 transition-colors hover:text-white"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <BookOpen className="h-3 w-3 shrink-0 text-[#00A3FF]" />
          <span className="truncate">{formatLawChipTitle(citation)}</span>
        </span>
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        )}
      </button>

      {expanded ? (
        <div
          data-testid={`ai-law-criteria-${citation.law_id}`}
          className="space-y-1.5 border-t border-white/10 px-2.5 py-2 text-[11px] leading-relaxed text-zinc-300"
        >
          <p className="text-zinc-200">{citation.relevance}</p>
          {lawDetail ? (
            <>
              <p className="text-[10.5px] text-zinc-400">{lawDetail.summary}</p>
              {lawDetail.key_criteria.length > 0 ? (
                <ul className="space-y-1 text-[10.5px] text-zinc-300">
                  {lawDetail.key_criteria.slice(0, 4).map((criterion, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#00A3FF]" />
                      <span>{criterion}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {lawDetail.official_source_url?.startsWith("https://") ? (
                <a
                  href={lawDetail.official_source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="fv-telemetry inline-flex items-center gap-1 pt-0.5 text-[10px] text-[#7DD3FC] hover:text-white"
                >
                  <span>IFAB Source</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface ExchangeCardProps {
  entry: AIExchangeEntry;
  eventMap: Map<string, MatchEvent>;
  lawMap: Map<string, IFABLaw>;
  hz: number;
  onJumpToEvent: (
    eventId: string,
    suggestedPreset: SuggestedCameraPreset | null
  ) => Promise<void>;
  onApplyCameraPreset: (preset: SuggestedCameraPreset) => void;
}

function ExchangeCard({
  entry,
  eventMap,
  lawMap,
  hz,
  onJumpToEvent,
  onApplyCameraPreset,
}: ExchangeCardProps) {
  const { analysis, cached, model_name, data_source } = entry.response;
  const verifiedEvents = entry.response.analysis.referenced_event_ids
    .map((id) => eventMap.get(id))
    .filter((evt): evt is MatchEvent => Boolean(evt));

  return (
    <article
      data-testid="ai-exchange-card"
      className="space-y-2.5 rounded-xl border border-white/10 bg-[#0B0B0D]/90 p-3"
    >
      {/* Question prompt line */}
      <div className="border-b border-white/[0.07] pb-2">
        <span className="fv-telemetry text-[9.5px] uppercase text-zinc-500">
          Query
        </span>
        <p className="mt-0.5 text-[11.5px] font-medium text-zinc-200">
          {entry.question}
        </p>
      </div>

      {/* Grounding indicator pill */}
      <div className="flex flex-wrap items-center gap-1.5">
        {analysis.evidence_grounded ? (
          <span
            data-testid="ai-grounded-pill"
            className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] text-emerald-200"
          >
            <CheckCircle2 className="h-3 w-3 text-[#22C55E]" />
            <span>Evidence Grounded</span>
          </span>
        ) : (
          <span
            data-testid="ai-ungrounded-pill"
            className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200"
          >
            <AlertTriangle className="h-3 w-3 text-amber-400" />
            <span>Not enough match data to confirm</span>
          </span>
        )}

        {analysis.suggested_camera_preset ? (
          <button
            type="button"
            data-testid="ai-suggested-camera-btn"
            onClick={() =>
              onApplyCameraPreset(analysis.suggested_camera_preset!)
            }
            className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 transition-colors hover:border-[#00A3FF]/45 hover:text-white"
          >
            <Video className="h-2.5 w-2.5 text-[#00A3FF]" />
            <span>
              {formatCameraPresetLabel(analysis.suggested_camera_preset)} Cam
            </span>
          </button>
        ) : null}
      </div>

      {/* Headline & explanation */}
      <div className="space-y-1.5">
        <h3
          data-testid="ai-answer-headline"
          className="text-xs font-semibold leading-snug text-white"
        >
          {analysis.headline}
        </h3>
        <p
          data-testid="ai-answer-explanation"
          className="text-[11.5px] leading-relaxed text-zinc-300"
        >
          {analysis.explanation}
        </p>
      </div>

      {/* IFAB Law Citation Chips */}
      {analysis.ifab_citations.length > 0 ? (
        <div className="space-y-1.5 pt-0.5">
          <span className="fv-telemetry block text-[9.5px] uppercase text-zinc-400">
            IFAB Law Citations
          </span>
          <div className="space-y-1.5">
            {analysis.ifab_citations.map((citation) => (
              <CitationChip
                key={`${citation.law_id}-${citation.title}`}
                citation={citation}
                lawDetail={lawMap.get(citation.law_id)}
              />
            ))}
          </div>
        </div>
      ) : null}

      {/* Clickable Verified Event Chips */}
      {verifiedEvents.length > 0 ? (
        <div className="space-y-1.5 pt-0.5">
          <span className="fv-telemetry block text-[9.5px] uppercase text-zinc-400">
            Verified Match Events
          </span>
          <div className="flex flex-wrap gap-1.5">
            {verifiedEvents.map((evt) => (
              <button
                key={evt.event_id}
                type="button"
                data-testid={`ai-event-chip-${evt.event_id}`}
                onClick={() =>
                  void onJumpToEvent(
                    evt.event_id,
                    analysis.suggested_camera_preset
                  )
                }
                className={`fv-telemetry inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] transition-colors ${
                  evt.is_key_incident || evt.verdict
                    ? "border-amber-400/40 bg-amber-500/12 text-amber-100 hover:border-amber-300/70 hover:bg-amber-500/22"
                    : "border-[#00A3FF]/35 bg-[#00A3FF]/10 text-[#7DD3FC] hover:border-[#00A3FF]/60 hover:text-white"
                }`}
              >
                <Clock className="h-2.5 w-2.5 shrink-0" />
                <span>{formatEventChipLabel(evt, hz)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Subtle grounding & cache footer */}
      <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-2 text-[10px] text-zinc-500">
        <span className="fv-telemetry truncate">
          {model_name} · {data_source}
        </span>
        {cached ? (
          <span
            data-testid="ai-cached-badge"
            className="fv-telemetry rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] text-emerald-300"
          >
            Cached
          </span>
        ) : (
          <span className="fv-telemetry text-[9.5px] text-zinc-500">Live</span>
        )}
      </div>
    </article>
  );
}

export function AIAnalystDrawer() {
  const aiDrawerOpen = useUIStore((state) => state.aiDrawerOpen);
  const setAiDrawerOpen = useUIStore((state) => state.setAiDrawerOpen);
  const aiHistory = useUIStore((state) => state.aiHistory);
  const isAiLoading = useUIStore((state) => state.isAiLoading);
  const aiError = useUIStore((state) => state.aiError);
  const setAiError = useUIStore((state) => state.setAiError);
  const clearAiHistory = useUIStore((state) => state.clearAiHistory);
  const activeIncident = useUIStore((state) => state.activeIncident);

  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
  const activeMatchDetail = usePlaybackStore(
    (state) => state.activeMatchDetail
  );
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const rulesCatalog = usePlaybackStore((state) => state.rulesCatalog);
  const fetchRulesCatalog = usePlaybackStore(
    (state) => state.fetchRulesCatalog
  );
  const explainWithAI = usePlaybackStore((state) => state.explainWithAI);
  const inspectIncident = usePlaybackStore((state) => state.inspectIncident);
  const seekTo = usePlaybackStore((state) => state.seekTo);
  const setIsPlaying = usePlaybackStore((state) => state.setIsPlaying);
  const setCameraPreset = usePlaybackStore((state) => state.setCameraPreset);

  const [question, setQuestion] = useState("");
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (aiDrawerOpen && !rulesCatalog) {
      void fetchRulesCatalog();
    }
  }, [aiDrawerOpen, fetchRulesCatalog, rulesCatalog]);

  useEffect(() => {
    if (!aiDrawerOpen) return;
    const container = feedRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [aiDrawerOpen, aiHistory.length, isAiLoading]);

  const eventMap = useMemo(() => {
    const map = new Map<string, MatchEvent>();
    for (const evt of matchEvents) {
      map.set(evt.event_id, evt);
    }
    return map;
  }, [matchEvents]);

  const lawMap = useMemo(() => {
    const map = new Map<string, IFABLaw>();
    for (const law of rulesCatalog?.laws ?? []) {
      map.set(law.law_id, law);
    }
    for (const law of activeIncident?.ifab_laws ?? []) {
      if (!map.has(law.law_id)) {
        map.set(law.law_id, law);
      }
    }
    return map;
  }, [activeIncident, rulesCatalog]);

  const hz = Math.max(
    1,
    activeMatchDetail?.match.frame_rate_hz ?? frameBuffer.getFrameRateHz()
  );

  const quickPrompts = useMemo(() => {
    if (!activeMatchId) return [];
    if (activeIncident) {
      return [
        "Why was this decision given?",
        "Summarize the key tactical momentum and xG",
        "Which IFAB law governs the main incident?",
      ];
    }
    return [
      "Summarize the key tactical momentum and xG",
      "Which IFAB law governs the main incident?",
      "What happened in the decisive moments so far?",
    ];
  }, [activeIncident, activeMatchId]);

  if (!aiDrawerOpen) {
    return null;
  }

  const trimmedLength = question.trim().length;
  const canSubmit = Boolean(activeMatchId) && trimmedLength >= 3 && !isAiLoading;

  const submitQuestion = async (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 3 || isAiLoading) return;
    await explainWithAI(trimmed, {
      eventId: activeIncident?.event.event_id ?? null,
    });
  };

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    const pending = question;
    setQuestion("");
    await submitQuestion(pending);
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!canSubmit) return;
      const pending = question;
      setQuestion("");
      void submitQuestion(pending);
    }
  };

  const handleApplyCameraPreset = (preset: SuggestedCameraPreset) => {
    const mapped = mapSuggestedCameraPreset(preset);
    if (mapped) {
      setCameraPreset(mapped);
    }
  };

  const handleJumpToEvent = async (
    eventId: string,
    suggestedPreset: SuggestedCameraPreset | null
  ) => {
    const targetEvent = eventMap.get(eventId);
    if (!targetEvent || !activeMatchId) return;

    const isKeyRuleIncident = Boolean(
      targetEvent.is_key_incident || targetEvent.verdict
    );

    if (isKeyRuleIncident) {
      await inspectIncident(activeMatchId, targetEvent.event_id, {
        freezeAtKeyFrame: true,
      });
      if (suggestedPreset) {
        const mapped = mapSuggestedCameraPreset(suggestedPreset);
        if (mapped) {
          // Run after inspectIncident's focusOnIncident effect so the suggested camera wins cleanly.
          window.setTimeout(() => {
            setCameraPreset(mapped);
          }, 0);
        }
      }
      return;
    }

    setIsPlaying(false);
    seekTo(targetEvent.tick / hz);
    if (suggestedPreset) {
      const mapped = mapSuggestedCameraPreset(suggestedPreset);
      if (mapped) {
        setCameraPreset(mapped);
      }
    }
  };

  const formattedError = aiError
    ? formatFriendlyError(aiError.status, aiError.message)
    : null;

  return (
    <aside
      aria-label="AI Football Analyst Drawer"
      data-testid="ai-analyst-drawer"
      className="pointer-events-auto absolute right-3 top-16 z-20 flex max-h-[calc(100%-188px)] w-[364px] max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-2xl border border-white/14 bg-[#0E0E10]/92 shadow-[0_16px_44px_rgba(0,0,0,0.84)] backdrop-blur-xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] px-3.5 pb-2.5 pt-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#00A3FF]/35 bg-[#00A3FF]/15 text-[#00A3FF]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-semibold tracking-tight text-white">
              AI Football Analyst
            </h2>
            <p className="fv-telemetry truncate text-[10px] uppercase text-zinc-400">
              {activeMatchDetail
                ? `${activeMatchDetail.home_team.short_code} vs ${activeMatchDetail.away_team.short_code}`
                : "NO ACTIVE MATCH"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          {aiHistory.length > 0 ? (
            <button
              type="button"
              aria-label="Clear AI analysis history"
              data-testid="ai-clear-history-btn"
              onClick={clearAiHistory}
              className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : null}

          <button
            type="button"
            aria-label="Close AI Football Analyst drawer"
            data-testid="ai-drawer-close"
            onClick={() => setAiDrawerOpen(false)}
            className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Explicit Grounding Badge */}
      <div
        data-testid="ai-grounding-badge"
        className="flex flex-wrap items-center justify-between gap-1.5 border-b border-white/[0.07] bg-white/[0.02] px-3.5 py-2"
      >
        <span className="fv-telemetry inline-flex items-center gap-1 rounded border border-[#00A3FF]/30 bg-[#00A3FF]/10 px-1.5 py-0.5 text-[9.5px] font-medium text-[#7DD3FC]">
          {formatDataSourceLabel(activeMatchDetail?.data_source)}
        </span>
        <span className="fv-telemetry inline-flex items-center gap-1 text-[9.5px] text-zinc-300">
          <ShieldCheck className="h-3 w-3 text-[#22C55E]" />
          <span>Verified Match Data + IFAB Laws</span>
        </span>
      </div>

      {/* Scrollable Responses & Empty/Error States */}
      <div
        ref={feedRef}
        className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3"
      >
        {/* Active Incident Context Banner */}
        {activeIncident ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] text-amber-100">
            <span className="truncate">
              Focused Incident:{" "}
              <span className="font-semibold">
                {activeIncident.rule_verdict?.decision.replace(/_/g, " ") ??
                  activeIncident.event.event_type}
              </span>
            </span>
            <span className="fv-telemetry shrink-0 text-[9.5px] text-amber-300">
              T
              {activeIncident.rule_verdict?.freeze_tick ??
                activeIncident.event.tick}
            </span>
          </div>
        ) : null}

        {/* Quick Prompt Chips (only when match is loaded) */}
        {quickPrompts.length > 0 ? (
          <div className="space-y-1.5">
            <span className="fv-telemetry block text-[9.5px] uppercase text-zinc-500">
              Grounded Prompts
            </span>
            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((promptText, index) => (
                <button
                  key={promptText}
                  type="button"
                  disabled={isAiLoading}
                  data-testid={`ai-quick-prompt-${index}`}
                  onClick={() => void submitQuestion(promptText)}
                  className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-left text-[11px] text-zinc-200 transition-colors hover:border-[#00A3FF]/45 hover:bg-[#00A3FF]/10 hover:text-white disabled:opacity-50"
                >
                  {promptText}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-[11px] leading-relaxed text-zinc-400">
            Load a simulated match or Rule Vision scenario to ask questions
            grounded strictly in verified frame telemetry and IFAB Laws.
          </div>
        )}

        {/* Graceful API Error Card */}
        {formattedError ? (
          <div
            role="alert"
            data-testid="ai-error-banner"
            className="space-y-1 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[11px]"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-amber-200">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{formattedError.title}</span>
              </span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setAiError(null)}
                className="text-amber-300/80 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="leading-relaxed text-amber-100/85">
              {formattedError.detail}
            </p>
          </div>
        ) : null}

        {/* Analysis History */}
        {aiHistory.map((entry) => (
          <ExchangeCard
            key={entry.id}
            entry={entry}
            eventMap={eventMap}
            lawMap={lawMap}
            hz={hz}
            onJumpToEvent={handleJumpToEvent}
            onApplyCameraPreset={handleApplyCameraPreset}
          />
        ))}

        {/* Loading state */}
        {isAiLoading ? (
          <div
            data-testid="ai-loading-indicator"
            className="flex items-center gap-2 rounded-xl border border-[#00A3FF]/30 bg-[#00A3FF]/8 px-3 py-2.5 text-[11px] text-sky-100"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00A3FF]" />
            <span>Auditing evidence packet &amp; IFAB citations...</span>
          </div>
        ) : null}
      </div>

      {/* Prompt Composer */}
      <form
        onSubmit={(e) => void handleFormSubmit(e)}
        className="border-t border-white/[0.08] bg-[#0B0B0D]/95 p-3"
      >
        <div className="relative flex flex-col gap-2">
          <textarea
            rows={2}
            maxLength={500}
            value={question}
            disabled={!activeMatchId || isAiLoading}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={
              activeMatchId
                ? "Ask about offside margins, tactical xG, or IFAB laws..."
                : "Load a match to query the AI Analyst..."
            }
            data-testid="ai-question-input"
            aria-label="Ask AI Football Analyst"
            className="w-full resize-none rounded-lg border border-white/12 bg-[#050505] px-2.5 py-2 text-[11.5px] text-zinc-100 placeholder:text-zinc-500 focus:border-[#00A3FF]/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          />

          <div className="flex items-center justify-between gap-2">
            <span className="fv-telemetry text-[10px] text-zinc-500">
              {question.length > 0
                ? `${trimmedLength}/500 chars`
                : "Grounded read-only analysis"}
            </span>

            <button
              type="submit"
              disabled={!canSubmit}
              data-testid="ai-submit-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#00A3FF]/50 bg-[#00A3FF]/20 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-[#00A3FF]/30 disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/[0.04] disabled:text-zinc-500"
            >
              {isAiLoading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Send className="h-3 w-3 text-[#7DD3FC]" />
              )}
              <span>Ask Analyst</span>
            </button>
          </div>
        </div>
      </form>
    </aside>
  );
}
