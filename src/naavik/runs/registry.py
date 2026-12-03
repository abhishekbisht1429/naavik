"""Writing and reading run records (see the package docstring for the
layout). The launching process writes the run's launch events (`events.jsonl`,
an ordinary `naavik.events` store); each worker writes its own
`rank-<r>.json`; the CLI only reads. A run recorded before launch events
(it has a `run.json`) is still read."""

from __future__ import annotations

import json
import os
import socket
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Mapping, NamedTuple, Sequence

import yaml

from naavik import events
from naavik.runs.ids import is_run_id, run_id_time

#: The variable naming the registry (`naavik.paths.env`: `NAAVIK_RUNS`,
#: or its earlier name `TRAINING_FRAMEWORK_RUNS`); `off` turns it off.
ENV_NAME = "RUNS"
ENV_DIRECTORY = "NAAVIK_RUNS"
OFF = "off"
#: A run's launch events, in its run directory.
EVENTS_FILE = "events.jsonl"
#: The record of a run from before launch events (read only).
RUN_FILE = "run.json"
CONFIGS = "configs"
#: A mission's registry of its own runs, in its directory.
RUN_RECORDS = "run_records"

#: Run states, derived (never stored): from the `finished` event, else from
#: whether the launching process still runs.
DONE, FAILED, INTERRUPTED = "done", "failed", "interrupted"
RUNNING, ENDED_WITHOUT_RECORD, UNKNOWN = "running", "ended without a record", "unknown"
_FINISHED_STATES = {"ok": DONE, "failed": FAILED, "interrupted": INTERRUPTED}


def registry_dir() -> Path | None:
    """The registry of this machine, or None when it is turned off."""
    from naavik.paths import app_dir, env

    configured = env(ENV_NAME)
    if configured == OFF:
        return None
    if configured:
        return Path(configured)
    return app_dir("data") / "runs"


@contextmanager
def recording_in(directory: Path) -> Iterator[bool]:
    """Runs of this process are recorded in the registry `directory`, unless
    recording is turned off (yields whether they are)."""
    from naavik.paths import EARLIER_VARIABLE_PREFIX, VARIABLE_PREFIX

    if registry_dir() is None:
        yield False
        return
    # Both names are one setting: the earlier one would contradict this.
    names = (VARIABLE_PREFIX + ENV_NAME, EARLIER_VARIABLE_PREFIX + ENV_NAME)
    before = {name: os.environ.pop(name, None) for name in names}
    os.environ[names[0]] = str(directory)
    try:
        yield True
    finally:
        for name, value in before.items():
            os.environ.pop(name, None)
            if value is not None:
                os.environ[name] = value


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _json(value: Any) -> str:
    # Values that are not JSON (a path, a dtype) are recorded as their text.
    return json.dumps(value, sort_keys=True, default=str)


