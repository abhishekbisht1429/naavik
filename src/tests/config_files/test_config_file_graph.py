"""The repository's config files as one graph: what each file is, the paths
files name, and what a change of one file changes."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from naavik.config_files.edits import session_files
from naavik.config_files.graph import (
    FRAGMENT,
    INCLUDES,
    INSTALLS,
    MISSING,
    MISSION,
    OTHER,
    PROJECT,
    REQUIREMENTS,
    RUNS,
    SESSION,
    USES_PROJECT,
    read_config_file_graph,
)
from naavik.launcher.actions.missions import mission_files
from naavik.launcher.config.config_file_kinds import REPOSITORY_KINDS
from naavik.launcher.config.schema import parse_mission_file
from naavik.launcher.errors import Item, ProblemKind


@pytest.fixture
def repository(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    return tmp_path


def write(root: Path, path: str, content) -> None:
    target = root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content if isinstance(content, str) else yaml.safe_dump(content, sort_keys=False))


def graph_of(root, kinds=REPOSITORY_KINDS):
    return read_config_file_graph(root, kinds)


def kinds_of(graph) -> dict[str, str]:
    return {item.path: item.kind for item in graph.files}


def problems_of(graph) -> list[tuple[ProblemKind, str]]:
    return [(problem.kind, problem.message) for problem in graph.problems]


# -- what a file is --------------------------------------------------------------------------


def test_a_file_with_its_own_session_config_is_a_session_even_when_included(repository):
    write(repository, "configs/base.yaml", {"session_config": {"rng_seed": 0}})
    write(repository, "configs/a.yaml", {"includes": ["base.yaml"], "model": {"width": 2}})
    write(repository, "earlier.yaml", {"sessions": [{"session_config": {"rng_seed": 1}}]})

    assert kinds_of(graph_of(repository)) == {
        "configs/a.yaml": SESSION, "configs/base.yaml": SESSION, "earlier.yaml": SESSION}


def test_a_file_another_includes_is_a_fragment(repository):
    write(repository, "a.yaml", {"includes": ["common/model.yaml"], "session_config": {}})
    write(repository, "common/model.yaml", {"includes": ["optimizer.yaml"], "model": {}})
    write(repository, "common/optimizer.yaml", {"optimizer": {"lr": 1}})
    write(repository, "common/empty.yaml", "")
    write(repository, "b.yaml", {"includes": ["common/empty.yaml"], "session_config": {}})

    graph = graph_of(repository)

    assert kinds_of(graph) == {"a.yaml": SESSION, "b.yaml": SESSION, "common/empty.yaml": FRAGMENT,
                               "common/model.yaml": FRAGMENT, "common/optimizer.yaml": FRAGMENT}
    assert graph.file("common/empty.yaml").problem is None


def test_the_top_of_a_chain_of_includes_is_a_session_when_its_merge_has_a_session_config(repository):
    write(repository, "common/base.yaml", {"session_config": {"rng_seed": 0}})
    write(repository, "common/model.yaml", {"model": {}})
    write(repository, "top.yaml", {"includes": ["common/base.yaml"]})
    write(repository, "unused.yaml", {"includes": ["common/model.yaml"]})
    write(repository, "broken.yaml", {"includes": ["nowhere.yaml"]})

    graph = graph_of(repository)

    assert graph.file("top.yaml").kind == SESSION and graph.file("top.yaml").problem is None
    assert graph.file("unused.yaml").kind == OTHER
    broken = graph.file("broken.yaml")
    assert broken.kind == SESSION and "nowhere.yaml" in broken.problem and broken.session_type is None


def test_a_file_nothing_recognizes_or_names_is_other_and_one_that_does_not_read_says_why(repository):
    write(repository, "ci.yaml", {"on": "push"})
    write(repository, "list.yaml", "- 1\n")
    write(repository, "broken.yaml", "key: [unclosed\n")

    graph = graph_of(repository)

    assert kinds_of(graph) == {"broken.yaml": OTHER, "ci.yaml": OTHER, "list.yaml": OTHER}
    assert "not readable YAML" in graph.file("broken.yaml").problem
    assert graph.file("ci.yaml").problem is None


def test_a_session_says_its_type_training_when_it_names_none(repository):
    write(repository, "train.yaml", {"session_config": {}})
    write(repository, "analyse.yaml", {"session_type": "analysis", "session_config": {}})
    write(repository, "bad.yaml", {"session_type": "  ", "session_config": {}})

    graph = graph_of(repository)

    assert graph.file("train.yaml").session_type == "training"
    assert graph.file("analyse.yaml").session_type == "analysis"
    assert graph.file("bad.yaml").session_type is None and "session_type" in graph.file("bad.yaml").problem


def test_mission_project_and_requirements_files_are_kinds_of_their_own(repository):
    write(repository, "configs/train.yaml", {"session_config": {}})
    write(repository, "missions/sweep.yml", {"name": "sweep", "project_file": "naavik-project.yaml",
                                             "base": {"config_file": "configs/train.yaml"}, "jobs": {}})
    write(repository, "naavik-project.yaml", {"python_packages": {"requirements_file": "env/requirements.txt"}})
    write(repository, "env/requirements.txt", "torch==2.0\n")

    assert kinds_of(graph_of(repository)) == {
        "configs/train.yaml": SESSION, "env/requirements.txt": REQUIREMENTS,
        "missions/sweep.yml": MISSION, "naavik-project.yaml": PROJECT}


def test_a_mission_says_the_session_types_it_runs(repository):
    write(repository, "configs/train.yaml", {"session_config": {}})
    write(repository, "configs/probe.yaml", {"session_type": "analysis", "session_config": {}})
    write(repository, "configs/broken.yaml", {"includes": ["nowhere.yaml"]})
    mission = lambda base, *recipes: {"name": "m", "base": {"config_file": base},
                                      "jobs": {"j": {"recipes": [{"name": f"r{index}", "config_file": recipe}
                                                                 for index, recipe in enumerate(recipes)]}}}
    write(repository, "missions/sweep.yaml", mission("configs/train.yaml"))
    write(repository, "missions/analysis/probe.yaml", mission("configs/probe.yaml"))
    write(repository, "missions/mixed.yaml", mission("configs/train.yaml", "configs/probe.yaml"))
    write(repository, "missions/broken.yaml", mission("configs/train.yaml", "configs/broken.yaml"))
    write(repository, "missions/none.yaml", {"name": "none", "jobs": {}})

    graph = graph_of(repository)

    assert {path: graph.file(path).runs_session_types for path in (
        "missions/sweep.yaml", "missions/analysis/probe.yaml", "missions/mixed.yaml", "missions/broken.yaml",
        "missions/none.yaml")} == {
        "missions/sweep.yaml": ("training",), "missions/analysis/probe.yaml": ("analysis",),
        "missions/mixed.yaml": ("analysis", "training"),
        # One that does not load as a session, or none run: not known.
        "missions/broken.yaml": None, "missions/none.yaml": None}
    # Only missions say it.
    assert graph.file("configs/train.yaml").runs_session_types is None


def test_without_the_launchers_kinds_missions_and_the_project_file_are_other(repository):
    write(repository, "mission.yaml", {"jobs": {}})
    write(repository, "naavik-project.yaml", {"code": {}})

    assert kinds_of(graph_of(repository, kinds=())) == {"mission.yaml": OTHER, "naavik-project.yaml": OTHER}


def test_a_file_named_as_a_project_file_is_one_wherever_it_is(repository):
    write(repository, "mission.yaml", {"project_file": "projects/vision.yaml", "jobs": {}})
    write(repository, "projects/vision.yaml", {"code": {}})

    assert graph_of(repository).file("projects/vision.yaml").kind == PROJECT


def test_a_named_file_is_read_even_when_ignored_and_a_missing_one_is_a_node(repository):
    write(repository, ".gitignore", "generated/\n")
    write(repository, "generated/model.yaml", {"model": {}})
    write(repository, "generated/alone.yaml", {"session_config": {}})
    write(repository, "a.yaml", {"includes": ["generated/model.yaml", "nowhere.yaml"], "session_config": {}})

    graph = graph_of(repository)

    assert kinds_of(graph) == {"a.yaml": SESSION, "generated/model.yaml": FRAGMENT, "nowhere.yaml": MISSING}
    assert graph.file("nowhere.yaml").problem == "no such file (named by a.yaml)"


def test_a_file_says_when_it_was_last_changed_and_a_missing_one_does_not(repository):
    import os
    from datetime import datetime, timezone

    write(repository, "a.yaml", {"includes": ["nowhere.yaml"], "session_config": {}})
    os.utime(repository / "a.yaml", (1_700_000_000, 1_700_000_000))

    graph = graph_of(repository)

    assert datetime.fromisoformat(graph.file("a.yaml").modified) == datetime.fromtimestamp(1_700_000_000, timezone.utc)
    assert graph.file("nowhere.yaml").modified is None


# -- references ------------------------------------------------------------------------------


def test_each_reference_says_where_its_source_writes_it(repository):
    write(repository, "configs/a.yaml", {"includes": ["common/m.yaml"], "session_config": {}})
    write(repository, "configs/b.yaml", {"session_config": {}})
    write(repository, "configs/c.yaml", {"session_config": {}})
    write(repository, "configs/common/m.yaml", {"model": {}})
    write(repository, "earlier.yaml", {"sessions": [{"includes": ["configs/common/m.yaml"], "session_config": {}}]})
    write(repository, "mission.yaml", {
        "base": {"config_file": "configs/a.yaml"},
        "project_file": "naavik-project.yaml",
        "python_packages": {"requirements_file": "requirements.txt"},
        "jobs": {"j": {"recipes": [{"name": "one", "config_file": "configs/b.yaml"},
                                   {"name": "two", "config_files": ["configs/b.yaml", "configs/c.yaml"]}]}},
    })
    write(repository, "naavik-project.yaml", {"python_packages": {"requirements_file": "requirements.txt"}})
    write(repository, "requirements.txt", "")

    graph = graph_of(repository)
    edges = lambda path: [(r.relation, r.target, r.at) for r in graph.uses(path)]  # noqa: E731

    assert edges("configs/a.yaml") == [(INCLUDES, "configs/common/m.yaml", ("includes", 0))]
    assert edges("earlier.yaml") == [(INCLUDES, "configs/common/m.yaml", ("sessions", 0, "includes", 0))]
    assert edges("mission.yaml") == [
        (RUNS, "configs/a.yaml", ("base", "config_file")),
        (RUNS, "configs/b.yaml", ("jobs", "j", "recipes", 0, "config_file")),
        (RUNS, "configs/b.yaml", ("jobs", "j", "recipes", 1, "config_files", 0)),
        (RUNS, "configs/c.yaml", ("jobs", "j", "recipes", 1, "config_files", 1)),
        (USES_PROJECT, "naavik-project.yaml", ("project_file",)),
        (INSTALLS, "requirements.txt", ("python_packages", "requirements_file")),
    ]
    assert edges("naavik-project.yaml") == [(INSTALLS, "requirements.txt", ("python_packages", "requirements_file"))]
    assert {r.source for r in graph.used_by("configs/common/m.yaml")} == {"configs/a.yaml", "earlier.yaml"}
    assert graph.problems == ()


def test_a_mission_written_with_earlier_names_names_the_same_files_without_places(repository):
    write(repository, "configs/a.yaml", {"session_config": {}})
    write(repository, "configs/b.yaml", {"session_config": {}})
    write(repository, "naavik-project.yaml", {})
    write(repository, "mission.yaml", {"project": "naavik-project.yaml",
                                       "training": {"config_file": "configs/a.yaml"},
                                       "groups": {"g": {"experiments": [{"name": "e", "config_file": "configs/b.yaml"}]}}})

    graph = graph_of(repository)

    assert [(r.relation, r.target, r.at) for r in graph.uses("mission.yaml")] == [
        (RUNS, "configs/a.yaml", None), (RUNS, "configs/b.yaml", None), (USES_PROJECT, "naavik-project.yaml", None)]


def test_the_sessions_a_mission_runs_are_those_its_compiler_reads(repository):
    """The graph reads a mission's paths itself (a mission with problems
    still names its files); it reads every path the mission file parser
    does."""
    mission = {
        "format_version": 1, "name": "sweep",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "python_packages": {"requirements_file": "requirements.txt"},
        "base": {"config_file": "configs/base.yaml"},
        "jobs": {"probes": {"per_experiment": {"gpus": 1}, "recipes": [
            {"name": "own", "config_file": "configs/own.yaml"},
            {"name": "axis", "config_files": ["configs/x.yaml", "configs/y.yaml"]}]}},
    }
    write(repository, "mission.yaml", mission)
    parsed = parse_mission_file(mission, "mission.yaml")
    read_by_parser = {parsed.training_config, parsed.requirements} | {
        path for group in parsed.groups for experiment in group.experiments
        for path in (experiment.config, *experiment.configs) if path}

    named = {reference.target for reference in graph_of(repository).uses("mission.yaml")}

    assert named == read_by_parser


# -- problems --------------------------------------------------------------------------------


def test_a_named_file_that_is_not_there_is_a_problem_where_it_is_named(repository):
    write(repository, "mission.yaml", {"base": {"config_file": "configs/gone.yaml"}, "jobs": {}})

    (problem,) = graph_of(repository).problems

    assert problem.kind is ProblemKind.MISSING_REFERENCE
    assert problem.location.file == "mission.yaml" and problem.location.path == ("base", "config_file")


def test_a_mission_running_a_file_that_is_not_a_session_is_a_problem(repository):
    write(repository, "a.yaml", {"includes": ["model.yaml"], "session_config": {}})
    write(repository, "model.yaml", {"model": {}})
    write(repository, "mission.yaml", {"jobs": {"j": {"recipes": [{"name": "r", "config_file": "model.yaml"}]}}})

    graph = graph_of(repository)

    assert graph.file("model.yaml").kind == FRAGMENT
    (problem,) = graph.problems
    assert problem.kind is ProblemKind.INVALID_VALUE and "which is a fragment, not a session" in problem.message
    assert problem.location.path == ("jobs", "j", "recipes", Item(0), "config_file")


def test_an_include_leaving_the_repository_is_a_problem_and_no_reference(repository):
    write(repository, "a.yaml", {"includes": ["../outside.yaml", "/etc/absolute.yaml"], "session_config": {}})

    graph = graph_of(repository)

    assert graph.uses("a.yaml") == []
    assert [problem.kind for problem in graph.problems] == [ProblemKind.INVALID_VALUE] * 2
    assert [problem.location.path for problem in graph.problems] == [("includes", Item(0)), ("includes", Item(1))]


def test_a_file_read_as_two_kinds_is_taken_as_the_first_and_said(repository):
    write(repository, "both.yaml", {"session_config": {}, "jobs": {}})

    graph = graph_of(repository)

    assert graph.file("both.yaml").kind == SESSION
    assert problems_of(graph) == [(ProblemKind.CONFLICT, "both.yaml reads as a session and as a mission; "
                                                         "it is taken as a session")]


def test_a_file_named_as_two_kinds_is_taken_as_the_first_and_said(repository):
    write(repository, "a.yaml", {"includes": ["shared.yaml"], "session_config": {}})
    write(repository, "shared.yaml", {"code": {}})
    write(repository, "mission.yaml", {"project_file": "shared.yaml", "jobs": {}})

    graph = graph_of(repository)

    assert graph.file("shared.yaml").kind == FRAGMENT
    assert (ProblemKind.CONFLICT, "shared.yaml is named as a fragment and as a project; "
                                  "it is taken as a fragment") in problems_of(graph)


def test_includes_forming_a_cycle_are_said_once(repository):
    write(repository, "a.yaml", {"includes": ["b.yaml"]})
    write(repository, "b.yaml", {"includes": ["c.yaml"]})
    write(repository, "c.yaml", {"includes": ["a.yaml"]})
    write(repository, "d.yaml", {"includes": ["a.yaml"], "session_config": {}})

    graph = graph_of(repository)

    assert [m for kind, m in problems_of(graph) if kind is ProblemKind.CONFLICT] == [
        "includes form a cycle: a.yaml -> b.yaml -> c.yaml -> a.yaml"]
    assert "cycle" in graph.file("d.yaml").problem


def test_an_included_file_that_is_not_a_mapping_or_not_yaml_is_a_fragment_with_a_problem(repository):
    write(repository, "a.yaml", {"includes": ["list.yaml", "notes.txt"], "session_config": {}})
    write(repository, "list.yaml", "- 1\n")
    write(repository, "notes.txt", "hello\n")

    graph = graph_of(repository)

    assert graph.file("list.yaml").problem == "a fragment must be a mapping, not a list"
    assert graph.file("notes.txt").kind == FRAGMENT
    assert graph.file("notes.txt").problem == "a fragment must be a .yaml / .yml file"


def test_a_file_the_reader_cannot_read_is_other_with_its_reason(repository):
    from naavik.config_files import ConfigFileError, LocalFiles

    class Refusing(LocalFiles):
        def read(self, path):
            if path.endswith("secret.yaml"):
                raise ConfigFileError(f"{path}: cannot be read (permission denied)")
            return super().read(path)

    write(repository, "secret.yaml", {"session_config": {}})

    graph = read_config_file_graph(repository, REPOSITORY_KINDS, reader=Refusing())

    assert graph.file("secret.yaml").kind == OTHER
    assert "permission denied" in graph.file("secret.yaml").problem


def test_includes_that_are_not_a_list_name_nothing_and_the_session_says_why(repository):
    write(repository, "a.yaml", {"includes": "model.yaml", "session_config": {}})
    write(repository, "model.yaml", {"model": {}})

    graph = graph_of(repository)

    assert graph.uses("a.yaml") == [] and graph.file("model.yaml").kind == OTHER
    assert "must be a list of file paths" in graph.file("a.yaml").problem


def test_what_a_mission_or_project_file_writes_in_the_wrong_shape_names_nothing(repository):
    write(repository, "mission.yaml", {"jobs": {"j": {"recipes": ["not a recipe", {"name": "r"}]},
                                                "k": "not a job"}, "base": "not a mapping"})
    write(repository, "naavik-project.yaml", "- 1\n")

    graph = graph_of(repository)

    assert graph.uses("mission.yaml") == [] and graph.uses("naavik-project.yaml") == []
    assert kinds_of(graph) == {"mission.yaml": MISSION, "naavik-project.yaml": PROJECT}


# -- what a change changes -------------------------------------------------------------------


def test_a_change_of_a_file_changes_every_file_naming_it_transitively(repository):
    write(repository, "common/base.yaml", {"session_config": {}})
    write(repository, "common/model.yaml", {"includes": ["base.yaml"], "model": {}})
    write(repository, "a.yaml", {"includes": ["common/model.yaml"]})
    write(repository, "b.yaml", {"includes": ["common/base.yaml"]})
    write(repository, "alone.yaml", {"session_config": {}})
    write(repository, "mission.yaml", {"base": {"config_file": "a.yaml"}, "jobs": {}})
    write(repository, "loop1.yaml", {"includes": ["loop2.yaml"]})
    write(repository, "loop2.yaml", {"includes": ["loop1.yaml"]})

    graph = graph_of(repository)

    assert [item.path for item in graph.affected_by("common/base.yaml")] == [
        "a.yaml", "b.yaml", "common/model.yaml", "mission.yaml"]
    assert graph.affected_by("alone.yaml") == []
    assert [item.path for item in graph.affected_by("loop1.yaml")] == ["loop2.yaml"]


# -- the lists of session and mission files --------------------------------------------------


def test_the_session_files_leave_fragments_out_and_say_their_type(repository):
    write(repository, "configs/a.yaml", {"includes": ["common/model.yaml"], "session_type": "analysis",
                                         "session_config": {}})
    write(repository, "configs/common/model.yaml", {"includes": ["optimizer.yaml"], "model": {}})
    write(repository, "configs/common/optimizer.yaml", {"optimizer": {}})
    write(repository, "mission.yaml", {"base": {"config_file": "configs/a.yaml"}, "jobs": {}})

    assert [(item.path, item.problem, item.session_type) for item in session_files(repository)] == [
        ("configs/a.yaml", None, "analysis")]
    assert mission_files(repository) == ["mission.yaml"]
