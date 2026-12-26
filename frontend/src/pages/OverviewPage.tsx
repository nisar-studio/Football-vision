import { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Box,
  CheckCircle2,
  Cpu,
  History,
  Radio,
  ShieldCheck,
} from "lucide-react";
import { Link } from "react-router-dom";
import { getRulesCatalog, listMatches } from "../services/apiClient";
import { useUIStore } from "../store/useUIStore";

interface PillarItem {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  statusBadge: string;
  ctaLabel: string;
  to: string;
  accent: "blue" | "green";
  icon: typeof Box;
  testId: string;
}

const PILLARS: PillarItem[] = [
  {
    id: "arena",
    title: "3D Match Arena",
    subtitle: "60Hz Spatial Replay",
    description:
      "Interpolates 10Hz MatchTickFrame keyframes into a 60Hz Three.js tactical canvas across a canonical 105m × 68m Y-up FIFA pitch with 22 articulated players.",
    statusBadge: "LIVE • 60Hz R3F",
    ctaLabel: "Launch 3D Arena",
    to: "/arena",
    accent: "blue",
    icon: Box,
    testId: "pillar-card-arena",
  },
  {
    id: "rules",
    title: "Rule Vision",
    subtitle: "Deterministic Officiating",
    description:
      "Evaluates Law 11 offsides, penalty box tackles, DOGSO red cards, and handballs using exact RuleVerdict geometry, 3D VAR planes, and slow-motion replays.",
    statusBadge: "LIVE • IFAB 2026/27",
    ctaLabel: "Inspect VAR Scenarios",
    to: "/arena?scenario=marginal_offside_trap",
    accent: "green",
    icon: ShieldCheck,
    testId: "pillar-card-rules",
  },
  {
    id: "intelligence",
    title: "Tactical & AI Intelligence",
    subtitle: "Provenance-Aware Telemetry",
    description:
      "Computes 21×14 heatmaps, passing networks, movement trails, geometric xG, Hudl StatsBomb 360° historical replays, and evidence-grounded Gemini analysis.",
    statusBadge: "LIVE • GEMINI + xG",
    ctaLabel: "Explore Historical & Tactics",
    to: "/historical",
    accent: "blue",
    icon: Cpu,
    testId: "pillar-card-intelligence",
  },
];

const QUICK_LAUNCH_LINKS = [
  {
    label: "Open 3D Match Arena",
    to: "/arena",
    icon: Box,
    accent: "text-[#00A3FF]",
    testId: "quick-launch-arena",
  },
  {
    label: "Launch Offside VAR Demo",
    to: "/arena?scenario=marginal_offside_trap",
    icon: ShieldCheck,
    accent: "text-[#22C55E]",
    testId: "quick-launch-var",
  },
  {
    label: "Historical 360° Replays",
    to: "/historical",
    icon: History,
    accent: "text-amber-300",
    testId: "quick-launch-historical",
  },
  {
    label: "Live Match Centre",
    to: "/live",
    icon: Radio,
    accent: "text-[#22C55E]",
    testId: "quick-launch-live",
  },
  {
    label: "IFAB Learning Centre",
    to: "/learn",
    icon: BookOpen,
    accent: "text-[#7DD3FC]",
    testId: "quick-launch-learn",
  },
];

