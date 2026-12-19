"""`naavik.version_tree`, through `VersionTree`, against every store
(`conftest.STORES`): recorded versions, undo/redo steps read from the
history, kinds and subjects kept apart, one writer at a time."""

from __future__ import annotations

import multiprocessing
import os
import threading

import pytest

from datetime import timedelta

from naavik.version_tree import (
    FIRST_RECORDED,
    OUTSIDE_CHANGE,
    Move,
    UnknownVersion,
    VersionTree,
    VersionTreeError,
)
from tests.version_tree.conftest import SHARED_BETWEEN_PROCESSES


def written(tree: VersionTree, version, paths):
    return tree.contents(version.id, paths)


def test_nothing_is_recorded_until_something_is(tree):
    assert tree.versions() == []
    assert tree.latest() is None
    assert tree.steps(["a.yaml"]).undo is None


def test_a_recording_keeps_its_contents_origin_and_summary(tree):
    version = tree.record({"a.yaml": b"a: 1\n", "shared/b.yaml": b"b: 1\n"}, origin="canvas", summary="set a")
    assert version is not None
    assert (version.origin, version.summary, set(version.files)) == ("canvas", "set a", {"a.yaml", "shared/b.yaml"})
    assert version.parent is None
    assert written(tree, version, ["a.yaml", "shared/b.yaml"]) == {"a.yaml": b"a: 1\n", "shared/b.yaml": b"b: 1\n"}
    assert tree.latest() == version


def test_recording_what_is_already_there_records_nothing(tree):
    first = tree.record({"a.yaml": b"a: 1\n"}, origin="canvas", summary="set a")
    assert tree.record({"a.yaml": b"a: 1\n"}, origin="canvas", summary="again") is None
    assert tree.record({}, origin="canvas", summary="nothing") is None
    assert tree.versions() == [first]


def test_a_removed_path_is_not_there_in_its_version_and_was_in_the_one_before(tree):
    first = tree.record({"a.yaml": b"a: 1\n", "b.yaml": b"b: 1\n"}, origin="canvas", summary="both")
    second = tree.record({"b.yaml": None}, origin="canvas", summary="remove b")
    assert second.files == ("b.yaml",)
    assert tree.content(second.id, "b.yaml") is None
    assert tree.content(second.id, "a.yaml") == b"a: 1\n"
    assert tree.content(first.id, "b.yaml") == b"b: 1\n"
    # Removing what was never recorded is no change.
    assert tree.record({"never.yaml": None}, origin="canvas", summary="none") is None


def test_versions_are_newest_first_in_pages_and_by_path(tree):
    made = [tree.record({"a.yaml" if i % 2 else "b.yaml": f"n: {i}\n".encode()}, origin="canvas", summary=f"v{i}")
            for i in range(5)]
    assert [v.summary for v in tree.versions()] == ["v4", "v3", "v2", "v1", "v0"]
    assert [v.summary for v in tree.versions(limit=2)] == ["v4", "v3"]
    assert [v.summary for v in tree.versions(limit=2, before=made[3].id)] == ["v2", "v1"]
    assert tree.versions(before=made[0].id) == []
    assert [v.summary for v in tree.versions(paths=["a.yaml"])] == ["v3", "v1"]
    assert [v.parent for v in tree.versions()][:-1] == [v.id for v in reversed(made)][1:]
    with pytest.raises(VersionTreeError):
        tree.versions(limit=0)


def test_an_unknown_version_is_said_so(tree):
    with pytest.raises(UnknownVersion):
        tree.version("0123abcd")
    tree.record({"a.yaml": b"a\n"}, origin="canvas", summary="a")
    for bad in ("0123abcd", "not a version", "", "HEAD~1"):
        with pytest.raises(UnknownVersion):
            tree.version(bad)


def test_paths_must_be_relative_and_inside(tree):
    for bad in ("/etc/passwd", "../out.yaml", "a/../../b", ".git/config", "", "a\\b"):
        with pytest.raises(VersionTreeError):
            tree.record({bad: b"x"}, origin="canvas", summary="bad")
    with pytest.raises(VersionTreeError):
        tree.record({"a.yaml": b"x"}, origin="two\nlines", summary="bad")
    # A path with pattern characters is just a path.
    version = tree.record({"a[1]*.yaml": b"x\n"}, origin="canvas", summary="odd name")
    assert tree.content(version.id, "a[1]*.yaml") == b"x\n"


