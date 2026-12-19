"""The base process: it imports naavik once and forks each components
process, so a components process starts without importing naavik; where it
cannot fork, or once it failed, each process is started by itself and
answers the same."""

from __future__ import annotations

import os
import signal
import subprocess

import pytest

from naavik.component_services import close_all, services_for
from naavik.components.isolated_project import read_catalog

PACKAGE = '''
import os
from naavik.components import Step, step

with open({record!r}, "a") as _log:
    _log.write(f"{{os.getpid()}} {{os.getppid()}}\\n")


@step("{name}_step")
class Only(Step):
    def run(self, session):
        pass
'''


@pytest.fixture
def repository(tmp_path):
    close_all()
    folder = tmp_path / "repo"
    folder.mkdir()
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    yield folder
    close_all()


def package(repository, name, record):
    (repository / name).mkdir()
    (repository / name / "__init__.py").write_text(PACKAGE.format(record=str(record), name=name))


def imports(record) -> list[tuple[int, int]]:
    """(components process, its parent) per import."""
    return [tuple(map(int, line.split())) for line in record.read_text().splitlines()]


def names(repository, package_name) -> set[str]:
    return {entry.name for entry in read_catalog(repository, components_package=package_name).components}


def running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    with open(f"/proc/{pid}/stat") as status:
        return status.read().split(") ")[-1][0] != "Z"


def test_every_components_process_is_forked_from_one_base(repository, tmp_path):
    record = tmp_path / "imports"
    package(repository, "first", record)
    package(repository, "second", record)
    services_for(repository).start()

    assert "first_step" in names(repository, "first") and "second_step" in names(repository, "second")

    (first, base), (second, same_base) = imports(record)
    assert base == same_base and base != os.getpid() and running(base)
    assert first != second


def test_closing_ends_the_base_too(repository, tmp_path):
    record = tmp_path / "imports"
    package(repository, "first", record)
    names(repository, "first")
    [(process, base)] = imports(record)

    services_for(repository).close()

    assert not running(process) and not running(base)


def test_a_base_that_ended_is_replaced(repository, tmp_path):
    record = tmp_path / "imports"
    package(repository, "first", record)
    package(repository, "second", record)
    names(repository, "first")
    [(_, base)] = imports(record)
    os.kill(base, signal.SIGKILL)

    assert "second_step" in names(repository, "second")

    [_, (_, new_base)] = imports(record)
    assert new_base != base and new_base != os.getpid()


def test_a_base_that_does_not_answer_is_given_up_for_processes_started_by_themselves(
        repository, tmp_path, monkeypatch, capfd):
    record = tmp_path / "imports"
    package(repository, "first", record)
    package(repository, "second", record)
    monkeypatch.setattr("naavik.component_services.processes.BASE_START_TIMEOUT", 0.001)

    assert "first_step" in names(repository, "first")
    assert "starting each components process by itself" in capfd.readouterr().err
    monkeypatch.undo()
    assert "second_step" in names(repository, "second")

    assert [parent for _, parent in imports(record)] == [os.getpid(), os.getpid()]
