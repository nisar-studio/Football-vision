from collections.abc import Sequence
import math

PITCH_HALF_LENGTH: float = 52.5  # Canonical FIFA 105m pitch half-length
from app.schemas.match_contract import RuleVerdict, TeamSide

# Official FIFA penalty area dimensions derived from 105m x 68m pitch:
# 16.5m deep from goal line (+/-52.5m => +/-36.0m), 40.32m wide (+/-20.16m).
PENALTY_AREA_X_MIN: float = PITCH_HALF_LENGTH - 16.5  # 36.0m
PENALTY_AREA_HALF_Z: float = 20.16

OFFSIDE_EXEMPT_RESTARTS: frozenset[str] = frozenset(
    {"GOAL_KICK", "CORNER_KICK", "CORNER", "THROW_IN"}
)

_LEVEL_EPSILON_M: float = 1e-6


def _require_finite(*values: float) -> None:
    for val in values:
        if not math.isfinite(val):
            raise ValueError(f"Expected finite numeric coordinate/scalar, got {val!r}")


def _normalize_team(side: TeamSide | str) -> TeamSide:
    if isinstance(side, TeamSide):
        return side
    return TeamSide(side.strip().upper())


def _build_tackle_metrics(
    contact_x: float,
    contact_z: float,
    in_box: bool,
    ball_contact_first: bool,
    impact_speed: float,
    from_behind: bool,
    is_dogso: bool,
    sanction: str,
    freeze_tick: int | None = None,
) -> dict[str, float | int | str | bool]:
    metrics: dict[str, float | int | str | bool] = {
        "contact_x": round(contact_x, 3),
        "contact_z": round(contact_z, 3),
        "in_penalty_area": in_box,
        "ball_contact_first": ball_contact_first,
        "impact_speed": round(impact_speed, 2),
        "from_behind": from_behind,
        "is_dogso": is_dogso,
        "sanction": sanction,
    }
    if freeze_tick is not None:
        metrics["freeze_tick"] = int(freeze_tick)
    return metrics


def _build_handball_metrics(
    contact_x: float,
    contact_z: float,
    in_box: bool,
    arm_extension_deg: float,
    unnatural_silhouette: bool,
    immediate_goal_by_attacker: bool,
    sanction: str = "NONE",
    freeze_tick: int | None = None,
) -> dict[str, float | int | str | bool]:
    metrics: dict[str, float | int | str | bool] = {
        "contact_x": round(contact_x, 3),
        "contact_z": round(contact_z, 3),
        "in_penalty_area": in_box,
        "arm_extension_deg": round(arm_extension_deg, 1),
        "unnatural_silhouette": unnatural_silhouette,
        "immediate_goal_by_attacker": immediate_goal_by_attacker,
        "sanction": sanction,
    }
    if freeze_tick is not None:
        metrics["freeze_tick"] = int(freeze_tick)
    return metrics


def is_in_penalty_area(
    x: float,
    z: float,
    defending_side: TeamSide | str,
) -> bool:
    """Return True if `(x, z)` lies on or inside `defending_side`'s own penalty area."""
    _require_finite(x, z)
    side = _normalize_team(defending_side)
    if abs(z) > PENALTY_AREA_HALF_Z:
        return False
    if side == TeamSide.HOME:
        return -PITCH_HALF_LENGTH <= x <= -PENALTY_AREA_X_MIN
    return PENALTY_AREA_X_MIN <= x <= PITCH_HALF_LENGTH


