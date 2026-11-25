"""The `event_emitter` resource: a component emits the session's events through
it; a session run without the engine has the resource write the session's
log; it is never checkpointed."""

from __future__ import annotations

import importlib
import sys

import pytest
import torch

from naavik import events
from naavik.components import Step, requires_resource, step
from naavik.components.builtin.event_emitter import ENDED
from naavik.session import TrainingSession
from naavik.session.session_events import session_event_store
from tests.events.helpers import Step as StepEvent
from tests.test_utils import build_session, resource_named


def declare_emitter():
    @requires_resource("event_emitter")
    @step("emitter")
    class Emitter(Step):
        def run(self, session):
            self.get_dependency("event_emitter").emit(StepEvent(session.iteration))


def _types_and_indexes(session):
    collected = events.EventReader(session_event_store(session.session_config.session_dir))
    found, cursor = [], None
    while True:
        result = collected.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return [(e.type, e.epoch, e.data.get("index")) for e in found]


def test_a_session_run_without_the_engine_writes_its_own_log(tmp_path):
    declare_emitter()
    session = build_session(tmp_path, {"event_emitter": {}, "emitter": {}})
    with session:
        next(session)
        next(session)

    found = [entry for entry in _types_and_indexes(session)    # the defaults' own left out
             if entry[0] == "test.step" or entry[0].startswith("writer.")]
    assert found == [
        ("writer.opened", 1, None), ("test.step", 1, 1), ("test.step", 1, 2), ("writer.closed", 1, None)]
    reader = events.EventReader(session_event_store(session.session_config.session_dir))
    assert reader.snapshot().closed == ENDED            # teardown claims no outcome


def test_a_restored_session_continues_the_log_and_restores_no_events_state(tmp_path):
    declare_emitter()
    session = build_session(tmp_path, {"event_emitter": {}, "emitter": {}})
    with session:
        next(session)

    restored = TrainingSession.from_state(session.get_state())
    assert isinstance(resource_named(restored, "event_emitter"), type(resource_named(session, "event_emitter")))
    with restored:
        next(restored)

    steps = [(epoch, index) for kind, epoch, index in _types_and_indexes(session)
             if kind == "test.step"]
    assert steps == [(1, 1), (2, 2)]                    # a new writer, nothing repeated


def test_emitting_is_refused_for_what_is_not_an_event_and_outside_the_session(tmp_path):
    session = build_session(tmp_path, {"event_emitter": {}})
    resource = resource_named(session, "event_emitter")
    with pytest.raises(RuntimeError, match="between its setup and teardown"):
        resource.emit(StepEvent(1))
    with session:
        with pytest.raises(LookupError):
            resource.emit({"index": 1})
    with pytest.raises(RuntimeError):
        resource.emit(StepEvent(2))


# Under the engine ------------------------------------------------------------------------

EMITTING = "tests.engine.emitting_components"


@pytest.mark.skipif(not torch.distributed.is_available() or not torch.distributed.is_gloo_available(),
                    reason="the run uses gloo DDP")
def test_under_the_engine_a_ranks_events_reach_the_sessions_events_the_engine_writes(
        tmp_path, monkeypatch):
    from tests.runs import test_engine_records as records

    for name in (records.COMPONENTS, EMITTING):          # registered again (the suite resets)
        if name in sys.modules:
            importlib.reload(sys.modules[name])
        else:
            importlib.import_module(name)
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(tmp_path / "registry"))
    config = records.session(tmp_path, event_emitter={}, emitting_step={})
    config["session_config"]["components_package"] = EMITTING
    records.launch_config(tmp_path, monkeypatch, config)

    (run,) = records.list_runs(tmp_path / "registry")[0]
    (session_dir,) = run.session_dirs
    reader = events.EventReader(session_event_store(session_dir))
    found, cursor = [], None
    while True:
        result = reader.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            break
    assert [e.data["index"] for e in found if e.type == "test.step"] == [1, 2, 3]
    assert {e.epoch for e in found} == {1}               # one writer: the engine
    assert found[-1].type == "writer.closed" and found[-1].data["outcome"] == "ok"
