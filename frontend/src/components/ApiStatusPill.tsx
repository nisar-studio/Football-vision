import { useUIStore } from "../store/useUIStore";

export function ApiStatusPill() {
  const apiStatus = useUIStore((state) => state.apiStatus);
  const apiHealth = useUIStore((state) => state.apiHealth);

  const config = {
    checking: {
      label: "API: Checking",
      dotClass: "bg-zinc-400 animate-pulse",
      badgeClass: "border-white/10 bg-white/[0.03] text-zinc-300",
    },
    online: {
      label: "API: Online",
      dotClass: "bg-[#22C55E] shadow-[0_0_8px_rgba(34,197,94,0.65)]",
      badgeClass:
        "border-[#22C55E]/30 bg-[#22C55E]/10 text-[#E4F9EC]",
    },
    offline: {
      label: "API: Offline",
      dotClass: "bg-rose-500/80",
      badgeClass: "border-rose-500/25 bg-rose-500/10 text-rose-200",
    },
  }[apiStatus];

  const title =
    apiStatus === "online" && apiHealth
      ? `${apiHealth.service} v${apiHealth.version} (/api/v1/health)`
      : "Live /api/v1/health connectivity status";

  return (
    <div
      role="status"
      aria-live="polite"
      title={title}
      data-testid="api-status-pill"
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${config.badgeClass}`}
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 rounded-full ${config.dotClass}`}
      />
      <span className="fv-telemetry">{config.label}</span>
      {apiStatus === "online" && apiHealth ? (
        <span className="fv-telemetry hidden text-[11px] text-zinc-400 sm:inline">
          v{apiHealth.version}
        </span>
      ) : null}
    </div>
  );
}
