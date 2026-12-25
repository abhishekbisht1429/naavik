"""Where a project keeps the launches it fetches from other hosts
(`fetch_destination`): the directory its project file names
(`fetched_directory`), else a folder of its own in naavik's data directory,
and `hpc-results` in the repository, where they went before, while that
folder is there. A folder named on a command (`--dest`, `--fetched-copy
DIR`, `--fetched DIR`) is used instead of any of them."""

from __future__ import annotations

import json
import subprocess
import warnings
from pathlib import Path

import pytest

from naavik.launcher.__main__ import main as naavik_cli
from naavik.launcher.actions.experiments import fetch_destination
from naavik.launcher.actions.settings import project_settings
from naavik.launcher.config.schema import parse_project
from naavik.launcher.errors import PlanError
from naavik.launcher.ports.targets import Target
from naavik.reporting.sources import session_roots

from tests.launcher.test_from_mission import SOURCE, hand_made_mission
from tests.reporting.test_summarize_batch import batch, receipt, receipts  # noqa: F401 (fixture)

PROJECT = "code: {framework_from: installed, python_paths: ['.']}\n"


@pytest.fixture
def data(tmp_path, monkeypatch):
    """naavik's data directory, and a home directory, of this test alone."""
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    return tmp_path / "data" / "naavik"


def repository(folder: Path, project: str | None = None) -> Path:
    folder.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    if project is not None:
        (folder / "naavik-project.yaml").write_text(PROJECT + project)
    return folder


def quietly(here: Path) -> Path:
    """Where the project in `here` keeps its fetched launches, which no warning may come with."""
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        return fetch_destination(here)


@pytest.mark.parametrize("written, where", [
    ("results/fetched", "{repository}/results/fetched"),            # from the repository's root
    ("hpc-results", "{repository}/hpc-results"),                    # where they went before, kept by name
    ("{elsewhere}/fetched", "{elsewhere}/fetched"),
    ("~/fetched", "{home}/fetched"),
])
def test_a_project_names_where_its_fetched_launches_go(tmp_path, data, written, where):
    places = {"elsewhere": tmp_path / "elsewhere", "home": tmp_path / "home"}
    root = repository(tmp_path / "work" / "project", f"fetched_directory: {written.format(**places)}\n")
    (root / "hpc-results").mkdir()                                  # the earlier folder does not decide
    (root / "src").mkdir()
    expected = Path(where.format(repository=root, **places))
    assert quietly(root) == expected and quietly(root / "src") == expected
    assert not data.exists()


def test_a_project_naming_none_keeps_them_in_a_folder_of_its_own_in_naaviks_data_directory(tmp_path, data):
    root = repository(tmp_path / "work" / "project", "")
    (root / "src").mkdir()
    own = quietly(root)
    assert own.parent == data / "fetched" and "project" in own.name
    assert quietly(root) == own and quietly(root / "src") == own       # one place for the whole repository
    # Another repository of the same name, and one without a project file, have theirs.
    other, bare = repository(tmp_path / "other" / "project", ""), repository(tmp_path / "bare")
    assert len({own, quietly(other), quietly(bare)}) == 3
    assert not own.exists() and not (root / "hpc-results").exists()     # asking where makes nothing


def test_the_earlier_folder_in_the_repository_is_used_where_it_is_and_said_once(tmp_path, data):
    root = repository(tmp_path / "project", "")
    kept = batch(root / "hpc-results", "sweep-1")
    with pytest.warns(FutureWarning) as caught:
        assert fetch_destination(root) == root / "hpc-results"
    (notice,) = [str(item.message) for item in caught]
    own = data / "fetched"
    # It says where it is, how it is kept there and how it is moved to the project's own folder.
    assert str(root / "hpc-results") in notice and "Nothing is moved" in notice
    assert f"`fetched_directory: hpc-results` in {root / 'naavik-project.yaml'}" in notice
    (moved,) = [part for part in notice.split("`") if part.startswith("mkdir -p ")]
    assert moved.startswith(f"mkdir -p {own} && mv {root / 'hpc-results'} {own}/")
    assert quietly(root) == root / "hpc-results"                        # said once
    assert (kept / "tasks").is_dir() and not own.exists()               # nothing moved, nothing made

    # Moved as it says, it is the project's folder, and nothing is said any more.
    subprocess.run(moved, shell=True, check=True)
    assert quietly(root) == Path(moved.split()[-1]) and (quietly(root) / "sweep-1" / "tasks").is_dir()


