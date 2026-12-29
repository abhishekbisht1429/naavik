"""Questions asked at the same time: a question waiting for a components
process that is ended meanwhile (it failed while answering another) is
answered by a new process, and never fails because the one it waited for
is gone. Each holds whether a process is forked from the base process or
started by itself."""

from __future__ import annotations

import os
import signal
import subprocess
import threading
import time

import pytest

from naavik.component_services import close_all
from naavik.components.isolated_project import ProjectCodeError, plan_execution_graph

IMPORT_SECONDS = 3


@pytest.fixture(params=["forked", "started"])
def repository(request, tmp_path, monkeypatch):
    close_all()
    monkeypatch.setattr("naavik.component_services.processes.FORKS", request.param == "forked")
    folder = tmp_path / "repo"
    (folder / "pkg").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(folder)], check=True)
    yield folder
    close_all()


def slow_package(repository, record):
    """A package whose import first writes the importing process's id to
    `record`, then takes IMPORT_SECONDS."""
    (repository / "pkg" / "__init__.py").write_text(
        "import os, time\nfrom naavik.components import Step, step\n\n"
        f"with open({str(record)!r}, 'a') as _log:\n    _log.write(f'{{os.getpid()}}\\n')\n"
        f"time.sleep({IMPORT_SECONDS})\n\n"
        "@step('one')\nclass One(Step):\n    def run(self, session):\n        pass\n")


def session():
    return {"session_config": {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 1,
                               "device": "cpu", "components_package": "pkg"}, "one": {}}


def first_importer(record, timeout=30.0) -> int:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if record.exists() and record.read_text().strip():
            return int(record.read_text().split()[0])
        time.sleep(0.02)
    raise AssertionError("the package was never imported")


def asked_in_a_thread(repository):
    """Plans `session()` in a thread; its outcome (the step names, or the
    exception) once the thread is joined."""
    outcome = {}

    def ask():
        try:
            outcome["steps"] = [call.node for call in plan_execution_graph(repository, session()).steps]
        except BaseException as failure:     # noqa: BLE001 - the test inspects it
            outcome["failure"] = failure
    thread = threading.Thread(target=ask, daemon=True)
    thread.start()
    return thread, outcome


def test_a_question_waiting_for_a_process_that_fails_meanwhile_is_answered_by_a_new_one(repository, tmp_path):
    record = tmp_path / "imported"
    slow_package(repository, record)

    first, first_outcome = asked_in_a_thread(repository)
    answering = first_importer(record)            # the first question is being answered (importing)
    waiting, waiting_outcome = asked_in_a_thread(repository)
    time.sleep(0.5)                               # the second now waits for the same process
    os.kill(answering, signal.SIGKILL)

    first.join(60)
    waiting.join(60)
    assert not first.is_alive() and not waiting.is_alive()
    # The question it was answering fails and says so; the one waiting is answered.
    assert "steps" in first_outcome or isinstance(first_outcome["failure"], ProjectCodeError)
    assert waiting_outcome.get("steps") == ["one"], waiting_outcome.get("failure")
    assert answering not in [int(pid) for pid in record.read_text().split()[1:]]
