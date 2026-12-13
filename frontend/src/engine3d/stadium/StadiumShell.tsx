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
  rotationY?: number;
  color?: string;
}

const LED_CANVAS_WIDTH = 1024;
const LED_CANVAS_HEIGHT = 64;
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
    dummy.rotation.set(0, s.rotationY ?? 0, 0);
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

    // Crisp pitch-green top/bottom rails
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

  // Restrained electric-blue top/bottom rails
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

function createSharedLedAssets(): {
  canvas: HTMLCanvasElement;
  sideTex: THREE.CanvasTexture;
  endTex: THREE.CanvasTexture;
} {
  const canvas = document.createElement("canvas");
  canvas.width = LED_CANVAS_WIDTH;
  canvas.height = LED_CANVAS_HEIGHT;

  paintLedCanvas(canvas, {
    homeLabel: "HOME",
    awayLabel: "AWAY",
    homeScore: 0,
    awayScore: 0,
    hasMatch: false,
    dataSource: null,
    goalPulse: false,
  });

  const makeTex = (repeatX: number): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(repeatX, 1);
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    canvas,
    sideTex: makeTex(3),
    endTex: makeTex(2),
  };
}

interface ShellStaticAssets {
  boxGeo: THREE.BoxGeometry;
  seatGeo: THREE.BoxGeometry;
  columnGeo: THREE.CylinderGeometry;
  ledCanvas: HTMLCanvasElement;
  sideTex: THREE.CanvasTexture;
  endTex: THREE.CanvasTexture;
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
  const dugoutSeatsRef = useRef<THREE.InstancedMesh | null>(null);

  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const showArchRails = graphicsQuality !== GraphicsQuality.LOW;
  const showCornerUplights = graphicsQuality === GraphicsQuality.HIGH;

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

