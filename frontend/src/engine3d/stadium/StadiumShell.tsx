import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import {
  GraphicsQuality,
  playbackClockRef,
  usePlaybackStore,
} from "../../store/usePlaybackStore";
import {
  DataSourceType,
  MatchEventType,
  TeamSide,
} from "../../types/matchContract";

interface InstanceSpec {
  position: [number, number, number];
  scale: [number, number, number];
  rotationX?: number;
  rotationY?: number;
  rotationZ?: number;
  color?: string;
}

const LED_CANVAS_WIDTH = 1024;
const LED_CANVAS_HEIGHT = 64;
const VIP_CANVAS_WIDTH = 1024;
const VIP_CANVAS_HEIGHT = 128;
const JUMBO_CANVAS_WIDTH = 1024;
const JUMBO_CANVAS_HEIGHT = 256;
const GOAL_CELEBRATION_WINDOW_S = 3.5;

const CANOPY_IDLE_COLOR = new THREE.Color("#BAE6FD");
const FASCIA_IDLE_COLOR = new THREE.Color("#00A3FF");
const HOME_GOAL_COLOR = new THREE.Color("#00A3FF");
const HOME_GOAL_PEAK_COLOR = new THREE.Color("#BAE6FD");
const AWAY_GOAL_COLOR = new THREE.Color("#22C55E");
const AWAY_GOAL_PEAK_COLOR = new THREE.Color("#E2E8F0");
const SCRATCH_GOAL_COLOR = new THREE.Color();

const CANOPY_BASE_EMISSIVE_INTENSITY = 0.68;
const FASCIA_BASE_EMISSIVE_INTENSITY = 0.62;

function applyInstances(
  mesh: THREE.InstancedMesh | null,
  specs: InstanceSpec[]
): void {
  if (!mesh) return;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    dummy.position.set(s.position[0], s.position[1], s.position[2]);
    dummy.rotation.set(
      s.rotationX ?? 0,
      s.rotationY ?? 0,
      s.rotationZ ?? 0
    );
    dummy.scale.set(s.scale[0], s.scale[1], s.scale[2]);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (s.color) {
      color.set(s.color);
      mesh.setColorAt(i, color);
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) {
    mesh.instanceColor.needsUpdate = true;
  }
}

interface LedBannerSpec {
  homeLabel: string;
  awayLabel: string;
  homeScore: number;
  awayScore: number;
  clockMinute: number;
  hasMatch: boolean;
  dataSource: DataSourceType | null;
  goalPulse: boolean;
}

function paintLedCanvas(canvas: HTMLCanvasElement, spec: LedBannerSpec): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = LED_CANVAS_WIDTH;
  const h = LED_CANVAS_HEIGHT;

  if (spec.goalPulse) {
    ctx.fillStyle = "#06190f";
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = "#0a2a19";
    ctx.fillRect(0, 5, w, h - 10);

    ctx.fillStyle = "#22C55E";
    ctx.fillRect(0, 3, w, 4);
    ctx.fillRect(0, h - 7, w, 4);

    ctx.fillStyle = "rgba(34, 197, 94, 0.35)";
    for (let x = 24; x < w; x += 256) {
      ctx.fillRect(x, 14, 3, h - 28);
    }

    const scorePart = `${spec.homeLabel} ${spec.homeScore} - ${spec.awayScore} ${spec.awayLabel}`;
    const line = `GOAL  •  ${scorePart}  •  FOOTBALL VISION`;

    ctx.fillStyle = "#86EFAC";
    ctx.font = "700 22px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(line, w * 0.5, h * 0.5 + 1, w - 40);
    return;
  }

  ctx.fillStyle = "#05070c";
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "#0a111d";
  ctx.fillRect(0, 5, w, h - 10);

  ctx.fillStyle = "#00A3FF";
  ctx.fillRect(0, 4, w, 3);
  ctx.fillRect(0, h - 7, w, 3);

  ctx.fillStyle = "rgba(0, 163, 255, 0.25)";
  for (let x = 24; x < w; x += 256) {
    ctx.fillRect(x, 14, 2, h - 28);
  }

  const centerSegment = spec.hasMatch
    ? `${spec.homeLabel} ${spec.homeScore} - ${spec.awayScore} ${spec.awayLabel}`
    : "UMDC 105M × 68M";

  const leftText = "FOOTBALL VISION";
  const rightText =
    spec.dataSource === DataSourceType.HISTORICAL_RECONSTRUCTED
      ? "HISTORICAL 360° • SEE BEYOND SCORE"
      : "SEE THE GAME BEYOND THE SCORE";

  ctx.textBaseline = "middle";

  ctx.fillStyle = "#E4E4E7";
  ctx.font = "700 20px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(leftText, w * 0.17, h * 0.5 + 1, w * 0.28);

  ctx.fillStyle = "#38BDF8";
  ctx.font = "700 21px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(centerSegment, w * 0.49, h * 0.5 + 1, w * 0.28);

  ctx.fillStyle = "#A1A1AA";
  ctx.font = "600 17px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(rightText, w * 0.81, h * 0.5 + 1, w * 0.32);
}

