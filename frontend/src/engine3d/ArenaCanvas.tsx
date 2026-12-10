import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, PerformanceMonitor } from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import gsap from "gsap";
import * as THREE from "three";
import { Pitch } from "./stadium/Pitch";

const DEFAULT_CAMERA_POSITION: [number, number, number] = [0, 52, 76];
const DEFAULT_TARGET: [number, number, number] = [0, 0, 0];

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

interface FpsProbeProps {
  onFpsSample?: (fps: number) => void;
}

function FpsProbe({ onFpsSample }: FpsProbeProps) {
  const framesRef = useRef(0);
  const lastSampleRef = useRef(0);

  useFrame((state) => {
    if (!onFpsSample) return;
    framesRef.current += 1;
    const elapsed = state.clock.elapsedTime;
    if (elapsed - lastSampleRef.current >= 0.5) {
      const fps = Math.round(
        framesRef.current / Math.max(0.001, elapsed - lastSampleRef.current)
      );
      framesRef.current = 0;
      lastSampleRef.current = elapsed;
      onFpsSample(fps);
    }
  });

  return null;
}

interface CameraRigProps {
  resetSignal: number;
}

function CameraRig({ resetSignal }: CameraRigProps) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const { camera } = useThree();
  const isFirstRender = useRef(true);

  useEffect(() => {
    return () => {
      gsap.killTweensOf(camera.position);
    };
  }, [camera]);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    const controls = controlsRef.current;
    if (!controls) return;

    gsap.killTweensOf(camera.position);
    gsap.killTweensOf(controls.target);

    gsap.to(camera.position, {
      x: DEFAULT_CAMERA_POSITION[0],
      y: DEFAULT_CAMERA_POSITION[1],
      z: DEFAULT_CAMERA_POSITION[2],
      duration: 0.85,
      ease: "power3.out",
      onUpdate: () => controls.update(),
    });

    gsap.to(controls.target, {
      x: DEFAULT_TARGET[0],
      y: DEFAULT_TARGET[1],
      z: DEFAULT_TARGET[2],
      duration: 0.85,
      ease: "power3.out",
      onUpdate: () => controls.update(),
    });
  }, [resetSignal, camera]);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.07}
      minDistance={12}
      maxDistance={150}
      minPolarAngle={0.12}
      maxPolarAngle={Math.PI / 2 - 0.04}
      onStart={() => {
        gsap.killTweensOf(camera.position);
        if (controlsRef.current) {
          gsap.killTweensOf(controlsRef.current.target);
        }
      }}
      onChange={() => {
        const controls = controlsRef.current;
        if (!controls) return;
        // Hard safety clamp preventing camera or orbit target from dipping below turf y=0
        if (controls.target.y < 0) {
          controls.target.y = 0;
        }
        if (camera.position.y < 0.8) {
          camera.position.y = 0.8;
        }
      }}
    />
  );
}

export interface ArenaCanvasProps {
  resetSignal?: number;
  onFpsSample?: (fps: number) => void;
}

export function ArenaCanvas({
  resetSignal = 0,
  onFpsSample,
}: ArenaCanvasProps) {
  const [dpr, setDpr] = useState(1.5);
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
          shadows
          dpr={[1, dpr]}
          camera={{
            position: DEFAULT_CAMERA_POSITION,
            fov: 42,
            near: 0.5,
            far: 400,
          }}
          gl={{
            antialias: true,
            powerPreference: "high-performance",
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.05,
          }}
          onCreated={({ gl }) => {
            glCanvasRef.current = gl.domElement;
          }}
        >
          <color attach="background" args={["#050505"]} />
          <fog attach="fog" args={["#050505", 110, 240]} />

          <PerformanceMonitor
            onDecline={() => setDpr(1)}
            onIncline={() => setDpr(1.5)}
          />

          {/* Stadium night-sky lighting rig */}
          <ambientLight intensity={0.42} />
          <hemisphereLight args={["#94a3b8", "#0b1911", 0.35]} />
          <directionalLight
            position={[38, 62, 42]}
            intensity={1.75}
            color="#f8fafc"
            castShadow
            shadow-mapSize={[2048, 2048]}
            shadow-bias={-0.0004}
            shadow-camera-near={10}
            shadow-camera-far={180}
            shadow-camera-left={-65}
            shadow-camera-right={65}
            shadow-camera-top={48}
            shadow-camera-bottom={-48}
          />
          <directionalLight
            position={[-42, 48, -36]}
            intensity={0.55}
            color="#bae6fd"
          />

          <Pitch />
          <CameraRig resetSignal={resetSignal} />
          <FpsProbe onFpsSample={onFpsSample} />
        </Canvas>
      </div>
    </WebGLErrorBoundary>
  );
}
