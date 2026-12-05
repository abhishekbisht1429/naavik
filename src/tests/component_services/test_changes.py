"""What counts as a change: a components process is replaced only when a
file it imported from the repository (or a folder holding one) changed;
session YAML, logs and data replace nothing, even committed."""

from __future__ import annotations

import os
import subprocess
import textwrap

import pytest

from naavik.component_services import close_all
from naavik.components.isolated_project import plan_execution_graph, read_catalog


@pytest.fixture(params=["forked", "started"])
def repository(request, tmp_path, monkeypatch):
    close_all()
    monkeypatch.setattr("naavik.component_services.processes.FORKS", request.param == "forked")
    folder = tmp_path / "repo"
    (folder / "pkg").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    yield folder
    close_all()


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(textwrap.dedent(text))


def commit(repository):
    subprocess.run(["git", "add", "-A"], cwd=repository, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"],
                   cwd=repository, check=True)


def step_module(name, record):
    return f'''
        import os
        from naavik.components import Step, step

        with open({str(record)!r}, "a") as _log:
            _log.write(f"{{os.getpid()}}\\n")

        @step("{name}")
        class Only(Step):
            def run(self, session):
                pass
        '''


def session(**components):
    return {"session_config": {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 1,
                               "device": "cpu", "components_package": "pkg"}, **components}


def names(repository) -> set[str]:
    return {entry.name for entry in read_catalog(repository, components_package="pkg").components}


def processes(record) -> set[int]:
    return set(map(int, record.read_text().split()))


def test_session_yaml_logs_and_data_replace_no_process(repository, tmp_path):
    record = tmp_path / "imports"
    write(repository / "pkg" / "__init__.py", step_module("one", record))
    commit(repository)
    plan_execution_graph(repository, session(one={}))

    write(repository / "configs" / "session.yaml", "session_config: {}\n")
    write(repository / "data" / "table.csv", "a,b\n1,2\n")
    write(repository / "runs" / "log.txt", "a log\n")
    commit(repository)
    write(repository / "runs" / "log.txt", "a longer log\n")

    assert [call.node for call in plan_execution_graph(repository, session(one={})).steps] == ["one"]
    assert "one" in names(repository)
    assert len(processes(record)) == 1


def test_a_module_the_package_imported_changing_is_answered_by_a_new_process(repository, tmp_path):
    record = tmp_path / "imports"
    write(repository / "pkg" / "__init__.py", "from pkg.helpers import *\n")
    write(repository / "pkg" / "helpers.py", step_module("one", record))
    assert "one" in names(repository)

    write(repository / "pkg" / "helpers.py", step_module("two", record))

    assert "two" in names(repository) and "one" not in names(repository)
    assert len(processes(record)) == 2


def test_a_module_added_to_the_package_is_seen(repository, tmp_path):
    record = tmp_path / "imports"
    write(repository / "pkg" / "__init__.py", step_module("one", record))
    assert "added" not in names(repository)

    write(repository / "pkg" / "added.py", step_module("added", record))

    assert {"one", "added"} <= names(repository)


def test_a_module_the_package_did_not_import_replaces_nothing(repository, tmp_path):
    record = tmp_path / "imports"
    write(repository / "pkg" / "__init__.py", step_module("one", record))
    write(repository / "scripts" / "train.py", "print('a script')\n")
    assert "one" in names(repository)

    write(repository / "scripts" / "train.py", "print('another script')\n")

    assert "one" in names(repository)
    assert len(processes(record)) == 1
    assert os.path.exists(repository / "scripts" / "train.py")
