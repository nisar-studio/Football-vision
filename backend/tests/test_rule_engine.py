import pytest

from app.rules import (
    evaluate_handball,
    evaluate_offside,
    evaluate_tackle_foul,
    get_catalog_version,
    get_law,
    is_in_penalty_area,
    list_laws,
)
from app.schemas.match_contract import RuleVerdict, TeamSide


def test_ifab_registry_loads_curated_laws() -> None:
    laws = list_laws()
    assert [law.law_id for law in laws] == [
        "LAW_9",
        "LAW_10",
        "LAW_11",
        "LAW_12",
        "LAW_13",
        "LAW_14",
    ]
    assert get_catalog_version() == "2026.1"

    law11 = get_law("LAW_11")
    assert law11 is not None
    assert law11.law_number == 11
    assert "Offside" in law11.title
    assert len(law11.key_criteria) >= 4
    assert law11.official_source_url.startswith("https://www.theifab.com/")

    # Case-insensitive lookup and unknown law handling
    assert get_law("law_14") == get_law("LAW_14")
    assert get_law("LAW_99") is None


def test_offside_by_35cm_flagged_with_exact_freeze_tick() -> None:
    verdict = evaluate_offside(
        attacking_dir=1,
        pass_tick=145,
        ball_x=20.0,
        attacker_x=32.35,
        defender_xs=[49.0, 32.0, 29.0, 25.0],
        restart_type="OPEN_PLAY",
        active_play=True,
    )
    assert isinstance(verdict, RuleVerdict)
    assert verdict.is_infringement is True
    assert verdict.outcome == "OFFSIDE"
    assert verdict.benefiting_team == TeamSide.AWAY
    assert verdict.cited_laws == ["LAW_11"]
    assert verdict.key_metrics["freeze_tick"] == 145
    assert verdict.key_metrics["offside_line_x"] == 32.0
    assert verdict.key_metrics["attacker_x"] == 32.35
    assert verdict.key_metrics["margin_cm"] == 35.0


def test_offside_away_attack_negative_x_symmetry() -> None:
    verdict = evaluate_offside(
        attacking_dir=-1,
        pass_tick=210,
        ball_x=-15.0,
        attacker_x=-30.35,
        defender_xs=[-49.0, -30.0, -24.0, -18.0],
        restart_type="OPEN_PLAY",
        active_play=True,
    )
    assert verdict.is_infringement is True
    assert verdict.outcome == "OFFSIDE"
    assert verdict.benefiting_team == TeamSide.HOME
    assert verdict.cited_laws == ["LAW_11"]
    assert verdict.key_metrics["freeze_tick"] == 210
    assert verdict.key_metrics["offside_line_x"] == -30.0
    assert verdict.key_metrics["margin_cm"] == 35.0


def test_offside_own_half_returns_no_offside() -> None:
    # Even if opponents push into attacker's half, own half is exempt under Law 11
    verdict = evaluate_offside(
        attacking_dir=1,
        pass_tick=88,
        ball_x=-12.0,
        attacker_x=-1.5,
        defender_xs=[48.0, -6.0, -8.0],
        restart_type="OPEN_PLAY",
        active_play=True,
    )
    assert verdict.is_infringement is False
    assert verdict.outcome == "NO_OFFSIDE"
    assert verdict.benefiting_team is None

    # Exactly on halfway line X = 0.0 is also NO_OFFSIDE
    halfway = evaluate_offside(
        attacking_dir=1,
        pass_tick=89,
        ball_x=-5.0,
        attacker_x=0.0,
        defender_xs=[48.0, -4.0],
        restart_type="OPEN_PLAY",
        active_play=True,
    )
    assert halfway.is_infringement is False
    assert halfway.outcome == "NO_OFFSIDE"


def test_offside_ahead_of_second_last_defender_but_behind_ball_is_onside() -> None:
    verdict = evaluate_offside(
        attacking_dir=1,
        pass_tick=312,
        ball_x=40.0,
        attacker_x=37.5,
        defender_xs=[49.0, 32.0, 28.0],
        restart_type="OPEN_PLAY",
        active_play=True,
    )
    assert verdict.is_infringement is False
    assert verdict.outcome == "NO_OFFSIDE"
    assert verdict.cited_laws == ["LAW_11"]

    # Exactly level with second-last defender is also NO_OFFSIDE
    level_def = evaluate_offside(
        attacking_dir=1,
        pass_tick=315,
        ball_x=20.0,
        attacker_x=32.0,
        defender_xs=[49.0, 32.0, 28.0],
        restart_type="OPEN_PLAY",
        active_play=True,
    )
    assert level_def.is_infringement is False
    assert level_def.outcome == "NO_OFFSIDE"


@pytest.mark.parametrize("restart", ["THROW_IN", "CORNER_KICK", "GOAL_KICK"])
def test_offside_restart_exemptions_return_no_offside(restart: str) -> None:
    verdict = evaluate_offside(
        attacking_dir=1,
        pass_tick=400,
        ball_x=25.0,
        attacker_x=47.0,
        defender_xs=[50.0, 35.0, 31.0],
        restart_type=restart,
        active_play=True,
    )
    assert verdict.is_infringement is False
    assert verdict.outcome == "NO_OFFSIDE"
    assert verdict.cited_laws == ["LAW_11"]


def test_offside_inactive_play_returns_no_offside() -> None:
    verdict = evaluate_offside(
        attacking_dir=1,
        pass_tick=510,
        ball_x=20.0,
        attacker_x=38.0,
        defender_xs=[49.0, 32.0],
        restart_type="OPEN_PLAY",
        active_play=False,
    )
    assert verdict.is_infringement is False
    assert verdict.outcome == "NO_OFFSIDE"