def evaluate_offside(
    attacking_dir: int,
    pass_tick: int,
    ball_x: float,
    attacker_x: float,
    defender_xs: Sequence[float],
    restart_type: str = "OPEN_PLAY",
    active_play: bool = True,
    verdict_id: str | None = None,
    offending_player_id: str | None = None,
) -> RuleVerdict:
    """Deterministically evaluate IFAB Law 11 Offside at the exact pass release tick."""
    if attacking_dir == 0:
        raise ValueError("attacking_dir must be non-zero (+1 for +X, -1 for -X)")
    if pass_tick < 0:
        raise ValueError("pass_tick must be >= 0")
    _require_finite(ball_x, attacker_x, *defender_xs)

    dir_sign = 1 if attacking_dir > 0 else -1
    attacking_side = TeamSide.HOME if dir_sign > 0 else TeamSide.AWAY
    defending_side = TeamSide.AWAY if attacking_side == TeamSide.HOME else TeamSide.HOME
    norm_restart = (restart_type or "OPEN_PLAY").strip().upper()
    vid = verdict_id or f"verdict-law11-t{pass_tick}"

    # Sort defenders from the opponent goal line backward along the attacking axis.
    if dir_sign > 0:
        sorted_defs = sorted(defender_xs, reverse=True)
        second_last_def_x = (
            sorted_defs[1] if len(sorted_defs) >= 2 else PITCH_HALF_LENGTH
        )
        offside_line_x = max(0.0, ball_x, second_last_def_x)
        lead_m = attacker_x - offside_line_x
    else:
        sorted_defs = sorted(defender_xs)
        second_last_def_x = (
            sorted_defs[1] if len(sorted_defs) >= 2 else -PITCH_HALF_LENGTH
        )
        offside_line_x = min(0.0, ball_x, second_last_def_x)
        lead_m = offside_line_x - attacker_x

    margin_cm = round(lead_m * 100.0, 1)
    in_own_half = (attacker_x * dir_sign) <= _LEVEL_EPSILON_M
    behind_or_level_ball = ((attacker_x - ball_x) * dir_sign) <= _LEVEL_EPSILON_M
    behind_or_level_defender = (
        (attacker_x - second_last_def_x) * dir_sign
    ) <= _LEVEL_EPSILON_M

    metrics: dict[str, float | int | str | bool] = {
        "freeze_tick": int(pass_tick),
        "offside_line_x": round(offside_line_x, 3),
        "defender_line_x": round(second_last_def_x, 3),
        "second_last_defender_x": round(second_last_def_x, 3),
        "attacker_x": round(attacker_x, 3),
        "ball_x": round(ball_x, 3),
        "margin_cm": margin_cm,
        "attacking_dir": dir_sign,
        "restart_type": norm_restart,
        "active_play": bool(active_play),
        "sanction": "NONE",
    }

    no_offside_reason: str | None = None
    if norm_restart in OFFSIDE_EXEMPT_RESTARTS:
        no_offside_reason = (
            f"No offside: ball received directly from {norm_restart} restart (Law 11 exemption)."
        )
    elif in_own_half:
        no_offside_reason = (
            f"No offside: attacker at x={attacker_x:.2f}m is in own half."
        )
    elif behind_or_level_ball:
        no_offside_reason = (
            f"No offside: attacker at x={attacker_x:.2f}m is behind or level with ball (x={ball_x:.2f}m)."
        )
    elif behind_or_level_defender:
        no_offside_reason = (
            f"No offside: attacker at x={attacker_x:.2f}m is behind or level with second-last defender (x={second_last_def_x:.2f}m)."
        )
    elif not active_play:
        no_offside_reason = (
            "No offside: attacker in offside position is not interfering with active play."
        )

    if no_offside_reason is not None or lead_m <= _LEVEL_EPSILON_M:
        explanation = (
            no_offside_reason
            or "No offside: attacker is level with the offside reference line."
        )
        return RuleVerdict(
            verdict_id=vid,
            rule_code="LAW_11_OFFSIDE",
            is_infringement=False,
            outcome="NO_OFFSIDE",
            benefiting_team=None,
            offending_player_id=None,
            confidence=1.0,
            explanation=explanation,
            cited_laws=["LAW_11"],
            key_metrics=metrics,
        )

    return RuleVerdict(
        verdict_id=vid,
        rule_code="LAW_11_OFFSIDE",
        is_infringement=True,
        outcome="OFFSIDE",
        benefiting_team=defending_side,
        offending_player_id=offending_player_id,
        confidence=1.0,
        explanation=(
            f"Offside offence at freeze_tick={pass_tick}: attacker at x={attacker_x:.2f}m "
            f"is {margin_cm:.1f} cm beyond offside line x={offside_line_x:.2f}m."
        ),
        cited_laws=["LAW_11"],
        key_metrics=metrics,
    )


