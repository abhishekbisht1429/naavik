"""Reading only the end of a long output: `TextOutputStore.tail_cursor`."""

import pytest

from naavik import events


def tail_text(path, length) -> str:
    store = events.TextOutputStore(path, chunk_bytes=7)
    reader, cursor, text = events.EventReader(store), store.tail_cursor(length), ""
    while (result := reader.read(cursor)).events:
        text += "".join(event.data["text"] for event in result.events)
        cursor = result.cursor
    return text


def test_the_tail_starts_at_a_lines_start(tmp_path):
    path = tmp_path / "out.log"
    path.write_bytes(b"first line\nsecond line\nthird\n")
    assert tail_text(path, 14) == "third\n"          # "line\nthird\n" and a bit
    assert tail_text(path, 13) == "third\n"


def test_output_no_longer_than_the_tail_is_read_whole(tmp_path):
    path = tmp_path / "out.log"
    path.write_bytes(b"short\n")
    store = events.TextOutputStore(path)
    assert store.tail_cursor(6) is None and store.tail_cursor(100) is None
    assert tail_text(path, 6) == "short\n"


def test_output_not_written_yet_is_read_from_the_start(tmp_path):
    store = events.TextOutputStore(tmp_path / "not-yet.log")
    assert store.tail_cursor(10) is None


def test_a_tail_without_a_newline_starts_at_a_character(tmp_path):
    path = tmp_path / "out.log"
    path.write_bytes("progress ééé\r50%\r60%".encode())       # tqdm: no newline
    assert tail_text(path, 13) == "éé\r50%\r60%"            # 13 bytes start inside the first é


def test_a_tail_follows_what_is_written_after_it(tmp_path):
    path = tmp_path / "out.log"
    path.write_bytes(b"old\nnew\n")
    store = events.TextOutputStore(path)
    cursor = store.tail_cursor(4)
    with path.open("ab") as handle:
        handle.write(b"more\n")
    result = events.EventReader(store).read(cursor)
    assert "".join(event.data["text"] for event in result.events) == "new\nmore\n"
    assert not result.reset


def test_a_negative_tail_is_refused(tmp_path):
    with pytest.raises(ValueError, match="0 or more"):
        events.TextOutputStore(tmp_path / "out.log").tail_cursor(-1)
