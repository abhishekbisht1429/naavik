"""The bridge's observer of launch states (`LaunchStateObserver`): each host is
asked on its own schedule, all at once, about its launches whose state is not
final; one that cannot be read is asked again later and later; what each said
is kept and announced on the stream; it observes only while its stream is read."""

from __future__ import annotations

import threading
import time
from pathlib import Path

from naavik import events
from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.services import batches as listing
from naavik.launcher.services.launch_state_observer import (
    LaunchObservingFailed,
    LaunchStateObserver,
    LaunchStatesObserved,
)
from tests.launcher.test_launch_states import QUEUED, launched


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class Hosts:
    """`connect`: each host's queue (a host in `down` cannot be read); every
    host asked, in order."""

    def __init__(self, queue: dict | None = None, down: tuple[str, ...] = ()):
        self.queue, self.down, self.asked = dict(queue or {}), set(down), []
        self._lock = threading.Lock()

    def __call__(self, target, scheduler):
        with self._lock:
            self.asked.append(target.host)
        if target.host in self.down:
            raise ConnectionError(f"ssh: connect to host {target.host}: Connection refused")
        return LocalExecutor(), lambda: dict(self.queue)


def driven(tmp_path: Path, hosts: Hosts, clock: Clock) -> LaunchStateObserver:
    """An observer whose rounds the test makes (`observe_due`): reading its
    stream here does not set it observing on its own."""
    observer = LaunchStateObserver(receipts(tmp_path), hosts, clock=clock)
    observer.IDLE_AFTER = -1.0
    return observer


def receipts(tmp_path: Path):
    """`launches` for the observer: every receipt made under `tmp_path`, read afresh."""
    return lambda: listing.load_receipts(str(tmp_path / "submissions"))


def announced(observer: LaunchStateObserver) -> list:
    return [events.decode(event) for event in observer.store.read(limit=1000).events
            if event.type.startswith("launch.")]


def test_each_host_is_asked_about_its_launches_and_what_it_said_is_kept_and_announced(tmp_path):
    launched(tmp_path, "a", "box"), launched(tmp_path, "b", "box"), launched(tmp_path, "c", "other")
    hosts = Hosts(QUEUED)
    observer = driven(tmp_path, hosts, Clock())

    observer.observe_due()

    assert sorted(hosts.asked) == ["box", "other"]
    said = {item.host: (list(item.missions), item.problem) for item in announced(observer)}
    assert said == {"box": (["a", "b"], None), "other": (["c"], None)}
    kept = receipts(tmp_path)()
    listing.fill_last_observations(kept)
    assert all(view.now.startswith("running") and view.observed_at for view in kept)


def test_a_host_is_asked_again_only_when_its_turn_comes_and_a_new_launch_at_once(tmp_path):
    launched(tmp_path, "a", "box")
    hosts, clock = Hosts(QUEUED), Clock()
    observer = driven(tmp_path, hosts, clock)
    observer.observe_due()

    clock.now += observer.EVERY / 2
    assert observer.observe_due() == []
    launched(tmp_path, "b", "new")
    observer.observe_due()
    assert hosts.asked == ["box", "new"]

    clock.now += observer.EVERY
    observer.observe_due()
    assert sorted(hosts.asked[2:]) == ["box", "new"]


def test_a_host_that_cannot_be_read_is_asked_again_later_each_time_until_it_can(tmp_path):
    launched(tmp_path, "a", "box")
    hosts, clock = Hosts(QUEUED, down=("box",)), Clock()
    observer = driven(tmp_path, hosts, clock)

    observer.observe_due()
    (said,) = announced(observer)
    assert list(said.missions) == ["a"] and "cannot read box" in said.problem

    clock.now += observer.BACKOFF[0] - 1
    observer.observe_due()
    assert hosts.asked == ["box"]
    clock.now += 1
    observer.observe_due()
    assert hosts.asked == ["box"] * 2

    clock.now += observer.BACKOFF[0]
    observer.observe_due()
    assert hosts.asked == ["box"] * 2, "the second time it waits longer"
    clock.now += observer.BACKOFF[1] - observer.BACKOFF[0]
    hosts.down.clear()
    observer.observe_due()
    assert hosts.asked == ["box"] * 3 and announced(observer)[-1].problem is None

    clock.now += observer.EVERY
    observer.observe_due()
    assert hosts.asked == ["box"] * 4, "once it can be read, at its usual turn"


