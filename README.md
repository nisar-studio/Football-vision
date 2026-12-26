# FOOTBALL VISION — See the Game Beyond the Score.

**Football Vision** (`v2.0.0`) is a decoupled 3D tactical match intelligence and officiating platform combining deterministic match physics, IFAB rule evaluation, spatial analytics, Hudl StatsBomb Open Data 360° reconstruction, live event telemetry, interactive referee quizzes, and evidence-grounded Gemini explanations.

---

## Core Architectural Principle

Football Vision separates authoritative computation, real-time 3D visualization, and natural-language explanation cleanly across three layers:

1. **Deterministic Python Engine Computes Truth** — Pure Python calculates 3D ball aerodynamics & Magnus curve (`BallPhysicsEngine`), seeded `10Hz` Utility AI simulations (`DeterministicMatchSimulator`), geometric **IFAB Laws 9–14** officiating verdicts (`rule_engine.py`), and deterministic `21×14` spatial heatmaps, passing networks, and geometric xG (`tactical_calc.py`).
2. **React Three Fiber / Three.js Renders at 60 FPS** — Client buffers (`frameBuffer.ts`) linearly interpolate `10Hz` backend keyframes to a `60Hz` Three.js render loop using pre-allocated scratch memory (zero per-frame GC allocations) over a canonical **105m × 68m Y-up FIFA pitch**.
3. **Grounded Gemini AI Explains with Verified Citations** — `POST /api/v1/ai/explain` constructs a compact deterministic `evidence_packet` from persisted match events, rule verdicts, analytics, and IFAB rules, enforces structured JSON output via `google-genai`, and prunes any unverified event ID or law citation before caching in PostgreSQL/SQLite.

```mermaid
flowchart LR
  Sim["Seeded 10Hz Simulator & Physics"] --> UMDC["Unified Match Data Contract (105m x 68m, Y-Up)"]
  SB["Hudl StatsBomb Open Data + 360"] --> UMDC
  Live["API-Football v3 (60s TTL Cache)"] --> LiveAPI["REST & WebSocket Live Feed"]
  UMDC --> DB["PostgreSQL / SQLite (10s Frame Chunks & Analytics)"]
  UMDC --> Rules["Deterministic IFAB Rule Engine"]
  DB --> API["FastAPI REST API (/api/v1)"]
  Rules --> API
  API --> R3F["60Hz React Three Fiber 3D Arena"]
  API --> AI["Gemini AI Analyst (Pruned Evidence Citations)"]
  AI --> API
```

See [docs/architecture.md](docs/architecture.md) for the full **Unified Match Data Contract (UMDC)** specification.

---

## Honest 3-Tier Data Transparency

Every match summary, frame payload, event stream, and UI badge enforces explicit data provenance (`data_source`):

| HUD Badge | UMDC `data_source` | Source & Fidelity | Tracking Reality |
| :--- | :--- | :--- | :--- |
| **SIMULATED ENGINE** | `SIMULATED` | Seeded `10Hz` Python simulator (`4-3-3` vs `4-2-3-1`) & 4 curated VAR scenarios (`5` sub-steps/tick physics) | Full 22-player ground-truth coordinates, `yaw`, animation states, ball `Y`/spin, and geometric `RuleVerdict` coordinates |
| **HISTORICAL • EVENT-RECONSTRUCTED** | `HISTORICAL_RECONSTRUCTED` | Imported from **Hudl StatsBomb Open Data** event logs and **StatsBomb 360** freeze-frames | Event-reconstructed 3D visualization scaled from `120×80` yd onto `105m × 68m`—**not** raw 25Hz optical tracking |
| **LIVE TELEMETRY** | `LIVE_EVENTS` | Real-time fixtures, scores, clock, cards, substitutions, and team stats via API-Football v3 (`60s` cache) | Returns explicit unconfigured empty state without `API_FOOTBALL_KEY` (zero fabricated scores); 3D tracking abstracted behind `LiveTrackingAdapter` (`tracking_available=False`) |

---

## Complete Feature & Route Map

### Frontend Routes (`frontend/src/App.tsx`)