def evaluate_tackle_foul(
    contact_x: float,
    contact_z: float,
    defending_side: TeamSide | str,
    ball_contact_first: bool,
    impact_speed: float,
    from_behind: bool,
    is_dogso: bool = False,
    verdict_id: str | None = None,
    offending_player_id: str | None = None,
    freeze_tick: int | None = None,
) -> RuleVerdict:
    """Deterministically evaluate IFAB Law 12/13/14 tackle challenges and sanctions."""
    _require_finite(contact_x, contact_z, impact_speed)
    if impact_speed < 0.0:
        raise ValueError("impact_speed must be >= 0")

    def_side = _normalize_team(defending_side)
    att_side = TeamSide.AWAY if def_side == TeamSide.HOME else TeamSide.HOME
    in_box = is_in_penalty_area(contact_x, contact_z, def_side)
    vid = verdict_id or "verdict-law12-tackle"

    # Determine infringement under Law 12 careless / reckless / excessive criteria.
    reckless_even_with_ball = impact_speed >= 7.5 or (
        from_behind and impact_speed >= 5.5
    )
    is_foul = (not ball_contact_first) or reckless_even_with_ball

    if not is_foul:
        return RuleVerdict(
            verdict_id=vid,
            rule_code="LAW_12_TACKLE",
            is_infringement=False,
            outcome="NO_FOUL",
            benefiting_team=None,
            offending_player_id=None,
            confidence=1.0,
            explanation=(
                f"Clean challenge at ({contact_x:.2f}m, {contact_z:.2f}m): "
                "defender played the ball first with controlled impact speed."
            ),
            cited_laws=["LAW_12"],
            key_metrics=_build_tackle_metrics(
                contact_x,
                contact_z,
                in_box,
                ball_contact_first,
                impact_speed,
                from_behind,
                is_dogso,
                "NONE",
                freeze_tick=freeze_tick,
            ),
        )

    # Determine misconduct sanction (NONE | YELLOW_CARD | RED_CARD)
    excessive_force = impact_speed >= 8.5 or (from_behind and impact_speed >= 7.5)
    if is_dogso or excessive_force:
        sanction = "RED_CARD"
    elif impact_speed >= 6.0 or from_behind:
        sanction = "YELLOW_CARD"
    else:
        sanction = "NONE"

    outcome = "PENALTY_KICK" if in_box else "DIRECT_FREE_KICK"
    cited_laws = ["LAW_12", "LAW_14"] if in_box else ["LAW_12", "LAW_13"]

    reason_parts = []
    if is_dogso:
        reason_parts.append("DOGSO")
    if excessive_force:
        reason_parts.append("excessive force")
    elif sanction == "YELLOW_CARD":
        reason_parts.append("reckless challenge")
    else:
        reason_parts.append("careless challenge")

    return RuleVerdict(
        verdict_id=vid,
        rule_code="LAW_12_TACKLE",
        is_infringement=True,
        outcome=outcome,
        benefiting_team=att_side,
        offending_player_id=offending_player_id,
        confidence=1.0,
        explanation=(
            f"Foul ({', '.join(reason_parts)}) at ({contact_x:.2f}m, {contact_z:.2f}m) "
            f"{'inside' if in_box else 'outside'} defending penalty area: "
            f"{outcome} awarded to {att_side.value} (sanction: {sanction})."
        ),
        cited_laws=cited_laws,
        key_metrics=_build_tackle_metrics(
            contact_x,
            contact_z,
            in_box,
            ball_contact_first,
            impact_speed,
            from_behind,
            is_dogso,
            sanction,
            freeze_tick=freeze_tick,
        ),
    )


