"""Config versions: saves through naavik recorded in the checkout's version
history, edits made elsewhere recorded first, and undo, redo and restore
writing files back only as they were left."""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

import pytest

from naavik.config_files import versions, writing
from naavik.config_files.edits import ConfigEdit, save_session_file
from naavik.config_files.new_files import new_mission_file, new_session_file
from naavik.config_files.session_edit import SHARED, THIS_SESSION, SessionChange, save_session_edit, start_session_edit
from naavik.config_files.versions import (
    MISSION_FILES,
    SESSION_CONFIGS,
    ChangedSince,
    History,
    HistoryUnavailable,
    NothingToUndoOrRedo,
)
from naavik.launcher.actions.missions import save_mission_file
from naavik.launcher.errors import NotFound, PlanError
from naavik.version_tree import FIRST_RECORDED, OUTSIDE_CHANGE

SETTINGS = {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 2, "device": "cpu",
            "components_package": "naavik.components.builtin"}


def _session(*includes: str, own: str = "") -> str:
    settings = ", ".join(f"{key}: {value}" for key, value in SETTINGS.items())
    return f"includes: [{', '.join(includes)}]\nsession_config: {{{settings}}}\n{own}"


@pytest.fixture
def repository(tmp_path):
    """Two sessions including one shared file."""
    root = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    for name, text in {"common/checkpoints.yaml": "checkpointer:\n  checkpoint_every: 10\n",
                       "a.yaml": _session("common/checkpoints.yaml"),
                       "b.yaml": _session("common/checkpoints.yaml")}.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


def _edit(root, file, value, scope=SHARED, path="checkpointer.checkpoint_every"):
    return start_session_edit(root / file).with_changes([SessionChange({"path": path, "value": value}, scope)])


def _save(root, file, value, scope=SHARED, origin="canvas", path="checkpointer.checkpoint_every"):
    history = History(origin=origin)
    save_session_edit(_edit(root, file, value, scope, path), root=root, history=history)
    return history


def test_a_save_is_recorded_with_who_saved_it_and_what_it_changed(repository):
    history = _save(repository, "a.yaml", 20)

    version = history.version
    assert version is not None and history.problem is None
    assert version.origin == "canvas"
    assert "set checkpointer.checkpoint_every (shared)" in version.summary
    assert "also changes 1 other session" in version.summary
    assert set(version.files) == {"common/checkpoints.yaml"}
    # The version before it is the files as they were when the save started.
    (found,) = versions.history(repository, SESSION_CONFIGS)[1:]
    assert found.origin == FIRST_RECORDED
    assert versions.history(repository, SESSION_CONFIGS, file="common/checkpoints.yaml")[0] == version


def test_an_edit_made_elsewhere_is_recorded_before_the_next_save(repository):
    _save(repository, "a.yaml", 20)
    (repository / "common/checkpoints.yaml").write_text("checkpointer:\n  checkpoint_every: 15  # by hand\n")

    _save(repository, "a.yaml", 30)

    newest, by_hand = versions.history(repository, SESSION_CONFIGS, limit=2)
    assert by_hand.origin == OUTSIDE_CHANGE and newest.origin == "canvas"
    changes = versions.difference(repository, SESSION_CONFIGS, by_hand.id, to=newest.id)
    assert "-  checkpoint_every: 15  # by hand" in changes[0].difference


def test_a_save_without_history_records_nothing(repository):
    history = History(origin="canvas", record=False)
    save_session_edit(_edit(repository, "a.yaml", 20), root=repository, history=history)
    assert history.version is None
    assert versions.history(repository, SESSION_CONFIGS) == []
    # Nor does a save its caller asks no history of.
    save_session_edit(_edit(repository, "a.yaml", 21), root=repository)
    assert versions.history(repository, SESSION_CONFIGS) == []


