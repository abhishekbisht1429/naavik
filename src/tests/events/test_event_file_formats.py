"""A `FileStore` keeps every promise of the store contract whatever its
`EventFileFormat`: the contract is run again on a binary format with a
header and length-prefixed records (as MessagePack or protobuf would be),
and a file is refused when it is in a format other than the one asked."""

from __future__ import annotations

import json
import re
import struct
import zlib

import pytest

from naavik import events
from tests.events.helpers import Step, read_all, types_of
from tests.events.test_store_conformance import *  # noqa: F401,F403  (the contract, run here on FramedFormat)


class FramedFormat(events.EventFileFormat):
    """A header, then per event: a marker, its length, its CRC, its JSON."""

    name = "framed-test"
    header = b"NAAVIK-FRAMED-TEST\n"
    _MARK = b"\x1eEV"
    _PREFIX = struct.Struct(">II")

    def encode(self, events_):
        records = []
        for event in events_:
            payload = json.dumps(event.as_json()).encode()
            records.append(self._MARK + self._PREFIX.pack(len(payload), zlib.crc32(payload)) + payload)
        return b"".join(records)

    def split(self, data):
        records, offset = [], 0
        head = len(self._MARK) + self._PREFIX.size
        while len(data) - offset >= head:
            size, _ = self._PREFIX.unpack_from(data, offset + len(self._MARK))
            end = offset + head + size
            if end > len(data):
                break
            records.append(data[offset:end])
            offset = end
        return records, data[offset:]

    def decode(self, record):
        head = len(self._MARK) + self._PREFIX.size
        if not record.startswith(self._MARK):
            raise ValueError("no record marker")
        size, crc = self._PREFIX.unpack_from(record, len(self._MARK))
        payload = record[head:]
        if len(payload) != size or zlib.crc32(payload) != crc:
            raise ValueError("a damaged record")
        return events.Event.from_json(json.loads(payload))

    def tail_records(self, data, at_start):
        start = 0 if at_start else data.find(self._MARK)
        return [] if start < 0 else self.split(data[start:])[0]

    def recognises(self, head):
        return head.startswith(self.header)


FRAMED = FramedFormat()


@pytest.fixture
def make_store(tmp_path):
    """The contract's factory (overriding its own): a file store in FramedFormat."""
    path = tmp_path / "events.framed"
    return lambda: events.FileStore(path, file_format=FRAMED)


def _written(store, count):
    with events.EventWriter(store) as log:
        for index in range(count):
            log.emit(Step(index))


def test_a_file_in_a_format_with_a_header_starts_with_it_and_holds_no_json_lines(tmp_path):
    path = tmp_path / "events.framed"
    _written(events.FileStore(path, file_format=FRAMED), 3)
    data = path.read_bytes()
    assert data.startswith(FRAMED.header)
    # Every event sits right after its frame head (marker, length, CRC), so none is a JSON line. (Not
    # `b"\n{" not in data`: a CRC may end in a newline byte.)
    head = len(FramedFormat._MARK) + FramedFormat._PREFIX.size
    starts = [found.start() for found in re.finditer(rb'\{"type"', data)]
    assert len(starts) == 5 and all(data[start - head:start - head + len(FramedFormat._MARK)] == FramedFormat._MARK
                                    for start in starts)
    store = events.FileStore(path, file_format=FRAMED)
    assert types_of(read_all(store)) == ["writer.opened"] + ["test.step"] * 3 + ["writer.closed"]
    assert store.summary()["last"][1] == 5
    assert store.earliest() == 1


def test_a_record_written_partly_is_dropped_when_a_writer_resumes(tmp_path):
    path = tmp_path / "events.framed"
    _written(events.FileStore(path, file_format=FRAMED), 2)
    whole = path.read_bytes()
    with open(path, "ab") as file:
        file.write(FramedFormat._MARK + FramedFormat._PREFIX.pack(500, 0) + b"{\"cut")
    _written(events.FileStore(path, file_format=FRAMED), 1)
    collected = read_all(events.FileStore(path, file_format=FRAMED))
    assert [event.seq for event in collected] == list(range(1, len(collected) + 1))
    assert path.read_bytes().startswith(whole)


def test_a_damaged_record_is_skipped_and_said(tmp_path):
    path = tmp_path / "events.framed"
    _written(events.FileStore(path, file_format=FRAMED), 3)
    data = bytearray(path.read_bytes())
    data[data.index(b"test.step") + 2] ^= 0xFF            # one record's payload no longer matches its CRC
    path.write_bytes(bytes(data))
    warnings = []
    collected = read_all(events.FileStore(path, file_format=FRAMED, on_warning=warnings.append))
    assert types_of(collected).count("test.step") == 2
    assert len(warnings) == 1 and "corrupt event" in warnings[0]


def test_a_file_in_another_format_is_not_misread(tmp_path):
    lines = tmp_path / "events.jsonl"
    _written(events.FileStore(lines), 1)
    with pytest.raises(ValueError, match="framed-test"):
        events.FileStore(lines, file_format=FRAMED).read()
    # A format not registered with the store module is not recognised; read
    # as JSON lines, nothing of it is taken for an event, and that is said.
    framed = tmp_path / "events.framed"
    _written(events.FileStore(framed, file_format=FRAMED), 1)
    warnings = []
    assert read_all(events.FileStore(framed, on_warning=warnings.append)) == []
    assert warnings


def test_json_lines_is_the_format_of_a_store_given_none(tmp_path):
    path = tmp_path / "events.jsonl"
    _written(events.FileStore(path, file_format=events.JSON_LINES), 2)
    assert all(json.loads(line) for line in path.read_text().splitlines())
    assert types_of(read_all(events.FileStore(path))) == types_of(read_all(events.FileStore(path, file_format=events.JSON_LINES)))
