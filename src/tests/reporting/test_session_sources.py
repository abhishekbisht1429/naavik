"""What a report reads, chosen by mission and run (`session_roots`), and
event files read once until they change (`read_event_file`)."""

from __future__ import annotations

import pytest

from naavik.launcher.ports.targets import Target, this_machine
from naavik.reporting.events import read_event_file
from naavik.reporting.sessions import ReportError
from naavik.reporting.sources import session_roots

from .helpers import losses, write_attempt
from .test_summarize_batch import batch, receipt, receipts  # noqa: F401 (fixture)


def test_a_mission_is_read_where_it_ran_or_from_its_fetched_copy(tmp_path, receipts, monkeypatch):  # noqa: F811
    here = batch(tmp_path / "here", "sweep-1")
    receipt(receipts, "sweep-1", here, this_machine())
    receipt(receipts, "sweep-2", "/scratch/sweep-2", Target("ssh", "cluster"))
    copy = batch(tmp_path / "results", "sweep-2")
    assert session_roots(missions=["sweep-1", "sweep-2"], fetched=tmp_path / "results") == \
        [str(here), str(copy)]
    monkeypatch.chdir(tmp_path)
    default = batch(tmp_path / "hpc-results", "sweep-2")
    assert session_roots(missions=["sweep-2"]) == [str(default.relative_to(tmp_path))]
    assert session_roots() == []


@pytest.mark.parametrize("mission, message", [
    ("absent", "no receipt for it"),
    ("sweep-3", "`naavik fetch sweep-3`"),
])
def test_a_mission_it_cannot_read_here_says_why(tmp_path, receipts, mission, message):  # noqa: F811
    receipt(receipts, "sweep-3", "/scratch/sweep-3", Target("ssh", "cluster"))
    with pytest.raises(ReportError, match=message):
        session_roots(missions=[mission], fetched=tmp_path / "results")


def test_an_event_file_read_again_gives_its_points_until_it_grows(tmp_path):
    written = write_attempt(tmp_path / "session", losses(3.0, 2.0))
    first = read_event_file(str(written))
    again = read_event_file(str(written))
    assert [point.value for point in again.scalars["loss"]] == [3.0, 2.0] == \
        [point.value for point in first.scalars["loss"]]
    first.scalars["loss"].clear()                      # each call has its own copy
    assert len(read_event_file(str(written)).scalars["loss"]) == 2

    data = written.read_bytes()
    longer = write_attempt(tmp_path / "other", losses(3.0, 2.0, 1.0)).read_bytes()
    written.write_bytes(longer)
    assert [point.value for point in read_event_file(str(written)).scalars["loss"]] == [3.0, 2.0, 1.0]
    written.write_bytes(data[:-3])                     # cut short: read again, damage said
    shorter = read_event_file(str(written))
    assert shorter.damage is not None and len(shorter.scalars["loss"]) == 1


def test_a_file_gone_since_it_was_read_cannot_be_read(tmp_path):
    written = write_attempt(tmp_path / "session", losses(1.0))
    read_event_file(str(written))
    written.unlink()
    with pytest.raises(OSError):
        read_event_file(str(written))


def test_reading_more_points_than_are_remembered_still_reads_each_file(tmp_path, monkeypatch):
    from naavik.reporting import events

    monkeypatch.setattr(events, "REMEMBERED_POINTS", 3)
    small = [write_attempt(tmp_path / name, losses(1.0, 2.0)) for name in ("a", "b")]
    large = write_attempt(tmp_path / "c", losses(1.0, 2.0, 3.0, 4.0))
    for _ in range(2):
        for path, count in ((small[0], 2), (small[1], 2), (large, 4)):
            assert len(read_event_file(str(path)).scalars["loss"]) == count