function paintVipSkyboxCanvas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = VIP_CANVAS_WIDTH;
  const h = VIP_CANVAS_HEIGHT;

  ctx.fillStyle = "#120c06";
  ctx.fillRect(0, 0, w, h);

  // 8 executive skybox hospitality bays with warm architectural amber/gold variance
  const suites = 8;
  const suiteW = w / suites;
  const suiteWarmths = [0.95, 0.78, 1.0, 0.84, 0.92, 0.68, 0.96, 0.82];

  for (let i = 0; i < suites; i++) {
    const sx = i * suiteW;
    const warm = suiteWarmths[i % suiteWarmths.length];

    // Recessed interior suite glow gradient (brighter ceiling chandeliers -> amber lounge)
    const grad = ctx.createLinearGradient(sx, 8, sx, h - 8);
    grad.addColorStop(0.0, `rgba(253, 224, 138, ${0.9 * warm})`);
    grad.addColorStop(0.28, `rgba(245, 166, 66, ${0.86 * warm})`);
    grad.addColorStop(0.75, `rgba(180, 95, 22, ${0.68 * warm})`);
    grad.addColorStop(1.0, `rgba(48, 22, 8, 0.85)`);

    ctx.fillStyle = grad;
    ctx.fillRect(sx + 6, 10, suiteW - 12, h - 20);

    // Subtle interior pendant lamp hotspots
    for (let l = 0; l < 2; l++) {
      const lx = sx + (l + 0.5) * (suiteW * 0.5);
      const bulb = ctx.createRadialGradient(lx, 24, 2, lx, 24, 34);
      bulb.addColorStop(0.0, `rgba(255, 247, 214, ${0.85 * warm})`);
      bulb.addColorStop(1.0, "rgba(245, 166, 66, 0.0)");
      ctx.fillStyle = bulb;
      ctx.fillRect(sx + 6, 10, suiteW - 12, h - 20);
    }

    // Subtle hospitality balcony parapet / interior silhouettes
    ctx.fillStyle = "rgba(18, 11, 5, 0.55)";
    ctx.fillRect(sx + 6, h - 30, suiteW - 12, 20);

    // Fine window transom mullions inside each suite
    ctx.fillStyle = "#0b0e14";
    ctx.fillRect(sx + suiteW * 0.5 - 1.5, 10, 3, h - 20);
    ctx.fillRect(sx, 0, 6, h);
    ctx.fillRect(sx + suiteW - 6, 0, 6, h);
  }

  // Sleek horizontal upper/lower glass mullion caps
  ctx.fillStyle = "#090c12";
  ctx.fillRect(0, 0, w, 10);
  ctx.fillRect(0, h - 10, w, 10);
}

function paintJumbotronCanvas(
  canvas: HTMLCanvasElement,
  spec: LedBannerSpec
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = JUMBO_CANVAS_WIDTH;
  const h = JUMBO_CANVAS_HEIGHT;

  // Deep matte stadium scoreboard backing
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#070c16");
  bg.addColorStop(0.5, "#0b1424");
  bg.addColorStop(1, "#060911");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle LED pixel matrix scanlines
  ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 2);
  }

  const accentHex = spec.goalPulse ? "#22C55E" : "#00A3FF";

  // Top & bottom stadium LED borders
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, w, 6);
  ctx.fillRect(0, h - 6, w, 6);

  // Team accent end-caps
  ctx.fillStyle = "#00A3FF";
  ctx.fillRect(28, 36, 10, h - 72);
  ctx.fillStyle = "#E4E4E7";
  ctx.fillRect(w - 38, 36, 10, h - 72);

  // Top broadcast strip
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = spec.goalPulse ? "#86EFAC" : "#7DD3FC";
  ctx.font = "700 22px ui-monospace, SFMono-Regular, Menlo, monospace";
  const topLine = spec.goalPulse
    ? "GOAL CONFIRMED  •  FOOTBALL VISION STADIUM"
    : spec.dataSource === DataSourceType.HISTORICAL_RECONSTRUCTED
      ? "HISTORICAL 360° RECONSTRUCTION  •  FOOTBALL VISION"
      : "CHAMPIONS NIGHT BROADCAST  •  FOOTBALL VISION";
  ctx.fillText(topLine, w * 0.5, 44);

  // Center main headline: HOME 1 - 0 AWAY • 64' • FOOTBALL VISION
  const minuteStr = spec.hasMatch ? `${spec.clockMinute}'` : "0'";
  const headline = spec.hasMatch
    ? `${spec.homeLabel} ${spec.homeScore} - ${spec.awayScore} ${spec.awayLabel}  •  ${minuteStr}  •  FOOTBALL VISION`
    : `HOME 0 - 0 AWAY  •  0'  •  FOOTBALL VISION`;

  ctx.fillStyle = "#F8FAFC";
  ctx.font = "800 50px Inter, system-ui, sans-serif";
  ctx.fillText(headline, w * 0.5, h * 0.54, w - 120);

  // Bottom subline
  ctx.fillStyle = "#94A3B8";
  ctx.font = "600 18px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(
    "UMDC 105M × 68M  •  60HZ INTERPOLATION  •  RULE & TACTICAL VISION",
    w * 0.5,
    h - 38
  );
}

