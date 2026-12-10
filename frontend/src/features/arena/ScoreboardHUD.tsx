import { useMemo } from "react";
import { Radio } from "lucide-react";
import { usePlaybackStore } from "../../store/usePlaybackStore";
import { MatchEventType, TeamSide } from "../../types/matchContract";

export function formatMatchClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function ScoreboardHUD() {
  const activeMatchDetail = usePlaybackStore(
    (state) => state.activeMatchDetail
  );
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const currentTime = usePlaybackStore((state) => state.currentTime);
  const isPlaying = usePlaybackStore((state) => state.isPlaying);

  // Compute live score strictly from verified GOAL events up to currentTime
  const { homeScore, awayScore } = useMemo(() => {
    let home = 0;
    let away = 0;
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (
        ev.event_type === MatchEventType.GOAL &&
        ev.match_clock_seconds <= currentTime + 1e-6
      ) {
        if (ev.team === TeamSide.HOME) home += 1;
        else if (ev.team === TeamSide.AWAY) away += 1;
      }
    }
    return { homeScore: home, awayScore: away };
  }, [matchEvents, currentTime]);

  if (!activeMatchDetail) {
    return (
      <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3">
        <div
          data-testid="scoreboard-hud"
          className="fv-glass pointer-events-auto flex items-center gap-3 rounded-full px-4 py-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.6)]"
        >
          <span className="h-2 w-2 rounded-full bg-zinc-500" />
          <span className="fv-telemetry text-[11px] uppercase text-zinc-300">
            NO SIMULATION LOADED
          </span>
          <span className="text-zinc-600">·</span>
          <span className="fv-telemetry text-[11px] text-zinc-400">
            00:00
          </span>
        </div>
      </div>
    );
  }

  const homeTeam = activeMatchDetail.home_team;
  const awayTeam = activeMatchDetail.away_team;

  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3">
      <section
        aria-label="Match scoreboard"
        data-testid="scoreboard-hud"
        className="fv-glass pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 rounded-2xl px-4 py-2 shadow-[0_10px_32px_rgba(0,0,0,0.68)] sm:flex-nowrap sm:rounded-full"
      >
        {/* Home Team */}
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="h-3 w-1.5 rounded-full"
            style={{ backgroundColor: homeTeam.primary_color }}
          />
          <span
            data-testid="scoreboard-home-name"
            className="max-w-[132px] truncate text-xs font-semibold tracking-tight text-white"
            title={homeTeam.name}
          >
            {homeTeam.name}
          </span>
        </div>

        {/* Verified GOAL Score */}
        <div
          data-testid="scoreboard-score"
          className="fv-telemetry flex items-center gap-1.5 rounded-lg border border-white/12 bg-[#050505]/90 px-2.5 py-0.5 text-sm font-bold text-white"
        >
          <span data-testid="scoreboard-home-score">{homeScore}</span>
          <span className="text-zinc-500">:</span>
          <span data-testid="scoreboard-away-score">{awayScore}</span>
        </div>

        {/* Away Team */}
        <div className="flex items-center gap-2">
          <span
            data-testid="scoreboard-away-name"
            className="max-w-[132px] truncate text-xs font-semibold tracking-tight text-zinc-100"
            title={awayTeam.name}
          >
            {awayTeam.name}
          </span>
          <span
            aria-hidden="true"
            className="h-3 w-1.5 rounded-full border border-white/25"
            style={{ backgroundColor: awayTeam.primary_color }}
          />
        </div>

        <span className="hidden h-4 w-px bg-white/12 sm:inline-block" />

        {/* Clock & Provenance Badge */}
        <div className="flex items-center gap-2">
          <span
            data-testid="scoreboard-clock"
            className="fv-telemetry text-xs font-semibold text-zinc-100"
          >
            {formatMatchClock(currentTime)}
          </span>

          <span
            data-testid="scoreboard-source-badge"
            className="fv-telemetry inline-flex items-center gap-1.5 rounded-full border border-[#00A3FF]/35 bg-[#00A3FF]/15 px-2.5 py-0.5 text-[10px] font-medium uppercase text-[#7DD3FC]"
          >
            <Radio
              className={`h-3 w-3 text-[#00A3FF] ${isPlaying ? "animate-pulse" : ""}`}
            />
            <span>{activeMatchDetail.data_source} ENGINE</span>
          </span>
        </div>
      </section>
    </div>
  );
}
