"""Sessions with path placeholders (`${path:NAME}`) are read, edited and
moved as any other, the placeholders kept as written."""

from __future__ import annotations

import subprocess

import pytest

from naavik.components.isolated_project import check_sessions
from naavik.config_files import load_session
from naavik.config_files.edits import resolve, save_session_file, start_edit
from naavik.config_files.graph import SESSION, read_config_file_graph
from naavik.config_files.moves import move_into_campaign, plan_move
from naavik.config_files.new_files import new_campaign
from naavik.config_files.session_edit import (
    SHARED,
    SessionChange,
    plan_session_edit,
    save_session_edit,
    start_session_edit,
)
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.errors import ProblemKind

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin.datasets}\n")
DATA = "# kept\nflowers102:\n  root: ${path:datasets}/flowers  # each host's\n  split: train\n  transform: eval\n"


@pytest.fixture
def repository(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in {
        "configs/common/data.yaml": DATA,
        "configs/a.yaml": "includes: [common/data.yaml]\n" + SETTINGS,
        "configs/b.yaml": "includes: [common/data.yaml]\n" + SETTINGS,
    }.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def loaded(path):
    return load_session(path, allow_path_placeholders=True).session


def test_an_edit_shows_and_takes_placeholders(repository):
    path = repository / "configs/a.yaml"
    result = resolve(start_edit(path))
    assert result.problems == () and result.session["flowers102"]["root"] == "${path:datasets}/flowers"
    changed = resolve(start_edit(path, overrides=[{"path": "flowers102.root", "value": "${path:other}"}]))
    assert changed.problems == () and changed.session["flowers102"]["root"] == "${path:other}"


@pytest.mark.parametrize("value", ["${path:a b}", "${oc.env:HOME}", "${path:a}/${x}"])
def test_an_edit_bringing_in_another_interpolation_is_a_problem(repository, value):
    edit = start_edit(repository / "configs/a.yaml", overrides=[{"path": "flowers102.root", "value": value}])
    (problem,) = resolve(edit).problems
    assert problem.kind is ProblemKind.INVALID_VALUE and "interpolation" in problem.message


def test_saving_an_edit_writes_the_placeholder(repository):
    path = repository / "configs/own.yaml"
    path.write_text(SETTINGS + DATA)
    edit = start_edit(path, overrides=[{"path": "flowers102.root", "value": "${path:other}/x"}])
    target = repository / "configs/new.yaml"
    save_session_file(edit, target)
    assert loaded(target)["flowers102"]["root"] == "${path:other}/x"


def test_a_shared_change_beside_a_placeholder_keeps_it_and_checks_every_session(repository):
    def check(sessions):        # in its own process, where importing the datasets registers them
        return check_sessions(repository, sessions)

    edit = start_session_edit(repository / "configs/a.yaml").with_changes([
        SessionChange({"path": "flowers102.split", "value": "val"}, SHARED)])
    plan = plan_session_edit(edit, root=repository, check_sessions=check)
    assert plan.checks == {str(repository / f"configs/{name}.yaml"): () for name in ("a", "b")}
    save_session_edit(edit, root=repository, check_sessions=check)
    assert (repository / "configs/common/data.yaml").read_text() == DATA.replace("train", "val")


def test_the_graph_and_a_move_take_sessions_with_placeholders(repository):
    graph = read_config_file_graph(repository, REPOSITORY_KINDS)
    (a,) = [item for item in graph.files if item.path == "configs/a.yaml"]
    assert a.kind == SESSION and a.session_type == "training"
    before = loaded(repository / "configs/a.yaml")
    new_campaign(repository, "flowers")
    moved = ["configs/a.yaml", "configs/b.yaml", "configs/common/data.yaml"]
    plan = plan_move(repository, moved, "flowers")
    assert plan.movable, plan.problems
    move_into_campaign(repository, moved, "flowers")
    target = next(move.destination for move in plan.moves if move.source == "configs/a.yaml")
    assert loaded(repository / target) == before
