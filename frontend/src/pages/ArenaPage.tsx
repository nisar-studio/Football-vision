import { useState } from "react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { Link } from "react-router-dom";
import { ArenaCanvas } from "../engine3d/ArenaCanvas";
import { useUIStore } from "../store/useUIStore";

export function ArenaPage() {
  const apiStatus = useUIStore((state) => state.apiStatus);
  const apiHealth = useUIStore((state) => state.apiHealth);
  const [resetSignal, setResetSignal] = useState(0);
  const [telemetry, setTelemetry] = useState<{
    fps: number | null;
    drawCalls: number | null;
  }>({ fps: null, drawCalls: null });

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-1">
          <p className="fv-telemetry text-[11px] uppercase text-[#00A3FF]">
            Route: /arena · Phase 2 · Milestone 2.2
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            3D Match Arena
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span
            data-testid="arena-fps-badge"
            className="fv-telemetry inline-flex items-center rounded-lg border border-white/10 bg-[#0E0E10] px-3 py-2 text-xs text-zinc-300"
          >
            {telemetry.fps !== null
              ? `${telemetry.fps} FPS · ${telemetry.drawCalls ?? "--"} CALLS`
              : "FPS: --"}
          </span>

          <button
            type="button"
            onClick={() => setResetSignal((prev) => prev + 1)}
            className="inline-flex items-center gap-2 rounded-lg border border-[#00A3FF]/35 bg-[#00A3FF]/10 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:border-[#00A3FF]/60 hover:bg-[#00A3FF]/20"
          >
            <RotateCcw className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span>Reset Camera</span>
          </button>

          <Link
            to="/"
            className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Overview</span>
          </Link>
        </div>
      </div>

      {/* 3D Stadium Pitch Viewport */}
      <section className="relative h-[62vh] min-h-[480px] max-h-[720px] w-full">
        <ArenaCanvas
          resetSignal={resetSignal}
          onTelemetrySample={(fps, drawCalls) =>
            setTelemetry({ fps, drawCalls })
          }
        />

        {/* Non-blocking telemetry overlay */}
        <div className="pointer-events-none absolute left-4 top-4 flex flex-wrap items-center gap-2">
          <span className="fv-glass fv-telemetry rounded-full px-3 py-1 text-[11px] text-zinc-200">
            105m × 68m FIFA PITCH · ORIGIN (0,0,0) · Y-UP
          </span>
        </div>

        <div className="pointer-events-none absolute bottom-4 left-4 hidden sm:block">
          <span className="fv-glass fv-telemetry rounded-full px-3 py-1 text-[10px] text-zinc-400">
            ORBIT: DRAG · ZOOM: SCROLL · PAN: RIGHT-DRAG
          </span>
        </div>
      </section>

      {/* Honest Contract & Stage Telemetry */}
      <section className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.08] sm:grid-cols-4">
        <div className="bg-[#0B0B0D] p-4">
          <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
            Pitch Bounds
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium text-zinc-100">
            X [-52.5, +52.5] · Z [-34.0, +34.0]
          </p>
        </div>
        <div className="bg-[#0B0B0D] p-4">
          <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
            Regulation Goals
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium text-zinc-100">
            7.32m × 2.44m @ X = ±52.5m
          </p>
        </div>
        <div className="bg-[#0B0B0D] p-4">
          <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
            Backend Telemetry Link
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium text-[#22C55E]">
            {apiStatus === "online" && apiHealth
              ? `ONLINE · ${apiHealth.service} v${apiHealth.version}`
              : apiStatus === "checking"
                ? "CHECKING..."
                : "OFFLINE"}
          </p>
        </div>
        <div className="bg-[#0B0B0D] p-4">
          <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
            Entities Mounted
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium text-zinc-400">
            STADIUM ONLY (PLAYERS PENDING)
          </p>
        </div>
      </section>
    </div>
  );
}
