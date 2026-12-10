from app.engine.physics import (
    BALL_RADIUS,
    BoundaryStatus,
    BallPhysicsEngine,
    BallState,
    PITCH_HALF_LENGTH,
    PITCH_HALF_WIDTH,
    RESTITUTION_TURF,
)


def test_gravity_drop_and_bounce_decay() -> None:
    engine = BallPhysicsEngine(BallState(x=0.0, y=5.0, z=0.0))

    peaks: list[float] = []
    prev_y = engine.state.y
    prev_vy = engine.state.vy

    for _ in range(300):  # 6.0 seconds at dt = 0.02s
        engine.step()
        if prev_vy > 0.0 and engine.state.vy <= 0.0:
            peaks.append(prev_y)
        prev_y = engine.state.y
        prev_vy = engine.state.vy

    assert len(peaks) >= 3
    # Each bounce apex must decay below the previous apex
    assert peaks[0] < 5.0 * (RESTITUTION_TURF ** 2) + 0.15
    assert peaks[1] < peaks[0]
    assert peaks[2] < peaks[1]
    # Ball eventually settles cleanly onto turf radius y = 0.11m
    assert abs(engine.state.y - BALL_RADIUS) < 1e-6
    assert engine.state.vy == 0.0


def test_aerodynamic_drag_decelerates_aerial_ball() -> None:
    engine = BallPhysicsEngine(
        BallState(x=-20.0, y=1.5, z=0.0, vx=30.0, vy=12.0, vz=0.0)
    )
    initial_horiz_speed = engine.state.vx

    for _ in range(50):  # 1.0s airborne
        engine.step()
        assert engine.state.y > BALL_RADIUS

    assert engine.state.vx < initial_horiz_speed
    # Total horizontal distance over 1.0s must be strictly less than drag-free 30.0m
    assert engine.state.x < -20.0 + 30.0


def test_magnus_spin_curves_ball_laterally_along_z() -> None:
    engine_left = BallPhysicsEngine()
    engine_left.reset(position=(0.0, 1.0, 0.0), velocity=(24.0, 6.0, 0.0), spin=(0.0, 18.0, 0.0))

    engine_right = BallPhysicsEngine()
    engine_right.reset(position=(0.0, 1.0, 0.0), velocity=(24.0, 6.0, 0.0), spin=(0.0, -18.0, 0.0))

    engine_no_spin = BallPhysicsEngine()
    engine_no_spin.reset(position=(0.0, 1.0, 0.0), velocity=(24.0, 6.0, 0.0), spin=(0.0, 0.0, 0.0))

    for _ in range(50):  # 1.0s flight
        engine_left.step()
        engine_right.step()
        engine_no_spin.step()

    assert engine_no_spin.state.z == 0.0
    assert engine_left.state.z < -0.5
    assert engine_right.state.z > 0.5
    assert abs(engine_left.state.z + engine_right.state.z) < 1e-9


def test_exact_goal_line_crossing_and_touchline_boundaries() -> None:
    engine = BallPhysicsEngine()

    # Ball center at 52.55m still overlaps goal line (52.55 - 0.11 = 52.44 < 52.5) -> NOT a goal
    engine.reset(position=(52.55, 1.0, 0.0))
    assert engine.evaluate_boundary() == BoundaryStatus.IN_PLAY

    # Ball center at 52.62m has wholly crossed (52.62 - 0.11 = 52.51 > 52.5) inside goal mouth -> GOAL_HOME
    engine.reset(position=(52.62, 1.0, 0.0))
    assert engine.evaluate_boundary() == BoundaryStatus.GOAL_HOME

    # Away goal crossing at negative X end
    engine.reset(position=(-52.62, 1.0, 2.0))
    assert engine.evaluate_boundary() == BoundaryStatus.GOAL_AWAY

    # Outside goal mouth posts or above crossbar -> OUT_GOAL_LINE
    engine.reset(position=(52.62, 1.0, 4.0))
    assert engine.evaluate_boundary() == BoundaryStatus.OUT_GOAL_LINE

    engine.reset(position=(52.62, 2.6, 0.0))
    assert engine.evaluate_boundary() == BoundaryStatus.OUT_GOAL_LINE

    # Touchline crossing (34.0 + 0.11 = 34.11)
    engine.reset(position=(0.0, BALL_RADIUS, PITCH_HALF_WIDTH + 0.08))
    assert engine.evaluate_boundary() == BoundaryStatus.IN_PLAY

    engine.reset(position=(0.0, BALL_RADIUS, PITCH_HALF_WIDTH + 0.12))
    assert engine.evaluate_boundary() == BoundaryStatus.OUT_TOUCHLINE


