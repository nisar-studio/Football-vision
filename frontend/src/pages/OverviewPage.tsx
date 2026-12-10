import { ArrowUpRight, Box, Cpu, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { useUIStore } from "../store/useUIStore";

interface PillarItem {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  phaseLabel: string;
  accent: "blue" | "green";
  icon: typeof Box;
}

const PILLARS: PillarItem[] = [
  {
    id: "arena",
    title: "3D Match Arena",
    subtitle: "60Hz Spatial Replay",
    description:
      "Interpolates 10Hz MatchTickFrame keyframes into a 60Hz Three.js tactical canvas across a canonical 105m × 68m Y-up FIFA pitch.",
    phaseLabel: "Phase 2 · Canvas Pending",
    accent: "blue",
    icon: Box,
  },
  {
    id: "rules",
    title: "Rule Vision",
    subtitle: "Deterministic Officiating",
    description:
      "Evaluates Law 11 offsides, goal-line crossings, and infringement margins using strict RuleVerdict geometry and frame-anchored coordinates.",
    phaseLabel: "Phase 3 · Engine Pending",
    accent: "green",
    icon: ShieldCheck,
  },
  {
    id: "intelligence",
    title: "Tactical & AI Intelligence",
    subtitle: "Provenance-Aware Telemetry",
    description:
      "Computes MatchEvent expected goals (xG), spatial pressing lanes, and explicitly separates SIMULATED, HISTORICAL_RECONSTRUCTED, and LIVE_EVENTS feeds.",
    phaseLabel: "Phase 4 · Models Pending",
    accent: "blue",
    icon: Cpu,
  },
];

const MILESTONES = [
  {
    code: "1.1",
    scope: "UMDC Architecture & FastAPI Backend",
    detail:
      "105m × 68m coordinate contract, strict Pydantic v2 schemas, /api/v1/health & /api/v1/matches.",
    state: "Complete",
    tone: "green" as const,
  },
  {
    code: "1.2",
    scope: "Frontend Scaffold, Mirror Types & Dark UI Shell",
    detail:
      "Vite + React + TypeScript shell, exact UMDC TypeScript mirror types, Zustand health store.",
    state: "Active",
    tone: "blue" as const,
  },
  {
    code: "2.0+",
    scope: "3D Pitch Renderer, Data Adapters & Rule Engine",
    detail:
      "Three.js arena mounting, deterministic match simulation, and tactical telemetry overlays.",
    state: "Scheduled",
    tone: "muted" as const,
  },
];

export function OverviewPage() {
  const apiStatus = useUIStore((state) => state.apiStatus);
  const apiHealth = useUIStore((state) => state.apiHealth);

  return (
    <div className="space-y-14">
      {/* Hero Section */}
      <section className="fv-glass-card relative overflow-hidden rounded-2xl p-6 sm:p-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#00A3FF]/10 blur-3xl"
        />

        <div className="relative max-w-3xl space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#00A3FF]/30 bg-[#00A3FF]/10 px-3 py-1 text-[11px] font-medium text-[#7DD3FC]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#00A3FF]" />
            <span className="fv-telemetry">
              PHASE 1 · MILESTONE 1.2 · FOUNDATION SHELL
            </span>
          </div>

          <div className="space-y-4">
            <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-5xl sm:leading-[1.08]">
              SEE THE GAME BEYOND THE SCORE
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-zinc-400 sm:text-base">
              Football Vision is a spatial match intelligence platform built on
              the Unified Match Data Contract (UMDC). Every player trajectory,
              ball vector, and Laws of the Game verdict shares one canonical
              105m × 68m Y-up coordinate system.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <Link
              to="/arena"
              className="inline-flex items-center gap-2 rounded-lg border border-[#00A3FF]/40 bg-[#00A3FF]/15 px-4 py-2 text-xs font-medium tracking-wide text-white transition-colors hover:border-[#00A3FF]/70 hover:bg-[#00A3FF]/25"
            >
              <span>Inspect 3D Arena Stage</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-[#00A3FF]" />
            </Link>

            <span className="fv-telemetry text-xs text-zinc-400">
              {apiStatus === "online" && apiHealth
                ? `CONNECTED: ${apiHealth.service.toUpperCase()} (${apiHealth.version})`
                : apiStatus === "checking"
                  ? "PROBING /api/v1/health..."
                  : "BACKEND UNREACHABLE ON PORT 8000"}
            </span>
          </div>
        </div>

        {/* UMDC Contract Telemetry Strip */}
        <div className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.08] sm:grid-cols-4">
          <div className="bg-[#0B0B0D] p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              Coordinate Frame
            </p>
            <p className="fv-telemetry mt-1 text-sm font-medium text-zinc-100">
              105m × 68m · Y-UP
            </p>
          </div>
          <div className="bg-[#0B0B0D] p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              Pitch Origin
            </p>
            <p className="fv-telemetry mt-1 text-sm font-medium text-zinc-100">
              (0.0, 0.0, 0.0)
            </p>
          </div>
          <div className="bg-[#0B0B0D] p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              Temporal Pipeline
            </p>
            <p className="fv-telemetry mt-1 text-sm font-medium text-[#00A3FF]">
              10 Hz → 60 Hz
            </p>
          </div>
          <div className="bg-[#0B0B0D] p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              Provenance Tags
            </p>
            <p className="fv-telemetry mt-1 text-sm font-medium text-[#22C55E]">
              3 CONTRACT SOURCES
            </p>
          </div>
        </div>
      </section>

      {/* Core Pillars Section */}
      <section aria-labelledby="pillars-heading" className="space-y-5">
        <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
          <div>
            <p className="fv-telemetry text-[11px] uppercase text-[#00A3FF]">
              Architecture Pillars
            </p>
            <h2
              id="pillars-heading"
              className="mt-1 text-xl font-semibold tracking-tight text-white"
            >
              Three Core System Layers
            </h2>
          </div>
          <p className="fv-telemetry text-xs text-zinc-500">
            STRICT MIRROR OF backend/app/schemas/match_contract.py
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            const iconColor =
              pillar.accent === "green" ? "text-[#22C55E]" : "text-[#00A3FF]";
            const iconBorder =
              pillar.accent === "green"
                ? "border-[#22C55E]/25 bg-[#22C55E]/10"
                : "border-[#00A3FF]/25 bg-[#00A3FF]/10";

            return (
              <article
                key={pillar.id}
                className="fv-glass-card flex flex-col justify-between rounded-xl p-5"
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border ${iconBorder}`}
                    >
                      <Icon className={`h-4 w-4 ${iconColor}`} />
                    </span>
                    <span className="fv-telemetry rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 text-[10px] text-zinc-400">
                      {pillar.phaseLabel}
                    </span>
                  </div>

                  <div>
                    <p className="fv-telemetry text-[11px] text-zinc-500">
                      {pillar.subtitle}
                    </p>
                    <h3 className="mt-1 text-base font-semibold text-zinc-100">
                      {pillar.title}
                    </h3>
                    <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                      {pillar.description}
                    </p>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Honest Milestone Status */}
      <section aria-labelledby="roadmap-heading" className="space-y-4">
        <div>
          <p className="fv-telemetry text-[11px] uppercase text-zinc-500">
            Build Ledger
          </p>
          <h2
            id="roadmap-heading"
            className="mt-1 text-xl font-semibold tracking-tight text-white"
          >
            Phase Status Indicators
          </h2>
        </div>

        <div className="fv-surface overflow-hidden rounded-xl">
          <div className="divide-y divide-white/[0.08]">
            {MILESTONES.map((item) => {
              const badgeStyle =
                item.tone === "green"
                  ? "border-[#22C55E]/30 bg-[#22C55E]/10 text-[#86EFAC]"
                  : item.tone === "blue"
                    ? "border-[#00A3FF]/30 bg-[#00A3FF]/10 text-[#7DD3FC]"
                    : "border-white/10 bg-white/[0.03] text-zinc-400";

              return (
                <div
                  key={item.code}
                  className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                >
                  <div className="flex items-start gap-4">
                    <span className="fv-telemetry mt-0.5 rounded border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-300">
                      {item.code}
                    </span>
                    <div>
                      <h3 className="text-sm font-medium text-zinc-100">
                        {item.scope}
                      </h3>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        {item.detail}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`fv-telemetry self-start rounded-full border px-2.5 py-0.5 text-[11px] sm:self-center ${badgeStyle}`}
                  >
                    {item.state}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
