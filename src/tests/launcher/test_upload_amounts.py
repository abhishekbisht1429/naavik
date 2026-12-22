"""An upload tells how far it is: rsync's progress becomes `TransferProgress`
about every second (the control room draws a bar of the source's size), the
periodic text lines stay for logs, and the end is told once it succeeded."""

import sys

import pytest

from naavik.launcher.actions.reporting import (
    AmountActivity,
    RecordingReporter,
    describe_amount,
    upload_amounts,
)
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import TransferProgress
from naavik.launcher.ports.ssh import RsyncTransfer

MIB = 1024 * 1024

FAKE_RSYNC = r'''
import os, sys, time
if os.environ.get("RSYNC_FAIL"):
    sys.stdout.write("    1,048,576  25%    2.00MB/s    0:00:03\r"); sys.stdout.flush()
    sys.stderr.write("rsync: connection unexpectedly closed\n"); sys.exit(12)
for line in ("    1,048,576  25%    2.00MB/s    0:00:03\r",
             "    2,097,152  99%    2.00MB/s    0:00:00\r",
             "    3,145,728 100%    3.00MB/s    0:00:00\r"):
    sys.stdout.write(line); sys.stdout.flush(); time.sleep(0.3)
print("\nNumber of files: 3 (reg: 3)\nNumber of regular files transferred: 3\n"
      "Total transferred file size: 3,145,728 bytes")
'''


@pytest.fixture
def fake_rsync(tmp_path):
    path = tmp_path / "rsync"
    path.write_text(f"#!{sys.executable}\n{FAKE_RSYNC}")
    path.chmod(0o755)
    return path


class Ticks:
    """A clock that moves `step` seconds each time it is read."""

    def __init__(self, step: float):
        self.now, self.step = 0.0, step

    def __call__(self) -> float:
        self.now += self.step
        return self.now


def test_an_upload_tells_how_far_it_is_of_the_sources_size(tmp_path, fake_rsync):
    told: list[TransferProgress] = []
    transfer = RsyncTransfer("cluster", rsync=str(fake_rsync), amounts=told.append, clock=Ticks(1.0))
    assert transfer.sync(str(tmp_path), "/remote/data", size=4 * MIB) == 3 * MIB
    assert [(progress.bytes_in_place, progress.finished) for progress in told][-1] == (4 * MIB, True)
    running = [progress for progress in told if not progress.finished]
    assert [progress.bytes_in_place for progress in running] == [1 * MIB, 2 * MIB, 3 * MIB]
    assert all(progress.destination == "/remote/data" and progress.size == 4 * MIB
                           for progress in told)
    assert running[0].bytes_per_second == 2 * MIB


def test_upload_amounts_are_told_at_most_every_interval_and_text_lines_stay(tmp_path, fake_rsync):
    told, lines = [], []
    transfer = RsyncTransfer("cluster", rsync=str(fake_rsync), report=lines.append,
                             amounts=told.append, amount_interval=60.0, clock=Ticks(1.0))
    transfer.sync(str(tmp_path), "/remote/data")
    assert [progress.finished for progress in told] == [False, True]      # the first, then the end
    assert told[-1].size is None and told[-1].bytes_in_place == 3 * MIB  # no size: rsync's count
    assert lines[0].startswith("upload to cluster:/remote/data: 1.0 MiB in place (25%")
    assert lines[-1].startswith("upload to cluster:/remote/data finished")


def test_a_failed_upload_never_says_it_finished(tmp_path, fake_rsync, monkeypatch):
    monkeypatch.setenv("RSYNC_FAIL", "1")
    told = []
    transfer = RsyncTransfer("cluster", rsync=str(fake_rsync), amounts=told.append, clock=Ticks(1.0))
    with pytest.raises(HpcError, match="connection unexpectedly closed"):
        transfer.sync(str(tmp_path), "/remote/data", size=4 * MIB)
    assert not any(progress.finished for progress in told)


def test_upload_progress_is_reported_as_amounts_with_the_time_left_of_the_whole():
    report = RecordingReporter()
    tell = upload_amounts(report)
    tell(TransferProgress("/remote/data", 1 * MIB, 4 * MIB, 2 * MIB, 5.0))
    tell(TransferProgress("/remote/data", 4 * MIB, 4 * MIB, None, 9.0, finished=True))
    running, finished = report.amounts
    assert (running.activity, running.target, running.done, running.total, running.unit) == (
        AmountActivity.UPLOAD.value, "/remote/data", 1 * MIB, 4 * MIB, "bytes")
    assert running.details == {"bytes_per_second": 2 * MIB, "seconds_left": 1.5}
    assert describe_amount(running) == "uploading to /remote/data: 1.0 MiB of 4.0 MiB in place, 2.0 MiB/s, about 0:00:01 left"
    assert finished.finished and finished.details == {}
    assert describe_amount(finished) == "uploading to /remote/data: 4.0 MiB of 4.0 MiB in place, done in 9s"


def test_an_upload_of_unknown_size_says_how_much_is_in_place():
    report = RecordingReporter()
    upload_amounts(report)(TransferProgress("/remote/data", 3 * MIB, None, 1024.0, 2.0))
    (amount,) = report.amounts
    assert amount.total is None and "seconds_left" not in amount.details
    assert describe_amount(amount) == "uploading to /remote/data: 3.0 MiB in place, 1.0 KiB/s"
