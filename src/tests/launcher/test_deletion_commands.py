"""`naavik delete` and `naavik deletions`: the plan printed first, the
deletion made only when confirmed, listed, shown and restored."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from naavik.cli import main as naavik

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"
MISSION = "jobs:\n  main:\n    recipes:\n      - config_file: configs/small.yaml\n"
SWEEP_1 = "sweep-20261217T000001Z-000000000001"


@pytest.fixture
def repository(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    for name, text in {"configs/small.yaml": SETTINGS, "missions/sweep.yaml": MISSION}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    from naavik.launcher.services.receipt import default_receipts_dir

    receipts = Path(default_receipts_dir())
    receipts.mkdir(parents=True)
    (receipts / f"{SWEEP_1}.json").write_text(json.dumps({
        "batch_id": SWEEP_1, "batch_dir": "/runs/x", "status": "submitted", "nodes": {},
        "created": "2026-12-01T09:00:00+00:00", "manifest": "missions/sweep.yaml", "repository": str(root)}))
    monkeypatch.chdir(root)
    return root


def _run(capsys, *argv: str) -> tuple[int, str, str]:
    code = naavik(list(argv))
    out, err = capsys.readouterr()
    return code, out, err


def test_a_file_is_deleted_with_its_launches_once_confirmed_and_restored(repository, capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin.isatty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda question: "n")
    code, out, _ = _run(capsys, "delete", "missions/sweep.yaml")
    assert code == 0 and f"launch  {SWEEP_1}" in out and "nothing was deleted" in out
    assert (repository / "missions/sweep.yaml").exists()

    code, out, _ = _run(capsys, "delete", "missions/sweep.yaml", "--yes")
    assert code == 0 and "deleted as " in out and not (repository / "missions/sweep.yaml").exists()
    deletion = out.split("deleted as ")[1].split(":")[0]

    code, out, _ = _run(capsys, "deletions", "list", "--json")
    listed = json.loads(out)
    assert [(item["id"], item["gone"]) for item in listed] == [(deletion, True)]
    code, out, _ = _run(capsys, "deletions", "show", deletion)
    assert "file    missions/sweep.yaml" in out and f"launch  {SWEEP_1}" in out
    code, out, _ = _run(capsys, "deletions", "restore", deletion, "--yes")
    assert code == 0 and (repository / "missions/sweep.yaml").read_text() == MISSION
    code, out, _ = _run(capsys, "deletions", "list")
    assert f"{deletion}" in out and "back" in out


def test_what_cannot_be_deleted_or_restored_says_why(repository, capsys):
    code, _, err = _run(capsys, "delete", "configs/small.yaml", "--yes")
    assert code == 2 and "missions/sweep.yaml runs configs/small.yaml" in err
    code, _, err = _run(capsys, "delete", "missions/sweep.yaml")
    assert code == 2 and "add --yes" in err
    code, out, _ = _run(capsys, "deletions", "list")
    assert out.strip() == "no deletions"
    code, _, err = _run(capsys, "deletions", "show", "nope")
    assert code == 2 and "there is no deletion nope" in err
    code, out, _ = _run(capsys, "delete", "--campaign", "nowhere", "--yes")
    assert code == 2


def test_a_restore_onto_a_file_is_refused(repository, capsys):
    code, out, _ = _run(capsys, "delete", "missions/sweep.yaml", "--yes")
    deletion = out.split("deleted as ")[1].split(":")[0]
    (repository / "missions").mkdir()
    (repository / "missions/sweep.yaml").write_text("jobs: {}\n")
    code, _, err = _run(capsys, "deletions", "restore", deletion, "--yes")
    assert code == 2 and "is a file again" in err