def _write_once(path: Path, data: bytes) -> None:
    """Atomic, and never over an existing file (records are immutable)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.link(temporary, path)          # fails if the file exists
    finally:
        os.unlink(temporary)


def config_sha256(config: Mapping) -> str:
    import hashlib

    return hashlib.sha256(json.dumps(config, sort_keys=True, separators=(",", ":"),
                                     default=str).encode()).hexdigest()


# The launch's events --------------------------------------------------------------------


@events.event_type("launch.started")
@dataclass(frozen=True)
class LaunchStarted:
    """The launch's record: what was run, where, on which code and
    environment (written before anything is built)."""
    record: dict


@events.event_type("launch.session")
@dataclass(frozen=True)
class LaunchSession:
    """One session the launch built."""
    index: int
    type: str | None = None
    session_dir: str | None = None
    config_sha256: str | None = None
    config_sources: tuple = ()


@events.event_type("launch.finished")
@dataclass(frozen=True)
class LaunchFinished:
    """How the launching process ended (ok, failed, interrupted); the writer
    closes with the same status."""
    status: str
    error: str | None = None
    #: Each worker's last iteration.
    last_iteration: tuple = ()


@events.event_type("launch.worker")
@dataclass(frozen=True)
class LaunchWorker:
    """A worker's device, as it uses it (sent by the worker, written by the
    launching process); read back as `Run.ranks`."""
    rank: int
    facts: dict


#: `RunWriter.event` names and `Run.events` names of the launch's event types.
_EVENT_TYPES = {"session": LaunchSession, "worker": LaunchWorker, "finished": LaunchFinished}
_EVENT_NAMES = {"launch.session": "session", "launch.finished": "finished"}


def launch_event_store(run_directory, on_warning: Callable[[str], None] | None = None
                       ) -> events.EventStore:
    """Where a run's launch events live: the one place that says so, for the
    launching process and every reader."""
    return events.FileStore(Path(run_directory) / EVENTS_FILE, on_warning=on_warning)


# Writing --------------------------------------------------------------------------


class RunWriter:
    """The launching process's handle on its run's record: the one writer of
    its launch events."""

    def __init__(self, root: Path, run_id: str):
        if not is_run_id(run_id):
            raise ValueError(f"{run_id!r} is not a run id")
        self.root = Path(root)
        self.run_id = run_id
        self.directory = self.root / run_id
        self._writer: events.EventWriter | None = None

    @classmethod
    def create(cls, root: Path, record: Mapping,
               on_error: Callable[[str], None] | None = None) -> "RunWriter":
        """Start a run's record: its launch events, opened with `record`
        (`launch.started`). An existing run id is refused (FileExistsError).
        `on_error` hears a later write failure (the writer reports it once)."""
        writer = cls(root, record["run_id"])
        writer.directory.mkdir(parents=True, exist_ok=False)
        writer._writer = events.EventWriter(launch_event_store(writer.directory), on_error=on_error)
        writer._emit(LaunchStarted(json.loads(_json(dict(record)))))
        return writer

    def _emit(self, data) -> None:
        if self._writer is None or self._writer.closed:
            raise RuntimeError(f"run {self.run_id}'s launch events writer is not open")
        self._writer.emit(data)
        self._writer.flush()           # lifecycle facts: readers see each at once

    def store_config(self, config: Mapping) -> str:
        """Store a resolved config once (by content); returns its sha256."""
        sha = config_sha256(config)
        path = self.root / CONFIGS / f"{sha}.yaml"
        if not path.exists():
            try:
                _write_once(path, yaml.safe_dump(json.loads(_json(config)), sort_keys=False).encode())
            except FileExistsError:        # another run stored the same config just now
                pass
        return sha

    def event(self, event: str, **fields) -> None:
        """Append one event: `session`, `worker` or `finished` (only the
        launching process writes events). `finished` closes the launch events writer with its
        status."""
        if event not in _EVENT_TYPES:
            raise ValueError(f"{event!r} is not a launch event (one of {sorted(_EVENT_TYPES)})")
        data = _EVENT_TYPES[event](**json.loads(_json(fields)))
        self._emit(data)
        if event == "finished":
            self._writer.close(outcome=data.status)


def write_rank(run_directory: Path, rank: int, facts: Mapping) -> None:
    """A worker's own record (each rank writes its file once)."""
    _write_once(Path(run_directory) / f"rank-{rank}.json",
                (_json({"rank": rank, "at": now(), **facts}) + "\n").encode())


# Reading --------------------------------------------------------------------------


class RunCheckpoint(NamedTuple):
    """A complete checkpoint of a run: its directory, and the iteration its
    manifest records (None when it records none or cannot be read)."""

    path: str
    iteration: int | None


@dataclass
class Run:
    run_id: str
    directory: Path
    record: dict
    events: list[dict] = field(default_factory=list)
    ranks: dict[int, dict] = field(default_factory=dict)
    #: What could not be read (a damaged line or file), kept, not hidden.
    problems: list[str] = field(default_factory=list)

    @property
    def finished(self) -> dict | None:
        return next((e for e in reversed(self.events) if e.get("event") == "finished"), None)

    @property
    def sessions(self) -> list[dict]:
        """The launch's sessions, as recorded once they were built."""
        return [e for e in self.events if e.get("event") == "session"]

    @property
    def session_dirs(self) -> list[str]:
        return [e["session_dir"] for e in self.sessions if e.get("session_dir")]

    @property
    def state(self) -> str:
        finished = self.finished
        if finished is not None:
            return _FINISHED_STATES.get(finished.get("status"), UNKNOWN)
        if self.record.get("host") != socket.gethostname():
            return UNKNOWN                 # another machine's run: sync it again
        from naavik.launcher.remote.runtime import process_start_time

        start = process_start_time(self.record.get("pid"))
        if start is not None and start == self.record.get("process_start_time"):
            return RUNNING
        return ENDED_WITHOUT_RECORD

    @property
    def started(self) -> datetime:
        """When it started, from its id."""
        return run_id_time(self.run_id)

    # What its record says, typed.

    @property
    def host(self) -> str | None:
        """The machine it ran on."""
        return self.record.get("host")

    @property
    def code(self) -> dict | None:
        """The code it ran (`facts.code_identity`: sha, dirty, snapshot, ...)."""
        return self.record.get("code")

    @property
    def launch(self) -> dict:
        """How it was launched: operation, command, mission and experiment,
        checkpoint, note."""
        return self.record.get("launch") or {}

    def checkpoints(self) -> list[RunCheckpoint]:
        """Every complete checkpoint under its session directories (derived
        from their manifests, not recorded)."""
        found = []
        for directory in self.session_dirs:
            for manifest in sorted(Path(directory).rglob("manifest.json")):
                try:
                    iteration = json.loads(manifest.read_text()).get("iteration")
                except (OSError, ValueError):
                    iteration = None
                found.append(RunCheckpoint(str(manifest.parent), iteration))
        return found

    def config(self, root: Path, index: int = 0) -> dict | None:
        """Session `index`'s resolved config, from the registry `root`."""
        sessions = self.sessions
        if index >= len(sessions) or not sessions[index].get("config_sha256"):
            return None
        path = Path(root) / CONFIGS / f"{sessions[index]['config_sha256']}.yaml"
        return yaml.safe_load(path.read_text()) if path.exists() else None


