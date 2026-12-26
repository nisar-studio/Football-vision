import type { AIExplainAPIResponse, AIExplainRequest } from "../types/ai";
import type { MatchAnalytics } from "../types/analytics";
import type {
  LearningModulesResponse,
  LearningQuizzesResponse,
} from "../types/learning";
import type { LiveFeedResponse, LiveMatchDetail } from "../types/live";
import type {
  HealthResponse,
  DataSourceType,
  HistoricalCatalogResponse,
  IncidentDetail,
  MatchDetailResponse,
  MatchEventsResponse,
  MatchFramesResponse,
  MatchListResponse,
  MatchSummary,
  RulesCatalogResponse,
  SimulateMatchRequest,
} from "../types/matchContract";

const DEFAULT_API_BASE_URL = "http://localhost:8000";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL;
  const raw =
    typeof configured === "string" && configured.trim().length > 0
      ? configured.trim()
      : DEFAULT_API_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  return false;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs = 15000
): Promise<T> {
  const controller = new AbortController();
  const externalSignal = options.signal;

  const abortFromExternal = () => {
    const reason =
      externalSignal?.reason ??
      new DOMException("Request cancelled", "AbortError");
    controller.abort(reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      abortFromExternal();
    } else {
      externalSignal.addEventListener("abort", abortFromExternal, {
        once: true,
      });
    }
  }

  const timeoutId = window.setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `Request timed out after ${Math.round(timeoutMs / 1000)}s`,
          "TimeoutError"
        )
      ),
    timeoutMs
  );

  try {
    const response = await fetch(`${getApiBaseUrl()}${path}`, {
      ...options,
      headers: {
        Accept: "application/json",
        ...options.headers,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      let detail = `Request failed with status ${response.status}`;
      try {
        const errPayload = (await response.json()) as { detail?: unknown };
        if (typeof errPayload?.detail === "string") {
          detail = errPayload.detail;
        }
      } catch {
        // Keep status-based message when body is non-JSON.
      }
      throw new ApiError(detail, response.status);
    }

    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  }
}

export function getWebSocketUrl(path: string): string {
  const base = getApiBaseUrl();
  const wsBase = base.replace(/^http(s?):/i, "ws$1:");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${wsBase}${cleanPath}`;
}

export async function fetchApiHealth(
  timeoutMs = 4000
): Promise<HealthResponse> {
  const payload = await requestJson<unknown>(
    "/api/v1/health",
    { method: "GET" },
    timeoutMs
  );
  if (
    typeof payload !== "object" ||
    payload === null ||
    (payload as Partial<HealthResponse>).status !== "ok" ||
    typeof (payload as Partial<HealthResponse>).service !== "string" ||
    typeof (payload as Partial<HealthResponse>).version !== "string"
  ) {
    throw new Error("Invalid health check response payload");
  }
  return payload as HealthResponse;
}

export async function listMatches(
  dataSource?: DataSourceType,
  signal?: AbortSignal
): Promise<MatchListResponse> {
  const query = dataSource
    ? `?data_source=${encodeURIComponent(dataSource)}`
    : "";
  return requestJson<MatchListResponse>(
    `/api/v1/matches${query}`,
    { method: "GET", signal },
    8000
  );
}

export async function getHistoricalCatalog(
  signal?: AbortSignal
): Promise<HistoricalCatalogResponse> {
  return requestJson<HistoricalCatalogResponse>(
    "/api/v1/historical/statsbomb/catalog",
    { method: "GET", signal },
    10000
  );
}

export async function importHistoricalMatch(
  externalMatchId: string,
  signal?: AbortSignal
): Promise<MatchSummary> {
  return requestJson<MatchSummary>(
    "/api/v1/historical/statsbomb/import",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ external_match_id: externalMatchId }),
      signal,
    },
    90000
  );
}

export async function simulateMatch(
  params: SimulateMatchRequest = {},
  signal?: AbortSignal
): Promise<MatchSummary> {
  return requestJson<MatchSummary>(
    "/api/v1/matches/simulate",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params),
      signal,
    },
    30000
  );
}

export async function getMatchDetail(
  id: string,
  signal?: AbortSignal
): Promise<MatchDetailResponse> {
  return requestJson<MatchDetailResponse>(
    `/api/v1/matches/${encodeURIComponent(id)}`,
    { method: "GET", signal },
    15000
  );
}

export async function getMatchFrames(
  id: string,
  fromChunk = 0,
  toChunk = 12,
  signal?: AbortSignal
): Promise<MatchFramesResponse> {
  const query = new URLSearchParams({
    from_chunk: String(fromChunk),
    to_chunk: String(toChunk),
  });
  return requestJson<MatchFramesResponse>(
    `/api/v1/matches/${encodeURIComponent(id)}/frames?${query.toString()}`,
    { method: "GET", signal },
    30000
  );
}

export async function getMatchEvents(
  id: string,
  signal?: AbortSignal
): Promise<MatchEventsResponse> {
  return requestJson<MatchEventsResponse>(
    `/api/v1/matches/${encodeURIComponent(id)}/events`,
    { method: "GET", signal },
    15000
  );
}

export async function getMatchAnalytics(
  matchId: string,
  signal?: AbortSignal
): Promise<MatchAnalytics> {
  return requestJson<MatchAnalytics>(
    `/api/v1/matches/${encodeURIComponent(matchId)}/analytics`,
    { method: "GET", signal },
    15000
  );
}

export async function getRulesCatalog(
  signal?: AbortSignal
): Promise<RulesCatalogResponse> {
  return requestJson<RulesCatalogResponse>(
    "/api/v1/rules",
    { method: "GET", signal },
    8000
  );
}

export async function runScenario(
  scenarioId: string,
  signal?: AbortSignal
): Promise<MatchSummary> {
  return requestJson<MatchSummary>(
    `/api/v1/matches/scenarios/${encodeURIComponent(scenarioId)}`,
    { method: "POST", signal },
    20000
  );
}

export async function getIncidentDetail(
  matchId: string,
  eventId: string,
  signal?: AbortSignal
): Promise<IncidentDetail> {
  return requestJson<IncidentDetail>(
    `/api/v1/matches/${encodeURIComponent(matchId)}/incidents/${encodeURIComponent(eventId)}`,
    { method: "GET", signal },
    10000
  );
}

export async function explainMatchWithAI(
  payload: AIExplainRequest,
  signal?: AbortSignal
): Promise<AIExplainAPIResponse> {
  return requestJson<AIExplainAPIResponse>(
    "/api/v1/ai/explain",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    },
    35000
  );
}


export async function getLiveMatches(
  signal?: AbortSignal
): Promise<LiveFeedResponse> {
  return requestJson<LiveFeedResponse>(
    "/api/v1/live/matches",
    { method: "GET", signal },
    12000
  );
}

export async function getLiveMatchDetail(
  externalId: string,
  signal?: AbortSignal
): Promise<LiveMatchDetail> {
  return requestJson<LiveMatchDetail>(
    `/api/v1/live/matches/${encodeURIComponent(externalId)}`,
    { method: "GET", signal },
    12000
  );
}

export function getLiveMatchWsUrl(externalId: string): string {
  return getWebSocketUrl(
    `/api/v1/ws/live/${encodeURIComponent(externalId)}`
  );
}


export async function getLearningModules(
  signal?: AbortSignal
): Promise<LearningModulesResponse> {
  return requestJson<LearningModulesResponse>(
    "/api/v1/learning/modules",
    { method: "GET", signal },
    10000
  );
}

export async function getLearningQuizzes(
  signal?: AbortSignal
): Promise<LearningQuizzesResponse> {
  return requestJson<LearningQuizzesResponse>(
    "/api/v1/learning/quizzes",
    { method: "GET", signal },
    10000
  );
}
