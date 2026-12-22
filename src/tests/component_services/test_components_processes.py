"""Components processes: the questions about a repository's components are
answered by one process per components package, kept running while the
code is the same, so a question after the first imports nothing again; and
packages never see each other's components. Each holds whether a process
is forked from the base process or started by itself (where it cannot
fork)."""

from __future__ import annotations

import os
import signal
import subprocess
import textwrap
import time

import pytest

from naavik.component_services import close_all, services_for
from naavik.components.isolated_project import (
    CatalogError,
    ProjectCodeError,
    ProjectCodeTimeout,
    check_component,
    check_sessions,
    plan_execution_graph,
    read_catalog,
)


@pytest.fixture(params=["forked", "started"])
def repository(request, tmp_path, monkeypatch):
    close_all()
    monkeypatch.setattr("naavik.component_services.processes.FORKS", request.param == "forked")
    folder = tmp_path / "repo"
    folder.mkdir()
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    yield folder
    close_all()


def package(repository, name, *components, imported_at=None, extra=""):
    """A components package registering a step per name in `components`;
    each import of it appends the importing process's id to `imported_at`."""
    steps = "".join(textwrap.dedent(f'''
        @step("{component}")
        class Step_{component}(Step):
            config_schema = Key

            def run(self, session):
                pass
        ''') for component in components)
    record = (f"with open({str(imported_at)!r}, 'a') as _log:\n    _log.write(f'{{os.getpid()}}\\n')\n"
              if imported_at else "")
    (repository / name).mkdir(exist_ok=True)
    (repository / name / "__init__.py").write_text(
        "import os\nfrom dataclasses import dataclass\nfrom naavik.components import Step, step\n\n"
        "@dataclass\nclass Key:\n    key: str = 'value'\n" + steps + record + extra)


def session(package_name, **components):
    return {"session_config": {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 1,
                               "device": "cpu", "components_package": package_name}, **components}


def importers(path) -> list[int]:
    return [int(line) for line in path.read_text().split()] if path.exists() else []


def running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A process that ended but was not yet waited for is not running either.
    with open(f"/proc/{pid}/stat") as status:
        return status.read().split(") ")[-1][0] != "Z"


def test_the_questions_about_a_package_are_answered_by_one_process(repository, tmp_path):
    imported = tmp_path / "imported"
    package(repository, "pkg", "one", "two", imported_at=imported)

    first = plan_execution_graph(repository, session("pkg", one={}))
    second = plan_execution_graph(repository, session("pkg", one={}, two={"key": "x"}))
    checks = check_sessions(repository, {"a": session("pkg", one={}), "b": session("pkg", one={"no": 1})})
    assert check_component(repository, "two", {"key": "y"}, components_package="pkg") == ()
    catalog = read_catalog(repository, components_package="pkg")

    assert [call.node for call in first.steps] == ["one"]
    assert sorted(call.node for call in second.steps) == ["one", "two"]
    assert checks["a"] == () and "no" in checks["b"][0]
    assert {"one", "two"} <= {entry.name for entry in catalog.components}
    assert len(importers(imported)) == 1               # imported once, for every question
    assert importers(imported)[0] != os.getpid()       # and not here


def test_packages_never_see_each_others_components(repository):
    package(repository, "first", "only_first")
    package(repository, "second", "only_second")

    names = {name: {entry.name for entry in read_catalog(repository, components_package=name).components}
             for name in ("first", "second", "first")}
    assert "only_first" in names["first"] and "only_second" not in names["first"]
    assert "only_second" in names["second"] and "only_first" not in names["second"]
    assert check_component(repository, "only_second", {}, components_package="first") == (
        "no component 'only_second' is registered for training sessions",)


