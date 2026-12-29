"""Generated mission files over the API: a session file launched by itself is
listed, and shown, as the mission file generated from it (`generated_from`);
a launch of it says the text it generated; a file that is neither a mission
file nor a session file is not shown as one; a file's launches are those of
this repository."""

import pytest
import yaml

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_mission_file_versions import commit, listed, receipts, write_receipt  # noqa: E402,F401
from tests.hpc.test_end_to_end import session  # noqa: E402
from naavik.launcher.actions.missions import SESSION_LAUNCH_LABEL  # noqa: E402
from naavik.launcher.config.schema import PROJECT_FILE  # noqa: E402

SESSION = "configs/model/base.yaml"
REGULAR = "missions/sweep.yaml"
SWEEP = "# the sweep\nname: sweep\njobs:\n  run:\n    recipes:\n      - name: base\n"
PROJECT = {"code": {"framework": "dependency", "paths": ["."]},
           "run_defaults": {"resources": {"walltime": "00:10:00", "cpus": 2, "memory": "4G"}}}


@pytest.fixture
def repository(bridge_repository):
    commit(bridge_repository, PROJECT_FILE, yaml.safe_dump(PROJECT))
    commit(bridge_repository, REGULAR, SWEEP)
    commit(bridge_repository, SESSION, yaml.safe_dump({"sessions": [session()]}))
    return bridge_repository


def test_a_session_file_launched_by_itself_is_listed_and_shown_as_its_generated_mission_file(
        api, repository, receipts, tmp_path):
    generated = "name: base\njobs:\n  run:\n    per_experiment: {gpus: 1}\n"
    sha = commit(repository, "notes.txt", "launched\n")
    write_receipt(receipts, "base-1", repository, manifest=SESSION_LAUNCH_LABEL + SESSION, sha=sha,
                  generated_mission_file=generated)
    write_receipt(receipts, "elsewhere-1", tmp_path / "another", manifest=SESSION_LAUNCH_LABEL + "configs/model/other.yaml")

    files = api.get("/api/v1/mission-files").json()
    assert files == {"items": [REGULAR], "generated_mission_files": [SESSION]}

    shown = api.get(f"/api/v1/mission-files/{SESSION}").json()
    assert shown["path"] == shown["generated_from"] == SESSION
    assert shown["mission"]["base"] == {"config_file": SESSION}
    assert yaml.safe_load(shown["text"]) == shown["mission"]
    assert shown["version"] == listed(api)["base-1"]["mission_file_version"]

    ran = api.get("/api/v1/missions/base-1/mission-file").json()
    assert (ran["generated_from"], ran["generated_mission_file"]) == (SESSION, generated)
    assert ran["path"] == SESSION and ran["text"] == (repository / SESSION).read_text()


def test_a_regular_mission_file_is_shown_as_written_and_generated_from_nothing(api, repository):
    shown = api.get(f"/api/v1/mission-files/{REGULAR}").json()

    assert (shown["path"], shown["text"], shown["generated_from"]) == (REGULAR, SWEEP, None)
    assert shown["mission"]["jobs"] == {"run": {"recipes": [{"name": "base"}]}}


# (Saving over a session file is refused: test_bridge_mission_files.py.)
@pytest.mark.parametrize("path, text", [("notes.yaml", "a: 1\n"), ("broken.yaml", "jobs: [\n")])
def test_a_file_that_is_neither_kind_is_not_shown_as_a_mission_file(api, repository, path, text):
    (repository / path).write_text(text)

    answer = api.get(f"/api/v1/mission-files/{path}")

    assert answer.status_code == 404
    assert "neither a mission file nor a session file" in answer.text


def test_a_files_launches_are_this_repositorys(api, repository, receipts, tmp_path):
    write_receipt(receipts, "ours-1", repository, manifest=REGULAR)
    write_receipt(receipts, "theirs-1", tmp_path / "another", manifest=REGULAR)

    counted = api.get("/api/v1/launched-files").json()["items"]
    assert [(item["path"], item["launch_count"], item["newest"]["mission"]) for item in counted] == [(REGULAR, 1, "ours-1")]
    assert sorted(listed(api, launched_file=REGULAR)) == ["ours-1"]
    # Not asked for one file: every launch made from here, as before.
    assert sorted(listed(api)) == ["ours-1", "theirs-1"]
