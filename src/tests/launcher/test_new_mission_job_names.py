"""A new mission file starts with one job named `job_0`; the mission a
session file launched by itself makes keeps its job `run`, by which its
experiments are addressed (`run/<recipe>/000`), so a launch of it names
them as the earlier ones did."""

from __future__ import annotations

import yaml

from tests.config_files.test_campaign_commands import _run, repository  # noqa: F401 (fixture)
from tests.launcher.test_launch_session import project
from naavik.launcher.actions.missions import (
    FIRST_JOB, analysis_after_draft, analysis_draft, mission_draft, mission_file_view)

SESSION = "configs/model/base.yaml"
MISSION = "sweep-20261217T210030Z-d34e3858f47f"


def jobs_of(mission: dict) -> list[str]:
    return list(mission["jobs"])


def test_a_new_mission_files_job_is_job_0_and_a_generated_missions_stays_run(tmp_path):
    root = project(tmp_path)

    generated, new = mission_draft(root / SESSION), mission_draft(root / SESSION, job_name=FIRST_JOB)

    assert FIRST_JOB == "job_0"
    assert (jobs_of(generated), jobs_of(new)) == (["run"], ["job_0"])
    assert new["jobs"]["job_0"] == generated["jobs"]["run"]       # the same job, only named
    assert {key: value for key, value in new.items() if key != "jobs"} == {
        key: value for key, value in generated.items() if key != "jobs"}
    # The mission file a session launched by itself is shown as: its job `run`.
    assert jobs_of(mission_file_view(root, root / SESSION).mission) == ["run"]


def test_an_analysis_drafted_as_a_new_mission_file_has_its_job_job_0(tmp_path):
    root = project(tmp_path)

    assert jobs_of(analysis_after_draft(root / SESSION, MISSION)) == ["job_0"]
    assert jobs_of(analysis_draft(root / SESSION, MISSION, {"run/base/000": [2]})) == ["job_0"]


def test_naavik_new_mission_writes_a_file_whose_job_is_job_0(repository, capsys):
    _run(capsys, repository, "new", "vit")
    assert _run(capsys, repository, "new-session", "small", "--campaign", "vit", "--components-package", "my_project",
                "--epochs", "3", "--seed", "1", "--sessions-dir", "runs")[0] == 0
    session = repository / "campaigns/vit/sessions/small.yaml"

    code, _, err = _run(capsys, repository, "new-mission", "sweep", "--campaign", "vit", "--session", str(session))

    assert code == 0, err
    assert jobs_of(yaml.safe_load((repository / "campaigns/vit/missions/sweep.yaml").read_text())) == ["job_0"]