| Route | View | Key Capabilities |
| :--- | :--- | :--- |
| `/` | **Overview (`OverviewPage`)** | Live API connectivity badge, persisted DB match counter, IFAB catalog counters, 5-destination Quick-Launch strip, interactive system pillar cards, and verified Build Ledger |
| `/arena` | **3D Match Arena (`ArenaPage`)** | Lazy-loaded `Three.js` / `R3F` pitch (`105m × 68m`), GSAP `CameraDirector` (`Broadcast`, `Tactical Top`, `VAR Touchline`, `Goal End`, `Player Follow`), 22 sculpted numbered athletes (`animationFSM`, articulated knees/elbows, GK gear & contact shadows), `BallMesh`, `StadiumCrowd` (GPU-instanced goal wave & camera flashes), `StadiumLighting` (volumetric floodlights, canopy/pitchside LEDs, atmospheric dust), reactive `GoalNet` & `CornerFlags`, `PossessionEffects`, `GoalBannerOverlay`, `ScoreboardHUD`, `PlaybackBar` (`0.25x–2x`), `2Hz` telemetry pill, Rule Vision (`OffsidePlane`, `FoulMarker`, `ScenarioLauncher`, `IncidentReplayHUD`), Tactical Vision (`HeatmapOverlay`, `PassingNetwork`, `MovementTrails`, `ShotMapOverlay`, `PitchControlOverlay`, `ShotArcOverlay`, `DefensiveLinesOverlay`, `TacticalPanel`), and `AIAnalystDrawer` |
| `/historical` | **Historical Explorer (`HistoricalExplorerPage`)** | Curated **Hudl StatsBomb Open Data 360°** catalog, idempotent PostgreSQL/SQLite import, transparency notice, and direct launch into `/arena?matchId=<uuid>` |
| `/live` | **Live Match Centre (`LiveMatchCentrePage`)** | Cached `LIVE_EVENTS` fixtures, chronological event timeline, team stat comparison bars, WebSocket auto-updates with manual refresh cooldown, and honest unconfigured/idle states |
| `/learn` | **Football Learning Centre (`LearningCentrePage`)** | Interactive IFAB Laws Guide (Laws 9–14) with 1-click **"Inspect in 3D Rule Vision →"** jumps (`/arena?scenario=<id>`) and a 10-case Referee Decision Quiz with instant IFAB explanations |

### Core Backend API Endpoints (`backend/app/api/v1/`)

- **System**: `GET /api/v1/health` (DB `SELECT 1` liveness probe returning safe status JSON or HTTP `503` on outage), `GET /docs`
- **Matches & Replay**: `POST /api/v1/matches/simulate`, `GET /api/v1/matches`, `GET /api/v1/matches/{match_id}`, `GET /api/v1/matches/{match_id}/frames`, `GET /api/v1/matches/{match_id}/events`
- **Rule Vision**: `GET /api/v1/rules`, `POST /api/v1/matches/scenarios/{scenario_id}`, `GET /api/v1/matches/{match_id}/incidents/{event_id}`
- **Tactical Analytics**: `GET /api/v1/matches/{match_id}/analytics`
- **Grounded AI Analyst**: `POST /api/v1/ai/explain` (rate-limited via `slowapi`, cached in `ai_explanations`)
- **Historical StatsBomb**: `GET /api/v1/historical/statsbomb/catalog`, `POST /api/v1/historical/statsbomb/import`
- **Live & Learning**: `GET /api/v1/live/matches`, `GET /api/v1/live/matches/{external_match_id}`, `WS /api/v1/ws/live/{external_match_id}`, `GET /api/v1/learning/modules`, `GET /api/v1/learning/quizzes`

### Broadcast 3D & Tactical Upgrades (`v1.1`–`v2.0`)

