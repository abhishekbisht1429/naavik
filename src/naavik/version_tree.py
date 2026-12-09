"""Version history: named contents recorded as versions, for anything in
naavik that keeps a record of how something changed.

A `VersionTree` belongs to one user of this module (its `kind`, such as
``session-configs``) and one `subject` (what is recorded, such as a
checkout folder). It records contents -- bytes under a relative path,
None for "removed" -- and nothing else: it never reads or writes outside
its own store, and knows nothing of what the contents mean.

The history is linear. Undoing, redoing and restoring record the contents
they bring back as a new version that names what it undoes, redoes or
restores (`steps` reads those names back), so nothing recorded is lost.
Each version says what it is `about` (by default, the paths it wrote; a
user may name what a change was made for instead), and undo follows the
versions about a name. A version recorded from contents found as they are
-- changed by something that did not record them -- is an
`OUTSIDE_CHANGE`, about the paths it changed; undoing stops at one. A
path's first recording is `FIRST_RECORDED`, about nothing: what it was
before is not known, so there is nothing to undo there.

The store is an ordinary Git repository of naavik's own,
`$XDG_STATE_HOME/naavik/version-trees/<kind>/<subject key>/`, worked with
the `git` command in an environment of its own (the user's Git settings
and `GIT_*` variables are not read). It is no project's repository. Git
is how this module keeps versions, never part of what it offers: no Git
type, command or ID format is in its interface, so another way of keeping
them could replace it without its users changing.
"""

from __future__ import annotations

import contextlib
import difflib
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Iterator, Mapping, Sequence

from naavik.launcher.services.file_lock import FileLock
from naavik.paths import app_dir

#: The origin of a version recorded from contents found as they are
#: (`record_found`): changed by something that did not record them.
OUTSIDE_CHANGE = "outside change"
#: The origin of a version recording paths for the first time, as found.
FIRST_RECORDED = "first recorded"
#: How many versions a store gains between two tidies (`tidy`), each run
#: away from the recording that reaches the count.
TIDY_EVERY = 1000

_KIND = re.compile(r"[a-z0-9][a-z0-9-]*")
_TRAILERS = {"Origin": "origin", "Undoes": "undoes", "Redoes": "redoes", "Restores": "restores", "About": "about"}
_RECORD, _FIELD = "\x1e", "\x1f"
_LOCK_FILE = "lock"
_SUBJECT_KEY = "naavik.subject"


class VersionTreeError(Exception):
    """A version tree could not do what it was asked."""


class VersionTreeUnavailable(VersionTreeError):
    """The store cannot be used (no `git` command, or it refused)."""


class UnknownVersion(VersionTreeError):
    """No version of this tree has the given ID."""


@dataclass(frozen=True)
class Version:
    """One recorded version."""

    #: Opaque: compare and pass it back, never read it.
    id: str
    #: The version before it; None for the first.
    parent: str | None
    time: datetime
    #: Who recorded it (the user's own words, e.g. "canvas"); `OUTSIDE_CHANGE`
    #: for one recorded from contents found as they are.
    origin: str
    summary: str
    #: The paths it wrote or removed.
    files: tuple[str, ...]
    #: What it is about (undo follows these): the paths it wrote, unless the
    #: recorder named others; nothing for a first recording.
    about: tuple[str, ...] = ()
    #: The version this one undoes, redoes or restores, if any.
    undoes: str | None = None
    redoes: str | None = None
    restores: str | None = None


@dataclass(frozen=True)
class FileChange:
    """How one path differs between two versions (or a version and given
    contents)."""

    path: str
    #: Unified text difference; empty when either side is not text.
    difference: str
    #: Whether it is there on each side.
    before_exists: bool
    after_exists: bool


@dataclass(frozen=True)
class Step:
    """An undo or a redo: the version it is about, the contents to write
    back, and the contents its files must have now for it to apply."""

    #: The version undone or redone (the one first recorded, not an earlier redo).
    version: Version
    contents: dict[str, bytes | None]
    expected: dict[str, bytes | None]


