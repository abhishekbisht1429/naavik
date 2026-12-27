"""The engine writes each session's events (`naavik.events`): the run
starting, its progress, why it stopped, how it finished. Launched for real,
in this process."""

from __future__ import annotations

import importlib
import sys
import time

import pytest
import torch

from naavik import events
from naavik.engine import TrainingEngine, WorkerFailedError
from naavik.engine.session_events import SESSION_EVENTS_FILE, session_event_store
from naavik.session import stages
from tests.engine.test_worker_failures import _EngineConfig, run_failing
from tests.runs.test_engine_records import COMPONENTS, session

#: Test components a launched worker imports (it is spawned).
EMITTING = "tests.engine.emitting_components"

pytestmark = pytest.mark.skipif(
    not torch.distributed.is_available() or not torch.distributed.is_gloo_available(),
    reason="the runs use gloo DDP",
)


@pytest.fixture(autouse=True)
def components():
    for name in (COMPONENTS, "tests.engine.worker_failure_components"):
        module = sys.modules.get(name)
        importlib.reload(module) if module is not None else importlib.import_module(name)


def _events_of(session_dir) -> list[events.Event]:
    reader = events.EventReader(session_event_store(session_dir))
    collected, cursor = [], None
    while True:
        result = reader.read(cursor)
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return collected


def _run(tmp_path, monkeypatch, **changes) -> TrainingEngine:
    config = _EngineConfig(mode="new", session_configs=(session(tmp_path, **changes),))
    with TrainingEngine(config) as engine:
        engine.start_session()
    return engine


def test_a_finished_run_is_in_its_sessions_events(tmp_path, monkeypatch):
    engine = _run(tmp_path, monkeypatch, max_iterations=3)
    [session_dir] = engine.session_dirs
    logged = _events_of(session_dir)
    types = [event.type for event in logged]

    assert types[:2] == ["writer.opened", "run.started"]
    assert types[-2:] == ["run.finished", "writer.closed"]
    assert logged[1].data == {"run_id": engine.run_id, "attempt": None}
    assert logged[-2].data == {"status": "ok", "error": None}
    assert logged[-1].data == {"outcome": "ok"}
    progress = [events.decode(event) for event in logged if event.type == "session.progress"]
    assert progress and progress[-1].iteration == 3


def test_a_run_says_the_stages_it_goes_through_and_the_one_it_is_at(tmp_path, monkeypatch):
    engine = _run(tmp_path, monkeypatch, max_iterations=3)
    [session_dir] = engine.session_dirs
    logged = _events_of(session_dir)

    # Its plan, once, before its progress: how many iterations, and what each phase runs.
    [plan] = [events.decode(event) for event in logged if event.type == "session.plan"]
    assert plan.iterations == 3 and plan.steps and plan.setup and plan.teardown
    types = [event.type for event in logged]
    assert types.index("session.plan") < types.index("session.progress")
    # Its progress says the stage as data: a phase of a session, and a component of the plan.
    progress = [events.decode(event) for event in logged if event.type == "session.progress"]
    staged = [each for each in progress if each.phase is not None]
    assert staged, [each.stage for each in progress]
    everything = {*plan.setup, *plan.pre_iteration, *plan.steps, *plan.post_iteration, *plan.teardown}
    assert all(each.phase in stages.PHASES and each.component in everything for each in staged)


def test_the_snapshot_says_how_the_session_ended(tmp_path, monkeypatch):
    engine = _run(tmp_path, monkeypatch, max_iterations=2)
    [session_dir] = engine.session_dirs
    snapshot = events.EventReader(session_event_store(session_dir)).snapshot()

    assert snapshot.closed == "ok"
    assert events.decode(snapshot.get("session.progress")).iteration == 2


def test_a_failed_worker_is_recorded_with_why_the_run_stopped(tmp_path):
    error = run_failing(tmp_path, wf_raise={"message": "boom in a step"})
    assert isinstance(error, WorkerFailedError)
    [session_dir] = [path.parent for path in tmp_path.rglob(SESSION_EVENTS_FILE)]
    logged = _events_of(session_dir)
    by_type = {event.type: event for event in logged}

    assert by_type["run.stopping"].data == {"reason": "worker_failed"}
    assert by_type["run.finished"].data["status"] == "failed"
    assert "boom in a step" in by_type["run.finished"].data["error"]
    assert by_type["writer.closed"].data == {"outcome": "failed"}


def test_a_session_log_that_cannot_be_written_never_fails_the_run(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(events.FileStore, "resume_point",
                        lambda self: (_ for _ in ()).throw(OSError("read-only filesystem")))
    _run(tmp_path, monkeypatch, max_iterations=1)
    assert "warning: session events:" in capsys.readouterr().err


def test_a_ranks_warnings_and_logging_records_reach_its_sessions_events(tmp_path, monkeypatch):
    from tests.runs import test_engine_records as records

    module = sys.modules.get(EMITTING)                  # registered again (the suite resets)
    importlib.reload(module) if module is not None else importlib.import_module(EMITTING)
    monkeypatch.setenv("TRAINING_FRAMEWORK_RUNS", str(tmp_path / "registry"))
    config = records.session(tmp_path, warning_step={})
    config["session_config"]["components_package"] = EMITTING
    records.launch_config(tmp_path, monkeypatch, config)

    (run,) = records.list_runs(tmp_path / "registry")[0]
    (session_dir,) = run.session_dirs
    found = [events.decode(e) for e in _events_of(session_dir) if e.type == "log.message"]
    from_the_step = [(m.origin, m.rank, m.name, m.message) for m in found
                     if m.message.startswith("a step ")]
    assert sorted(from_the_step) == [                       # once each, though every iteration repeats them
        ("logging", 0, "tests.engine.emitting_components", "a step logged"),
        ("warnings", 0, "UserWarning", "a step warned"),
    ]
    (summary,) = [m for m in found if m.name == events.log_messages.SUMMARY_LOGGER]
    assert "2 repeated" in summary.message                  # 3 iterations: the log line twice more


def test_a_stopped_worker_with_more_unsent_events_than_a_pipe_holds_exits_and_sends_them_all(tmp_path):
    # The engine stops the run for lack of progress while the step stalls;
    # the step then emits far more than a pipe's ~64 KB while the engine
    # waits for the worker to exit.
    module = sys.modules.get(EMITTING)
    importlib.reload(module) if module is not None else importlib.import_module(EMITTING)
    count = 20_000
    config = session(tmp_path, max_iterations=1,
                     stall_then_emit_step={"seconds": 14.0, "count": count})
    config["session_config"]["components_package"] = EMITTING
    # The heartbeat also covers the worker's start (spawn, imports, building the session: ~2 s idle, over 4 s
    # under the parallel suite), so it is well past that, and the stall well past it.
    engine_config = _EngineConfig(mode="new", session_configs=(config,),
                                  heartbeat_timeout=10.0, process_timeout_on_join=60.0)

    started = time.monotonic()
    with pytest.raises(TimeoutError):
        with TrainingEngine(engine_config) as engine:
            engine.start_session()
    assert time.monotonic() - started < 50.0         # exited, not terminated at the grace period's end

    [session_dir] = [path.parent for path in tmp_path.rglob(SESSION_EVENTS_FILE)]
    emitted = [events.decode(event).index for event in _events_of(session_dir)
               if event.type == "test.step"]
    assert emitted == list(range(count))