def test_when_history_cannot_record_nothing_is_written(repository, tmp_path, monkeypatch):
    blocked = tmp_path / "not-a-folder"
    blocked.write_text("")
    monkeypatch.setenv("XDG_STATE_HOME", str(blocked))
    before = (repository / "common/checkpoints.yaml").read_text()

    with pytest.raises(HistoryUnavailable):
        _save(repository, "a.yaml", 20)

    assert (repository / "common/checkpoints.yaml").read_text() == before
    # Saving without history is still possible.
    save_session_edit(_edit(repository, "a.yaml", 20), root=repository,
                      history=History(origin="canvas", record=False))
    assert "checkpoint_every: 20" in (repository / "common/checkpoints.yaml").read_text()


def test_undo_puts_back_every_file_the_change_wrote_and_redo_writes_them_again(repository):
    _save(repository, "a.yaml", 20)
    second = _save(repository, "a.yaml", 7, scope="this_session", path="session_config.max_iterations").version
    assert versions.undo_state(repository, SESSION_CONFIGS, "a.yaml").undo == second

    undone = versions.undo(repository, SESSION_CONFIGS, str(repository / "a.yaml"))

    assert undone.undoes == second.id and undone.origin == versions.UNDO
    assert "max_iterations: 2" in (repository / "a.yaml").read_text()
    state = versions.undo_state(repository, SESSION_CONFIGS, "a.yaml")
    assert state.redo == second
    versions.undo(repository, SESSION_CONFIGS, "a.yaml")
    assert "checkpoint_every: 10" in (repository / "common/checkpoints.yaml").read_text()

    versions.redo(repository, SESSION_CONFIGS, "a.yaml")
    assert "checkpoint_every: 20" in (repository / "common/checkpoints.yaml").read_text()
    versions.redo(repository, SESSION_CONFIGS, "a.yaml")
    assert "max_iterations: 7" in (repository / "a.yaml").read_text()
    with pytest.raises(NothingToUndoOrRedo):
        versions.redo(repository, SESSION_CONFIGS, "a.yaml")


def test_undo_never_writes_over_a_change_made_since(repository):
    _save(repository, "a.yaml", 20)
    # Another session's save changes the shared file afterwards.
    _save(repository, "b.yaml", 30)
    before = {name: (repository / name).read_text() for name in ("a.yaml", "common/checkpoints.yaml")}

    with pytest.raises(ChangedSince) as refused:
        versions.undo(repository, SESSION_CONFIGS, "a.yaml")

    assert "common/checkpoints.yaml has changed since" in str(refused.value)
    assert "by canvas" in str(refused.value)
    assert {name: (repository / name).read_text() for name in before} == before


def test_undo_stops_at_an_edit_made_outside_naavik(repository):
    _save(repository, "a.yaml", 7, scope="this_session", path="session_config.max_iterations")
    (repository / "a.yaml").write_text((repository / "a.yaml").read_text() + "# by hand\n")
    assert versions.undo_state(repository, SESSION_CONFIGS, "a.yaml").changed_outside

    with pytest.raises(NothingToUndoOrRedo, match="changed outside naavik"):
        versions.undo(repository, SESSION_CONFIGS, "a.yaml")

    state = versions.undo_state(repository, SESSION_CONFIGS, "a.yaml")
    assert state.barrier is not None and state.undo is None and not state.changed_outside
    assert (repository / "a.yaml").read_text().endswith("# by hand\n")


def test_undo_of_a_session_follows_its_canvas_changes_to_shared_files_not_other_sessions(repository):
    first = _save(repository, "a.yaml", 20).version
    assert first.files == ("common/checkpoints.yaml",)
    _save(repository, "b.yaml", 8, scope="this_session", path="session_config.max_iterations")
    # b's own change is not a's to undo; a's change to the shared file is.
    assert versions.undo_state(repository, SESSION_CONFIGS, "a.yaml").undo == first
    versions.undo(repository, SESSION_CONFIGS, "a.yaml")
    assert "checkpoint_every: 10" in (repository / "common/checkpoints.yaml").read_text()
    assert "max_iterations: 8" in (repository / "b.yaml").read_text()


