"""What is the Git store's own (`naavik.version_tree.GitVersionStore`): it is
no project's repository, and it needs the `git` command."""

from __future__ import annotations

import subprocess

import pytest

from naavik.version_tree import GitVersionStore, Move, VersionTree, VersionTreeError, VersionTreeUnavailable


@pytest.fixture
def tree(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    return VersionTree.of("session-configs", str(tmp_path / "checkout"), store_type=GitVersionStore)


def _git(*args, cwd):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, check=True, text=True).stdout


def test_a_project_repository_and_inherited_git_settings_are_left_alone(tree, tmp_path, monkeypatch):
    project = tmp_path / "project"
    project.mkdir()
    _git("init", "-q", cwd=project)
    _git("-c", "user.name=u", "-c", "user.email=u@x", "commit", "-q", "--allow-empty", "-m", "base", cwd=project)
    (project / "s.yaml").write_text("mine: 1\n")
    before = (_git("status", "--porcelain", cwd=project), _git("log", "--all", "--format=%H", cwd=project))
    # As if run from inside a Git command, or with a user's settings pointing elsewhere.
    monkeypatch.setenv("GIT_DIR", str(project / ".git"))
    monkeypatch.setenv("GIT_WORK_TREE", str(project))
    monkeypatch.setenv("GIT_INDEX_FILE", str(project / ".git" / "index"))
    version = tree.record({"s.yaml": b"recorded: 1\n"}, origin="canvas", summary="kept apart")
    assert tree.content(version.id, "s.yaml") == b"recorded: 1\n"
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        monkeypatch.delenv(name)
    after = (_git("status", "--porcelain", cwd=project), _git("log", "--all", "--format=%H", cwd=project))
    assert after == before
    assert (project / "s.yaml").read_text() == "mine: 1\n"


def test_without_git_history_is_unavailable(tree, monkeypatch):
    monkeypatch.setenv("PATH", "")
    with pytest.raises(VersionTreeUnavailable):
        tree.record({"s.yaml": b"x\n"}, origin="canvas", summary="no git")



def _said_by_hand(tree, *trailers):
    """A version whose facts were written by another naavik (newer, or broken)."""
    message = "written elsewhere\n\nOrigin: elsewhere\n" + "".join(f"{line}\n" for line in trailers)
    _git("-c", "user.name=n", "-c", "user.email=n@x", "commit", "-q", "--allow-empty", "-m", message,
         cwd=tree.store.folder)


def test_a_move_a_newer_naavik_wrote_with_more_fields_is_read_and_one_unreadable_is_reported(tree):
    tree.record({"a.yaml": b"a\n"}, origin="canvas", summary="made")
    _said_by_hand(tree, 'Moved: {"from": "a.yaml", "to": "b.yaml", "why": "later field"}', "Later-Fact: ignored")
    assert [move for _, move in tree.moves()] == [Move("a.yaml", "b.yaml")]
    _said_by_hand(tree, "Moved: a.yaml -> c.yaml")
    with pytest.raises(VersionTreeError, match="records a move that cannot be read"):
        tree.moves()
