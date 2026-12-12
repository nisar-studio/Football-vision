import { useMemo } from "react";
import { STARTING_TWENTY_TWO } from "../../engine3d/entities/formationPresets";
import { usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import {
  MatchEventType,
  TeamSide,
  type MatchEvent,
} from "../../types/matchContract";
import { formatMatchClock } from "./ScoreboardHUD";

const GOAL_BANNER_DURATION_S = 3.5;

interface ActiveGoalBannerData {
  event: MatchEvent;
  teamName: string;
  teamColor: string;
  scorerLabel: string | null;
  clockText: string;
  xg: number | null;
}

export function GoalBroadcastBanner() {
  const activeMatchDetail = usePlaybackStore((state) => state.activeMatchDetail);
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const currentTime = usePlaybackStore((state) => state.currentTime);
  const matchAnalytics = useUIStore((state) => state.matchAnalytics);

  const activeGoal = useMemo<ActiveGoalBannerData | null>(() => {
    if (!activeMatchDetail || matchEvents.length === 0) {
      return null;
    }

    // Strict timestamp window check — scrubbing outside immediately hides banner
    let matchedGoal: MatchEvent | null = null;
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (
        ev.event_type === MatchEventType.GOAL &&
        currentTime >= ev.match_clock_seconds - 1e-6 &&
        currentTime <= ev.match_clock_seconds + GOAL_BANNER_DURATION_S
      ) {
        matchedGoal = ev;
      }
    }

    if (!matchedGoal) {
      return null;
    }

    const isAway = matchedGoal.team === TeamSide.AWAY;
    const teamInfo = isAway
      ? activeMatchDetail.away_team
      : activeMatchDetail.home_team;

    let scorerLabel: string | null = null;
    if (matchedGoal.primary_player_id) {
      const lineupPlayer = activeMatchDetail.players.find(
        (p) => p.player_id === matchedGoal!.primary_player_id
      );
      if (lineupPlayer) {
        scorerLabel = `#${lineupPlayer.jersey_number} ${lineupPlayer.full_name}`;
      } else {
        const presetPlayer = STARTING_TWENTY_TWO.find(
          (p) => p.id === matchedGoal!.primary_player_id
        );
        if (presetPlayer) {
          scorerLabel = `#${presetPlayer.jerseyNumber} ${presetPlayer.fullName}`;
        }
      }
    }

    // Resolve verified xG: directly on GOAL event, companion SHOT event, or shot_map entry
    let resolvedXg: number | null =
      typeof matchedGoal.xg === "number" ? matchedGoal.xg : null;

    if (resolvedXg === null) {
      for (let i = matchEvents.length - 1; i >= 0; i -= 1) {
        const ev = matchEvents[i];
        if (
          ev.event_type === MatchEventType.SHOT &&
          ev.tick <= matchedGoal.tick &&
          matchedGoal.tick - ev.tick <= 30 &&
          (!ev.team || !matchedGoal.team || ev.team === matchedGoal.team) &&
          typeof ev.xg === "number"
        ) {
          resolvedXg = ev.xg;
          break;
        }
      }
    }

    if (resolvedXg === null && matchAnalytics) {
      const shotEntry = matchAnalytics.shot_map.find(
        (s) =>
          s.event_id === matchedGoal!.event_id ||
          (s.is_goal &&
            s.team === (matchedGoal!.team ?? TeamSide.HOME) &&
            Math.abs(s.tick - matchedGoal!.tick) <= 30)
      );
      if (shotEntry) {
        resolvedXg = shotEntry.xg;
      }
    }

    return {
      event: matchedGoal,
      teamName: teamInfo.name,
      teamColor: teamInfo.primary_color,
      scorerLabel,
      clockText: formatMatchClock(matchedGoal.match_clock_seconds),
      xg: resolvedXg,
    };
  }, [activeMatchDetail, matchEvents, currentTime, matchAnalytics]);

  if (!activeGoal) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="goal-broadcast-banner"
      className="pointer-events-none flex items-center gap-3 rounded-xl border border-[#22C55E]/45 bg-[#0B0D10]/92 px-3.5 py-2 shadow-[0_12px_36px_rgba(0,0,0,0.78)] backdrop-blur-xl"
    >
      <span
        aria-hidden="true"
        className="h-6 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: activeGoal.teamColor }}
      />

      <span className="fv-telemetry rounded-md border border-[#22C55E]/50 bg-[#22C55E]/20 px-2 py-0.5 text-[11px] font-bold tracking-wider text-[#86EFAC]">
        GOAL
      </span>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs">
        <span
          data-testid="goal-banner-team"
          className="font-semibold tracking-tight text-white"
        >
          {activeGoal.teamName}
        </span>

        {activeGoal.scorerLabel ? (
          <>
            <span className="text-zinc-600">·</span>
            <span
              data-testid="goal-banner-scorer"
              className="font-medium text-zinc-200"
            >
              {activeGoal.scorerLabel}
            </span>
          </>
        ) : null}

        <span className="text-zinc-600">·</span>
        <span
          data-testid="goal-banner-clock"
          className="fv-telemetry font-semibold text-[#7DD3FC]"
        >
          {activeGoal.clockText}
        </span>

        {activeGoal.xg !== null ? (
          <>
            <span className="text-zinc-600">·</span>
            <span
              data-testid="goal-banner-xg"
              className="fv-telemetry text-[11px] font-medium text-[#22C55E]"
            >
              {activeGoal.xg.toFixed(2)} xG
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}
