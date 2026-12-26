import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import {
  GraphicsQuality,
  playbackClockRef,
  usePlaybackStore,
} from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import {
  AnimationState,
  MatchEventType,
  TeamSide,
} from "../../types/matchContract";
import {
  FSMAnimationState,
  PlayerAnimationController,
  type PlayerJointRig,
  tryLoadGlbRig,
  tryLoadMixamoFbxBundle,
} from "./animationFSM";
import {
  type FormationPlayerSpec,
  STARTING_TWENTY_TWO,
} from "./formationPresets";
import {
  createSharedPlayerAssets,
  PlayerModel,
  resolveKitType,
  type SharedPlayerAssets,
} from "./PlayerModel";

export interface PlayersLayerHandle {
  getPlayerGroup: (playerId: string) => THREE.Group | undefined;
  getAllPlayerGroups: () => ReadonlyMap<string, THREE.Group>;
  getPlayerAnimationState: (playerId: string) => FSMAnimationState | undefined;
  setPlayerAnimation: (
    playerId: string,
    state: FSMAnimationState,
    speed?: number
  ) => void;
}

export interface PlayersLayerProps {
  showJerseyBadges?: boolean;
  graphicsQuality?: GraphicsQuality;
}

const TELEPORT_SNAP_SQ = 64.0;
const KICK_IMPULSE_MAX_DIST_SQ = 1.6 * 1.6;

interface MatchActionTrigger {
  time: number;
  kind: "PASS" | "SHOT" | "TACKLE" | "GK_REACT";
  duration: number;
  primaryId: string | null;
  offendingId: string | null;
  posX: number | null;
  posZ: number | null;
}

function mapContractStateToFsm(
  contractState: AnimationState,
  isGoalkeeper: boolean
): FSMAnimationState {
  if (contractState === AnimationState.IDLE && isGoalkeeper) {
    return FSMAnimationState.GK_READY;
  }
  return contractState;
}

