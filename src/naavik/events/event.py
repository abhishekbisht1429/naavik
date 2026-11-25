"""An event, the cursor that marks a reader's place, and a store's
declared guarantees."""

from __future__ import annotations

import datetime
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

#: `source` of an event a writer appended.
RECORDED = "recorded"
#: `source` of an event a view derived from state (never presented as recorded).
DERIVED = "derived"
#: The sources an event may have.
SOURCES = (RECORDED, DERIVED)


@dataclass(frozen=True)
class Event:
    type: str
    version: int
    #: Which writer: each `EventWriter` opening the store takes the next epoch.
    epoch: int
    #: 1, 2, ... in the store, without gaps (across epochs too).
    seq: int
    #: UTC, for display only (the clocks of different nodes differ).
    time: str
    source: str
    data: dict[str, Any]
    #: False when the event reached in-process readers but its durable
    #: copy failed to write. Not part of the recorded event.
    durable: bool = field(default=True, compare=False)

    def __post_init__(self):
        if self.source not in SOURCES:
            raise ValueError(f"an event's source is one of {SOURCES}; got {self.source!r}")

    @property
    def key(self) -> tuple[int, int]:
        """What identifies the event in its store: (epoch, seq)."""
        return self.epoch, self.seq

    def as_json(self) -> dict[str, Any]:
        return {"type": self.type, "version": self.version, "epoch": self.epoch,
                "seq": self.seq, "time": self.time, "source": self.source,
                "data": self.data}

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> "Event":
        try:
            return cls(type=raw["type"], version=raw["version"], epoch=raw["epoch"],
                       seq=raw["seq"], time=raw["time"], source=raw["source"],
                       data=dict(raw["data"]))
        except (KeyError, TypeError) as error:
            raise ValueError(f"not an event: {raw!r} ({error})") from None


def utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")


@dataclass(frozen=True)
class Cursor:
    """A reader's place in a store's events: just after event (epoch, seq) of the store
    with `identity`. `position` is the store's own hint (a byte offset) for
    finding that place quickly; a store replaced since (another identity)
    finds it again by seq."""

    identity: str
    epoch: int = 0
    seq: int = 0
    position: int = 0

    def as_json(self) -> dict[str, Any]:
        return {"identity": self.identity, "epoch": self.epoch, "seq": self.seq,
                "position": self.position}

    @classmethod
    def from_json(cls, raw: dict[str, Any]) -> "Cursor":
        try:
            return cls(identity=str(raw["identity"]), epoch=int(raw["epoch"]),
                       seq=int(raw["seq"]), position=int(raw["position"]))
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError(f"not a cursor: {raw!r} ({error})") from None


@dataclass(frozen=True)
class ReadResult:
    events: list[Event]
    #: Where the next read continues.
    cursor: Cursor
    #: True when the place asked for is older than the store keeps (its
    #: retention): `events` then start at the earliest it has.
    reset: bool = False


class Durability(str, Enum):
    """What a store's events survive."""

    PROCESS = "process"
    REBOOT = "until_reboot"
    DISK = "disk"


@dataclass(frozen=True)
class Guarantees:
    durability: Durability
    #: How many events the store keeps; None: all of them.
    retention: int | None = None


__all__ = ["Cursor", "DERIVED", "Durability", "Event", "Guarantees", "RECORDED",
           "ReadResult", "SOURCES", "utc_now"]
