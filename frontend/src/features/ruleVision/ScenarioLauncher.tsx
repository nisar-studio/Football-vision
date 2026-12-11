import { useEffect, useRef, useState } from "react";
import { ChevronDown, Loader2, Play, Scale, ShieldCheck } from "lucide-react";
import { usePlaybackStore } from "../../store/usePlaybackStore";

export function ScenarioLauncher() {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const rulesCatalog = usePlaybackStore((state) => state.rulesCatalog);
  const isLoadingRules = usePlaybackStore((state) => state.isLoadingRules);
  const activeScenarioLoadingId = usePlaybackStore(
    (state) => state.activeScenarioLoadingId
  );
  const rulesError = usePlaybackStore((state) => state.rulesError);
  const fetchRulesCatalog = usePlaybackStore(
    (state) => state.fetchRulesCatalog
  );
  const launchRuleScenario = usePlaybackStore(
    (state) => state.launchRuleScenario
  );

  useEffect(() => {
    void fetchRulesCatalog();
  }, [fetchRulesCatalog]);

  useEffect(() => {
    if (!open) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    window.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  const handleToggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next && !rulesCatalog) {
      void fetchRulesCatalog();
    }
  };

  const handleSelectScenario = async (scenarioId: string) => {
    const launched = await launchRuleScenario(scenarioId);
    if (launched) {
      setOpen(false);
    }
  };

  const scenarios = rulesCatalog?.scenarios ?? [];

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="scenario-launcher-toggle"
        onClick={handleToggleOpen}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-medium transition-colors ${
          open || activeScenarioLoadingId
            ? "border-[#00A3FF]/50 bg-[#00A3FF]/20 text-white"
            : "border-white/12 bg-[#0E0E10] text-zinc-200 hover:border-[#00A3FF]/40 hover:text-white"
        }`}
      >
        {activeScenarioLoadingId ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00A3FF]" />
        ) : (
          <Scale className="h-3.5 w-3.5 text-[#00A3FF]" />
        )}
        <span>Rule Vision Scenarios</span>
        <ChevronDown
          className={`h-3 w-3 text-zinc-400 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Rule Vision curated scenarios"
          data-testid="scenario-launcher-drawer"
          className="fv-glass absolute right-0 top-full z-40 mt-2 w-[340px] rounded-2xl border border-white/15 bg-[#0B0B0E]/95 p-3.5 shadow-[0_20px_56px_rgba(0,0,0,0.85)] backdrop-blur-xl sm:w-[420px]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#00A3FF]" />
              <div>
                <h2 className="text-xs font-semibold tracking-tight text-white">
                  Rule Vision Scenario Lab
                </h2>
                <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
                  Deterministic IFAB Physics Cases · v{rulesCatalog?.version ?? "2026.1"}
                </p>
              </div>
            </div>
            <span className="fv-telemetry rounded border border-[#00A3FF]/30 bg-[#00A3FF]/10 px-2 py-0.5 text-[10px] text-[#7DD3FC]">
              {scenarios.length} SCENARIOS
            </span>
          </div>

          {rulesError ? (
            <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-200">
              {rulesError}
            </div>
          ) : null}

          {isLoadingRules && scenarios.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-[#00A3FF]" />
              <span>Loading verified IFAB scenarios...</span>
            </div>
          ) : (
            <div className="mt-2.5 space-y-2">
              {scenarios.map((scenario) => {
                const isRunning = activeScenarioLoadingId === scenario.id;
                const isBusyOther =
                  activeScenarioLoadingId !== null && !isRunning;

                return (
                  <button
                    key={scenario.id}
                    type="button"
                    disabled={activeScenarioLoadingId !== null}
                    data-testid={`scenario-card-${scenario.id}`}
                    data-scenario-id={scenario.id}
                    onClick={() => {
                      void handleSelectScenario(scenario.id);
                    }}
                    className={`group flex w-full flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors ${
                      isRunning
                        ? "border-[#00A3FF]/60 bg-[#00A3FF]/15"
                        : "border-white/[0.08] bg-[#121216]/90 hover:border-[#00A3FF]/40 hover:bg-white/[0.04]"
                    } disabled:cursor-wait ${isBusyOther ? "opacity-55" : ""}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold text-white group-hover:text-[#7DD3FC]">
                        {scenario.title}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#00A3FF]/35 bg-[#00A3FF]/15 px-2 py-0.5 text-[10px] font-medium text-[#7DD3FC]">
                        {isRunning ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                          <Play className="h-2.5 w-2.5" />
                        )}
                        <span>{isRunning ? "Running" : `${scenario.duration_seconds}s`}</span>
                      </span>
                    </div>

                    <p className="text-[11px] leading-relaxed text-zinc-400">
                      {scenario.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {scenario.law_ids.map((lawId) => (
                        <span
                          key={lawId}
                          className="fv-telemetry rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-300"
                        >
                          {lawId.replace("_", " ")}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
