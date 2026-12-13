import { useMemo, useState } from "react";
import {
  Camera,
  Check,
  Loader2,
  Radar,
  RotateCcw,
  X,
} from "lucide-react";
import { STARTING_TWENTY_TWO } from "../../engine3d/entities/formationPresets";
import { CameraPreset, usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import type {
  ShotMapEntry,
  ShotOutcome,
  TacticalOverlayFlags,
  TacticalScope,
} from "../../types/analytics";
import { TeamSide } from "../../types/matchContract";
import { formatMatchClock } from "../arena/ScoreboardHUD";

interface LayerControlSpec {
  key: keyof TacticalOverlayFlags;
  label: string;
  hint: string;
}

const LAYER_CONTROLS: readonly LayerControlSpec[] = [
  {
    key: "heatmap",
    label: "Heatmap",
    hint: "21×14 Spatial Density",
  },
  {
    key: "passingNetwork",
    label: "Passing Network",
    hint: "Avg Pos & Pass Edges",
  },
  {
    key: "movementTrails",
    label: "Movement Trails",
    hint: "5s Kinematic Ribbons",
  },
  {
    key: "shotMap",
    label: "Shot Map",
    hint: "Geometric xG Markers",
  },
  {
    key: "pitchControl",
    label: "Live Pitch Control",
    hint: "60Hz Voronoi Dominance",
  },
  {
    key: "shotArcs",
    label: "3D Shot Arcs",
    hint: "Flight Tube, Speed & xG",
  },
  {
    key: "defensiveLines",
    label: "Defensive Block Lines",
    hint: "Live Back-4 & Midfield Elasticity",
  },
];

const SCOPE_OPTIONS: readonly { value: TacticalScope; label: string }[] = [
  { value: "HOME", label: "Home" },
  { value: "AWAY", label: "Away" },
  { value: "SELECTED_PLAYER", label: "Selected Player" },
];

const SHOT_COLOR_BY_OUTCOME: Record<ShotOutcome, string> = {
  GOAL: "#22C55E",
  SAVED: "#00A3FF",
  OFF_TARGET: "#71717A",
};

function ComparisonBarRow({
  label,
  homeDisplay,
  awayDisplay,
  homeNumeric,
  awayNumeric,
}: {
  label: string;
  homeDisplay: string;
  awayDisplay: string;
  homeNumeric: number;
  awayNumeric: number;
}) {
  const sum = homeNumeric + awayNumeric;
  const homePct = sum > 0 ? (homeNumeric / sum) * 100 : 0;
  const awayPct = sum > 0 ? 100 - homePct : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="fv-telemetry w-16 text-left font-semibold text-[#7DD3FC]">
          {homeDisplay}
        </span>
        <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
          {label}
        </span>
        <span className="fv-telemetry w-16 text-right font-semibold text-zinc-100">
          {awayDisplay}
        </span>
      </div>

      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
        {sum > 0 ? (
          <>
            <div
              className="h-full bg-[#00A3FF] transition-[width] duration-300"
              style={{ width: `${homePct}%` }}
            />
            <div
              className="h-full bg-zinc-200/80 transition-[width] duration-300"
              style={{ width: `${awayPct}%` }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function TacticalPanel() {
  const tacticalPanelOpen = useUIStore((state) => state.tacticalPanelOpen);
  const setTacticalPanelOpen = useUIStore(
    (state) => state.setTacticalPanelOpen
  );
  const tacticalScope = useUIStore((state) => state.tacticalScope);
  const setTacticalScope = useUIStore((state) => state.setTacticalScope);
  const tacticalOverlays = useUIStore((state) => state.tacticalOverlays);
  const toggleTacticalOverlay = useUIStore(
    (state) => state.toggleTacticalOverlay
  );
  const clearTacticalOverlays = useUIStore(
    (state) => state.clearTacticalOverlays
  );
  const matchAnalytics = useUIStore((state) => state.matchAnalytics);
  const isAnalyticsLoading = useUIStore((state) => state.isAnalyticsLoading);
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const selectPlayer = useUIStore((state) => state.selectPlayer);

  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
  const activeMatchDetail = usePlaybackStore(
    (state) => state.activeMatchDetail
  );
  const cameraPreset = usePlaybackStore((state) => state.cameraPreset);
  const setCameraPreset = usePlaybackStore((state) => state.setCameraPreset);
  const currentTime = usePlaybackStore((state) => state.currentTime);
  const seekTo = usePlaybackStore((state) => state.seekTo);

  const [hoveredShot, setHoveredShot] = useState<ShotMapEntry | null>(null);

  const playerLookup = useMemo(() => {
    const map = new Map<
      string,
      { fullName: string; jerseyNumber: number; team: TeamSide }
    >();
    for (const p of STARTING_TWENTY_TWO) {
      map.set(p.id, {
        fullName: p.fullName,
        jerseyNumber: p.jerseyNumber,
        team: p.team,
      });
    }
    if (activeMatchDetail) {
      for (const p of activeMatchDetail.players) {
        map.set(p.player_id, {
          fullName: p.full_name,
          jerseyNumber: p.jersey_number,
          team: p.team,
        });
      }
    }
    return map;
  }, [activeMatchDetail]);

  if (!tacticalPanelOpen) {
    return null;
  }

  const anyOverlayActive =
    tacticalOverlays.heatmap ||
    tacticalOverlays.passingNetwork ||
    tacticalOverlays.movementTrails ||
    tacticalOverlays.shotMap ||
    tacticalOverlays.pitchControl ||
    tacticalOverlays.defensiveLines;

  const selectedPlayerInfo = selectedPlayerId
    ? playerLookup.get(selectedPlayerId)
    : undefined;

  const homeLabel = activeMatchDetail?.home_team.short_code ?? "HOM";
  const awayLabel = activeMatchDetail?.away_team.short_code ?? "AWY";
  const isTopCam = cameraPreset === CameraPreset.TACTICAL_TOP;

  const resolveShotPlayerName = (shot: ShotMapEntry): string => {
    if (shot.player_id) {
      const info = playerLookup.get(shot.player_id);
      if (info) {
        return `#${info.jerseyNumber} ${info.fullName}`;
      }
      return shot.player_id;
    }
    return shot.team === TeamSide.HOME ? "Home Team" : "Away Team";
  };

  const formatShotMinute = (seconds: number): string => {
    const minute = Math.floor(seconds / 60) + 1;
    return `${formatMatchClock(seconds)} (${minute}')`;
  };

  return (
    <aside
      aria-label="Tactical Vision HUD"
      data-testid="tactical-panel"
      className="pointer-events-auto absolute right-3 top-16 z-20 flex max-h-[calc(100%-188px)] w-[344px] max-w-[calc(100%-24px)] flex-col gap-3 overflow-y-auto rounded-2xl border border-white/14 bg-[#0E0E10]/88 p-3.5 shadow-[0_16px_44px_rgba(0,0,0,0.82)] backdrop-blur-xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] pb-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#00A3FF]/35 bg-[#00A3FF]/15 text-[#00A3FF]">
            <Radar className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-semibold tracking-tight text-white">
              Tactical Vision
            </h2>
            <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
              {matchAnalytics
                ? `${matchAnalytics.data_source} · ${matchAnalytics.total_ticks_analyzed} TICKS`
                : activeMatchId
                  ? "SYNCING TELEMETRY"
                  : "STANDBY · NO MATCH"}
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-label="Close Tactical Vision panel"
          data-testid="tactical-panel-close"
          onClick={() => setTacticalPanelOpen(false)}
          className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Section A: 3D Pitch Layer Controls */}
      <section className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#050505]/70 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
            3D Pitch Layer Controls
          </span>
          {anyOverlayActive ? (
            <button
              type="button"
              data-testid="clear-tactical-layers-btn"
              onClick={clearTacticalOverlays}
              className="fv-telemetry inline-flex items-center gap-1 text-[10px] text-zinc-400 transition-colors hover:text-white"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              <span>Clear</span>
            </button>
          ) : null}
        </div>

        {/* Scope Selector: Home | Away | Selected Player */}
        <div
          role="group"
          aria-label="Tactical overlay scope"
          data-testid="tactical-scope-selector"
          className="grid grid-cols-3 gap-1 rounded-lg border border-white/10 bg-[#0B0B0D] p-1"
        >
          {SCOPE_OPTIONS.map((opt) => {
            const active = tacticalScope === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                data-testid={`tactical-scope-${opt.value}`}
                onClick={() => setTacticalScope(opt.value)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-[#00A3FF]/20 text-white shadow-[inset_0_0_0_1px_rgba(0,163,255,0.45)]"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Selected Player Pill / Prompt */}
        {selectedPlayerInfo ? (
          <div
            data-testid="tactical-selected-player-pill"
            className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px]"
          >
            <span className="truncate text-amber-100">
              <span className="fv-telemetry mr-1.5 text-amber-300">
                {selectedPlayerInfo.team} #{selectedPlayerInfo.jerseyNumber}
              </span>{" "}
              {selectedPlayerInfo.fullName}
            </span>
            <button
              type="button"
              onClick={() => selectPlayer(null)}
              className="fv-telemetry shrink-0 text-[10px] text-amber-300 hover:text-white"
            >
              Clear
            </button>
          </div>
        ) : tacticalScope === "SELECTED_PLAYER" ? (
          <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 text-[11px] text-zinc-400">
            Click any player on the 3D pitch to isolate their heatmap and 5s
            trail.
          </p>
        ) : null}

        {/* Layer Toggle Switches */}
        <div className="space-y-1.5">
          {LAYER_CONTROLS.map((layer) => {
            const checked = tacticalOverlays[layer.key];
            return (
              <button
                key={layer.key}
                type="button"
                role="switch"
                aria-checked={checked}
                data-testid={`toggle-overlay-${layer.key}`}
                onClick={() => toggleTacticalOverlay(layer.key)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                  checked
                    ? "border-[#00A3FF]/45 bg-[#00A3FF]/12"
                    : "border-white/[0.07] bg-[#0B0B0D]/80 hover:border-white/15"
                }`}
              >
                <div>
                  <p className="text-xs font-medium text-zinc-100">
                    {layer.label}
                  </p>
                  <p className="fv-telemetry text-[10px] text-zinc-500">
                    {layer.hint}
                  </p>
                </div>

                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                    checked
                      ? "border-[#00A3FF] bg-[#00A3FF]/80"
                      : "border-white/15 bg-zinc-800"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      checked ? "translate-x-4" : "translate-x-0.5"
                    }`}
                  />
                </span>
              </button>
            );
          })}
        </div>

        {/* One-Click Top-Down Camera Shortcut */}
        <button
          type="button"
          data-testid="tactical-top-cam-btn"
          onClick={() => setCameraPreset(CameraPreset.TACTICAL_TOP)}
          className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
            isTopCam
              ? "border-[#22C55E]/45 bg-[#22C55E]/15 text-[#86EFAC]"
              : "border-white/12 bg-white/[0.04] text-zinc-200 hover:border-[#00A3FF]/45 hover:bg-[#00A3FF]/12 hover:text-white"
          }`}
        >
          {isTopCam ? (
            <Check className="h-3.5 w-3.5 text-[#22C55E]" />
          ) : (
            <Camera className="h-3.5 w-3.5 text-[#00A3FF]" />
          )}
          <span>
            {isTopCam
              ? "Tactical Top Cam Active"
              : "Switch to Tactical Top Cam"}
          </span>
        </button>
      </section>

      {/* Section B: Match Telemetry Comparison */}
      <section className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#050505]/70 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
            Match Telemetry Comparison
          </span>
          {matchAnalytics ? (
            <div className="fv-telemetry flex items-center gap-2 text-[10px]">
              <span className="inline-flex items-center gap-1 text-[#7DD3FC]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#00A3FF]" />
                {homeLabel}
              </span>
              <span className="text-zinc-600">/</span>
              <span className="inline-flex items-center gap-1 text-zinc-200">
                <span className="h-1.5 w-1.5 rounded-full bg-zinc-200" />
                {awayLabel}
              </span>
            </div>
          ) : null}
        </div>

        {!activeMatchId ? (
          <p className="py-2 text-xs text-zinc-400">
            Run a match simulation or Rule Vision scenario to inspect
            deterministic team comparison metrics.
          </p>
        ) : isAnalyticsLoading && !matchAnalytics ? (
          <div className="flex items-center justify-center gap-2 py-4 text-xs text-zinc-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00A3FF]" />
            <span>Computing tactical analytics...</span>
          </div>
        ) : matchAnalytics ? (
          <div data-testid="tactical-comparison-bars" className="space-y-2.5">
            <ComparisonBarRow
              label="Possession"
              homeDisplay={`${matchAnalytics.home_stats.possession_pct.toFixed(1)}%`}
              awayDisplay={`${matchAnalytics.away_stats.possession_pct.toFixed(1)}%`}
              homeNumeric={matchAnalytics.home_stats.possession_pct}
              awayNumeric={matchAnalytics.away_stats.possession_pct}
            />
            <ComparisonBarRow
              label="Expected Goals (xG)"
              homeDisplay={matchAnalytics.xg_home.toFixed(2)}
              awayDisplay={matchAnalytics.xg_away.toFixed(2)}
              homeNumeric={matchAnalytics.xg_home}
              awayNumeric={matchAnalytics.xg_away}
            />
            <ComparisonBarRow
              label="Total Shots"
              homeDisplay={String(matchAnalytics.home_stats.shots)}
              awayDisplay={String(matchAnalytics.away_stats.shots)}
              homeNumeric={matchAnalytics.home_stats.shots}
              awayNumeric={matchAnalytics.away_stats.shots}
            />
            <ComparisonBarRow
              label="Passes Completed"
              homeDisplay={String(matchAnalytics.home_stats.total_passes)}
              awayDisplay={String(matchAnalytics.away_stats.total_passes)}
              homeNumeric={matchAnalytics.home_stats.total_passes}
              awayNumeric={matchAnalytics.away_stats.total_passes}
            />
            <ComparisonBarRow
              label="Fouls Committed"
              homeDisplay={String(matchAnalytics.home_stats.fouls_committed)}
              awayDisplay={String(matchAnalytics.away_stats.fouls_committed)}
              homeNumeric={matchAnalytics.home_stats.fouls_committed}
              awayNumeric={matchAnalytics.away_stats.fouls_committed}
            />
            <ComparisonBarRow
              label="Offsides"
              homeDisplay={String(matchAnalytics.home_stats.offsides)}
              awayDisplay={String(matchAnalytics.away_stats.offsides)}
              homeNumeric={matchAnalytics.home_stats.offsides}
              awayNumeric={matchAnalytics.away_stats.offsides}
            />
          </div>
        ) : (
          <p className="py-2 text-xs text-zinc-400">
            Analytics unavailable for this match session.
          </p>
        )}
      </section>

      {/* Section C: Interactive 2D Mini Shot Map */}
      <section className="space-y-2 rounded-xl border border-white/[0.08] bg-[#050505]/70 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
            Interactive 2D Shot Map
          </span>
          <span className="fv-telemetry text-[10px] text-zinc-400">
            {matchAnalytics
              ? `${matchAnalytics.shot_map.length} SHOTS`
              : "0 SHOTS"}
          </span>
        </div>

        {!matchAnalytics || matchAnalytics.shot_map.length === 0 ? (
          <div
            data-testid="shot-map-empty-state"
            className="flex flex-col items-center justify-center rounded-lg border border-dashed border-white/10 bg-[#08080A] px-3 py-5 text-center"
          >
            <p className="fv-telemetry text-[11px] text-zinc-400">
              0 shots recorded in this match
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="overflow-hidden rounded-lg border border-white/10 bg-[#0A130D] p-1.5">
              <svg
                role="img"
                aria-label="2D Mini Pitch Shot Map"
                data-testid="tactical-mini-shot-svg"
                viewBox="-54 -35.5 108 71"
                className="block h-auto w-full select-none"
              >
                {/* Pitch outer turf boundary (105m x 68m) */}
                <rect
                  x={-52.5}
                  y={-34}
                  width={105}
                  height={68}
                  fill="#0D1D13"
                  stroke="rgba(255,255,255,0.22)"
                  strokeWidth={0.5}
                />
                {/* Halfway line & Center circle */}
                <line
                  x1={0}
                  y1={-34}
                  x2={0}
                  y2={34}
                  stroke="rgba(255,255,255,0.2)"
                  strokeWidth={0.45}
                />
                <circle
                  cx={0}
                  cy={0}
                  r={9.15}
                  fill="none"
                  stroke="rgba(255,255,255,0.2)"
                  strokeWidth={0.45}
                />
                <circle cx={0} cy={0} r={0.55} fill="rgba(255,255,255,0.35)" />

                {/* Left (Home Defended) & Right (Away Defended) Penalty Areas */}
                <rect
                  x={-52.5}
                  y={-20.16}
                  width={16.5}
                  height={40.32}
                  fill="none"
                  stroke="rgba(255,255,255,0.2)"
                  strokeWidth={0.45}
                />
                <rect
                  x={36}
                  y={-20.16}
                  width={16.5}
                  height={40.32}
                  fill="none"
                  stroke="rgba(255,255,255,0.2)"
                  strokeWidth={0.45}
                />
                {/* Goal areas */}
                <rect
                  x={-52.5}
                  y={-9.16}
                  width={5.5}
                  height={18.32}
                  fill="none"
                  stroke="rgba(255,255,255,0.16)"
                  strokeWidth={0.4}
                />
                <rect
                  x={47}
                  y={-9.16}
                  width={5.5}
                  height={18.32}
                  fill="none"
                  stroke="rgba(255,255,255,0.16)"
                  strokeWidth={0.4}
                />
                {/* Goal mouths */}
                <line
                  x1={-52.5}
                  y1={-3.66}
                  x2={-52.5}
                  y2={3.66}
                  stroke="#E4E4E7"
                  strokeWidth={1.1}
                />
                <line
                  x1={52.5}
                  y1={-3.66}
                  x2={52.5}
                  y2={3.66}
                  stroke="#E4E4E7"
                  strokeWidth={1.1}
                />

                {/* Active / Hovered Shot Trajectory Vector (kept separate so hit bounding box never shifts) */}
                {matchAnalytics.shot_map.map((shot) => {
                  const isHovered = hoveredShot?.event_id === shot.event_id;
                  const isAtClock =
                    Math.abs(currentTime - shot.match_clock_seconds) <= 0.25;
                  if (!isHovered && !isAtClock) return null;
                  const color = SHOT_COLOR_BY_OUTCOME[shot.outcome];
                  const targetX = shot.team === TeamSide.HOME ? 52.5 : -52.5;
                  return (
                    <line
                      key={`vec-${shot.event_id}`}
                      x1={shot.x}
                      y1={shot.z}
                      x2={targetX}
                      y2={0}
                      stroke={color}
                      strokeWidth={0.55}
                      strokeDasharray="1.6 1.2"
                      strokeOpacity={0.78}
                      pointerEvents="none"
                    />
                  );
                })}

                {/* Interactive Shot Dots */}
                {matchAnalytics.shot_map.map((shot) => {
                  const color = SHOT_COLOR_BY_OUTCOME[shot.outcome];
                  const radius = 1.2 + Math.sqrt(Math.max(0.01, shot.xg)) * 2.6;
                  const isHovered = hoveredShot?.event_id === shot.event_id;
                  const isAtClock =
                    Math.abs(currentTime - shot.match_clock_seconds) <= 0.25;
                  const label = `${resolveShotPlayerName(shot)}, ${formatShotMinute(shot.match_clock_seconds)}, ${shot.outcome.replace("_", " ")}, xG ${shot.xg.toFixed(2)}`;

                  return (
                    <g
                      key={shot.event_id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Seek to shot: ${label}`}
                      data-testid={`mini-shot-${shot.event_id}`}
                      data-shot-clock={shot.match_clock_seconds}
                      className="cursor-pointer outline-none"
                      onMouseEnter={() => setHoveredShot(shot)}
                      onMouseLeave={() => setHoveredShot(null)}
                      onFocus={() => setHoveredShot(shot)}
                      onBlur={() => setHoveredShot(null)}
                      onClick={() => seekTo(shot.match_clock_seconds)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          seekTo(shot.match_clock_seconds);
                        }
                      }}
                    >
                      <circle
                        cx={shot.x}
                        cy={shot.z}
                        r={Math.max(4.5, radius + 2)}
                        fill="transparent"
                      />
                      <circle
                        cx={shot.x}
                        cy={shot.z}
                        r={radius + (isHovered || isAtClock ? 0.8 : 0)}
                        fill={color}
                        fillOpacity={shot.is_goal ? 0.88 : 0.65}
                        stroke={isHovered || isAtClock ? "#FFFFFF" : color}
                        strokeWidth={isHovered || isAtClock ? 0.7 : 0.45}
                      />
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Hover Tooltip / Telemetry Readout */}
            {hoveredShot ? (
              <div
                data-testid="shot-map-hover-tooltip"
                className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg border border-white/14 bg-[#0B0B0D] px-2.5 py-1.5 text-[11px]"
              >
                <span className="font-medium text-white">
                  {resolveShotPlayerName(hoveredShot)}
                </span>
                <div className="fv-telemetry flex items-center gap-2 text-[10px]">
                  <span className="text-zinc-300">
                    {formatShotMinute(hoveredShot.match_clock_seconds)}
                  </span>
                  <span
                    className="font-semibold"
                    style={{ color: SHOT_COLOR_BY_OUTCOME[hoveredShot.outcome] }}
                  >
                    {hoveredShot.outcome.replace("_", " ")}
                  </span>
                  <span className="rounded border border-white/12 bg-white/[0.05] px-1.5 py-0.5 text-white">
                    xG {hoveredShot.xg.toFixed(3)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                <span>Hover dot for xG · Click to seek timeline</span>
                <div className="fv-telemetry flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-[#22C55E]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" />
                    GOAL
                  </span>
                  <span className="inline-flex items-center gap-1 text-[#00A3FF]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#00A3FF]" />
                    SAVE
                  </span>
                  <span className="inline-flex items-center gap-1 text-zinc-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" />
                    OFF
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </aside>
  );
}
