"""A launch's observed state (`services.launch_states`): what asking its host
found is kept beside its receipt, so a listing shows it without asking again;
a final one is never asked about again (until a resume adds jobs); hosts are
asked at once; a host that cannot be read keeps the last state, said as such."""

from __future__ import annotations

import json
import threading
from pathlib import Path

from naavik import events
from naavik.launcher.ports.local import LocalExecutor
from naavik.launcher.services import batches as listing
from naavik.launcher.services import launch_states
from naavik.launcher.services.status import Row
from tests.hpc.test_logs_and_status import _batch

QUEUED = {"9_3": "running"}


def launched(tmp_path: Path, batch_id: str = "b", host: str = "cluster") -> Path:
    """A launch's receipt here (and its launch directory with records); its path."""
    receipt = dict(_batch(tmp_path / batch_id), batch_id=batch_id, ssh_host=host, scheduler="slurm",
                   created="2026-12-08T09:00:00+00:00")
    path = tmp_path / "submissions" / f"{batch_id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(receipt))
    return path


def views(receipt: Path) -> list[listing.BatchView]:
    """The launch of `receipt`, as a listing reads it."""
    return [view for view in listing.load_receipts(str(receipt.parent)) if view.batch_id == receipt.stem]


class Hosts:
    """`connect` for `add_live_state`: each host's queue; every host asked."""

    def __init__(self, queue: dict | None = None):
        self.queue, self.asked = dict(queue or {}), []

    def __call__(self, target, scheduler):
        self.asked.append(target.host)
        return LocalExecutor(), lambda: dict(self.queue)


def observations(receipt: Path) -> list[str]:
    store = launch_states.launch_state_store(receipt)
    return [event.type for event in store.read(limit=1000).events if event.type.startswith("launch.")]


def test_what_a_live_listing_found_is_kept_and_shown_without_asking(tmp_path):
    receipt = launched(tmp_path)
    asked = views(receipt)
    listing.add_live_state(asked, Hosts(QUEUED))
    (view,) = asked

    (shown,) = views(receipt)
    listing.fill_last_observations([shown])

    assert view.now.startswith("running") and view.observed_at
    assert (shown.now, shown.rows, shown.state) == (view.now, view.rows, view.state)
    assert shown.observed_at is not None and shown.problem is None


def test_a_launch_never_observed_shows_nothing_until_its_host_is_asked(tmp_path):
    (view,) = views(launched(tmp_path))
    listing.fill_last_observations([view])
    assert (view.rows, view.now, view.observed_at) == (None, None, None)


def test_a_final_state_is_not_asked_again_and_a_running_one_is(tmp_path):
    running, ended = launched(tmp_path, "running"), launched(tmp_path, "ended")
    first = Hosts(QUEUED)
    listing.add_live_state(views(running), first)
    listing.add_live_state(views(ended), Hosts())

    hosts = Hosts(QUEUED)
    again = views(running)
    listing.add_live_state(again, hosts)
    assert hosts.asked == ["cluster"] and again[0].now.startswith("running")

    hosts = Hosts()
    (final,) = views(ended)
    listing.add_live_state([final], hosts)
    assert hosts.asked == []
    assert final.now.startswith("finished") and final.observed_at is not None


def test_a_resume_makes_a_final_launch_asked_about_again(tmp_path):
    receipt = launched(tmp_path)
    listing.add_live_state(views(receipt), Hosts())
    resumed = json.loads(receipt.read_text())
    resumed["nodes"]["group-g.resume-2"] = {"status": "submitted", "job_ref": "10"}
    receipt.write_text(json.dumps(resumed))

    hosts = Hosts()
    listing.add_live_state(views(receipt), hosts)

    assert hosts.asked == ["cluster"]


def test_an_observation_is_written_only_when_what_was_found_changed(tmp_path):
    receipt = launched(tmp_path)
    for queue in (QUEUED, QUEUED, {}):
        listing.add_live_state(views(receipt), Hosts(queue))
    assert observations(receipt) == ["launch.state_observed", "launch.state_observed"]