def evaluate_handball(
    contact_x: float,
    contact_z: float,
    defending_side: TeamSide | str,
    arm_extension_deg: float,
    unnatural_silhouette: bool,
    immediate_goal_by_attacker: bool = False,
    verdict_id: str | None = None,
    offending_player_id: str | None = None,
    stops_promising_attack: bool = False,
    freeze_tick: int | None = None,
) -> RuleVerdict:
    """Deterministically evaluate IFAB Law 12/13/14 handball offences."""
    _require_finite(contact_x, contact_z, arm_extension_deg)
    if arm_extension_deg < 0.0:
        raise ValueError("arm_extension_deg must be >= 0")

    def_side = _normalize_team(defending_side)
    att_side = TeamSide.AWAY if def_side == TeamSide.HOME else TeamSide.HOME
    in_box = is_in_penalty_area(contact_x, contact_z, def_side)
    vid = verdict_id or "verdict-law12-handball"

    if immediate_goal_by_attacker:
        # Law 12: attacker scoring immediately after accidental or deliberate hand/arm contact
        return RuleVerdict(
            verdict_id=vid,
            rule_code="LAW_12_HANDBALL",
            is_infringement=True,
            outcome="DIRECT_FREE_KICK",
            benefiting_team=def_side,
            offending_player_id=offending_player_id,
            confidence=1.0,
            explanation=(
                "Handball offence under Law 12: immediate goal scored following "
                f"attacker hand/arm contact at ({contact_x:.2f}m, {contact_z:.2f}m)."
            ),
            cited_laws=["LAW_12", "LAW_13"],
            key_metrics=_build_handball_metrics(
                contact_x,
                contact_z,
                in_box,
                arm_extension_deg,
                unnatural_silhouette,
                True,
                sanction="NONE",
                freeze_tick=freeze_tick,
            ),
        )

    is_handball_foul = unnatural_silhouette or arm_extension_deg >= 45.0
    if not is_handball_foul:
        return RuleVerdict(
            verdict_id=vid,
            rule_code="LAW_12_HANDBALL",
            is_infringement=False,
            outcome="NO_FOUL",
            benefiting_team=None,
            offending_player_id=None,
            confidence=1.0,
            explanation=(
                f"No handball infringement at ({contact_x:.2f}m, {contact_z:.2f}m): "
                f"arm position natural ({arm_extension_deg:.1f} deg)."
            ),
            cited_laws=["LAW_12"],
            key_metrics=_build_handball_metrics(
                contact_x,
                contact_z,
                in_box,
                arm_extension_deg,
                False,
                False,
                sanction="NONE",
                freeze_tick=freeze_tick,
            ),
        )

    sanction = "YELLOW_CARD" if stops_promising_attack else "NONE"
    outcome = "PENALTY_KICK" if in_box else "DIRECT_FREE_KICK"
    cited_laws = ["LAW_12", "LAW_14"] if in_box else ["LAW_12", "LAW_13"]

    return RuleVerdict(
        verdict_id=vid,
        rule_code="LAW_12_HANDBALL",
        is_infringement=True,
        outcome=outcome,
        benefiting_team=att_side,
        offending_player_id=offending_player_id,
        confidence=1.0,
        explanation=(
            f"Handball offence (unnatural silhouette, {arm_extension_deg:.1f} deg extension) "
            f"at ({contact_x:.2f}m, {contact_z:.2f}m) "
            f"{'inside' if in_box else 'outside'} defending penalty area: "
            f"{outcome} awarded to {att_side.value} (sanction: {sanction})."
        ),
        cited_laws=cited_laws,
        key_metrics=_build_handball_metrics(
            contact_x,
            contact_z,
            in_box,
            arm_extension_deg,
            unnatural_silhouette,
            False,
            sanction=sanction,
            freeze_tick=freeze_tick,
        ),
    )