def test_tackle_foul_penalty_box_boundary_precision() -> None:
    # 5cm inside Away defending penalty area (X in [36.0, 52.5], |Z| <= 20.16)
    inside = evaluate_tackle_foul(
        contact_x=36.05,
        contact_z=19.5,
        defending_side=TeamSide.AWAY,
        ball_contact_first=False,
        impact_speed=4.2,
        from_behind=False,
        is_dogso=False,
    )
    assert inside.is_infringement is True
    assert inside.outcome == "PENALTY_KICK"
    assert inside.benefiting_team == TeamSide.HOME
    assert inside.cited_laws == ["LAW_12", "LAW_14"]
    assert inside.key_metrics["in_penalty_area"] is True
    assert inside.key_metrics["sanction"] == "NONE"

    # 10cm outside Away defending penalty area
    outside = evaluate_tackle_foul(
        contact_x=35.90,
        contact_z=19.5,
        defending_side=TeamSide.AWAY,
        ball_contact_first=False,
        impact_speed=4.2,
        from_behind=False,
        is_dogso=False,
    )
    assert outside.is_infringement is True
    assert outside.outcome == "DIRECT_FREE_KICK"
    assert outside.benefiting_team == TeamSide.HOME
    assert outside.cited_laws == ["LAW_12", "LAW_13"]
    assert outside.key_metrics["in_penalty_area"] is False

    # Check Home defending penalty box symmetry and Z-boundary
    assert is_in_penalty_area(-36.0, 20.16, TeamSide.HOME) is True
    assert is_in_penalty_area(-36.05, 20.20, TeamSide.HOME) is False


def test_tackle_sanctions_clean_reckless_dogso_and_excessive_force() -> None:
    clean = evaluate_tackle_foul(
        contact_x=22.0,
        contact_z=-4.0,
        defending_side=TeamSide.AWAY,
        ball_contact_first=True,
        impact_speed=4.8,
        from_behind=False,
        is_dogso=False,
    )
    assert clean.is_infringement is False
    assert clean.outcome == "NO_FOUL"
    assert clean.key_metrics["sanction"] == "NONE"
    assert clean.cited_laws == ["LAW_12"]

    reckless = evaluate_tackle_foul(
        contact_x=22.0,
        contact_z=-4.0,
        defending_side=TeamSide.AWAY,
        ball_contact_first=False,
        impact_speed=6.8,
        from_behind=False,
        is_dogso=False,
    )
    assert reckless.is_infringement is True
    assert reckless.outcome == "DIRECT_FREE_KICK"
    assert reckless.key_metrics["sanction"] == "YELLOW_CARD"

    dogso = evaluate_tackle_foul(
        contact_x=31.0,
        contact_z=2.0,
        defending_side=TeamSide.AWAY,
        ball_contact_first=False,
        impact_speed=5.6,
        from_behind=False,
        is_dogso=True,
    )
    assert dogso.is_infringement is True
    assert dogso.outcome == "DIRECT_FREE_KICK"
    assert dogso.key_metrics["sanction"] == "RED_CARD"
    assert dogso.cited_laws == ["LAW_12", "LAW_13"]

    excessive = evaluate_tackle_foul(
        contact_x=-42.0,
        contact_z=3.0,
        defending_side=TeamSide.HOME,
        ball_contact_first=True,
        impact_speed=8.2,
        from_behind=True,
        is_dogso=False,
    )
    assert excessive.is_infringement is True
    assert excessive.outcome == "PENALTY_KICK"
    assert excessive.benefiting_team == TeamSide.AWAY
    assert excessive.key_metrics["sanction"] == "RED_CARD"
    assert excessive.cited_laws == ["LAW_12", "LAW_14"]


def test_handball_natural_box_penalty_and_attacker_immediate_goal() -> None:
    natural = evaluate_handball(
        contact_x=42.0,
        contact_z=2.0,
        defending_side=TeamSide.AWAY,
        arm_extension_deg=12.0,
        unnatural_silhouette=False,
        immediate_goal_by_attacker=False,
    )
    assert natural.is_infringement is False
    assert natural.outcome == "NO_FOUL"
    assert natural.cited_laws == ["LAW_12"]

    unnatural_inside = evaluate_handball(
        contact_x=42.0,
        contact_z=2.0,
        defending_side=TeamSide.AWAY,
        arm_extension_deg=68.0,
        unnatural_silhouette=True,
        immediate_goal_by_attacker=False,
    )
    assert unnatural_inside.is_infringement is True
    assert unnatural_inside.outcome == "PENALTY_KICK"
    assert unnatural_inside.benefiting_team == TeamSide.HOME
    assert unnatural_inside.cited_laws == ["LAW_12", "LAW_14"]

    unnatural_outside = evaluate_handball(
        contact_x=-28.0,
        contact_z=-12.0,
        defending_side=TeamSide.HOME,
        arm_extension_deg=55.0,
        unnatural_silhouette=True,
        immediate_goal_by_attacker=False,
    )
    assert unnatural_outside.is_infringement is True
    assert unnatural_outside.outcome == "DIRECT_FREE_KICK"
    assert unnatural_outside.benefiting_team == TeamSide.AWAY
    assert unnatural_outside.cited_laws == ["LAW_12", "LAW_13"]

    attacker_hand = evaluate_handball(
        contact_x=49.0,
        contact_z=1.5,
        defending_side=TeamSide.AWAY,
        arm_extension_deg=15.0,
        unnatural_silhouette=False,
        immediate_goal_by_attacker=True,
    )
    assert attacker_hand.is_infringement is True
    assert attacker_hand.outcome == "DIRECT_FREE_KICK"
    assert attacker_hand.benefiting_team == TeamSide.AWAY
    assert attacker_hand.cited_laws == ["LAW_12", "LAW_13"]
