# Football Vision — Architecture & Unified Match Data Contract (UMDC)

## 1. Purpose

The **Unified Match Data Contract (UMDC)** defines the canonical spatial, temporal, kinematic, and provenance model shared between the Football Vision FastAPI backend and the 3D WebGL/Three.js frontend. Every match producer—whether a physics-driven tactical simulator, a historical tracking/event reconstructor, or a live event feed—must normalize its output into UMDC schemas before crossing the API boundary.

---

## 2. Canonical FIFA Coordinate System (105m × 68m, Y-Up)

All spatial positions and velocities use SI units (**meters** and **meters/second**) in a right-handed **Y-up** coordinate system centered on the pitch center spot `(0.0, 0.0, 0.0)`:

| Axis | Dimension | Canonical Pitch Bounds | Technical Run-Off Bounds (Schema) | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| **X** | Pitch Length (`105.0 m`) | `[-52.5, +52.5]` | `[-65.0, +65.0]` | `-52.5` is the Home-defended goal line; `+52.5` is the Away-defended goal line. |
| **Y** | Elevation (`Y-up`) | `[0.0, ∞)` | `[0.0, 60.0]` | `0.0` is the turf plane; positive values represent vertical height (ball flight, jumping headers). |
| **Z** | Pitch Width (`68.0 m`) | `[-34.0, +34.0]` | `[-45.0, +45.0]` | `-34.0` is the top/far touchline (facing `+X`); `+34.0` is the bottom/near touchline. |

> **Why technical run-off bounds?** Players taking throw-ins, goalies recovering behind the goal line, or balls clearing the touchline legitimately occupy coordinates slightly outside `105m × 68m`. The UMDC schemas enforce `[-65.0, 65.0]` on X, `[0.0, 60.0]` on Y, and `[-45.0, 45.0]` on Z (and reject `NaN`/`Inf`) to permit valid out-of-bounds play while blocking corrupted telemetry.

### Standard FIFA Pitch Landmarks in UMDC Space

- **Center Spot**: `(0.0, 0.0, 0.0)`; **Center Circle Radius**: `9.15 m`
- **Goal Lines**: `x = -52.5 m` (Home goal) and `x = +52.5 m` (Away goal)
- **Goal Mouth**: `7.32 m` wide (`z ∈ [-3.66, +3.66]`), `2.44 m` high (`y ∈ [0.0, 2.44]`)
- **Penalty Areas (18-yard boxes)**: `16.5 m` deep (`x ∈ [-52.5, -36.0]` and `[+36.0, +52.5]`), `40.32 m` wide (`z ∈ [-20.16, +20.16]`)
- **Goal Areas (6-yard boxes)**: `5.5 m` deep, `18.32 m` wide (`z ∈ [-9.16, +9.16]`)
- **Penalty Spots**: `(-41.5, 0.0, 0.0)` and `(+41.5, 0.0, 0.0)`

---

## 3. Temporal Model: 10Hz Keyframes & 60Hz Frontend Interpolation

Football Vision separates authoritative state frequency from visual rendering frequency:

1. **Backend Keyframes (`10 Hz` / `100 ms` tick interval)**
   - The backend stores, validates, and streams `MatchTickFrame` keyframes at **10 Hz** (`tick = 0, 1, 2, ...`, `timestamp_ms = tick * 100`).
   - Each `PlayerFrame` and `BallFrame` includes both `position` (`m`) and `velocity` (`m/s`), plus `spin` (`rad/s`) for the ball and `facing_yaw_rad` + `animation_state` for players.
   - `10 Hz` keeps payload sizes compact and deterministic for replay scrubbing, rule evaluation, and WebSocket/REST streaming.

