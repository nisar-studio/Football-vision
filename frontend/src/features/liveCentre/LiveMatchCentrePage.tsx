import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  Clock,
  EyeOff,
  History,
  KeyRound,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
  Trophy,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  ApiError,
  getLiveMatchDetail,
  getLiveMatchWsUrl,
  getLiveMatches,
} from "../../services/apiClient";
import type {
  LiveEventType,
  LiveFeedResponse,
  LiveMatchDetail,
  LiveMatchEvent,
} from "../../types/live";
import { TeamSide } from "../../types/matchContract";

const REFRESH_COOLDOWN_SECONDS = 10;

type WsStatus = "idle" | "connecting" | "connected" | "disconnected";

function formatSyncTimestamp(iso: string | undefined): string {
  if (!iso) return "--:--:--";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "--:--:--";
  return parsed.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function renderEventBadge(eventType: LiveEventType) {
  switch (eventType) {
    case "GOAL":
      return (
        <span className="fv-telemetry inline-flex items-center gap-1 rounded border border-[#22C55E]/40 bg-[#22C55E]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#86EFAC]">
          <Trophy className="h-2.5 w-2.5" />
          <span>GOAL</span>
        </span>
      );
    case "YELLOW_CARD":
      return (
        <span className="fv-telemetry inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
          <Square className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
          <span>YELLOW</span>
        </span>
      );
    case "RED_CARD":
      return (
        <span className="fv-telemetry inline-flex items-center gap-1 rounded border border-red-500/45 bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-200">
          <Square className="h-2.5 w-2.5 fill-red-500 text-red-500" />
          <span>RED</span>
        </span>
      );
    case "SUBSTITUTION":
      return (
        <span className="fv-telemetry inline-flex items-center gap-1 rounded border border-[#00A3FF]/35 bg-[#00A3FF]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#7DD3FC]">
          <ArrowUpDown className="h-2.5 w-2.5" />
          <span>SUB</span>
        </span>
      );
  }
}

function LiveStatRow({
  label,
  homeVal,
  awayVal,
  suffix = "",
}: {
  label: string;
  homeVal: number | null;
  awayVal: number | null;
  suffix?: string;
}) {
  const hDisp = homeVal === null ? "--" : `${homeVal}${suffix}`;
  const aDisp = awayVal === null ? "--" : `${awayVal}${suffix}`;
  const hNum = homeVal ?? 0;
  const aNum = awayVal ?? 0;
  const sum = hNum + aNum;
  const homePct = sum > 0 ? (hNum / sum) * 100 : 0;
  const awayPct = sum > 0 ? 100 - homePct : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="fv-telemetry w-14 text-left font-semibold text-[#7DD3FC]">
          {hDisp}
        </span>
        <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
          {label}
        </span>
        <span className="fv-telemetry w-14 text-right font-semibold text-zinc-100">
          {aDisp}
        </span>
      </div>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
        {sum > 0 ? (
          <>
            <div
              className="h-full bg-[#00A3FF] transition-[width] duration-300"
              style={{ width: `${homePct}%` }}
            />
            <div
              className="h-full bg-zinc-200/80 transition-[width] duration-300"
              style={{ width: `${awayPct}%` }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function LiveMatchCentrePage() {
  const [feed, setFeed] = useState<LiveFeedResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LiveMatchDetail | null>(null);
  const [isLoadingFeed, setIsLoadingFeed] = useState(true);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [wsStatus, setWsStatus] = useState<WsStatus>("idle");

  const cooldownTimerRef = useRef<number | null>(null);

  const startCooldown = useCallback(() => {
    setCooldownSeconds(REFRESH_COOLDOWN_SECONDS);
    if (cooldownTimerRef.current !== null) {
      window.clearInterval(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          if (cooldownTimerRef.current !== null) {
            window.clearInterval(cooldownTimerRef.current);
            cooldownTimerRef.current = null;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) {
        window.clearInterval(cooldownTimerRef.current);
      }
    };
  }, []);

  const fetchFeed = useCallback(async (signal?: AbortSignal) => {
    setIsLoadingFeed(true);
    setErrorMessage(null);
    try {
      const response = await getLiveMatches(signal);
      if (signal?.aborted) return;
      setFeed(response);
      setIsLoadingFeed(false);

      if (!response.configured || response.fixtures.length === 0) {
        setSelectedId(null);
        setDetail(null);
        return;
      }

      setSelectedId((prev) => {
        if (
          prev &&
          response.fixtures.some((f) => f.external_match_id === prev)
        ) {
          return prev;
        }
        return response.fixtures[0].external_match_id;
      });
    } catch (error) {
      if (signal?.aborted) return;
      const prefix =
        error instanceof ApiError && error.status === 429
          ? "Rate limit reached (429): "
          : "";
      setErrorMessage(
        `${prefix}${
          error instanceof Error
            ? error.message
            : "Unable to load live fixtures feed."
        }`
      );
      setIsLoadingFeed(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchFeed(controller.signal);
    return () => controller.abort();
  }, [fetchFeed]);

  // Fetch initial match detail and attach cached WebSocket live push stream
  useEffect(() => {
    if (!feed?.configured || !selectedId) {
      setWsStatus("idle");
      return;
    }

    const controller = new AbortController();
    setIsLoadingDetail(true);
    void getLiveMatchDetail(selectedId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setDetail(res);
          setIsLoadingDetail(false);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setIsLoadingDetail(false);
          if (error instanceof Error) {
            setErrorMessage(error.message);
          }
        }
      });

    let ws: WebSocket | null = null;
    try {
      setWsStatus("connecting");
      ws = new WebSocket(getLiveMatchWsUrl(selectedId));
      ws.onopen = () => {
        setWsStatus("connected");
      };
      ws.onmessage = (msgEvent) => {
        try {
          const parsed = JSON.parse(String(msgEvent.data)) as Partial<LiveMatchDetail> & {
            type?: string;
          };
          if (parsed.type === "pong") return;
          if (parsed.fixture && parsed.stats && Array.isArray(parsed.events)) {
            setDetail(parsed as LiveMatchDetail);
          }
        } catch {
          // Ignore non-JSON control messages gracefully.
        }
      };
      ws.onerror = () => {
        setWsStatus("disconnected");
      };
      ws.onclose = () => {
        setWsStatus("disconnected");
      };
    } catch {
      setWsStatus("disconnected");
    }

    return () => {
      controller.abort();
      if (ws && ws.readyState <= WebSocket.OPEN) {
        ws.close();
      }
      setWsStatus("idle");
    };
  }, [feed?.configured, selectedId]);

  const handleManualRefresh = () => {
    if (cooldownSeconds > 0 || isLoadingFeed) return;
    startCooldown();
    void fetchFeed();
  };

  const activeSyncTime = detail?.fetched_at ?? feed?.fetched_at;
  const activeCached = detail?.cached ?? feed?.cached ?? false;
  const activeStale = detail?.stale ?? feed?.stale ?? false;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="live-telemetry-badge"
              className="fv-telemetry inline-flex items-center gap-1.5 rounded-full border border-[#22C55E]/40 bg-[#22C55E]/15 px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#86EFAC]"
            >
              <Radio className="h-3 w-3 text-[#22C55E]" />
              <span>LIVE TELEMETRY • EVENT DATA</span>
            </span>

            <span
              data-testid="live-tracking-badge"
              className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-white/12 bg-[#0E0E10] px-2.5 py-0.5 text-[10px] text-zinc-400"
            >
              <EyeOff className="h-3 w-3 text-zinc-400" />
              <span>25Hz Tracking Inactive</span>
            </span>

            {activeSyncTime ? (
              <span
                data-testid="live-last-synced"
                className="fv-telemetry inline-flex items-center gap-1 text-[10px] text-zinc-400"
              >
                <Clock className="h-3 w-3 text-[#00A3FF]" />
                <span>Synced {formatSyncTimestamp(activeSyncTime)}</span>
                {activeStale ? (
                  <span className="text-amber-300">(Stale Cache)</span>
                ) : activeCached ? (
                  <span className="text-zinc-500">(Cached)</span>
                ) : null}
              </span>
            ) : null}
          </div>

          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Live Match Centre
          </h1>
          <p className="max-w-2xl text-sm text-zinc-400">
            Real-time scores, match events, and team statistics synchronized
            with server-side TTL caching to respect upstream provider quotas.
          </p>
        </div>

        <button
          type="button"
          disabled={isLoadingFeed || cooldownSeconds > 0}
          data-testid="live-refresh-btn"
          onClick={handleManualRefresh}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-white/12 bg-[#0E0E10] px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-[#00A3FF]/45 hover:text-white disabled:cursor-not-allowed disabled:opacity-55"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-[#00A3FF] ${
              isLoadingFeed ? "animate-spin" : ""
            }`}
          />
          <span>
            {cooldownSeconds > 0
              ? `Refresh (${cooldownSeconds}s)`
              : "Refresh Live Feed"}
          </span>
        </button>
      </div>

      {/* Transparency Banner */}
      <section
        aria-label="Live optical tracking transparency"
        data-testid="live-transparency-notice"
        className="rounded-2xl border border-[#00A3FF]/25 bg-[#00A3FF]/[0.05] p-4"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#00A3FF]/30 bg-[#00A3FF]/12 text-[#00A3FF]">
            <Activity className="h-4 w-4" />
          </div>
          <div className="space-y-1">
            <h2 className="text-xs font-semibold tracking-wide text-zinc-100">
              Honest Live Telemetry Architecture
            </h2>
            <p className="text-xs leading-relaxed text-zinc-300">
              Live 3D optical player tracking activates only when a licensed
              25Hz tracking provider (via{" "}
              <code className="fv-telemetry text-[#7DD3FC]">
                LiveTrackingAdapter
              </code>
              ) is attached. Standard live feeds display verified match scores,
              events, and statistics without fabricating synthetic 3D pitch
              coordinates.
            </p>
          </div>
        </div>
      </section>

      {/* API Error Alert */}
      {errorMessage ? (
        <div
          role="alert"
          data-testid="live-error-banner"
          className="flex items-start justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div className="space-y-1">
              <p className="font-semibold">Live Feed Status Notice</p>
              <p className="text-amber-100/85">{errorMessage}</p>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Content Across Three Honest States */}
      {isLoadingFeed && !feed ? (
        <div
          data-testid="live-loading-panel"
          className="flex items-center justify-center gap-2.5 rounded-2xl border border-white/10 bg-[#0E0E10]/80 py-16 text-xs text-zinc-400"
        >
          <RefreshCw className="h-4 w-4 animate-spin text-[#00A3FF]" />
          <span>Checking live event feed configuration...</span>
        </div>
      ) : feed && !feed.configured ? (
        /* STATE 1: Provider Not Configured (configured === false) */
        <section
          aria-label="Live provider not configured"
          data-testid="live-unconfigured-panel"
          className="grid grid-cols-1 gap-6 lg:grid-cols-3"
        >
          <div className="space-y-4 rounded-2xl border border-white/12 bg-[#0E0E10]/90 p-6 shadow-[0_16px_42px_rgba(0,0,0,0.55)] lg:col-span-2">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/35 bg-amber-500/12 text-amber-300">
                <KeyRound className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <span className="fv-telemetry text-[10px] uppercase text-amber-300">
                  Provider Status · Unconfigured ({feed.provider})
                </span>
                <h2 className="text-base font-semibold text-white">
                  Live Provider API Key Not Attached
                </h2>
                <p className="text-xs leading-relaxed text-zinc-400">
                  {feed.notice}
                </p>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#070709] p-4">
              <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
                Enable Live Match Events in backend/.env
              </p>
              <pre className="fv-telemetry overflow-x-auto text-[11px] leading-relaxed text-[#7DD3FC]">
                {`LIVE_DATA_PROVIDER=api_football\nLIVE_CACHE_TTL_SECONDS=60\n# Attach your free API-Football provider key in backend/.env`}
              </pre>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-2xl border border-white/12 bg-[#0E0E10]/90 p-6">
            <div className="space-y-1.5">
              <p className="fv-telemetry text-[10px] uppercase text-[#00A3FF]">
                Explore Full 3D Telemetry Now
              </p>
              <h3 className="text-sm font-semibold text-white">
                Launch 3D Arena or Historical Archives
              </h3>
              <p className="text-xs leading-relaxed text-zinc-400">
                Run deterministic 60Hz simulated matches with Rule Vision VAR
                planes, or inspect real Hudl StatsBomb 360° historical replays.
              </p>
            </div>

            <div className="space-y-2.5 pt-2">
              <Link
                to="/arena"
                data-testid="live-fallback-arena-link"
                className="flex w-full items-center justify-between rounded-xl border border-[#00A3FF]/45 bg-[#00A3FF]/18 px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#00A3FF]/28"
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="h-3.5 w-3.5 text-[#7DD3FC]" />
                  <span>3D Simulated Arena</span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-[#7DD3FC]" />
              </Link>

              <Link
                to="/historical"
                data-testid="live-fallback-historical-link"
                className="flex w-full items-center justify-between rounded-xl border border-amber-500/35 bg-amber-500/12 px-3.5 py-2.5 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/22"
              >
                <span className="inline-flex items-center gap-2">
                  <History className="h-3.5 w-3.5 text-amber-300" />
                  <span>Historical StatsBomb Replays</span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-amber-300" />
              </Link>
            </div>
          </div>
        </section>
      ) : feed && feed.fixtures.length === 0 ? (
        /* STATE 2: Configured, No Live Fixtures Active */
        <section
          aria-label="No live matches currently active"
          data-testid="live-empty-panel"
          className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-white/12 bg-[#0E0E10]/90 px-6 py-14 text-center"
        >
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-[#22C55E]/35 bg-[#22C55E]/12 text-[#22C55E]">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div className="max-w-md space-y-1.5">
            <span className="fv-telemetry text-[10px] uppercase text-[#86EFAC]">
              Provider Connected · 0 Active Fixtures
            </span>
            <h2 className="text-base font-semibold text-white">
              No Live Fixtures In Play Right Now
            </h2>
            <p className="text-xs leading-relaxed text-zinc-400">
              Your live provider integration is active. Check back during live
              kickoff windows or launch simulated and historical 3D matches in
              the meantime.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={cooldownSeconds > 0 || isLoadingFeed}
              onClick={handleManualRefresh}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/14 bg-[#070709] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-[#00A3FF]/45 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[#00A3FF]" />
              <span>
                {cooldownSeconds > 0
                  ? `Wait ${cooldownSeconds}s`
                  : "Check Again"}
              </span>
            </button>
            <Link
              to="/arena"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#00A3FF]/45 bg-[#00A3FF]/20 px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#00A3FF]/30"
            >
              <span>Open 3D Arena</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      ) : feed ? (
        /* STATE 3: Active Live Fixtures */
        <section
          aria-label="Active live fixtures and detail"
          data-testid="live-active-grid"
          className="grid grid-cols-1 gap-6 lg:grid-cols-12"
        >
          {/* Fixture List */}
          <div className="space-y-3 lg:col-span-5">
            <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
              Live Fixtures ({feed.fixtures.length})
            </p>
            <div className="space-y-2.5">
              {feed.fixtures.map((fixture) => {
                const selected = fixture.external_match_id === selectedId;
                return (
                  <button
                    key={fixture.external_match_id}
                    type="button"
                    data-testid={`live-fixture-card-${fixture.external_match_id}`}
                    onClick={() => setSelectedId(fixture.external_match_id)}
                    className={`w-full rounded-xl border p-4 text-left transition-colors ${
                      selected
                        ? "border-[#22C55E]/50 bg-[#22C55E]/[0.08]"
                        : "border-white/12 bg-[#0E0E10]/90 hover:border-white/25"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 pb-2">
                      <span className="fv-telemetry truncate text-[10px] uppercase text-zinc-400">
                        {fixture.competition}
                      </span>
                      <span className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-[#22C55E]/40 bg-[#22C55E]/15 px-2 py-0.5 text-[10px] font-semibold text-[#86EFAC]">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#22C55E]" />
                        <span>
                          {fixture.status_short}
                          {fixture.elapsed_minutes != null
                            ? ` ${fixture.elapsed_minutes}'`
                            : ""}
                        </span>
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-white">
                        {fixture.home_team.name}
                      </span>
                      <span className="fv-telemetry rounded-md border border-white/12 bg-[#050505] px-2.5 py-1 text-xs font-bold text-white">
                        {fixture.home_score} : {fixture.away_score}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-right text-xs font-semibold text-zinc-100">
                        {fixture.away_team.name}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Detail Panel */}
          <div
            data-testid="live-detail-panel"
            className="space-y-5 rounded-2xl border border-white/12 bg-[#0E0E10]/92 p-5 shadow-[0_16px_44px_rgba(0,0,0,0.65)] lg:col-span-7"
          >
            {isLoadingDetail && !detail ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
                <RefreshCw className="h-4 w-4 animate-spin text-[#00A3FF]" />
                <span>Loading live scoreboard &amp; match events...</span>
              </div>
            ) : detail ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
                  <div>
                    <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
                      {detail.fixture.competition}
                      {detail.fixture.venue ? ` · ${detail.fixture.venue}` : ""}
                    </p>
                    <h2 className="mt-0.5 text-base font-semibold text-white">
                      {detail.fixture.home_team.name}{" "}
                      <span className="fv-telemetry mx-1.5 text-[#22C55E]">
                        {detail.fixture.home_score} - {detail.fixture.away_score}
                      </span>{" "}
                      {detail.fixture.away_team.name}
                    </h2>
                  </div>

                  <span
                    data-testid="live-ws-status"
                    className={`fv-telemetry inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] uppercase ${
                      wsStatus === "connected"
                        ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-[#86EFAC]"
                        : wsStatus === "connecting"
                          ? "border-[#00A3FF]/40 bg-[#00A3FF]/15 text-[#7DD3FC]"
                          : "border-white/15 bg-white/[0.04] text-zinc-400"
                    }`}
                  >
                    {wsStatus === "connected" ? (
                      <Wifi className="h-3 w-3 text-[#22C55E]" />
                    ) : (
                      <WifiOff className="h-3 w-3 text-zinc-400" />
                    )}
                    <span>
                      {wsStatus === "connected"
                        ? "WS Stream Connected"
                        : wsStatus === "connecting"
                          ? "WS Connecting"
                          : "WS Stand-by"}
                    </span>
                  </span>
                </div>

                {/* Chronological Events Timeline */}
                <div
                  data-testid="live-events-timeline"
                  className="space-y-2.5"
                >
                  <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
                    Chronological Match Events ({detail.events.length})
                  </p>
                  {detail.events.length === 0 ? (
                    <p className="rounded-lg border border-white/[0.07] bg-[#070709] p-3 text-xs text-zinc-400">
                      No goals, cards, or substitutions recorded yet.
                    </p>
                  ) : (
                    <ul className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                      {detail.events.map((ev: LiveMatchEvent) => (
                        <li
                          key={ev.event_id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#070709] px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="fv-telemetry w-9 shrink-0 font-semibold text-zinc-300">
                              {ev.minute}
                              {ev.extra_minute ? `+${ev.extra_minute}` : ""}&apos;
                            </span>
                            {renderEventBadge(ev.event_type)}
                            <div className="min-w-0">
                              <p className="truncate font-medium text-zinc-100">
                                {ev.player_name}
                              </p>
                              <p className="truncate text-[10.5px] text-zinc-400">
                                {ev.detail}
                                {ev.assist_player_name
                                  ? ` · Assist: ${ev.assist_player_name}`
                                  : ""}
                              </p>
                            </div>
                          </div>

                          <span
                            className={`fv-telemetry shrink-0 rounded border px-1.5 py-0.5 text-[9.5px] ${
                              ev.team_side === TeamSide.HOME
                                ? "border-[#00A3FF]/35 bg-[#00A3FF]/12 text-[#7DD3FC]"
                                : "border-white/15 bg-white/[0.05] text-zinc-200"
                            }`}
                          >
                            {ev.team_side === TeamSide.HOME
                              ? detail.fixture.home_team.short_code
                              : detail.fixture.away_team.short_code}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Team Stats Comparison Bars */}
                <div
                  data-testid="live-stats-panel"
                  className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#070709] p-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="fv-telemetry text-[10px] uppercase text-zinc-400">
                      Team Match Statistics
                    </span>
                    <div className="fv-telemetry flex items-center gap-2 text-[10px]">
                      <span className="text-[#7DD3FC]">
                        {detail.fixture.home_team.short_code}
                      </span>
                      <span className="text-zinc-600">/</span>
                      <span className="text-zinc-200">
                        {detail.fixture.away_team.short_code}
                      </span>
                    </div>
                  </div>

                  <LiveStatRow
                    label="Possession"
                    homeVal={detail.stats.possession_home}
                    awayVal={detail.stats.possession_away}
                    suffix="%"
                  />
                  <LiveStatRow
                    label="Total Shots"
                    homeVal={detail.stats.shots_total_home}
                    awayVal={detail.stats.shots_total_away}
                  />
                  <LiveStatRow
                    label="Shots on Target"
                    homeVal={detail.stats.shots_on_target_home}
                    awayVal={detail.stats.shots_on_target_away}
                  />
                  <LiveStatRow
                    label="Corners"
                    homeVal={detail.stats.corners_home}
                    awayVal={detail.stats.corners_away}
                  />
                  <LiveStatRow
                    label="Fouls"
                    homeVal={detail.stats.fouls_home}
                    awayVal={detail.stats.fouls_away}
                  />
                  <LiveStatRow
                    label="Yellow Cards"
                    homeVal={detail.stats.yellow_cards_home}
                    awayVal={detail.stats.yellow_cards_away}
                  />
                </div>
              </>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