  // Primitive serialized selector guarantees StadiumShell re-renders and repaints
  // the LED canvas strictly on discrete score, source, or goal-pulse transitions.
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
    const spec: LedBannerSpec = {
      homeLabel: rawHome === "HOM" ? "HOME" : rawHome,
      awayLabel: rawAway === "AWY" ? "AWAY" : rawAway,
      homeScore,
      awayScore,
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

  // StrictMode-safe creation & disposal of shell geometries and shared LED CanvasTextures
  useEffect(() => {
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const seatGeo = new THREE.BoxGeometry(0.46, 0.44, 0.48);
    const columnGeo = new THREE.CylinderGeometry(0.45, 0.55, 1, 10);
    const led = createSharedLedAssets();

    const created: ShellStaticAssets = {
      boxGeo,
      seatGeo,
      columnGeo,
      ledCanvas: led.canvas,
      sideTex: led.sideTex,
      endTex: led.endTex,
    };
    setShellAssets(created);

    return () => {
      boxGeo.dispose();
      seatGeo.dispose();
      columnGeo.dispose();
      led.sideTex.dispose();
      led.endTex.dispose();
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

  // Redraw shared 1024x64 LED canvas ONLY on discrete score/source/goal-pulse transitions
  useEffect(() => {
    if (!shellAssets) return;
    paintLedCanvas(shellAssets.ledCanvas, ledBannerSpec);
    shellAssets.sideTex.needsUpdate = true;
    shellAssets.endTex.needsUpdate = true;
  }, [shellAssets, ledBannerSpec]);

  useFrame((state, rawDelta) => {
    if (!shellAssets) return;

    const dt = Math.min(rawDelta, 0.1);
    const step = dt * scrollSpeedRef.current;
    shellAssets.sideTex.offset.x = (shellAssets.sideTex.offset.x + step) % 1;
    shellAssets.endTex.offset.x = (shellAssets.endTex.offset.x + step) % 1;

    // Goal-Sync Light Show: mutate shared architectural LED materials directly (zero allocs)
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

    // Helper to build a straight stand along X or Z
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

        // Individual seats on this row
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

      // Mezzanine fascia band + flush front architectural LED rail
      const midDist = baseDist + 10.1;
      const midPos: [number, number, number] =
        axis === "z" ? [0, 6.55, sign * midDist] : [sign * midDist, 6.55, 0];
      const midScale: [number, number, number] =
        axis === "z" ? [spanLength, 0.55, 0.45] : [0.45, 0.55, spanLength];
      fascia.push({ position: midPos, scale: midScale });

      const fasciaRailDist = baseDist + 9.83;
      const fasciaRailPos: [number, number, number] =
        axis === "z"
          ? [0, 6.55, sign * fasciaRailDist]
          : [sign * fasciaRailDist, 6.55, 0];
      const fasciaRailScale: [number, number, number] =
        axis === "z"
          ? [spanLength - 0.4, 0.13, 0.08]
          : [0.08, 0.13, spanLength - 0.4];
      fasciaLeds.push({ position: fasciaRailPos, scale: fasciaRailScale });

      // Upper tier: 7 rows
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

      // Outer structural columns + cantilevered roof trusses + canopy deck
      const outerDist = baseDist + 20.4;
      const roofInnerDist = baseDist + 9.8;
      const roofMidDist = (outerDist + roofInnerDist) / 2;
      const roofSpanDepth = outerDist - roofInnerDist + 1.2;
      const roofY = 18.2;

      const colCount = axis === "z" ? 9 : 6;
      const colSpan = spanLength - 6.0;
      for (let c = 0; c < colCount; c++) {
        const along = -colSpan / 2 + (c * colSpan) / Math.max(1, colCount - 1);
        const colPos: [number, number, number] =
          axis === "z"
            ? [along, roofY / 2, sign * outerDist]
            : [sign * outerDist, roofY / 2, along];
        columns.push({ position: colPos, scale: [1, roofY, 1] });

        const trussPos: [number, number, number] =
          axis === "z"
            ? [along, roofY - 0.35, sign * roofMidDist]
            : [sign * roofMidDist, roofY - 0.35, along];
        const trussScale: [number, number, number] =
          axis === "z"
            ? [0.42, 0.55, roofSpanDepth]
            : [roofSpanDepth, 0.55, 0.42];
        trusses.push({ position: trussPos, scale: trussScale });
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

      // Inner roof canopy lip LED accent rail (flush along roofMidDist - roofSpanDepth/2 = baseDist + 9.2)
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

    // 4 architectural corner piers linking the stands cleanly without overlapping roofs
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

      // Architectural corner pier vertical uplight strips on pitch-facing walls above riser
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
      // North side split around dugout bay (x in [-21, 21])
      { position: [-38.5, 0.49, -37.6], scale: [33.0, 0.94, 0.26] },
      { position: [38.5, 0.49, -37.6], scale: [33.0, 0.94, 0.26] },
      // South side continuous
      { position: [0, 0.49, 37.6], scale: [110.0, 0.94, 0.26] },
      // West and East goal-end boards
      { position: [-56.8, 0.49, 0], scale: [0.26, 0.94, 71.0] },
      { position: [56.8, 0.49, 0], scale: [0.26, 0.94, 71.0] },
    ];

    // Two technical area dugouts on North sideline (z = -39.2m)
    const dugoutFrames: InstanceSpec[] = [];
    const dugoutSeats: InstanceSpec[] = [];
    for (const dx of [-11.5, 11.5]) {
      // Back wall, canopy roof, two side posts
      dugoutFrames.push(
        { position: [dx, 1.05, -40.1], scale: [9.2, 2.1, 0.14] },
        { position: [dx, 2.12, -39.1], scale: [9.2, 0.1, 2.1] },
        { position: [dx - 4.55, 1.05, -39.1], scale: [0.12, 2.1, 2.0] },
        { position: [dx + 4.55, 1.05, -39.1], scale: [0.12, 2.1, 2.0] }
      );
      for (let s = 0; s < 8; s++) {
        const sx = dx - 3.5 + s * 1.0;
        dugoutSeats.push({
          position: [sx, 0.48, -39.4],
          scale: [1.0, 1.0, 1.0],
          rotationY: 0,
          color: dx < 0 ? "#0069a8" : "#27272a",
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
      dugoutSeats,
    };
  }, []);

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
        <meshStandardMaterial roughness={0.62} metalness={0.14} />
      </instancedMesh>

      {/* Mid-tier architectural dark-blue fascia band */}
      <instancedMesh
        ref={fasciaRef}
        args={[shellAssets.boxGeo, undefined, layout.fascia.length]}
      >
        <meshStandardMaterial
          color="#0a2038"
          emissive="#00A3FF"
          emissiveIntensity={0.22}
          roughness={0.4}
          metalness={0.5}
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
        <meshStandardMaterial color="#181c24" roughness={0.65} metalness={0.45} />
      </instancedMesh>

      {/* Cantilevered roof canopy trusses */}
      <instancedMesh
        ref={trussesRef}
        args={[shellAssets.boxGeo, undefined, layout.trusses.length]}
      >
        <meshStandardMaterial color="#1f2530" roughness={0.5} metalness={0.6} />
      </instancedMesh>

      {/* Roof canopy deck */}
      <instancedMesh
        ref={roofPanelsRef}
        args={[shellAssets.boxGeo, undefined, layout.roofPanels.length]}
      >
        <meshStandardMaterial color="#0b0d12" roughness={0.85} metalness={0.25} />
      </instancedMesh>

      {/* Perimeter LED board housings */}
      <instancedMesh
        ref={ledFrameRef}
        args={[shellAssets.boxGeo, undefined, layout.ledFrames.length]}
      >
        <meshStandardMaterial color="#090b10" roughness={0.7} metalness={0.35} />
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

      {/* Technical area dugouts */}
      <instancedMesh
        ref={dugoutFrameRef}
        args={[shellAssets.boxGeo, undefined, layout.dugoutFrames.length]}
        castShadow
      >
        <meshStandardMaterial color="#181c23" roughness={0.4} metalness={0.55} />
      </instancedMesh>
      <instancedMesh
        ref={dugoutSeatsRef}
        args={[shellAssets.seatGeo, undefined, layout.dugoutSeats.length]}
      >
        <meshStandardMaterial roughness={0.55} metalness={0.18} />
      </instancedMesh>
    </group>
  );
}