def test_differences_between_versions_and_to_given_contents(tree):
    first = tree.record({"a.yaml": b"a: 1\nb: 2\n", "c.yaml": b"c\n"}, origin="canvas", summary="first")
    second = tree.record({"a.yaml": b"a: 1\nb: 3\n", "c.yaml": None, "d.yaml": b"d\n"},
                         origin="canvas", summary="second")
    changes = {change.path: change for change in tree.difference(first.id, second.id)}
    assert set(changes) == {"a.yaml", "c.yaml", "d.yaml"}
    assert "-b: 2" in changes["a.yaml"].difference and "+b: 3" in changes["a.yaml"].difference
    assert (changes["c.yaml"].before_exists, changes["c.yaml"].after_exists) == (True, False)
    assert (changes["d.yaml"].before_exists, changes["d.yaml"].after_exists) == (False, True)
    assert [c.path for c in tree.difference(first.id, second.id, paths=["d.yaml"])] == ["d.yaml"]
    now = tree.difference_to(second.id, {"a.yaml": b"a: 1\nb: 4\n", "d.yaml": b"d\n"})
    assert [c.path for c in now] == ["a.yaml"] and "+b: 4" in now[0].difference


def test_undo_brings_back_what_the_newest_change_replaced_and_redo_reapplies_it(tree):
    tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="one")
    two = tree.record({"s.yaml": b"v: 2\n", "shared.yaml": b"x: 1\n"}, origin="canvas", summary="two")
    steps = tree.steps(["s.yaml"])
    assert steps.undo.version == two and steps.redo is None
    assert steps.undo.contents == {"s.yaml": b"v: 1\n", "shared.yaml": None}
    assert steps.undo.expected == {"s.yaml": b"v: 2\n", "shared.yaml": b"x: 1\n"}

    tree.record(steps.undo.contents, origin="canvas", summary="undo", undoes=two.id)
    steps = tree.steps(["s.yaml"])
    assert steps.undo.version.summary == "one"
    assert steps.redo.version == two
    assert steps.redo.contents == {"s.yaml": b"v: 2\n", "shared.yaml": b"x: 1\n"}
    assert steps.redo.expected == {"s.yaml": b"v: 1\n", "shared.yaml": None}

    tree.record(steps.redo.contents, origin="canvas", summary="redo", redoes=two.id)
    steps = tree.steps(["s.yaml"])
    assert steps.undo.version == two and steps.redo is None


def test_a_new_change_after_an_undo_clears_redo(tree):
    tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="one")
    two = tree.record({"s.yaml": b"v: 2\n"}, origin="canvas", summary="two")
    tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="undo", undoes=two.id)
    tree.record({"s.yaml": b"v: 3\n"}, origin="canvas", summary="three")
    steps = tree.steps(["s.yaml"])
    assert steps.undo.version.summary == "three" and steps.redo is None


def test_undo_goes_back_step_by_step_to_the_first_change(tree):
    first = tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="one")
    two = tree.record({"s.yaml": b"v: 2\n"}, origin="canvas", summary="two")
    tree.record(tree.steps(["s.yaml"]).undo.contents, origin="canvas", summary="undo two", undoes=two.id)
    steps = tree.steps(["s.yaml"])
    assert steps.undo.version == first and steps.undo.contents == {"s.yaml": None}
    tree.record(steps.undo.contents, origin="canvas", summary="undo one", undoes=first.id)
    steps = tree.steps(["s.yaml"])
    assert steps.undo is None and steps.redo.version == first


def test_undo_stops_at_an_outside_change(tree):
    tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="one")
    found = tree.record_found({"s.yaml": b"v: edited by hand\n"})
    assert found.origin == OUTSIDE_CHANGE
    steps = tree.steps(["s.yaml"])
    assert steps.undo is None and steps.barrier == found
    later = tree.record({"s.yaml": b"v: 2\n"}, origin="canvas", summary="two")
    steps = tree.steps(["s.yaml"])
    assert steps.undo.version == later and steps.barrier is None
    assert steps.undo.contents == {"s.yaml": b"v: edited by hand\n"}


def test_steps_only_follow_versions_writing_the_paths_asked(tree):
    tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="mine")
    tree.record({"other.yaml": b"o: 1\n"}, origin="canvas", summary="someone else's")
    assert tree.steps(["s.yaml"]).undo.version.summary == "mine"
    assert tree.steps(["other.yaml"]).undo.version.summary == "someone else's"


def test_a_restore_is_a_change_that_can_be_undone(tree):
    first = tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="one")
    tree.record({"s.yaml": b"v: 2\n"}, origin="canvas", summary="two")
    restored = tree.record(tree.contents(first.id, ["s.yaml"]), origin="history", summary="restore one",
                           restores=first.id)
    assert restored.restores == first.id
    assert tree.steps(["s.yaml"]).undo.version == restored
    assert tree.steps(["s.yaml"]).undo.contents == {"s.yaml": b"v: 2\n"}