def test_a_host_that_cannot_be_read_keeps_the_last_state_said_as_such(tmp_path):
    receipt = launched(tmp_path)
    listing.add_live_state(views(receipt), Hosts(QUEUED))

    def down(target, scheduler):
        raise ConnectionError("ssh: connect to host cluster: Connection refused")

    (view,) = views(receipt)
    listing.add_live_state([view], down)

    assert view.now.startswith("running") and "cannot read cluster" in view.problem
    assert "as observed at" in listing.format_views([view], live=True, tasks=False, origins=False)
    (shown,) = views(receipt)
    listing.fill_last_observations([shown])
    assert shown.now == view.now and "cannot read cluster" in shown.problem

    listing.add_live_state(views(receipt), Hosts(QUEUED))
    (recovered,) = views(receipt)
    listing.fill_last_observations([recovered])
    assert recovered.problem is None


def test_every_host_is_asked_at_once(tmp_path):
    """The first host answers only once the second was asked: one after the
    other, it would wait forever (here, the timeout)."""
    first, second = launched(tmp_path, "first", "slow"), launched(tmp_path, "second", "quick")
    second_asked = threading.Event()

    def connect(target, scheduler):
        if target.host == "slow":
            assert second_asked.wait(timeout=10), "the hosts were asked one after the other"
        else:
            second_asked.set()
        return LocalExecutor(), lambda: {}

    both = views(first) + views(second)
    listing.add_live_state(both, connect)

    assert all(view.now and view.now.startswith("finished") for view in both)


def test_the_observation_types_round_trip_through_a_store(tmp_path):
    observed = launch_states.LaunchStateObserved(
        rows=({"name": "g/e/000", "values": "", "state": "done", "detail": ""},), jobs=("group-g=9",))
    missed = launch_states.LaunchStateNotObserved("cannot read cluster: down", "cluster", ("group-g=9",))
    store = events.FileStore(tmp_path / "states.jsonl")
    writer = events.EventWriter(store)
    writer.emit(observed)
    writer.emit(missed)
    writer.close("succeeded")

    read = [events.decode(event) for event in events.FileStore(tmp_path / "states.jsonl").read(limit=10).events
            if event.type.startswith("launch.")]
    assert [type(item) for item in read] == [launch_states.LaunchStateObserved, launch_states.LaunchStateNotObserved]
    assert (read[0].rows[0]["state"], list(read[0].jobs)) == ("done", ["group-g=9"])
    assert (read[1].problem, read[1].unreachable) == ("cannot read cluster: down", "cluster")


def test_is_final_needs_rows_of_the_receipts_jobs_with_nothing_queued():
    receipt = {"nodes": {"group-g": {"job_ref": "9"}}}
    jobs = launch_states.receipt_jobs(receipt)
    done = Row("g/e/000", "", "done", "")
    queued = Row("g/e/001", "", "pending", "", live=True, queue_state="pending")

    def observation(rows, observed_jobs=jobs):
        return launch_states.Observation(rows=rows, observed_at="t", jobs=observed_jobs)

    assert launch_states.is_final(observation([done]), receipt)
    assert not launch_states.is_final(observation([done, queued]), receipt)
    assert not launch_states.is_final(observation([done], ("group-g=8",)), receipt)
    assert not launch_states.is_final(observation(None), receipt)
    assert not launch_states.is_final(None, receipt)


def test_finding_the_same_again_is_confirmed_at_most_every_so_often(tmp_path, monkeypatch):
    receipt = launched(tmp_path)
    listing.add_live_state(views(receipt), Hosts(QUEUED))
    first = launch_states.last_observation(receipt).observed_at

    listing.add_live_state(views(receipt), Hosts(QUEUED))
    assert observations(receipt) == ["launch.state_observed"], "not yet due: nothing written"

    monkeypatch.setattr(launch_states, "CONFIRM_EVERY", 0.0)
    listing.add_live_state(views(receipt), Hosts(QUEUED))
    assert observations(receipt) == ["launch.state_observed", "launch.state_confirmed"]
    (shown,) = views(receipt)
    listing.fill_last_observations([shown])
    assert shown.observed_at >= first and shown.now.startswith("running")


def test_a_view_says_whether_its_state_is_final(tmp_path):
    running, ended = launched(tmp_path, "running"), launched(tmp_path, "ended")
    asked = views(running) + views(ended)
    listing.add_live_state(asked[:1], Hosts(QUEUED))
    listing.add_live_state(asked[1:], Hosts())
    assert [view.state_is_final for view in asked] == [False, True]

    shown = views(running) + views(ended)
    listing.fill_last_observations(shown)
    assert [view.state_is_final for view in shown] == [False, True]