def test_with_both_folders_the_projects_own_is_used_and_the_earlier_one_said_ignored(tmp_path, data):
    root = repository(tmp_path / "project", "")
    own = quietly(root)
    own.mkdir(parents=True)
    (root / "hpc-results").mkdir()
    with pytest.warns(FutureWarning, match="is used and .*hpc-results ignored"):
        assert fetch_destination(root) == own


def test_outside_a_repository_the_folder_itself_is_the_project(tmp_path, data, monkeypatch):
    here = tmp_path / "anywhere"
    here.mkdir()
    monkeypatch.chdir(here)
    assert quietly(Path(".")).parent == data / "fetched"
    (here / "hpc-results").mkdir()
    with pytest.warns(FutureWarning, match="where they went before"):
        assert fetch_destination(Path(".")) == Path("hpc-results")


@pytest.mark.parametrize("value", [3, "", "   ", ["hpc-results"], "~someone/fetched"])
def test_a_fetched_directory_that_is_no_directory_is_a_problem_of_the_project_file(tmp_path, data, value):
    with pytest.raises(PlanError) as refused:
        parse_project({"fetched_directory": value}, "naavik-project.yaml")
    (problem,) = refused.value.located
    assert "naavik-project.yaml.fetched_directory must be a directory" in problem.message and repr(value) in problem.message
    # The project file's other readers refuse it the same way: where its fetched launches are is not guessed.
    root = repository(tmp_path / "project", f"fetched_directory: {json.dumps(value)}\n")
    with pytest.raises(PlanError, match="fetched_directory must be a directory"):
        fetch_destination(root)


def test_the_settings_show_it_as_changed_by_hand(tmp_path, data):
    root = repository(tmp_path / "project", "fetched_directory: results/fetched\n")
    (entry,) = [entry for entry in project_settings(root).entries if entry.path == "fetched_directory"]
    assert entry.value == "results/fetched" and not entry.editable
    assert "already fetched" in entry.reason and entry.example.startswith("fetched_directory: ")
    assert parse_project({"fetched_directory": "results/fetched"}, "naavik-project.yaml").fetched_directory == \
        "results/fetched"


def test_a_folder_named_on_a_command_is_read_instead_of_the_projects(tmp_path, data, receipts, monkeypatch, capsys):  # noqa: F811
    root = repository(tmp_path / "project", "fetched_directory: results/fetched\n")
    monkeypatch.chdir(root)
    receipt(receipts, "sweep-2", "/scratch/sweep-2", Target("ssh", "cluster"))
    named, given = batch(root / "results" / "fetched", "sweep-2"), batch(tmp_path / "given", "sweep-2")
    assert session_roots(missions=["sweep-2"]) == [str(named)]
    assert session_roots(missions=["sweep-2"], fetched=tmp_path / "given") == [str(given)]

    # `naavik checkpoints --fetched-copy`: the project's folder, or the one given.
    hand_made_mission(root / "results" / "fetched" / SOURCE)
    hand_made_mission(tmp_path / "given" / SOURCE)
    for arguments, copy in (([], root / "results" / "fetched"), ([str(tmp_path / "given")], tmp_path / "given")):
        assert naavik_cli(["checkpoints", SOURCE, "--fetched-copy", *arguments, "--json"]) == 0
        assert json.loads(capsys.readouterr().out)["where"] == f"from its fetched copy {copy / SOURCE}"
