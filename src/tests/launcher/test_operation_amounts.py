"""How far a long step of an action is (`operation.amount_done`): told by
`AmountProgress` (quiet for a quick step, then throttled, then its last
report), kept in an operation's log, drawn by the command line, and passed
on when a prepared action is prepared again."""

from __future__ import annotations

import dataclasses
import io
import json
import time

from naavik import events
from naavik.launcher.actions.preparing import progress_only
from naavik.launcher.actions.reporting import (
    AmountActivity,
    AmountLine,
    AmountProgress,
    OperationAmountDone,
    OperationReporter,
    RecordingReporter,
    describe_amount,
    print_operation_event,
)


class FakeClock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class Stream(io.StringIO):
    def __init__(self, tty: bool):
        super().__init__()
        self.tty = tty

    def isatty(self):
        return self.tty


EXAMPLE = OperationAmountDone("check_upload_source", "/data/imagenet", 3, 10, "files", bytes_done=3072,
                              elapsed_seconds=2.5, finished=False, details={"newly_hashed": 1})


def _walk(progress, clock, files: int, seconds_per_file: float, *, hashed: int | None = 0) -> None:
    for done in range(1, files + 1):
        clock.now = done * seconds_per_file
        progress("/data/imagenet", done, files, done * 1024, hashed)


def test_an_amount_round_trips_through_json():
    info = events.type_info(EXAMPLE)
    event = events.Event(info.name, info.version, 1, 1, "t", events.RECORDED, dataclasses.asdict(EXAMPLE))
    again = events.Event.from_json(json.loads(json.dumps(event.as_json())))
    assert info.name == "operation.amount_done"
    assert events.decode(again) == EXAMPLE


def test_a_quick_step_tells_nothing():
    clock, report = FakeClock(), RecordingReporter()
    _walk(AmountProgress(report.amount_done, AmountActivity.CHECK_UPLOAD_SOURCE, delay=1.0, clock=clock),
          clock, files=5, seconds_per_file=0.1)
    assert report.amounts == []


def test_a_long_step_is_told_throttled_and_ends_with_its_last_amount():
    clock, report = FakeClock(), RecordingReporter()
    progress = AmountProgress(report.amount_done, AmountActivity.CHECK_UPLOAD_SOURCE,
                              delay=1.0, interval=5.0, clock=clock)
    _walk(progress, clock, files=100, seconds_per_file=0.5, hashed=7)
    told = report.amounts
    assert told[0].done == 3 and told[0].elapsed_seconds == 1.0      # first after the delay
    assert 9 <= len(told) <= 12                                      # about one per 5 s over 50 s
    last = told[-1]
    assert (last.done, last.total, last.finished, last.bytes_done) == (100, 100, True, 100 * 1024)
    assert last.details == {"newly_hashed": 7} and last.activity == "check_upload_source"
    assert [amount.finished for amount in told].count(True) == 1


def test_amounts_go_to_the_operation_log_in_order():
    store = events.MemoryStore()
    clock = FakeClock()
    with events.EventWriter(store) as log:
        report = OperationReporter(log)
        report.progress("staging")
        _walk(AmountProgress(report.amount_done, AmountActivity.CHECK_UPLOAD_SOURCE, delay=0.0,
                             interval=0.0, clock=clock), clock, files=3, seconds_per_file=1.0)
    collected, cursor = [], None
    while (result := store.read(cursor)).events:
        collected.extend(result.events)
        cursor = result.cursor
    amounts = [events.decode(event) for event in collected if event.type == "operation.amount_done"]
    assert [amount.done for amount in amounts] == [1, 2, 3]
    assert [event.type for event in collected if event.type.startswith("operation.")][0] == "operation.progress"


def test_the_command_line_rewrites_one_line_on_a_terminal():
    stream = Stream(tty=True)
    line = AmountLine(stream)
    line(dataclasses.replace(EXAMPLE, done=1))
    line(dataclasses.replace(EXAMPLE, done=10, finished=True, elapsed_seconds=4.0))
    text = stream.getvalue()
    assert text.count("\r\033[K") == 2 and text.endswith("done in 4s\n")
    assert "[hpc] checking /data/imagenet (upload source): 10/10 files, 3.0 KiB" in text


def test_the_command_line_logs_lines_without_a_terminal():
    stream, clock = Stream(tty=False), FakeClock()
    line = AmountLine(stream, log_interval=10.0, clock=clock)
    for second in range(0, 31):
        clock.now = second
        line(dataclasses.replace(EXAMPLE, done=second + 1, total=31, finished=second == 30,
                                 elapsed_seconds=float(second)))
    lines = stream.getvalue().splitlines()
    assert len(lines) == 4                                           # 0 s, 10 s, 20 s, and the last at 30 s
    assert lines[-1].endswith("31/31 files, 3.0 KiB (1 hashed, 30 unchanged since the last run), done in 30s")


def test_the_console_draws_amounts_and_says_what_other_steps_count(capsys):
    print_operation_event(dataclasses.replace(EXAMPLE, target="/data/first-of-its-name", finished=True))
    assert "[hpc] checking /data/first-of-its-name (upload source)" in capsys.readouterr().err
    other = OperationAmountDone("convert", "imagenet", 5, None, "shards")
    assert describe_amount(other) == "convert imagenet: 5 shards"


def test_preparing_again_passes_amounts_on():
    report = RecordingReporter()
    again = progress_only(report)
    again.amount_done(EXAMPLE)
    again.info("found again, not told twice")
    assert report.amounts == [EXAMPLE] and report.events == []


def test_checking_an_upload_source_tells_its_reporter(tmp_path, monkeypatch):
    from naavik.launcher import __main__ as cli
    from naavik.launcher.compile.content import HashCache, content_summary

    data = tmp_path / "data"
    data.mkdir()
    for number in range(3):
        (data / f"{number}.bin").write_bytes(bytes([number]) * 10)
    clock = iter(range(0, 1000, 2))           # every reading of the clock 2 s later
    report = RecordingReporter()
    with monkeypatch.context() as patched:
        patched.setattr(time, "monotonic", lambda: next(clock))
        summary = cli.check_upload_source(str(data), report, cache_path=tmp_path / "cache.sqlite3")

    assert summary == content_summary(str(data), HashCache(tmp_path / "other.sqlite3"))
    assert report.amounts[-1].finished and report.amounts[-1].done == 3
    assert report.amounts[-1].details == {"newly_hashed": 3}
