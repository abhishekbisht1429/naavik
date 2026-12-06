"""Events, cursors and references are data that round-trip through JSON;
every built-in event type does; and the type registry's rules."""

from __future__ import annotations

import ast
import dataclasses
import json
from pathlib import Path

import pytest

import naavik.events as events_package
from naavik import events

#: One example of every built-in event type.
BUILTIN_EXAMPLES = [
    events.WriterOpened(writer_id="w", epoch=2),
    events.StoreRepaired(bytes_dropped=17),
    events.WriterClosed(outcome="failed"),
    events.WriterAbandoned(),
    events.WriterConflicting(epochs=(1, 2)),
    events.LogMessage(origin="logging", rank=1, level="WARNING", name="naavik.engine",
                      message="slow data loader", filename="loader.py", lineno=12),
    events.OutputText(text="epoch 1\n"),
]


def test_every_builtin_event_type_has_an_example():
    builtin = {name for name, info in events.event_types().items()
               if info.cls.__module__ == "naavik.events.event_types"}
    assert {events.type_info(example).name for example in BUILTIN_EXAMPLES} == builtin


@pytest.mark.parametrize("data", BUILTIN_EXAMPLES, ids=lambda data: type(data).__name__)
def test_a_builtin_event_round_trips_through_json(data):
    info = events.type_info(data)
    event = events.Event(info.name, info.version, 1, 5, "2026-11-24T00:00:00.000+00:00",
                         events.RECORDED, json.loads(json.dumps(dataclasses.asdict(data))))
    again = events.Event.from_json(json.loads(json.dumps(event.as_json())))

    assert again == event
    decoded = events.decode(again)
    assert dataclasses.asdict(decoded) == json.loads(json.dumps(dataclasses.asdict(data)))


def test_a_reader_ignores_unknown_types_and_fields():
    unknown = events.Event("future.thing", 1, 1, 1, "t", events.RECORDED, {"x": 1})
    newer = events.Event("writer.closed", 2, 1, 2, "t", events.RECORDED,
                         {"outcome": "succeeded", "added_later": True})
    assert events.decode(unknown) is None
    assert events.decode(newer) == events.WriterClosed(outcome="succeeded")


def test_an_event_is_refused_when_it_is_not_one():
    with pytest.raises(ValueError):
        events.Event.from_json({"type": "writer.closed"})
    with pytest.raises(ValueError):
        events.Event("writer.closed", 1, 1, 1, "t", "guessed", {})


def test_a_cursor_round_trips_and_refuses_garbage():
    cursor = events.Cursor("file:1:2", 3, 40, 1234)
    assert events.Cursor.from_json(json.loads(json.dumps(cursor.as_json()))) == cursor
    with pytest.raises(ValueError):
        events.Cursor.from_json({"identity": "x"})


def test_event_type_names_and_classes_are_checked():
    with pytest.raises(ValueError):
        events.event_type("NoNamespace")
    with pytest.raises(ValueError):
        events.event_type("a.b", delivery="all", min_interval=1.0)

    with pytest.raises(TypeError):
        @events.event_type("test.mutable")
        @dataclasses.dataclass
        class Mutable:
            x: int

    with pytest.raises(ValueError, match="already registered"):
        @events.event_type("writer.closed")
        @dataclasses.dataclass(frozen=True)
        class Impostor:
            outcome: str


def test_the_events_package_imports_no_other_naavik_module():
    root = Path(events_package.__file__).parent
    for path in root.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            names = ([alias.name for alias in node.names] if isinstance(node, ast.Import)
                     else [node.module or ""] if isinstance(node, ast.ImportFrom) else [])
            for name in names:
                if name == "naavik" or name.startswith("naavik."):
                    assert name.startswith("naavik.events"), f"{path.name} imports {name}"


def test_type_patterns_that_are_all_whole_names_can_be_skipped_by_the_store():
    assert events.whole_type_names(["session.metrics", "checkpoint.saved"]) == {"session.metrics", "checkpoint.saved"}
    assert events.whole_type_names(["session.metrics", "checkpoint.*"]) is None
    assert events.whole_type_names(["run.[sf]*"]) is None
    assert events.whole_type_names([]) is None and events.whole_type_names(None) is None
