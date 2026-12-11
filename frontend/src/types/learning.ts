/**
 * IFAB Learning Centre & Interactive Referee Quiz contracts.
 * Mirrors backend/app/api/v1/learning.py strictly.
 */

import type { IFABLaw } from "./matchContract";

export interface LearningModule {
  module_id: string;
  title: string;
  law_ids: string[];
  laws: IFABLaw[];
  scenario_id: string | null;
  scenario_title: string | null;
  summary: string;
  key_takeaways: string[];
  pitch_landmark: string;
}

export interface LearningModulesResponse {
  version: string;
  modules: LearningModule[];
  total: number;
}

export interface LearningQuizQuestion {
  id: string;
  question: string;
  options: string[];
  correct_index: number;
  explanation: string;
  law_id: string;
  linked_scenario_id: string | null;
}

export interface LearningQuizzesResponse {
  version: string;
  quizzes: LearningQuizQuestion[];
  total: number;
}
