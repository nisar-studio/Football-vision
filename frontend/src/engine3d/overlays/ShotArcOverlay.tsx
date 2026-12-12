import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { frameBuffer } from "../../store/frameBuffer";
import { playbackClockRef, usePlaybackStore } from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import {
  MatchEventType,
  TeamSide,
  type MatchEvent,
} from "../../types/matchContract";
import { STARTING_TWENTY_TWO } from "../entities/formationPresets";
import { createCalloutBadgeTexture } from "./overlayUtils";

const SHOT_WINDOW_LEAD_TICKS = 2;
const SHOT_WINDOW_TRAIL_TICKS = 35;
const MAX_FLIGHT_SCAN_TICKS = 32;
const TUBE_SEGMENTS = 48;
const RADIAL_SEGMENTS = 8;
const TUBE_RADIUS = 0.055;
const TELEPORT_SNAP_DIST_SQ = 64.0;
const GOAL_COLOR = "#22C55E";
const SHOT_COLOR = "#00A3FF";

interface ShotArcEpisode {
  id: string;
  kickTick: number;
  flightEndTick: number;
  windowStartTick: number;
  windowEndTick: number;
  isGoal: boolean;
  title: string;
  telemetryLine: string;
  points: THREE.Vector3[];
}

function buildFallbackParabolicPoints(
  startX: number,
  startY: number,
  startZ: number,
  targetGoalX: number,
  targetZ: number,
  isGoal: boolean
): THREE.Vector3[] {
  const endY = isGoal ? 1.15 : 0.95;
  const dist = Math.hypot(targetGoalX - startX, targetZ - startZ);
  const arcLift = Math.min(2.6, Math.max(0.45, dist * 0.06));
  const steps = 12;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const s = i / steps;
    const x = startX + (targetGoalX - startX) * s;
    const z = startZ + (targetZ - startZ) * s;
    const y = startY + (endY - startY) * s + 4 * arcLift * s * (1 - s);
    pts.push(new THREE.Vector3(x, Math.max(0.11, y), z));
  }
  return pts;
}

function resolvePlayerTag(
  playerId: string | null | undefined,
  team: TeamSide | null | undefined,
  playerMap: Map<string, { fullName: string; jerseyNumber: number }>
): string {
  if (playerId) {
    const info = playerMap.get(playerId);
    if (info) {
      const surname = info.fullName.trim().split(/\s+/).pop() || info.fullName;
      return `#${info.jerseyNumber} ${surname}`;
    }
  }
  if (team === TeamSide.HOME) return "Home";
  if (team === TeamSide.AWAY) return "Away";
  return "Attempt";
}

function findActiveEpisodeIndex(
  episodes: readonly ShotArcEpisode[],
  currentTickFloat: number
): number {
  let chosen = -1;
  for (let i = 0; i < episodes.length; i += 1) {
    const ep = episodes[i];
    if (
      currentTickFloat >= ep.windowStartTick &&
      currentTickFloat <= ep.windowEndTick
    ) {
      chosen = i;
    }
  }
  return chosen;
}

interface ShotSceneAssets {
  tubeGeometry: THREE.TubeGeometry;
  tubeMaterial: THREE.MeshBasicMaterial;
  originRingGeo: THREE.RingGeometry;
  originRingMat: THREE.MeshBasicMaterial;
  badgeTex: THREE.CanvasTexture;
  spriteMat: THREE.SpriteMaterial;
  startPos: [number, number, number];
  badgePos: [number, number, number];
}

function createShotSceneAssets(episode: ShotArcEpisode): ShotSceneAssets | null {
  if (episode.points.length < 2) {
    return null;
  }

  const colorHex = episode.isGoal ? GOAL_COLOR : SHOT_COLOR;
  const curve = new THREE.CatmullRomCurve3(
    episode.points,
    false,
    "catmullrom",
    0.35
  );
  const tubeGeometry = new THREE.TubeGeometry(
    curve,
    TUBE_SEGMENTS,
    TUBE_RADIUS,
    RADIAL_SEGMENTS,
    false
  );
  const tubeMaterial = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });

  const originRingGeo = new THREE.RingGeometry(0.24, 0.36, 28);
  const originRingMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const badgeTex = createCalloutBadgeTexture({
    title: episode.title,
    subtitle: episode.telemetryLine,
    accentColor: colorHex,
  });
  const spriteMat = new THREE.SpriteMaterial({
    map: badgeTex,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    depthTest: false,
  });

  const startPoint = episode.points[0];
  const apexPoint = curve.getPointAt(0.5);
  const badgePos: [number, number, number] = [
    apexPoint.x,
    Math.max(1.85, apexPoint.y + 1.25),
    apexPoint.z,
  ];

  // Initialize exact draw range for current playback clock immediately on mount
  const hz = Math.max(1, frameBuffer.getFrameRateHz());
  const currentTickFloat = playbackClockRef.current * hz;
  const flightSpan = Math.max(1, episode.flightEndTick - episode.kickTick);
  const rawProgress = (currentTickFloat - episode.kickTick) / flightSpan;
  const clampedProgress = Math.max(0.06, Math.min(1, rawProgress));
  const visibleSegments = Math.max(
    1,
    Math.min(TUBE_SEGMENTS, Math.ceil(clampedProgress * TUBE_SEGMENTS))
  );
  tubeGeometry.setDrawRange(0, visibleSegments * RADIAL_SEGMENTS * 6);

  return {
    tubeGeometry,
    tubeMaterial,
    originRingGeo,
    originRingMat,
    badgeTex,
    spriteMat,
    startPos: [startPoint.x, 0.055, startPoint.z],
    badgePos,
  };
}

