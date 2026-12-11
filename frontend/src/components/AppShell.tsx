import { useEffect } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { ApiStatusPill } from "./ApiStatusPill";
import { useUIStore } from "../store/useUIStore";

export function AppShell() {
  const location = useLocation();
  const setActiveNav = useUIStore((state) => state.setActiveNav);
  const checkApiHealth = useUIStore((state) => state.checkApiHealth);

  useEffect(() => {
    setActiveNav(
      location.pathname.startsWith("/arena")
        ? "arena"
        : location.pathname.startsWith("/historical")
          ? "historical"
          : location.pathname.startsWith("/live")
            ? "live"
            : location.pathname.startsWith("/learn")
              ? "learn"
            : "overview"
    );
  }, [location.pathname, setActiveNav]);

  useEffect(() => {
    void checkApiHealth();
    const intervalId = window.setInterval(() => {
      void checkApiHealth();
    }, 30000);

    return () => window.clearInterval(intervalId);
  }, [checkApiHealth]);

  return (
    <div className="fv-grid-backdrop flex min-h-screen flex-col bg-[#050505] text-zinc-100">
      <header className="fv-glass sticky top-0 z-40 border-x-0 border-t-0">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6 sm:gap-8">
            <Link
              to="/"
              className="group inline-flex items-center gap-2.5 text-sm font-semibold tracking-[0.18em] text-zinc-100 transition-colors hover:text-white"
            >
              <span
                aria-hidden="true"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-[#0E0E10] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors group-hover:border-[#00A3FF]/50"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <rect
                    x="2.5"
                    y="4.5"
                    width="19"
                    height="15"
                    rx="1.5"
                    stroke="#22C55E"
                    strokeWidth="1.5"
                  />
                  <line
                    x1="12"
                    y1="4.5"
                    x2="12"
                    y2="19.5"
                    stroke="#22C55E"
                    strokeWidth="1.2"
                    strokeOpacity="0.8"
                  />
                  <circle
                    cx="12"
                    cy="12"
                    r="3.2"
                    stroke="#00A3FF"
                    strokeWidth="1.5"
                  />
                </svg>
              </span>
              <span>FOOTBALL VISION</span>
            </Link>

            <nav aria-label="Primary" className="flex items-center gap-1">
              <NavLink
                to="/"
                end
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-xs font-medium tracking-wide transition-colors ${
                    isActive
                      ? "border border-[#00A3FF]/30 bg-[#00A3FF]/10 text-white"
                      : "border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  }`
                }
              >
                Overview
              </NavLink>
              <NavLink
                to="/arena"
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-xs font-medium tracking-wide transition-colors ${
                    isActive
                      ? "border border-[#00A3FF]/30 bg-[#00A3FF]/10 text-white"
                      : "border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  }`
                }
              >
                3D Arena
              </NavLink>
              <NavLink
                to="/historical"
                data-testid="nav-historical"
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-xs font-medium tracking-wide transition-colors ${
                    isActive
                      ? "border border-amber-500/35 bg-amber-500/12 text-white"
                      : "border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  }`
                }
              >
                Historical
              </NavLink>
              <NavLink
                to="/live"
                data-testid="nav-live"
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-xs font-medium tracking-wide transition-colors ${
                    isActive
                      ? "border border-[#22C55E]/40 bg-[#22C55E]/15 text-white"
                      : "border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  }`
                }
              >
                Live Centre
              </NavLink>
              <NavLink
                to="/learn"
                data-testid="nav-learn"
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-xs font-medium tracking-wide transition-colors ${
                    isActive
                      ? "border border-[#00A3FF]/35 bg-[#00A3FF]/15 text-white"
                      : "border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                  }`
                }
              >
                Learn
              </NavLink>
            </nav>
          </div>

          <ApiStatusPill />
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
        <Outlet />
      </main>

      <footer className="border-t border-white/[0.08] bg-[#050505]/80">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-2 px-4 py-5 text-xs text-zinc-500 sm:flex-row sm:items-center sm:px-6">
          <span className="fv-telemetry">
            FOOTBALL VISION · UNIFIED MATCH DATA CONTRACT (UMDC)
          </span>
          <span className="fv-telemetry text-zinc-500">
            105m × 68m FIFA Y-UP · 10Hz BACKEND / 60Hz CLIENT
          </span>
        </div>
      </footer>
    </div>
  );
}
