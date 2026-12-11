import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { HistoricalExplorerPage } from "./features/historical/HistoricalExplorerPage";
import { LearningCentrePage } from "./features/learningCentre/LearningCentrePage";
import { LiveMatchCentrePage } from "./features/liveCentre/LiveMatchCentrePage";
import { ArenaPage } from "./pages/ArenaPage";
import { OverviewPage } from "./pages/OverviewPage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/arena" element={<ArenaPage />} />
          <Route path="/historical" element={<HistoricalExplorerPage />} />
          <Route path="/live" element={<LiveMatchCentrePage />} />
          <Route path="/learn" element={<LearningCentrePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
