import type { HealthResponse } from "../types/matchContract";

const DEFAULT_API_BASE_URL = "http://localhost:8000";

export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL;
  const raw =
    typeof configured === "string" && configured.trim().length > 0
      ? configured.trim()
      : DEFAULT_API_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export async function fetchApiHealth(
  timeoutMs = 4000
): Promise<HealthResponse> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${getApiBaseUrl()}/api/v1/health`, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Health check failed with status ${response.status}`);
    }

    const payload: unknown = await response.json();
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
  } finally {
    window.clearTimeout(timeoutId);
  }
}
