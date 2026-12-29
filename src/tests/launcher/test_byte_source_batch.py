"""Reading several files together (`events.ByteSourceBatch`): the stores read
through a batch's sources what they read through each file's own source, on
this machine and over SSH, where one command fetches every file (the SSH
commands run here, through an executor that runs them on this machine)."""

from __future__ import annotations

import pytest

from naavik import events
from naavik.launcher.ports.local import LocalFilesystem
from naavik.launcher.ports.ssh import SshFilesystem
from tests.events.helpers import Step
from tests.launcher.test_ssh_byte_source import ThisMachine


class Counted(ThisMachine):
    """`ThisMachine`, counting the commands it runs."""

    def __init__(self):
        self.commands = 0

    def run_bytes(self, argv, data=None, timeout=None):
        self.commands += 1
        return super().run_bytes(argv, data, timeout)


def local_batch():
    return LocalFilesystem().byte_source_batch(), None


def ssh_batch():
    machine = Counted()
    return SshFilesystem(machine).byte_source_batch(), machine


BATCHES = [pytest.param(local_batch, id="local"), pytest.param(ssh_batch, id="ssh")]


def written(path, *indices, close=True) -> events.EventWriter:
    writer = events.EventWriter(events.FileStore(path))
    for index in indices:
        writer.emit(Step(index))
    if close:
        writer.close()
    else:
        writer.flush()
    return writer


def steps(result) -> list[int]:
    return [event.data["index"] for event in result.events if event.type == "test.step"]


@pytest.mark.parametrize("batch", BATCHES)
def test_files_fetched_together_read_as_each_file_does(tmp_path, batch):
    paths = [tmp_path / f"run{index}" / "events.jsonl" for index in range(3)]
    for index, path in enumerate(paths):
        path.parent.mkdir()
        written(path, *range(index + 1))
    reads, machine = batch()
    reads.fetch(events.FileRead(str(path), 0, 1 << 20) for path in paths)
    before = machine.commands if machine else 0
    found = [steps(events.FileStore(reads.source(str(path))).read(None)) for path in paths]
    assert found == [steps(events.FileStore(path).read(None)) for path in paths] == [[0], [0, 1], [0, 1, 2]]
    if machine:
        assert before == 1 and machine.commands == 1           # one command for all three, none after


@pytest.mark.parametrize("batch", BATCHES)
def test_a_reader_follows_growing_files_one_fetch_a_poll(tmp_path, batch):
    paths = [tmp_path / f"events{index}.jsonl" for index in range(2)]
    writers = [written(path, 1, close=False) for path in paths]
    reads, machine = batch()
    stores = [events.FileStore(reads.source(str(path))) for path in paths]
    reads.fetch(events.FileRead(str(path), 0, 1 << 20) for path in paths)
    cursors = []
    for store in stores:
        first = store.read(None)
        assert steps(first) == [1]
        cursors.append(first.cursor)

    for writer in writers:
        writer.emit(Step(2))
        writer.flush()
    with open(paths[0], "ab") as handle:
        handle.write(b'{"partly": ')                                 # an event being written
    polled = machine.commands if machine else 0
    reads.fetch(events.FileRead(str(path), cursor.position, 1 << 20) for path, cursor in zip(paths, cursors))
    assert [steps(store.read(cursor)) for store, cursor in zip(stores, cursors)] == [[2], [2]]
    if machine:
        assert machine.commands == polled + 1
    for writer in writers:
        writer.close()


@pytest.mark.parametrize("batch", BATCHES)
def test_a_file_not_written_yet_reads_as_nothing_until_it_is(tmp_path, batch):
    path = tmp_path / "events.jsonl"
    reads, _ = batch()
    store = events.FileStore(reads.source(str(path)))
    reads.fetch([events.FileRead(str(path), 0, 1 << 20)])
    assert store.read(None).events == []
    written(path, 7)
    reads.fetch([events.FileRead(str(path), 0, 1 << 20)])
    assert steps(store.read(None)) == [7]


@pytest.mark.parametrize("batch", BATCHES)
def test_a_snapshot_starts_from_the_summary_beside_each_file(tmp_path, batch):
    path = tmp_path / "events.jsonl"
    writer = written(path, 1, 2, 3, close=False)
    summary = tmp_path / events.summary_name(path.name)
    reads, _ = batch()
    reads.fetch([events.FileRead(str(summary)), events.FileRead(str(path), 0, 1 << 20)])
    snapshot = events.EventReader(events.FileStore(reads.source(str(path)))).snapshot()
    here = events.EventReader(events.FileStore(path)).snapshot()
    assert snapshot.get("test.step").data == here.get("test.step").data == {"index": 3}
    assert snapshot.cursor == here.cursor
    writer.close()


@pytest.mark.parametrize("batch", BATCHES)
def test_any_bytes_are_read_as_they_are_and_what_was_not_fetched_is_read_alone(tmp_path, batch):
    path = tmp_path / "data.bin"
    data = bytes(range(256)) * 3 + b"\n\n end"
    path.write_bytes(data)
    reads, machine = batch()
    source = reads.source(str(path))
    reads.fetch([events.FileRead(str(path), 10, 100)])
    assert source.read(10, 100) == data[10:110]
    assert source.read(10, 20) == data[10:30]                       # fewer bytes: answered by the fetch
    assert source.read(50, 60) == data[50:110]                      # within what was fetched: so too
    identity, size, found = source.stat_and_read(10, 100)
    assert (size, found) == (len(data), data[10:110]) and identity == events.LocalByteSource(path).stat()[0]
    fetched = machine.commands if machine else 0
    assert source.read(500) == data[500:]                           # another start: a read of its own
    assert source.read(10, 200) == data[10:210]                     # more than fetched: of its own too
    if machine:
        assert machine.commands == fetched + 2
    reads.fetch([events.FileRead(str(path))])
    assert source.read(0) == data and source.stat() == (identity, len(data))
    assert source.read(len(data) - 3) == b"end" and source.read(len(data)) == b""   # to the end it reached
    if machine:
        assert machine.commands == fetched + 3
