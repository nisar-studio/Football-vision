import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import * as THREE from "three";
import { STARTING_TWENTY_TWO } from "./formationPresets";
import { createSharedPlayerAssets, PlayerModel } from "./PlayerModel";

export interface PlayersLayerHandle {
  getPlayerGroup: (playerId: string) => THREE.Group | undefined;
  getAllPlayerGroups: () => ReadonlyMap<string, THREE.Group>;
}

export interface PlayersLayerProps {
  showJerseyBadges?: boolean;
}

export const PlayersLayer = forwardRef<PlayersLayerHandle, PlayersLayerProps>(
  function PlayersLayer({ showJerseyBadges = true }, ref) {
    const playerGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
    const sharedAssets = useMemo(() => createSharedPlayerAssets(), []);

    useEffect(() => {
      return () => {
        sharedAssets.dispose();
      };
    }, [sharedAssets]);

    useImperativeHandle(
      ref,
      () => ({
        getPlayerGroup: (playerId: string) =>
          playerGroupsRef.current.get(playerId),
        getAllPlayerGroups: () => playerGroupsRef.current,
      }),
      []
    );

    const registerPlayerRef = useCallback(
      (playerId: string) => (node: THREE.Group | null) => {
        if (node) {
          playerGroupsRef.current.set(playerId, node);
        } else {
          playerGroupsRef.current.delete(playerId);
        }
      },
      []
    );

    return (
      <group name="players-layer">
        {STARTING_TWENTY_TWO.map((player) => (
          <PlayerModel
            key={player.id}
            player={player}
            assets={sharedAssets}
            showBadge={showJerseyBadges}
            groupRef={registerPlayerRef(player.id)}
          />
        ))}
      </group>
    );
  }
);