2. **Frontend Interpolation (`60 Hz` / `16.67 ms` render frame)**
   - Between two adjacent backend keyframes $F_k$ (at $t_k$) and $F_{k+1}$ (at $t_{k+1} = t_k + 100\,\text{ms}$), the frontend computes normalized alpha $\alpha = \frac{t - t_k}{t_{k+1} - t_k} \in [0, 1]$ at **60 Hz**.
   - Positions and velocities support Hermite / Catmull-Rom or velocity-informed interpolation (`position` + `velocity`) so curved trajectories and ball arcs remain smooth without overshooting turf contact (`y >= 0`).
   - Player `facing_yaw_rad` uses shortest-angle spherical interpolation, and `AnimationState` drives cross-faded skeletal animation clips (`IDLE`, `WALK`, `JOG`, `SPRINT`, `PASS`, `SHOOT`, `TACKLE`, `DRIBBLE`, `HEADER`, `SAVE`, `CELEBRATE`).

---

## 4. Data Source Provenance (`data_source` Tags)

Every `MatchSummary`, `MatchTickFrame`, and `MatchEvent` carries an explicit `DataSourceType` tag:

| Tag | Meaning | Characteristics & UI Contract |
| :--- | :--- | :--- |
| `SIMULATED` | Synthetic physics & tactical AI engine | Full 10 Hz ground-truth coordinates for all 22 players and ball (`y`, `spin`, `velocity`), deterministic `RuleVerdict` outputs. |
| `HISTORICAL_RECONSTRUCTED` | Historical match feeds normalized to UMDC | Reconstructed from event logs and/or partial tracking data (e.g., open datasets). Unobserved off-ball player paths may be inferred; UI displays provenance badge. |
| `LIVE_EVENTS` | Real-time match event stream | Low-latency discrete `MatchEvent` updates (goals, shots, cards, xG, clock) mapped into UMDC space as events arrive. |

---

## 5. UMDC Schema Reference (`backend/app/schemas/match_contract.py`)

All contract models are implemented as strict Pydantic v2 models (`extra="forbid"`, `allow_inf_nan=False`):

- **`DataSourceType`**: Enum (`SIMULATED`, `HISTORICAL_RECONSTRUCTED`, `LIVE_EVENTS`).
- **`AnimationState`**: Enum (`IDLE`, `WALK`, `JOG`, `SPRINT`, `PASS`, `SHOOT`, `TACKLE`, `DRIBBLE`, `HEADER`, `SAVE`, `CELEBRATE`).
- **`PlayerFrame`**: Per-player 10 Hz state (`player_id`, `team`, `jersey_number`, optional `role`, `position`, `velocity`, `facing_yaw_rad`, `stamina`, `animation_state`, `has_ball`).
- **`BallFrame`**: Ball 10 Hz kinematics (`position`, `velocity`, `spin`, `in_play`, `last_touch_player_id`, `last_touch_team`).
- **`RuleVerdict`**: Deterministic Laws of the Game evaluation (`verdict_id`, `rule_code`, `is_infringement`, `outcome`, `benefiting_team`, `offending_player_id`, `confidence`, `explanation`, `key_metrics`).
- **`MatchEvent`**: Discrete match event (`event_id`, `match_id`, `tick`, `timestamp_ms`, `match_clock_seconds`, `period`, `event_type`, `team`, `primary_player_id`, `secondary_player_id`, `position`, `xg`, `verdict`, `description`, `data_source`).
- **`MatchTickFrame`**: Complete 10 Hz snapshot (`match_id`, `tick`, `timestamp_ms`, `period`, `match_clock_seconds`, `home_score`, `away_score`, `ball`, `players` [max 22, unique `player_id`s], `events`, `verdicts`, `data_source`).
- **`MatchSummary`**: Match catalog metadata (`match_id`, `title`, `competition`, `season`, `kickoff_utc`, `home_team`, `away_team`, `home_score`, `away_score`, `status`, `duration_seconds`, `frame_rate_hz`, `total_frames`, `data_source`).

---

## 6. REST API Surface (Milestone 1.1)

- `GET /api/v1/health` → `{"status": "ok", "service": "football-vision-api", "version": "0.1.0"}`
- `GET /api/v1/matches` → `{"matches": [], "total": 0}`