const BUILD_LEDGER_PHASES = [
  {
    code: "PH 1–2",
    scope: "UMDC Architecture & 3D Broadcast Stadium",
    detail:
      "Canonical 105m × 68m Y-up FIFA geometry, floodlight towers, GSAP camera director, and zero-allocation Three.js stage.",
    state: "COMPLETED",
  },
  {
    code: "PH 3–4",
    scope: "22 Articulated Players, Physics & Seeded 10Hz Simulator",
    detail:
      "GLB/procedural skeletal FSM, aerodynamic drag + Magnus curve ball engine, PostgreSQL chunked storage, and 60Hz client interpolation.",
    state: "COMPLETED",
  },
  {
    code: "PH 5–6",
    scope: "IFAB Rule Vision Engine & 3D Tactical Telemetry",
    detail:
      "Deterministic Laws 9–14 evaluator, 4 curated 3D VAR scenarios, 21×14 spatial heatmaps, passing networks, 5s trails, and geometric xG.",
    state: "COMPLETED",
  },
  {
    code: "PH 7–8",
    scope: "Grounded Gemini AI Analyst & StatsBomb 360° Explorer",
    detail:
      "Structured JSON explanations pruned against verified match evidence, audit cache, and Hudl StatsBomb Open Data coordinate reconstruction.",
    state: "COMPLETED",
  },
  {
    code: "PH 9–10",
    scope: "Live Event Centre, IFAB Quizzes & Production Split",
    detail:
      "Honest TTL-cached live scores & WebSockets, interactive referee quizzes, route-level lazy WebGL chunks, and Render/Vercel configs.",
    state: "COMPLETED",
  },
  {
    code: "v1.1–v1.2",
    scope: "Tactical 3D Overlays, Crowd Instancing & Stadium Lighting",
    detail:
      "1-draw-call GLSL Voronoi Pitch Control, 3D Shot Trajectory Arcs (km/h, distance, xG), lower-third Goal Banner, GPU-instanced animated crowd with camera flashes, and volumetric floodlight/LED architecture.",
    state: "COMPLETED",
  },
  {
    code: "v1.3–v1.4",
    scope: "Broadcast Motion Physics & Articulated Athlete Kinematics (v1.4.0)",
    detail:
      "GPU goal net ripples, possession halo & kick shockwaves, fluttering corner flags, elastic defensive block lines, sculpted numbered players with articulated knees/GK gear/contact shadows, and velocity-synced kinematics.",
    state: "COMPLETED",
  },
  {
    code: "v2.0",
    scope: "Broadcast Realism Overhaul & Mixamo Skeletal Athletes (v2.0.0)",
    detail:
      "ACES Filmic HDR IBL (PMREMGenerator), night sky dome, wet PBR mowed turf with normal/roughness maps and wear, warm amber VIP skyboxes, steel roof trusses, twin jumbotrons, curved glass dugouts, 36° telephoto camera inertia, and 22 Mixamo FBX AnimationMixer athletes.",
    state: "COMPLETED",
  },
];

