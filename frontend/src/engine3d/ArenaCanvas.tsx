import {
  Component,
  type ErrorInfo,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { Canvas, type ThreeEvent, useFrame } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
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
import { FoulMarker } from "./overlays/FoulMarker";
import { HeatmapOverlay } from "./overlays/HeatmapOverlay";
import { MovementTrails } from "./overlays/MovementTrails";
import { OffsidePlane } from "./overlays/OffsidePlane";
import { PassingNetwork } from "./overlays/PassingNetwork";
import { ShotMapOverlay } from "./overlays/ShotMapOverlay";
import type { FSMAnimationState } from "./entities/animationFSM";
import { BallMesh } from "./entities/BallMesh";
import {
  PlayersLayer,
  type PlayersLayerHandle,
} from "./entities/PlayersLayer";
import { StadiumLighting } from "./lighting/StadiumLighting";
import { Pitch } from "./stadium/Pitch";
import { StadiumShell } from "./stadium/StadiumShell";

export interface SelectedPlayerTelemetry {
  playerId: string;
  x: number;
  z: number;
  animState: FSMAnimationState;
}

function checkWebGLSupport(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext("webgl2") || canvas.getContext("webgl"))
    );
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
  onTelemetrySample?: (fps: number, drawCalls: number) => void;
  onSelectedPlayerTelemetry?: (sample: SelectedPlayerTelemetry | null) => void;
}

function TelemetryProbe({
  playersLayerRef,
  onTelemetrySample,
  onSelectedPlayerTelemetry,
}: TelemetryProbeProps) {
  const framesRef = useRef(0);
  const lastFpsSampleRef = useRef(0);
  const lastPlayerSampleRef = useRef(0);

  useFrame((state) => {
    const elapsed = state.clock.elapsedTime;

    if (onTelemetrySample) {
      framesRef.current += 1;
      if (elapsed - lastFpsSampleRef.current >= 0.5) {
        const fps = Math.round(
          framesRef.current / Math.max(0.001, elapsed - lastFpsSampleRef.current)
        );
        const drawCalls = state.gl.info.render.calls;
        framesRef.current = 0;
        lastFpsSampleRef.current = elapsed;
        onTelemetrySample(fps, drawCalls);
      }
    }

    if (onSelectedPlayerTelemetry && elapsed - lastPlayerSampleRef.current >= 0.1) {
      lastPlayerSampleRef.current = elapsed;
      const selectedId = useUIStore.getState().selectedPlayerId;
      if (!selectedId) {
        onSelectedPlayerTelemetry(null);
      } else {
        const group = playersLayerRef.current?.getPlayerGroup(selectedId);
        const animState =
          playersLayerRef.current?.getPlayerAnimationState(selectedId);
        if (group && animState) {
          onSelectedPlayerTelemetry({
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
  onTelemetrySample?: (fps: number, drawCalls: number) => void;
  onSelectedPlayerTelemetry?: (sample: SelectedPlayerTelemetry | null) => void;
}

export function ArenaCanvas({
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

  const shadowsProp: "percentage" | "basic" | false =
    graphicsQuality === GraphicsQuality.HIGH
      ? "percentage"
      : graphicsQuality === GraphicsQuality.MEDIUM
        ? "basic"
        : false;

  const [webglAvailable] = useState(() => checkWebGLSupport());
  const [contextLost, setContextLost] = useState(false);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = glCanvasRef.current;
    if (!canvas) return;
    const handleLost = (event: Event) => {
      event.preventDefault();
      setContextLost(true);
    };
    canvas.addEventListener("webglcontextlost", handleLost);
    return () => {
      canvas.removeEventListener("webglcontextlost", handleLost);
    };
  }, [contextLost]);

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
            fov: 46,
            near: 0.5,
            far: 400,
          }}
          gl={{
            antialias: graphicsQuality !== GraphicsQuality.LOW,
            powerPreference: "high-performance",
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.05,
          }}
          onPointerMissed={() => selectPlayer(null)}
          onCreated={({ gl }) => {
            glCanvasRef.current = gl.domElement;
          }}
        >
          <PerformanceMonitor
            onDecline={() => setAdaptiveDpr(1)}
            onIncline={() => setAdaptiveDpr(1.5)}
          />

          <StadiumLighting graphicsQuality={graphicsQuality} />
          <group onClick={handleEmptyTurfClick}>
            <Pitch />
          </group>
          <StadiumShell />
          <PlaybackCoordinator />

          {tacticalOverlays.heatmap ? <HeatmapOverlay /> : null}
          {tacticalOverlays.passingNetwork ? <PassingNetwork /> : null}
          {tacticalOverlays.movementTrails ? <MovementTrails /> : null}
          {tacticalOverlays.shotMap ? <ShotMapOverlay /> : null}

          <PlayersLayer
            ref={playersLayerRef}
            showJerseyBadges={showJerseyBadges}
          />

          <BallMesh />
          <OffsidePlane />
          <FoulMarker />
          <CameraDirector
            ref={cameraDirectorRef}
            playersLayerRef={playersLayerRef}
          />

          <TelemetryProbe
            playersLayerRef={playersLayerRef}
            onTelemetrySample={onTelemetrySample}
            onSelectedPlayerTelemetry={onSelectedPlayerTelemetry}
          />
        </Canvas>
      </div>
    </WebGLErrorBoundary>
  );
}
