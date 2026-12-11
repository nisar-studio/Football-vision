import { type ChangeEvent, useEffect, useMemo } from "react";
import {
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  PLAYBACK_SPEEDS,
  usePlaybackStore,
} from "../../store/usePlaybackStore";
import { type MatchEvent, MatchEventType } from "../../types/matchContract";
import { formatMatchClock } from "./ScoreboardHUD";

const RULE_INCIDENT_TYPES = new Set<MatchEventType>([
  MatchEventType.OFFSIDE,
  MatchEventType.FOUL,
  MatchEventType.PENALTY,
  MatchEventType.YELLOW_CARD,
  MatchEventType.RED_CARD,
]);

const CARD_ONLY_TYPES = new Set<MatchEventType>([
  MatchEventType.YELLOW_CARD,
  MatchEventType.RED_CARD,
]);

interface TimelinePin {
  event: MatchEvent;
  kind: "goal" | "shot" | "incident";
  accentHex: string;
  label: string;
}

export function PlaybackBar() {
  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
  const matchList = usePlaybackStore((state) => state.matchList);
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const isPlaying = usePlaybackStore((state) => state.isPlaying);
  const playbackSpeed = usePlaybackStore((state) => state.playbackSpeed);
  const currentTime = usePlaybackStore((state) => state.currentTime);
  const durationSeconds = usePlaybackStore((state) => state.durationSeconds);
  const loadedChunksCount = usePlaybackStore(
    (state) => state.loadedChunksCount
  );
  const totalChunks = usePlaybackStore((state) => state.totalChunks);
  const isLoadingMatch = usePlaybackStore((state) => state.isLoadingMatch);
  const isSimulating = usePlaybackStore((state) => state.isSimulating);
  const playbackError = usePlaybackStore((state) => state.playbackError);

  const seekTo = usePlaybackStore((state) => state.seekTo);
  const togglePlay = usePlaybackStore((state) => state.togglePlay);
  const setPlaybackSpeed = usePlaybackStore((state) => state.setPlaybackSpeed);
  const restartMatch = usePlaybackStore((state) => state.restartMatch);
  const loadMatch = usePlaybackStore((state) => state.loadMatch);
  const runNewSimulation = usePlaybackStore((state) => state.runNewSimulation);
  const inspectIncident = usePlaybackStore((state) => state.inspectIncident);
  const clearPlaybackError = usePlaybackStore(
    (state) => state.clearPlaybackError
  );

  // Keyboard shortcut: Space toggles Play/Pause when match is loaded
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") return;
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      if (
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON" ||
        tag === "A" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (
        tag === "INPUT" &&
        (target as HTMLInputElement).type !== "range"
      ) {
        return;
      }

      if (!usePlaybackStore.getState().activeMatchId) return;
      event.preventDefault();
      usePlaybackStore.getState().togglePlay();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const timelinePins = useMemo<TimelinePin[]>(() => {
    const keyIncidentTicks = new Map<number, MatchEvent>();
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (ev.is_key_incident || ev.verdict != null) {
        keyIncidentTicks.set(ev.tick, ev);
      }
    }

    const pins: TimelinePin[] = [];
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];

      if (ev.event_type === MatchEventType.GOAL) {
        pins.push({
          event: ev,
          kind: "goal",
          accentHex: "#22C55E",
          label: `${formatMatchClock(ev.match_clock_seconds)} · GOAL: ${ev.description}`,
        });
        continue;
      }

      if (ev.event_type === MatchEventType.SHOT) {
        pins.push({
          event: ev,
          kind: "shot",
          accentHex: "#00A3FF",
          label: `${formatMatchClock(ev.match_clock_seconds)} · SHOT: ${ev.description}`,
        });
        continue;
      }

      const isIncident =
        Boolean(ev.is_key_incident) ||
        ev.verdict != null ||
        RULE_INCIDENT_TYPES.has(ev.event_type);

      if (!isIncident) continue;

      // Collapse companion card events sharing the exact tick of a rich key incident
      const sameTickKey = keyIncidentTicks.get(ev.tick);
      if (
        sameTickKey &&
        sameTickKey.event_id !== ev.event_id &&
        CARD_ONLY_TYPES.has(ev.event_type)
      ) {
        continue;
      }

      const sanction = ev.verdict?.key_metrics?.sanction;
      const accentHex =
        sanction === "RED_CARD" || ev.event_type === MatchEventType.RED_CARD
          ? "#EF4444"
          : sanction === "YELLOW_CARD" ||
              ev.event_type === MatchEventType.YELLOW_CARD
            ? "#F59E0B"
            : ev.event_type === MatchEventType.OFFSIDE
              ? "#EF4444"
              : "#00A3FF";

      const lawSuffix = ev.verdict?.cited_laws?.length
        ? ` [${ev.verdict.cited_laws.join(", ")}]`
        : "";

      pins.push({
        event: ev,
        kind: "incident",
        accentHex,
        label: `${formatMatchClock(ev.match_clock_seconds)} · VAR INCIDENT (${ev.event_type})${lawSuffix}: ${ev.description}`,
      });
    }

    return pins;
  }, [matchEvents]);

  const safeDuration = Math.max(durationSeconds, 0);
  const progressPercent =
    safeDuration > 0
      ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100))
      : 0;
  const bufferedPercent =
    totalChunks > 0
      ? Math.min(100, Math.max(0, (loadedChunksCount / totalChunks) * 100))
      : 0;

  const handleScrubChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextSeconds = Number(event.target.value);
    if (!Number.isNaN(nextSeconds)) {
      seekTo(nextSeconds);
    }
  };

  const busy = isSimulating || isLoadingMatch;

  return (
    <div
      data-testid="playback-bar"
      className="fv-glass pointer-events-auto w-full max-w-4xl rounded-2xl px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.72)]"
    >
      {playbackError ? (
        <div
          role="alert"
          data-testid="playback-error-banner"
          className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-200"
        >
          <span>{playbackError}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={clearPlaybackError}
            className="rounded p-0.5 text-red-300 hover:bg-red-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Clickable Event Marker Rail (Goals, Shots, VAR Incidents) + Scrubbing Range Slider */}
      <div className="space-y-1">
        {activeMatchId && safeDuration > 0 && timelinePins.length > 0 ? (
          <div
            aria-label="Match timeline event markers"
            data-testid="timeline-event-markers"
            className="relative h-4 w-full"
          >
            {timelinePins.map((pin) => {
              const ev = pin.event;
              const pct = Math.min(
                99.2,
                Math.max(0.8, (ev.match_clock_seconds / safeDuration) * 100)
              );

              if (pin.kind === "incident") {
                return (
                  <button
                    key={ev.event_id}
                    type="button"
                    data-testid="event-marker-incident"
                    data-event-id={ev.event_id}
                    data-event-type={ev.event_type}
                    data-event-time={ev.match_clock_seconds.toFixed(1)}
                    title={pin.label}
                    aria-label={pin.label}
                    onClick={() => {
                      if (activeMatchId) {
                        void inspectIncident(activeMatchId, ev.event_id, {
                          freezeAtKeyFrame: true,
                        });
                      }
                    }}
                    style={{
                      left: `${pct}%`,
                      backgroundColor: pin.accentHex,
                    }}
                    className="absolute top-1/2 z-20 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border border-white shadow-[0_0_10px_rgba(255,255,255,0.45)] transition-transform hover:scale-125 focus-visible:scale-125"
                  />
                );
              }

              const isGoal = pin.kind === "goal";
              return (
                <button
                  key={ev.event_id}
                  type="button"
                  data-testid={`event-marker-${ev.event_type.toLowerCase()}`}
                  data-event-type={ev.event_type}
                  data-event-time={ev.match_clock_seconds.toFixed(1)}
                  title={pin.label}
                  aria-label={`Jump to ${ev.event_type.toLowerCase()} at ${formatMatchClock(ev.match_clock_seconds)}`}
                  onClick={() => seekTo(ev.match_clock_seconds)}
                  style={{ left: `${pct}%` }}
                  className={`absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform hover:scale-125 focus-visible:scale-125 ${
                    isGoal
                      ? "h-3 w-3 border border-white bg-[#22C55E] shadow-[0_0_8px_rgba(34,197,94,0.85)]"
                      : "h-2 w-2 border border-[#00A3FF]/80 bg-[#00A3FF]/80"
                  }`}
                />
              );
            })}
          </div>
        ) : null}

        <div className="relative flex h-5 items-center">
          {/* Background Track & Buffer/Progress Fill */}
          <div className="pointer-events-none absolute inset-x-0 h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-white/15 transition-all duration-200"
              style={{ width: `${bufferedPercent}%` }}
            />
            <div
              className="absolute inset-y-0 left-0 bg-[#00A3FF]"
              style={{ width: `${progressPercent}%` }}
            />
          </div>

          <input
            type="range"
            aria-label="Match timeline scrubber"
            aria-valuetext={`${formatMatchClock(currentTime)} of ${formatMatchClock(safeDuration)}`}
            data-testid="playback-scrubber"
            min={0}
            max={safeDuration > 0 ? safeDuration : 1}
            step={0.1}
            value={safeDuration > 0 ? currentTime : 0}
            disabled={!activeMatchId || safeDuration <= 0}
            onChange={handleScrubChange}
            className="relative z-10 h-5 w-full cursor-pointer appearance-none bg-transparent accent-[#00A3FF] disabled:cursor-not-allowed disabled:opacity-45 [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-[#00A3FF] [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_0_8px_rgba(0,163,255,0.75)]"
          />
        </div>
      </div>

      {/* Controls Row */}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="playback-play-pause-btn"
            aria-label={isPlaying ? "Pause playback (Space)" : "Play playback (Space)"}
            aria-pressed={isPlaying}
            disabled={!activeMatchId || isLoadingMatch}
            onClick={togglePlay}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white transition-colors hover:border-[#00A3FF]/50 hover:bg-[#00A3FF]/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            data-testid="playback-restart-btn"
            aria-label="Restart match from kickoff"
            disabled={!activeMatchId || isLoadingMatch}
            onClick={restartMatch}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-zinc-300 transition-colors hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <span
            data-testid="playback-clock"
            className="fv-telemetry pl-1 text-xs text-zinc-200"
          >
            {formatMatchClock(currentTime)}{" "}
            <span className="text-zinc-500">
              / {formatMatchClock(safeDuration)}
            </span>
          </span>

          {activeMatchId && totalChunks > 0 ? (
            <span className="fv-telemetry hidden rounded border border-white/10 bg-[#050505]/70 px-1.5 py-0.5 text-[10px] text-zinc-400 md:inline-block">
              {loadedChunksCount}/{totalChunks} CHUNKS
            </span>
          ) : null}
        </div>

        {/* Speed Selector */}
        <div
          role="group"
          aria-label="Playback speed"
          data-testid="playback-speed-group"
          className="inline-flex items-center rounded-full border border-white/10 bg-[#050505]/80 p-0.5"
        >
          {PLAYBACK_SPEEDS.map((speed) => {
            const active = playbackSpeed === speed;
            return (
              <button
                key={speed}
                type="button"
                aria-pressed={active}
                data-speed={speed}
                onClick={() => setPlaybackSpeed(speed)}
                className={`fv-telemetry rounded-full px-2 py-1 text-[11px] transition-colors ${
                  active
                    ? "bg-[#00A3FF]/25 text-white"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {speed}x
              </button>
            );
          })}
        </div>

        {/* Saved Matches Dropdown (Real Persisted DB Matches Only) + Simulate Trigger */}
        <div className="flex items-center gap-2">
          {matchList.length > 0 ? (
            <select
              aria-label="Select persisted simulation"
              data-testid="persisted-match-select"
              value={activeMatchId ?? ""}
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) {
                  void loadMatch(e.target.value);
                }
              }}
              className="fv-telemetry hidden max-w-[200px] rounded-full border border-white/12 bg-[#050505]/90 px-2.5 py-1.5 text-[11px] text-zinc-200 disabled:opacity-50 lg:inline-block"
            >
              {matchList.map((m) => (
                <option key={m.match_id} value={m.match_id}>
                  {m.home_score}-{m.away_score} · {m.title}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            data-testid="run-simulation-btn"
            disabled={busy}
            onClick={() => {
              void runNewSimulation();
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#00A3FF]/50 bg-[#00A3FF]/20 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(0,163,255,0.22)] transition-colors hover:bg-[#00A3FF]/30 disabled:cursor-wait disabled:opacity-60"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00A3FF]" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#00A3FF]" />
            )}
            <span>
              {isSimulating
                ? "Simulating..."
                : isLoadingMatch
                  ? "Loading..."
                  : "Run New Simulation"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
