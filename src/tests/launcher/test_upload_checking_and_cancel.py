"""An upload that says nothing yet (rsync listing the source and checking
which files the host has, minutes for a resumed upload of many files) says
it is checking, not 0 B; and an upload stops as soon as its operation is
cancelled, also then, its rsyncs ended (a later launch resumes it)."""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

import pytest

from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled, check
from naavik.launcher.actions.reporting import RecordingReporter, describe_amount, upload_amounts
from naavik.launcher.ports import TransferProgress
from naavik.launcher.ports.ssh import RsyncTransfer, shared_connections
from tests.launcher.test_ssh_round_trips import ssh  # noqa: F401 (the fake ssh fixture)

MIB = 1024 * 1024

#: Silent for $RSYNC_SILENT seconds (writing its pid to $RSYNC_PIDS first), then one file's worth.
QUIET_RSYNC = r'''
import os, sys, time
with open(os.environ["RSYNC_PIDS"], "a") as pids:
    pids.write(f"{os.getpid()}\n")
time.sleep(float(os.environ["RSYNC_SILENT"]))
sys.stdout.write("    1,048,576 100%    2.00MB/s    0:00:00\r"); sys.stdout.flush()
print("\nNumber of files: 1 (reg: 1)\nNumber of regular files transferred: 1\n"
      "Total transferred file size: 1,048,576 bytes")
'''


@pytest.fixture
def quiet_rsync(tmp_path, monkeypatch):
    path = tmp_path / "bin" / "rsync"
    path.parent.mkdir()
    path.write_text(f"#!{sys.executable}\n{QUIET_RSYNC}")
    path.chmod(0o755)
    monkeypatch.setenv("RSYNC_PIDS", str(tmp_path / "pids"))
    return path


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    yield
    shared_connections.close()


def pids(tmp_path: Path) -> list[int]:
    path = tmp_path / "pids"
    return [int(line) for line in path.read_text().split()] if path.exists() else []


def ended(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    # A child not reaped yet is a zombie: ended too.
    with open(f"/proc/{pid}/stat") as stat:
        return stat.read().rsplit(")", 1)[1].split()[0] == "Z"


def cancelled_after(seconds: float) -> tuple[Cancellation, callable]:
    cancellation = Cancellation()
    threading.Timer(seconds, cancellation.cancel).start()
    return cancellation, lambda: check(cancellation, "the transfer ended")


# Checking ------------------------------------------------------------------------------


def test_an_upload_silent_for_a_while_says_it_is_checking_then_how_far_it_is(tmp_path, quiet_rsync, monkeypatch):
    monkeypatch.setenv("RSYNC_SILENT", "1.6")
    told: list[TransferProgress] = []
    transfer = RsyncTransfer("cluster", rsync=str(quiet_rsync), amounts=told.append, amount_interval=0.2)
    transfer.sync(str(tmp_path), "/remote/data", size=MIB)
    checking = [progress for progress in told if progress.checking]
    assert checking and all(progress.bytes_in_place == 0 and not progress.finished for progress in checking)
    assert told.index(checking[-1]) < told.index(next(progress for progress in told if not progress.checking))
    assert told[-1].finished and not told[-1].checking


def test_a_quick_upload_never_says_it_is_checking(tmp_path, quiet_rsync, monkeypatch):
    monkeypatch.setenv("RSYNC_SILENT", "0")
    told: list[TransferProgress] = []
    RsyncTransfer("cluster", rsync=str(quiet_rsync), amounts=told.append).sync(str(tmp_path), "/remote/data")
    assert told and not any(progress.checking for progress in told)


def test_a_checking_upload_is_described_as_checking_not_as_nothing_in_place():
    report = RecordingReporter()
    upload_amounts(report)(TransferProgress("/remote/data", 0, 155 * 1024 * MIB, None, 30.0, checking=True))
    (amount,) = report.amounts
    assert amount.details == {"checking": True}
    assert describe_amount(amount) == "uploading to /remote/data: checking which files are there already (155.0 GiB)"


# Cancel --------------------------------------------------------------------------------


def test_cancelling_stops_an_upload_while_rsync_is_silent_and_ends_it(tmp_path, quiet_rsync, monkeypatch):
    monkeypatch.setenv("RSYNC_SILENT", "60")
    cancellation, stop = cancelled_after(0.5)
    transfer = RsyncTransfer("cluster", rsync=str(quiet_rsync), raise_if_cancelled=stop)
    began = time.monotonic()
    with pytest.raises(OperationCancelled, match="cancelled before the transfer ended"):
        transfer.sync(str(tmp_path), "/remote/data")
    assert time.monotonic() - began < 10
    assert pids(tmp_path) and all(ended(pid) for pid in pids(tmp_path))


def test_cancelling_stops_every_stream_of_a_parallel_upload(ssh, tmp_path, quiet_rsync, monkeypatch):  # noqa: F811
    monkeypatch.setenv("RSYNC_SILENT", "60")
    source = tmp_path / "data"
    for name in ("a", "b", "c", "d"):
        (source / name).mkdir(parents=True)
        (source / name / "file").write_text(name)
    cancellation, stop = cancelled_after(0.5)
    transfer = RsyncTransfer("cluster", ssh=ssh, rsync=str(quiet_rsync), upload_streams=2, raise_if_cancelled=stop)
    began = time.monotonic()
    with pytest.raises(OperationCancelled):
        transfer.sync(str(source), str(tmp_path / "host" / "data"))
    assert time.monotonic() - began < 10
    assert len(pids(tmp_path)) == 2 and all(ended(pid) for pid in pids(tmp_path))


def test_an_upload_not_cancelled_runs_to_its_end(tmp_path, quiet_rsync, monkeypatch):
    monkeypatch.setenv("RSYNC_SILENT", "0.3")
    transfer = RsyncTransfer("cluster", rsync=str(quiet_rsync), raise_if_cancelled=lambda: None)
    assert transfer.sync(str(tmp_path), "/remote/data") == MIB