export function OverviewPage() {
  const apiStatus = useUIStore((state) => state.apiStatus);
  const apiHealth = useUIStore((state) => state.apiHealth);

  const [persistedMatchesCount, setPersistedMatchesCount] = useState<number | null>(
    null
  );
  const [lawsCount, setLawsCount] = useState<number | null>(null);
  const [scenariosCount, setScenariosCount] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    void listMatches(undefined, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setPersistedMatchesCount(res.total);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPersistedMatchesCount(null);
        }
      });

    void getRulesCatalog(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setLawsCount(res.laws.length);
          setScenariosCount(res.scenarios.length);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLawsCount(null);
          setScenariosCount(null);
        }
      });

    return () => controller.abort();
  }, []);

  return (
    <div className="space-y-14">
      {/* Hero Section */}
      <section className="fv-glass-card relative overflow-hidden rounded-2xl p-6 sm:p-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#00A3FF]/10 blur-3xl"
        />

        <div className="relative max-w-3xl space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#22C55E]/35 bg-[#22C55E]/10 px-3 py-1 text-[11px] font-medium text-[#86EFAC]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
            <span className="fv-telemetry">
              PRODUCTION SYSTEM · 3D SPATIAL ENGINE &amp; IFAB RULE VISION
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

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              to="/arena"
              className="inline-flex items-center gap-2 rounded-lg border border-[#00A3FF]/45 bg-[#00A3FF]/18 px-4 py-2 text-xs font-medium tracking-wide text-white transition-colors hover:border-[#00A3FF]/75 hover:bg-[#00A3FF]/28"
            >
              <span>Launch 3D Arena</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-[#00A3FF]" />
            </Link>

            <Link
              to="/arena?scenario=marginal_offside_trap"
              className="inline-flex items-center gap-2 rounded-lg border border-[#22C55E]/35 bg-[#22C55E]/10 px-4 py-2 text-xs font-medium tracking-wide text-[#86EFAC] transition-colors hover:border-[#22C55E]/65 hover:bg-[#22C55E]/20"
            >
              <span>Inspect Offside VAR</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>

            <span
              data-testid="overview-health-status"
              className="fv-telemetry text-xs text-zinc-400"
            >
              {apiStatus === "online" && apiHealth
                ? `CONNECTED: ${apiHealth.service.toUpperCase()} (${apiHealth.version})`
                : apiStatus === "checking"
                  ? "PROBING /api/v1/health..."
                  : "BACKEND TELEMETRY OFFLINE"}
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
              Temporal Pipeline
            </p>
            <p className="fv-telemetry mt-1 text-sm font-medium text-[#00A3FF]">
              10 Hz → 60 Hz
            </p>
          </div>
          <div className="bg-[#0B0B0D] p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              Persisted Matches
            </p>
            <p
              data-testid="overview-match-count"
              className="fv-telemetry mt-1 text-sm font-medium text-zinc-100"
            >
              {persistedMatchesCount !== null
                ? `${persistedMatchesCount} STORED IN DB`
                : apiStatus === "online"
                  ? "LOADING..."
                  : "—"}
            </p>
          </div>
          <div className="bg-[#0B0B0D] p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              IFAB &amp; VAR Engine
            </p>
            <p
              data-testid="overview-rules-count"
              className="fv-telemetry mt-1 text-sm font-medium text-[#22C55E]"
            >
              {lawsCount !== null && scenariosCount !== null
                ? `${lawsCount} LAWS · ${scenariosCount} SCENARIOS`
                : apiStatus === "online"
                  ? "LOADING..."
                  : "—"}
            </p>
          </div>
        </div>
      </section>

      {/* Quick-Launch Strip */}
      <section aria-label="Quick-launch routes" data-testid="quick-launch-strip">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0B0B0D]/90 p-2.5">
          <span className="fv-telemetry px-2 text-[10px] uppercase tracking-wider text-zinc-500">
            Quick Launch
          </span>
          {QUICK_LAUNCH_LINKS.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.testId}
                to={item.to}
                data-testid={item.testId}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0E0E10] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-[#00A3FF]/45 hover:bg-white/[0.05] hover:text-white"
              >
                <Icon className={`h-3.5 w-3.5 ${item.accent}`} />
                <span>{item.label}</span>
              </Link>
            );
          })}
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
            UNIFIED MATCH DATA CONTRACT • 10Hz → 60Hz
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            const isGreen = pillar.accent === "green";
            const iconColor = isGreen ? "text-[#22C55E]" : "text-[#00A3FF]";
            const iconBorder = isGreen
              ? "border-[#22C55E]/25 bg-[#22C55E]/10"
              : "border-[#00A3FF]/25 bg-[#00A3FF]/10";
            const badgeTone = isGreen
              ? "border-[#22C55E]/30 bg-[#22C55E]/10 text-[#86EFAC]"
              : "border-[#00A3FF]/30 bg-[#00A3FF]/10 text-[#7DD3FC]";
            const dotTone = isGreen ? "bg-[#22C55E]" : "bg-[#00A3FF]";
            const hoverBorder = isGreen
              ? "hover:border-[#22C55E]/45"
              : "hover:border-[#00A3FF]/45";

            return (
              <Link
                key={pillar.id}
                to={pillar.to}
                data-testid={pillar.testId}
                className={`fv-glass-card group flex flex-col justify-between rounded-xl p-5 transition-colors ${hoverBorder}`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border ${iconBorder}`}
                    >
                      <Icon className={`h-4 w-4 ${iconColor}`} />
                    </span>
                    <span
                      className={`fv-telemetry inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] ${badgeTone}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${dotTone}`} />
                      <span>{pillar.statusBadge}</span>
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

                <div className="mt-5 flex items-center justify-between border-t border-white/[0.06] pt-3 text-xs font-medium text-zinc-200 group-hover:text-white">
                  <span>{pillar.ctaLabel}</span>
                  <ArrowRight
                    className={`h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 ${iconColor}`}
                  />
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Completed Build Ledger */}
      <section aria-labelledby="roadmap-heading" className="space-y-4">
        <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
          <div>
            <p className="fv-telemetry text-[11px] uppercase text-zinc-500">
              Build Ledger
            </p>
            <h2
              id="roadmap-heading"
              className="mt-1 text-xl font-semibold tracking-tight text-white"
            >
              System Release Status
            </h2>
          </div>
          <div className="fv-telemetry flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
            <span className="rounded-md border border-white/10 bg-[#0E0E10] px-2.5 py-1">
              API:{" "}
              <span
                className={
                  apiStatus === "online" ? "text-[#22C55E]" : "text-zinc-300"
                }
              >
                {apiStatus === "online"
                  ? "ONLINE"
                  : apiStatus === "checking"
                    ? "CHECKING"
                    : "OFFLINE"}
              </span>
            </span>
            {persistedMatchesCount !== null ? (
              <span className="rounded-md border border-white/10 bg-[#0E0E10] px-2.5 py-1">
                {persistedMatchesCount} MATCHES READY
              </span>
            ) : null}
          </div>
        </div>

        <div
          data-testid="build-ledger"
          className="fv-surface overflow-hidden rounded-xl"
        >
          <div className="divide-y divide-white/[0.08]">
            {BUILD_LEDGER_PHASES.map((item) => (
              <div
                key={item.code}
                className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
              >
                <div className="flex items-start gap-4">
                  <span className="fv-telemetry mt-0.5 shrink-0 rounded border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-300">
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
                <span className="fv-telemetry inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border border-[#22C55E]/35 bg-[#22C55E]/10 px-2.5 py-0.5 text-[11px] text-[#86EFAC] sm:self-center">
                  <CheckCircle2 className="h-3 w-3 text-[#22C55E]" />
                  <span>{item.state}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
