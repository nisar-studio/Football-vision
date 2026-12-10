import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import * as THREE from "three";
import {
  CameraPreset,
  GraphicsQuality,
  usePlaybackStore,
} from "../store/usePlaybackStore";
import { CAMERA_POSES, CameraDirector } from "./camera/CameraDirector";
import {
  PlayersLayer,
  type PlayersLayerHandle,
} from "./entities/PlayersLayer";
import { StadiumLighting } from "./lighting/StadiumLighting";
import { Pitch } from "./stadium/Pitch";
import { StadiumShell } from "./stadium/StadiumShell";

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

interface TelemetryProbeProps {
  onTelemetrySample?: (fps: number, drawCalls: number) => void;
}

function TelemetryProbe({ onTelemetrySample }: TelemetryProbeProps) {
  const framesRef = useRef(0);
  const lastSampleRef = useRef(0);

  useFrame((state) => {
    if (!onTelemetrySample) return;
    framesRef.current += 1;
    const elapsed = state.clock.elapsedTime;
    if (elapsed - lastSampleRef.current >= 0.5) {
      const fps = Math.round(
        framesRef.current / Math.max(0.001, elapsed - lastSampleRef.current)
      );
      const drawCalls = state.gl.info.render.calls;
      framesRef.current = 0;
      lastSampleRef.current = elapsed;
      onTelemetrySample(fps, drawCalls);
    }
  });

  return null;
}

export interface ArenaCanvasProps {
  onTelemetrySample?: (fps: number, drawCalls: number) => void;
}

export function ArenaCanvas({ onTelemetrySample }: ArenaCanvasProps) {
  const graphicsQuality = usePlaybackStore((state) => state.graphicsQuality);
  const showJerseyBadges = usePlaybackStore((state) => state.showJerseyBadges);
  const playersLayerRef = useRef<PlayersLayerHandle | null>(null);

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
          onCreated={({ gl }) => {
            glCanvasRef.current = gl.domElement;
          }}
        >
          <PerformanceMonitor
            onDecline={() => setAdaptiveDpr(1)}
            onIncline={() => setAdaptiveDpr(1.5)}
          />

          <StadiumLighting graphicsQuality={graphicsQuality} />
          <Pitch />
          <StadiumShell />
          <PlayersLayer
            ref={playersLayerRef}
            showJerseyBadges={showJerseyBadges}
          />
          <CameraDirector />
          <TelemetryProbe onTelemetrySample={onTelemetrySample} />
        </Canvas>
      </div>
    </WebGLErrorBoundary>
  );
}
