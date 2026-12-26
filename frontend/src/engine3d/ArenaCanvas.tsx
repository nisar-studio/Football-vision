import {
  Component,
  type ErrorInfo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Canvas, type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import { Activity, ChevronDown, ChevronUp } from "lucide-react";
import * as THREE from "three";
import {
  CameraPreset,
  GraphicsQuality,
  playbackClockRef,
  usePlaybackStore,
} from "../store/usePlaybackStore";
import {
  SHARED_INTERPOLATED_FRAME,
  frameBuffer,
  sampleInterpolatedFrame,
} from "../store/frameBuffer";
import { getMatchAnalytics } from "../services/apiClient";
import { useUIStore } from "../store/useUIStore";
import {
  CAMERA_POSES,
  CameraDirector,
  type CameraDirectorHandle,
} from "./camera/CameraDirector";
import { DefensiveLinesOverlay } from "./overlays/DefensiveLinesOverlay";
import { FoulMarker } from "./overlays/FoulMarker";
import { HeatmapOverlay } from "./overlays/HeatmapOverlay";
import { MovementTrails } from "./overlays/MovementTrails";
import { OffsidePlane } from "./overlays/OffsidePlane";
import { PassingNetwork } from "./overlays/PassingNetwork";
import { PitchControlOverlay } from "./overlays/PitchControlOverlay";
import { PossessionEffects } from "./overlays/PossessionEffects";
import { ShotArcOverlay } from "./overlays/ShotArcOverlay";
import { ShotMapOverlay } from "./overlays/ShotMapOverlay";
import type { FSMAnimationState } from "./entities/animationFSM";
import { BallMesh } from "./entities/BallMesh";
import {
  PlayersLayer,
  type PlayersLayerHandle,
} from "./entities/PlayersLayer";
import { StadiumAtmosphereParticles } from "./lighting/StadiumAtmosphereParticles";
import { StadiumLighting } from "./lighting/StadiumLighting";
import { CornerFlags } from "./pitch/CornerFlags";
import { Pitch } from "./stadium/Pitch";
import { StadiumCrowd } from "./stadium/StadiumCrowd";
import { StadiumShell } from "./stadium/StadiumShell";

export interface SelectedPlayerTelemetry {
  playerId: string;
  x: number;
  z: number;
  animState: FSMAnimationState;
}

interface TelemetrySampleState {
  fps: number | null;
  drawCalls: number | null;
}

const QUALITY_TIER_LABEL: Record<GraphicsQuality, string> = {
  [GraphicsQuality.HIGH]: "High",
  [GraphicsQuality.MEDIUM]: "Medium",
  [GraphicsQuality.LOW]: "Low",
};

function checkWebGLSupport(): boolean {
  if (typeof window === "undefined" || !window.WebGLRenderingContext) {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const ctx =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("webgl");
    if (!ctx) {
      return false;
    }
    // Release the temporary probe context immediately so repeated mounts stay well under browser context limits.
    ctx.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

interface WebGLErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface WebGLErrorBoundaryState {
  hasError: boolean;
}

class WebGLErrorBoundary extends Component<
  WebGLErrorBoundaryProps,
  WebGLErrorBoundaryState
> {
  state: WebGLErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): WebGLErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error boundary isolates WebGL canvas failures cleanly.
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

interface WebGLLifecycleHelperProps {
  onContextLost: () => void;
  onContextRestored: () => void;
}

function WebGLLifecycleHelper({
  onContextLost,
  onContextRestored,
}: WebGLLifecycleHelperProps) {
  const { gl } = useThree();

  useEffect(() => {
    const canvas = gl.domElement;
    const handleLost = (event: Event) => {
      event.preventDefault();
      onContextLost();
    };
    const handleRestored = () => {
      onContextRestored();
    };

    canvas.addEventListener("webglcontextlost", handleLost);
    canvas.addEventListener("webglcontextrestored", handleRestored);

    return () => {
      canvas.removeEventListener("webglcontextlost", handleLost);
      canvas.removeEventListener("webglcontextrestored", handleRestored);
      gl.renderLists.dispose();
    };
  }, [gl, onContextLost, onContextRestored]);

  return null;
}

function PlaybackCoordinator() {
  useFrame((_, delta) => {
    const state = usePlaybackStore.getState();
    if (
      !state.activeMatchId ||
      frameBuffer.getMatchId() !== state.activeMatchId ||
      frameBuffer.getLoadedFrameCount() === 0
    ) {
      SHARED_INTERPOLATED_FRAME.valid = false;
      return;
    }

    if (state.isPlaying) {
      const nextTime = Math.min(
        state.durationSeconds,
        playbackClockRef.current + Math.min(delta, 0.1) * state.playbackSpeed
      );
      playbackClockRef.current = nextTime;

      if (state.durationSeconds > 0 && nextTime >= state.durationSeconds) {
        state.setIsPlaying(false);
        state.syncCurrentTimeFromClock(state.durationSeconds);
        playbackClockRef.lastUiSyncWallMs = performance.now();
      } else {
        const now = performance.now();
        if (now - playbackClockRef.lastUiSyncWallMs >= 100) {
          playbackClockRef.lastUiSyncWallMs = now;
          state.syncCurrentTimeFromClock(nextTime);
        }
      }
    }

    sampleInterpolatedFrame(playbackClockRef.current, SHARED_INTERPOLATED_FRAME);
  });

  return null;
}

interface TelemetryProbeProps {
  playersLayerRef: RefObject<PlayersLayerHandle | null>;
  sampleEnabled: boolean;
  onTelemetrySample?: (fps: number, drawCalls: number) => void;
  onSelectedPlayerTelemetry?: (sample: SelectedPlayerTelemetry | null) => void;
}

function TelemetryProbe({
  playersLayerRef,
  sampleEnabled,
  onTelemetrySample,
  onSelectedPlayerTelemetry,
}: TelemetryProbeProps) {
  const framesRef = useRef(0);
  const lastFpsSampleRef = useRef(0);
  const lastPlayerSampleRef = useRef(0);
  const onTelemetrySampleRef = useRef(onTelemetrySample);
  const onSelectedPlayerTelemetryRef = useRef(onSelectedPlayerTelemetry);

  onTelemetrySampleRef.current = onTelemetrySample;
  onSelectedPlayerTelemetryRef.current = onSelectedPlayerTelemetry;

  useFrame((state) => {
    const elapsed = state.clock.elapsedTime;

    if (sampleEnabled && onTelemetrySampleRef.current) {
      framesRef.current += 1;
      if (elapsed - lastFpsSampleRef.current >= 0.5) {
        const fps = Math.round(
          framesRef.current / Math.max(0.001, elapsed - lastFpsSampleRef.current)
        );
        const drawCalls = state.gl.info.render.calls;
        framesRef.current = 0;
        lastFpsSampleRef.current = elapsed;
        onTelemetrySampleRef.current(fps, drawCalls);
      }
    }

    if (
      onSelectedPlayerTelemetryRef.current &&
      elapsed - lastPlayerSampleRef.current >= 0.1
    ) {
      lastPlayerSampleRef.current = elapsed;
      const selectedId = useUIStore.getState().selectedPlayerId;
      if (!selectedId) {
        onSelectedPlayerTelemetryRef.current(null);
      } else {
        const group = playersLayerRef.current?.getPlayerGroup(selectedId);
        const animState =
          playersLayerRef.current?.getPlayerAnimationState(selectedId);
        if (group && animState) {
          onSelectedPlayerTelemetryRef.current({
            playerId: selectedId,
            x: group.position.x,
            z: group.position.z,
            animState,
          });
        }
      }
    }
  });

  return null;
}

export interface ArenaCanvasProps {
  showPerformancePill?: boolean;
  defaultPerformancePillOpen?: boolean;
  onTelemetrySample?: (fps: number, drawCalls: number) => void;
  onSelectedPlayerTelemetry?: (sample: SelectedPlayerTelemetry | null) => void;
}

export function ArenaCanvas({
  showPerformancePill = true,
  defaultPerformancePillOpen = true,
  onTelemetrySample,
  onSelectedPlayerTelemetry,
}: ArenaCanvasProps) {
  const graphicsQuality = usePlaybackStore((state) => state.graphicsQuality);
  const showJerseyBadges = usePlaybackStore((state) => state.showJerseyBadges);
  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
  const selectPlayer = useUIStore((state) => state.selectPlayer);
  const tacticalOverlays = useUIStore((state) => state.tacticalOverlays);
  const setMatchAnalytics = useUIStore((state) => state.setMatchAnalytics);
  const playersLayerRef = useRef<PlayersLayerHandle | null>(null);
  const cameraDirectorRef = useRef<CameraDirectorHandle | null>(null);

  const [perfPillOpen, setPerfPillOpen] = useState(defaultPerformancePillOpen);
  const [perfTelemetry, setPerfTelemetry] = useState<TelemetrySampleState>({
    fps: null,
    drawCalls: null,
  });

  const handleTelemetrySample = useCallback(
    (fps: number, drawCalls: number) => {
      if (showPerformancePill && perfPillOpen) {
        setPerfTelemetry((prev) =>
          prev.fps === fps && prev.drawCalls === drawCalls
            ? prev
            : { fps, drawCalls }
        );
      }
      onTelemetrySample?.(fps, drawCalls);
    },
    [onTelemetrySample, perfPillOpen, showPerformancePill]
  );

  useEffect(() => {
    if (!activeMatchId) {
      setMatchAnalytics(null);
      return;
    }
    const uiState = useUIStore.getState();
    if (
      uiState.matchAnalytics?.match_id === activeMatchId ||
      uiState.isAnalyticsLoading
    ) {
      return;
    }

    uiState.setAnalyticsLoading(true);
    const controller = new AbortController();
    void getMatchAnalytics(activeMatchId, controller.signal)
      .then((analytics) => {
        if (
          !controller.signal.aborted &&
          usePlaybackStore.getState().activeMatchId === activeMatchId
        ) {
          setMatchAnalytics(analytics);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          useUIStore.getState().setAnalyticsLoading(false);
        }
      });

    return () => controller.abort();
  }, [activeMatchId, setMatchAnalytics]);

  const maxDprForQuality =
    graphicsQuality === GraphicsQuality.HIGH
      ? 1.5
      : graphicsQuality === GraphicsQuality.MEDIUM
        ? 1.25
        : 1.0;

  const [adaptiveDpr, setAdaptiveDpr] = useState(1.5);
  const effectiveDpr = Math.min(adaptiveDpr, maxDprForQuality);

  const shadowsProp: "percentage" | false =
    graphicsQuality === GraphicsQuality.HIGH
      ? "percentage"
      : graphicsQuality === GraphicsQuality.MEDIUM
        ? "percentage"
        : false;

  const [webglAvailable] = useState(() => checkWebGLSupport());
  const [contextLost, setContextLost] = useState(false);

  const handleContextLost = useCallback(() => {
    setContextLost(true);
  }, []);

  const handleContextRestored = useCallback(() => {
    setContextLost(false);
  }, []);

  const handleEmptyTurfClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 5) return;
    e.stopPropagation();
    selectPlayer(null);
  };

  const fallback = (
    <div
      data-testid="webgl-fallback"
      className="flex h-full min-h-[420px] flex-col items-center justify-center rounded-xl border border-white/10 bg-[#08080A] p-8 text-center"
    >
      <p className="fv-telemetry text-xs uppercase text-[#00A3FF]">
        WebGL Context Unavailable
      </p>
      <h3 className="mt-2 text-base font-semibold text-zinc-100">
        3D Pitch Renderer Cannot Initialize
      </h3>
      <p className="mt-2 max-w-md text-xs leading-relaxed text-zinc-400">
        Hardware-accelerated WebGL is unavailable or was lost in this browser
        session. Enable WebGL in browser graphics settings to view the 105m ×
        68m regulation stadium canvas.
      </p>
    </div>
  );

  if (!webglAvailable || contextLost) {
    return fallback;
  }

  const fpsColorClass =
    perfTelemetry.fps === null
      ? "bg-[#00A3FF]"
      : perfTelemetry.fps >= 50
        ? "bg-[#22C55E]"
        : perfTelemetry.fps >= 30
          ? "bg-amber-400"
          : "bg-red-500";

  const qualityLabel = QUALITY_TIER_LABEL[graphicsQuality];
  const sampleEnabled = (showPerformancePill && perfPillOpen) || Boolean(onTelemetrySample);

  return (
    <WebGLErrorBoundary fallback={fallback}>
      <div
        data-testid="arena-canvas-container"
        className="relative h-full w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#050505]"
      >
        <Canvas
          shadows={shadowsProp}
          dpr={[1, effectiveDpr]}
          camera={{
            position: CAMERA_POSES[CameraPreset.INTRO].position,
            fov: CAMERA_POSES[CameraPreset.INTRO].fov,
            near: 0.5,
            far: 600,
          }}
          gl={{
            antialias: graphicsQuality !== GraphicsQuality.LOW,
            powerPreference: "high-performance",
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.12,
          }}
          onPointerMissed={() => selectPlayer(null)}
        >
          <WebGLLifecycleHelper
            onContextLost={handleContextLost}
            onContextRestored={handleContextRestored}
          />

          <PerformanceMonitor
            onDecline={() => setAdaptiveDpr(1)}
            onIncline={() => setAdaptiveDpr(1.5)}
          />

          <StadiumLighting graphicsQuality={graphicsQuality} />
          <StadiumAtmosphereParticles graphicsQuality={graphicsQuality} />
          <group onClick={handleEmptyTurfClick}>
            <Pitch graphicsQuality={graphicsQuality} />
          </group>
          <CornerFlags />
          <StadiumShell graphicsQuality={graphicsQuality} />
          <StadiumCrowd graphicsQuality={graphicsQuality} />
          <PlaybackCoordinator />

          {tacticalOverlays.pitchControl ? <PitchControlOverlay /> : null}
          {tacticalOverlays.defensiveLines ? <DefensiveLinesOverlay /> : null}
          {tacticalOverlays.heatmap ? <HeatmapOverlay /> : null}
          {tacticalOverlays.passingNetwork ? <PassingNetwork /> : null}
          {tacticalOverlays.movementTrails ? <MovementTrails /> : null}
          {tacticalOverlays.shotMap ? <ShotMapOverlay /> : null}
          {tacticalOverlays.shotArcs ? <ShotArcOverlay /> : null}

          <PlayersLayer
            ref={playersLayerRef}
            showJerseyBadges={showJerseyBadges}
            graphicsQuality={graphicsQuality}
          />

          <PossessionEffects />
          <BallMesh />
          <OffsidePlane />
          <FoulMarker />
          <CameraDirector
            ref={cameraDirectorRef}
            playersLayerRef={playersLayerRef}
          />

          <TelemetryProbe
            playersLayerRef={playersLayerRef}
            sampleEnabled={sampleEnabled}
            onTelemetrySample={handleTelemetrySample}
            onSelectedPlayerTelemetry={onSelectedPlayerTelemetry}
          />
        </Canvas>

        {showPerformancePill ? (
          <div className="pointer-events-none absolute left-3 top-14 z-20 sm:top-3">
            {perfPillOpen ? (
              <div
                data-testid="performance-telemetry-pill"
                className="fv-glass fv-telemetry pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/12 px-2.5 py-1 text-[10px] text-zinc-200 shadow-[0_8px_24px_rgba(0,0,0,0.6)]"
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${fpsColorClass}`}
                />
                <span>
                  {perfTelemetry.fps !== null ? `${perfTelemetry.fps} FPS` : "-- FPS"}
                </span>
                <span className="text-zinc-500">·</span>
                <span className="text-[#7DD3FC]">{qualityLabel}</span>
                <span className="text-zinc-500">·</span>
                <span>{perfTelemetry.drawCalls ?? "--"} Calls</span>
                <button
                  type="button"
                  data-testid="performance-telemetry-toggle"
                  aria-label="Collapse performance telemetry pill"
                  aria-expanded={true}
                  onClick={() => setPerfPillOpen(false)}
                  className="ml-0.5 rounded-full p-0.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <ChevronUp className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="performance-telemetry-toggle"
                aria-label="Expand performance telemetry pill"
                aria-expanded={false}
                onClick={() => setPerfPillOpen(true)}
                className="fv-glass fv-telemetry pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-white/12 px-2.5 py-1 text-[10px] text-zinc-300 transition-colors hover:border-[#00A3FF]/45 hover:text-white"
              >
                <Activity className="h-3 w-3 text-[#22C55E]" />
                <span>Perf · {qualityLabel}</span>
                <ChevronDown className="h-3 w-3 text-zinc-400" />
              </button>
            )}
          </div>
        ) : null}
      </div>
    </WebGLErrorBoundary>
  );
}
