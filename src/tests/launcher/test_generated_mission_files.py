"""Generated mission files: a session file launched by itself is launched as
the mission file naavik generates from it (the project's run defaults and
the launch's own choices). The mission file is named by the session file;
a launch keeps the text it generated. A file's launches are those of its
repository."""

from __future__ import annotations

import hashlib
import json
import shutil

import pytest
import yaml

from tests.config_files.test_campaigns import _receipt, _repository
from tests.hpc.test_end_to_end import environment  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here  # noqa: F401 (fixture)
from tests.launcher.test_launch_session import batch_dir_of, code_check_on, project, run  # noqa: F401 (fixture)
from naavik.cli import main as naavik
from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.listing import launched_files, launched_mission_file, list_missions
from naavik.launcher.actions.missions import (
    generated_mission_files, mission_draft, mission_file_view)
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.config.schema import PROJECT_FILE
from naavik.launcher.errors import NotFound

SESSION = "configs/model/base.yaml"


def test_a_session_launched_by_itself_keeps_the_mission_file_it_generated(tmp_path, here, capsys):
    root = project(tmp_path)
    assert run(root, here, "--yes", "--override", "session_config.max_iterations=2") == 0
    batch_dir = batch_dir_of(capsys.readouterr().out)
    receipt = json.loads((batch_dir / "receipt.json").read_text())

    # What it ran, its own choices included: as its batch has it.
    assert receipt["generated_mission_file"] == (batch_dir / "mission.yaml").read_text()
    ran = launched_mission_file(receipt["batch_id"], receipts_dir=None)
    assert ran.generated_from == SESSION
    assert ran.generated_mission_file == receipt["generated_mission_file"]
    assert "max_iterations" in ran.generated_mission_file
    # Its file and version stay the session file's, as it was at its commit.
    assert (ran.path, ran.text) == (SESSION, (root / SESSION).read_text())

    # The mission file the session file names: as a launch of it with no choices generates it now.
    assert generated_mission_files(root, receipts_dir=None) == [SESSION]
    view = mission_file_view(root, root / SESSION)
    assert view.generated_from == SESSION and view.path == SESSION
    assert view.mission == mission_draft(root / SESSION)
    assert yaml.safe_load(view.text) == view.mission and "max_iterations" not in view.text
    assert view.sha256 == hashlib.sha256(view.text.encode()).hexdigest()
    assert view.version == receipt["mission_file_version"]


def test_a_regular_mission_file_is_shown_as_written_and_generated_from_nothing(tmp_path):
    root = project(tmp_path)
    text = "# the sweep\nname: sweep\njobs:\n  run:\n    recipes:\n      - name: base\n"
    (root / "missions").mkdir()
    (root / "missions" / "sweep.yaml").write_text(text)

    view = mission_file_view(root, root / "missions" / "sweep.yaml")

    assert (view.path, view.text, view.generated_from) == ("missions/sweep.yaml", text, None)
    assert view.mission["jobs"] == {"run": {"recipes": [{"name": "base"}]}}
    assert view.sha256 == hashlib.sha256(text.encode()).hexdigest()
    assert view.version


@pytest.mark.parametrize("name, text, says", [
    (PROJECT_FILE, None, "it is a project file"),
    ("notes.yaml", "a: 1\n", "it is none of the kinds of config file"),
    ("broken.yaml", "a: [\n", "not readable YAML"),
])
def test_a_file_that_is_neither_a_mission_file_nor_a_session_file_is_refused(tmp_path, name, text, says):
    root = project(tmp_path)
    if text is not None:
        (root / name).write_text(text)

    with pytest.raises(NotFound, match="neither a mission file nor a session file") as refused:
        mission_file_view(root, root / name)

    assert says in str(refused.value)


def test_a_file_outside_the_repository_is_refused(tmp_path):
    root = project(tmp_path / "repo")
    (tmp_path / "elsewhere.yaml").write_text("jobs: {}\n")

    with pytest.raises(NotFound, match="not inside the repository"):
        mission_file_view(root, tmp_path / "elsewhere.yaml")


def test_only_session_files_launched_by_themselves_from_the_repository_generate_mission_files(tmp_path):
    root = project(tmp_path / "repo")
    for name in ("never.yaml", "gone.yaml"):
        shutil.copy(root / SESSION, root / "configs" / "model" / name)
    (root / "configs" / "model" / "gone.yaml").unlink()
    receipts = tmp_path / "receipts"
    _receipt(receipts, "here-1", manifest=f"naavik launch --session {SESSION}", repository=str(root))
    _receipt(receipts, "gone-1", manifest="naavik launch --session configs/model/gone.yaml", repository=str(root))
    _receipt(receipts, "else-1", manifest="naavik launch --session configs/model/never.yaml",
             repository=str(tmp_path / "another"))
    _receipt(receipts, "mission-1", manifest="missions/sweep.yaml", repository=str(root))

    # Launched here, and still a session file: never.yaml was launched from another repository only.
    assert generated_mission_files(root, receipts_dir=receipts) == [SESSION]
    # A launch made before receipts kept the text: its mission file is still the generated one.
    older = launched_mission_file("here-1", receipts_dir=receipts)
    assert (older.generated_from, older.generated_mission_file) == (SESSION, None)
    assert launched_mission_file("mission-1", receipts_dir=receipts).generated_from is None


def test_a_files_launches_are_those_of_its_repository(tmp_path, capsys):
    ours, theirs = _repository(tmp_path / "ours", {}), _repository(tmp_path / "theirs", {})
    receipts = tmp_path / "receipts"
    _receipt(receipts, "ours-1", manifest="missions/m.yaml", repository=str(ours))
    _receipt(receipts, "theirs-1", manifest="missions/m.yaml", repository=str(theirs))
    _receipt(receipts, "theirs-2", manifest="missions/other.yaml", repository=str(theirs))

    counted = launched_files(receipts_dir=receipts, repository=ours)
    assert [(item.path, item.launch_count, item.newest.batch_id) for item in counted] == [("missions/m.yaml", 1, "ours-1")]
    listed = list_missions(receipts_dir=receipts, selection=HostSelection(), report=RecordingReporter(),
                           launched_file="missions/m.yaml", repository=ours).views
    assert [view.batch_id for view in listed] == ["ours-1"]
    # Not scoped: every launch here, as before.
    assert sorted(item.path for item in launched_files(receipts_dir=receipts)) == ["missions/m.yaml", "missions/other.yaml"]

    # `naavik launches --file`: the file's own repository's launches.
    assert naavik(["launches", "--json", "--receipts", str(receipts), "--file", str(ours / "missions" / "m.yaml")]) == 0
    assert [entry["batch_id"] for entry in json.loads(capsys.readouterr().out)] == ["ours-1"]