export const PlayersLayer = forwardRef<PlayersLayerHandle, PlayersLayerProps>(
  function PlayersLayer(
    { showJerseyBadges = true, graphicsQuality = GraphicsQuality.HIGH },
    ref
  ) {
    const { gl } = useThree();
    const maxAniso = Math.min(16, gl.capabilities.getMaxAnisotropy());
    const playerGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
    const haloMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map());
    const glbSlotsRef = useRef<
      Map<string, { bodyPivot: THREE.Group; glbMount: THREE.Group }>
    >(new Map());
    const shadowsEnabledRef = useRef(graphicsQuality !== GraphicsQuality.LOW);
    shadowsEnabledRef.current = graphicsQuality !== GraphicsQuality.LOW;

    const lastSeekVersionRef = useRef(-1);
    const prevClockRef = useRef(0);
    const prevBallRef = useRef({
      valid: false,
      x: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
    });
    const [sharedAssets, setSharedAssets] = useState<SharedPlayerAssets | null>(
      null
    );
    const animController = useMemo(() => new PlayerAnimationController(), []);

    const animTestMode = usePlaybackStore((state) => state.animTestMode);
    const testPlayerId = usePlaybackStore((state) => state.testPlayerId);
    const testAnimState = usePlaybackStore((state) => state.testAnimState);
    const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
    const matchEvents = usePlaybackStore((state) => state.matchEvents);
    const activeMatchDetail = usePlaybackStore(
      (state) => state.activeMatchDetail
    );

    const actionTriggers = useMemo<MatchActionTrigger[]>(() => {
      const out: MatchActionTrigger[] = [];
      for (let i = 0; i < matchEvents.length; i += 1) {
        const ev = matchEvents[i];
        if (ev.event_type === MatchEventType.PASS) {
          out.push({
            time: ev.match_clock_seconds,
            kind: "PASS",
            duration: 0.45,
            primaryId: ev.primary_player_id ?? null,
            offendingId: null,
            posX: ev.position?.x ?? null,
            posZ: ev.position?.z ?? null,
          });
        } else if (
          ev.event_type === MatchEventType.SHOT ||
          ev.event_type === MatchEventType.GOAL
        ) {
          out.push({
            time: ev.match_clock_seconds,
            kind: "SHOT",
            duration: 0.45,
            primaryId: ev.primary_player_id ?? null,
            offendingId: null,
            posX: ev.position?.x ?? null,
            posZ: ev.position?.z ?? null,
          });
        } else if (
          ev.event_type === MatchEventType.FOUL ||
          ev.event_type === MatchEventType.TACKLE
        ) {
          out.push({
            time: ev.match_clock_seconds,
            kind: "TACKLE",
            duration: 0.52,
            primaryId: ev.primary_player_id ?? null,
            offendingId: ev.verdict?.offending_player_id ?? null,
            posX: ev.position?.x ?? null,
            posZ: ev.position?.z ?? null,
          });
        } else if (ev.event_type === MatchEventType.SAVE) {
          out.push({
            time: ev.match_clock_seconds,
            kind: "GK_REACT",
            duration: 0.65,
            primaryId: ev.primary_player_id ?? null,
            offendingId: null,
            posX: ev.position?.x ?? null,
            posZ: ev.position?.z ?? null,
          });
        }
      }
      return out;
    }, [matchEvents]);

    const activeSquad = useMemo<FormationPlayerSpec[]>(() => {
      if (!activeMatchDetail || activeMatchDetail.players.length === 0) {
        return STARTING_TWENTY_TWO;
      }
      const fallbackHome = STARTING_TWENTY_TWO.filter(
        (p) => p.team === TeamSide.HOME
      );
      const fallbackAway = STARTING_TWENTY_TWO.filter(
        (p) => p.team === TeamSide.AWAY
      );
      let homeIdx = 0;
      let awayIdx = 0;
      return activeMatchDetail.players.map((p) => {
        const isHome = p.team === TeamSide.HOME;
        const pool = isHome ? fallbackHome : fallbackAway;
        const idx = isHome ? homeIdx++ : awayIdx++;
        const fallback = pool[Math.min(idx, pool.length - 1)];
        return {
          id: p.player_id,
          team: p.team,
          jerseyNumber: p.jersey_number,
          fullName: p.full_name,
          positionCode: p.position_role,
          x: fallback.x,
          z: fallback.z,
          yaw: fallback.yaw,
        };
      });
    }, [activeMatchDetail]);

    const gkPlayerIds = useMemo(() => {
      const ids = new Set<string>();
      for (const p of activeSquad) {
        if (p.positionCode === "GK") {
          ids.add(p.id);
        }
      }
      return ids;
    }, [activeSquad]);

    const selectedPlayerId = useUIStore((state) => state.selectedPlayerId);
    const hoveredPlayerId = useUIStore((state) => state.hoveredPlayerId);
    const selectPlayer = useUIStore((state) => state.selectPlayer);
    const setHoveredPlayerId = useUIStore((state) => state.setHoveredPlayerId);

    const attachClonedModelToSlot = useCallback(
      (playerId: string, cloned: THREE.Object3D) => {
        const slot = glbSlotsRef.current.get(playerId);
        if (!slot) return;
        slot.glbMount.clear();
        slot.glbMount.add(cloned);
        slot.glbMount.visible = true;
        slot.bodyPivot.visible = false;
      },
      []
    );

    // Sync SkinnedMesh shadow casting immediately when quality switches between HIGH/MEDIUM and LOW
    useEffect(() => {
      animController.setFbxCastShadow(graphicsQuality !== GraphicsQuality.LOW);
    }, [graphicsQuality, animController]);

    // StrictMode-safe singleton cached Mixamo FBX loading (with optional GLB & procedural fallbacks)
    useEffect(() => {
      let cancelled = false;

      void tryLoadMixamoFbxBundle(maxAniso).then((bundle) => {
        if (cancelled) return;
        if (bundle) {
          animController.attachMixamoFbxTemplate(
            bundle,
            shadowsEnabledRef.current,
            attachClonedModelToSlot
          );
          return;
        }

        void tryLoadGlbRig("/models/player_rig.glb").then((template) => {
          if (cancelled || !template) return;
          animController.attachGlbTemplate(template, attachClonedModelToSlot);
        });
      });

      const debugWin = window as unknown as {
        __fvGetPlayerAnimSnapshot?: () => ReturnType<
          PlayerAnimationController["getDebugMotionSnapshot"]
        >;
      };
      const snapshotFn = () => animController.getDebugMotionSnapshot();
      debugWin.__fvGetPlayerAnimSnapshot = snapshotFn;

      return () => {
        cancelled = true;
        if (debugWin.__fvGetPlayerAnimSnapshot === snapshotFn) {
          delete debugWin.__fvGetPlayerAnimSnapshot;
        }
        document.body.style.cursor = "auto";
        animController.dispose();
      };
    }, [animController, attachClonedModelToSlot, maxAniso]);

    useEffect(() => {
      const created = createSharedPlayerAssets();
      setSharedAssets(created);
      return () => {
        created.dispose();
        setSharedAssets(null);
      };
    }, []);

    useEffect(() => {
      animController.resetTransientActions();
      prevBallRef.current.valid = false;
      prevClockRef.current = playbackClockRef.current;
    }, [activeMatchId, animController]);

    useEffect(() => {
      if (activeMatchId) return;

      activeSquad.forEach((p) => {
        const group = playerGroupsRef.current.get(p.id);
        if (group) {
          group.position.set(p.x, 0, p.z);
          group.rotation.y = p.yaw;
        }

        const defaultState =
          p.positionCode === "GK"
            ? FSMAnimationState.GK_READY
            : FSMAnimationState.IDLE;

        if (animTestMode && p.id === testPlayerId) {
          const speed =
            testAnimState === FSMAnimationState.SPRINT
              ? 7.8
              : testAnimState === FSMAnimationState.JOG ||
                  testAnimState === FSMAnimationState.DRIBBLE
                ? 4.2
                : testAnimState === FSMAnimationState.WALK
                  ? 1.8
                  : 0;
          animController.setPlayerState(p.id, testAnimState, speed);
        } else {
          animController.setPlayerState(p.id, defaultState, 0);
        }
      });
    }, [
      activeMatchId,
      activeSquad,
      animTestMode,
      testPlayerId,
      testAnimState,
      animController,
    ]);

    // Centralized 60Hz interpolation application, Mixamo AnimationMixer cross-fading & selection halo
    useFrame((state, rawDelta) => {
      const elapsed = state.clock.elapsedTime;
      const clampedRawDt = Math.min(rawDelta, 0.1);
      const frame = SHARED_INTERPOLATED_FRAME;

      if (frame.valid) {
        const { isPlaying, playbackSpeed } = usePlaybackStore.getState();
        const clockSec = playbackClockRef.current;
        const prevClock = prevClockRef.current;
        prevClockRef.current = clockSec;

        const seekChanged =
          lastSeekVersionRef.current !== playbackClockRef.seekVersion;
        lastSeekVersionRef.current = playbackClockRef.seekVersion;
        const scrubbedBackward = clockSec < prevClock - 0.05;
        const jumpDelta = Math.abs(clockSec - prevClock);
        const snapPose = seekChanged || jumpDelta > 0.35;

        if (scrubbedBackward) {
          animController.resetTransientActions();
          prevBallRef.current.valid = false;
        }

        const bx = frame.ball.x;
        const bz = frame.ball.z;

        const triggerGkShotReaction = (
          targetX: number,
          targetZ: number,
          initialElapsed: number
        ) => {
          gkPlayerIds.forEach((gkId) => {
            const gk = frame.players.get(gkId);
            if (!gk) return;
            if (Math.abs(targetX - gk.x) > 32) return;
            const localLeft =
              (targetX - gk.x) * Math.cos(gk.yaw) -
              (targetZ - gk.z) * Math.sin(gk.yaw);
            animController.triggerAction(
              gkId,
              "GK_REACT",
              0.65,
              localLeft,
              initialElapsed
            );
          });
        };

        frame.players.forEach((pf) => {
          const group = playerGroupsRef.current.get(pf.playerId);
          let teleported = snapPose;
          if (group) {
            const dxPos = pf.x - group.position.x;
            const dzPos = pf.z - group.position.z;
            if (dxPos * dxPos + dzPos * dzPos > TELEPORT_SNAP_SQ) {
              teleported = true;
            }
            group.position.set(pf.x, 0, pf.z);
          }

          const authoritativeSpeed = Math.hypot(pf.vx, pf.vz);
          animController.setPlayerMotion(
            pf.playerId,
            mapContractStateToFsm(
              pf.animationState,
              gkPlayerIds.has(pf.playerId) || pf.jerseyNumber === 1
            ),
            authoritativeSpeed,
            pf.yaw,
            bx - pf.x,
            bz - pf.z,
            frame.ball.inPlay,
            teleported
          );
        });

        for (let i = 0; i < actionTriggers.length; i += 1) {
          const ev = actionTriggers[i];
          const crossedDuringPlay =
            !scrubbedBackward && prevClock < ev.time && clockSec >= ev.time;
          const insideSeekWindow =
            snapPose &&
            clockSec >= ev.time - 0.04 &&
            clockSec <= ev.time + ev.duration;

          if (!crossedDuringPlay && !insideSeekWindow) continue;

          const initialAge = Math.max(0, clockSec - ev.time);
          if (ev.kind === "PASS" || ev.kind === "SHOT") {
            if (ev.primaryId) {
              animController.triggerAction(
                ev.primaryId,
                ev.kind,
                0.45,
                1,
                initialAge
              );
            }
            if (ev.kind === "SHOT") {
              triggerGkShotReaction(ev.posX ?? bx, ev.posZ ?? bz, initialAge);
            }
          } else if (ev.kind === "TACKLE") {
            const targetId = ev.offendingId ?? ev.primaryId;
            if (targetId) {
              animController.triggerAction(
                targetId,
                "TACKLE",
                0.52,
                1,
                initialAge
              );
            }
          } else if (ev.kind === "GK_REACT") {
            triggerGkShotReaction(ev.posX ?? bx, ev.posZ ?? bz, initialAge);
          }
        }

        const prevBall = prevBallRef.current;
        if (prevBall.valid && isPlaying && !snapPose) {
          const posJump = Math.hypot(bx - prevBall.x, bz - prevBall.z);
          if (posJump < 6.0) {
            const dvx = frame.ball.vx - prevBall.vx;
            const dvy = frame.ball.vy - prevBall.vy;
            const dvz = frame.ball.vz - prevBall.vz;
            const impulse = Math.hypot(dvx, dvy, dvz);
            const currSpeed = Math.hypot(
              frame.ball.vx,
              frame.ball.vy,
              frame.ball.vz
            );
            if (impulse > 7.2 && currSpeed >= 5.2 && frame.ball.y <= 1.6) {
              let kickerId: string | null = null;
              let bestDistSq = KICK_IMPULSE_MAX_DIST_SQ;
              frame.players.forEach((pf) => {
                const dx = pf.x - bx;
                const dz = pf.z - bz;
                const dSq = dx * dx + dz * dz;
                if (dSq <= bestDistSq) {
                  bestDistSq = dSq;
                  kickerId = pf.playerId;
                }
              });
              if (kickerId) {
                animController.triggerAction(
                  kickerId,
                  currSpeed >= 18 ? "SHOT" : "PASS",
                  0.45,
                  1
                );
              }
              if (currSpeed >= 18) {
                triggerGkShotReaction(bx, bz, 0);
              }
            }
          }
        }

        prevBall.valid = true;
        prevBall.x = bx;
        prevBall.z = bz;
        prevBall.vx = frame.ball.vx;
        prevBall.vy = frame.ball.vy;
        prevBall.vz = frame.ball.vz;

        if (
          isPlaying &&
          Math.abs(bx) > 35 &&
          Math.hypot(frame.ball.vx, frame.ball.vz) > 12
        ) {
          gkPlayerIds.forEach((gkId) => {
            const gk = frame.players.get(gkId);
            if (!gk) return;
            if (
              Math.sign(gk.x) === Math.sign(bx) &&
              Math.sign(frame.ball.vx) === Math.sign(gk.x)
            ) {
              const localLeft =
                (bx - gk.x) * Math.cos(gk.yaw) -
                (bz - gk.z) * Math.sin(gk.yaw);
              animController.triggerAction(gkId, "GK_REACT", 0.55, localLeft, 0);
            }
          });
        }

        const matchDt = isPlaying
          ? Math.min(rawDelta, 0.05) * playbackSpeed
          : 0;
        animController.updatePlayback(matchDt, clampedRawDt, clockSec, snapPose);
      } else {
        prevBallRef.current.valid = false;
        animController.updatePlayback(clampedRawDt, clampedRawDt, elapsed, false);
      }

      const selId = useUIStore.getState().selectedPlayerId;
      if (selId) {
        const halo = haloMeshesRef.current.get(selId);
        if (halo) {
          const pulse = 1 + 0.08 * Math.sin(elapsed * 5.0);
          halo.scale.set(pulse, pulse, 1);
        }
      }
    });

    useImperativeHandle(
      ref,
      () => ({
        getPlayerGroup: (playerId: string) =>
          playerGroupsRef.current.get(playerId),
        getAllPlayerGroups: () => playerGroupsRef.current,
        getPlayerAnimationState: (playerId: string) =>
          animController.getPlayerState(playerId),
        setPlayerAnimation: (playerId, state, speed = 0) => {
          animController.setPlayerState(playerId, state, speed);
        },
      }),
      [animController]
    );

    const handleSelectPlayer = useCallback(
      (playerId: string) => {
        selectPlayer(playerId);
      },
      [selectPlayer]
    );

    const handleHoverChange = useCallback(
      (playerId: string, hovered: boolean) => {
        if (hovered) {
          setHoveredPlayerId(playerId);
          document.body.style.cursor = "pointer";
        } else if (useUIStore.getState().hoveredPlayerId === playerId) {
          setHoveredPlayerId(null);
          document.body.style.cursor = "auto";
        }
      },
      [setHoveredPlayerId]
    );

    const handleMountRig = useCallback(
      (
        player: FormationPlayerSpec,
        rig: PlayerJointRig,
        glbMount: THREE.Group,
        haloMesh: THREE.Mesh
      ) => {
        playerGroupsRef.current.set(player.id, rig.root);
        haloMeshesRef.current.set(player.id, haloMesh);
        glbSlotsRef.current.set(player.id, {
          bodyPivot: rig.bodyPivot,
          glbMount,
        });
        const phaseOffset =
          (player.jerseyNumber * 0.73 + (player.team === "AWAY" ? 1.7 : 0)) %
          (Math.PI * 2);
        animController.registerProceduralPlayer(
          player.id,
          player.positionCode === "GK",
          resolveKitType(player),
          player.jerseyNumber,
          phaseOffset,
          rig,
          glbMount
        );
      },
      [animController]
    );

    const handleUnmountRig = useCallback(
      (playerId: string) => {
        playerGroupsRef.current.delete(playerId);
        haloMeshesRef.current.delete(playerId);
        glbSlotsRef.current.delete(playerId);
        animController.unregisterPlayer(playerId);
      },
      [animController]
    );

    if (!sharedAssets) {
      return null;
    }

    return (
      <group name="players-layer">
        {activeSquad.map((player) => (
          <PlayerModel
            key={player.id}
            player={player}
            assets={sharedAssets}
            showBadge={showJerseyBadges}
            isSelected={selectedPlayerId === player.id}
            isHovered={hoveredPlayerId === player.id}
            onSelect={handleSelectPlayer}
            onHoverChange={handleHoverChange}
            onMountRig={handleMountRig}
            onUnmountRig={handleUnmountRig}
          />
        ))}
      </group>
    );
  }
);
