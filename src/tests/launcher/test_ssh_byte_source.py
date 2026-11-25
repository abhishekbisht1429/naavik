"""Reading events and output written on another machine: the same stores
over an `SshByteSource` read what they read over a local file. The SSH
commands run here, through an executor that runs them on this machine."""

from __future__ import annotations

import subprocess

import pytest

from naavik import events
from naavik.launcher.errors import HpcError
from naavik.launcher.ports.ssh import SshByteSource, SshFilesystem
from tests.events.helpers import Step


class ThisMachine:
    """`SshExecutor.run_bytes`, run on this machine instead of over SSH."""

    host = "this-machine"

    def run_bytes(self, argv, data=None, timeout=None):
        result = subprocess.run(argv, input=data, capture_output=True, timeout=timeout,
                                check=False)
        return result.returncode, result.stdout, result.stderr.decode(errors="replace")


def over_ssh(path) -> SshByteSource:
    return SshByteSource(SshFilesystem(ThisMachine()), str(path))


SOURCES = [pytest.param(events.LocalByteSource, id="local"), pytest.param(over_ssh, id="ssh")]


def everything(store) -> list[events.Event]:
    found, cursor = [], None
    while True:
        result = store.read(cursor)
        found.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return found


@pytest.mark.parametrize("source", SOURCES)
def test_events_written_here_read_the_same_through_the_source(tmp_path, source):
    path = tmp_path / "events.jsonl"
    with events.EventWriter(events.FileStore(path)) as writer:
        for index in (1, 2, 3):
            writer.emit(Step(index))

    store = events.FileStore(source(path))
    assert [e.data["index"] for e in everything(store) if e.type == "test.step"] == [1, 2, 3]
    assert events.EventReader(store).snapshot().closed == "succeeded"
    assert store.summary() == events.FileStore(path).summary() is not None   # read beside it


@pytest.mark.parametrize("source", SOURCES)
def test_a_reader_follows_a_growing_file_and_waits_for_a_partial_line(tmp_path, source):
    path = tmp_path / "events.jsonl"
    writer = events.EventWriter(events.FileStore(path))
    writer.emit(Step(1))
    writer.flush()
    store = events.FileStore(source(path))
    first = store.read(None)
    assert [e.data.get("index") for e in first.events if e.type == "test.step"] == [1]

    writer.emit(Step(2))
    writer.flush()
    with open(path, "ab") as handle:
        handle.write(b'{"partly": ')                   # an event being written
    later = store.read(first.cursor)
    assert [e.data["index"] for e in later.events] == [2]
    writer.close()


@pytest.mark.parametrize("source", SOURCES)
def test_a_file_not_written_yet_reads_as_nothing(tmp_path, source):
    store = events.FileStore(source(tmp_path / "events.jsonl"))
    assert store.read(None).events == []
    assert events.EventReader(store).snapshot().closed is None


@pytest.mark.parametrize("source", SOURCES)
def test_program_output_reads_the_same_through_the_source(tmp_path, source):
    path = tmp_path / "job.out"
    path.write_bytes("epoch 1 ✓\n".encode()[:-2])          # cut inside the last character
    store = events.TextOutputStore(source(path), chunk_bytes=4)
    first = store.read(None)
    assert "".join(e.data["text"] for e in first.events) == "epoch 1 "

    path.write_bytes("epoch 1 ✓\nepoch 2\n".encode())
    later = everything(store)
    assert "".join(e.data["text"] for e in later) == "epoch 1 ✓\nepoch 2\n"


def test_a_store_over_another_machine_is_read_only(tmp_path):
    with pytest.raises(events.ReadOnlyStore, match="on another machine"):
        events.EventWriter(events.FileStore(over_ssh(tmp_path / "events.jsonl")))


def test_a_failure_is_not_taken_for_a_missing_file(tmp_path):
    directory = tmp_path / "not-a-file"
    directory.mkdir()
    with pytest.raises(HpcError, match="reading this-machine:.*not-a-file failed"):
        over_ssh(directory).read(0)
    with pytest.raises(FileNotFoundError):
        over_ssh(tmp_path / "missing").read(0)
