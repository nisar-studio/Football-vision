from dataclasses import dataclass
from enum import Enum
import math
from typing import Sequence

Vec3Tuple = tuple[float, float, float]

# Canonical FIFA pitch & ball geometry (105m x 68m centered at (0,0,0), Y-up)
PITCH_HALF_LENGTH: float = 52.5
PITCH_HALF_WIDTH: float = 34.0
BALL_RADIUS: float = 0.11
BALL_MASS: float = 0.43
BALL_CROSS_SECTION: float = math.pi * BALL_RADIUS * BALL_RADIUS

GOAL_WIDTH: float = 7.32
GOAL_HALF_WIDTH: float = GOAL_WIDTH / 2.0  # 3.66m
GOAL_HEIGHT: float = 2.44
GOAL_DEPTH: float = 2.0
POST_RADIUS: float = 0.06
POST_COLLISION_RADIUS: float = BALL_RADIUS + POST_RADIUS  # 0.17m

# Physical constants
SUBSTEP_DT: float = 0.02  # 5 sub-steps per 0.1s 10Hz backend frame
GRAVITY: float = 9.81
AIR_DENSITY: float = 1.225  # rho (kg/m^3)
DRAG_COEFFICIENT: float = 0.25  # Cd
MAGNUS_COEFF: float = 0.0033  # Cm for F_m = Cm * (omega x v)
RESTITUTION_TURF: float = 0.62
RESTITUTION_POST: float = 0.78
RESTITUTION_NET: float = 0.15
BOUNCE_VELOCITY_THRESHOLD: float = 0.35
ROLLING_FRICTION_DECEL: float = 1.65
SPIN_DECAY_AIR: float = 0.15
SPIN_DECAY_TURF: float = 2.5


class BoundaryStatus(str, Enum):
    """Deterministic pitch boundary state for a ball position."""

    IN_PLAY = "IN_PLAY"
    GOAL_HOME = "GOAL_HOME"
    GOAL_AWAY = "GOAL_AWAY"
    OUT_TOUCHLINE = "OUT_TOUCHLINE"
    OUT_GOAL_LINE = "OUT_GOAL_LINE"


@dataclass(slots=True)
class BallState:
    """Mutable deterministic 3D ball kinematic state."""

    x: float = 0.0
    y: float = BALL_RADIUS
    z: float = 0.0
    vx: float = 0.0
    vy: float = 0.0
    vz: float = 0.0
    wx: float = 0.0
    wy: float = 0.0
    wz: float = 0.0

    @property
    def position(self) -> Vec3Tuple:
        return (self.x, self.y, self.z)

    @property
    def velocity(self) -> Vec3Tuple:
        return (self.vx, self.vy, self.vz)

    @property
    def spin(self) -> Vec3Tuple:
        return (self.wx, self.wy, self.wz)

    @property
    def speed(self) -> float:
        return math.sqrt(self.vx * self.vx + self.vy * self.vy + self.vz * self.vz)


def _clamp(value: float, low: float, high: float) -> float:
    if value < low:
        return low
    if value > high:
        return high
    return value


