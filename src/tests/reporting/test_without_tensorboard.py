"""`tensorboard` is optional (`naavik[tensorboard]`): without it sessions
are still compared by their events, TensorBoard files are said not to be
read, and the `tensorboard` resource is refused, saying how to install it.
Its absence is simulated (an import of it fails)."""

from __future__ import annotations

import subprocess
import sys

import pytest
import yaml

from naavik import events
from naavik.components.builtin.observability import SessionMetrics, Tensorboard
from naavik.reporting import discover_sessions
from naavik.session.session_events import SESSION_EVENTS_FILE
from tests.reporting.helpers import SESSION, config, write_session

INSTALL = "pip install 'naavik[tensorboard]'"


@pytest.fixture
def without_tensorboard(monkeypatch):
    monkeypatch.setitem(sys.modules, "tensorboard", None)       # importing it now fails


def test_without_tensorboard_a_session_is_compared_by_its_events_and_its_files_are_said_unread(
        tmp_path, without_tensorboard):
    write_session(tmp_path, {"optimizer/last_loss": [(1, 3.0), (2, 2.0)]}, config())
    with events.EventWriter(events.FileStore(tmp_path / SESSION / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionMetrics(iteration=1, loss=2.5))

    [session] = discover_sessions(tmp_path).sessions
    assert [point.value for point in session.scalars["optimizer/last_loss"]] == [2.5]
    assert f"its TensorBoard files are not read: tensorboard is not installed ({INSTALL})" in session.problems


def test_without_tensorboard_the_tensorboard_resource_is_refused_saying_how_to_install_it(without_tensorboard):
    with pytest.raises(ImportError, match=r"naavik\[tensorboard\]"):
        Tensorboard({"serve": False})


def test_reporting_and_the_observability_components_import_without_tensorboard():
    code = ("import sys; sys.modules['tensorboard'] = None; "
            "import naavik.reporting, naavik.components.builtin.observability; print('imported')")
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300)
    assert done.stdout.strip() == "imported", done.stderr
