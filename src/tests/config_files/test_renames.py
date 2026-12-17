"""Renaming a session, mission or shared component file: a new name in its
folder, every file naming it rewritten, the sessions loading as before,
written all or none and recorded so that it can be undone."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files import versions
from naavik.config_files.loading import load_session
from naavik.config_files.moves import FileMove, plan_rename, rename_file
from naavik.config_files.versions import History, HistoryUnavailable
from naavik.launcher.errors import PlanError

SETTINGS = "session_config: {rng_seed: 0, sessions_dir: runs, components_package: p, max_iterations: 1}\n"


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _mission(*sessions: str, name: str | None = None) -> str:
    named = f"name: {name}\n" if name else ""
    return named + f"jobs:\n  main:\n    recipes:\n      - config_files: [{', '.join(sessions)}]\n"


def _files(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob("*")
            if path.is_file() and ".git" not in path.relative_to(root).parts}


@pytest.fixture
def repository(tmp_path):
    """Sessions including a shared component file, and missions running them."""
    return _repository(tmp_path, {
        "configs/vit/small.yaml": "includes: [../../shared-components/data.yaml]\n# kept\n" + SETTINGS,
        "configs/large.yaml": "includes: [../shared-components/data.yaml]\n" + SETTINGS,
        "shared-components/data.yaml": "data: {batch: 8}\n",
        "missions/sweep.yaml": _mission("configs/vit/small.yaml", name="sweep"),
        "missions/grid.yaml": _mission("configs/vit/small.yaml", "configs/large.yaml", name="the-grid"),
        "notes/readme.yaml": "just: notes\n",
    })


def _loaded(root: Path, path: str):
    return load_session(root / path, allow_path_placeholders=True).session


def test_a_rename_says_what_it_rewrites_and_writes_nothing(repository):
    before = _files(repository)

    plan = plan_rename(repository, "configs/vit/small.yaml", "tiny")

    assert plan.movable, plan.problems
    assert plan.moves == (FileMove("configs/vit/small.yaml", "configs/vit/tiny.yaml"),)
    assert plan.rewritten == {
        "missions/sweep.yaml": (("configs/vit/small.yaml", "configs/vit/tiny.yaml"),),
        "missions/grid.yaml": (("configs/vit/small.yaml", "configs/vit/tiny.yaml"),),
    }
    assert plan.mission_names == {}
    assert _files(repository) == before


def test_a_renamed_session_loads_as_before_and_the_rename_can_be_undone_and_redone(repository):
    session = _loaded(repository, "configs/vit/small.yaml")
    before = _files(repository)
    history = History("canvas")

    rename_file(repository, "configs/vit/small.yaml", "tiny", history=history)

    assert not (repository / "configs/vit/small.yaml").exists()
    assert _loaded(repository, "configs/vit/tiny.yaml") == session
    assert "# kept" in (repository / "configs/vit/tiny.yaml").read_text()
    assert yaml.safe_load((repository / "missions/sweep.yaml").read_text())["jobs"]["main"]["recipes"][0][
        "config_files"] == ["configs/vit/tiny.yaml"]
    assert history.version is not None and history.version.summary == "renamed configs/vit/small.yaml -> configs/vit/tiny.yaml"

    versions.undo(repository, versions.SESSION_CONFIGS, "configs/vit/tiny.yaml")
    assert _files(repository) == before
    versions.redo(repository, versions.SESSION_CONFIGS, "configs/vit/small.yaml")
    assert not (repository / "configs/vit/small.yaml").exists()
    assert _loaded(repository, "configs/vit/tiny.yaml") == session


def test_a_renamed_shared_component_file_is_renamed_in_every_session_including_it(repository):
    small, large = _loaded(repository, "configs/vit/small.yaml"), _loaded(repository, "configs/large.yaml")

    plan = rename_file(repository, "shared-components/data.yaml", "dataset.yml", history=History("canvas"))

    assert plan.moves == (FileMove("shared-components/data.yaml", "shared-components/dataset.yml"),)
    assert yaml.safe_load((repository / "configs/large.yaml").read_text())["includes"] == [
        "../shared-components/dataset.yml"]
    assert _loaded(repository, "configs/vit/small.yaml") == small
    assert _loaded(repository, "configs/large.yaml") == large


@pytest.mark.parametrize("path, name, says", [
    ("configs/vit/small.yaml", "small", "is named small.yaml already"),
    ("configs/vit/small.yaml", "../large", "is not a file name"),
    ("configs/vit/small.yaml", "vit/small2", "is not a file name"),
    ("configs/vit/small.yaml", "", "is not a file name"),
    ("configs/vit/small.yaml", ".hidden", "is not a file name"),
    ("configs/vit/small.yaml", " tiny", "is not a file name"),
    ("missions/sweep.yaml", "grid", "exists already"),
    ("notes/readme.yaml", "about", "only session, mission and shared component files are renamed"),
    ("configs/none.yaml", "some", "only session, mission and shared component files are renamed"),
])
def test_a_rename_is_refused_with_why_and_writes_nothing(repository, path, name, says):
    before = _files(repository)

    plan = plan_rename(repository, path, name)

    assert not plan.movable and says in " ".join(problem.message for problem in plan.problems)
    with pytest.raises(PlanError):
        rename_file(repository, path, name, history=History("canvas"))
    assert _files(repository) == before


@pytest.mark.parametrize("history", [None, History("canvas", record=False)])
def test_a_rename_that_cannot_be_recorded_is_refused_and_writes_nothing(repository, history):
    before = _files(repository)

    with pytest.raises(HistoryUnavailable):
        rename_file(repository, "configs/vit/small.yaml", "tiny", history=history)

    assert _files(repository) == before


def test_a_mission_name_follows_its_file_name_when_they_were_the_same(repository):
    plan = rename_file(repository, "missions/sweep.yaml", "sweep-wide", history=History("editor"))

    assert plan.mission_names == {"missions/sweep-wide.yaml": ("sweep", "sweep-wide")}
    assert yaml.safe_load((repository / "missions/sweep-wide.yaml").read_text())["name"] == "sweep-wide"
    # Recorded in the mission files' history, where the mission's own versions are.
    assert versions.history(repository, versions.MISSION_FILES, file="missions/sweep-wide.yaml")[0].summary == (
        "renamed missions/sweep.yaml -> missions/sweep-wide.yaml")


@pytest.mark.parametrize("path, name, kept", [
    ("missions/grid.yaml", "grid-two", "the-grid"),         # named otherwise: kept
    ("missions/sweep.yaml", "sweep two", "sweep"),          # not a mission's name: kept
])
def test_a_mission_name_is_kept_otherwise(repository, path, name, kept):
    plan = rename_file(repository, path, name, history=History("editor"))

    assert plan.mission_names == {}
    assert yaml.safe_load((repository / plan.moves[0].destination).read_text())["name"] == kept
