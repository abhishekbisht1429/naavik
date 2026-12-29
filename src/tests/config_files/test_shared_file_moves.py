"""Moving shared component files between their campaign and the global
components (the repository's shared-components/): where each goes, every
include rewritten, refused when a file would name one it may not, written
all or none."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from naavik.config_files.campaigns import campaign_problems, files_outside_campaigns
from naavik.config_files.graph import read_config_file_graph
from naavik.config_files.loading import load_session
from naavik.config_files.moves import FileMove, move_shared_files, plan_sharing_move
from naavik.config_files.new_files import new_campaign
from naavik.config_files.session_edit import SHARED_IN_CAMPAIGN, SHARED_IN_REPOSITORY
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.config.schema import Layout
from naavik.launcher.errors import PlanError

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"
SMALL = "campaigns/vit/sessions/small.yaml"
BIG = "campaigns/resnet/sessions/big.yaml"
WARM = "campaigns/vit/shared-components/warm.yaml"
OPTIM = "campaigns/vit/shared-components/optim.yaml"


def _files(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob("*")
            if path.is_file() and ".git" not in path.relative_to(root).parts}


@pytest.fixture
def repository(tmp_path):
    """Campaigns vit and resnet. vit's session includes its campaign's
    warm.yaml (which includes its optim.yaml), and the global data.yaml and
    timer.yaml; resnet's session includes data.yaml too."""
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    new_campaign(tmp_path, "vit")
    new_campaign(tmp_path, "resnet")
    files = {
        SMALL: ("includes: [../shared-components/warm.yaml, ../../../shared-components/data.yaml, "
                "../../../shared-components/timer.yaml]\n" + SETTINGS),
        WARM: "includes: [optim.yaml]\nwarmup: {steps: 3}\n",
        OPTIM: "optimizer: {lr: 0.1}\n",
        "shared-components/data.yaml": "data: {batch: 8}\n",
        "shared-components/timer.yaml": "timer: {every: 5}\n",
        BIG: "includes: [../../../shared-components/data.yaml]\n" + SETTINGS,
    }
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _loaded(root: Path, *sessions: str):
    return [load_session(root / session, allow_path_placeholders=True).session for session in sessions]


def _crossings(root: Path):
    return campaign_problems(read_config_file_graph(root, REPOSITORY_KINDS), Layout())


def test_shared_globally_files_go_to_the_global_components_with_their_includes_rewritten(repository):
    before, sessions = _files(repository), _loaded(repository, SMALL, BIG)

    plan = plan_sharing_move(repository, [WARM, OPTIM], SHARED_IN_REPOSITORY)

    assert plan.movable, plan.problems
    assert plan.campaign is None
    assert plan.moves == (FileMove(WARM, "shared-components/warm.yaml"), FileMove(OPTIM, "shared-components/optim.yaml"))
    # warm.yaml names optim.yaml beside it before and after: only the session's name changes.
    assert plan.rewritten == {SMALL: (("../shared-components/warm.yaml", "../../../shared-components/warm.yaml"),)}
    assert _files(repository) == before

    move_shared_files(repository, [WARM, OPTIM], SHARED_IN_REPOSITORY)

    assert not (repository / WARM).exists() and not (repository / OPTIM).exists()
    assert _loaded(repository, SMALL, BIG) == sessions
    assert _crossings(repository) == []
    assert {"shared-components/warm.yaml", "shared-components/optim.yaml"} <= set(
        files_outside_campaigns(repository).shared_components)


def test_a_global_file_only_its_campaign_uses_comes_into_it(repository):
    sessions = _loaded(repository, SMALL, BIG)

    plan = move_shared_files(repository, ["shared-components/timer.yaml"], SHARED_IN_CAMPAIGN, "vit")

    assert plan.campaign == "vit"
    assert plan.moves == (FileMove("shared-components/timer.yaml", "campaigns/vit/shared-components/timer.yaml"),)
    assert plan.rewritten == {SMALL: (("../../../shared-components/timer.yaml", "../shared-components/timer.yaml"),)}
    assert (repository / "campaigns/vit/shared-components/timer.yaml").read_text() == "timer: {every: 5}\n"
    assert _loaded(repository, SMALL, BIG) == sessions
    assert _crossings(repository) == []


def test_a_global_file_another_campaign_uses_stays_global_naming_its_users(repository):
    before = _files(repository)

    plan = plan_sharing_move(repository, ["shared-components/data.yaml"], SHARED_IN_CAMPAIGN, "vit")

    assert not plan.movable
    assert [problem.location.file for problem in plan.problems] == [BIG]
    assert "campaign resnet" in plan.problems[0].message
    with pytest.raises(PlanError, match=BIG):
        move_shared_files(repository, ["shared-components/data.yaml"], SHARED_IN_CAMPAIGN, "vit")
    assert _files(repository) == before


def test_a_file_naming_its_campaigns_file_is_shared_globally_only_with_it(repository):
    before = _files(repository)

    with pytest.raises(PlanError, match="global components only each other") as refused:
        move_shared_files(repository, [WARM], SHARED_IN_REPOSITORY)

    assert [problem.location.file for problem in refused.value.located] == [WARM]
    assert _files(repository) == before


@pytest.mark.parametrize("paths, level, campaign, refusal", [
    (["shared-components/data.yaml"], SHARED_IN_REPOSITORY, None, "global components already"),
    ([OPTIM], SHARED_IN_CAMPAIGN, "vit", "shared in the campaign vit already"),
    ([OPTIM], SHARED_IN_CAMPAIGN, "resnet", "between its campaign and the global components only"),
    ([SMALL], SHARED_IN_REPOSITORY, None, "not a shared component file"),
    (["campaigns/vit/campaign.yaml"], SHARED_IN_REPOSITORY, None, "not a shared component file"),
    (["shared-components/nothing.yaml"], SHARED_IN_REPOSITORY, None, "not a shared component file"),
    (["shared-components/timer.yaml"], SHARED_IN_CAMPAIGN, "vti", "no campaign vti"),
])
def test_what_cannot_move_between_levels_is_refused(repository, paths, level, campaign, refusal):
    before = _files(repository)

    with pytest.raises(PlanError, match=refusal):
        move_shared_files(repository, paths, level, campaign)

    assert _files(repository) == before


def test_a_level_move_never_replaces_a_file(repository):
    (repository / "shared-components/optim.yaml").write_text("kept: true\n")

    with pytest.raises(PlanError, match="exists already"):
        move_shared_files(repository, [WARM, OPTIM], SHARED_IN_REPOSITORY)

    assert (repository / "shared-components/optim.yaml").read_text() == "kept: true\n"
    assert (repository / OPTIM).exists()


@pytest.mark.parametrize("level, campaign", [
    (SHARED_IN_REPOSITORY, "vit"), (SHARED_IN_CAMPAIGN, None), ("everywhere", None),
])
def test_a_level_and_campaign_that_do_not_go_together_are_an_error(repository, level, campaign):
    with pytest.raises(ValueError):
        plan_sharing_move(repository, [OPTIM], level, campaign)


def test_a_level_move_the_caller_may_not_write_writes_nothing(repository):
    before = _files(repository)

    def may_write(file):
        if file.endswith("small.yaml"):
            raise PermissionError(file)

    with pytest.raises(PermissionError):
        move_shared_files(repository, ["shared-components/timer.yaml"], SHARED_IN_CAMPAIGN, "vit", may_write=may_write)

    assert _files(repository) == before
