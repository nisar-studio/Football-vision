import { useEffect, useRef, useState } from "react";
import { Activity, ArrowLeft, Camera, Radar, Sparkles, Tag } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArenaCanvas,
  type SelectedPlayerTelemetry,
} from "../engine3d/ArenaCanvas";
import { FSMAnimationState } from "../engine3d/entities/animationFSM";
import { STARTING_TWENTY_TWO } from "../engine3d/entities/formationPresets";
import { PlaybackBar } from "../features/arena/PlaybackBar";
import { GoalBroadcastBanner } from "../features/arena/GoalBroadcastBanner";
import { PlayerInspectorCard } from "../features/arena/PlayerInspectorCard";
import { ScoreboardHUD } from "../features/arena/ScoreboardHUD";
import { IncidentReplayHUD } from "../features/ruleVision/IncidentReplayHUD";
import { ScenarioLauncher } from "../features/ruleVision/ScenarioLauncher";
import { AIAnalystDrawer } from "../features/aiAnalyst/AIAnalystDrawer";
import { TacticalPanel } from "../features/tacticalVision/TacticalPanel";
import {
  CameraPreset,
  GraphicsQuality,
  usePlaybackStore,
} from "../store/usePlaybackStore";
import { useUIStore } from "../store/useUIStore";

const CAMERA_PRESET_BUTTONS: Array<{
  preset: CameraPreset;
  label: string;
}> = [
  { preset: CameraPreset.BROADCAST, label: "Broadcast" },
  { preset: CameraPreset.TACTICAL_TOP, label: "Tactical Top" },
  { preset: CameraPreset.TOUCHLINE_VAR, label: "VAR Touchline" },
  { preset: CameraPreset.GOAL_END, label: "Goal End" },
];

const QUALITY_OPTIONS: Array<{
  value: GraphicsQuality;
  label: string;
}> = [
  { value: GraphicsQuality.HIGH, label: "High" },
  { value: GraphicsQuality.MEDIUM, label: "Medium" },
  { value: GraphicsQuality.LOW, label: "Low" },
];

const TEST_ANIM_STATES: FSMAnimationState[] = [
  FSMAnimationState.IDLE,
  FSMAnimationState.JOG,
  FSMAnimationState.SPRINT,
  FSMAnimationState.PASS,
  FSMAnimationState.SHOOT,
  FSMAnimationState.TACKLE,
  FSMAnimationState.STUMBLE,
  FSMAnimationState.GK_READY,
  FSMAnimationState.GK_DIVE_LEFT,
  FSMAnimationState.GK_DIVE_RIGHT,
];

