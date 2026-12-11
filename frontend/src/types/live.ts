/**
 * Live Match Centre TypeScript contracts.
 * Mirrors backend/app/schemas/live_schemas.py strictly.
 */

import type { DataSourceType, TeamSide } from "./matchContract";

export type LiveEventType =
  | "GOAL"
  | "YELLOW_CARD"
  | "RED_CARD"
  | "SUBSTITUTION";

export interface LiveTeamInfo {
  team_id: string | null;
  name: string;
  short_code: string;
  logo_url: string | null;
}

export interface LiveFixtureSummary {
  external_match_id: string;
  competition: string;
  round_label: string | null;
  status_short: string;
  status_label: string;
  elapsed_minutes: number | null;
  home_team: LiveTeamInfo;
  away_team: LiveTeamInfo;
  home_score: number;
  away_score: number;
  kickoff_utc: string | null;
  venue: string | null;
  data_source: typeof DataSourceType.LIVE_EVENTS;
  tracking_available: boolean;
}

export interface LiveMatchEvent {
  event_id: string;
  minute: number;
  extra_minute: number | null;
  team_side: TeamSide;
  event_type: LiveEventType;
  player_name: string;
  assist_player_name: string | null;
  detail: string;
  comments: string | null;
  data_source: typeof DataSourceType.LIVE_EVENTS;
}

export interface LiveTeamStats {
  possession_home: number | null;
  possession_away: number | null;
  shots_total_home: number | null;
  shots_total_away: number | null;
  shots_on_target_home: number | null;
  shots_on_target_away: number | null;
  corners_home: number | null;
  corners_away: number | null;
  fouls_home: number | null;
  fouls_away: number | null;
  yellow_cards_home: number | null;
  yellow_cards_away: number | null;
  xg_home: number | null;
  xg_away: number | null;
}

export interface LiveMatchDetail {
  fixture: LiveFixtureSummary;
  events: LiveMatchEvent[];
  stats: LiveTeamStats;
  configured: boolean;
  cached: boolean;
  stale: boolean;
  fetched_at: string;
  provider: string;
  data_source: typeof DataSourceType.LIVE_EVENTS;
  tracking_available: boolean;
  notice: string;
}

export interface LiveFeedResponse {
  provider: string;
  configured: boolean;
  cached: boolean;
  stale: boolean;
  fetched_at: string;
  cache_ttl_seconds: number;
  data_source: typeof DataSourceType.LIVE_EVENTS;
  tracking_available: boolean;
  fixtures: LiveFixtureSummary[];
  notice: string;
}
