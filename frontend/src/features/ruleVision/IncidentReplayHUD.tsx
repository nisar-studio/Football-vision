import {
  BookOpen,
  Camera,
  Eye,
  EyeOff,
  PauseCircle,
  Play,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { frameBuffer } from "../../store/frameBuffer";
import { CameraPreset, usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import { MatchEventType, type RuleVerdictDetail } from "../../types/matchContract";

function formatDecisionHeadline(rv: RuleVerdictDetail): string {
  if (rv.rule_code === "LAW_11_OFFSIDE") {
    const margin = rv.margin_cm ?? 0;
    const sign = margin >= 0 ? "+" : "";
    return rv.is_infringement
      ? `OFFSIDE — ${sign}${margin.toFixed(1)} cm`
      : `ONSIDE — ${sign}${margin.toFixed(1)} cm`;
  }

  const baseDecision = rv.decision.replace(/_/g, " ");
  const parts = [baseDecision];
  if (rv.sanction && rv.sanction !== "NONE") {
    parts.push(rv.sanction.replace(/_/g, " "));
  }
  const headline = parts.join(" • ");
  if (rv.key_metrics.is_dogso === true) {
    return `${headline} (DOGSO)`;
  }
  return headline;
}

function resolveBadgePalette(rv: RuleVerdictDetail): string {
  if (rv.sanction === "RED_CARD" || rv.decision === "OFFSIDE") {
    return "border-red-500/45 bg-red-500/15 text-red-200";
  }
  if (rv.sanction === "YELLOW_CARD") {
    return "border-amber-500/45 bg-amber-500/15 text-amber-200";
  }
  return "border-[#00A3FF]/45 bg-[#00A3FF]/15 text-[#7DD3FC]";
}

export function IncidentReplayHUD() {
  const activeIncident = useUIStore((state) => state.activeIncident);
  const setActiveIncident = useUIStore((state) => state.setActiveIncident);
  const showRuleOverlays = useUIStore((state) => state.showRuleOverlays);
  const toggleRuleOverlays = useUIStore((state) => state.toggleRuleOverlays);
  const setShowRuleOverlays = useUIStore((state) => state.setShowRuleOverlays);
  const isAiLoading = useUIStore((state) => state.isAiLoading);

  const activeMatchDetail = usePlaybackStore(
    (state) => state.activeMatchDetail
  );
  const seekTo = usePlaybackStore((state) => state.seekTo);
  const setIsPlaying = usePlaybackStore((state) => state.setIsPlaying);
  const setPlaybackSpeed = usePlaybackStore((state) => state.setPlaybackSpeed);
  const setCameraPreset = usePlaybackStore((state) => state.setCameraPreset);
  const explainWithAI = usePlaybackStore((state) => state.explainWithAI);

  if (!activeIncident) {
    return null;
  }

  const { event, rule_verdict: rv, ifab_laws: laws, replay_window: rw } =
    activeIncident;
  const hz = Math.max(
    1,
    activeMatchDetail?.match.frame_rate_hz ?? frameBuffer.getFrameRateHz()
  );

  const freezeTick = rv?.freeze_tick ?? rw.freeze_tick ?? event.tick;
  const isOffside =
    rv?.rule_code === "LAW_11_OFFSIDE" ||
    event.event_type === MatchEventType.OFFSIDE;

  const handleFreezeAtKeyFrame = () => {
    setShowRuleOverlays(true);
    setIsPlaying(false);
    seekTo(freezeTick / hz);
    setActiveIncident({ ...activeIncident });
  };

  const handleSlowMotionReplay = () => {
    setShowRuleOverlays(true);
    setPlaybackSpeed(0.25);
    seekTo(rw.start_tick / hz);
    setIsPlaying(true);
  };

  const handleExplainWithAI = () => {
    void explainWithAI("Why was this decision given?", {
      eventId: event.event_id,
      tick: freezeTick,
    });
  };

  const handleVarFocus = () => {
    setShowRuleOverlays(true);
    setActiveIncident({ ...activeIncident });
  };

  const proofRows: Array<{ label: string; value: string; accent?: string }> = [];
  if (rv) {
    if (isOffside) {
      proofRows.push({
        label: "Pass Release Tick",
        value: `#${freezeTick} (${(freezeTick / hz).toFixed(1)}s)`,
      });
      if (rv.defender_line_x != null) {
        proofRows.push({
          label: "Defender Line X",
          value: `${rv.defender_line_x.toFixed(2)} m`,
          accent: "text-[#00A3FF]",
        });
      }
      if (rv.attacker_x != null) {
        proofRows.push({
          label: "Attacker X",
          value: `${rv.attacker_x.toFixed(2)} m`,
          accent: rv.is_infringement ? "text-red-300" : "text-amber-300",
        });
      }
      if (rv.margin_cm != null) {
        proofRows.push({
          label: "Margin",
          value: `${rv.margin_cm >= 0 ? "+" : ""}${rv.margin_cm.toFixed(1)} cm`,
          accent: rv.is_infringement ? "text-red-300" : "text-[#22C55E]",
        });
      }
    } else {
      proofRows.push({
        label: "Contact Freeze Tick",
        value: `#${freezeTick} (${(freezeTick / hz).toFixed(1)}s)`,
      });
      if (rv.contact_x != null && rv.contact_z != null) {
        proofRows.push({
          label: "Contact Point (X, Z)",
          value: `(${rv.contact_x.toFixed(2)}m, ${rv.contact_z.toFixed(2)}m)`,
        });
      }
      if (rv.in_penalty_area != null) {
        proofRows.push({
          label: "Inside Penalty Box",
          value: rv.in_penalty_area ? "Yes (x >= 36.0m)" : "No (Outside 16.5m)",
          accent: rv.in_penalty_area ? "text-amber-300" : "text-[#7DD3FC]",
        });
      }
      if (typeof rv.key_metrics.ball_contact_first === "boolean") {
        proofRows.push({
          label: "Ball Contact First",
          value: rv.key_metrics.ball_contact_first ? "Yes" : "No",
        });
      } else if (typeof rv.key_metrics.arm_extension_deg === "number") {
        proofRows.push({
          label: "Arm Extension",
          value: `${Number(rv.key_metrics.arm_extension_deg).toFixed(0)} deg`,
          accent: "text-amber-300",
        });
      }
    }
  } else {
    proofRows.push({
      label: "Event Tick",
      value: `#${event.tick} (${event.match_clock_seconds.toFixed(1)}s)`,
    });
  }

  const headline = rv
    ? formatDecisionHeadline(rv)
    : `${event.event_type.replace(/_/g, " ")}`;

  return (
    <aside
      aria-label="Rule Vision Incident Replay HUD"
      data-testid="incident-replay-hud"
      className="pointer-events-auto absolute left-3 top-12 z-20 flex max-h-[calc(100%-172px)] w-[336px] max-w-[calc(100%-24px)] flex-col gap-2.5 overflow-y-auto rounded-2xl border border-white/14 bg-[#0D0D10]/92 p-3 shadow-[0_16px_44px_rgba(0,0,0,0.82)] backdrop-blur-xl"
    >
      {/* Header & Headline */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span className="fv-telemetry text-[10px] uppercase text-[#00A3FF]">
              Rule Vision Replay
            </span>
          </div>

          <button
            type="button"
            aria-label="Close incident inspector"
            data-testid="incident-close-btn"
            onClick={() => setActiveIncident(null)}
            className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div
          data-testid="incident-headline"
          className={`rounded-xl border px-3 py-2 text-xs font-bold tracking-tight ${
            rv ? resolveBadgePalette(rv) : "border-white/15 bg-white/10 text-white"
          }`}
        >
          {headline}
        </div>

        <p className="text-[11px] leading-relaxed text-zinc-300">
          {rv ? rv.explanation : event.description}
        </p>
      </div>

      {/* Deterministic Geometric Proof Table */}
      <div
        data-testid="incident-proof-rows"
        className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-[#050505]/80 p-2.5"
      >
        {proofRows.map((row) => (
          <div key={row.label} className="space-y-0.5">
            <p className="fv-telemetry text-[9px] uppercase text-zinc-500">
              {row.label}
            </p>
            <p
              className={`fv-telemetry text-[11px] font-semibold ${
                row.accent ?? "text-zinc-100"
              }`}
            >
              {row.value}
            </p>
          </div>
        ))}
      </div>

      {/* Action Controls: Freeze Key Frame + 0.25x Replay + Camera Angles */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid="incident-freeze-btn"
            onClick={handleFreezeAtKeyFrame}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#00A3FF]/50 bg-[#00A3FF]/20 px-2.5 py-2 text-[11px] font-semibold text-white transition-colors hover:bg-[#00A3FF]/30"
          >
            <PauseCircle className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span>Freeze at Key Frame</span>
          </button>

          <button
            type="button"
            data-testid="incident-replay-slow-btn"
            onClick={handleSlowMotionReplay}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#22C55E]/45 bg-[#22C55E]/15 px-2.5 py-2 text-[11px] font-semibold text-white transition-colors hover:bg-[#22C55E]/25"
          >
            <Play className="h-3.5 w-3.5 text-[#22C55E]" />
            <span>Replay 0.25x</span>
          </button>
        </div>

        <div
          data-testid="incident-angle-bar"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            data-testid="incident-angle-var"
            onClick={handleVarFocus}
            className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-zinc-200 hover:border-[#00A3FF]/45 hover:text-white"
          >
            <Camera className="h-3 w-3 text-[#00A3FF]" />
            <span>VAR Angle</span>
          </button>

          <button
            type="button"
            data-testid="incident-angle-broadcast"
            onClick={() => setCameraPreset(CameraPreset.BROADCAST)}
            className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] font-medium text-zinc-300 hover:border-white/25 hover:text-white"
          >
            Broadcast
          </button>

          <button
            type="button"
            data-testid="incident-angle-top"
            onClick={() => setCameraPreset(CameraPreset.TACTICAL_TOP)}
            className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] font-medium text-zinc-300 hover:border-white/25 hover:text-white"
          >
            Top-Down
          </button>

          <button
            type="button"
            aria-pressed={showRuleOverlays}
            data-testid="incident-toggle-overlay-btn"
            onClick={toggleRuleOverlays}
            className={`ml-auto inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
              showRuleOverlays
                ? "border-[#00A3FF]/40 bg-[#00A3FF]/15 text-[#7DD3FC]"
                : "border-white/10 bg-[#050505] text-zinc-400"
            }`}
          >
            {showRuleOverlays ? (
              <Eye className="h-3 w-3" />
            ) : (
              <EyeOff className="h-3 w-3" />
            )}
            <span>3D Overlay</span>
          </button>
        </div>
      </div>

      <button
        type="button"
        disabled={isAiLoading}
        data-testid="incident-explain-ai-btn"
        onClick={handleExplainWithAI}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-400/45 bg-sky-500/15 px-3 py-2 text-[11px] font-semibold text-sky-100 transition-colors hover:bg-sky-500/25 hover:text-white disabled:opacity-55"
      >
        <Sparkles className="h-3.5 w-3.5 text-[#00A3FF]" />
        <span>
          {isAiLoading
            ? "Opening AI Analyst..."
            : "Explain Decision with AI"}
        </span>
      </button>

      {/* Official IFAB Law Citation Cards */}
      {laws.length > 0 ? (
        <div data-testid="incident-ifab-citations" className="space-y-2">
          <div className="flex items-center gap-1.5 border-t border-white/[0.08] pt-2">
            <BookOpen className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
              IFAB Laws of the Game
            </span>
          </div>

          {laws.map((law) => (
            <div
              key={law.law_id}
              data-testid={`ifab-law-card-${law.law_id}`}
              className="rounded-xl border border-white/[0.08] bg-[#070709]/85 p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="fv-telemetry text-[10px] font-semibold uppercase text-[#7DD3FC]">
                  Law {law.law_number} · {law.title}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-snug text-zinc-300">
                {law.summary}
              </p>
              <ul className="mt-1.5 space-y-0.5 text-[10px] leading-snug text-zinc-400">
                {law.key_criteria.slice(0, 3).map((criterion) => (
                  <li key={criterion} className="flex gap-1.5">
                    <span className="text-[#00A3FF]">•</span>
                    <span>{criterion}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </aside>
  );
}
