from dataclasses import dataclass
from enum import Enum

from app.schemas.match_contract import TeamSide


class PossessionPhase(str, Enum):
    """Team tactical phase driving dynamic formation shifts."""

    ATTACKING = "ATTACKING"
    DEFENDING = "DEFENDING"
    TRANSITION = "TRANSITION"


@dataclass(frozen=True, slots=True)
class PlayerTemplate:
    """Static squad template entry defined from Home perspective (attacking +X)."""

    jersey_number: int
    role: str
    full_name: str
    line: str  # "GK" | "DEF" | "MID" | "ATT"
    kickoff_x: float
    kickoff_z: float
    base_x: float
    base_z: float


# Home 4-3-3 template (attacking +X)
FORMATION_433: tuple[PlayerTemplate, ...] = (
    PlayerTemplate(1, "GK", "Lucas Meyer", "GK", -47.5, 0.0, -48.5, 0.0),
    PlayerTemplate(2, "RB", "Mateo Alvarez", "DEF", -33.0, 22.0, -24.0, 22.5),
    PlayerTemplate(4, "RCB", "Ruben Silva", "DEF", -36.5, 8.5, -28.0, 8.5),
    PlayerTemplate(5, "LCB", "Jonas Lindqvist", "DEF", -36.5, -8.5, -28.0, -8.5),
    PlayerTemplate(3, "LB", "Theo Bernard", "DEF", -33.0, -22.0, -24.0, -22.5),
    PlayerTemplate(6, "CDM", "Declan Brooks", "MID", -23.0, 0.0, -10.0, 0.0),
    PlayerTemplate(8, "RCM", "Nico Pellegrini", "MID", -15.5, 11.5, -2.0, 12.5),
    PlayerTemplate(10, "LCM", "Sander Bakker", "MID", -15.5, -11.5, -2.0, -12.5),
    PlayerTemplate(7, "RW", "Kofi Mensah", "ATT", -5.5, 21.5, 16.0, 22.0),
    PlayerTemplate(9, "ST", "Julian Vance", "ATT", -1.2, 0.0, 22.0, 0.0),
    PlayerTemplate(11, "LW", "Enzo Moretti", "ATT", -5.5, -21.5, 16.0, -22.0),
)

# Away 4-2-3-1 template (defined attacking +X, mirrored automatically for AWAY)
FORMATION_4231: tuple[PlayerTemplate, ...] = (
    PlayerTemplate(1, "GK", "Henrik Solberg", "GK", -47.5, 0.0, -48.5, 0.0),
    PlayerTemplate(2, "RB", "Tariq Haddad", "DEF", -34.5, 22.0, -25.0, 22.5),
    PlayerTemplate(4, "RCB", "Stefan Kovac", "DEF", -37.5, 8.5, -29.0, 8.5),
    PlayerTemplate(5, "LCB", "Ibrahim Diallo", "DEF", -37.5, -8.5, -29.0, -8.5),
    PlayerTemplate(3, "LB", "Liam Gallagher", "DEF", -34.5, -22.0, -25.0, -22.5),
    PlayerTemplate(6, "RDM", "Kenji Takahashi", "MID", -26.0, 7.0, -12.0, 7.5),
    PlayerTemplate(8, "LDM", "Tomas Novak", "MID", -26.0, -7.0, -12.0, -7.5),
    PlayerTemplate(7, "RAM", "Rafael Costa", "ATT", -15.5, 19.5, 8.0, 19.5),
    PlayerTemplate(10, "CAM", "Emil Forsberg", "ATT", -17.5, 0.0, 10.0, 0.0),
    PlayerTemplate(11, "LAM", "Noah Sterling", "ATT", -15.5, -19.5, 8.0, -19.5),
    PlayerTemplate(9, "ST", "Diego Morales", "ATT", -10.2, 0.0, 21.0, 0.0),
)

FORMATIONS_BY_NAME: dict[str, tuple[PlayerTemplate, ...]] = {
    "4-3-3": FORMATION_433,
    "4-2-3-1": FORMATION_4231,
}


def _clamp(value: float, low: float, high: float) -> float:
    if value < low:
        return low
    if value > high:
        return high
    return value


def get_formation_templates(formation_name: str) -> tuple[PlayerTemplate, ...]:
    """Return the 11 player templates for the requested tactical formation."""
    if formation_name not in FORMATIONS_BY_NAME:
        raise ValueError(
            f"Unsupported formation '{formation_name}'. "
            f"Available: {sorted(FORMATIONS_BY_NAME.keys())}"
        )
    return FORMATIONS_BY_NAME[formation_name]


def compute_kickoff_anchor(
    template: PlayerTemplate,
    team: TeamSide,
) -> tuple[float, float]:
    """Return exact kickoff (x, z) coordinates respecting TeamSide orientation."""
    sign = 1.0 if team == TeamSide.HOME else -1.0
    return (template.kickoff_x * sign, template.kickoff_z * sign)


def compute_dynamic_anchor(
    template: PlayerTemplate,
    team: TeamSide,
    ball_x: float,
    ball_z: float,
    phase: PossessionPhase,
) -> tuple[float, float]:
    """Compute a tactical anchor shifted smoothly by ball position & possession phase.

    Prevents beehive bunching by anchoring lines horizontally/vertically around
    compact pitch zones rather than letting all 11 players collapse onto the ball.
    """
    attack_dir = 1.0 if team == TeamSide.HOME else -1.0
    mirror = attack_dir

    # Goalkeeper stays anchored near goal line, tracking angle slightly
    if template.line == "GK":
        ball_prog = ball_x * attack_dir
        sweeper_push = _clamp((ball_prog + 10.0) * 0.14, 0.0, 9.0)
        gk_x = (-49.2 + sweeper_push) * attack_dir
        gk_z = _clamp(ball_z * 0.14, -3.2, 3.2)
        return (gk_x, gk_z)

    # Team-relative ball progression [-52.5, +52.5]
    rel_ball_x = ball_x * attack_dir

    if phase == PossessionPhase.ATTACKING:
        line_bias = {"DEF": 2.0, "MID": 7.5, "ATT": 13.0}[template.line]
        x_scale = {"DEF": 0.42, "MID": 0.48, "ATT": 0.46}[template.line]
        width_scale = 1.04
        z_follow = 0.34
    elif phase == PossessionPhase.DEFENDING:
        line_bias = {"DEF": -10.5, "MID": -7.0, "ATT": -3.5}[template.line]
        x_scale = {"DEF": 0.40, "MID": 0.44, "ATT": 0.42}[template.line]
        width_scale = 0.80
        z_follow = 0.42
    else:
        line_bias = {"DEF": -3.5, "MID": 0.5, "ATT": 4.0}[template.line]
        x_scale = {"DEF": 0.42, "MID": 0.46, "ATT": 0.45}[template.line]
        width_scale = 0.92
        z_follow = 0.38

    rel_target_x = template.base_x * 0.72 + rel_ball_x * x_scale + line_bias
    rel_target_x = _clamp(rel_target_x, -45.5, 45.5)

    target_x = rel_target_x * attack_dir
    target_z = (template.base_z * mirror) * width_scale + _clamp(
        ball_z * z_follow, -11.5, 11.5
    )
    target_z = _clamp(target_z, -31.5, 31.5)

    return (target_x, target_z)
