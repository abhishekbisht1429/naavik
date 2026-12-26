"""A file's text is parsed again only when the file changed, and every
caller gets its own copy of what was parsed."""

import json
import os

import pytest

from naavik import file_stamps


class Counting:
    """A parser that counts how often it is asked."""

    def __init__(self):
        self.calls = 0

    def __call__(self, text):
        self.calls += 1
        return json.loads(text)


def written(path, value, *, times=None):
    path.write_text(json.dumps(value), encoding="utf-8")
    if times is not None:
        os.utime(path, ns=times)
    return str(path)


def test_an_unchanged_file_is_parsed_once_and_each_caller_gets_its_own_copy(tmp_path):
    parse = Counting()
    path = written(tmp_path / "a.json", {"lr": [0.1, 0.2]})
    first = file_stamps.parsed(path, parse)
    first["lr"].append("changed by its caller")
    again = file_stamps.parsed(path, parse)
    assert again == {"lr": [0.1, 0.2]} and parse.calls == 1


def test_a_changed_replaced_or_removed_file_is_read_again(tmp_path):
    parse = Counting()
    path = written(tmp_path / "a.json", {"lr": 1}, times=(1_000_000_000, 1_000_000_000))
    assert file_stamps.parsed(path, parse) == {"lr": 1}
    # The same size, another modification time: changed.
    assert file_stamps.parsed(written(tmp_path / "a.json", {"lr": 2}, times=(2_000_000_000, 2_000_000_000)),
                              parse) == {"lr": 2}
    # Replaced by another file (another inode), even with the same time and size.
    other = written(tmp_path / "b.json", {"lr": 3}, times=(2_000_000_000, 2_000_000_000))
    os.replace(other, path)
    assert file_stamps.parsed(path, parse) == {"lr": 3} and parse.calls == 3
    os.remove(path)
    with pytest.raises(OSError):
        file_stamps.parsed(path, parse)


def test_another_parser_of_the_same_file_parses_it_itself(tmp_path):
    path = written(tmp_path / "a.json", [1, 2])
    assert file_stamps.parsed(path, json.loads) == [1, 2]
    assert file_stamps.parsed(path, lambda text: len(text)) == len("[1, 2]")


def test_what_cannot_be_parsed_raises_each_time_and_is_not_kept(tmp_path):
    parse = Counting()
    path = tmp_path / "a.json"
    path.write_text("{not json", encoding="utf-8")
    for _ in range(2):
        with pytest.raises(ValueError):
            file_stamps.parsed(str(path), parse)
    assert parse.calls == 2


def test_the_kept_files_are_bounded_by_their_size(tmp_path, monkeypatch):
    monkeypatch.setattr(file_stamps, "KEPT_BYTES", 200)
    parse = Counting()
    paths = [written(tmp_path / f"{index}.json", list(range(20))) for index in range(4)]
    for path in paths:
        file_stamps.parsed(path, parse)
    file_stamps.parsed(paths[-1], parse)            # the newest is still kept
    assert parse.calls == 4
    file_stamps.parsed(paths[0], parse)             # the oldest was forgotten
    assert parse.calls == 5


def test_a_folders_stamp_changes_when_a_file_under_it_is_written_added_or_removed(tmp_path):
    (tmp_path / "run" / "events").mkdir(parents=True)
    log = tmp_path / "run" / "events" / "log"
    log.write_text("one")
    stamps = [file_stamps.tree_stamp(tmp_path / "run")]

    assert file_stamps.tree_stamp(tmp_path / "run") == stamps[0]
    log.write_text("one, two")
    stamps.append(file_stamps.tree_stamp(tmp_path / "run"))
    (tmp_path / "run" / "more").write_text("")
    stamps.append(file_stamps.tree_stamp(tmp_path / "run"))
    log.unlink()
    stamps.append(file_stamps.tree_stamp(tmp_path / "run"))

    assert len(set(stamps)) == 4
    assert file_stamps.tree_stamp(tmp_path / "missing") is None and file_stamps.tree_stamp(tmp_path / "run" / "more") is None


def test_a_closed_folder_is_stamped_by_what_is_added_to_it_not_by_what_its_files_hold(tmp_path):
    kept = tmp_path / "run" / "checkpoints"
    kept.mkdir(parents=True)
    (kept / "step_1.pt").write_bytes(b"weights")
    before = file_stamps.tree_stamp(tmp_path / "run", closed=("checkpoints",))

    (kept / "step_1.pt").write_bytes(b"weights, written again")
    assert file_stamps.tree_stamp(tmp_path / "run", closed=("checkpoints",)) == before
    assert file_stamps.tree_stamp(tmp_path / "run") != before

    (kept / "step_2.pt").write_bytes(b"more")
    assert file_stamps.tree_stamp(tmp_path / "run", closed=("checkpoints",)) != before
