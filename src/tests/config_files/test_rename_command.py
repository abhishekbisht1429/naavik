"""`naavik campaigns rename`: the plan printed first, then the file renamed
and recorded (its launches follow it)."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.cli import main as naavik

MISSION = "name: sweep\njobs:\n  j:\n    recipes:\n      - config_file: configs/a.yaml\n"
SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"


@pytest.fixture
def repository(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    root = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "naavik-project.yaml").write_text("layout: {}\n")
    for name, text in {"configs/a.yaml": SETTINGS, "missions/sweep.yaml": MISSION}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def _run(capsys, root: Path, *argv: str) -> tuple[int, str, str]:
    code = naavik(["campaigns", *argv, "--repository", str(root)])
    out, err = capsys.readouterr()
    return code, out, err


def test_a_rename_is_printed_first_and_written_without_dry_run(repository, capsys):
    code, out, _ = _run(capsys, repository, "rename", str(repository / "missions/sweep.yaml"), "grid", "--dry-run")
    assert code == 0 and "missions/sweep.yaml -> missions/grid.yaml" in out and "name: sweep -> grid" in out
    assert "nothing was written" in out and (repository / "missions/sweep.yaml").exists()

    code, out, _ = _run(capsys, repository, "rename", str(repository / "configs/a.yaml"), "b")
    assert code == 0 and "renamed configs/a.yaml" in out
    assert not (repository / "configs/a.yaml").exists() and (repository / "configs/b.yaml").exists()
    assert yaml.safe_load((repository / "missions/sweep.yaml").read_text())["jobs"]["j"]["recipes"][0][
        "config_file"] == "configs/b.yaml"


def test_a_rename_that_cannot_be_made_says_why_and_writes_nothing(repository, capsys):
    code, _, err = _run(capsys, repository, "rename", str(repository / "configs/a.yaml"), "x/y")

    assert code == 2 and "is not a file name" in err
    assert (repository / "configs/a.yaml").exists()
