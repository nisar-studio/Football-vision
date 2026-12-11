import { Suspense, lazy, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { OverviewPage } from "./pages/OverviewPage";

const ArenaPage = lazy(() =>
  import("./pages/ArenaPage").then((m) => ({ default: m.ArenaPage }))
);
const HistoricalExplorerPage = lazy(() =>
  import("./features/historical/HistoricalExplorerPage").then((m) => ({
    default: m.HistoricalExplorerPage,
  }))
);
const LiveMatchCentrePage = lazy(() =>
  import("./features/liveCentre/LiveMatchCentrePage").then((m) => ({
    default: m.LiveMatchCentrePage,
  }))
);
const LearningCentrePage = lazy(() =>
  import("./features/learningCentre/LearningCentrePage").then((m) => ({
    default: m.LearningCentrePage,
  }))
);

function RouteLoadingShell() {
  return (
    <div
      data-testid="route-loading-fallback"
      className="flex min-h-[58vh] items-center justify-center p-6"
    >
      <div className="fv-glass flex items-center gap-3 rounded-2xl border border-white/12 px-5 py-3.5 shadow-[0_16px_44px_rgba(0,0,0,0.72)]">
        <Loader2 className="h-4 w-4 animate-spin text-[#00A3FF]" />
        <div className="space-y-0.5">
          <p className="fv-telemetry text-[11px] uppercase tracking-wider text-zinc-200">
            Loading Workspace Module
          </p>
          <p className="text-[11px] text-zinc-500">
            Streaming lazy route chunk...
          </p>
        </div>
      </div>
    </div>
  );
}

function withRouteSuspense(element: ReactNode) {
  return <Suspense fallback={<RouteLoadingShell />}>{element}</Suspense>;
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/arena" element={withRouteSuspense(<ArenaPage />)} />
          <Route
            path="/historical"
            element={withRouteSuspense(<HistoricalExplorerPage />)}
          />
          <Route
            path="/live"
            element={withRouteSuspense(<LiveMatchCentrePage />)}
          />
          <Route
            path="/learn"
            element={withRouteSuspense(<LearningCentrePage />)}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