function disposeShotSceneAssets(assets: ShotSceneAssets): void {
  assets.tubeGeometry.dispose();
  assets.tubeMaterial.dispose();
  assets.originRingGeo.dispose();
  assets.originRingMat.dispose();
  assets.badgeTex.dispose();
  assets.spriteMat.dispose();
}

export function ShotArcOverlay() {
  const enabled = useUIStore((state) => state.tacticalOverlays.shotArcs);
  const matchAnalytics = useUIStore((state) => state.matchAnalytics);
  const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
  const activeMatchDetail = usePlaybackStore((state) => state.activeMatchDetail);
  const matchEvents = usePlaybackStore((state) => state.matchEvents);
  const loadedChunksCount = usePlaybackStore((state) => state.loadedChunksCount);

  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const activeIndexRef = useRef<number>(-1);
  const [sceneAssets, setSceneAssets] = useState<ShotSceneAssets | null>(null);

  const episodes = useMemo<ShotArcEpisode[]>(() => {
    if (!enabled || !activeMatchId || matchEvents.length === 0) {
      return [];
    }

    const playerMap = new Map<string, { fullName: string; jerseyNumber: number }>();
    for (const p of STARTING_TWENTY_TWO) {
      playerMap.set(p.id, {
        fullName: p.fullName,
        jerseyNumber: p.jerseyNumber,
      });
    }
    if (activeMatchDetail) {
      for (const p of activeMatchDetail.players) {
        playerMap.set(p.player_id, {
          fullName: p.full_name,
          jerseyNumber: p.jersey_number,
        });
      }
    }

    const analyticsShotByEventId = new Map<
      string,
      { x: number; z: number; xg: number; distance_to_goal_m: number }
    >();
    if (matchAnalytics) {
      for (const entry of matchAnalytics.shot_map) {
        analyticsShotByEventId.set(entry.event_id, entry);
      }
    }

    // Track defensive stop ticks (SAVE) so saved shot arcs end cleanly at the keeper touch
    const saveTicks: Array<{ tick: number; team: TeamSide | null | undefined }> = [];
    const sortedEvents = [...matchEvents].sort((a, b) => a.tick - b.tick);
    for (const ev of sortedEvents) {
      if (ev.event_type === MatchEventType.SAVE) {
        saveTicks.push({ tick: ev.tick, team: ev.team });
      }
    }

    const rawShots: MatchEvent[] = [];
    const rawGoals: MatchEvent[] = [];
    for (const ev of sortedEvents) {
      if (ev.event_type === MatchEventType.SHOT) {
        rawShots.push(ev);
      } else if (ev.event_type === MatchEventType.GOAL) {
        rawGoals.push(ev);
      }
    }

    // Pair companion GOAL events emitted after a simulator SHOT event
    const pairedGoalEventIds = new Set<string>();
    const shotToCompanionGoal = new Map<string, MatchEvent>();
    for (const goalEv of rawGoals) {
      let bestShot: MatchEvent | null = null;
      for (let i = rawShots.length - 1; i >= 0; i -= 1) {
        const s = rawShots[i];
        if (
          s.tick <= goalEv.tick &&
          goalEv.tick - s.tick <= 30 &&
          (!s.team || !goalEv.team || s.team === goalEv.team)
        ) {
          bestShot = s;
          break;
        }
      }
      if (bestShot && !shotToCompanionGoal.has(bestShot.event_id)) {
        shotToCompanionGoal.set(bestShot.event_id, goalEv);
        pairedGoalEventIds.add(goalEv.event_id);
      }
    }

    interface CanonicalShotInput {
      id: string;
      kickTick: number;
      companionGoalTick: number | null;
      isGoal: boolean;
      event: MatchEvent;
    }

    const canonicalInputs: CanonicalShotInput[] = [];
    for (const shotEv of rawShots) {
      const companion = shotToCompanionGoal.get(shotEv.event_id) ?? null;
      canonicalInputs.push({
        id: shotEv.event_id,
        kickTick: shotEv.tick,
        companionGoalTick: companion ? companion.tick : null,
        isGoal: companion !== null,
        event: shotEv,
      });
    }
    for (const goalEv of rawGoals) {
      if (!pairedGoalEventIds.has(goalEv.event_id)) {
        canonicalInputs.push({
          id: goalEv.event_id,
          kickTick: goalEv.tick,
          companionGoalTick: goalEv.tick,
          isGoal: true,
          event: goalEv,
        });
      }
    }
    canonicalInputs.sort((a, b) => a.kickTick - b.kickTick);

    const maxLoadedTick = frameBuffer.getMaxLoadedTick();
    const result: ShotArcEpisode[] = [];

    for (const item of canonicalInputs) {
      const ev = item.event;
      const aShot = analyticsShotByEventId.get(ev.event_id);
      const kickFrame = frameBuffer.getFrameAtTick(item.kickTick);
      const startBall = kickFrame?.ball;

      const startX = startBall?.position.x ?? aShot?.x ?? ev.position?.x ?? 0;
      const startY = Math.max(
        0.11,
        startBall?.position.y ?? ev.position?.y ?? 0.14
      );
      const startZ = startBall?.position.z ?? aShot?.z ?? ev.position?.z ?? 0;

      const stopSave = saveTicks.find(
        (sv) =>
          sv.tick > item.kickTick &&
          sv.tick <= item.kickTick + 25 &&
          (!ev.team || !sv.team || sv.team !== ev.team)
      );

      let flightStopTick = item.kickTick + MAX_FLIGHT_SCAN_TICKS;
      if (item.companionGoalTick !== null && item.companionGoalTick > item.kickTick) {
        flightStopTick = Math.min(flightStopTick, item.companionGoalTick);
      }
      if (stopSave) {
        flightStopTick = Math.min(flightStopTick, stopSave.tick);
      }
      if (maxLoadedTick >= item.kickTick) {
        flightStopTick = Math.min(flightStopTick, maxLoadedTick);
      }

      // Extract real ball positions and peak velocity magnitude from frameBuffer
      const points: THREE.Vector3[] = [];
      let peakSpeedMs = 0;

      if (kickFrame) {
        const kv = kickFrame.ball.velocity;
        peakSpeedMs = Math.max(peakSpeedMs, Math.hypot(kv.x, kv.y, kv.z));
        points.push(new THREE.Vector3(startX, startY, startZ));

        let prevX = startX;
        let prevZ = startZ;

        for (let t = item.kickTick + 1; t <= flightStopTick; t += 1) {
          const frame = frameBuffer.getFrameAtTick(t);
          if (!frame) break;

          const b = frame.ball;
          const dx = b.position.x - prevX;
          const dz = b.position.z - prevZ;
          // Stop cleanly before kickoff/restart teleport jumps (> 8m in 0.1s)
          if (dx * dx + dz * dz > TELEPORT_SNAP_DIST_SQ) {
            break;
          }

          if (t <= item.kickTick + 2) {
            const sp = Math.hypot(b.velocity.x, b.velocity.y, b.velocity.z);
            peakSpeedMs = Math.max(peakSpeedMs, sp);
          }

          points.push(
            new THREE.Vector3(
              b.position.x,
              Math.max(0.11, b.position.y),
              b.position.z
            )
          );
          prevX = b.position.x;
          prevZ = b.position.z;

          if (!b.in_play) {
            break;
          }
          // Stop cleanly once ball crosses deeply inside the goal frame
          if (item.isGoal && Math.abs(b.position.x) >= 53.3) {
            break;
          }
        }
      }

      const targetGoalX =
        ev.team === TeamSide.HOME
          ? 52.5
          : ev.team === TeamSide.AWAY
            ? -52.5
            : startX >= 0
              ? 52.5
              : -52.5;

      // Fallback parabolic trajectory only if sparse reconstructed data lacks 3 forward ticks
      const finalPoints =
        points.length >= 3
          ? points
          : buildFallbackParabolicPoints(
              startX,
              startY,
              startZ,
              targetGoalX,
              Math.max(-3.1, Math.min(3.1, startZ * 0.25)),
              item.isGoal
            );

      const distanceM =
        aShot?.distance_to_goal_m ??
        Math.hypot(targetGoalX - startX, 0 - startZ);
      const xgVal =
        typeof ev.xg === "number"
          ? ev.xg
          : typeof aShot?.xg === "number"
            ? aShot.xg
            : null;
      const speedKmh = peakSpeedMs > 0.8 ? Math.round(peakSpeedMs * 3.6) : null;

      const telemetryParts: string[] = [];
      if (speedKmh !== null) {
        telemetryParts.push(`${speedKmh} km/h`);
      }
      telemetryParts.push(`${distanceM.toFixed(1)}m`);
      if (xgVal !== null) {
        telemetryParts.push(`${xgVal.toFixed(2)} xG`);
      }

      const playerLabel = resolvePlayerTag(
        ev.primary_player_id,
        ev.team,
        playerMap
      );
      const title = item.isGoal
        ? `GOAL · ${playerLabel}`
        : `SHOT · ${playerLabel}`;

      const flightTicks = Math.max(4, finalPoints.length - 1);
      const endReferenceTick = item.companionGoalTick ?? item.kickTick;

      result.push({
        id: item.id,
        kickTick: item.kickTick,
        flightEndTick: item.kickTick + flightTicks,
        windowStartTick: Math.max(0, item.kickTick - SHOT_WINDOW_LEAD_TICKS),
        windowEndTick: endReferenceTick + SHOT_WINDOW_TRAIL_TICKS,
        isGoal: item.isGoal,
        title,
        telemetryLine: telemetryParts.join(" • "),
        points: finalPoints,
      });
    }

    return result;
  }, [
    enabled,
    activeMatchId,
    activeMatchDetail,
    matchEvents,
    matchAnalytics,
    loadedChunksCount,
  ]);

  // Reset active episode cleanly whenever match/episodes list changes
  useEffect(() => {
    activeIndexRef.current = -1;
    setActiveIndex(-1);
  }, [episodes]);

  const activeEpisode =
    activeIndex >= 0 && activeIndex < episodes.length
      ? episodes[activeIndex]
      : null;

  useEffect(() => {
    if (!activeEpisode) {
      setSceneAssets(null);
      return;
    }

    const built = createShotSceneAssets(activeEpisode);
    setSceneAssets(built);
    return () => {
      if (built) {
        disposeShotSceneAssets(built);
      }
      setSceneAssets(null);
    };
  }, [activeEpisode]);

  useFrame(() => {
    if (!enabled || episodes.length === 0) {
      if (activeIndexRef.current !== -1) {
        activeIndexRef.current = -1;
        setActiveIndex(-1);
      }
      return;
    }

    const hz = Math.max(1, frameBuffer.getFrameRateHz());
    const currentTickFloat = playbackClockRef.current * hz;
    const nextIdx = findActiveEpisodeIndex(episodes, currentTickFloat);

    if (nextIdx !== activeIndexRef.current) {
      activeIndexRef.current = nextIdx;
      setActiveIndex(nextIdx);
      return;
    }

    if (nextIdx < 0 || !sceneAssets) {
      return;
    }

    const ep = episodes[nextIdx];
    const flightSpan = Math.max(1, ep.flightEndTick - ep.kickTick);
    const rawProgress = (currentTickFloat - ep.kickTick) / flightSpan;
    const clampedProgress = Math.max(0.06, Math.min(1, rawProgress));
    const visibleSegments = Math.max(
      1,
      Math.min(TUBE_SEGMENTS, Math.ceil(clampedProgress * TUBE_SEGMENTS))
    );
    sceneAssets.tubeGeometry.setDrawRange(
      0,
      visibleSegments * RADIAL_SEGMENTS * 6
    );

    // Restrained fade in ahead of kick and gentle fade out near window end
    let alphaScale = 1.0;
    if (currentTickFloat < ep.kickTick) {
      alphaScale = Math.max(
        0.25,
        1.0 - (ep.kickTick - currentTickFloat) / SHOT_WINDOW_LEAD_TICKS
      );
    } else if (currentTickFloat > ep.windowEndTick - 6) {
      alphaScale = Math.max(0, (ep.windowEndTick - currentTickFloat) / 6);
    }

    sceneAssets.tubeMaterial.opacity = 0.92 * alphaScale;
    sceneAssets.originRingMat.opacity = 0.85 * alphaScale;
    sceneAssets.spriteMat.opacity = 0.96 * alphaScale;
  });

  if (!enabled || !sceneAssets) {
    return null;
  }

  return (
    <group name="shot-arc-broadcast-overlay">
      <mesh
        geometry={sceneAssets.tubeGeometry}
        material={sceneAssets.tubeMaterial}
        renderOrder={6}
      />

      <mesh
        position={sceneAssets.startPos}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={sceneAssets.originRingGeo}
        material={sceneAssets.originRingMat}
        renderOrder={6}
      />

      <sprite
        position={sceneAssets.badgePos}
        scale={[7.2, 1.9, 1]}
        material={sceneAssets.spriteMat}
        renderOrder={12}
      />
    </group>
  );
}
