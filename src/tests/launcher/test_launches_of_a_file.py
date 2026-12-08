"""A launch records the version of the file it was launched from, and `naavik
missions --file` lists one mission file's launches."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
import yaml

from tests.hpc.test_end_to_end import environment, session  # noqa: F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, repo  # noqa: F401
from naavik.cli import main as naavik_cli


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True).stdout.strip()


def test_a_launch_records_the_version_of_its_mission_file(tmp_path, here, capsys):
    root = repo(tmp_path, session(), [1])

    _, receipt = launch(root, here, capsys)

    assert receipt["manifest"] == "batch.yaml"
    assert receipt["mission_file_version"] == git(root, "rev-parse", "HEAD:batch.yaml")


def test_a_launch_of_an_edited_uncommitted_file_records_the_edit(tmp_path, here, capsys):
    targets = yaml.safe_load(here.read_text())
    targets["profiles"]["cluster"]["worktree"] = "snapshot"
    here.write_text(yaml.safe_dump(targets))
    root = repo(tmp_path, session(), [1])
    mission = root / "batch.yaml"
    mission.write_text(mission.read_text() + "description: edited, not committed\n")
    committed = git(root, "rev-parse", "HEAD:batch.yaml")

    _, receipt = launch(root, here, capsys)

    assert receipt["mission_file_version"] == git(root, "hash-object", "batch.yaml") != committed


@pytest.fixture
def receipts(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    from naavik.launcher.services.receipt import default_receipts_dir

    folder = Path(default_receipts_dir())
    folder.mkdir(parents=True)
    return folder


@pytest.fixture
def repository(tmp_path):
    root = tmp_path / "repo"
    (root / "campaigns" / "vit" / "missions").mkdir(parents=True)
    git(tmp_path, "init", "-q", str(root))
    return root


def write_receipt(folder: Path, launch: str, repository: Path, manifest: str) -> None:
    (folder / f"{launch}.json").write_text(json.dumps({
        "batch_id": launch, "batch_dir": f"/scratch/{launch}", "status": "submitted", "staged": True,
        "nodes": {}, "profile": "cluster", "created": "2026-12-01T09:00:00+00:00", "task_count": 1,
        "ssh_host": "cluster", "repository": str(repository), "manifest": manifest}))


def listed(capsys, *arguments: str) -> list[str]:
    assert naavik_cli(["missions", "--json", *arguments]) == 0
    return [entry["batch_id"] for entry in json.loads(capsys.readouterr().out)]


def test_missions_file_lists_the_launches_of_that_file(receipts, repository, monkeypatch, capsys):
    write_receipt(receipts, "sweep", repository, "campaigns/vit/missions/sweep.yaml")
    write_receipt(receipts, "other", repository, "campaigns/vit/missions/other.yaml")
    (repository / "campaigns/vit/missions/sweep.yaml").write_text("name: sweep\n")

    # The path as the shell has it: from the working directory, or absolute.
    monkeypatch.chdir(repository / "campaigns" / "vit")
    assert listed(capsys, "--file", "missions/sweep.yaml") == ["sweep"]
    assert listed(capsys, "--file", str(repository / "campaigns/vit/missions/other.yaml")) == ["other"]


def test_missions_file_lists_the_launches_of_a_file_that_is_gone(receipts, repository, monkeypatch, capsys):
    write_receipt(receipts, "sweep", repository, "campaigns/vit/missions/sweep.yaml")

    monkeypatch.chdir(repository)
    assert listed(capsys, "--file", "campaigns/vit/missions/sweep.yaml") == ["sweep"]


def test_missions_file_outside_a_repository_is_refused(receipts, tmp_path, capsys):
    outside = tmp_path / "not-a-repo"
    outside.mkdir()

    assert naavik_cli(["missions", "--file", str(outside / "sweep.yaml")]) != 0
    assert "not inside a Git repository" in capsys.readouterr().err