def test_sessions_naming_different_packages_are_each_checked_with_their_own(repository):
    package(repository, "first", "only_first")
    package(repository, "second", "only_second")
    sessions = {"b": session("second", only_first={}), "a": session("first", only_first={}),
                "c": session("second", only_second={})}

    checks = check_sessions(repository, sessions)

    assert set(checks) == {"a", "b", "c"}
    assert checks["a"] == () and checks["c"] == ()
    assert len(checks["b"]) == 1 and "only_first" in checks["b"][0]


def test_a_change_to_the_code_is_answered_by_a_new_process(repository, tmp_path):
    imported = tmp_path / "imported"
    package(repository, "pkg", "one", imported_at=imported)
    assert "two" not in {entry.name for entry in read_catalog(repository, components_package="pkg").components}

    package(repository, "pkg", "one", "two", imported_at=imported)

    assert "two" in {entry.name for entry in read_catalog(repository, components_package="pkg").components}
    first, second = importers(imported)
    assert first != second and not running(first)      # the old one ended


def test_a_package_that_cannot_be_imported_is_tried_again_in_a_new_process(repository, tmp_path):
    imported = tmp_path / "imported"
    package(repository, "pkg", "one", imported_at=imported, extra="import no_such_module_anywhere\n")
    with pytest.raises(CatalogError, match="cannot import the components package pkg"):
        read_catalog(repository, components_package="pkg")
    with pytest.raises(CatalogError, match="cannot import"):
        read_catalog(repository, components_package="pkg", session_type="analysis")

    package(repository, "pkg", "one", imported_at=imported)
    assert "one" in {entry.name for entry in read_catalog(repository, components_package="pkg").components}
    assert len(set(importers(imported))) == 3          # each failure's process ended


def test_a_process_past_its_time_is_ended_and_the_next_question_answered(repository, tmp_path):
    imported = tmp_path / "imported"
    package(repository, "pkg", "one", imported_at=imported,
            extra="import time, os\nif os.path.exists('slow'):\n    time.sleep(30)\n")
    (repository / "slow").write_text("")
    started = time.monotonic()
    with pytest.raises(ProjectCodeTimeout, match="took over 1 s"):
        plan_execution_graph(repository, session("pkg", one={}), timeout=1)
    assert time.monotonic() - started < 10

    (repository / "slow").unlink()
    assert [call.node for call in plan_execution_graph(repository, session("pkg", one={})).steps] == ["one"]
    first, second = importers(imported)
    assert not running(first)


def test_a_process_that_ended_is_started_again(repository, tmp_path):
    imported = tmp_path / "imported"
    package(repository, "pkg", "one", "two", imported_at=imported)
    plan_execution_graph(repository, session("pkg", one={}))
    [first] = importers(imported)
    os.kill(first, signal.SIGKILL)

    assert sorted(call.node for call in plan_execution_graph(
        repository, session("pkg", one={}, two={})).steps) == ["one", "two"]
    assert len(importers(imported)) == 2


def test_a_process_ending_while_it_answers_says_so(repository):
    package(repository, "pkg", "one", extra="import os\nos._exit(3)\n")

    with pytest.raises(ProjectCodeError, match="the execution graph's process failed: exit status 3"):
        plan_execution_graph(repository, session("pkg", one={}))


def test_what_the_code_prints_does_not_change_the_answers(repository):
    package(repository, "pkg", "one", extra="print('{\"answer\": \"not this\"}')\nprint('x' * 200_000)\n")

    for keys in ({"key": "a"}, {"key": "b"}):
        assert [call.node for call in plan_execution_graph(repository, session("pkg", one=keys)).steps] == ["one"]


def test_closing_ends_every_process(repository, tmp_path):
    imported = tmp_path / "imported"
    package(repository, "first", "one", imported_at=imported)
    package(repository, "second", "two", imported_at=imported)
    read_catalog(repository, components_package="first")
    read_catalog(repository, components_package="second")
    pids = importers(imported)
    assert len(pids) == 2 and all(running(pid) for pid in pids)

    services_for(repository).close()

    assert not any(running(pid) for pid in pids)
