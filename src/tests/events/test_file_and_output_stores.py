"""What only files have: partial and corrupt lines, repair on reopening,
replacement, the summary; and text output read as events."""

from __future__ import annotations

import json
import os
import shutil

import pytest

from naavik import events
from naavik.events.stores import summary_path
from tests.events.helpers import Step, read_all, types_of


def _write(store, count):
    with events.EventWriter(store) as log:
        for index in range(count):
            log.emit(Step(index))


def test_a_partly_written_event_is_not_read_until_complete(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 1)
    complete = len(read_all(events.FileStore(path)))
    line = json.dumps(events.Event("test.step", 1, 1, 99, "t", events.RECORDED, {"index": 9}).as_json())
    with open(path, "a") as handle:
        handle.write(line[:10])

    assert len(read_all(events.FileStore(path))) == complete
    with open(path, "a") as handle:
        handle.write(line[10:] + "\n")
    assert len(read_all(events.FileStore(path))) == complete + 1


def test_reopening_cuts_a_partial_event_and_says_so(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 2)
    with open(path, "ab") as handle:
        handle.write(b'{"type": "test.st')
    _write(events.FileStore(path), 0)

    collected = read_all(events.FileStore(path))
    repaired = [event for event in collected if event.type == "store.repaired"]
    assert [event.data["bytes_dropped"] for event in repaired] == [len(b'{"type": "test.st')]
    assert [event.seq for event in collected] == list(range(1, len(collected) + 1))


def test_a_corrupt_event_is_skipped_with_one_warning(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 1)
    with open(path, "a") as handle:
        handle.write("not json\n")
    warnings = []
    store = events.FileStore(path, on_warning=warnings.append)

    assert "test.step" in types_of(read_all(store))
    read_all(store)
    assert len(warnings) == 1 and "corrupt" in warnings[0]


def test_a_replaced_file_is_found_again_by_seq(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 3)
    first = events.FileStore(path).read(None, limit=2)

    copy = tmp_path / "copy.jsonl"
    shutil.copy(path, copy)
    os.replace(copy, path)                          # a new file (as a fetch does)
    store = events.FileStore(path)
    assert store.identity() != first.cursor.identity

    rest = store.read(first.cursor).events
    assert [event.seq for event in first.events + rest] == list(range(1, 6))


def test_the_summary_lets_a_snapshot_skip_the_history(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 50)
    assert summary_path(path).exists()

    with_summary = events.EventReader(events.FileStore(path)).snapshot()
    summary_path(path).unlink()
    without = events.EventReader(events.FileStore(path)).snapshot()

    assert with_summary.latest == without.latest
    assert events.decode(with_summary.get("test.step")).index == 49
    assert with_summary.closed == without.closed == "succeeded"
    assert with_summary.cursor.seq == without.cursor.seq == 52


def test_a_summary_of_a_replaced_file_is_ignored(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 2)
    shutil.copy(path, tmp_path / "copy.jsonl")
    os.replace(tmp_path / "copy.jsonl", path)
    assert events.FileStore(path).summary() is None
    assert events.EventReader(events.FileStore(path)).snapshot().closed == "succeeded"


def test_a_store_on_a_shared_memory_path_declares_it(tmp_path):
    store = events.FileStore(tmp_path / "e.jsonl", durability=events.Durability.REBOOT)
    assert store.guarantees.durability is events.Durability.REBOOT


# Text output.

def test_text_output_is_read_as_chunks_continuing_from_the_cursor(tmp_path):
    path = tmp_path / "job.out"
    path.write_text("epoch 1\n")
    store = events.TextOutputStore(path)
    first = store.read()
    with open(path, "a") as handle:
        handle.write("epoch 2\r")
    second = store.read(first.cursor)

    assert [event.type for event in first.events + second.events] == ["output.text"] * 2
    text = "".join(events.decode(event).text for event in first.events + second.events)
    assert text == "epoch 1\nepoch 2\r"
    assert second.cursor.position == path.stat().st_size


def test_text_output_never_splits_a_character(tmp_path):
    path = tmp_path / "job.out"
    encoded = "loss ≈ 0.5".encode()
    cut = encoded.index("≈".encode()) + 1
    path.write_bytes(encoded[:cut])
    store = events.TextOutputStore(path)
    first = store.read()
    with open(path, "ab") as handle:
        handle.write(encoded[cut:])
    second = store.read(first.cursor)

    text = "".join(events.decode(event).text for event in first.events + second.events)
    assert text == "loss ≈ 0.5"


def test_text_output_that_was_truncated_starts_again(tmp_path):
    path = tmp_path / "job.out"
    path.write_text("a long first attempt\n")
    store = events.TextOutputStore(path)
    cursor = store.read().cursor
    path.write_text("new\n")

    result = store.read(cursor)
    assert result.reset is True
    assert events.decode(result.events[0]).text == "new\n"


def test_text_output_is_read_only_and_never_closes(tmp_path):
    path = tmp_path / "job.out"
    path.write_text("x")
    store = events.TextOutputStore(path)
    with pytest.raises(events.ReadOnlyStore):
        store.resume_point()
    with pytest.raises(RuntimeError, match="before resume_point"):
        store.append([])
    assert store.closed() is None


def test_a_corrupt_event_is_said_by_a_read_of_other_types(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 2)
    lines = path.read_bytes().split(b"\n")
    lines[1] = lines[1][:10]                        # the first step, cut short
    path.write_bytes(b"\n".join(lines))
    warnings = []

    collected = read_all_of(events.FileStore(path, on_warning=warnings.append), {"writer.closed"})
    assert types_of(collected) == ["writer.closed"]
    assert len(warnings) == 1 and "corrupt" in warnings[0]


def test_a_read_of_some_types_in_a_replaced_file_finds_its_place_without_a_reset(tmp_path):
    path = tmp_path / "events.jsonl"
    _write(events.FileStore(path), 4)
    first = events.FileStore(path).read(None, limit=2)

    copy = tmp_path / "copy.jsonl"
    shutil.copy(path, copy)
    os.replace(copy, path)                          # a new file (as a fetch does)
    result = events.FileStore(path).read(first.cursor, types={"writer.closed"})
    assert types_of(result.events) == ["writer.closed"]
    assert result.reset is False


def read_all_of(store, types):
    collected, cursor = [], None
    while True:
        result = store.read(cursor, 1000, types=types)
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return collected
