# Football Vision — See the Game Beyond the Score

**Football Vision** is an interactive 3D tactical visualization and match intelligence platform. It combines a deterministic simulation and match-reconstruction backend with a high-framerate 3D browser client so analysts, coaches, and fans can inspect spatial positioning, ball kinematics, Laws of the Game rule verdicts, and match events beyond the final scoreline.

## Architecture Overview

Football Vision uses a decoupled monorepo architecture anchored by the **Unified Match Data Contract (UMDC)**:

- **Canonical Coordinate System**: A standard **105m × 68m FIFA pitch** centered at `(0, 0, 0)` with **Y-up** vertical elevation (`X ∈ [-52.5, +52.5]`, `Y ≥ 0`, `Z ∈ [-34.0, +34.0]`).
- **Temporal Cadence**: The backend produces and serves canonical match state keyframes at **10 Hz** (`100 ms` intervals). The frontend (planned in `frontend/`) interpolates keyframes to **60 Hz** (`16.67 ms` render loop) for smooth 3D camera movement and player skeletal animation blending.
- **Explicit Data Provenance**: Every match summary, tick frame, and event carries a `data_source` tag (`SIMULATED`, `HISTORICAL_RECONSTRUCTED`, or `LIVE_EVENTS`) so downstream visualizations clearly distinguish synthetic ground truth from reconstructed historical tracking or live event streams.

See [docs/architecture.md](docs/architecture.md) for the complete UMDC specification.

## Repository Structure

```text
football-vision/
├── .gitignore
├── README.md
├── docs/
│   └── architecture.md        # Unified Match Data Contract (UMDC) specification
└── backend/                   # FastAPI service & UMDC Pydantic schemas
    ├── .env.example
    ├── requirements.txt
    ├── app/
    │   ├── main.py
    │   ├── core/
    │   │   └── config.py
    │   └── schemas/
    │       └── match_contract.py
    └── tests/
        └── test_health.py
```

## Backend Setup & Run Steps

### 1. Create and activate the virtual environment

**Windows (PowerShell):**

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

**macOS / Linux:**

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Configure environment variables

Copy the example environment file:

```powershell
Copy-Item .env.example .env
```

Default values in `backend/.env.example`:

- `APP_ENV=development`
- `CORS_ORIGINS=http://localhost:5173`

### 3. Run the FastAPI server

From inside `backend/` (with `.venv` active):

```powershell
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Available endpoints:

- `GET /api/v1/health` — Service liveness probe (`{"status": "ok", "service": "football-vision-api", "version": "0.1.0"}`)
- `GET /api/v1/matches` — List available matches (`{"matches": [], "total": 0}` until data adapters are registered)
- `GET /docs` — Interactive OpenAPI (Swagger) documentation

### 4. Run the test suite

From inside `backend/`:

```powershell
pytest
```
