"""An action's reports are operation events: in its operation's log for any
reader (the bridge), and printed from those same events on the command
line, exactly as before."""

from __future__ import annotations

import dataclasses
import json
import re

import pytest

from naavik import events
from naavik.launcher.actions.hosts import load_host
from naavik.launcher.actions.missions import compile_mission, launch_mission
from naavik.launcher.__main__ import check_upload_source
from naavik.launcher.actions.reporting import (
    ConsoleReporter, OperationInfo, OperationNote, OperationProgress, OperationReporter,
    OperationWarning, RecordingReporter, print_operation_event,
)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.launcher.test_actions import _Facts, host  # noqa: F401 (fixture)

EXAMPLES = [OperationProgress("staging"), OperationInfo("4 experiments"),
            OperationNote("about the setup", diagnostic=True), OperationWarning("careful")]


def _reports(log) -> list:
    return [events.decode(event) for event in log_events(log)
            if event.type.startswith("operation.")]


def log_events(store):
    collected, cursor = [], None
    while True:
        result = store.read(cursor)
        collected.extend(result.events)
        cursor = result.cursor
        if not result.events:
            return collected


def _report_all(reporter):
    reporter.progress("staging")
    reporter.info("4 experiments")
    reporter.note("about the setup", diagnostic=True)
    reporter.warning("careful")


def test_reports_go_to_the_operation_log_in_order():
    store = events.MemoryStore()
    with events.EventWriter(store) as log:
        _report_all(OperationReporter(log))
    assert _reports(store) == EXAMPLES


def test_a_launch_reports_into_its_operation_log(host, tmp_path):
    mission_file, selection, _, _ = host
    path = tmp_path / "operation.jsonl"
    recorded = RecordingReporter()
    with events.EventWriter(events.FileStore(path)) as log:
        report = OperationReporter(log, listeners=[recorded._keep])
        profile = load_host(selection, report)
        mission = compile_mission(mission_file, profile, facts_for=_Facts, report=report)
        assert launch_mission(profile, mission, review=lambda plan, summary: True,
                              report=report, content_of=check_upload_source).submitted

    from_log = _reports(events.FileStore(path))
    assert [recorded_event.text for recorded_event in recorded.events] == \
        [data.text for data in from_log]
    assert any(isinstance(data, OperationProgress) for data in from_log)


def _stamped(text: str) -> str:
    return re.sub(r"^\[\d\d:\d\d:\d\d\] ", "[time] ", text, flags=re.M)


def test_the_console_prints_events_read_back_from_a_log_as_it_prints_live(capsys):
    _report_all(ConsoleReporter())
    live = capsys.readouterr()

    store = events.MemoryStore()
    with events.EventWriter(store) as log:
        _report_all(OperationReporter(log))
    for data in _reports(store):
        print_operation_event(data)
    replayed = capsys.readouterr()

    assert (_stamped(replayed.out), replayed.err) == (_stamped(live.out), live.err)
    assert _stamped(live.out) == "[time] staging\n4 experiments\n"


def test_a_console_reporter_with_a_log_prints_and_records(capsys):
    store = events.MemoryStore()
    with events.EventWriter(store) as log:
        ConsoleReporter(log).warning("careful")
    assert capsys.readouterr().err == "warning: careful\n"
    assert _reports(store) == [OperationWarning("careful")]


def test_a_recording_reporter_with_a_log_keeps_and_records():
    store = events.MemoryStore()
    with events.EventWriter(store) as log:
        report = RecordingReporter(log=log)
        report.note("c", diagnostic=True)
    assert [(e.kind, e.text, e.diagnostic) for e in report.events] == [("note", "c", True)]
    assert _reports(store) == [OperationNote("c", diagnostic=True)]


@pytest.mark.parametrize("data", EXAMPLES, ids=lambda data: type(data).__name__)
def test_every_operation_event_round_trips_through_json(data):
    info = events.type_info(data)
    event = events.Event(info.name, info.version, 1, 1, "t", events.RECORDED,
                         dataclasses.asdict(data))
    again = events.Event.from_json(json.loads(json.dumps(event.as_json())))
    assert events.decode(again) == data


def test_the_console_refuses_what_is_not_an_operation_event():
    with pytest.raises(TypeError):
        print_operation_event(events.WriterClosed("succeeded"))