def test_undo_of_a_new_file_removes_it(repository):
    history = History(origin="canvas")
    written = new_session_file(repository, "fresh", SETTINGS, history=history)
    # A new session in the default campaign also makes that campaign's file.
    assert Path(written.path).relative_to(repository.resolve()).as_posix() in history.version.files

    versions.undo(repository, SESSION_CONFIGS, written.path)

    assert not Path(written.path).exists()
    versions.redo(repository, SESSION_CONFIGS, written.path)
    assert Path(written.path).exists()


def test_restore_writes_back_a_version_and_can_be_undone(repository):
    first = _save(repository, "a.yaml", 20).version
    _save(repository, "a.yaml", 30)

    restored = versions.restore(repository, SESSION_CONFIGS, first.id)

    assert restored.restores == first.id
    assert "checkpoint_every: 20" in (repository / "common/checkpoints.yaml").read_text()
    assert versions.restore(repository, SESSION_CONFIGS, first.id) is None      # already as it was
    versions.undo(repository, SESSION_CONFIGS, "common/checkpoints.yaml")
    assert "checkpoint_every: 30" in (repository / "common/checkpoints.yaml").read_text()


def test_restore_records_what_it_replaces_first(repository):
    first = _save(repository, "a.yaml", 20).version
    (repository / "common/checkpoints.yaml").write_text("checkpointer:\n  checkpoint_every: 99\n")

    versions.restore(repository, SESSION_CONFIGS, first.id, files=["common/checkpoints.yaml"])

    by_hand = versions.history(repository, SESSION_CONFIGS, limit=2)[1]
    assert by_hand.origin == OUTSIDE_CHANGE


def test_the_difference_to_the_files_as_they_are(repository):
    version = _save(repository, "a.yaml", 20).version
    (repository / "common/checkpoints.yaml").write_text("checkpointer:\n  checkpoint_every: 40\n")

    (change,) = versions.difference(repository, SESSION_CONFIGS, version.id)

    assert change.path == "common/checkpoints.yaml"
    assert "-  checkpoint_every: 20" in change.difference and "+  checkpoint_every: 40" in change.difference
    assert [c.path for c in versions.difference(repository, SESSION_CONFIGS, version.id,
                                                file="common/checkpoints.yaml")] == ["common/checkpoints.yaml"]


def test_a_versions_own_change_is_how_it_differs_from_the_version_before_it(repository):
    _save(repository, "a.yaml", 20)
    own = _save(repository, "b.yaml", 7, scope=THIS_SESSION, path="session_config.max_iterations").version
    shared = _save(repository, "a.yaml", 30).version
    # The version before it wrote another file only.
    assert shared.parent == own.id and "common/checkpoints.yaml" not in own.files

    (change,) = versions.difference(repository, SESSION_CONFIGS, shared.parent, to=shared.id)

    assert change.path == "common/checkpoints.yaml"
    assert "-  checkpoint_every: 20" in change.difference and "+  checkpoint_every: 30" in change.difference
    assert b"checkpoint_every: 30" in versions.content(repository, SESSION_CONFIGS, shared.id, "common/checkpoints.yaml")
    assert versions.content(repository, SESSION_CONFIGS, shared.id, "missing.yaml") is None


def test_a_mission_files_versions_name_the_launches_that_ran_them(repository, tmp_path):
    import json

    from naavik.launcher.actions.missions import mission_file_history
    from naavik.launcher.services.mission_file_versions import content_version

    path = "missions/sweep.yaml"
    first = save_mission_file(repository, path, {"jobs": {}, "seeds": [1]}, expected_sha256=None,
                              history=History(origin="mission editor"))
    save_mission_file(repository, path, {"jobs": {}, "seeds": [1, 2]}, expected_sha256=first,
                      history=History(origin="mission editor"))
    receipts = tmp_path / "receipts"
    receipts.mkdir()
    for launch, other in (("sweep-2", path), ("unrelated", "missions/other.yaml")):
        receipt = {"batch_id": launch, "batch_dir": f"/scratch/{launch}", "status": "submitted", "staged": True,
                   "nodes": {}, "profile": "cluster", "created": "2026-12-01T09:00:00+00:00", "task_count": 1,
                   "ssh_host": "cluster", "repository": str(repository), "manifest": other,
                   "mission_file_version": content_version(str(repository), (repository / path).read_bytes())}
        (receipts / f"{launch}.json").write_text(json.dumps(receipt))

    found = mission_file_history(repository, path, receipts_dir=receipts)

    assert [item.launches for item in found] == [("sweep-2",), ()]
    assert [item.origin for item in found] == ["mission editor", "mission editor"]
    assert mission_file_history(repository, path, limit=1, receipts_dir=receipts)[0].id == found[0].id