def read_run(directory: Path) -> Run:
    """A run's record, from its launch events (or, for a run recorded before
    launch events, its `run.json`)."""
    directory = Path(directory)
    if not (directory / RUN_FILE).exists():
        return _read_launch_log(directory)
    record = json.loads((directory / RUN_FILE).read_text())
    run = Run(record["run_id"], directory, record)
    events = directory / EVENTS_FILE
    if events.exists():
        for number, line in enumerate(events.read_text().splitlines(), 1):
            if not line.strip():
                continue
            try:
                run.events.append(json.loads(line))
            except ValueError:
                run.problems.append(f"{EVENTS_FILE} line {number} is damaged")
    _read_ranks(run)
    return run


def _read_launch_log(directory: Path) -> Run:
    if not (directory / EVENTS_FILE).exists():
        raise FileNotFoundError(f"{directory} has neither launch events nor a {RUN_FILE}")
    problems: list[str] = []
    store = launch_event_store(directory, on_warning=problems.append)
    record, recorded, ranks, cursor = None, [], {}, None
    while True:
        result = store.read(cursor)
        for event in result.events:
            if event.type == "launch.started":
                record = event.data.get("record")
            elif event.type == "launch.worker":
                worker = event.data
                if isinstance(worker.get("rank"), int):
                    ranks.setdefault(worker["rank"], {"rank": worker["rank"], "at": event.time,
                                                      **(worker.get("facts") or {})})
            elif event.type in _EVENT_NAMES:
                recorded.append({"event": _EVENT_NAMES[event.type], "at": event.time, **event.data})
        cursor = result.cursor
        if not result.events:
            break
    if not isinstance(record, dict) or "run_id" not in record:
        raise ValueError(f"{directory / EVENTS_FILE} has no launch.started record")
    run = Run(record["run_id"], directory, record, recorded, problems=problems)
    _read_ranks(run)                # rank files: a run recorded before launch.worker
    for rank, facts in ranks.items():
        run.ranks.setdefault(rank, facts)
    return run


def _read_ranks(run: Run) -> None:
    for path in sorted(run.directory.glob("rank-*.json")):
        try:
            data = json.loads(path.read_text())
            run.ranks[int(data["rank"])] = data
        except (ValueError, KeyError, TypeError):
            run.problems.append(f"{path.name} is damaged")


def list_runs(root: Path, *, state: str | None = None) -> tuple[list[Run], list[str]]:
    """Every run of a registry (`state`: only those in it, such as
    `RUNNING`), newest first, and what could not be read."""
    runs, problems = [], []
    root = Path(root)
    if not root.exists():
        return runs, problems
    for directory in sorted(root.iterdir(), reverse=True):
        if not is_run_id(directory.name):
            continue
        try:
            run = read_run(directory)
        except (OSError, ValueError, KeyError) as error:
            problems.append(f"{directory.name}: {type(error).__name__}: {error}")
            continue
        if state is None or run.state == state:
            runs.append(run)
    return runs, problems


def find_run(root: Path, prefix: str) -> Run:
    """The one run whose id starts with `prefix` (case-insensitive)."""
    prefix = prefix.upper()
    matches = [path for path in Path(root).iterdir()
               if is_run_id(path.name) and path.name.startswith(prefix)] if Path(root).exists() else []
    if not matches:
        from naavik.launcher.errors import NotFound

        raise NotFound(f"no run with an id starting with {prefix!r} in {root}")
    if len(matches) != 1:
        from naavik.launcher.errors import Ambiguous

        found = f"{len(matches)} runs ({', '.join(sorted(p.name for p in matches)[:5])})"
        raise Ambiguous(f"{found} with an id starting with {prefix!r} in {root}")
    return read_run(matches[0])


def find_run_in(roots: Sequence[Path], prefix: str) -> Run:
    """The one run of the registries `roots` whose id starts with `prefix`."""
    from naavik.launcher.errors import Ambiguous, NotFound

    found, missing = {}, []
    for root in roots:
        try:
            run = find_run(root, prefix)
            found[run.run_id] = run
        except NotFound as error:
            missing.append(error)
    if len(found) > 1:
        raise Ambiguous(f"{len(found)} runs ({', '.join(sorted(found)[:5])}) with an id starting with {prefix!r}")
    if not found:
        raise missing[0]
    return next(iter(found.values()))


def parent_of(run: Run, runs: list[Run]) -> Run | None:
    """The run a resume or extension continues: the latest earlier run whose
    sessions include a session directory this run restored."""
    if (run.record.get("launch") or {}).get("operation") not in ("resume", "extend"):
        return None
    mine = set(run.session_dirs)
    earlier = [other for other in runs if other.run_id < run.run_id and mine & set(other.session_dirs)]
    return max(earlier, key=lambda other: other.run_id) if earlier else None
