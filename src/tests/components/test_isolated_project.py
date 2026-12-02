"""Questions whose answers need a repository's code, answered in a separate
process (a project's code never imported here): the execution graph a
session config would build, and what each of some sessions' checks says."""

import subprocess
import sys
import textwrap

import pytest

from naavik.components.execution_graph import ExecutionGraph
from naavik.components.isolated_project import (
    ProjectCodeError,
    ProjectCodeTimeout,
    check_component,
    check_sessions,
    plan_execution_graph,
)
from naavik.launcher.errors import PlanError
from naavik.session import check_session_config
from naavik.session import plan_execution_graph as plan_here

PACKAGE = "isolated_project_probe"
STEPS = '''
from dataclasses import dataclass

from naavik.components import Step, step


@dataclass
class Key:
    key: str = "value"


@step("probe_produce")
class Produce(Step):
    config_schema = Key

    def context_writes(self):
        return {self._cfg.key: self._cfg.key}

    def run(self, session):
        return 1


@step("probe_consume")
class Consume(Step):
    config_schema = Key

    def context_reads(self):
        return {"value": self._cfg.key}

    def run(self, session, value):
        pass
'''


@pytest.fixture
def repository(tmp_path):
    folder = tmp_path / "repo"
    (folder / PACKAGE).mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    return folder


def write(repository, text):
    (repository / PACKAGE / "__init__.py").write_text(textwrap.dedent(text))


def config(package=PACKAGE, **components):
    return {"session_config": {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 3,
                               "device": "cpu", "components_package": package}, **components}


def test_the_graph_planned_elsewhere_is_the_graph_planned_from_its_code(repository):
    write(repository, STEPS)
    session = config(probe_consume={"key": "total"}, probe_produce={"key": "total"})

    graph = plan_execution_graph(repository, session)

    assert graph.planned and [call.node for call in graph.steps] == ["probe_produce", "probe_consume"]
    assert [(key.name, key.key) for key in graph.node("probe_consume").reads] == [("value", "total")]
    assert PACKAGE not in sys.modules          # its code ran in the other process only
    assert plan_execution_graph(repository, session) is graph     # kept while the code is unchanged


def test_the_graph_crosses_as_data_unchanged():
    namespace: dict = {}
    exec(textwrap.dedent(STEPS), namespace)     # registers the probe steps here
    graph = plan_here(config("naavik.components.builtin", probe_consume={"key": "total"},
                             probe_produce={"key": "total"}, role_bindings={"probe": "probe_produce"}))
    assert graph.dataflow and graph.edges and graph.role_bindings

    assert ExecutionGraph.from_json(graph.as_json()) == graph


def test_a_config_the_session_refuses_is_refused_with_why(repository):
    write(repository, STEPS)

    with pytest.raises(PlanError, match="no step or hook writes"):
        plan_execution_graph(repository, config(probe_consume={"key": "elsewhere"}))
    with pytest.raises(PlanError, match="not planned"):
        plan_execution_graph(repository, config(import_components={"model": {"checkpoint": "x.pt"}}))


@pytest.mark.parametrize("text, timeout, error, message", [
    ("import no_such_module_anywhere\n", 60, ProjectCodeError, "cannot import"),
    ("import time\ntime.sleep(30)\n", 1, ProjectCodeTimeout, "took over 1 s"),
])
def test_code_that_cannot_be_imported_says_so(repository, text, timeout, error, message):
    write(repository, text)

    with pytest.raises(error, match=message):
        plan_execution_graph(repository, config(), timeout=timeout)


def test_each_sessions_check_is_what_it_says_here(repository):
    write(repository, STEPS)
    sessions = {"good": config(probe_produce={}),
                "bad": config(probe_produce={"no_such_key": 1}),
                "builtin": config("naavik.components.builtin")}

    checks = check_sessions(repository, sessions)

    assert checks["good"] == () and checks["builtin"] == tuple(check_session_config(sessions["builtin"]).problems)
    assert len(checks["bad"]) == 1 and "no_such_key" in checks["bad"][0]


def test_a_check_whose_process_fails_says_so(repository):
    write(repository, "import os\nos._exit(3)\n")

    with pytest.raises(ProjectCodeError, match="the sessions' check's process failed"):
        check_sessions(repository, {"one": config()})


def test_a_components_values_are_checked_by_its_own_code(repository):
    write(repository, STEPS)

    assert check_component(repository, "probe_produce", {"key": "x"}, components_package=PACKAGE) == ()
    [refused] = check_component(repository, "probe_produce", {"other": 1}, components_package=PACKAGE)
    assert "other" in refused
    [unknown] = check_component(repository, "probe_nothing", {}, components_package=PACKAGE)
    assert "no component 'probe_nothing'" in unknown


UNTYPED = '''

@step("probe_untyped")
class Untyped(Step):
    """No config_schema: handed its config as given."""

    def run(self, session):
        pass
'''


def test_a_component_without_a_schema_accepts_any_values(repository):
    write(repository, STEPS + UNTYPED)

    assert check_component(repository, "probe_untyped", {"anything": {"nested": [1, 2]}, "more": None},
                           components_package=PACKAGE) == ()
