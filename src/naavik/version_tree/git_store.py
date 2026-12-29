"""The store naavik keeps versions in: an ordinary Git repository of its own
per kind and subject, `$XDG_STATE_HOME/naavik/version-trees/<kind>/<subject
key>/`, worked with the `git` command in an environment of its own (the
user's Git settings and `GIT_*` variables are not read). It is no project's
repository.

Git is how this store keeps versions, never part of what the version tree
offers: each version is a commit whose message holds its summary and, as
trailers, the facts it says about itself (`Origin`, `About`, `Undoes`,
`Redoes`, `Restores`, and one `Moved` per path moved: a JSON object with
`from` and `to`, whose fields an older reader does not know it ignores). No
caller sees a commit, a trailer or a Git command.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, Mapping, Sequence

from naavik.launcher.services.file_lock import FileLock
from naavik.paths import app_dir
from naavik.version_tree.store import VersionStore
from naavik.version_tree.values import (
    Move,
    UnknownVersion,
    Version,
    VersionFacts,
    VersionTreeError,
    VersionTreeUnavailable,
)

#: How many versions a store gains between two tidies (`tidy`), each run
#: away from the recording that reaches the count.
TIDY_EVERY = 1000

_TRAILERS = {"Origin": "origin", "Undoes": "undoes", "Redoes": "redoes", "Restores": "restores"}
_ABOUT, _MOVED = "About", "Moved"
_RECORD, _FIELD = "\x1e", "\x1f"
_LOCK_FILE = "lock"
_SUBJECT_KEY = "naavik.subject"

# One lock per store and process: `writing` nests (record inside a
# caller's `writing`) and is shared by this process's threads.
_LOCKS: dict[Path, "_StoreLock"] = {}
_LOCKS_GUARD = threading.Lock()


@dataclass
class _StoreLock:
    file: FileLock
    threads: threading.RLock = field(default_factory=threading.RLock)
    depth: int = 0


def _store_lock(folder: Path) -> _StoreLock:
    with _LOCKS_GUARD:
        if folder not in _LOCKS:
            _LOCKS[folder] = _StoreLock(FileLock(folder / ".git" / _LOCK_FILE))
        return _LOCKS[folder]


def _move_trailer(move: Move) -> str:
    return f"{_MOVED}: " + json.dumps({"from": move.from_path, "to": move.to_path})


def _read_move(commit: str, value: str) -> Move:
    """A `Moved` trailer's move; refused, naming its version, when it does
    not read as one (never skipped: a launch would lose its file unsaid)."""
    try:
        fields = json.loads(value)
        move = Move(fields["from"], fields["to"])
    except (ValueError, TypeError, KeyError) as error:
        raise VersionTreeError(f"version {commit[:12]} of the version history records a move that cannot be read "
                               f"({value!r}: {error})") from error
    if not isinstance(move.from_path, str) or not isinstance(move.to_path, str):
        raise VersionTreeError(f"version {commit[:12]} of the version history records a move that cannot be read "
                               f"({value!r})")
    return move


def subject_key(subject: str) -> str:
    """The store's folder name for `subject`: readable, and unique by a hash
    of the whole subject."""
    readable = re.sub(r"[^A-Za-z0-9]+", "-", subject).strip("-")[-60:] or "subject"
    return f"{readable}-{hashlib.sha256(subject.encode()).hexdigest()[:12]}"


class GitVersionStore(VersionStore):
    """The versions of one kind and subject, kept in a Git repository of
    naavik's own; made when it first records."""

    def __init__(self, kind: str, subject: str, folder: Path):
        self.kind = kind
        self.subject = subject
        #: The store's own Git repository.
        self.folder = folder

    @classmethod
    def of(cls, kind: str, subject: str) -> "GitVersionStore":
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
            result = subprocess.run(["git", *args], cwd=at or self.folder, input=data, capture_output=True,
                                    env=self._environment(), check=False)
        except OSError as error:
            raise VersionTreeUnavailable(f"version history could not run git: {error}") from error
        if result.returncode not in ok:
            raise VersionTreeUnavailable(
                f"version history ({self.folder}): git {args[0]} failed: {result.stderr.decode().strip()}")
        return result

    def _exists(self) -> bool:
        return (self.folder / ".git").is_dir()

    def _made(self) -> None:
        """Make the store if it is not there: whole, beside it, then moved into
        place at once, so a writer in another process that made it first wins
        and none ever sees it half made (its lock is inside it)."""
        if self._exists():
            return
        self.folder.parent.mkdir(parents=True, exist_ok=True)
        making = Path(tempfile.mkdtemp(prefix=f".{self.folder.name}.making-", dir=self.folder.parent))
        try:
            self._git("init", "--quiet", at=making)
            for key, value in (("user.name", "naavik"), ("user.email", "naavik@localhost"),
                               ("commit.gpgsign", "false"), ("gc.auto", "0"), ("core.autocrlf", "false"),
                               ("core.hooksPath", os.devnull), (_SUBJECT_KEY, self.subject)):
                self._git("config", key, value, at=making)
            try:
                making.rename(self.folder)      # replaces only a missing (or empty) folder
            except OSError:
                if not self._exists():
                    raise
        finally:
            shutil.rmtree(making, ignore_errors=True)

    def _commit(self, version_id: str) -> str:
        if not re.fullmatch(r"[0-9a-f]{4,64}", version_id or ""):
            raise UnknownVersion(f"no version {version_id!r} in this history")
        if not self._exists():
            raise UnknownVersion(f"no version {version_id!r} in this history (nothing recorded yet)")
        commit = self._git("rev-parse", "--verify", "--quiet", f"{version_id}^{{commit}}", ok=(0, 1)).strip()
        if not commit:
            raise UnknownVersion(f"no version {version_id!r} in this history")
        return commit.decode()

    # -- writing -----------------------------------------------------------

    @contextlib.contextmanager
    def writing(self) -> Iterator[None]:
        try:
            self._made()
        except OSError as error:
            raise VersionTreeUnavailable(f"version history cannot make its store {self.folder}: {error}") from error
        lock = _store_lock(self.folder)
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

    def add(self, changes: Mapping[str, bytes | None], facts: VersionFacts) -> Version:
        with self.writing():
            try:
                for path, data in changes.items():
                    target = self.folder / path
                    if data is None:
                        if target.is_file():
                            target.unlink()
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
            except OSError as error:
                raise VersionTreeUnavailable(f"version history cannot write into {self.folder}: {error}") from error
            if changes:
                self._git("add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul",
                          data="\0".join(changes).encode())
            trailers = [f"Origin: {facts.origin}", *(f"{_ABOUT}: {name}" for name in facts.about),
                        *map(_move_trailer, facts.moved)]
            for key, value in (("Undoes", facts.undoes), ("Redoes", facts.redoes), ("Restores", facts.restores)):
                if value is not None:
                    trailers.append(f"{key}: {value}")
            title = facts.summary.replace(_RECORD, " ").replace(_FIELD, " ")
            message = title + "\n\n" + "\n".join(trailers) + "\n"
            self._git("commit", "--quiet", "--no-verify", "--allow-empty", "--file", "-", data=message.encode())
            recorded = self.version(self._git("rev-parse", "HEAD").strip().decode())
            if int(self._git("rev-list", "--count", "HEAD").strip()) % TIDY_EVERY == 0:
                threading.Thread(target=self._tidy_quietly, daemon=True).start()
            return recorded

    def tidy(self) -> None:
        """Pack the store (Git's own tidying, which never runs by itself in
        it so that no recording waits for it)."""
        if self._exists():
            with self.writing():
                self._git("gc", "--quiet")

    def _tidy_quietly(self) -> None:
        with contextlib.suppress(VersionTreeUnavailable, OSError):
            self.tidy()

    # -- reading -----------------------------------------------------------

    def _log(self, *args: str, paths: Sequence[str] | None = None) -> list[Version]:
        if not self._exists() or self._git("rev-parse", "--verify", "--quiet", "HEAD", ok=(0, 1)).strip() == b"":
            return []
        selection = ["--", *paths] if paths else []
        output = self._git(
            # Every path a version wrote or removed: Git's guess at renames would name only the new one.
            "log", "-z", "--full-diff", "--name-only", "--no-renames",
            f"--format={_RECORD}%H{_FIELD}%P{_FIELD}%ct{_FIELD}%s{_FIELD}%(trailers:only,unfold){_FIELD}",
            *args, *selection).decode()
        versions = []
        for record in output.split(_RECORD)[1:]:
            commit, parents, time, summary, trailer_text, names = record.split(_FIELD)
            trailers: dict[str, str] = {}
            about: list[str] = []
            moved: list[Move] = []
            for line in trailer_text.splitlines():
                key, _, value = line.partition(": ")
                if key == _ABOUT:
                    about.append(value.strip())
                elif key == _MOVED:
                    moved.append(_read_move(commit, value.strip()))
                elif key in _TRAILERS:
                    trailers[_TRAILERS[key]] = value.strip()
            versions.append(Version(
                id=commit, parent=parents.split()[0] if parents.strip() else None,
                time=datetime.fromtimestamp(int(time), tz=timezone.utc),
                origin=trailers.pop("origin", ""), summary=summary,
                files=tuple(name for name in names.lstrip("\0\n").split("\0") if name),
                about=tuple(about), moved=tuple(moved), **trailers))
        return versions

    def version(self, version_id: str) -> Version:
        return self._log("--max-count=1", self._commit(version_id))[0]

    def log(self, *, limit: int | None = None, start: str | None = None,
            paths: Sequence[str] | None = None, about: Sequence[str] | None = None,
            with_moves: bool = False) -> list[Version]:
        wanted = None if about is None else set(about)
        if wanted is not None and not wanted:
            return []
        # Found by their message (any of these lines), then kept only when they really say it.
        found_by = [*(f"--grep={_ABOUT}: {name}" for name in sorted(wanted or ())),
                    *([f"--grep={_MOVED}: "] if with_moves else [])]
        args = ["--fixed-strings", *found_by] if found_by else []
        if not found_by and limit is not None:
            args.append(f"--max-count={limit}")
        if start is not None:
            args.append(self._commit(start))
        versions = self._log(*args, paths=paths)
        if wanted is not None:
            versions = [version for version in versions if wanted.intersection(version.about)]
        if with_moves:
            versions = [version for version in versions if version.moved]
        return versions[:limit] if found_by else versions

    def contents(self, version_id: str, paths: Sequence[str]) -> dict[str, bytes | None]:
        commit = self._commit(version_id)
        found: dict[str, bytes | None] = {}
        # One `git cat-file` for every path it can name on a line of its own.
        batched = [path for path in dict.fromkeys(paths) if "\n" not in path]
        if batched:
            output = self._git("cat-file", "--batch", data="".join(f"{commit}:{path}\n" for path in batched).encode())
            position = 0
            for path in batched:
                end = output.index(b"\n", position)
                header = output[position:end].split(b" ")
                position = end + 1
                if header[-1] == b"missing" or len(header) != 3 or not header[2].isdigit():
                    found[path] = None
                    continue
                size = int(header[2])
                found[path] = output[position:position + size] if header[1] == b"blob" else None
                position += size + 1
        for path in paths:
            if path not in found:
                result = self._run("cat-file", "blob", f"{commit}:{path}", ok=(0, 128))
                found[path] = result.stdout if result.returncode == 0 else None
        return {path: found[path] for path in paths}

    def changed_paths(self, before: str, after: str, paths: Sequence[str] | None = None) -> list[str]:
        selection = ["--", *paths] if paths else []
        output = self._git("diff", "--name-only", "--no-renames", "-z", self._commit(before), self._commit(after),
                           *selection)
        return sorted(name for name in output.decode().split("\0") if name)


__all__ = ["GitVersionStore", "TIDY_EVERY", "subject_key"]
