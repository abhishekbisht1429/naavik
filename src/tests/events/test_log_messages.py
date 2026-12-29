"""`LogMessageHandler`: Python's `logging` records and warnings become
`log.message` events, while what they print stays as it was."""

from __future__ import annotations

import contextlib
import logging
import warnings

import pytest

from naavik import events


@contextlib.contextmanager
def plain_root_logger():
    """The root logger as a plain script has it: no handlers, so a record
    with no other handler falls back to stderr. (pytest adds its own
    handlers when each test starts, so a fixture is too early.)"""
    root = logging.getLogger()
    saved, root.handlers = root.handlers, []
    try:
        yield
    finally:
        root.handlers = saved


@pytest.fixture
def shown_warnings():
    """`warnings.showwarning` replaced by one that records what it shows."""
    shown, saved = [], warnings.showwarning
    warnings.showwarning = lambda message, category, *rest, **kw: shown.append(
        (str(message), category))
    with warnings.catch_warnings():
        warnings.simplefilter("always")
        yield shown
    warnings.showwarning = saved


def recording(**options):
    store = events.MemoryStore()
    writer = events.EventWriter(store)
    return store, writer, events.LogMessageHandler(writer, **options)


def messages(store, writer) -> list:
    writer.close()
    found = events.EventReader(store).read(None).events
    return [events.decode(e) for e in found if e.type == "log.message"]


def test_a_logging_record_and_a_warning_become_log_messages(shown_warnings):
    with plain_root_logger():
        store, writer, handler = recording(rank=1)
        with handler:
            logging.getLogger("lm.loader").error("slow %s", "data")
            warnings.warn("old option", DeprecationWarning)

        logged, warned = messages(store, writer)
        assert (logged.origin, logged.rank, logged.level, logged.name, logged.message) == (
            "logging", 1, "ERROR", "lm.loader", "slow data")
        assert (warned.origin, warned.rank, warned.level, warned.name, warned.message) == (
            "warnings", 1, "WARNING", "DeprecationWarning", "old option")
        assert logged.filename == warned.filename == __file__
        assert logged.lineno > 0 and warned.lineno == logged.lineno + 1


def test_what_was_printed_is_printed_unchanged(shown_warnings, capsys):
    with plain_root_logger():
        def produce():
            logging.getLogger("lm.print").warning("shown on stderr")
            warnings.warn("shown as before", UserWarning)

        produce()
        before = capsys.readouterr().err
        store, writer, handler = recording()
        with handler:
            produce()

        assert capsys.readouterr().err == before == "shown on stderr\n"
        assert shown_warnings == [("shown as before", UserWarning)] * 2     # the original ran
        assert len(messages(store, writer)) == 2


def test_a_record_another_handler_takes_is_not_printed_again(capsys):
    target = logging.getLogger("lm.handled")
    seen = []
    other = logging.Handler()
    other.emit = seen.append
    target.addHandler(other)
    store, writer, handler = recording()
    try:
        with handler:
            target.warning("handled elsewhere")
    finally:
        target.removeHandler(other)
    assert [record.getMessage() for record in seen] == ["handled elsewhere"]
    assert "handled elsewhere" not in capsys.readouterr().err
    assert [m.message for m in messages(store, writer)] == ["handled elsewhere"]


def test_records_below_the_record_level_are_not_recorded_but_still_printed(capsys):
    with plain_root_logger():
        store, writer, handler = recording(record_level=logging.ERROR)
        logger = logging.getLogger("lm.levels")
        logger.setLevel(logging.INFO)
        with handler:
            logger.info("info")
            logger.warning("warning")
            logger.error("error")
        logger.setLevel(logging.NOTSET)
        assert [m.message for m in messages(store, writer)] == ["error"]
        assert capsys.readouterr().err == "warning\nerror\n"     # as without the handler


def test_a_repeat_is_recorded_once_and_the_summary_counts_it(capsys):
    with plain_root_logger():
        store, writer, handler = recording()
        with handler:
            for _ in range(3):
                logging.getLogger("lm.repeat").warning("again")
        recorded = messages(store, writer)
        assert [m.message for m in recorded[:-1]] == ["again"]
        summary = recorded[-1]
        assert summary.name == events.log_messages.SUMMARY_LOGGER
        assert "2 repeated" in summary.message
        assert capsys.readouterr().err == "again\n" * 3          # the summary is not printed


def test_a_flood_is_cut_to_the_rate_and_counted():
    now = [0.0]
    store, writer, handler = recording(burst=3, per_second=2.0, clock=lambda: now[0])
    target = logging.getLogger("lm.flood")
    target.addHandler(logging.NullHandler())          # keep the flood off stderr
    try:
        with handler:
            for index in range(5):
                target.warning("burst %d", index)
            now[0] = 1.0                                  # two more allowed after a second
            for index in range(5):
                target.warning("later %d", index)
    finally:
        target.handlers.clear()
    recorded = messages(store, writer)
    assert [m.message for m in recorded[:-1]] == [
        "burst 0", "burst 1", "burst 2", "later 0", "later 1"]
    assert "5 over the rate limit" in recorded[-1].message


def test_captured_warnings_are_recorded_once(shown_warnings):
    with plain_root_logger():
        logging.captureWarnings(True)
        try:
            store, writer, handler = recording()
            with handler:
                warnings.warn("captured", UserWarning)
        finally:
            logging.captureWarnings(False)
        assert [(m.origin, m.message) for m in messages(store, writer)] == [("warnings", "captured")]


def test_uninstalling_restores_logging_and_warnings_as_they_were(shown_warnings):
    before_handlers, before_show = list(logging.getLogger().handlers), warnings.showwarning
    store, writer, handler = recording()
    handler.install()
    with pytest.raises(RuntimeError, match="already installed"):
        handler.install()
    handler.uninstall()
    handler.uninstall()                                  # twice does nothing

    assert logging.getLogger().handlers == before_handlers
    assert warnings.showwarning is before_show
    logging.getLogger("lm.after").warning("not recorded")
    assert messages(store, writer) == []


def test_a_log_message_names_its_origin():
    with pytest.raises(ValueError, match="origin is one of"):
        events.LogMessage("print", None, "WARNING", "x", "message", "file.py", 1)
