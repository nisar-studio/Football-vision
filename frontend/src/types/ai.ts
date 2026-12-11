/**
 * Grounded AI Analyst TypeScript contracts.
 * Strictly mirrors backend/app/schemas/ai_schemas.py.
 */

import type { DataSourceType } from "./matchContract";

export type SuggestedCameraPreset =
  | "BROADCAST"
  | "TACTICAL_TOP"
  | "TOUCHLINE_VAR"
  | "GOAL_END";

export interface AIExplainRequest {
  match_id: string;
  event_id?: string | null;
  tick?: number | null;
  question: string;
}

export interface IFABCitation {
  law_id: string;
  law_number: string;
  title: string;
  relevance: string;
}

export interface AIAnalystResponse {
  headline: string;
  explanation: string;
  evidence_grounded: boolean;
  ifab_citations: IFABCitation[];
  referenced_event_ids: string[];
  suggested_camera_preset: SuggestedCameraPreset | null;
}

export interface AIExplainAPIResponse {
  cached: boolean;
  model_name: string;
  data_source: DataSourceType;
  analysis: AIAnalystResponse;
}