@dataclass(frozen=True)
class Steps:
    """What undo and redo would do for some paths, read from the history."""

    undo: Step | None = None
    redo: Step | None = None
    #: The outside change undoing stops at (it is the newest thing undo
    #: would reach), if any.
    barrier: Version | None = None


# One lock per store and process: `writing` nests (record inside a
# caller's `writing`) and is shared by this process's threads.
_LOCKS: dict[Path, "_StoreLock"] = {}
_LOCKS_GUARD = threading.Lock()


@dataclass
class _StoreLock:
    file: FileLock
    threads: threading.RLock = field(default_factory=threading.RLock)
    depth: int = 0


def _store_lock(store: Path) -> _StoreLock:
    with _LOCKS_GUARD:
        if store not in _LOCKS:
            _LOCKS[store] = _StoreLock(FileLock(store / ".git" / _LOCK_FILE))
        return _LOCKS[store]


def subject_key(subject: str) -> str:
    """The store's folder name for `subject`: readable, and unique by a hash
    of the whole subject."""
    readable = re.sub(r"[^A-Za-z0-9]+", "-", subject).strip("-")[-60:] or "subject"
    return f"{readable}-{hashlib.sha256(subject.encode()).hexdigest()[:12]}"


def _checked_path(path: str) -> str:
    parts = PurePosixPath(path).parts
    if (not path or path.startswith("/") or "\\" in path or any(part in ("", ".", "..") for part in parts)
            or parts[0] == ".git"):
        raise VersionTreeError(f"{path!r} is not a relative path a version tree can record")
    return str(PurePosixPath(*parts))


def _text_difference(path: str, before: bytes | None, after: bytes | None,
                     before_label: str, after_label: str) -> FileChange:
    try:
        old = (before or b"").decode()
        new = (after or b"").decode()
    except UnicodeDecodeError:
        text = ""
    else:
        text = "".join(difflib.unified_diff(
            old.splitlines(keepends=True), new.splitlines(keepends=True),
            fromfile=f"{path} ({before_label})", tofile=f"{path} ({after_label})"))
    return FileChange(path=path, difference=text, before_exists=before is not None,
                      after_exists=after is not None)


