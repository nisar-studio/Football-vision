import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { usePlaybackStore } from "../../store/usePlaybackStore";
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
import { createSharedPlayerAssets, PlayerModel } from "./PlayerModel";

export interface PlayersLayerHandle {
  getPlayerGroup: (playerId: string) => THREE.Group | undefined;
  getAllPlayerGroups: () => ReadonlyMap<string, THREE.Group>;
  setPlayerAnimation: (
    playerId: string,
    state: FSMAnimationState,
    speed?: number
  ) => void;
}

export interface PlayersLayerProps {
  showJerseyBadges?: boolean;
}

export const PlayersLayer = forwardRef<PlayersLayerHandle, PlayersLayerProps>(
  function PlayersLayer({ showJerseyBadges = true }, ref) {
    const playerGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
    const glbSlotsRef = useRef<
      Map<string, { bodyPivot: THREE.Group; glbMount: THREE.Group }>
    >(new Map());
    const sharedAssets = useMemo(() => createSharedPlayerAssets(), []);
    const animController = useMemo(() => new PlayerAnimationController(), []);

    const animTestMode = usePlaybackStore((state) => state.animTestMode);
    const testPlayerId = usePlaybackStore((state) => state.testPlayerId);
    const testAnimState = usePlaybackStore((state) => state.testAnimState);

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
        animController.dispose();
        sharedAssets.dispose();
      };
    }, [animController, sharedAssets]);

    // Sync Animation Test Mode overrides cleanly without per-frame allocations
    useEffect(() => {
      STARTING_TWENTY_TWO.forEach((p, idx) => {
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
          // Slight phase stagger comes from registration; keep baseline stance alive
          void idx;
          animController.setPlayerState(p.id, defaultState, 0);
        }
      });
    }, [animTestMode, testPlayerId, testAnimState, animController]);

    // Single centralized 60Hz animation update loop for all 22 players
    useFrame((state, delta) => {
      animController.update(delta, state.clock.elapsedTime);
    });

    useImperativeHandle(
      ref,
      () => ({
        getPlayerGroup: (playerId: string) =>
          playerGroupsRef.current.get(playerId),
        getAllPlayerGroups: () => playerGroupsRef.current,
        setPlayerAnimation: (playerId, state, speed = 0) => {
          animController.setPlayerState(playerId, state, speed);
        },
      }),
      [animController]
    );

    const handleMountRig = useCallback(
      (
        player: FormationPlayerSpec,
        rig: PlayerJointRig,
        glbMount: THREE.Group
      ) => {
        playerGroupsRef.current.set(player.id, rig.root);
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
        glbSlotsRef.current.delete(playerId);
        animController.unregisterPlayer(playerId);
      },
      [animController]
    );

    return (
      <group name="players-layer">
        {STARTING_TWENTY_TWO.map((player) => (
          <PlayerModel
            key={player.id}
            player={player}
            assets={sharedAssets}
            showBadge={showJerseyBadges}
            onMountRig={handleMountRig}
            onUnmountRig={handleUnmountRig}
          />
        ))}
      </group>
    );
  }
);