function createSharedLedAssets(): {
  canvas: HTMLCanvasElement;
  sideTex: THREE.CanvasTexture;
  endTex: THREE.CanvasTexture;
  vipCanvas: HTMLCanvasElement;
  vipSideTex: THREE.CanvasTexture;
  vipEndTex: THREE.CanvasTexture;
  jumboCanvas: HTMLCanvasElement;
  jumboTex: THREE.CanvasTexture;
} {
  const canvas = document.createElement("canvas");
  canvas.width = LED_CANVAS_WIDTH;
  canvas.height = LED_CANVAS_HEIGHT;

  const initSpec: LedBannerSpec = {
    homeLabel: "HOME",
    awayLabel: "AWAY",
    homeScore: 0,
    awayScore: 0,
    clockMinute: 0,
    hasMatch: false,
    dataSource: null,
    goalPulse: false,
  };
  paintLedCanvas(canvas, initSpec);

  const makeLedTex = (repeatX: number): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(repeatX, 1);
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  const vipCanvas = document.createElement("canvas");
  vipCanvas.width = VIP_CANVAS_WIDTH;
  vipCanvas.height = VIP_CANVAS_HEIGHT;
  paintVipSkyboxCanvas(vipCanvas);

  const makeVipTex = (repeatX: number): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(vipCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(repeatX, 1);
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  const jumboCanvas = document.createElement("canvas");
  jumboCanvas.width = JUMBO_CANVAS_WIDTH;
  jumboCanvas.height = JUMBO_CANVAS_HEIGHT;
  paintJumbotronCanvas(jumboCanvas, initSpec);

  const jumboTex = new THREE.CanvasTexture(jumboCanvas);
  jumboTex.colorSpace = THREE.SRGBColorSpace;
  jumboTex.wrapS = THREE.ClampToEdgeWrapping;
  jumboTex.wrapT = THREE.ClampToEdgeWrapping;
  jumboTex.anisotropy = 8;
  jumboTex.needsUpdate = true;

  return {
    canvas,
    sideTex: makeLedTex(3),
    endTex: makeLedTex(2),
    vipCanvas,
    vipSideTex: makeVipTex(4),
    vipEndTex: makeVipTex(2.5),
    jumboCanvas,
    jumboTex,
  };
}

interface ShellStaticAssets {
  boxGeo: THREE.BoxGeometry;
  seatGeo: THREE.BoxGeometry;
  columnGeo: THREE.CylinderGeometry;
  dugoutCanopyGeo: THREE.CylinderGeometry;
  dugoutGlassMat: THREE.MeshStandardMaterial;
  ledCanvas: HTMLCanvasElement;
  sideTex: THREE.CanvasTexture;
  endTex: THREE.CanvasTexture;
  vipSideTex: THREE.CanvasTexture;
  vipEndTex: THREE.CanvasTexture;
  jumboCanvas: HTMLCanvasElement;
  jumboTex: THREE.CanvasTexture;
}

interface ArchLedMaterials {
  canopyMat: THREE.MeshStandardMaterial;
  fasciaMat: THREE.MeshStandardMaterial;
}

interface GoalTiming {
  time: number;
  team: TeamSide;
}

export interface StadiumShellProps {
  graphicsQuality?: GraphicsQuality;
}

export function StadiumShell({
  graphicsQuality = GraphicsQuality.HIGH,
}: StadiumShellProps) {
  const risersRef = useRef<THREE.InstancedMesh | null>(null);
  const seatsRef = useRef<THREE.InstancedMesh | null>(null);
  const columnsRef = useRef<THREE.InstancedMesh | null>(null);
  const trussesRef = useRef<THREE.InstancedMesh | null>(null);
  const roofPanelsRef = useRef<THREE.InstancedMesh | null>(null);
  const fasciaRef = useRef<THREE.InstancedMesh | null>(null);
  const canopyLedRef = useRef<THREE.InstancedMesh | null>(null);
  const fasciaLedRef = useRef<THREE.InstancedMesh | null>(null);
  const cornerUplightRef = useRef<THREE.InstancedMesh | null>(null);
  const ledFrameRef = useRef<THREE.InstancedMesh | null>(null);
  const dugoutFrameRef = useRef<THREE.InstancedMesh | null>(null);
  const dugoutTrimRef = useRef<THREE.InstancedMesh | null>(null);
  const dugoutSeatsRef = useRef<THREE.InstancedMesh | null>(null);

  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const showArchRails = graphicsQuality !== GraphicsQuality.LOW;
  const showCornerUplights = graphicsQuality === GraphicsQuality.HIGH;
  const showDetailedTrusses = graphicsQuality !== GraphicsQuality.LOW;

  const goalTimings = useMemo<GoalTiming[]>(() => {
    const entries: GoalTiming[] = [];
    for (let i = 0; i < matchEvents.length; i += 1) {
      const ev = matchEvents[i];
      if (ev.event_type === MatchEventType.GOAL) {
        entries.push({
          time: ev.match_clock_seconds,
          team: ev.team ?? TeamSide.HOME,
        });
      }
    }
    return entries;
  }, [matchEvents]);

  // Primitive serialized selector updates LED banners & Jumbotrons strictly on discrete transitions
  const ledSpecJson = usePlaybackStore((state) => {
    const detail = state.activeMatchDetail;
    const events = state.matchEvents;
    const t = state.currentTime;

    let homeScore = 0;
    let awayScore = 0;
    let goalPulse = false;

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (ev.event_type !== MatchEventType.GOAL) continue;
      if (ev.match_clock_seconds <= t + 1e-6) {
        if (ev.team === TeamSide.HOME) homeScore += 1;
        else if (ev.team === TeamSide.AWAY) awayScore += 1;

        if (t <= ev.match_clock_seconds + GOAL_CELEBRATION_WINDOW_S) {
          goalPulse = true;
        }
      }
    }

    const rawHome = detail?.home_team.short_code ?? "HOME";
    const rawAway = detail?.away_team.short_code ?? "AWAY";
    const clockMinute = detail ? Math.floor(Math.max(0, t) / 60) : 0;

    const spec: LedBannerSpec = {
      homeLabel: rawHome === "HOM" ? "HOME" : rawHome,
      awayLabel: rawAway === "AWY" ? "AWAY" : rawAway,
      homeScore,
      awayScore,
      clockMinute,
      hasMatch: detail !== null,
      dataSource: detail?.data_source ?? null,
      goalPulse,
    };
    return JSON.stringify(spec);
  });

  const [shellAssets, setShellAssets] = useState<ShellStaticAssets | null>(null);
  const [archMaterials, setArchMaterials] = useState<ArchLedMaterials | null>(
    null
  );
  const archMaterialsRef = useRef<ArchLedMaterials | null>(null);
  const goalPulseRef = useRef(0);
  const lastGoalTeamRef = useRef<TeamSide>(TeamSide.HOME);
  const lastSeekVersionRef = useRef(playbackClockRef.seekVersion);

  // StrictMode-safe creation & disposal of shell geometries and shared CanvasTextures
  useEffect(() => {
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const seatGeo = new THREE.BoxGeometry(0.46, 0.44, 0.48);
    const columnGeo = new THREE.CylinderGeometry(0.45, 0.55, 1, 10);
    // Curved smoked-glass dugout shelter arching smoothly over bench seats (theta [0.25pi..1.07pi])
    const dugoutCanopyGeo = new THREE.CylinderGeometry(
      1.52,
      1.52,
      9.4,
      16,
      1,
      true,
      Math.PI * 0.25,
      Math.PI * 0.82
    );
    const dugoutGlassMat = new THREE.MeshStandardMaterial({
      color: "#0b1829",
      transparent: true,
      opacity: 0.48,
      roughness: 0.14,
      metalness: 0.36,
      envMapIntensity: 1.25,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const led = createSharedLedAssets();

    const created: ShellStaticAssets = {
      boxGeo,
      seatGeo,
      columnGeo,
      dugoutCanopyGeo,
      dugoutGlassMat,
      ledCanvas: led.canvas,
      sideTex: led.sideTex,
      endTex: led.endTex,
      vipSideTex: led.vipSideTex,
      vipEndTex: led.vipEndTex,
      jumboCanvas: led.jumboCanvas,
      jumboTex: led.jumboTex,
    };
    setShellAssets(created);

    return () => {
      boxGeo.dispose();
      seatGeo.dispose();
      columnGeo.dispose();
      dugoutCanopyGeo.dispose();
      dugoutGlassMat.dispose();
      led.sideTex.dispose();
      led.endTex.dispose();
      led.vipSideTex.dispose();
      led.vipEndTex.dispose();
      led.jumboTex.dispose();
      setShellAssets(null);
    };
  }, []);

  useEffect(() => {
    const canopyMat = new THREE.MeshStandardMaterial({
      color: "#e2e8f0",
      emissive: CANOPY_IDLE_COLOR.clone(),
      emissiveIntensity: CANOPY_BASE_EMISSIVE_INTENSITY,
      roughness: 0.25,
      metalness: 0.25,
    });
    const fasciaMat = new THREE.MeshStandardMaterial({
      color: "#38bdf8",
      emissive: FASCIA_IDLE_COLOR.clone(),
      emissiveIntensity: FASCIA_BASE_EMISSIVE_INTENSITY,
      roughness: 0.28,
      metalness: 0.28,
    });

    const bundle = { canopyMat, fasciaMat };
    archMaterialsRef.current = bundle;
    setArchMaterials(bundle);

    return () => {
      archMaterialsRef.current = null;
      setArchMaterials(null);
      canopyMat.dispose();
      fasciaMat.dispose();
    };
  }, []);

  const ledBannerSpec = useMemo<LedBannerSpec>(
    () => JSON.parse(ledSpecJson) as LedBannerSpec,
    [ledSpecJson]
  );

  const ledEmissiveColor = ledBannerSpec.goalPulse ? "#22C55E" : "#00A3FF";
  const ledEmissiveIntensity = ledBannerSpec.goalPulse ? 0.68 : 0.44;
  const scrollSpeedRef = useRef(0.055);
  scrollSpeedRef.current = ledBannerSpec.goalPulse ? 0.11 : 0.055;

  // Redraw pitchside LED + Twin Jumbotron CanvasTextures strictly on discrete score/minute transitions
  useEffect(() => {
    if (!shellAssets) return;
    paintLedCanvas(shellAssets.ledCanvas, ledBannerSpec);
    shellAssets.sideTex.needsUpdate = true;
    shellAssets.endTex.needsUpdate = true;

    paintJumbotronCanvas(shellAssets.jumboCanvas, ledBannerSpec);
    shellAssets.jumboTex.needsUpdate = true;
  }, [shellAssets, ledBannerSpec]);

  useFrame((state, rawDelta) => {
    if (!shellAssets) return;

    const dt = Math.min(rawDelta, 0.1);
    const step = dt * scrollSpeedRef.current;
    shellAssets.sideTex.offset.x = (shellAssets.sideTex.offset.x + step) % 1;
    shellAssets.endTex.offset.x = (shellAssets.endTex.offset.x + step) % 1;

    const mats = archMaterialsRef.current;
    if (!mats) return;

    const clockSec = playbackClockRef.current;
    let targetPulse = 0;
    let activeTeam = lastGoalTeamRef.current;

    for (let i = 0; i < goalTimings.length; i += 1) {
      const g = goalTimings[i];
      const d = clockSec - g.time;
      if (d >= -0.001 && d <= GOAL_CELEBRATION_WINDOW_S) {
        let env = 1.0;
        const fadeStart = GOAL_CELEBRATION_WINDOW_S - 0.8;
        if (d > fadeStart) {
          const t = Math.min(1, Math.max(0, (d - fadeStart) / 0.8));
          env = 1 - t * t * (3 - 2 * t);
        }
        if (env >= targetPulse) {
          targetPulse = env;
          activeTeam = g.team;
        }
      }
    }

    if (targetPulse > 0) {
      lastGoalTeamRef.current = activeTeam;
    }

    const seekChanged =
      lastSeekVersionRef.current !== playbackClockRef.seekVersion;
    lastSeekVersionRef.current = playbackClockRef.seekVersion;

    if (seekChanged && targetPulse === 0) {
      goalPulseRef.current = 0;
    } else {
      const alpha = 1 - Math.exp(-8.0 * dt);
      goalPulseRef.current += (targetPulse - goalPulseRef.current) * alpha;
      if (goalPulseRef.current < 0.004 && targetPulse === 0) {
        goalPulseRef.current = 0;
      }
    }

    const pulse = goalPulseRef.current;
    if (pulse <= 0.004) {
      mats.canopyMat.emissive.copy(CANOPY_IDLE_COLOR);
      mats.canopyMat.emissiveIntensity = CANOPY_BASE_EMISSIVE_INTENSITY;
      mats.fasciaMat.emissive.copy(FASCIA_IDLE_COLOR);
      mats.fasciaMat.emissiveIntensity = FASCIA_BASE_EMISSIVE_INTENSITY;
      return;
    }

    const wave = 0.5 + 0.5 * Math.sin(state.clock.elapsedTime * 8.0);
    if (activeTeam === TeamSide.AWAY) {
      SCRATCH_GOAL_COLOR.copy(AWAY_GOAL_COLOR).lerp(
        AWAY_GOAL_PEAK_COLOR,
        wave * 0.42
      );
    } else {
      SCRATCH_GOAL_COLOR.copy(HOME_GOAL_COLOR).lerp(
        HOME_GOAL_PEAK_COLOR,
        wave * 0.35
      );
    }

    mats.canopyMat.emissive
      .copy(CANOPY_IDLE_COLOR)
      .lerp(SCRATCH_GOAL_COLOR, pulse);
    mats.canopyMat.emissiveIntensity =
      CANOPY_BASE_EMISSIVE_INTENSITY + pulse * (0.45 + wave * 0.55);

    mats.fasciaMat.emissive
      .copy(FASCIA_IDLE_COLOR)
      .lerp(SCRATCH_GOAL_COLOR, pulse);
    mats.fasciaMat.emissiveIntensity =
      FASCIA_BASE_EMISSIVE_INTENSITY + pulse * (0.42 + wave * 0.58);
  });

  const layout = useMemo(() => {
    const risers: InstanceSpec[] = [];
    const seats: InstanceSpec[] = [];
    const columns: InstanceSpec[] = [];
    const trusses: InstanceSpec[] = [];
    const roofPanels: InstanceSpec[] = [];
    const fascia: InstanceSpec[] = [];
    const canopyLeds: InstanceSpec[] = [];
    const fasciaLeds: InstanceSpec[] = [];
    const cornerUplights: InstanceSpec[] = [];

    const seatPalette = ["#161b24", "#1b222e", "#121720", "#1e2736"];
    const accentRowColor = "#0b3a5c";

    const innerHalfX = 60.8;
    const innerHalfZ = 41.8;

    const buildStand = (
      axis: "x" | "z",
      sign: -1 | 1,
      spanLength: number
    ) => {
      const baseDist = axis === "z" ? innerHalfZ : innerHalfX;

      // Retaining wall
      const wallPos: [number, number, number] =
        axis === "z"
          ? [0, 0.7, sign * baseDist]
          : [sign * baseDist, 0.7, 0];
      const wallScale: [number, number, number] =
        axis === "z" ? [spanLength, 1.4, 0.8] : [0.8, 1.4, spanLength];
      risers.push({ position: wallPos, scale: wallScale });

      // Lower tier: 7 rows
      const lowerRows = 7;
      const stepOut = 1.35;
      const lowerStepUp = 0.62;
      for (let r = 0; r < lowerRows; r++) {
        const dist = baseDist + 0.8 + r * stepOut;
        const y = 1.4 + r * lowerStepUp + lowerStepUp / 2;
        const pos: [number, number, number] =
          axis === "z" ? [0, y, sign * dist] : [sign * dist, y, 0];
        const scale: [number, number, number] =
          axis === "z"
            ? [spanLength, lowerStepUp, stepOut + 0.08]
            : [stepOut + 0.08, lowerStepUp, spanLength];
        risers.push({ position: pos, scale });

        const seatStep = 1.75;
        const count = Math.floor((spanLength - 3.0) / seatStep);
        const startOffset = -((count - 1) * seatStep) / 2;
        for (let s = 0; s < count; s++) {
          const along = startOffset + s * seatStep;
          const seatPos: [number, number, number] =
            axis === "z"
              ? [along, y + lowerStepUp / 2 + 0.22, sign * (dist - 0.15)]
              : [sign * (dist - 0.15), y + lowerStepUp / 2 + 0.22, along];
          const rotY =
            axis === "z"
              ? sign === -1
                ? 0
                : Math.PI
              : sign === -1
                ? Math.PI / 2
                : -Math.PI / 2;
          const color =
            r === 3
              ? accentRowColor
              : seatPalette[(r * 7 + s) % seatPalette.length];
          seats.push({
            position: seatPos,
            scale: [1, 1, 1],
            rotationY: rotY,
            color,
          });
        }
      }

      // Recessed VIP Hospitality Skybox backing wall + sill (between Lower Top y=5.74 and Upper Base y=7.30)
      const vipBackDist = baseDist + 10.12;
      risers.push({
        position:
          axis === "z"
            ? [0, 6.42, sign * vipBackDist]
            : [sign * vipBackDist, 6.42, 0],
        scale:
          axis === "z"
            ? [spanLength, 1.38, 0.42]
            : [0.42, 1.38, spanLength],
      });

      const vipSillDist = baseDist + 9.75;
      risers.push({
        position:
          axis === "z"
            ? [0, 5.7, sign * vipSillDist]
            : [sign * vipSillDist, 5.7, 0],
        scale:
          axis === "z"
            ? [spanLength, 0.16, 0.65]
            : [0.65, 0.16, spanLength],
      });

      // Upper-tier front cornice fascia band & LED rail sitting directly atop the VIP skybox glazing
      const midDist = baseDist + 9.85;
      const midPos: [number, number, number] =
        axis === "z" ? [0, 7.16, sign * midDist] : [sign * midDist, 7.16, 0];
      const midScale: [number, number, number] =
        axis === "z" ? [spanLength, 0.34, 0.62] : [0.62, 0.34, spanLength];
      fascia.push({ position: midPos, scale: midScale });

      const fasciaRailDist = baseDist + 9.52;
      const fasciaRailPos: [number, number, number] =
        axis === "z"
          ? [0, 7.16, sign * fasciaRailDist]
          : [sign * fasciaRailDist, 7.16, 0];
      const fasciaRailScale: [number, number, number] =
        axis === "z"
          ? [spanLength - 0.4, 0.12, 0.08]
          : [0.08, 0.12, spanLength - 0.4];
      fasciaLeds.push({ position: fasciaRailPos, scale: fasciaRailScale });

      // Upper tier: 7 rows (coordinates aligned with StadiumCrowd.tsx)
      const upperRows = 7;
      const upperStepUp = 0.78;
      const upperStartDist = baseDist + 10.6;
      for (let r = 0; r < upperRows; r++) {
        const dist = upperStartDist + r * stepOut;
        const y = 7.3 + r * upperStepUp + upperStepUp / 2;
        const pos: [number, number, number] =
          axis === "z" ? [0, y, sign * dist] : [sign * dist, y, 0];
        const scale: [number, number, number] =
          axis === "z"
            ? [spanLength, upperStepUp, stepOut + 0.08]
            : [stepOut + 0.08, upperStepUp, spanLength];
        risers.push({ position: pos, scale });

        const seatStep = 1.85;
        const count = Math.floor((spanLength - 3.0) / seatStep);
        const startOffset = -((count - 1) * seatStep) / 2;
        for (let s = 0; s < count; s++) {
          const along = startOffset + s * seatStep;
          const seatPos: [number, number, number] =
            axis === "z"
              ? [along, y + upperStepUp / 2 + 0.22, sign * (dist - 0.15)]
              : [sign * (dist - 0.15), y + upperStepUp / 2 + 0.22, along];
          const rotY =
            axis === "z"
              ? sign === -1
                ? 0
                : Math.PI
              : sign === -1
                ? Math.PI / 2
                : -Math.PI / 2;
          const color =
            r === 2
              ? accentRowColor
              : seatPalette[(r * 5 + s) % seatPalette.length];
          seats.push({
            position: seatPos,
            scale: [1, 1, 1],
            rotationY: rotY,
            color,
          });
        }
      }

      // Outer structural columns + cantilevered brushed-steel trusses + angled tension struts + roof deck
      const outerDist = baseDist + 20.4;
      const roofInnerDist = baseDist + 9.8;
      const roofMidDist = (outerDist + roofInnerDist) / 2;
      const roofSpanDepth = outerDist - roofInnerDist + 1.2;
      const roofY = 18.2;

      const diagOuter = outerDist - 0.4;
      const diagInner = baseDist + 10.6;
      const diagMidDist = (diagOuter + diagInner) * 0.5;
      const diagLen = Math.hypot(diagOuter - diagInner, roofY - 0.36 - 14.3);
      const diagPitch = Math.atan2(roofY - 0.36 - 14.3, diagOuter - diagInner);

      const colCount = axis === "z" ? 9 : 6;
      const colSpan = spanLength - 6.0;
      for (let c = 0; c < colCount; c++) {
        const along = -colSpan / 2 + (c * colSpan) / Math.max(1, colCount - 1);
        const colPos: [number, number, number] =
          axis === "z"
            ? [along, roofY / 2, sign * outerDist]
            : [sign * outerDist, roofY / 2, along];
        columns.push({ position: colPos, scale: [1, roofY, 1] });

        // Primary horizontal steel cantilever girder
        const trussPos: [number, number, number] =
          axis === "z"
            ? [along, roofY - 0.32, sign * roofMidDist]
            : [sign * roofMidDist, roofY - 0.32, along];
        const trussScale: [number, number, number] =
          axis === "z"
            ? [0.44, 0.56, roofSpanDepth]
            : [roofSpanDepth, 0.56, 0.44];
        trusses.push({ position: trussPos, scale: trussScale });

        if (showDetailedTrusses) {
          // Angled cantilever tension tie reaching from perimeter column up toward canopy lip
          const diagPos: [number, number, number] =
            axis === "z"
              ? [along, 16.07, sign * diagMidDist]
              : [sign * diagMidDist, 16.07, along];
          const diagScale: [number, number, number] =
            axis === "z" ? [0.22, 0.26, diagLen] : [diagLen, 0.26, 0.22];
          trusses.push({
            position: diagPos,
            scale: diagScale,
            rotationX: axis === "z" ? sign * diagPitch : 0,
            rotationZ: axis === "x" ? -sign * diagPitch : 0,
          });
        }
      }

      if (showDetailedTrusses) {
        // Twin longitudinal overhead steel tension ring beams beneath the canopy
        for (const ringOffset of [11.9, 16.6] as const) {
          const ringDist = baseDist + ringOffset;
          trusses.push({
            position:
              axis === "z"
                ? [0, roofY - 0.58, sign * ringDist]
                : [sign * ringDist, roofY - 0.58, 0],
            scale:
              axis === "z"
                ? [spanLength + 2.0, 0.28, 0.24]
                : [0.24, 0.28, spanLength + 2.0],
          });
        }
      }

      const roofPos: [number, number, number] =
        axis === "z"
          ? [0, roofY + 0.08, sign * roofMidDist]
          : [sign * roofMidDist, roofY + 0.08, 0];
      const roofScale: [number, number, number] =
        axis === "z"
          ? [spanLength + 4, 0.28, roofSpanDepth]
          : [roofSpanDepth, 0.28, spanLength + 4];
      roofPanels.push({ position: roofPos, scale: roofScale });

      const canopyLipDist = baseDist + 9.24;
      const canopyRailPos: [number, number, number] =
        axis === "z"
          ? [0, roofY - 0.12, sign * canopyLipDist]
          : [sign * canopyLipDist, roofY - 0.12, 0];
      const canopyRailScale: [number, number, number] =
        axis === "z"
          ? [spanLength + 3.6, 0.15, 0.14]
          : [0.14, 0.15, spanLength + 3.6];
      canopyLeds.push({ position: canopyRailPos, scale: canopyRailScale });
    };

    buildStand("z", -1, 114);
    buildStand("z", 1, 114);
    buildStand("x", -1, 76);
    buildStand("x", 1, 76);

    // Twin overhead Jumbotron structural hanger struts attaching to West & East canopy lips
    for (const endSign of [-1, 1] as const) {
      const hx = endSign * 70.1;
      trusses.push(
        { position: [hx, 17.55, -5.8], scale: [0.32, 1.4, 0.32] },
        { position: [hx, 17.55, 5.8], scale: [0.32, 1.4, 0.32] }
      );
    }

    // 4 architectural corner piers linking the stands cleanly
    const cornerSigns: Array<[-1 | 1, -1 | 1]> = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    for (const [sx, sz] of cornerSigns) {
      const cx = sx * (innerHalfX + 9.5);
      const cz = sz * (innerHalfZ + 9.5);
      columns.push({ position: [cx, 9.1, cz], scale: [2.4, 18.2, 2.4] });
      risers.push({
        position: [sx * (innerHalfX + 5.2), 3.6, sz * (innerHalfZ + 5.2)],
        scale: [9.5, 7.2, 9.5],
      });

      cornerUplights.push(
        {
          position: [cx - sx * 1.24, 12.6, cz],
          scale: [0.08, 10.6, 0.18],
        },
        {
          position: [cx, 12.6, cz - sz * 1.24],
          scale: [0.18, 10.6, 0.08],
        }
      );
    }

    // Perimeter LED board housings
    const ledFrames: InstanceSpec[] = [
      { position: [-38.5, 0.49, -37.6], scale: [33.0, 0.94, 0.26] },
      { position: [38.5, 0.49, -37.6], scale: [33.0, 0.94, 0.26] },
      { position: [0, 0.49, 37.6], scale: [110.0, 0.94, 0.26] },
      { position: [-56.8, 0.49, 0], scale: [0.26, 0.94, 71.0] },
      { position: [56.8, 0.49, 0], scale: [0.26, 0.94, 71.0] },
    ];

    // Touchline technical area dugouts (North sideline center gap: clear of -34.0 touchline & ±38.5 LEDs)
    const dugoutFrames: InstanceSpec[] = [];
    const dugoutTrim: InstanceSpec[] = [];
    const dugoutSeats: InstanceSpec[] = [];
    for (const dx of [-11.5, 11.5] as const) {
      const isHome = dx < 0;
      // Sleek base step podium + dark anodized arched side ribs + rear glass sill
      dugoutFrames.push(
        { position: [dx, 0.07, -39.2], scale: [9.6, 0.14, 2.35] },
        { position: [dx, 0.19, -40.25], scale: [9.5, 0.22, 0.16] },
        { position: [dx - 4.65, 1.02, -39.35], scale: [0.1, 1.85, 2.05] },
        { position: [dx + 4.65, 1.02, -39.35], scale: [0.1, 1.85, 2.05] }
      );
      // Illuminated top front visor LED edge trim (electric blue Home / silver-white Away)
      dugoutTrim.push({
        position: [dx, 1.46, -38.15],
        scale: [9.35, 0.055, 0.06],
        color: isHome ? "#00A3FF" : "#E4E4E7",
      });
      for (let s = 0; s < 8; s++) {
        const sx = dx - 3.5 + s * 1.0;
        dugoutSeats.push({
          position: [sx, 0.48, -39.45],
          scale: [1.0, 1.0, 1.0],
          rotationY: 0,
          color: isHome ? "#0069a8" : "#3f3f46",
        });
      }
    }

    return {
      risers,
      seats,
      columns,
      trusses,
      roofPanels,
      fascia,
      canopyLeds,
      fasciaLeds,
      cornerUplights,
      ledFrames,
      dugoutFrames,
      dugoutTrim,
      dugoutSeats,
    };
  }, [showDetailedTrusses]);

  useEffect(() => {
    if (!shellAssets) return;
    applyInstances(risersRef.current, layout.risers);
    applyInstances(seatsRef.current, layout.seats);
    applyInstances(columnsRef.current, layout.columns);
    applyInstances(trussesRef.current, layout.trusses);
    applyInstances(roofPanelsRef.current, layout.roofPanels);
    applyInstances(fasciaRef.current, layout.fascia);
    applyInstances(ledFrameRef.current, layout.ledFrames);
    applyInstances(dugoutFrameRef.current, layout.dugoutFrames);
    applyInstances(dugoutTrimRef.current, layout.dugoutTrim);
    applyInstances(dugoutSeatsRef.current, layout.dugoutSeats);

    if (showArchRails && archMaterials) {
      applyInstances(canopyLedRef.current, layout.canopyLeds);
      applyInstances(fasciaLedRef.current, layout.fasciaLeds);
    }
    if (showCornerUplights && archMaterials) {
      applyInstances(cornerUplightRef.current, layout.cornerUplights);
    }
  }, [shellAssets, layout, archMaterials, showArchRails, showCornerUplights]);

  if (!shellAssets) {
    return null;
  }

  return (
    <group name="stadium-architectural-shell">
      {/* Concrete bowl risers and retaining walls */}
      <instancedMesh
        ref={risersRef}
        args={[shellAssets.boxGeo, undefined, layout.risers.length]}
        receiveShadow
      >
        <meshStandardMaterial color="#101318" roughness={0.9} metalness={0.08} />
      </instancedMesh>

      {/* Instanced seats across lower and upper tiers */}
      <instancedMesh
        ref={seatsRef}
        args={[shellAssets.seatGeo, undefined, layout.seats.length]}
        receiveShadow
      >
        <meshStandardMaterial roughness={0.58} metalness={0.16} />
      </instancedMesh>

      {/* Continuous illuminated VIP Hospitality Skybox glass ribbons (warm amber contrast) */}
      <group name="vip-hospitality-skyboxes">
        {/* North stand (-Z) */}
        <mesh position={[0, 6.4, -51.62]}>
          <planeGeometry args={[113.4, 1.2]} />
          <meshStandardMaterial
            map={shellAssets.vipSideTex}
            emissiveMap={shellAssets.vipSideTex}
            emissive="#F5A642"
            emissiveIntensity={0.85}
            roughness={0.2}
            metalness={0.35}
            envMapIntensity={1.1}
          />
        </mesh>
        {/* South stand (+Z) */}
        <mesh position={[0, 6.4, 51.62]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[113.4, 1.2]} />
          <meshStandardMaterial
            map={shellAssets.vipSideTex}
            emissiveMap={shellAssets.vipSideTex}
            emissive="#F5A642"
            emissiveIntensity={0.85}
            roughness={0.2}
            metalness={0.35}
            envMapIntensity={1.1}
          />
        </mesh>
        {/* West stand (-X) */}
        <mesh position={[-70.62, 6.4, 0]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[75.4, 1.2]} />
          <meshStandardMaterial
            map={shellAssets.vipEndTex}
            emissiveMap={shellAssets.vipEndTex}
            emissive="#F5A642"
            emissiveIntensity={0.85}
            roughness={0.2}
            metalness={0.35}
            envMapIntensity={1.1}
          />
        </mesh>
        {/* East stand (+X) */}
        <mesh position={[70.62, 6.4, 0]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[75.4, 1.2]} />
          <meshStandardMaterial
            map={shellAssets.vipEndTex}
            emissiveMap={shellAssets.vipEndTex}
            emissive="#F5A642"
            emissiveIntensity={0.85}
            roughness={0.2}
            metalness={0.35}
            envMapIntensity={1.1}
          />
        </mesh>
      </group>

      {/* Mid-tier architectural dark-blue fascia cornice band */}
      <instancedMesh
        ref={fasciaRef}
        args={[shellAssets.boxGeo, undefined, layout.fascia.length]}
      >
        <meshStandardMaterial
          color="#0a2038"
          emissive="#00A3FF"
          emissiveIntensity={0.2}
          roughness={0.38}
          metalness={0.55}
        />
      </instancedMesh>

      {/* Architectural canopy inner-lip & mezzanine fascia LED rails (HIGH & MEDIUM) */}
      {showArchRails && archMaterials ? (
        <>
          <instancedMesh
            ref={canopyLedRef}
            name="stadium-canopy-led-rails"
            args={[
              shellAssets.boxGeo,
              archMaterials.canopyMat,
              layout.canopyLeds.length,
            ]}
            frustumCulled={false}
          />
          <instancedMesh
            ref={fasciaLedRef}
            name="stadium-fascia-led-rails"
            args={[
              shellAssets.boxGeo,
              archMaterials.fasciaMat,
              layout.fasciaLeds.length,
            ]}
            frustumCulled={false}
          />
        </>
      ) : null}

      {/* Architectural corner pier vertical uplight strips (HIGH quality only) */}
      {showCornerUplights && archMaterials ? (
        <instancedMesh
          ref={cornerUplightRef}
          name="stadium-corner-uplights"
          args={[
            shellAssets.boxGeo,
            archMaterials.canopyMat,
            layout.cornerUplights.length,
          ]}
          frustumCulled={false}
        />
      ) : null}

      {/* Outer perimeter structural columns */}
      <instancedMesh
        ref={columnsRef}
        args={[shellAssets.columnGeo, undefined, layout.columns.length]}
      >
        <meshStandardMaterial
          color="#212834"
          roughness={0.52}
          metalness={0.62}
          envMapIntensity={1.0}
        />
      </instancedMesh>

      {/* Cantilevered brushed-steel roof trusses, tension chords & ring purlins */}
      <instancedMesh
        ref={trussesRef}
        args={[shellAssets.boxGeo, undefined, layout.trusses.length]}
      >
        <meshStandardMaterial
          color="#465366"
          roughness={0.34}
          metalness={0.76}
          envMapIntensity={1.25}
        />
      </instancedMesh>

      {/* Roof canopy deck */}
      <instancedMesh
        ref={roofPanelsRef}
        args={[shellAssets.boxGeo, undefined, layout.roofPanels.length]}
      >
        <meshStandardMaterial color="#0b0e14" roughness={0.82} metalness={0.3} />
      </instancedMesh>

      {/* Twin overhead dark-bezel Stadium Jumbotrons (West & East canopy inner lips) */}
      <group name="stadium-twin-jumbotrons">
        {([-1, 1] as const).map((endSign) => (
          <group
            key={`jumbotron-${endSign}`}
            position={[endSign * 69.8, 15.35, 0]}
            rotation={[0, endSign === -1 ? Math.PI / 2 : -Math.PI / 2, 0]}
          >
            <group rotation={[0.09, 0, 0]}>
              {/* Dark brushed anodized bezel cabinet */}
              <mesh>
                <boxGeometry args={[18.8, 4.9, 0.72]} />
                <meshStandardMaterial
                  color="#0a0e15"
                  roughness={0.34}
                  metalness={0.72}
                  envMapIntensity={1.15}
                />
              </mesh>
              {/* Cached live score & clock minute LED screen face */}
              <mesh position={[0, 0, 0.37]}>
                <planeGeometry args={[17.8, 4.15]} />
                <meshStandardMaterial
                  map={shellAssets.jumboTex}
                  emissiveMap={shellAssets.jumboTex}
                  emissive="#ffffff"
                  emissiveIntensity={ledBannerSpec.goalPulse ? 0.92 : 0.76}
                  roughness={0.28}
                  metalness={0.1}
                />
              </mesh>
            </group>
          </group>
        ))}
      </group>

      {/* Perimeter LED board housings */}
      <instancedMesh
        ref={ledFrameRef}
        args={[shellAssets.boxGeo, undefined, layout.ledFrames.length]}
      >
        <meshStandardMaterial color="#090b10" roughness={0.68} metalness={0.38} />
      </instancedMesh>

      {/* Dynamic pitchside LED display faces driven by match score & goal state */}
      <mesh position={[-38.5, 0.49, -37.45]}>
        <planeGeometry args={[32.6, 0.82]} />
        <meshStandardMaterial
          map={shellAssets.sideTex}
          emissiveMap={shellAssets.sideTex}
          emissive={ledEmissiveColor}
          emissiveIntensity={ledEmissiveIntensity}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[38.5, 0.49, -37.45]}>
        <planeGeometry args={[32.6, 0.82]} />
        <meshStandardMaterial
          map={shellAssets.sideTex}
          emissiveMap={shellAssets.sideTex}
          emissive={ledEmissiveColor}
          emissiveIntensity={ledEmissiveIntensity}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[0, 0.49, 37.45]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[109.4, 0.82]} />
        <meshStandardMaterial
          map={shellAssets.sideTex}
          emissiveMap={shellAssets.sideTex}
          emissive={ledEmissiveColor}
          emissiveIntensity={ledEmissiveIntensity}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[-56.65, 0.49, 0]} rotation={[0, Math.PI / 2, 0]}>
        <planeGeometry args={[70.4, 0.82]} />
        <meshStandardMaterial
          map={shellAssets.endTex}
          emissiveMap={shellAssets.endTex}
          emissive={ledEmissiveColor}
          emissiveIntensity={ledEmissiveIntensity}
          roughness={0.35}
        />
      </mesh>
      <mesh position={[56.65, 0.49, 0]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[70.4, 0.82]} />
        <meshStandardMaterial
          map={shellAssets.endTex}
          emissiveMap={shellAssets.endTex}
          emissive={ledEmissiveColor}
          emissiveIntensity={ledEmissiveIntensity}
          roughness={0.35}
        />
      </mesh>

      {/* Curved dark-tinted glass touchline team dugouts with illuminated edge trim */}
      <group name="touchline-team-dugouts">
        <instancedMesh
          ref={dugoutFrameRef}
          args={[shellAssets.boxGeo, undefined, layout.dugoutFrames.length]}
          castShadow
        >
          <meshStandardMaterial
            color="#181d26"
            roughness={0.36}
            metalness={0.68}
            envMapIntensity={1.1}
          />
        </instancedMesh>

        {([-11.5, 11.5] as const).map((dx) => (
          <mesh
            key={`dugout-glass-${dx}`}
            position={[dx, 0.42, -39.2]}
            rotation={[0, 0, Math.PI / 2]}
            geometry={shellAssets.dugoutCanopyGeo}
            material={shellAssets.dugoutGlassMat}
          />
        ))}

        <instancedMesh
          ref={dugoutTrimRef}
          args={[shellAssets.boxGeo, undefined, layout.dugoutTrim.length]}
        >
          <meshBasicMaterial />
        </instancedMesh>

        <instancedMesh
          ref={dugoutSeatsRef}
          args={[shellAssets.seatGeo, undefined, layout.dugoutSeats.length]}
        >
          <meshStandardMaterial roughness={0.55} metalness={0.18} />
        </instancedMesh>
      </group>
    </group>
  );
}
