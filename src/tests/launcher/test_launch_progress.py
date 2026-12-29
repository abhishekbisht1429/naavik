"""How far each run of a launch is (`LaunchProgressObserver`): read from the
runs' own session events, every run in one read a round, a run seen for the
first time from the summary its writer keeps (not replayed), on this machine
and over SSH (its commands run here)."""

from __future__ import annotations

import pytest

from naavik import events
from naavik.components.builtin.checkpointing import CheckpointSaved
from naavik.components.builtin.observability import SessionMetrics
from naavik.engine.session_events import RunFinished, RunStarted, RunStopping, SessionProgress
from naavik.launcher.actions.experiments import latest_sessions
from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.services.launch_progress import LaunchProgressObserver, RunProgress
from naavik.session.stages import SessionPlan
from tests.launcher.test_byte_source_batch import BATCHES


def writer_of(path) -> events.EventWriter:
    path.parent.mkdir(parents=True, exist_ok=True)
    return events.EventWriter(events.FileStore(path))


def wrote(writer: events.EventWriter, *said) -> None:
    for each in said:
        writer.emit(each)
    writer.flush()


def observer_of(reads, runs, expected) -> LaunchProgressObserver:
    """An observer whose rounds the test runs (its own thread never does)."""
    observer = LaunchProgressObserver(reads, runs, expected)
    observer.IDLE_AFTER = -1.0
    return observer


def said(observer: LaunchProgressObserver, since=None) -> tuple[list[RunProgress], events.Cursor]:
    result = observer.store.read(since, limit=1000)
    return [events.decode(event) for event in result.events if event.type == "launch.run_progress"], result.cursor


def commands(machine) -> int:
    return machine.commands if machine else 0


@pytest.mark.parametrize("batch", BATCHES)
def test_a_run_read_first_mid_training_starts_from_its_summary(tmp_path, batch):
    path = tmp_path / "a" / "events.jsonl"
    writer = writer_of(path)
    wrote(writer, RunStarted(), *(SessionMetrics(iteration, max_iterations=100) for iteration in range(1, 51)),
          CheckpointSaved("a/10", 10), CheckpointSaved("a/20", 20), SessionProgress(50, per_second=4.0))
    reads, machine = batch()
    observer = observer_of(reads, lambda: {"a": str(path)}, 1)
    observer.observe()
    found, cursor = said(observer)
    assert found == [RunProgress("a", iteration=50, per_second=4.0, max_iterations=100, checkpoints=(20,))]
    if machine:
        assert machine.commands == 2               # its summary, then what came after it: not its whole file
    observer.observe()                              # nothing new: nothing said, one read
    assert said(observer, cursor)[0] == []
    if machine:
        assert machine.commands == 3
    writer.close()


@pytest.mark.parametrize("batch", BATCHES)
def test_every_run_is_followed_in_one_read_a_round_and_said_only_when_it_changes(tmp_path, batch):
    paths = {name: tmp_path / name / "events.jsonl" for name in ("a", "b", "c")}
    writers = {name: writer_of(path) for name, path in paths.items()}
    for name, writer in writers.items():
        wrote(writer, RunStarted(), SessionMetrics(1, max_iterations=10), SessionProgress(1))
    reads, machine = batch()
    observer = observer_of(reads, lambda: {name: str(path) for name, path in paths.items()}, 3)
    observer.observe()
    first, cursor = said(observer)
    assert sorted(each.experiment for each in first) == ["a", "b", "c"]

    wrote(writers["a"], SessionProgress(6), CheckpointSaved("a/5", 5), SessionMetrics(6, max_iterations=10))
    wrote(writers["b"], RunStopping("requested"), RunFinished("interrupted"))
    before = commands(machine)
    observer.observe()
    changed, cursor = said(observer, cursor)
    assert {each.experiment: each for each in changed} == {
        "a": RunProgress("a", iteration=6, max_iterations=10, checkpoints=(5,)),
        "b": RunProgress("b", iteration=1, max_iterations=10, stopping="requested", finished="interrupted"),
    }
    if machine:
        assert machine.commands == before + 1           # three runs, one read

    writers["b"].close()
    writers["b"] = writer_of(paths["b"])                      # another attempt: it runs again
    wrote(writers["b"], RunStarted(), SessionProgress(2))
    observer.observe()
    assert said(observer, cursor)[0] == [RunProgress("b", iteration=2, max_iterations=10)]
    for writer in writers.values():
        writer.close()


@pytest.mark.parametrize("batch", BATCHES)
def test_a_run_joins_once_it_has_a_session_and_is_said_once_it_has_events(tmp_path, batch):
    paths = {name: tmp_path / name / "events.jsonl" for name in ("a", "b")}
    started = {"a": str(paths["a"])}
    wrote(writer_of(paths["a"]), SessionProgress(3))
    reads, _ = batch()
    observer = observer_of(reads, lambda: dict(started), 2)
    observer.LIST_EVERY = 1
    observer.observe()
    first, cursor = said(observer)
    assert first == [RunProgress("a", iteration=3)]

    started["b"] = str(paths["b"])                            # its session started; no events yet
    observer.observe()
    joined, cursor = said(observer, cursor)
    assert joined == [RunProgress("b")]
    wrote(writer_of(paths["b"]), SessionProgress(1))
    observer.observe()
    assert said(observer, cursor)[0] == [RunProgress("b", iteration=1)]


