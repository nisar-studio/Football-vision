import { ArrowLeft, Compass } from "lucide-react";
import { Link } from "react-router-dom";
import { useUIStore } from "../store/useUIStore";

export function ArenaPage() {
  const apiStatus = useUIStore((state) => state.apiStatus);
  const apiHealth = useUIStore((state) => state.apiHealth);

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-1">
          <p className="fv-telemetry text-[11px] uppercase text-[#00A3FF]">
            Route: /arena · Phase 2 Stage
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            3D Match Arena
          </h1>
        </div>

        <Link
          to="/"
          className="inline-flex items-center gap-2 self-start rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Overview</span>
        </Link>
      </div>

      <section className="fv-glass-card rounded-2xl p-6 sm:p-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-xl space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] text-zinc-300">
              <Compass className="h-3.5 w-3.5 text-[#00A3FF]" />
              <span className="fv-telemetry">
                PHASE 1 SHELL · NO ACTIVE MATCH STREAM
              </span>
            </div>

            <h2 className="text-lg font-semibold text-zinc-100">
              WebGL Pitch Canvas Scheduled for Phase 2
            </h2>
            <p className="text-xs leading-relaxed text-zinc-400 sm:text-sm">
              This route is reserved for the 60Hz Three.js tactical viewport. In
              Milestone 1.2, match adapters and 3D scene rendering are not yet
              mounted; <code className="fv-telemetry text-zinc-200">/api/v1/matches</code>{" "}
              currently returns an empty collection with zero fabricated fixtures.
            </p>
          </div>

          <div className="fv-surface min-w-[240px] rounded-xl p-4">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
              Backend Telemetry Link
            </p>
            <p className="fv-telemetry mt-1.5 text-sm font-medium text-zinc-100">
              {apiStatus === "online"
                ? "ONLINE · READY"
                : apiStatus === "checking"
                  ? "CHECKING..."
                  : "OFFLINE"}
            </p>
            <p className="fv-telemetry mt-1 text-[11px] text-zinc-400">
              {apiHealth
                ? `${apiHealth.service} · v${apiHealth.version}`
                : "Awaiting /api/v1/health response"}
            </p>
          </div>
        </div>

        {/* Technical Coordinate Space Schematic */}
        <div className="mt-8 rounded-xl border border-white/[0.08] bg-[#070709] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <span className="fv-telemetry text-[11px] text-zinc-400">
              UMDC SPATIAL SPECIFICATION · 105m × 68m FIFA PITCH
            </span>
            <span className="fv-telemetry text-[11px] text-[#22C55E]">
              CENTER (0, 0, 0) · Y-UP
            </span>
          </div>

          <div className="relative mx-auto aspect-[105/68] max-w-2xl rounded border border-[#22C55E]/40 bg-[#22C55E]/[0.03]">
            {/* Halfway line */}
            <div className="absolute bottom-0 left-1/2 top-0 w-px bg-[#22C55E]/35" />
            {/* Center circle */}
            <div className="absolute left-1/2 top-1/2 h-[27%] w-[17.4%] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#22C55E]/35" />
            {/* Origin crosshair */}
            <div className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#00A3FF] bg-[#00A3FF]/30" />
            {/* Left & Right penalty boxes */}
            <div className="absolute left-0 top-[20.35%] h-[59.3%] w-[15.7%] border-y border-r border-[#22C55E]/35" />
            <div className="absolute right-0 top-[20.35%] h-[59.3%] w-[15.7%] border-y border-l border-[#22C55E]/35" />

            {/* Axis annotations */}
            <span className="fv-telemetry absolute left-2 top-2 text-[10px] text-zinc-500">
              X: -52.5m
            </span>
            <span className="fv-telemetry absolute right-2 top-2 text-[10px] text-zinc-500">
              X: +52.5m
            </span>
            <span className="fv-telemetry absolute bottom-2 left-1/2 -translate-x-1/2 text-[10px] text-[#00A3FF]">
              Origin (0, 0, 0) · Z ∈ [-34m, +34m]
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