- **v2.0 Broadcast Realism & Mixamo Skeletal Athletes**: ACES Filmic rendering with baked procedural HDR `PMREMGenerator` IBL, custom GLSL night sky dome, wet PBR turf (normal/roughness maps, mowing sheen, wear patches), warm amber VIP hospitality skyboxes, brushed-steel roof trusses, twin score/clock jumbotrons, curved smoked-glass touchline dugouts, `36°` telephoto Broadcast camera with ball-lead operator inertia, and 22 Mixamo FBX skeletal athletes with velocity-matched `AnimationMixer` cross-fading (`Idle`, `Jog`, `Sprint`, `Kick`, `Tackle`).

- **Voronoi Live Pitch Control & Elastic Defensive Block Lines**: 1-draw-call GLSL Voronoi ownership shader (`PitchControlOverlay`) plus real-time flexing back-four defensive & midfield block ribbons (`DefensiveLinesOverlay`).
- **Broadcast 3D Shot Arcs & Goal Presentations**: 3D ball-trajectory shot arcs with floating HUD metrics (`km/h • m • xG`) and lower-third `GoalBannerOverlay`.
- **Stadium Atmosphere & Reactive Motion**: GPU-instanced animated stadium crowd (`StadiumCrowd` with goal wave and camera flashes), volumetric floodlights with canopy/pitchside LED fascia (`StadiumLighting`, `StadiumShell`), GPU goal net ripples (`GoalNet`), kick shockwaves & possession halo (`PossessionEffects`), and wind-fluttering `CornerFlags`.
- **Sculpted Numbered Athletes & Kinematics**: Tapered athlete proportions with articulated knees/elbows, squad jersey numbers, distinct GK gloves/kits, grounded contact shadows, and velocity-synced stride/sprint-lean/turn-banking kinematics.

---

## Monorepo Directory Structure

```text
football-vision/
├── render.yaml                             # Native Render Python 3 blueprint (no Docker)
├── docker-compose.yml                      # Optional local PostgreSQL 16 dev service
├── README.md
├── docs/
│   └── architecture.md                     # Unified Match Data Contract (UMDC) specification
├── backend/                                # FastAPI, SQLAlchemy async, Physics, Rules, AI
│   ├── .env.example
│   ├── alembic.ini
│   ├── alembic/                            # Schema migrations (matches, chunks, analytics, AI cache)
│   ├── requirements.txt
│   ├── data/
│   │   ├── ifab_laws.json                  # Curated IFAB Laws 9–14 registry
│   │   └── ifab_quizzes.json               # Learning modules & 10 referee quiz cases
│   ├── app/
│   │   ├── main.py                         # FastAPI app, CORS, DB health check, routers
│   │   ├── adapters/                       # StatsBomb Open Data ETL & honest LiveEventProvider
│   │   ├── ai/                             # Evidence packet builder & grounded Gemini analyst
│   │   ├── analytics/                      # 21x14 heatmaps, pass networks, geometric xG
│   │   ├── api/v1/                         # REST & WebSocket endpoints
│   │   ├── core/                           # Config, async DB URL normalization, rate limiter
│   │   ├── engine/                         # Physics, tactical formations, simulator, 4 scenarios
│   │   ├── models/                         # SQLAlchemy ORM models
│   │   ├── rules/                          # Deterministic IFAB rule engine & law registry
│   │   └── schemas/                        # Strict Pydantic v2 UMDC & feature schemas
│   └── tests/                              # 69 offline unit/API/smoke tests (in-memory SQLite)
└── frontend/                               # React 19 + Vite + TypeScript + R3F + Three.js
    ├── .env.example
    ├── index.html
    ├── package.json                        # Includes "check:prod" secret scanner
    ├── vercel.json                         # SPA rewrite config for client routes
    ├── vite.config.ts                      # Route splitting & Rollup manualChunks
    ├── scripts/
    │   └── verify-no-secrets.mjs           # Post-build dist/ secret pattern guard
    └── src/
        ├── App.tsx                         # Lazy routes wrapped in Suspense shell
        ├── components/                     # AppShell & live API status pill
        ├── engine3d/                       # ArenaCanvas, stadium, lighting, camera, players, overlays
        ├── features/                       # Arena HUDs, Rule Vision, Tactical, AI, Historical, Live, Learn
        ├── pages/                          # OverviewPage & ArenaPage
        ├── services/                       # Typed fetch/WebSocket API client
        ├── store/                          # 60Hz frameBuffer + Zustand playback/UI stores
        └── types/                          # Strict TypeScript mirrors of UMDC & feature contracts
```