def test_kinds_and_subjects_keep_separate_histories(store_type):
    sessions = VersionTree.of("session-configs", "/work/a", store_type=store_type)
    missions = VersionTree.of("mission-files", "/work/a", store_type=store_type)
    elsewhere = VersionTree.of("session-configs", "/work/b", store_type=store_type)
    sessions.record({"x.yaml": b"1\n"}, origin="canvas", summary="sessions")
    missions.record({"x.yaml": b"2\n"}, origin="editor", summary="missions")
    assert [v.summary for v in sessions.versions()] == ["sessions"]
    assert [v.summary for v in missions.versions()] == ["missions"]
    assert elsewhere.versions() == []
    assert VersionTree.of("session-configs", "/work/a", store_type=store_type).versions() == sessions.versions()
    with pytest.raises(VersionTreeError):
        VersionTree.of("Not A Kind", "/work/a", store_type=store_type)


def test_tidying_keeps_every_version(tree):
    made = [tree.record({"s.yaml": f"v: {i}\n".encode()}, origin="canvas", summary=str(i)) for i in range(5)]
    tree.tidy()
    assert [v.id for v in tree.versions()] == [v.id for v in reversed(made)]
    assert tree.content(made[2].id, "s.yaml") == b"v: 2\n"


def test_writing_holds_the_store_so_a_change_spanning_two_recordings_is_not_interleaved(tree):
    order = []
    entered = threading.Event()

    def other():
        entered.wait()
        tree.record({"other.yaml": b"o\n"}, origin="canvas", summary="other")
        order.append("other")

    thread = threading.Thread(target=other)
    thread.start()
    with tree.writing():
        tree.record({"s.yaml": b"before\n"}, origin=OUTSIDE_CHANGE, summary="before")
        entered.set()
        thread.join(timeout=0.3)
        assert thread.is_alive()
        tree.record({"s.yaml": b"after\n"}, origin="canvas", summary="after")
        order.append("mine")
    thread.join(timeout=10)
    assert order == ["mine", "other"]
    assert [v.summary for v in tree.versions()] == ["other", "after", "before"]


def _record_many(state, subject, name, count, store_type):
    os.environ["XDG_STATE_HOME"] = state
    tree = VersionTree.of("session-configs", subject, store_type=store_type)
    for i in range(count):
        tree.record({f"{name}.yaml": f"n: {i}\n".encode()}, origin="canvas", summary=f"{name} {i}")


@pytest.mark.parametrize("shared_store", SHARED_BETWEEN_PROCESSES.values(), ids=SHARED_BETWEEN_PROCESSES.keys())
def test_writers_in_other_processes_each_record_every_version(shared_store, tmp_path, monkeypatch):
    state, subject = str(tmp_path / "state"), str(tmp_path / "checkout")
    context = multiprocessing.get_context("spawn")
    workers = [context.Process(target=_record_many, args=(state, subject, name, 8, shared_store))
               for name in ("a", "b")]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join(timeout=120)
        assert worker.exitcode == 0
    monkeypatch.setenv("XDG_STATE_HOME", state)
    summaries = {v.summary for v in VersionTree.of("session-configs", subject, store_type=shared_store).versions()}
    assert summaries == {f"{name} {i}" for name in ("a", "b") for i in range(8)}


def test_a_version_is_about_what_its_recorder_names_and_undo_follows_that(tree):
    made = tree.record({"shared.yaml": b"x: 1\n"}, origin="canvas", summary="from a", about=["a.yaml"])
    assert made.about == ("a.yaml",) and made.files == ("shared.yaml",)
    plain = tree.record({"b.yaml": b"b\n"}, origin="canvas", summary="b")
    assert plain.about == ("b.yaml",)
    assert tree.about(["a.yaml"]) == [made]
    assert tree.steps(["a.yaml"]).undo.version == made
    assert tree.steps(["shared.yaml"]).undo is None
    for bad in ("", "two\nlines"):
        with pytest.raises(VersionTreeError):
            tree.record({"c.yaml": b"c\n"}, origin="canvas", summary="bad", about=[bad])


def test_contents_found_are_first_recorded_or_an_outside_change(tree):
    assert tree.record_found({"s.yaml": b"as found\n", "none.yaml": None}) is None
    (first,) = tree.versions()
    assert (first.origin, first.about, first.files) == (FIRST_RECORDED, (), ("s.yaml",))
    assert tree.steps(["s.yaml"]).undo is None and tree.steps(["s.yaml"]).barrier is None

    changed = tree.record_found({"s.yaml": b"edited\n", "new.yaml": b"new\n"})
    assert changed.origin == OUTSIDE_CHANGE and changed.files == ("s.yaml",)
    assert tree.versions()[1].origin == FIRST_RECORDED and tree.versions()[1].files == ("new.yaml",)
    assert tree.record_found({"s.yaml": b"edited\n"}) is None


