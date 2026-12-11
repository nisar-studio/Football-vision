import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Database,
  Download,
  History,
  Info,
  Loader2,
  RefreshCw,
  ScanEye,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  ApiError,
  getHistoricalCatalog,
  importHistoricalMatch,
  listMatches,
} from "../../services/apiClient";
import {
  DataSourceType,
  type HistoricalCatalogItem,
  type HistoricalCatalogResponse,
  type MatchSummary,
} from "../../types/matchContract";

export function HistoricalExplorerPage() {
  const navigate = useNavigate();

  const [catalog, setCatalog] = useState<HistoricalCatalogResponse | null>(
    null
  );
  const [importedMatches, setImportedMatches] = useState<MatchSummary[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(true);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importingMode, setImportingMode] = useState<"open" | "stay" | null>(
    null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setIsLoadingCatalog(true);
    setErrorMessage(null);
    try {
      const [catalogRes, importedRes] = await Promise.all([
        getHistoricalCatalog(signal),
        listMatches(DataSourceType.HISTORICAL_RECONSTRUCTED, signal),
      ]);
      if (signal?.aborted) return;
      setCatalog(catalogRes);
      setImportedMatches(importedRes.matches);
      setIsLoadingCatalog(false);
    } catch (error) {
      if (signal?.aborted) return;
      const message =
        error instanceof Error
          ? error.message
          : "Unable to load historical StatsBomb match catalog.";
      setErrorMessage(message);
      setIsLoadingCatalog(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const handleOpenArena = (matchId: string) => {
    navigate(`/arena?matchId=${encodeURIComponent(matchId)}`);
  };

  const handleImport = async (
    item: HistoricalCatalogItem,
    openAfterImport: boolean
  ) => {
    if (importingId !== null) return;
    setImportingId(item.external_match_id);
    setImportingMode(openAfterImport ? "open" : "stay");
    setErrorMessage(null);

    try {
      const summary = await importHistoricalMatch(item.external_match_id);
      if (openAfterImport) {
        navigate(`/arena?matchId=${encodeURIComponent(summary.match_id)}`);
        return;
      }
      await loadData();
    } catch (error) {
      const prefix =
        error instanceof ApiError && error.status === 502
          ? "Upstream StatsBomb Open Data Error (502): "
          : "";
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to import StatsBomb historical match.";
      setErrorMessage(`${prefix}${detail}`);
    } finally {
      setImportingId(null);
      setImportingMode(null);
    }
  };

  const catalogItems = catalog?.matches ?? [];
  const curatedImportedIds = new Set(
    catalogItems
      .map((item) => item.imported_match_id)
      .filter((id): id is string => Boolean(id))
  );
  const extraImportedMatches = importedMatches.filter(
    (m) => !curatedImportedIds.has(m.match_id)
  );

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <p className="fv-telemetry text-[11px] uppercase text-amber-300">
            Route: /historical · Open Data 360° Reconstruction
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Historical Match Explorer
          </h1>
          <p className="max-w-2xl text-sm text-zinc-400">
            Import curated public tournament matches into Football Vision&apos;s
            Unified Match Data Contract and analyze real player movements, shot
            maps, and Tactical Vision networks in the 3D Arena.
          </p>
        </div>

        <button
          type="button"
          disabled={isLoadingCatalog || importingId !== null}
          data-testid="historical-refresh-btn"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-white/12 bg-[#0E0E10] px-3 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-[#00A3FF]/45 hover:text-white disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-[#00A3FF] ${
              isLoadingCatalog ? "animate-spin" : ""
            }`}
          />
          <span>Refresh Catalog</span>
        </button>
      </div>

      {/* Explicit Provenance & Attribution Banner */}
      <section
        aria-label="Historical data provenance and Hudl StatsBomb attribution"
        data-testid="historical-transparency-banner"
        className="rounded-2xl border border-amber-500/30 bg-amber-500/[0.06] p-4 shadow-[0_12px_36px_rgba(0,0,0,0.45)]"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/15 text-amber-300">
              <Info className="h-4 w-4" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xs font-semibold tracking-wide text-amber-100">
                  HISTORICAL • EVENT-RECONSTRUCTED TELEMETRY
                </h2>
                <span className="fv-telemetry rounded border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200">
                  NOT 25Hz OPTICAL TRACKING
                </span>
              </div>
              <p className="text-xs leading-relaxed text-zinc-300">
                {catalog?.attribution_note ??
                  "Event-reconstructed 3D visualization using StatsBomb event logs and 360 freeze-frames (not 25Hz optical tracking)."}{" "}
                Unobserved off-ball player positions outside the StatsBomb 360
                broadcast camera frustum are placed smoothly via tactical
                formation anchors.
              </p>
            </div>
          </div>

          <div
            data-testid="statsbomb-attribution-credit"
            className="fv-telemetry inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg border border-white/12 bg-[#0B0B0D] px-3 py-1.5 text-[11px] font-medium text-zinc-200"
          >
            <Database className="h-3.5 w-3.5 text-amber-400" />
            <span>Data by Hudl StatsBomb</span>
          </div>
        </div>
      </section>

      {/* Error Alert */}
      {errorMessage ? (
        <div
          role="alert"
          data-testid="historical-error-banner"
          className="flex items-start justify-between gap-3 rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-xs text-red-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div className="space-y-1">
              <p className="font-semibold text-red-100">
                Catalog / Import Request Failed
              </p>
              <p className="leading-relaxed text-red-200/90">{errorMessage}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="shrink-0 rounded-md border border-red-400/35 bg-red-500/15 px-2.5 py-1 text-[11px] font-medium text-red-100 hover:bg-red-500/25"
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Loading State */}
      {isLoadingCatalog && catalogItems.length === 0 ? (
        <div
          data-testid="historical-catalog-loading"
          className="flex items-center justify-center gap-2.5 rounded-2xl border border-white/10 bg-[#0E0E10]/70 py-16 text-xs text-zinc-400"
        >
          <Loader2 className="h-4 w-4 animate-spin text-[#00A3FF]" />
          <span>Loading curated Hudl StatsBomb Open Data catalog...</span>
        </div>
      ) : (
        <section aria-label="Curated historical matches" className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="fv-telemetry text-[11px] uppercase text-zinc-400">
              Curated Hudl StatsBomb 360 Catalog ({catalogItems.length})
            </span>
          </div>

          <div
            data-testid="historical-catalog-grid"
            className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
          >
            {catalogItems.map((item) => {
              const isBusyThis = importingId === item.external_match_id;
              const isBusyAny = importingId !== null;

              return (
                <article
                  key={item.external_match_id}
                  data-testid={`historical-card-${item.external_match_id}`}
                  className="flex flex-col justify-between gap-4 rounded-2xl border border-white/12 bg-[#0E0E10]/90 p-5 shadow-[0_14px_38px_rgba(0,0,0,0.55)] transition-colors hover:border-white/22"
                >
                  <div className="space-y-3">
                    {/* Top Metadata & Badges */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="fv-telemetry inline-flex items-center gap-1 rounded border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300">
                        <Calendar className="h-3 w-3 text-[#00A3FF]" />
                        <span>{item.match_date}</span>
                      </span>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.has_360 ? (
                          <span
                            data-testid={`historical-360-badge-${item.external_match_id}`}
                            className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-[#00A3FF]/35 bg-[#00A3FF]/12 px-2 py-0.5 text-[10px] text-[#7DD3FC]"
                          >
                            <ScanEye className="h-3 w-3" />
                            <span>360° Freeze-Frames</span>
                          </span>
                        ) : null}

                        {item.already_imported ? (
                          <span
                            data-testid={`historical-imported-badge-${item.external_match_id}`}
                            className="fv-telemetry inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-200"
                          >
                            <CheckCircle2 className="h-3 w-3 text-[#22C55E]" />
                            <span>Imported</span>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Competition & Teams */}
                    <div className="space-y-1.5">
                      <p className="fv-telemetry text-[10px] uppercase text-amber-300/90">
                        {item.competition} · {item.season}
                      </p>
                      <h2 className="text-sm font-semibold leading-snug text-white">
                        {item.title}
                      </h2>
                    </div>

                    {/* Matchup Scoreboard Strip */}
                    <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#070709] px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-zinc-100">
                          {item.home_team}
                        </p>
                        <p className="fv-telemetry text-[10px] text-zinc-500">
                          {item.home_short_code}
                        </p>
                      </div>

                      <div className="fv-telemetry shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-semibold text-white">
                        {item.expected_home_score} : {item.expected_away_score}
                      </div>

                      <div className="min-w-0 text-right">
                        <p className="truncate text-xs font-medium text-zinc-100">
                          {item.away_team}
                        </p>
                        <p className="fv-telemetry text-[10px] text-zinc-500">
                          {item.away_short_code}
                        </p>
                      </div>
                    </div>

                    <p className="text-xs leading-relaxed text-zinc-400">
                      {item.description}
                    </p>
                  </div>

                  {/* Card Actions & Progress */}
                  <div className="space-y-2 border-t border-white/[0.08] pt-3">
                    {isBusyThis ? (
                      <div
                        data-testid={`historical-progress-${item.external_match_id}`}
                        className="flex items-center gap-2 rounded-lg border border-[#00A3FF]/35 bg-[#00A3FF]/10 px-3 py-2 text-[11px] text-sky-100"
                      >
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00A3FF]" />
                        <span>
                          {importingMode === "open"
                            ? "Importing & preparing 3D Arena replay..."
                            : "Importing & computing tactical analytics..."}
                        </span>
                      </div>
                    ) : null}

                    {item.already_imported && item.imported_match_id ? (
                      <button
                        type="button"
                        disabled={isBusyAny}
                        data-testid={`historical-open-btn-${item.external_match_id}`}
                        onClick={() =>
                          handleOpenArena(item.imported_match_id!)
                        }
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                      >
                        <History className="h-3.5 w-3.5 text-[#22C55E]" />
                        <span>Open in 3D Arena</span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-emerald-200" />
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusyAny}
                          data-testid={`historical-import-open-btn-${item.external_match_id}`}
                          onClick={() => void handleImport(item, true)}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#00A3FF]/50 bg-[#00A3FF]/20 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#00A3FF]/30 disabled:cursor-wait disabled:opacity-55"
                        >
                          <Download className="h-3.5 w-3.5 text-[#7DD3FC]" />
                          <span>Import &amp; Open in 3D Arena</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusyAny}
                          title="Import into database and stay on catalog"
                          data-testid={`historical-import-only-btn-${item.external_match_id}`}
                          onClick={() => void handleImport(item, false)}
                          className="inline-flex items-center justify-center rounded-lg border border-white/12 bg-[#070709] px-3 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/25 hover:text-white disabled:opacity-55"
                        >
                          Import
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Extra DB-persisted historical matches (e.g. non-catalog API imports) */}
      {extraImportedMatches.length > 0 ? (
        <section className="space-y-3">
          <h2 className="fv-telemetry text-[11px] uppercase text-zinc-400">
            Additional Persisted Historical Matches ({extraImportedMatches.length})
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {extraImportedMatches.map((match) => (
              <div
                key={match.match_id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0E0E10]/85 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-white">
                    {match.title}
                  </p>
                  <p className="fv-telemetry text-[10px] text-zinc-400">
                    {match.home_score}-{match.away_score} · {match.total_frames}{" "}
                    frames
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenArena(match.match_id)}
                  className="shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500/25"
                >
                  Open in 3D Arena
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