def test_a_launch_whose_state_is_final_is_not_asked_about(tmp_path):
    launched(tmp_path, "ended", "box")
    hosts, clock = Hosts(), Clock()
    observer = driven(tmp_path, hosts, clock)
    observer.observe_due()
    (view,) = receipts(tmp_path)()
    listing.fill_last_observations([view])
    assert view.state_is_final

    clock.now += observer.EVERY
    assert observer.observe_due() == []
    assert hosts.asked == ["box"] and len(announced(observer)) == 1


def test_it_observes_while_its_stream_is_read_and_stops_after(tmp_path):
    launched(tmp_path, "a", "box")
    hosts, clock = Hosts(QUEUED), Clock()
    observer = LaunchStateObserver(receipts(tmp_path), hosts, clock=clock)
    observer.EVERY = 0.01
    try:
        assert hosts.asked == []
        # Each wait reads the stream (a reader) until the round was announced.
        wait_until(lambda: len(announced(observer)) == 1)

        clock.now += observer.EVERY
        wait_until(lambda: len(announced(observer)) == 2)

        clock.now += observer.IDLE_AFTER + observer.EVERY
        time.sleep(0.3)
        assert len(hosts.asked) == 2, "no reader for longer than IDLE_AFTER: it stopped"

        wait_until(lambda: len(announced(observer)) == 3)
        assert hosts.asked == ["box"] * 3
    finally:
        observer.close()


def test_a_round_that_fails_is_said_and_the_next_one_tries_again(tmp_path):
    launched(tmp_path, "a", "box")
    hosts, clock = Hosts(QUEUED), Clock()
    read = receipts(tmp_path)
    failing = iter([OSError("the receipts cannot be read")])

    def launches():
        problem = next(failing, None)
        if problem:
            raise problem
        return read()

    observer = LaunchStateObserver(launches, hosts, clock=clock)
    observer.EVERY = 0.01
    try:
        observer.store.read()
        wait_until(lambda: hosts.asked == ["box"])
    finally:
        observer.close()
    said = announced(observer)
    assert said[0] == LaunchObservingFailed("OSError: the receipts cannot be read")
    assert list(said[1].missions) == ["a"]


def test_a_reader_starting_now_begins_after_what_was_said_before(tmp_path):
    launched(tmp_path, "a", "box")
    clock = Clock()
    observer = driven(tmp_path, Hosts(QUEUED), clock)
    observer.observe_due()

    start = observer.stream_start()
    clock.now += observer.EVERY
    observer.observe_due()

    later = [event for event in observer.store.read(start).events if event.type.startswith("launch.")]
    assert [event.type for event in later] == ["launch.states_observed"]
    observer.close()


def test_the_observer_event_types_round_trip_through_a_store(tmp_path):
    store = events.FileStore(tmp_path / "observer.jsonl")
    writer = events.EventWriter(store)
    writer.emit(LaunchStatesObserved("box", ("a", "b"), "cannot read box: down"))
    writer.emit(LaunchObservingFailed("OSError: no receipts"))
    writer.close("succeeded")

    read = [events.decode(event) for event in events.FileStore(tmp_path / "observer.jsonl").read(limit=10).events
            if event.type.startswith("launch.")]
    assert [type(item) for item in read] == [LaunchStatesObserved, LaunchObservingFailed]
    assert (read[0].host, list(read[0].missions), read[0].problem) == ("box", ["a", "b"], "cannot read box: down")
    assert read[1].problem == "OSError: no receipts"


def wait_until(condition, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)