def test_the_newest_version_is_also_named_head_as_before_the_store_seam(tree):
    with pytest.raises(UnknownVersion):
        tree.version("HEAD")
    tree.record({"s.yaml": b"v: 1\n"}, origin="canvas", summary="one")
    two = tree.record({"s.yaml": b"v: 2\n"}, origin="canvas", summary="two")
    assert tree.version("HEAD") == two
    assert tree.content("HEAD", "s.yaml") == b"v: 2\n"


def test_any_relative_path_is_kept_and_a_folder_is_not_a_recorded_path(tree):
    contents = {"shared/b.yaml": b"b\n", "line\nbreak.yaml": b"odd\n", "with space.yaml": b"s\n"}
    # A path with a line break cannot name what its version is about: they are named here.
    version = tree.record(contents, origin="canvas", summary="paths", about=["odd paths"])
    assert tree.contents(version.id, [*contents, "shared", "never.yaml"]) == {
        **contents, "shared": None, "never.yaml": None}
    later = tree.record({"line\nbreak.yaml": None, "shared/c.yaml": b"c\n"}, origin="canvas", summary="later",
                        about=["odd paths"])
    assert [change.path for change in tree.difference(version.id, later.id)] == ["line\nbreak.yaml", "shared/c.yaml"]
    assert [change.path for change in tree.difference(version.id, later.id, paths=["shared"])] == ["shared/c.yaml"]
    assert [v.summary for v in tree.versions(paths=["shared"])] == ["later", "paths"]


def test_a_version_keeps_the_paths_it_moved_and_moves_lists_them_oldest_first(tree):
    plain = tree.record({"a.yaml": b"a\n", "c.yaml": b"c\n"}, origin="canvas", summary="made")
    assert plain.moved == () and tree.moves() == []
    renamed = tree.record({"a.yaml": None, "b.yaml": b"a\n"}, origin="rename", summary="renamed a -> b",
                          moved=[Move("a.yaml", "b.yaml")])
    assert renamed.moved == (Move("a.yaml", "b.yaml"),)
    assert tree.version(renamed.id).moved == renamed.moved
    both = tree.record({"b.yaml": None, "c.yaml": None, "d/b.yaml": b"a\n", "d/c.yaml": b"c\n"}, origin="move",
                       summary="moved", moved=[Move("b.yaml", "d/b.yaml"), Move("c.yaml", "d/c.yaml")])
    assert tree.moves() == [(renamed, Move("a.yaml", "b.yaml")), (both, Move("b.yaml", "d/b.yaml")),
                            (both, Move("c.yaml", "d/c.yaml"))]
    assert tree.moves(since=both.time + timedelta(seconds=1)) == []
    assert [move for _, move in tree.moves(since=plain.time - timedelta(seconds=1))][0] == Move("a.yaml", "b.yaml")


def test_a_version_may_record_only_moves_and_a_move_takes_a_path_to_another(tree):
    tree.record({"new.yaml": b"x\n"}, origin="canvas", summary="made")
    # A file moved outside naavik, said afterwards: the contents are there already.
    said = tree.record({"new.yaml": b"x\n"}, origin="history", summary="it is now new.yaml",
                       moved=[Move("old.yaml", "new.yaml")])
    assert said is not None and said.files == () and said.moved == (Move("old.yaml", "new.yaml"),)
    for bad in ([Move("a.yaml", "a.yaml")], [Move("../a.yaml", "b.yaml")], [Move("a.yaml", "/b.yaml")]):
        with pytest.raises(VersionTreeError):
            tree.record({"z.yaml": b"z\n"}, origin="canvas", summary="bad", moved=bad)


def test_a_path_removed_and_its_contents_written_elsewhere_are_both_in_the_version(tree):
    first = tree.record({"old.yaml": b"same: 1\n"}, origin="canvas", summary="made")
    renamed = tree.record({"old.yaml": None, "new.yaml": b"same: 1\n"}, origin="rename", summary="renamed")
    assert renamed.files == ("new.yaml", "old.yaml")
    assert tree.versions(paths=["old.yaml"])[0] == renamed
    assert [change.path for change in tree.difference(first.id, renamed.id)] == ["new.yaml", "old.yaml"]
    assert tree.steps(["new.yaml"]).undo.contents == {"new.yaml": None, "old.yaml": b"same: 1\n"}
