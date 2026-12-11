import { useEffect } from "react";
import { Lock, Unlock, X } from "lucide-react";
import type { SelectedPlayerTelemetry } from "../../engine3d/ArenaCanvas";
import { STARTING_TWENTY_TWO } from "../../engine3d/entities/formationPresets";
import { CameraPreset, usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import { TeamSide } from "../../types/matchContract";

export interface PlayerInspectorCardProps {
  liveTelemetry: SelectedPlayerTelemetry | null;
}

export function PlayerInspectorCard({
  liveTelemetry,
}: PlayerInspectorCardProps) {
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const selectPlayer = useUIStore((state) => state.selectPlayer);
  const tacticalPanelOpen = useUIStore((state) => state.tacticalPanelOpen);
  const aiDrawerOpen = useUIStore((state) => state.aiDrawerOpen);
  const cameraPreset = usePlaybackStore((state) => state.cameraPreset);
  const setCameraPreset = usePlaybackStore((state) => state.setCameraPreset);
  const activeMatchDetail = usePlaybackStore((state) => state.activeMatchDetail);

  useEffect(() => {
    if (!selectedPlayerId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        selectPlayer(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedPlayerId, selectPlayer]);

  if (!selectedPlayerId) {
    return null;
  }

  const fallbackPlayer = STARTING_TWENTY_TWO.find((p) => p.id === selectedPlayerId);
  const activePlayer = activeMatchDetail?.players.find(
    (p) => p.player_id === selectedPlayerId
  );
  const player = activePlayer
    ? {
        id: activePlayer.player_id,
        team: activePlayer.team,
        jerseyNumber: activePlayer.jersey_number,
        fullName: activePlayer.full_name,
        positionCode: activePlayer.position_role,
        x: fallbackPlayer?.x ?? 0,
        z: fallbackPlayer?.z ?? 0,
      }
    : fallbackPlayer;
  if (!player) {
    return null;
  }

  const isHome = player.team === TeamSide.HOME;
  const isFollowing = cameraPreset === CameraPreset.PLAYER_FOLLOW;
  const posX =
    liveTelemetry?.playerId === player.id ? liveTelemetry.x : player.x;
  const posZ =
    liveTelemetry?.playerId === player.id ? liveTelemetry.z : player.z;
  const animState =
    liveTelemetry?.playerId === player.id
      ? liveTelemetry.animState
      : player.positionCode === "GK"
        ? "GK_READY"
        : "IDLE";

  // Dock safely beside TacticalPanel on wide desktop and auto-collapse below xl
  const rightDrawerOpen = tacticalPanelOpen || aiDrawerOpen;
  const layoutClass = rightDrawerOpen
    ? "hidden xl:block xl:right-[384px] xl:top-16 w-64"
    : "right-4 top-16 w-72";

  return (
    <aside
      aria-label="Player inspector"
      data-testid="player-inspector-card"
      className={`pointer-events-auto absolute z-20 rounded-xl border border-white/12 bg-[#0E0E10]/85 p-4 shadow-[0_12px_36px_rgba(0,0,0,0.65)] backdrop-blur-xl ${layoutClass}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`fv-telemetry rounded px-2 py-0.5 text-[10px] font-semibold ${
              isHome
                ? "border border-[#00A3FF]/40 bg-[#00A3FF]/15 text-[#7DD3FC]"
                : "border border-white/20 bg-white/10 text-zinc-100"
            }`}
          >
            {player.team}
          </span>
          <span className="fv-telemetry rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300">
            #{player.jerseyNumber} · {player.positionCode}
          </span>
        </div>

        <button
          type="button"
          aria-label="Close player inspector"
          data-testid="inspector-close-btn"
          onClick={() => selectPlayer(null)}
          className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <h2
        data-testid="inspector-player-name"
        className="mt-2.5 text-sm font-semibold tracking-tight text-white"
      >
        {player.fullName}
      </h2>

      <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-white/[0.08] bg-[#050505]/75 p-2.5">
        <div>
          <p className="fv-telemetry text-[9px] uppercase text-zinc-500">
            Anim State
          </p>
          <p
            data-testid="inspector-anim-state"
            className="fv-telemetry mt-0.5 text-xs font-medium text-[#22C55E]"
          >
            {animState}
          </p>
        </div>
        <div>
          <p className="fv-telemetry text-[9px] uppercase text-zinc-500">
            Pitch Coords (m)
          </p>
          <p
            data-testid="inspector-coords"
            className="fv-telemetry mt-0.5 text-xs font-medium text-zinc-200"
          >
            ({posX.toFixed(1)}, {posZ.toFixed(1)})
          </p>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          data-testid="follow-cam-toggle"
          aria-pressed={isFollowing}
          onClick={() =>
            setCameraPreset(
              isFollowing ? CameraPreset.BROADCAST : CameraPreset.PLAYER_FOLLOW
            )
          }
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
            isFollowing
              ? "border-[#00A3FF]/50 bg-[#00A3FF]/20 text-white"
              : "border-white/15 bg-white/[0.04] text-zinc-200 hover:border-[#00A3FF]/45 hover:bg-[#00A3FF]/15"
          }`}
        >
          {isFollowing ? (
            <>
              <Unlock className="h-3.5 w-3.5 text-[#00A3FF]" />
              <span>Unlock</span>
            </>
          ) : (
            <>
              <Lock className="h-3.5 w-3.5 text-[#00A3FF]" />
              <span>Lock Follow Cam</span>
            </>
          )}
        </button>

        <span className="fv-telemetry text-[10px] text-zinc-500">ESC</span>
      </div>
    </aside>
  );
}