export function ArenaPage() {
  const apiStatus = useUIStore((state) => state.apiStatus);
  const apiHealth = useUIStore((state) => state.apiHealth);
  const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
  const activeIncident = useUIStore((state) => state.activeIncident);
  const tacticalPanelOpen = useUIStore((state) => state.tacticalPanelOpen);
  const tacticalOverlays = useUIStore((state) => state.tacticalOverlays);
  const selectPlayer = useUIStore((state) => state.selectPlayer);
  const setActiveIncident = useUIStore((state) => state.setActiveIncident);
  const aiDrawerOpen = useUIStore((state) => state.aiDrawerOpen);
  const toggleTacticalPanel = useUIStore((state) => state.toggleTacticalPanel);
  const toggleAiDrawer = useUIStore((state) => state.toggleAiDrawer);
  const setAiDrawerOpen = useUIStore((state) => state.setAiDrawerOpen);
  const setTacticalPanelOpen = useUIStore(
    (state) => state.setTacticalPanelOpen
  );

  const cameraPreset = usePlaybackStore((state) => state.cameraPreset);
  const setCameraPreset = usePlaybackStore((state) => state.setCameraPreset);
  const graphicsQuality = usePlaybackStore((state) => state.graphicsQuality);
  const setGraphicsQuality = usePlaybackStore(
    (state) => state.setGraphicsQuality
  );
  const showJerseyBadges = usePlaybackStore((state) => state.showJerseyBadges);
  const toggleJerseyBadges = usePlaybackStore(
    (state) => state.toggleJerseyBadges
  );
  const animTestMode = usePlaybackStore((state) => state.animTestMode);
  const toggleAnimTestMode = usePlaybackStore(
    (state) => state.toggleAnimTestMode
  );
  const testPlayerId = usePlaybackStore((state) => state.testPlayerId);
  const setTestPlayerId = usePlaybackStore((state) => state.setTestPlayerId);
  const testAnimState = usePlaybackStore((state) => state.testAnimState);
  const setTestAnimState = usePlaybackStore((state) => state.setTestAnimState);
  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
  const setIsPlaying = usePlaybackStore((state) => state.setIsPlaying);
  const fetchMatchesList = usePlaybackStore((state) => state.fetchMatchesList);
  const loadMatch = usePlaybackStore((state) => state.loadMatch);
  const launchRuleScenario = usePlaybackStore(
    (state) => state.launchRuleScenario
  );

  const [searchParams] = useSearchParams();
  const requestedMatchId = searchParams.get("matchId")?.trim() || null;
  const requestedScenarioId = searchParams.get("scenario")?.trim() || null;
  const lastLaunchedScenarioRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (requestedScenarioId) {
      void fetchMatchesList();
      if (lastLaunchedScenarioRef.current !== requestedScenarioId) {
        lastLaunchedScenarioRef.current = requestedScenarioId;
        void launchRuleScenario(requestedScenarioId);
      }
    } else if (requestedMatchId) {
      lastLaunchedScenarioRef.current = null;
      void fetchMatchesList();
      if (usePlaybackStore.getState().activeMatchId !== requestedMatchId) {
        void loadMatch(requestedMatchId);
      }
    } else {
      void fetchMatchesList().then((matches) => {
        const pbState = usePlaybackStore.getState();
        if (
          cancelled ||
          matches.length === 0 ||
          pbState.activeMatchId !== null ||
          pbState.isLoadingMatch
        ) {
          return;
        }
        void loadMatch(matches[0].match_id);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [requestedMatchId, requestedScenarioId, fetchMatchesList, loadMatch, launchRuleScenario]);

  useEffect(() => {
    return () => {
      setIsPlaying(false);
      selectPlayer(null);
      setActiveIncident(null);
      setTacticalPanelOpen(false);
      setAiDrawerOpen(false);
    };
  }, [
    selectPlayer,
    setActiveIncident,
    setIsPlaying,
    setTacticalPanelOpen,
    setAiDrawerOpen,
  ]);

  const [telemetry, setTelemetry] = useState<{
    fps: number | null;
    drawCalls: number | null;
  }>({ fps: null, drawCalls: null });

  const [selectedTelemetry, setSelectedTelemetry] =
    useState<SelectedPlayerTelemetry | null>(null);

  const activeOverlayCount =
    Number(tacticalOverlays.heatmap) +
    Number(tacticalOverlays.passingNetwork) +
    Number(tacticalOverlays.movementTrails) +
    Number(tacticalOverlays.shotMap) +
    Number(tacticalOverlays.shotArcs) +
    Number(tacticalOverlays.pitchControl) +
    Number(tacticalOverlays.defensiveLines);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-1">
          <p className="fv-telemetry text-[11px] uppercase text-[#00A3FF]">
            Route: /arena · v2.0.0 · Broadcast 3D Engine &amp; Tactical Vision
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            3D Match Arena
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <ScenarioLauncher />

          <button
            type="button"
            aria-expanded={tacticalPanelOpen}
            data-testid="tactical-vision-toggle"
            onClick={toggleTacticalPanel}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-medium transition-colors ${
              tacticalPanelOpen || activeOverlayCount > 0
                ? "border-[#00A3FF]/50 bg-[#00A3FF]/20 text-white"
                : "border-white/12 bg-[#0E0E10] text-zinc-200 hover:border-[#00A3FF]/40 hover:text-white"
            }`}
          >
            <Radar className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span>Tactical Vision</span>
            {activeOverlayCount > 0 ? (
              <span className="fv-telemetry rounded-full bg-[#00A3FF]/30 px-1.5 py-0.5 text-[10px] text-[#7DD3FC]">
                {activeOverlayCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            aria-expanded={aiDrawerOpen}
            data-testid="ai-analyst-toggle"
            onClick={toggleAiDrawer}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-medium transition-colors ${
              aiDrawerOpen
                ? "border-[#00A3FF]/50 bg-[#00A3FF]/20 text-white"
                : "border-white/12 bg-[#0E0E10] text-zinc-200 hover:border-[#00A3FF]/40 hover:text-white"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span>AI Analyst</span>
          </button>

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
            aria-pressed={showJerseyBadges}
            data-testid="toggle-badges-btn"
            onClick={toggleJerseyBadges}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-medium transition-colors ${
              showJerseyBadges
                ? "border-[#00A3FF]/35 bg-[#00A3FF]/15 text-white"
                : "border-white/10 bg-[#0E0E10] text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Tag className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span>Badges</span>
          </button>

          {!activeMatchId ? (
            <button
              type="button"
              aria-pressed={animTestMode}
              data-testid="toggle-anim-test-btn"
              onClick={toggleAnimTestMode}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[11px] font-medium transition-colors ${
                animTestMode
                  ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-white"
                  : "border-white/10 bg-[#0E0E10] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Activity className="h-3.5 w-3.5 text-[#22C55E]" />
              <span>Anim Test</span>
            </button>
          ) : null}

          {/* Graphics quality selector (High | Medium | Low) */}
          <div
            role="group"
            aria-label="Graphics quality"
            data-testid="quality-selector"
            className="inline-flex items-center rounded-lg border border-white/10 bg-[#0E0E10] p-0.5"
          >
            {QUALITY_OPTIONS.map((opt) => {
              const active = graphicsQuality === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setGraphicsQuality(opt.value)}
                  className={`rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-[#00A3FF]/20 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <Link
            to="/"
            className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-2 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Overview</span>
          </Link>
        </div>
      </div>

      {/* Animation Test Mode Drawer (only shown when inspecting static formations before loading a match) */}
      {!activeMatchId && animTestMode ? (
        <div
          data-testid="anim-test-drawer"
          className="fv-surface flex flex-col gap-3 rounded-xl p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="fv-telemetry text-[11px] uppercase text-[#22C55E]">
              Animation FSM Test Mode · Procedural / GLB Ready
            </span>

            <label className="flex items-center gap-2 text-xs text-zinc-400">
              <span className="fv-telemetry text-[10px] uppercase">Player</span>
              <select
                data-testid="anim-test-player-select"
                value={testPlayerId}
                onChange={(e) => setTestPlayerId(e.target.value)}
                className="rounded-md border border-white/15 bg-[#050505] px-2.5 py-1 text-xs text-zinc-100"
              >
                {STARTING_TWENTY_TWO.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.team} #{p.jerseyNumber} {p.positionCode} ({p.fullName})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div
            data-testid="anim-test-states"
            className="flex flex-wrap gap-1.5"
          >
            {TEST_ANIM_STATES.map((st) => {
              const active = testAnimState === st;
              return (
                <button
                  key={st}
                  type="button"
                  aria-pressed={active}
                  data-anim-state={st}
                  onClick={() => setTestAnimState(st)}
                  className={`fv-telemetry rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    active
                      ? "border-[#22C55E]/50 bg-[#22C55E]/20 text-white"
                      : "border-white/10 bg-[#050505] text-zinc-400 hover:border-white/20 hover:text-zinc-200"
                  }`}
                >
                  {st}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 3D Stadium Pitch Viewport */}
      <section className="relative h-[70vh] min-h-[540px] max-h-[780px] w-full">
        <ArenaCanvas
          onTelemetrySample={(fps, drawCalls) =>
            setTelemetry({ fps, drawCalls })
          }
          onSelectedPlayerTelemetry={setSelectedTelemetry}
        />

        {/* Top-left compact pitch pill (desktop only when Rule Vision panel is closed) */}
        {!activeIncident ? (
          <div className="pointer-events-none absolute left-3 top-11 hidden xl:block">
            <span className="fv-glass fv-telemetry rounded-full px-3 py-1 text-[10px] text-zinc-300">
              105m × 68m FIFA PITCH
            </span>
          </div>
        ) : null}

        {/* Top-center Scoreboard HUD */}
        <ScoreboardHUD />

        {/* Left Rule Vision Incident Replay HUD (when activeIncident is set) */}
        <IncidentReplayHUD />

        {/* Top-right Orbit hint when inspector & Tactical drawer are both closed */}
        {!selectedPlayerId && !tacticalPanelOpen && !aiDrawerOpen ? (
          <div className="pointer-events-none absolute right-3 top-3 hidden xl:block">
            <span className="fv-glass fv-telemetry rounded-full px-3 py-1 text-[10px] text-zinc-400">
              ORBIT · ZOOM · CLICK PLAYER
            </span>
          </div>
        ) : null}

        {/* Floating Player Inspector Card (docks cleanly next to TacticalPanel when both open) */}
        <PlayerInspectorCard liveTelemetry={selectedTelemetry} />

        {/* Right Tactical Vision Drawer */}
        <TacticalPanel />

        {/* Right AI Football Analyst Drawer */}
        <AIAnalystDrawer />

        {/* Bottom Floating Dock: Camera Presets + Match Playback Timeline Bar */}
        {/* Bottom Floating Dock: Goal Broadcast Banner + Camera Presets + Playback Bar */}
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center gap-2 px-3">
          <GoalBroadcastBanner />
          <nav
            aria-label="Camera presets"
            data-testid="camera-preset-bar"
            className="fv-glass pointer-events-auto inline-flex flex-wrap items-center justify-center gap-1 rounded-full p-1 shadow-[0_8px_28px_rgba(0,0,0,0.65)]"
          >
            <span className="hidden items-center gap-1.5 pl-2.5 pr-1 text-[10px] text-zinc-400 sm:inline-flex">
              <Camera className="h-3.5 w-3.5 text-[#00A3FF]" />
              <span className="fv-telemetry uppercase">CAM</span>
            </span>

            {CAMERA_PRESET_BUTTONS.map((item) => {
              const isActive = cameraPreset === item.preset;
              return (
                <button
                  key={item.preset}
                  type="button"
                  aria-pressed={isActive}
                  data-preset={item.preset}
                  onClick={() => setCameraPreset(item.preset)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                    isActive
                      ? "border border-[#00A3FF]/45 bg-[#00A3FF]/20 text-white shadow-[0_0_12px_rgba(0,163,255,0.2)]"
                      : "border border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <PlaybackBar />
        </div>
      </section>

      {/* Honest Contract & Stage Telemetry */}
      <section className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.08] sm:grid-cols-4">
        <div className="bg-[#0B0B0D] p-4">
          <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
            Active Camera
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium text-[#00A3FF]">
            {cameraPreset}
          </p>
        </div>
        <div className="bg-[#0B0B0D] p-4">
          <p className="fv-telemetry text-[10px] uppercase text-zinc-500">
            Render Quality
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium uppercase text-zinc-100">
            {graphicsQuality} ({graphicsQuality === "low" ? "NO SHADOWS" : "SHADOWS ON"})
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
            Rule & Match Telemetry
          </p>
          <p className="fv-telemetry mt-1 text-xs font-medium text-zinc-100">
            {activeIncident?.rule_verdict
              ? `${activeIncident.rule_verdict.decision} · ${activeIncident.rule_verdict.ifab_laws.join(", ")}`
              : activeMatchId
                ? "10Hz UMDC → 60Hz (ZERO-ALLOC)"
                : "22 PLAYERS · FORMATION STANDBY"}
          </p>
        </div>
      </section>
    </div>
  );
}