---

## Local Setup & Run Instructions (Zero Docker Required)

The backend runs cleanly out of the box against local SQLite (`sqlite+aiosqlite:///./football_vision.db`) when `DATABASE_URL` is unset, or against PostgreSQL via `DATABASE_URL`.

### 1. Backend Setup (FastAPI + Python)

**Windows (PowerShell):**

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

**macOS / Linux:**

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

Open `backend/.env` and configure environment values as needed:
- **`DATABASE_URL`**: Optional for local dev (defaults to local SQLite; set to `postgresql+asyncpg://...` or `postgres://...` if using PostgreSQL).
- **`GEMINI_API_KEY`**: Set your Gemini key to enable live AI Analyst explanations on `POST /api/v1/ai/explain` (kept strictly server-side; never expose in frontend).
- **`API_FOOTBALL_KEY`**: Optional API-Football v3 key for live fixture polling on `/live`.
- **`CORS_ORIGINS`**: Defaults to `http://localhost:5173`.

Start the FastAPI backend inside `backend/`:

```powershell
alembic upgrade head
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Interactive OpenAPI docs run at `http://localhost:8000/docs`.

### 2. Frontend Setup (React + Vite)

In a separate terminal:

**Windows (PowerShell) / macOS / Linux:**

```bash
cd frontend
npm install
cp .env.example .env   # On PowerShell: Copy-Item .env.example .env
npm run dev
```

`frontend/.env` sets `VITE_API_BASE_URL=http://localhost:8000`. Open `http://localhost:5173/` in your browser.

---

## Verification & Quality Checks

### Backend Test Suite (`69` tests, offline SQLite + mocked externals)

From inside `backend/` with `.venv` active:

```bash
pytest -v
```

### Frontend Typecheck, Split Build & Production Secret Scan

From inside `frontend/`:

```bash
npx tsc --noEmit
npm run build
npm run check:prod
```

`npm run build` outputs code-split lazy route modules alongside separated `three-core`, `r3f-ecosystem`, `animation-vendor`, and `react-vendor` chunks, keeping `dist/index.html` free of eager 3D bundle preloads. `npm run check:prod` executes [frontend/scripts/verify-no-secrets.mjs](frontend/scripts/verify-no-secrets.mjs) to fail the build if `GEMINI_API_KEY`, `API_FOOTBALL_KEY`, `AIza*`, or embedded PostgreSQL credentials appear in `dist/`.

---

## Native Cloud Deployment (Render + Vercel)

- **Backend (Render Native Python)**: Defined in [render.yaml](render.yaml) (`runtime: python`, `rootDir: backend`, `alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port $PORT`, `healthCheckPath: /api/v1/health`). Configure `DATABASE_URL`, `GEMINI_API_KEY`, `CORS_ORIGINS`, and optional `API_FOOTBALL_KEY` in the Render dashboard.
- **Frontend (Vercel)**: Deploy `frontend/` with `VITE_API_BASE_URL` pointing to your Render backend URL. [frontend/vercel.json](frontend/vercel.json) rewrites all client routes (`/arena`, `/historical`, `/live`, `/learn`) cleanly to `/index.html`.

---

## Data Attribution & Officiating References

- **Data by Hudl StatsBomb**: Reconstructed historical matches and 360° freeze-frames use publicly released datasets from [Hudl StatsBomb Open Data](https://github.com/hudl/open-data) and are labeled `HISTORICAL • EVENT-RECONSTRUCTED` across API responses and UI surfaces.
- **IFAB Laws of the Game**: Rule evaluation logic (`backend/data/ifab_laws.json` and `backend/app/rules/rule_engine.py`), incident explanations, and Learning Centre quizzes reference official [IFAB Laws of the Game](https://www.theifab.com/laws-of-the-game-documents/) terminology and criteria (Laws 9, 10, 11, 12, 13, and 14).
