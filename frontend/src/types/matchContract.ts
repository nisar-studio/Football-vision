/**
 * Unified Match Data Contract (UMDC) TypeScript definitions.
 * Strictly mirrors backend/app/schemas/match_contract.py and v1 rules/matches payloads.
 */

export const DataSourceType = {
  SIMULATED: "SIMULATED",
  HISTORICAL_RECONSTRUCTED: "HISTORICAL_RECONSTRUCTED",
  LIVE_EVENTS: "LIVE_EVENTS",
} as const;

export type DataSourceType =
  (typeof DataSourceType)[keyof typeof DataSourceType];

export const AnimationState = {
  IDLE: "IDLE",
  WALK: "WALK",
  JOG: "JOG",
  SPRINT: "SPRINT",
  PASS: "PASS",
  SHOOT: "SHOOT",
  TACKLE: "TACKLE",
  STUMBLE: "STUMBLE",
  DRIBBLE: "DRIBBLE",
  HEADER: "HEADER",
  SAVE: "SAVE",
  CELEBRATE: "CELEBRATE",
} as const;

export type AnimationState =
  (typeof AnimationState)[keyof typeof AnimationState];

export const TeamSide = {
  HOME: "HOME",
  AWAY: "AWAY",
} as const;

export type TeamSide = (typeof TeamSide)[keyof typeof TeamSide];

export const MatchStatus = {
  SCHEDULED: "SCHEDULED",
  LIVE: "LIVE",
  FINISHED: "FINISHED",
  SIMULATED: "SIMULATED",
} as const;

export type MatchStatus = (typeof MatchStatus)[keyof typeof MatchStatus];

export const MatchEventType = {
  KICKOFF: "KICKOFF",
  PASS: "PASS",
  DRIBBLE: "DRIBBLE",
  SHOT: "SHOT",
  GOAL: "GOAL",
  SAVE: "SAVE",
  TACKLE: "TACKLE",
  INTERCEPTION: "INTERCEPTION",
  FOUL: "FOUL",
  OFFSIDE: "OFFSIDE",
  YELLOW_CARD: "YELLOW_CARD",
  RED_CARD: "RED_CARD",
  CORNER: "CORNER",
  THROW_IN: "THROW_IN",
  GOAL_KICK: "GOAL_KICK",
  FREE_KICK: "FREE_KICK",
  PENALTY: "PENALTY",
  SUBSTITUTION: "SUBSTITUTION",
  PERIOD_START: "PERIOD_START",
  PERIOD_END: "PERIOD_END",
  OTHER: "OTHER",
} as const;

export type MatchEventType =
  (typeof MatchEventType)[keyof typeof MatchEventType];

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

export interface PitchPosition {
  x: number;
  y: number;
  z: number;
}

export interface PlayerFrame {
  player_id: string;
  team: TeamSide;
  jersey_number: number;
  role?: string | null;
  position: PitchPosition;
  velocity: Vector3;
  facing_yaw_rad: number;
  stamina: number;
  animation_state: AnimationState;
  has_ball: boolean;
}

export interface BallFrame {
  position: PitchPosition;
  velocity: Vector3;
  spin: Vector3;
  in_play: boolean;
  last_touch_player_id?: string | null;
  last_touch_team?: TeamSide | null;
}

export interface RuleVerdict {
  verdict_id: string;
  rule_code: string;
  is_infringement: boolean;
  outcome: string;
  benefiting_team?: TeamSide | null;
  offending_player_id?: string | null;
  confidence: number;
  explanation: string;
  cited_laws?: string[];
  key_metrics: Record<string, number | string | boolean>;
}

export interface MatchEvent {
  event_id: string;
  match_id: string;
  tick: number;
  timestamp_ms: number;
  period: number;
  match_clock_seconds: number;
  event_type: MatchEventType;
  team?: TeamSide | null;
  primary_player_id?: string | null;
  secondary_player_id?: string | null;
  position?: PitchPosition | null;
  xg?: number | null;
  is_key_incident?: boolean;
  verdict?: RuleVerdict | null;
  description: string;
  data_source: DataSourceType;
}