def test_the_editor_and_mission_files_record_their_saves_in_their_own_histories(repository):
    history = History(origin="editor")
    started = start_session_edit(repository / "a.yaml")
    edit = ConfigEdit(started.session_file, started.sources,
                      overrides=({"path": "session_config.max_iterations", "value": 9},))
    target = repository / "copy.yaml"
    save_session_file(edit, target, root=repository, history=history)
    assert history.version.origin == "editor" and history.version.files == ("copy.yaml",)
    with pytest.raises(ValueError, match="root"):
        save_session_file(edit, repository / "other.yaml", history=History(origin="editor"))

    session = new_session_file(repository, "run", SETTINGS)
    mission = {"jobs": {"main": {"recipes": [
        {"name": "a", "config_file": Path(session.path).relative_to(repository.resolve()).as_posix()}]}}}
    made = History(origin="mission editor")
    written = new_mission_file(repository, "first", mission, history=made)
    relative = Path(written.path).relative_to(repository.resolve()).as_posix()
    edited = History(origin="mission editor")
    save_mission_file(repository, relative, {**mission, "note": "x"},
                      expected_sha256=written.sha256, history=edited)
    assert [v.origin for v in versions.history(repository, MISSION_FILES)][:2] == ["mission editor"] * 2
    assert all(relative in v.files or len(v.files) > 1
               for v in versions.history(repository, MISSION_FILES))
    assert not any(relative in v.files for v in versions.history(repository, SESSION_CONFIGS))


def test_an_unknown_history_or_version_is_refused(repository):
    with pytest.raises(PlanError):
        versions.history(repository, "everything")
    _save(repository, "a.yaml", 20)
    with pytest.raises(NotFound):
        versions.restore(repository, SESSION_CONFIGS, "0123abcd")
    with pytest.raises(PlanError):
        versions.undo(repository, SESSION_CONFIGS, "/elsewhere/a.yaml")
    with pytest.raises(NothingToUndoOrRedo):
        versions.redo(repository, SESSION_CONFIGS, "a.yaml")


def test_undo_writes_only_files_the_caller_may_write(repository):
    _save(repository, "a.yaml", 20)

    def refuse(path):
        raise PlanError([f"not {path}"])

    with pytest.raises(PlanError, match="not "):
        versions.undo(repository, SESSION_CONFIGS, "a.yaml", may_write=refuse)
    assert "checkpoint_every: 20" in (repository / "common/checkpoints.yaml").read_text()


def test_files_are_replaced_and_removed_all_or_none(tmp_path):
    kept, gone = tmp_path / "kept.yaml", tmp_path / "gone.yaml"
    kept.write_text("k\n")
    gone.write_text("g\n")
    hashes = {path: hashlib.sha256(path.read_bytes()).hexdigest() for path in (kept, gone)}

    with pytest.raises(PlanError):
        writing.replace_files({str(gone): (None, hashes[gone]), str(kept): (b"new\n", "0" * 64)})
    assert gone.exists() and kept.read_text() == "k\n"

    written = writing.replace_files({str(gone): (None, hashes[gone]), str(kept): (b"new\n", hashes[kept])})
    assert not gone.exists() and kept.read_text() == "new\n" and list(written) == [str(kept)]