class VersionTree:
    """The recorded versions of one kind and subject."""

    def __init__(self, kind: str, subject: str, store: Path):
        self.kind = kind
        self.subject = subject
        self.store = store

    @classmethod
    def of(cls, kind: str, subject: str | os.PathLike) -> "VersionTree":
        """The tree of `kind` (lowercase letters, digits and dashes) for
        `subject`; its store is made when it first records."""
        if not _KIND.fullmatch(kind):
            raise VersionTreeError(f"{kind!r} is not a version tree kind (lowercase letters, digits, dashes)")
        subject = str(subject)
        return cls(kind, subject, app_dir("state") / "version-trees" / kind / subject_key(subject))

    # -- Git, in an environment of its own --------------------------------

    def _environment(self) -> dict[str, str]:
        environment = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
        # Paths are paths, never patterns; the user's Git settings are not read.
        environment.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0",
                           GIT_LITERAL_PATHSPECS="1", LC_ALL="C")
        return environment

    def _git(self, *args: str, data: bytes | None = None, ok: Sequence[int] = (0,),
             at: Path | None = None) -> bytes:
        return self._run(*args, data=data, ok=ok, at=at).stdout

    def _run(self, *args: str, data: bytes | None = None, ok: Sequence[int] = (0,),
             at: Path | None = None) -> subprocess.CompletedProcess:
        """Git in the store (or `at`, where it is being made)."""
        if shutil.which("git") is None:
            raise VersionTreeUnavailable("version history needs the `git` command, which is not installed")
        try:
            result = subprocess.run(["git", *args], cwd=at or self.store, input=data, capture_output=True,
                                    env=self._environment(), check=False)
        except OSError as error:
            raise VersionTreeUnavailable(f"version history could not run git: {error}") from error
        if result.returncode not in ok:
            raise VersionTreeUnavailable(
                f"version history ({self.store}): git {args[0]} failed: {result.stderr.decode().strip()}")
        return result

    def _exists(self) -> bool:
        return (self.store / ".git").is_dir()

    def _made(self) -> None:
        """Make the store if it is not there: whole, beside it, then moved into
        place at once, so a writer in another process that made it first wins
        and none ever sees it half made (its lock is inside it)."""
        if self._exists():
            return
        self.store.parent.mkdir(parents=True, exist_ok=True)
        making = Path(tempfile.mkdtemp(prefix=f".{self.store.name}.making-", dir=self.store.parent))
        try:
            self._git("init", "--quiet", at=making)
            for key, value in (("user.name", "naavik"), ("user.email", "naavik@localhost"),
                               ("commit.gpgsign", "false"), ("gc.auto", "0"), ("core.autocrlf", "false"),
                               ("core.hooksPath", os.devnull), (_SUBJECT_KEY, self.subject)):
                self._git("config", key, value, at=making)
            try:
                making.rename(self.store)       # replaces only a missing (or empty) folder
            except OSError:
                if not self._exists():
                    raise
        finally:
            shutil.rmtree(making, ignore_errors=True)

    # -- writing -----------------------------------------------------------

    @contextlib.contextmanager
    def writing(self) -> Iterator[None]:
        """Hold the store for one writer: across processes and threads, and
        nested within this one (a caller recording, writing elsewhere and
        recording again keeps it throughout)."""
        try:
            self._made()
        except OSError as error:
            raise VersionTreeUnavailable(f"version history cannot make its store {self.store}: {error}") from error
        lock = _store_lock(self.store)
        with lock.threads:
            if lock.depth == 0:
                lock.file.acquire({"operation": f"version history ({self.kind})"}, wait=True)
            lock.depth += 1
            try:
                yield
            finally:
                lock.depth -= 1
                if lock.depth == 0:
                    lock.file.release()

    def record(self, contents: Mapping[str, bytes | None], *, origin: str, summary: str,
               about: Sequence[str] | None = None, undoes: str | None = None, redoes: str | None = None,
               restores: str | None = None) -> Version | None:
        """Record `contents` (None: the path is removed) as a new version,
        about `about` (None: the paths it writes; each a line of text); None
        when they are what the latest version already has."""
        named = {_checked_path(path): data for path, data in contents.items()}
        if not origin.strip() or "\n" in origin:
            raise VersionTreeError("a version's origin is one line of text")
        about = tuple(named) if about is None else tuple(about)
        if any(not name.strip() or any(ord(c) < 32 for c in name) for name in about):
            raise VersionTreeError("what a version is about is named by lines of text")
        with self.writing():
            try:
                for path, data in named.items():
                    target = self.store / path
                    if data is None:
                        if target.is_file():
                            target.unlink()
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
            except OSError as error:
                raise VersionTreeUnavailable(f"version history cannot write into {self.store}: {error}") from error
            if not named:
                return None
            # The store holds only what this module wrote, under this lock.
            self._git("add", "--all")
            if not self._git("diff", "--cached", "--name-only").strip():
                return None
            trailers = [f"Origin: {origin.strip()}", *(f"About: {name}" for name in dict.fromkeys(about))]
            for key, value in (("Undoes", undoes), ("Redoes", redoes), ("Restores", restores)):
                if value is not None:
                    trailers.append(f"{key}: {self._commit(value)}")
            title = " ".join(summary.split()) or origin.strip()
            message = title.replace(_RECORD, " ").replace(_FIELD, " ") + "\n\n" + "\n".join(trailers) + "\n"
            self._git("commit", "--quiet", "--no-verify", "--file", "-", data=message.encode())
            recorded = self.version("HEAD")
            if int(self._git("rev-list", "--count", "HEAD").strip()) % TIDY_EVERY == 0:
                threading.Thread(target=self._tidy_quietly, daemon=True).start()
            return recorded

    def record_found(self, contents: Mapping[str, bytes | None],
                     summary: str = "changed outside naavik") -> Version | None:
        """Record `contents` as found: paths never recorded before as
        `FIRST_RECORDED` (about nothing), the others that differ as an
        `OUTSIDE_CHANGE`. Returns the outside change; None when there is none."""
        with self.writing():
            latest = self.latest()
            known = {path: data for path, data in contents.items()
                     if latest is not None and self._recorded(latest.id, path)}
            first = {path: data for path, data in contents.items() if path not in known and data is not None}
            if first:
                self.record(first, origin=FIRST_RECORDED, summary="recorded as found", about=())
            return self.record(known, origin=OUTSIDE_CHANGE, summary=summary) if known else None

    def _recorded(self, commit: str, path: str) -> bool:
        """Whether `path` was ever recorded up to `commit` (it may be removed since)."""
        return bool(self._git("log", "--max-count=1", "--format=%H", commit, "--", _checked_path(path)).strip())

    def tidy(self) -> None:
        """Pack the store (Git's own tidying, which never runs by itself in
        it so that no recording waits for it)."""
        if self._exists():
            with self.writing():
                self._git("gc", "--quiet")

    def _tidy_quietly(self) -> None:
        with contextlib.suppress(VersionTreeError, OSError):
            self.tidy()

    # -- reading -----------------------------------------------------------

    def _log(self, *args: str, paths: Sequence[str] | None = None) -> list[Version]:
        if not self._exists() or self._git("rev-parse", "--verify", "--quiet", "HEAD", ok=(0, 1)).strip() == b"":
            return []
        selection = ["--", *map(_checked_path, paths)] if paths else []
        output = self._git(
            "log", "-z", "--full-diff", "--name-only",
            f"--format={_RECORD}%H{_FIELD}%P{_FIELD}%ct{_FIELD}%s{_FIELD}%(trailers:only,unfold){_FIELD}",
            *args, *selection).decode()
        versions = []
        for record in output.split(_RECORD)[1:]:
            commit, parents, time, summary, trailer_text, names = record.split(_FIELD)
            trailers: dict[str, str] = {}
            about: list[str] = []
            for line in trailer_text.splitlines():
                key, _, value = line.partition(": ")
                if key == "About":
                    about.append(value.strip())
                elif key in _TRAILERS:
                    trailers[_TRAILERS[key]] = value.strip()
            versions.append(Version(
                id=commit, parent=parents.split()[0] if parents.strip() else None,
                time=datetime.fromtimestamp(int(time), tz=timezone.utc),
                origin=trailers.pop("origin", ""), summary=summary,
                files=tuple(name for name in names.lstrip("\0\n").split("\0") if name),
                about=tuple(about), **trailers))
        return versions

    def latest(self) -> Version | None:
        """The newest version, if any."""
        found = self._log("--max-count=1")
        return found[0] if found else None

    def _commit(self, version_id: str) -> str:
        if version_id != "HEAD" and not re.fullmatch(r"[0-9a-f]{4,64}", version_id or ""):
            raise UnknownVersion(f"no version {version_id!r} in this history")
        if not self._exists():
            raise UnknownVersion(f"no version {version_id!r} in this history (nothing recorded yet)")
        commit = self._git("rev-parse", "--verify", "--quiet", f"{version_id}^{{commit}}", ok=(0, 1)).strip()
        if not commit:
            raise UnknownVersion(f"no version {version_id!r} in this history")
        return commit.decode()

    def version(self, version_id: str) -> Version:
        """The version of `version_id` (also "HEAD": the newest)."""
        return self._log("--max-count=1", self._commit(version_id))[0]

    def versions(self, *, paths: Sequence[str] | None = None, limit: int = 100,
                 before: str | None = None) -> list[Version]:
        """Versions, newest first: at most `limit`, older than `before` when
        given, and only those writing one of `paths` when given."""
        if limit < 1:
            raise VersionTreeError("a page of versions holds at least one")
        if before is None:
            return self._log(f"--max-count={limit}", paths=paths)
        older = self.version(before).parent
        return [] if older is None else self._log(f"--max-count={limit}", older, paths=paths)

    def content(self, version_id: str, path: str) -> bytes | None:
        """`path` as `version_id` has it; None when it is not there."""
        result = self._run("cat-file", "blob", f"{self._commit(version_id)}:{_checked_path(path)}", ok=(0, 128))
        return result.stdout if result.returncode == 0 else None

    def contents(self, version_id: str, paths: Sequence[str]) -> dict[str, bytes | None]:
        """Each of `paths` as `version_id` has it (None: not there)."""
        return {path: self.content(version_id, path) for path in paths}

    def difference(self, before: str, after: str, paths: Sequence[str] | None = None) -> list[FileChange]:
        """How `after` differs from `before`, path by path (only `paths`
        when given)."""
        old, new = self._commit(before), self._commit(after)
        selection = ["--", *map(_checked_path, paths)] if paths else []
        changed = [name for name in self._git("diff", "--name-only", "-z", old, new, *selection)
                   .decode().split("\0") if name]
        return [_text_difference(path, self.content(old, path), self.content(new, path), old[:8], new[:8])
                for path in changed]

    def difference_to(self, version_id: str, contents: Mapping[str, bytes | None]) -> list[FileChange]:
        """How `contents` (e.g. files as they are now) differ from
        `version_id`, for each path whose content differs."""
        commit = self._commit(version_id)
        changes = []
        for path, now in contents.items():
            then = self.content(commit, path)
            if then != now:
                changes.append(_text_difference(path, then, now, commit[:8], "now"))
        return changes

    def about(self, names: Sequence[str]) -> list[Version]:
        """The versions about any of `names`, newest first."""
        wanted = set(names)
        if not wanted:
            return []
        searched = [f"--grep=About: {name}" for name in sorted(wanted)]
        return [version for version in self._log("--fixed-strings", *searched)
                if wanted.intersection(version.about)]

    def steps(self, about: Sequence[str]) -> Steps:
        """What undo and redo would do for what is `about` these names, read
        from the versions about them, oldest first: a version is done; one
        that `undoes` the newest done moves it to undone, one that `redoes`
        the newest undone moves it back, and anything new clears what was
        undone. An outside change ends both: undo stops at it."""
        done: list[Version] = []
        undone: list[Version] = []
        barrier: Version | None = None
        for version in reversed(self.about(about)):
            if version.undoes is not None:
                if done and done[-1].id == version.undoes:
                    undone.append(done.pop())
            elif version.redoes is not None:
                if undone and undone[-1].id == version.redoes:
                    done.append(undone.pop())
            elif version.origin == OUTSIDE_CHANGE:
                done, undone, barrier = [], [], version
            else:
                done.append(version)
                undone.clear()
                barrier = None
        undo = redo = None
        if done:
            version = done[-1]
            before = version.parent
            undo = Step(version=version,
                        contents={path: None if before is None else self.content(before, path)
                                  for path in version.files},
                        expected=self.contents(version.id, version.files))
            barrier = None
        if undone:
            version = undone[-1]
            redo = Step(version=version, contents=self.contents(version.id, version.files),
                        expected={path: None if version.parent is None else self.content(version.parent, path)
                                  for path in version.files})
        return Steps(undo=undo, redo=redo, barrier=barrier)


__all__ = ["FIRST_RECORDED", "FileChange", "OUTSIDE_CHANGE", "Step", "Steps", "TIDY_EVERY", "UnknownVersion", "Version",
           "VersionTree", "VersionTreeError", "VersionTreeUnavailable", "subject_key"]
