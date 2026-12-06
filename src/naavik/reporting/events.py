"""Reading the scalars of one TensorBoard event file, every record of it.

TensorBoard's `EventAccumulator` is not used: by default it keeps a
10 000-point sample per tag, drops points when a step goes backwards (which
every resume does), and only logs a warning when a file is truncated or
corrupt. Here every record is read, nothing is dropped, and a damaged file
says where it is damaged.

The file is a sequence of records: an 8-byte little-endian length, the
masked CRC-32C of those 8 bytes, the serialized `Event`, and its masked
CRC-32C.
"""

from __future__ import annotations

import os
import struct
import threading
from collections import OrderedDict
from dataclasses import dataclass, field

#: The plugin TensorBoard writes tensor-valued scalars under.
_SCALARS_PLUGIN = "scalars"


@dataclass(frozen=True)
class Point:
    step: int
    value: float
    wall_time: float


@dataclass
class EventFileScalars:
    """The scalars of one event file, in the order they were written.

    `damage` describes why reading stopped before the end of the file
    (truncated or corrupt record), or is None when the whole file was read.
    """

    path: str
    scalars: dict[str, list[Point]] = field(default_factory=dict)
    records: int = 0
    damage: str | None = None

    @property
    def first_wall_time(self) -> float | None:
        times = [points[0].wall_time for points in self.scalars.values() if points]
        return min(times) if times else None


#: The most points the event files read are remembered by (the oldest
#: files read are forgotten first).
REMEMBERED_POINTS = 2_000_000

_remembered: OrderedDict[str, tuple[tuple[int, ...], EventFileScalars]] = OrderedDict()
_remembered_points = 0
_remembering = threading.Lock()


def read_event_file(path: str) -> EventFileScalars:
    # Needs tensorboard (`naavik.components.optional.tensorboard_installed`); ImportError without it.
    """Every scalar in the event file at `path`.

    Raises OSError when the file cannot be opened; a damaged record ends
    the read and is reported in `damage`, with what came before it kept.
    A file read before, the same file (inode), size and times since, is not
    read again (up to `REMEMBERED_POINTS` points are remembered); each call
    gives its own copy.
    """
    global _remembered_points
    status = os.stat(path)
    key = os.path.abspath(path)
    version = (status.st_ino, status.st_size, status.st_mtime_ns, status.st_ctime_ns)
    with _remembering:
        found = _remembered.get(key)
        if found is not None and found[0] == version:
            _remembered.move_to_end(key)
            return _copy(found[1])
    result = _read_event_file(path)
    points = _points(result)
    with _remembering:
        if (old := _remembered.pop(key, None)) is not None:
            _remembered_points -= _points(old[1])
        if points <= REMEMBERED_POINTS:
            _remembered[key] = (version, result)
            _remembered_points += points
        while _remembered_points > REMEMBERED_POINTS:
            _, (_, forgotten) = _remembered.popitem(last=False)
            _remembered_points -= _points(forgotten)
    return _copy(result)


def _points(scalars: EventFileScalars) -> int:
    return sum(len(points) for points in scalars.scalars.values())


def _copy(scalars: EventFileScalars) -> EventFileScalars:
    return EventFileScalars(path=scalars.path,
                            scalars={tag: list(points) for tag, points in scalars.scalars.items()},
                            records=scalars.records, damage=scalars.damage)


def _read_event_file(path: str) -> EventFileScalars:
    from tensorboard.compat.proto import event_pb2      # optional: naavik[tensorboard]

    with open(path, "rb") as handle:
        data = handle.read()
    result = EventFileScalars(path=path)
    # A tensor-valued scalar carries its plugin only in the first value
    # of its tag.
    plugins: dict[str, str] = {}
    offset = 0
    size = len(data)
    while offset < size:
        damage = _record_damage(data, offset)
        if damage is not None:
            result.damage = (
                f"{damage} at byte {offset} of {size}; the "
                f"{size - offset} byte(s) from there were not read"
            )
            break
        (length,) = struct.unpack_from("<Q", data, offset)
        payload = data[offset + 12: offset + 12 + length]
        offset += 12 + length + 4
        try:
            event = event_pb2.Event.FromString(payload)
        except Exception as error:  # protobuf raises its own DecodeError
            result.damage = (
                f"record {result.records + 1} is not an Event ({error}); "
                f"the {size - offset} byte(s) after it were not read"
            )
            break
        result.records += 1
        if not event.HasField("summary"):
            continue
        for value in event.summary.value:
            number = _scalar(value, plugins)
            if number is not None:
                result.scalars.setdefault(value.tag, []).append(
                    Point(int(event.step), number, float(event.wall_time))
                )
    return result


def _record_damage(data: bytes, offset: int) -> str | None:
    """Why the record at `offset` cannot be read, or None when it can."""
    from tensorboard.compat.tensorflow_stub.pywrap_tensorflow import masked_crc32c

    size = len(data)
    if size - offset < 12:
        return "truncated record header"
    header = data[offset: offset + 8]
    (header_crc,) = struct.unpack_from("<I", data, offset + 8)
    if masked_crc32c(header) != header_crc:
        return "corrupt record header (CRC mismatch)"
    (length,) = struct.unpack_from("<Q", data, offset)
    end = offset + 12 + length
    if end + 4 > size:
        return "truncated record"
    (payload_crc,) = struct.unpack_from("<I", data, end)
    if masked_crc32c(data[offset + 12: end]) != payload_crc:
        return "corrupt record (CRC mismatch)"
    return None


def _scalar(value, plugins: dict[str, str]) -> float | None:
    """The number a summary value holds, when it is a scalar."""
    kind = value.WhichOneof("value")
    if kind == "simple_value":
        return float(value.simple_value)
    if value.HasField("metadata") and value.metadata.plugin_data.plugin_name:
        plugins[value.tag] = value.metadata.plugin_data.plugin_name
    if kind != "tensor" or plugins.get(value.tag) != _SCALARS_PLUGIN:
        return None
    from tensorboard.util import tensor_util

    array = tensor_util.make_ndarray(value.tensor)
    if array.size != 1:
        return None
    return float(array.reshape(()))
