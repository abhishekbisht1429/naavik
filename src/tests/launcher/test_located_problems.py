"""A problem found in a mission, project or hosts file says what kind it is
and where it is, for a client (the bridge's editor) to mark the field; the
message text stays what the CLI always printed."""

from __future__ import annotations

import copy

import pytest

from naavik.launcher import Item, Location, PlanError, Problem, ProblemKind
from naavik.launcher.config.schema import parse_mission_file, parse_profiles, parse_project
from naavik.launcher.errors import Problems

MISSION = {
    "format_version": 1,
    "name": "sweep",
    "code": {"framework_from": "installed", "python_paths": ["."]},
    "base": {"config_file": "configs/train.yaml"},
    "jobs": {
        "probes": {
            "per_experiment": {"walltime": "01:00:00", "gpus": 1},
            "recipes": [{"name": "frozen"}],
        },
    },
}

HOSTS = {
    "default_host": "box",
    "hosts": {
        "box": {
            "connection": "local",
            "directories": {"missions": "/m", "python_environments": "/e", "datasets": "/d"},
            "scheduler": {"kind": "builtin"},
        },
    },
}


def _problems(parse, raw, *args):
    with pytest.raises(PlanError) as raised:
        parse(raw, *args)
    return raised.value


def _mission(**changes):
    raw = copy.deepcopy(MISSION)
    raw.update(changes)
    return raw


def test_an_unknown_key_is_located_at_the_key():
    raw = _mission()
    raw["jobs"]["probes"]["recipes"][0]["overides"] = []
    error = _problems(parse_mission_file, raw, "missions/sweep.yaml")

    [problem] = [p for p in error.located if p.kind is ProblemKind.UNKNOWN_KEY]
    assert problem.location.as_json() == {
        "file": "missions/sweep.yaml",
        "path": ["jobs", "probes", "recipes", 0, "overides"],
    }
    assert "unknown field 'overides'" in problem.message


def test_a_missing_key_and_an_invalid_value_say_which_they_are():
    raw = _mission(format_version=2)
    del raw["base"]["config_file"]
    error = _problems(parse_mission_file, raw, "m.yaml")
    kinds = {p.location.as_json()["path"][-1]: p.kind for p in error.located if p.location}

    assert kinds["config_file"] is ProblemKind.MISSING_KEY
    assert kinds["format_version"] is ProblemKind.INVALID_VALUE


def test_the_text_of_every_problem_is_unchanged():
    raw = _mission()
    raw["jobs"]["probes"]["per_experiment"]["walltime"] = "soon"
    error = _problems(parse_mission_file, raw, "m.yaml")

    assert error.problems == [p.message for p in error.located]
    assert "m.yaml.jobs.probes.per_experiment.walltime must be [D-]HH:MM:SS; got 'soon'" \
        in error.problems
    assert str(error.located[0].location) in error.problems[0]


def test_a_hosts_file_locates_inside_the_selected_host():
    raw = copy.deepcopy(HOSTS)
    raw["hosts"]["box"]["directories"]["missions"] = "relative"
    error = _problems(parse_profiles, raw, None, "hosts.yaml")

    [problem] = error.located
    assert problem.kind is ProblemKind.INVALID_VALUE
    assert problem.location.as_json()["path"] == ["hosts", "box", "directories", "missions"]
    # The hosts file's own way of writing it.
    assert problem.message.startswith("hosts.yaml:hosts.box.directories.missions")


def test_a_host_that_is_not_in_the_file_is_a_missing_reference():
    error = _problems(parse_profiles, copy.deepcopy(HOSTS), "gpu", "hosts.yaml")
    [problem] = error.located
    assert problem.kind is ProblemKind.MISSING_REFERENCE
    assert problem.location.as_json() == {"file": "hosts.yaml", "path": ["hosts"]}


def test_a_project_file_locates_its_problems():
    error = _problems(parse_project, {"quick_run_defaults": {"hosts": "x"}}, "naavik-project.yaml")
    [problem] = [p for p in error.located if p.kind is ProblemKind.UNKNOWN_KEY]
    assert problem.location.as_json()["path"] == ["quick_run_defaults", "hosts"]


def test_a_file_in_the_earlier_names_gets_messages_but_no_locations():
    # `groups:` is the earlier name of `jobs:`: a path in the current names
    # would point at a key the file does not have.
    raw = _mission()
    raw["groups"] = raw.pop("jobs")
    raw["groups"]["probes"]["recipes"][0]["overides"] = []
    error = _problems(parse_mission_file, raw, "m.yaml")

    assert any("unknown field 'overides'" in text for text in error.problems)
    assert all(problem.location is None for problem in error.located)


def test_problems_from_another_check_keep_their_kind_and_location():
    first = Problems()
    first.add("a must be set", kind=ProblemKind.MISSING_KEY, at=Location("f.yaml", ("a",)))
    merged = Problems()
    for problem in first:
        merged.add(problem)
    with pytest.raises(PlanError) as raised:
        merged.raise_if_any()
    assert raised.value.located == first.located


def test_a_problem_serializes_for_a_client():
    problem = Problem("x", ProblemKind.CONFLICT, Location("f.yaml", ("jobs", "a", Item(2, "r"))))
    assert problem.as_json() == {
        "message": "x", "kind": "conflict",
        "location": {"file": "f.yaml", "path": ["jobs", "a", 2]},
    }
    assert str(problem.location) == "f.yaml.jobs.a[r]"


def test_kinds_are_the_documented_closed_set():
    assert {kind.value for kind in ProblemKind} == {
        "unknown_key", "missing_key", "invalid_value", "unknown_component",
        "missing_reference", "conflict", "launch_only", "other",
    }


@pytest.mark.parametrize("bad", [
    lambda: Problem(""),
    lambda: Problem("x", "unknown_key"),
    lambda: Item(-1),
    lambda: Location("f", (3,)),
    lambda: Problems().add(Problem("x"), kind=ProblemKind.CONFLICT),
])
def test_malformed_problems_are_refused(bad):
    with pytest.raises((TypeError, ValueError)):
        bad()
