"""Learned libraries: the third-party packages a components package imports
are imported by the base too, so later components processes start with
them; never one whose import registers anything or leaves a thread running,
and never the repository's own code. A learned library that changes
(reinstalled) replaces the base."""

from __future__ import annotations

import os
import signal
import subprocess
import textwrap
import time

import pytest

from naavik.component_services import close_all
from naavik.components.isolated_project import read_catalog

LIBRARIES = {
    "plain_library": "",
    "registering_library": '''
        from naavik.components import Step, step

        @step("from_registering_library")
        class FromLibrary(Step):
            def run(self, session):
                pass
        ''',
    "threading_library": '''
        import threading, time
        threading.Thread(target=time.sleep, args=(3600,), daemon=True).start()
        ''',
}

RECORD = '''
import os, sys
with open({record!r}, "a") as _log:
    _log.write(f"{{os.getpid()}} {{os.getppid()}} {name}\\n")
'''


@pytest.fixture
def site(tmp_path, monkeypatch):
    """A folder of third-party libraries on the path; each records the
    process importing it (`imports`)."""
    folder = tmp_path / "site"
    for name, text in LIBRARIES.items():
        (folder / name).mkdir(parents=True)
        (folder / name / "__init__.py").write_text(
            RECORD.format(record=str(tmp_path / "imports"), name=name) + textwrap.dedent(text))
    monkeypatch.setenv("PYTHONPATH", os.pathsep.join(filter(None, [str(folder), os.environ.get("PYTHONPATH")])))
    return folder


@pytest.fixture
def repository(tmp_path, site, monkeypatch):
    close_all()
    monkeypatch.setattr("naavik.component_services.processes.FORKS", True)
    folder = tmp_path / "repo"
    folder.mkdir()
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    (folder / "project_helpers.py").write_text(RECORD.format(record=str(tmp_path / "imports"),
                                                             name="project_helpers"))
    yield folder
    close_all()


def package(repository, name, *libraries):
    """A components package importing `libraries`, registering `<name>_step`
    and recording which of them its process had already imported."""
    imports = f"import {', '.join(libraries)}" if libraries else ""
    (repository / name).mkdir()
    (repository / name / "__init__.py").write_text(textwrap.dedent(f'''
        import os, sys
        _had = [library for library in {list(libraries)!r} if library in sys.modules]
        with open("preloaded", "a") as _log:
            _log.write(f"{name} {{os.getppid()}} {{','.join(_had)}}\\n")
        {imports}
        from naavik.components import Step, step

        @step("{name}_step")
        class Only(Step):
            def run(self, session):
                pass
        '''))


def imports(tmp_path) -> list[tuple[int, int, str]]:
    path = tmp_path / "imports"
    lines = path.read_text().splitlines() if path.exists() else []
    return [(int(pid), int(parent), name) for pid, parent, name in (line.split() for line in lines)]


def preloaded(repository, name) -> tuple[int, list[str]]:
    """(the base it was forked from, the libraries it started with) of
    package `name`'s components process."""
    for line in (repository / "preloaded").read_text().splitlines():
        package_name, base, had = (line.split(" ") + [""])[:3]
        if package_name == name:
            return int(base), [library for library in had.split(",") if library]
    raise AssertionError(f"{name} was not imported")


def names(repository, package_name) -> set[str]:
    return {entry.name for entry in read_catalog(repository, components_package=package_name).components}


def running(pid: int) -> bool:
    """Whether `pid` runs (one that ended but was not yet waited for does not)."""
    try:
        with open(f"/proc/{pid}/stat") as status:
            return status.read().split(") ")[-1][0] != "Z"
    except FileNotFoundError:
        return False


def eventually(condition, what: str, timeout: float = 60):
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, f"{what} did not happen"
        time.sleep(0.1)


def base_imported(tmp_path, library) -> bool:
    """Whether a process that is not a components process imported `library`
    (the base: the parent of the components processes)."""
    parents = {parent for _, parent, _ in imports(tmp_path)}
    return any(pid in parents for pid, _, name in imports(tmp_path) if name == library)


def test_a_library_a_package_imports_is_imported_by_the_base_for_later_ones(repository, tmp_path):
    package(repository, "first", "plain_library", "project_helpers")
    package(repository, "second", "plain_library", "project_helpers")
    assert "first_step" in names(repository, "first")

    eventually(lambda: base_imported(tmp_path, "plain_library"), "the base importing plain_library")
    assert "second_step" in names(repository, "second")

    assert preloaded(repository, "first")[1] == []
    assert preloaded(repository, "second")[1] == ["plain_library"]      # never the project's own code
    assert not base_imported(tmp_path, "project_helpers")


@pytest.mark.parametrize("library", ["registering_library", "threading_library"])
def test_a_library_that_leaves_anything_behind_is_never_learned(repository, tmp_path, library):
    package(repository, "first", library)
    package(repository, "second", library)
    package(repository, "third")
    first_names = names(repository, "first")
    first_base, _ = preloaded(repository, "first")

    eventually(lambda: base_imported(tmp_path, library), f"the base trying {library}")
    eventually(lambda: not running(first_base), "the tried base ending")
    second_names, third_names = names(repository, "second"), names(repository, "third")

    second_base, second_had = preloaded(repository, "second")
    assert second_base != first_base and second_had == []      # a clean base, without it
    if library == "registering_library":
        assert "from_registering_library" in first_names and "from_registering_library" in second_names
        assert "from_registering_library" not in third_names
    time.sleep(1)
    assert [pid for pid, _, name in imports(tmp_path) if name == library and pid == second_base] == []


def test_a_new_base_learns_again_what_its_last_one_had(repository, tmp_path):
    package(repository, "first", "plain_library")
    package(repository, "second", "plain_library")
    names(repository, "first")
    eventually(lambda: base_imported(tmp_path, "plain_library"), "the base importing plain_library")
    first_base, _ = preloaded(repository, "first")
    os.kill(first_base, signal.SIGKILL)
    eventually(lambda: not running(first_base), "the base ending")

    names(repository, "second")
    second_base, _ = preloaded(repository, "second")
    assert second_base != first_base
    eventually(lambda: any(pid == second_base for pid, _, name in imports(tmp_path) if name == "plain_library"),
               "the new base importing plain_library")


def test_a_learned_library_that_changes_replaces_the_base(repository, tmp_path, site):
    package(repository, "first", "plain_library")
    package(repository, "second", "plain_library")
    names(repository, "first")
    eventually(lambda: base_imported(tmp_path, "plain_library"), "the base importing plain_library")
    first_base, _ = preloaded(repository, "first")

    (site / "plain_library" / "__init__.py").write_text(
        (site / "plain_library" / "__init__.py").read_text() + "VERSION = 2\n")
    names(repository, "second")

    second_base, _ = preloaded(repository, "second")
    assert second_base != first_base and not running(first_base)
