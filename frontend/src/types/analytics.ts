/**
 * Deterministic Tactical Analytics TypeScript definitions.
 * Strictly mirrors backend/app/schemas/analytics_schemas.py.
 */

import type { DataSourceType, TeamSide } from "./matchContract";

export interface SpatialHeatmaps {
  cols_x: number;
  rows_z: number;
  pitch_length_m: number;
  pitch_width_m: number;
  home_team: number[][];
  away_team: number[][];
  players: Record<string, number[][]>;
}

export interface PassNetworkNode {
  player_id: string;
  team: TeamSide;
  jersey_number: number;
  role: string | null;
  full_name: string | null;
  avg_x: number;
  avg_z: number;
  touch_count: number;
  passes_made: number;
  passes_received: number;
}

export interface PassNetworkEdge {
  from_player_id: string;
  to_player_id: string;
  pass_count: number;
}

export interface TeamPassingNetwork {
  team: TeamSide;
  total_passes: number;
  nodes: PassNetworkNode[];
  edges: PassNetworkEdge[];
}

export interface PassingNetworksPayload {
  home: TeamPassingNetwork;
  away: TeamPassingNetwork;
}

export type ShotOutcome = "GOAL" | "SAVED" | "OFF_TARGET";

export interface ShotMapEntry {
  event_id: string;
  tick: number;
  match_clock_seconds: number;
  team: TeamSide;
  player_id: string | null;
  x: number;
  z: number;
  distance_to_goal_m: number;
  goal_angle_rad: number;
  xg: number;
  is_goal: boolean;
  is_on_target: boolean;
  outcome: ShotOutcome;
}

export interface TeamSummaryStats {
  possession_pct: number;
  possession_ticks: number;
  xg: number;
  goals: number;
  total_passes: number;
  shots: number;
  shots_on_target: number;
  fouls_committed: number;
  offsides: number;
  yellow_cards: number;
  red_cards: number;
}

export interface MatchAnalytics {
  match_id: string;
  possession_home: number;
  possession_away: number;
  xg_home: number;
  xg_away: number;
  heatmaps: SpatialHeatmaps;
  passing_networks: PassingNetworksPayload;
  shot_map: ShotMapEntry[];
  home_stats: TeamSummaryStats;
  away_stats: TeamSummaryStats;
  total_ticks_analyzed: number;
  computed_at: string;
  data_source: DataSourceType;
}

export interface TacticalOverlayFlags {
  heatmap: boolean;
  passingNetwork: boolean;
  movementTrails: boolean;
  shotMap: boolean;
  pitchControl: boolean;
  shotArcs: boolean;
  defensiveLines: boolean;
}

export type TacticalScope = "HOME" | "AWAY" | "SELECTED_PLAYER";
