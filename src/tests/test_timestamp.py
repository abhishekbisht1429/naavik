"""Tests for the timestamp that names checkpoint files."""

import re

from naavik.util import timestamp_str


def test_timestamp_str_has_expected_shape():
    assert re.fullmatch(r"\d{8}_\d{6}_\d{9}", timestamp_str())


def test_timestamp_str_reads_the_clock_once(monkeypatch):
    # 1.999999999 s after a second: one read gives that second and its
    # nanoseconds, never the next second with the earlier nanoseconds.
    import time

    reads = []

    def clock():
        reads.append(1)
        return 1_700_000_000_999_999_999

    monkeypatch.setattr(time, "time_ns", clock)
    monkeypatch.setattr(time, "time", lambda: 1_700_000_001.5)
    stamp = timestamp_str()
    assert len(reads) == 1
    expected = time.strftime("%Y%m%d_%H%M%S", time.localtime(1_700_000_000))
    assert stamp == f"{expected}_999999999"