export interface MatchTickFrame {
  match_id: string;
  tick: number;
  timestamp_ms: number;
  period: number;
  match_clock_seconds: number;
  home_score: number;
  away_score: number;
  ball: BallFrame;
  players: PlayerFrame[];
  events: MatchEvent[];
  verdicts: RuleVerdict[];
  data_source: DataSourceType;
}

export interface MatchSummary {
  match_id: string;
  title: string;
  competition: string;
  season?: string | null;
  kickoff_utc: string;
  home_team: string;
  away_team: string;
  home_score: number;
  away_score: number;
  status: MatchStatus;
  duration_seconds: number;
  frame_rate_hz: number;
  total_frames: number;
  data_source: DataSourceType;
}

export interface HealthResponse {
  status: "ok";
  service: string;
  version: string;
}

export interface MatchListResponse {
  matches: MatchSummary[];
  total: number;
}

export interface SimulateMatchRequest {
  seed?: number;
  duration_seconds?: number;
  home_formation?: string;
  away_formation?: string;
  title?: string;
}

export interface TeamDetail {
  team_id: string;
  name: string;
  short_code: string;
  primary_color: string;
  secondary_color: string;
  formation: string;
}

export interface MatchPlayerDetail {
  player_id: string;
  team_id: string;
  team: TeamSide;
  jersey_number: number;
  full_name: string;
  position_role: string;
}

export interface MatchDetailResponse {
  match: MatchSummary;
  home_team: TeamDetail;
  away_team: TeamDetail;
  players: MatchPlayerDetail[];
  total_chunks: number;
  chunk_duration_seconds: number;
  ticks_per_chunk: number;
  data_source: DataSourceType;
}

export interface MatchFrameChunkPayload {
  chunk_index: number;
  start_tick: number;
  end_tick: number;
  frame_count: number;
  data_source: DataSourceType;
  frames: MatchTickFrame[];
}

export interface MatchFramesResponse {
  match_id: string;
  from_chunk: number;
  to_chunk: number;
  total_chunks: number;
  frame_rate_hz: number;
  data_source: DataSourceType;
  chunks: MatchFrameChunkPayload[];
}

export interface MatchEventsResponse {
  match_id: string;
  total: number;
  data_source: DataSourceType;
  events: MatchEvent[];
}

export interface IFABLaw {
  law_id: string;
  law_number: number;
  title: string;
  summary: string;
  key_criteria: string[];
  official_source_url: string;
}

export interface ScenarioDescriptor {
  id: string;
  title: string;
  law_ids: string[];
  description: string;
  duration_seconds: number;
}

export interface RulesCatalogResponse {
  version: string;
  laws: IFABLaw[];
  scenarios: ScenarioDescriptor[];
}

export interface ReplayWindow {
  start_tick: number;
  end_tick: number;
  freeze_tick: number;
}

export interface RuleVerdictDetail {
  verdict_id: string;
  rule_code: string;
  is_infringement: boolean;
  decision: string;
  outcome: string;
  sanction: string;
  benefiting_team?: TeamSide | null;
  offending_player_id?: string | null;
  confidence: number;
  explanation: string;
  ifab_laws: string[];
  cited_laws: string[];
  freeze_tick: number;
  defender_line_x?: number | null;
  attacker_x?: number | null;
  margin_cm?: number | null;
  contact_x?: number | null;
  contact_z?: number | null;
  in_penalty_area?: boolean | null;
  key_metrics: Record<string, number | string | boolean>;
}

export interface HistoricalCatalogItem {
  external_match_id: string;
  title: string;
  competition: string;
  season: string;
  match_date: string;
  home_team: string;
  away_team: string;
  home_short_code: string;
  away_short_code: string;
  expected_home_score: number;
  expected_away_score: number;
  has_360: boolean;
  already_imported: boolean;
  imported_match_id: string | null;
  provider: string;
  description: string;
}

export interface HistoricalCatalogResponse {
  provider: string;
  attribution_required: boolean;
  attribution_note: string;
  matches: HistoricalCatalogItem[];
  total: number;
}

export interface ImportHistoricalMatchRequest {
  external_match_id: string;
}

export interface IncidentDetail {
  match_id: string;
  event: MatchEvent;
  rule_verdict: RuleVerdictDetail | null;
  ifab_laws: IFABLaw[];
  replay_window: ReplayWindow;
  data_source: DataSourceType;
}
