"""A run that stopped leaves the queue before its record is seen: its host,
asked in between, says it ended without one. That is its end only once the
host said the same again a while later; until then the launch is asked about
again, so a listing says how the run went without its page being opened."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from naavik.launcher.actions.listing import MissionStatus
from naavik.launcher.services import batches as listing
from naavik.launcher.services import launch_states
from tests.launcher.test_launch_states import QUEUED, Hosts, launched, observations, views

STOPPED = "g/e/003"     # the one in the queue, which has no record


def asked(receipt: Path, queue: dict | None = None) -> tuple[listing.BatchView, bool]:
    """The launch after a live listing, and whether its host was asked."""
    hosts = Hosts(queue)
    (view,) = views(receipt)
    listing.add_live_state([view], hosts)
    return view, bool(hosts.asked)


def state(view: listing.BatchView, name: str = STOPPED) -> str:
    return next(row.state for row in view.rows if row.name == name)


def record(receipt: Path, **fields) -> None:
    folder = Path(json.loads(receipt.read_text())["batch_dir"]) / "tasks" / STOPPED
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "record.json").write_text(json.dumps({"exit_status": 75, "interrupted": True, **fields}))


def test_a_record_seen_after_its_run_left_the_queue_is_found_by_the_next_listing(tmp_path):
    receipt = launched(tmp_path)
    asked(receipt, QUEUED)
    stopping, _ = asked(receipt)
    assert (state(stopping), stopping.state_is_final) == ("ended without a record", False)

    record(receipt)
    view, was_asked = asked(receipt)

    assert was_asked and (state(view), view.state_is_final) == ("interrupted", True)
    assert asked(receipt)[1] is False, "its end is known: not asked again"


def test_an_end_without_a_record_is_final_once_said_again_later(tmp_path, monkeypatch):
    receipt = launched(tmp_path)
    asked(receipt, QUEUED)
    for _ in range(3):
        view, was_asked = asked(receipt)
        assert was_asked and not view.state_is_final
    assert observations(receipt) == ["launch.state_observed"] * 2, "nothing new to say: nothing written"

    monkeypatch.setattr(launch_states, "SETTLE_AFTER", 0.0)
    view, was_asked = asked(receipt)
    assert was_asked and (state(view), view.state_is_final) == ("ended without a record", True)
    (shown,) = views(receipt)
    listing.fill_last_observations([shown])
    assert shown.state_is_final and asked(receipt)[1] is False


def test_an_end_seen_long_ago_is_left_as_it_is(tmp_path, monkeypatch):
    receipt = launched(tmp_path)
    asked(receipt, QUEUED)
    asked(receipt)
    monkeypatch.setattr(launch_states, "SETTLE_WITHIN", 0.0)
    view, was_asked = asked(receipt)
    assert view.state_is_final and not was_asked


@pytest.mark.parametrize("written, final", [(False, False), (True, True)])
def test_a_launchs_own_page_says_whether_its_state_is_final_as_a_listing_does(tmp_path, written, final):
    receipt = launched(tmp_path)
    asked(receipt, QUEUED)
    if written:
        record(receipt)
    view, _ = asked(receipt)
    status = MissionStatus(view.receipt, view.host, view.rows, receipt_path=receipt)
    assert status.mission.state_is_final == view.state_is_final == final
