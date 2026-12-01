"""Moving files that are in no campaign into one: where each goes, every
reference rewritten, refused when the result would break what a
campaign's files may name, written all or none."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files.campaigns import campaign_problems, read_campaigns
from naavik.config_files.graph import read_config_file_graph
from naavik.config_files.loading import load_session
from naavik.config_files.moves import FileMove, move_into_campaign, plan_move
from naavik.config_files.new_files import new_campaign
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.config.schema import Layout
from naavik.launcher.errors import PlanError

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _mission(*sessions: str) -> str:
    return f"jobs:\n  main:\n    recipes:\n      - config_files: [{', '.join(sessions)}]\n"


def _files(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob("*")
            if path.is_file() and ".git" not in path.relative_to(root).parts}


@pytest.fixture
def earlier(tmp_path):
    """A repository as made before campaigns: a session including a
    fragment and the repository's shared components, and a mission."""
    return _repository(tmp_path, {
        "configs/vit/small.yaml": ("includes: [../common/optimizer.yaml, ../../shared-components/data.yaml]\n"
                                   "# kept\n" + SETTINGS),
        "configs/common/optimizer.yaml": "optimizer: {lr: 0.1}\n",
        "shared-components/data.yaml": "data: {batch: 8}\n",
        "missions/sweep.yaml": "# the sweep\n" + _mission("configs/vit/small.yaml"),
    })


MOVED = ["configs/vit/small.yaml", "configs/common/optimizer.yaml", "missions/sweep.yaml"]


def test_a_move_says_where_each_file_goes_and_writes_nothing(earlier):
    new_campaign(earlier, "vit")
    before = _files(earlier)

    plan = plan_move(earlier, MOVED, "vit")

    assert plan.movable, plan.problems
    assert plan.moves == (
        FileMove("configs/vit/small.yaml", "campaigns/vit/sessions/vit/small.yaml"),
        FileMove("configs/common/optimizer.yaml", "campaigns/vit/shared-components/common/optimizer.yaml"),
        FileMove("missions/sweep.yaml", "campaigns/vit/missions/sweep.yaml"),
    )
    assert plan.rewritten == {
        "campaigns/vit/sessions/vit/small.yaml": (
            ("../common/optimizer.yaml", "../../shared-components/common/optimizer.yaml"),
            ("../../shared-components/data.yaml", "../../../../shared-components/data.yaml")),
        "campaigns/vit/missions/sweep.yaml": (
            ("configs/vit/small.yaml", "campaigns/vit/sessions/vit/small.yaml"),),
    }
    assert _files(earlier) == before


def test_moved_files_keep_what_they_make_and_their_comments(earlier):
    new_campaign(earlier, "vit")
    session_before = load_session(earlier / "configs/vit/small.yaml").session

    move_into_campaign(earlier, MOVED, "vit")

    assert not any((earlier / path).exists() for path in MOVED)
    assert load_session(earlier / "campaigns/vit/sessions/vit/small.yaml").session == session_before
    assert "# kept" in (earlier / "campaigns/vit/sessions/vit/small.yaml").read_text()
    mission = earlier / "campaigns/vit/missions/sweep.yaml"
    assert mission.read_text().startswith("# the sweep\n")
    assert yaml.safe_load(mission.read_text())["jobs"]["main"]["recipes"][0]["config_files"] == [
        "campaigns/vit/sessions/vit/small.yaml"]
    assert campaign_problems(read_config_file_graph(earlier, REPOSITORY_KINDS), Layout()) == []


def test_a_file_naming_a_moved_one_from_outside_the_move_makes_it_refused(earlier):
    new_campaign(earlier, "vit")
    before = _files(earlier)

    # The mission stays outside campaigns: it may not run a campaign's session.
    plan = plan_move(earlier, MOVED[:2], "vit")

    assert not plan.movable
    assert any("missions/sweep.yaml" in problem.message for problem in plan.problems)
    with pytest.raises(PlanError):
        move_into_campaign(earlier, MOVED[:2], "vit")
    assert _files(earlier) == before


def test_a_moved_file_naming_one_left_outside_makes_it_refused(earlier):
    new_campaign(earlier, "vit")

    plan = plan_move(earlier, ["configs/vit/small.yaml", "missions/sweep.yaml"], "vit")

    assert [problem.location.file for problem in plan.problems] == ["configs/vit/small.yaml"]
    assert "configs/common/optimizer.yaml" in plan.problems[0].message


def test_a_fragment_another_session_outside_includes_cannot_move(earlier):
    new_campaign(earlier, "vit")
    (earlier / "configs/other.yaml").write_text("includes: [common/optimizer.yaml]\n" + SETTINGS)

    plan = plan_move(earlier, MOVED, "vit")

    assert [problem.location.file for problem in plan.problems] == ["configs/other.yaml"]


def test_files_move_into_the_default_campaign_which_is_made(earlier):
    move_into_campaign(earlier, MOVED, "scratch")

    assert [campaign.name for campaign in read_campaigns(earlier, Layout())] == ["scratch"]
    assert (earlier / "campaigns/scratch/sessions/vit/small.yaml").exists()


@pytest.mark.parametrize("paths, campaign, refusal", [
    (MOVED, "vti", "no campaign vti"),
    (["naavik-project.yaml"], "vit", "only sessions, missions and fragments"),
    (["shared-components/data.yaml"], "vit", "shared by every campaign"),
    (["configs/nothing.yaml"], "vit", "not a config file"),
    (["campaigns/vit/campaign.yaml"], "vit", "in the campaign vit already"),
])
def test_what_cannot_move_is_refused(earlier, paths, campaign, refusal):
    new_campaign(earlier, "vit")
    (earlier / "naavik-project.yaml").write_text("layout: {}\n")
    before = _files(earlier)

    with pytest.raises(PlanError, match=refusal):
        move_into_campaign(earlier, paths, campaign)

    assert _files(earlier) == before


def test_a_move_never_replaces_a_file(earlier):
    new_campaign(earlier, "vit")
    (earlier / "campaigns/vit/missions").mkdir(parents=True)
    (earlier / "campaigns/vit/missions/sweep.yaml").write_text("kept: true\n")

    with pytest.raises(PlanError, match="exists already"):
        move_into_campaign(earlier, MOVED, "vit")

    assert (earlier / "campaigns/vit/missions/sweep.yaml").read_text() == "kept: true\n"


def test_a_move_the_caller_may_not_write_writes_nothing(earlier):
    new_campaign(earlier, "vit")
    before = _files(earlier)
    asked = []

    def may_write(file):
        asked.append(file)
        if file.endswith("sweep.yaml") and "campaigns" in file:
            raise PermissionError(file)

    with pytest.raises(PermissionError):
        move_into_campaign(earlier, MOVED, "vit", may_write=may_write)

    assert _files(earlier) == before
    assert not (earlier / "campaigns/vit/sessions").exists()