def test_each_experiment_s_latest_session_is_listed_in_one_command(tmp_path):
    for name, sessions in (("job/r/000", ["session_001", "session_002"]), ("job/r/001", [])):
        (tmp_path / "tasks" / name / "sessions").mkdir(parents=True)
        for session in sessions:
            (tmp_path / "tasks" / name / "sessions" / session).mkdir()
    found = latest_sessions(LocalExecutor(), str(tmp_path), ["job/r/000", "job/r/001", "job/r/002"])
    assert found == {"job/r/000": f"{tmp_path}/tasks/job/r/000/sessions/session_002"}
    assert latest_sessions(LocalExecutor(), str(tmp_path), []) == {}


@pytest.mark.parametrize("batch", BATCHES)
def test_a_reader_back_with_another_observer_s_place_gets_every_run_from_the_start(tmp_path, batch):
    paths = {name: tmp_path / name / "events.jsonl" for name in ("a", "b")}
    for name, path in paths.items():
        wrote(writer_of(path), SessionProgress(7 if name == "a" else 3))
    runs = lambda: {name: str(path) for name, path in paths.items()}  # noqa: E731
    first = observer_of(batch()[0], runs, 2)
    first.observe()
    _, place = said(first)                          # where its reader was: past every run's state
    again = observer_of(batch()[0], runs, 2)        # the stream opened again: another observer
    again.observe()
    result = again.store.read(place, limit=1000)
    assert result.reset
    assert sorted((each.experiment, each.iteration) for each in map(events.decode, result.events)
                  if each.__class__ is RunProgress) == [("a", 7), ("b", 3)]


@pytest.mark.parametrize("batch", BATCHES)
def test_a_run_s_progress_says_which_attempt_it_is_about(tmp_path, batch):
    path = tmp_path / "a" / "events.jsonl"
    runs = lambda: {"a": str(path)}  # noqa: E731
    first = writer_of(path)
    wrote(first, RunStarted(attempt=1), SessionProgress(40), RunStopping("interrupted"), RunFinished("interrupted"))
    first.close()
    reads = batch()[0]
    observer = observer_of(reads, runs, 1)
    observer.observe()                                   # read first: from its summary
    progress, cursor = said(observer)
    assert progress == [RunProgress("a", iteration=40, stopping="interrupted", finished="interrupted", attempt=1)]

    resumed = writer_of(path)                            # resumed: the next attempt, in the same session
    wrote(resumed, RunStarted(attempt=2))
    observer.observe()                                   # read as it goes
    assert said(observer, cursor)[0] == [RunProgress("a", iteration=40, attempt=2)]

    again = observer_of(batch()[0], runs, 1)             # a stream opened anew: from the summary again
    again.observe()
    assert said(again)[0] == [RunProgress("a", iteration=40, attempt=2)]
    resumed.close()


@pytest.mark.parametrize("batch", BATCHES)
def test_a_run_s_progress_carries_its_plan_and_the_stage_it_is_at(tmp_path, batch):
    path = tmp_path / "a" / "events.jsonl"
    writer = writer_of(path)
    plan = SessionPlan(iterations=5, epochs=1, setup=("model",), steps=("load", "score"), post_iteration=("recorder",),
                       teardown=("model",))
    wrote(writer, RunStarted(attempt=1), plan, SessionProgress(0, stage="Running setup model", phase="setup", component="model"))
    writer.close()                                       # progress is said at most once a second: a writer each
    observer = observer_of(batch()[0], lambda: {"a": str(path)}, 1)
    observer.observe()                                   # read first: from its summary
    said_plan = {"iterations": 5, "epochs": 1, "setup": ["model"], "pre_iteration": [], "steps": ["load", "score"],
                 "post_iteration": ["recorder"], "teardown": ["model"]}
    found, cursor = said(observer)
    # The plan's iterations are how far it runs, until its metrics say (an analysis says none).
    assert found == [RunProgress("a", iteration=0, max_iterations=5, attempt=1, phase="setup", component="model", plan=said_plan)]

    writer = writer_of(path)
    wrote(writer, SessionProgress(3, per_second=2.0, stage="Running score", phase="step", component="score"))
    writer.close()
    observer.observe()                                   # read as it goes
    [now] = said(observer, cursor)[0]
    assert (now.iteration, now.phase, now.component, now.plan) == (3, "step", "score", said_plan)

    # A stage that is not the session's own (a worker synchronizing) says none.
    writer = writer_of(path)
    wrote(writer, SessionProgress(3, per_second=2.0, stage="Synchronizing stop request"))
    writer.close()
    observer.observe()
    assert [(each.phase, each.component) for each in said(observer, cursor)[0]][-1] == (None, None)
