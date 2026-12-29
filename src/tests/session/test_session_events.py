"""`session.events`: anything with the session listens to its log; emitting
is refused there, since it is declared through the `event_emitter` resource."""

from __future__ import annotations

import pytest

from naavik import events
from naavik.components import Step, requires_resource, step
from naavik.session import TrainingSession
from tests.events.helpers import Step as StepEvent
from tests.test_utils import build_session


def declare_emitter():
    @requires_resource("event_emitter")
    @step("emitter")
    class Emitter(Step):
        def run(self, session):
            self.get_dependency("event_emitter").emit(StepEvent(session.iteration))


def test_session_events_reads_what_the_session_emitted(tmp_path):
    declare_emitter()
    session = build_session(tmp_path, {"event_emitter": {}, "emitter": {}})
    with session:
        next(session)
        next(session)

    snapshot = session.events.snapshot()
    assert events.decode(snapshot.get("test.step")) == StepEvent(2)
    assert snapshot.closed is not None

    received = []
    subscription = session.events.subscribe(received.append, types={"test.step"},
                                            wait_interval=0.02)
    assert subscription.join(5)                   # the log is closed: it ends
    assert [events.decode(event) for event in received] == [StepEvent(1), StepEvent(2)]


def test_a_session_that_emits_nothing_has_nothing_to_hear(tmp_path):
    session = build_session(tmp_path)
    snapshot = session.events.snapshot()
    assert snapshot.latest == {} and snapshot.closed is None


def test_session_events_only_listens(tmp_path):
    session = build_session(tmp_path)
    with pytest.raises(TypeError, match='requires_resource\\("event_emitter"\\)'):
        session.events.emit(StepEvent(1))


def test_a_restored_session_listens_to_the_same_log(tmp_path):
    declare_emitter()
    session = build_session(tmp_path, {"event_emitter": {}, "emitter": {}})
    with session:
        next(session)
    restored = TrainingSession.from_state(session.get_state())
    assert restored.events.snapshot().get("test.step") == session.events.snapshot().get("test.step")