def test_goalpost_deflection_and_net_damping() -> None:
    # Ball fired directly toward +X/+Z right goalpost (x = 52.5, z = 3.72)
    post_engine = BallPhysicsEngine(
        BallState(x=51.0, y=1.0, z=3.72, vx=20.0, vy=0.0, vz=0.0)
    )
    for _ in range(15):
        post_engine.step()

    # Must bounce backward (-vx) off the cylindrical post rather than tunneling
    assert post_engine.state.vx < 0.0
    assert post_engine.state.x < PITCH_HALF_LENGTH

    # Ball fired directly toward horizontal crossbar (x = 52.5, y = 2.50, z = 0.0)
    bar_engine = BallPhysicsEngine(
        BallState(x=51.0, y=2.54, z=0.0, vx=22.0, vy=0.0, vz=0.0)
    )
    for _ in range(10):
        bar_engine.step()

    assert bar_engine.state.vx < 0.0
    assert bar_engine.state.x < PITCH_HALF_LENGTH

    # Ball fired inside goal mouth should be damped & contained by the net pocket
    net_engine = BallPhysicsEngine(
        BallState(x=52.0, y=1.2, z=0.0, vx=28.0, vy=1.5, vz=0.0)
    )
    for _ in range(25):  # 0.5s
        status = net_engine.step()

    assert status == BoundaryStatus.GOAL_HOME
    assert net_engine.state.x <= PITCH_HALF_LENGTH + 2.0
    assert net_engine.state.speed < 10.0


def test_kick_solver_ground_and_aerial_passes() -> None:
    engine = BallPhysicsEngine()

    ground_vel = engine.solve_kick_velocity(
        start_pos=(0.0, BALL_RADIUS, 0.0),
        target_pos=(20.0, BALL_RADIUS, 0.0),
        flight_time_s=1.4,
        loft_y=0.0,
    )
    assert ground_vel[1] == 0.0
    engine.reset(position=(0.0, BALL_RADIUS, 0.0), velocity=ground_vel)
    for _ in range(70):  # 1.4s
        engine.step()
    assert 18.5 < engine.state.x < 21.5
    assert engine.state.y == BALL_RADIUS

    aerial_vel = engine.solve_kick_velocity(
        start_pos=(-10.0, BALL_RADIUS, -5.0),
        target_pos=(22.0, BALL_RADIUS, 12.0),
        flight_time_s=1.8,
        loft_y=4.2,
    )
    assert aerial_vel[1] > 8.5
    engine.reset(position=(-10.0, BALL_RADIUS, -5.0), velocity=aerial_vel)
    max_y = 0.0
    for _ in range(90):  # 1.8s
        engine.step()
        max_y = max(max_y, engine.state.y)
    assert max_y >= 4.0
    assert 18.0 < engine.state.x < 26.0
    assert 9.0 < engine.state.z < 15.0


def test_determinism_bit_for_bit() -> None:
    def run_sim() -> tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float], BoundaryStatus]:
        eng = BallPhysicsEngine()
        eng.reset(
            position=(-12.3, 0.85, 4.2),
            velocity=(22.4, 7.6, -5.3),
            spin=(1.2, -14.5, 3.1),
        )
        status = BoundaryStatus.IN_PLAY
        for _ in range(50):  # 50 * 0.1s = 5.0s (250 sub-steps)
            status = eng.step_tick()
        return eng.state.position, eng.state.velocity, eng.state.spin, status

    run_a = run_sim()
    run_b = run_sim()
    assert run_a == run_b
