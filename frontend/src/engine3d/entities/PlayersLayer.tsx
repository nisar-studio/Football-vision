import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { SHARED_INTERPOLATED_FRAME } from "../../store/frameBuffer";
import {
  playbackClockRef,
  usePlaybackStore,
} from "../../store/usePlaybackStore";
import { useUIStore } from "../../store/useUIStore";
import { AnimationState, TeamSide } from "../../types/matchContract";
import {
  FSMAnimationState,
  PlayerAnimationController,
  type PlayerJointRig,
  tryLoadGlbRig,
} from "./animationFSM";
import {
  type FormationPlayerSpec,
  STARTING_TWENTY_TWO,
} from "./formationPresets";
import {
  createSharedPlayerAssets,
  PlayerModel,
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
  function PlayersLayer({ showJerseyBadges = true }, ref) {
    const playerGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
    const haloMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map());
    const glbSlotsRef = useRef<
      Map<string, { bodyPivot: THREE.Group; glbMount: THREE.Group }>
    >(new Map());
    const lastSeekVersionRef = useRef(-1);
    const [sharedAssets, setSharedAssets] = useState<SharedPlayerAssets | null>(null);
    const animController = useMemo(() => new PlayerAnimationController(), []);

    const animTestMode = usePlaybackStore((state) => state.animTestMode);
    const testPlayerId = usePlaybackStore((state) => state.testPlayerId);
    const testAnimState = usePlaybackStore((state) => state.testAnimState);
    const activeMatchId = usePlaybackStore((state) => state.activeMatchId);
    const activeMatchDetail = usePlaybackStore(
      (state) => state.activeMatchDetail
    );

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

    useEffect(() => {
      let cancelled = false;
      void tryLoadGlbRig("/models/player_rig.glb").then((template) => {
        if (cancelled || !template) return;
        animController.attachGlbTemplate(template, (playerId, cloned) => {
          const slot = glbSlotsRef.current.get(playerId);
          if (!slot) return;
          slot.glbMount.clear();
          slot.glbMount.add(cloned);
          slot.glbMount.visible = true;
          slot.bodyPivot.visible = false;
        });
      });

      return () => {
        cancelled = true;
        document.body.style.cursor = "auto";
        animController.dispose();
      };
    }, [animController]);

    useEffect(() => {
      const created = createSharedPlayerAssets();
      setSharedAssets(created);
      return () => {
        created.dispose();
        setSharedAssets(null);
      };
    }, []);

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
    }, [activeMatchId, activeSquad, animTestMode, testPlayerId, testAnimState, animController]);

    // Centralized 60Hz interpolation application, skeletal/procedural animation & selection halo
    useFrame((state, delta) => {
      const elapsed = state.clock.elapsedTime;
      const frame = SHARED_INTERPOLATED_FRAME;

      if (frame.valid) {
        const { isPlaying, playbackSpeed } = usePlaybackStore.getState();

        frame.players.forEach((pf) => {
          const group = playerGroupsRef.current.get(pf.playerId);
          if (group) {
            group.position.set(pf.x, 0, pf.z);
            group.rotation.y = pf.yaw;
          }
          animController.setPlayerState(
            pf.playerId,
            mapContractStateToFsm(
              pf.animationState,
              gkPlayerIds.has(pf.playerId) || pf.jerseyNumber === 1
            ),
            pf.speed
          );
        });

        const seekChanged = lastSeekVersionRef.current !== playbackClockRef.seekVersion;
        if (seekChanged) {
          lastSeekVersionRef.current = playbackClockRef.seekVersion;
        }

        const animDelta = isPlaying
          ? delta * playbackSpeed
          : seekChanged
            ? 0.05
            : 0;

        if (animDelta > 0) {
          animController.update(animDelta, playbackClockRef.current);
        }
      } else {
        animController.update(delta, elapsed);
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
          phaseOffset,
          rig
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