class BallPhysicsEngine:
    """Pure deterministic 3D football physics engine operating at dt = 0.02s."""

    def __init__(self, initial_state: BallState | None = None) -> None:
        self.state = initial_state if initial_state is not None else BallState()
        self.boundary_status: BoundaryStatus = self.evaluate_boundary()

    def reset(
        self,
        position: Sequence[float] = (0.0, BALL_RADIUS, 0.0),
        velocity: Sequence[float] = (0.0, 0.0, 0.0),
        spin: Sequence[float] = (0.0, 0.0, 0.0),
    ) -> None:
        """Reset ball position, linear velocity, and angular velocity."""
        self.state = BallState(
            x=float(position[0]),
            y=max(BALL_RADIUS, float(position[1])),
            z=float(position[2]),
            vx=float(velocity[0]),
            vy=float(velocity[1]),
            vz=float(velocity[2]),
            wx=float(spin[0]),
            wy=float(spin[1]),
            wz=float(spin[2]),
        )
        self.boundary_status = self.evaluate_boundary()

    def kick(
        self,
        velocity: Sequence[float],
        spin: Sequence[float] = (0.0, 0.0, 0.0),
    ) -> None:
        """Apply instantaneous launch velocity and spin to the ball."""
        self.state.vx = float(velocity[0])
        self.state.vy = float(velocity[1])
        self.state.vz = float(velocity[2])
        self.state.wx = float(spin[0])
        self.state.wy = float(spin[1])
        self.state.wz = float(spin[2])

    def evaluate_boundary(self) -> BoundaryStatus:
        """Evaluate FIFA Law 9/10 boundary flags based on whole-ball crossing."""
        s = self.state
        in_goal_mouth_yz = abs(s.z) < GOAL_HALF_WIDTH and s.y < GOAL_HEIGHT

        if s.x > PITCH_HALF_LENGTH + BALL_RADIUS:
            if in_goal_mouth_yz:
                return BoundaryStatus.GOAL_HOME
            return BoundaryStatus.OUT_GOAL_LINE

        if s.x < -(PITCH_HALF_LENGTH + BALL_RADIUS):
            if in_goal_mouth_yz:
                return BoundaryStatus.GOAL_AWAY
            return BoundaryStatus.OUT_GOAL_LINE

        if abs(s.z) > PITCH_HALF_WIDTH + BALL_RADIUS:
            return BoundaryStatus.OUT_TOUCHLINE

        return BoundaryStatus.IN_PLAY

    def step_tick(self, substeps: int = 5) -> BoundaryStatus:
        """Advance one canonical 10Hz frame (0.1s) via five 0.02s sub-steps."""
        status = self.boundary_status
        for _ in range(substeps):
            status = self.step(SUBSTEP_DT)
        return status

    def step(self, dt: float = SUBSTEP_DT) -> BoundaryStatus:
        """Advance physics by `dt` seconds (subdividing if dt > SUBSTEP_DT)."""
        if dt <= 0.0:
            self.boundary_status = self.evaluate_boundary()
            return self.boundary_status

        if dt > SUBSTEP_DT + 1e-9:
            steps = max(1, int(round(dt / SUBSTEP_DT)))
            sub_dt = dt / steps
            for _ in range(steps):
                self._substep(sub_dt)
        else:
            self._substep(dt)

        self.boundary_status = self.evaluate_boundary()
        return self.boundary_status

    def _substep(self, dt: float) -> None:
        s = self.state
        on_ground = s.y <= BALL_RADIUS + 1e-6 and abs(s.vy) <= BOUNCE_VELOCITY_THRESHOLD

        if on_ground:
            s.y = BALL_RADIUS
            s.vy = 0.0

            # Rolling friction deceleration on turf
            horiz_speed = math.hypot(s.vx, s.vz)
            if horiz_speed > 1e-6:
                drop = ROLLING_FRICTION_DECEL * dt
                if drop >= horiz_speed:
                    s.vx = 0.0
                    s.vz = 0.0
                else:
                    scale = (horiz_speed - drop) / horiz_speed
                    s.vx *= scale
                    s.vz *= scale
            else:
                s.vx = 0.0
                s.vz = 0.0

            spin_factor = max(0.0, 1.0 - SPIN_DECAY_TURF * dt)
            s.wx *= spin_factor
            s.wy *= spin_factor
            s.wz *= spin_factor
        else:
            speed = math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz)

            # Aerodynamic drag: F_d = -0.5 * rho * Cd * A * |v| * v
            drag_scale = -0.5 * AIR_DENSITY * DRAG_COEFFICIENT * BALL_CROSS_SECTION * speed
            fdx = drag_scale * s.vx
            fdy = drag_scale * s.vy
            fdz = drag_scale * s.vz

            # Magnus force: F_m = Cm * (omega x v)
            cross_x = s.wy * s.vz - s.wz * s.vy
            cross_y = s.wz * s.vx - s.wx * s.vz
            cross_z = s.wx * s.vy - s.wy * s.vx

            fmx = MAGNUS_COEFF * cross_x
            fmy = MAGNUS_COEFF * cross_y
            fmz = MAGNUS_COEFF * cross_z

            ax = (fdx + fmx) / BALL_MASS
            ay = -GRAVITY + (fdy + fmy) / BALL_MASS
            az = (fdz + fmz) / BALL_MASS

            s.vx += ax * dt
            s.vy += ay * dt
            s.vz += az * dt

            air_spin_factor = max(0.0, 1.0 - SPIN_DECAY_AIR * dt)
            s.wx *= air_spin_factor
            s.wy *= air_spin_factor
            s.wz *= air_spin_factor

        # Save pre-step position for continuous swept goal-frame collision detection
        prev_x, prev_y, prev_z = s.x, s.y, s.z

        # Semi-implicit Euler integration
        s.x += s.vx * dt
        s.y += s.vy * dt
        s.z += s.vz * dt

        # Turf bounce / settle resolution
        if s.y < BALL_RADIUS:
            s.y = BALL_RADIUS
            if s.vy < -BOUNCE_VELOCITY_THRESHOLD:
                s.vy = -s.vy * RESTITUTION_TURF
                # Turf contact absorbs fraction of side spin
                s.wx *= 0.85
                s.wy *= 0.78
                s.wz *= 0.85
            else:
                s.vy = 0.0

        # Goalpost, crossbar, and goal net collisions
        self._resolve_goal_collisions(prev_x, prev_y, prev_z, dt)

    @staticmethod
    def _solve_swept_circle_entry(
        fx: float,
        f_perp: float,
        seg_x: float,
        seg_perp: float,
        radius_sq: float,
    ) -> float | None:
        """Return normalized entry time t in [0, 1] where swept 2D segment hits circle."""
        c_val = fx * fx + f_perp * f_perp - radius_sq
        if c_val <= 0.0:
            return 0.0
        a_val = seg_x * seg_x + seg_perp * seg_perp
        if a_val <= 1e-12:
            return None
        b_val = 2.0 * (fx * seg_x + f_perp * seg_perp)
        disc = b_val * b_val - 4.0 * a_val * c_val
        if disc < 0.0:
            return None
        t = (-b_val - math.sqrt(disc)) / (2.0 * a_val)
        return t if 0.0 <= t <= 1.0 else None

    def _swept_cylinder_collision(
        self,
        prev_x: float,
        prev_y: float,
        prev_z: float,
        goal_x: float,
        axis_y: float | None,
        axis_z: float | None,
        min_bound: float,
        max_bound: float,
        dt: float,
    ) -> bool:
        """Continuous swept collision between ball motion and a finite goal cylinder.

        If `axis_y is None`, the cylinder is vertical along Y at `(goal_x, axis_z)`.
        If `axis_z is None`, the cylinder is horizontal along Z at `(goal_x, axis_y)`.
        """
        s = self.state
        seg_x = s.x - prev_x
        seg_y = s.y - prev_y
        seg_z = s.z - prev_z
        r_sq = POST_COLLISION_RADIUS * POST_COLLISION_RADIUS

        if axis_y is None and axis_z is not None:
            t = self._solve_swept_circle_entry(
                prev_x - goal_x, prev_z - axis_z, seg_x, seg_z, r_sq
            )
            if t is None:
                return False
            bx = prev_x + t * seg_x
            by = prev_y + t * seg_y
            bz = prev_z + t * seg_z
            cx, cy, cz = goal_x, _clamp(by, min_bound, max_bound), axis_z
        elif axis_z is None and axis_y is not None:
            t = self._solve_swept_circle_entry(
                prev_x - goal_x, prev_y - axis_y, seg_x, seg_y, r_sq
            )
            if t is None:
                return False
            bx = prev_x + t * seg_x
            by = prev_y + t * seg_y
            bz = prev_z + t * seg_z
            cx, cy, cz = goal_x, axis_y, _clamp(bz, min_bound, max_bound)
        else:
            return False

        dx = bx - cx
        dy = by - cy
        dz = bz - cz
        dist_sq = dx * dx + dy * dy + dz * dz
        if dist_sq > POST_COLLISION_RADIUS * POST_COLLISION_RADIUS + 1e-9:
            return False

        dist = math.sqrt(dist_sq)
        if dist > 1e-9:
            nx = dx / dist
            ny = dy / dist
            nz = dz / dist
        else:
            # Exact center hit fallback: push opposite to incoming velocity
            v_mag = s.speed
            if v_mag > 1e-9:
                nx, ny, nz = -s.vx / v_mag, -s.vy / v_mag, -s.vz / v_mag
            else:
                nx, ny, nz = (-1.0 if goal_x > 0 else 1.0), 0.0, 0.0

        # Resolve at contact normal + reflect velocity + advance remaining (1 - t) * dt
        s.x = cx + nx * POST_COLLISION_RADIUS
        s.y = max(BALL_RADIUS, cy + ny * POST_COLLISION_RADIUS)
        s.z = cz + nz * POST_COLLISION_RADIUS

        vn = s.vx * nx + s.vy * ny + s.vz * nz
        if vn < 0.0:
            impulse = (1.0 + RESTITUTION_POST) * vn
            s.vx -= impulse * nx
            s.vy -= impulse * ny
            s.vz -= impulse * nz

        rem_dt = (1.0 - t) * dt
        if rem_dt > 1e-9:
            s.x += s.vx * rem_dt
            s.y = max(BALL_RADIUS, s.y + s.vy * rem_dt)
            s.z += s.vz * rem_dt
        return True

    def _resolve_goal_collisions(
        self,
        prev_x: float,
        prev_y: float,
        prev_z: float,
        dt: float,
    ) -> None:
        s = self.state
        post_z = GOAL_HALF_WIDTH + POST_RADIUS  # 3.72m
        crossbar_y = GOAL_HEIGHT + POST_RADIUS  # 2.50m

        for side in (-1.0, 1.0):
            goal_x = side * PITCH_HALF_LENGTH

            if abs(s.x - goal_x) > GOAL_DEPTH + 1.5 and abs(prev_x - goal_x) > GOAL_DEPTH + 1.5:
                continue

            # Continuous swept checks against both vertical goalposts and horizontal crossbar
            hit_left = self._swept_cylinder_collision(
                prev_x, prev_y, prev_z, goal_x, None, -post_z, 0.0, crossbar_y, dt
            )
            hit_right = self._swept_cylinder_collision(
                prev_x, prev_y, prev_z, goal_x, None, post_z, 0.0, crossbar_y, dt
            )
            hit_bar = self._swept_cylinder_collision(
                prev_x, prev_y, prev_z, goal_x, crossbar_y, None, -post_z, post_z, dt
            )
            if hit_left or hit_right or hit_bar:
                continue

            # Goal net damping & containment inside the goal pocket (swept entry check)
            in_goal_pocket = (
                (
                    side > 0
                    and s.x > PITCH_HALF_LENGTH
                    and prev_x <= PITCH_HALF_LENGTH + GOAL_DEPTH
                )
                or (
                    side < 0
                    and s.x < -PITCH_HALF_LENGTH
                    and prev_x >= -(PITCH_HALF_LENGTH + GOAL_DEPTH)
                )
            )
            if in_goal_pocket and abs(s.z) <= GOAL_HALF_WIDTH and s.y <= GOAL_HEIGHT:
                back_x_limit = PITCH_HALF_LENGTH + GOAL_DEPTH - BALL_RADIUS
                side_z_limit = GOAL_HALF_WIDTH - BALL_RADIUS
                roof_y_limit = GOAL_HEIGHT - BALL_RADIUS

                if side > 0 and s.x > back_x_limit:
                    s.x = back_x_limit
                    if s.vx > 0.0:
                        s.vx = -s.vx * RESTITUTION_NET
                    s.vy *= 0.55
                    s.vz *= 0.55
                elif side < 0 and s.x < -back_x_limit:
                    s.x = -back_x_limit
                    if s.vx < 0.0:
                        s.vx = -s.vx * RESTITUTION_NET
                    s.vy *= 0.55
                    s.vz *= 0.55

                if s.z > side_z_limit:
                    s.z = side_z_limit
                    if s.vz > 0.0:
                        s.vz = -s.vz * RESTITUTION_NET
                elif s.z < -side_z_limit:
                    s.z = -side_z_limit
                    if s.vz < 0.0:
                        s.vz = -s.vz * RESTITUTION_NET

                if s.y > roof_y_limit:
                    s.y = roof_y_limit
                    if s.vy > 0.0:
                        s.vy = -s.vy * RESTITUTION_NET

                # Gentle net mesh drag inside pocket
                net_damp = max(0.0, 1.0 - 4.0 * dt)
                s.vx *= net_damp
                s.vz *= net_damp

    def solve_kick_velocity(
        self,
        start_pos: Sequence[float],
        target_pos: Sequence[float],
        flight_time_s: float,
        loft_y: float = 0.0,
    ) -> Vec3Tuple:
        """Compute deterministic initial velocity (vx, vy, vz) for a pass or shot.

        - When `loft_y <= 0.0` and start/target sit on the turf (`y <= BALL_RADIUS + 0.05`),
          solves a ground pass compensating for turf rolling friction.
        - Otherwise solves an aerial trajectory accounting for gravity and air drag.
        """
        t = max(float(flight_time_s), 0.05)
        sx, sy, sz = float(start_pos[0]), float(start_pos[1]), float(start_pos[2])
        tx, ty, tz = float(target_pos[0]), float(target_pos[1]), float(target_pos[2])

        dx = tx - sx
        dy = ty - sy
        dz = tz - sz
        horiz_dist = math.hypot(dx, dz)

        is_ground_pass = (
            loft_y <= 0.0
            and sy <= BALL_RADIUS + 0.05
            and ty <= BALL_RADIUS + 0.05
        )

        if is_ground_pass:
            if horiz_dist < 1e-6:
                return (0.0, 0.0, 0.0)
            # Average speed dx/t with linear rolling deceleration a: v0 = dx/t + 0.5*a*t
            v_horiz = horiz_dist / t + 0.5 * ROLLING_FRICTION_DECEL * t
            inv = v_horiz / horiz_dist
            return (dx * inv, 0.0, dz * inv)

        # Aerial trajectory with ballistic vertical + drag compensation
        vy_ballistic = dy / t + 0.5 * GRAVITY * t
        vy_loft = math.sqrt(2.0 * GRAVITY * max(0.0, loft_y))
        vy = max(vy_ballistic, vy_loft)

        # Iterative drag compensation (3 lightweight analytical steps)
        vx = dx / t
        vz = dz / t
        drag_k = 0.5 * AIR_DENSITY * DRAG_COEFFICIENT * BALL_CROSS_SECTION / BALL_MASS
        for _ in range(3):
            v_mag = math.sqrt(vx * vx + vy * vy + vz * vz)
            drag_factor = 1.0 + 0.5 * drag_k * v_mag * t
            vx = (dx / t) * drag_factor
            vz = (dz / t) * drag_factor
            vy = max(vy_ballistic, vy_loft) * (1.0 + 0.25 * drag_k * v_mag * t)

        return (vx, vy, vz)
