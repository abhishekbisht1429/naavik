"""Finding sessions under one or more directories and loading each one: its
TensorBoard scalars, its dumped config, and (for an HPC task) its matrix
values.

A session is found by its directory, `<sessions_dir>/session_<timestamp>/`, the
directory a session writes `config.yaml` and its TensorBoard writers'
directories into. A resumed session keeps writing into the same one, adding one
event file per attempt to each writer directory. Nothing here needs HPC
files: an HPC task (`.../tasks/<group>/<experiment>/<NNN>/` holding
`variant.json` and `sessions/session_<timestamp>/`) is a session that also has
a task name and matrix values.
"""

from __future__ import annotations

import copy
import dataclasses
import fnmatch
import glob
import json
import math
import os
import threading
from collections import OrderedDict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any

import yaml

from naavik.components.config import COMPONENT_GROUPS
from naavik.file_stamps import changed, parsed, stamp
from naavik.reporting.config_paths import format_path
from naavik.components.optional import TENSORBOARD_MISSING, tensorboard_installed
from naavik.reporting.events import REMEMBERED_POINTS, Point, read_event_file
from naavik.reporting.session_metrics import event_store_metrics
from naavik.session.session_events import SESSION_EVENTS_FILE

SESSION_DIR_PREFIX = "session_"
CONFIG_FILE = "config.yaml"
EXTENSION_CONFIG_GLOB = "config_extension_*.yaml"
VARIANT_FILE = "variant.json"
EVENT_FILE_PREFIX = "events.out.tfevents."


class ReportError(Exception):
    """The report cannot be made as asked (a bad root, filter, or option)."""


@dataclass
class Attempt:
    """One event file of a writer: one launch of the session (a fresh start or a
    resume)."""

    path: str            # relative to the session directory
    first_wall_time: float | None
    points: int
    damage: str | None


@dataclass
class SessionRecord:
    session_id: str
    session_dir: str
    task: str | None
    config: dict | None
    #: Matrix values of an HPC task, by label (`component:path` or `path`).
    variant: dict[str, Any]
    #: The same labels, mapped to where the value is in this session's
    #: `config.yaml`: the address's path, under its component's entry (top
    #: level or in a component group) when it names one; None when the
    #: component is not in the config.
    variant_paths: dict[str, str | None]
    #: How many times the session was extended (`config_extension_*.yaml`).
    extensions: int
    #: Writer directories, relative to the session directory.
    writers: list[str]
    attempts: list[Attempt]
    #: Every scalar tag, merged over the attempts, sorted by step.
    scalars: dict[str, list[Point]]
    #: Points a later attempt wrote again (the steps after the checkpoint a
    #: resume started from), per tag; the later attempt's value is kept.
    rewritten: dict[str, int]
    problems: list[str] = field(default_factory=list)
    #: The code the session ran (`code_text`), from its HPC task record or its
    #: run record; None when unknown (sessions older than these records).
    code: str | None = None
    #: The training config file a batch task was made from, when its batch
    #: used more than one (from its record); None otherwise.
    config_file: str | None = None
    #: Why it ran (`naavik run --note`, a manifest's `description`): from
    #: its task record or its run record; shown, never compared.
    note: str | None = None
    #: For an experiment of a recipe with `from_mission`: the checkpoint it
    #: analysed, from its record ({mission, experiment, checkpoint,
    #: iteration, into, variant}); None otherwise.
    source: dict | None = None


@dataclass
class Discovery:
    roots: list[str]
    sessions: list[SessionRecord]
    #: Problems that belong to no session (event files outside any session
    #: directory).
    problems: list[str]


@dataclass
class _Located:
    session_dir: str
    root: str
    event_files: list[str] = field(default_factory=list)
    task_dir: str | None = None


def discover_sessions(
        *roots: str | os.PathLike,
        include: Sequence[str] = (),
        exclude: Sequence[str] = (),
        metrics_from_events: bool = True,
) -> Discovery:
    """Every session under `roots`, loaded.

    A root may be a directory of session directories (a `sessions_dir`),
    any directory above them (a batch, `hpc-results/<batch-id>`), or one
    session directory. Session ids are paths relative to the root (an HPC
    task's id is its task name); with more than one root they start with
    the root's directory name. `include`/`exclude` are globs on session ids.
    `metrics_from_events=False` leaves out the metrics each session's event
    store recorded: its `scalars` are its TensorBoard files' only (for a caller
    that reads the stores itself, as `naavik.presentation` does).
    """
    if not roots:
        raise ReportError("give at least one directory to look for sessions in")
    resolved = []
    for root in roots:
        path = os.path.abspath(os.fspath(root))
        if not os.path.isdir(path):
            raise ReportError(f"{os.fspath(root)!r} is not a directory")
        resolved.append(path)
    if len(set(resolved)) != len(resolved):
        raise ReportError("the same directory is given twice")

    problems: list[str] = []
    located: dict[str, _Located] = {}
    for root in resolved:
        for session_dir, entry in _locate(root, problems).items():
            if session_dir in located:
                raise ReportError(
                    f"session {session_dir} is under two of the given directories "
                    f"({located[session_dir].root} and {root}); give "
                    "directories that do not contain one another"
                )
            located[session_dir] = entry

    recorded_code = _recorded_code({mission for entry in located.values() if entry.task_dir is not None
                                    for mission in _missions_above(entry.task_dir)})
    ids, notes = _session_ids(located, len(resolved) > 1)
    session_problems: dict[str, list[str]] = {}
    for message, session_dir in notes:
        session_problems.setdefault(session_dir, []).append(message)
    for pattern in (*include, *exclude):
        if not isinstance(pattern, str) or not pattern:
            raise ReportError(f"--include/--exclude need a glob; got {pattern!r}")

    sessions = []
    for session_dir, session_id in sorted(ids.items(), key=lambda item: item[1]):
        if include and not any(fnmatch.fnmatchcase(session_id, p) for p in include):
            continue
        if any(fnmatch.fnmatchcase(session_id, p) for p in exclude):
            continue
        session = _load(session_id, located[session_dir], metrics_from_events)
        session.problems[:0] = session_problems.get(session_dir, [])
        # By the run records' (real) session directories: resolved only when there are any.
        recorded = (recorded_code.get(os.path.realpath(session_dir)) or {}) if recorded_code else {}
        if session.code is None:
            session.code = code_text(recorded.get("code"))
        if session.note is None:
            session.note = recorded.get("note")
        sessions.append(session)
    return Discovery(roots=resolved, sessions=sessions, problems=problems)


def _locate(root: str, problems: list[str]) -> dict[str, _Located]:
    """Session directories under `root` with their event files."""
    found: dict[str, _Located] = {}
    for directory, subdirectories, files in os.walk(root):
        subdirectories.sort()
        if (
                os.path.basename(directory).startswith(SESSION_DIR_PREFIX)
                and CONFIG_FILE in files
        ):
            found.setdefault(directory, _Located(directory, root))
        for name in sorted(files):
            if not name.startswith(EVENT_FILE_PREFIX):
                continue
            path = os.path.join(directory, name)
            session_dir = _session_dir_of(path, root)
            if session_dir is None:
                problems.append(
                    f"{os.path.relpath(path, root)}: an event file in no "
                    f"{SESSION_DIR_PREFIX}* directory; not reported"
                )
                continue
            found.setdefault(session_dir, _Located(session_dir, root)).event_files.append(path)
    for entry in found.values():
        entry.task_dir = _task_dir_of(entry.session_dir)
    return found


def _session_dir_of(event_file: str, root: str) -> str | None:
    """The nearest directory above `event_file`, up to `root`, named like a
    session directory."""
    directory = os.path.dirname(event_file)
    while True:
        if os.path.basename(directory).startswith(SESSION_DIR_PREFIX):
            return directory
        if directory == root:
            return None
        directory = os.path.dirname(directory)


def _task_dir_of(session_dir: str) -> str | None:
    """The HPC task directory (`<task>/sessions/session_*`, with
    `variant.json`) a session directory belongs to, if any."""
    sessions = os.path.dirname(session_dir)
    if os.path.basename(sessions) != "sessions":
        return None
    task_dir = os.path.dirname(sessions)
    return task_dir if os.path.isfile(os.path.join(task_dir, VARIANT_FILE)) else None


def _task_name(task_dir: str, root: str) -> str:
    """`<group>/<experiment>/<NNN>`: the path after the last `tasks`
    directory, else the path relative to the root."""
    parts = task_dir.split(os.sep)
    if "tasks" in parts[:-1]:
        last = len(parts) - 1 - parts[::-1].index("tasks")
        return "/".join(parts[last + 1:])
    relative = os.path.relpath(task_dir, root)
    return os.path.basename(task_dir) if relative.startswith("..") else relative.replace(os.sep, "/")


def _session_ids(
        located: dict[str, _Located],
        prefix_roots: bool,
) -> tuple[dict[str, str], list[tuple[str, str]]]:
    """Session id by session directory, and (problem, session directory) pairs
    found while naming them."""
    by_task: dict[tuple[str, str], list[str]] = {}
    for session_dir, entry in located.items():
        if entry.task_dir is not None:
            by_task.setdefault((entry.root, _task_name(entry.task_dir, entry.root)), []).append(session_dir)

    ids: dict[str, str] = {}
    notes: list[tuple[str, str]] = []
    for session_dir, entry in located.items():
        if entry.task_dir is not None:
            task = _task_name(entry.task_dir, entry.root)
            siblings = by_task[(entry.root, task)]
            session_id = task
            if len(siblings) > 1:
                session_id = f"{task}/{os.path.basename(session_dir)}"
                notes.append((
                    f"experiment {task} has {len(siblings)} session directories; "
                    "each is reported as its own session",
                    session_dir,
                ))
        elif session_dir == entry.root:
            session_id = os.path.basename(session_dir)
        else:
            session_id = os.path.relpath(session_dir, entry.root).replace(os.sep, "/")
        if prefix_roots:
            session_id = f"{os.path.basename(entry.root)}/{session_id}"
        ids[session_dir] = session_id

    seen: dict[str, str] = {}
    for session_dir, session_id in ids.items():
        if session_id in seen:
            raise ReportError(
                f"two sessions would both be called {session_id!r}: {seen[session_id]} and "
                f"{session_dir}; give the directories separately or under "
                "parents with different names"
            )
        seen[session_id] = session_dir
    return ids, notes


#: Where an HPC task keeps its record (next to `variant.json`).
TASK_RECORD_FILE = "record.json"


def code_text(code: dict | None) -> str | None:
    """A session's code as compared in summaries: the commit, marked when it is a
    snapshot of a working tree or a dirty checkout; None when unknown."""
    if not isinstance(code, dict) or not isinstance(code.get("sha"), str) or not code["sha"]:
        return None
    text = code["sha"][:12]
    if code.get("snapshot"):
        return f"{text} (snapshot)"
    if code.get("dirty"):
        return f"{text} (dirty)"
    return text


def _task_facts(task_dir: str | None, problems: list[str]) -> tuple:
    """(code, config file, note, source) of an HPC task, from its record:
    its batch's commit, the training config file it was made from, why it
    ran, and the checkpoint it analysed (`from_mission`)."""
    if task_dir is None:
        return None, None, None, None
    path = os.path.join(task_dir, TASK_RECORD_FILE)
    if not os.path.exists(path):
        return None, None, None, None      # still running, or not fetched
    try:
        record = parsed(path, json.loads)
    except (OSError, ValueError) as error:
        problems.append(f"{TASK_RECORD_FILE} cannot be read ({error!r}); its code is unknown")
        return None, None, None, None
    if not isinstance(record, dict):
        return None, None, None, None
    config_file, note, source = record.get("config_file"), record.get("note"), record.get("source")
    return (code_text(record), config_file if isinstance(config_file, str) else None,
            note if isinstance(note, str) else None, source if isinstance(source, dict) else None)


def _missions_above(task_dir: str) -> list[str]:
    """The mission directory (with run records) that holds a task directory
    (`<mission>/tasks/...`), if any."""
    parts = os.path.abspath(task_dir).split(os.sep)
    above = [os.sep.join(parts[:i]) or os.sep for i, part in enumerate(parts) if part == "tasks"]
    from naavik.runs.registry import RUN_RECORDS

    return [path for path in above[-1:] if os.path.isdir(os.path.join(path, RUN_RECORDS))]


def _recorded_code(missions: Iterable[str] = ()) -> dict[str, dict]:
    """`{"code", "note"}` of every run in this machine's run registry and in
    the mission directories `missions`, by (real) session directory."""
    from naavik.runs.registry import RUN_RECORDS, list_runs, registry_dir

    roots = [root for root in (registry_dir(), *(os.path.join(mission, RUN_RECORDS) for mission in sorted(missions)))
             if root is not None]
    found = {}
    for run in (run for root in roots for run in list_runs(root)[0]):
        for session_dir in run.session_dirs:
            found[os.path.realpath(session_dir)] = {
                "code": run.record.get("code"),
                "note": (run.record.get("launch") or {}).get("note")}
    return found


#: What discovery made of each session directory (newest asked last), with the stamps of the files it
#: was made from: a process that discovers the same sessions for every request (the bridge) makes a
#: record again only when one of them changed. Together they hold at most `REMEMBERED_POINTS` points
#: (a record with none counts as one), the longest unasked forgotten first.
_kept_records: OrderedDict[tuple[str, bool], tuple[tuple, dict[str, list[int] | None], SessionRecord]] = OrderedDict()
_kept_points = 0
_keeping = threading.Lock()


def _load(session_id: str, entry: _Located, metrics_from_events: bool) -> SessionRecord:
    """The record of a session directory: the one made before while none of
    the files it was made from changed, else made now. Each caller gets its
    own copy."""
    global _kept_points
    key = (entry.session_dir, metrics_from_events)
    made_as = (session_id, entry.root, entry.task_dir, tuple(entry.event_files))
    with _keeping:
        kept = _kept_records.get(key)
    if kept is not None and kept[0] == made_as and not changed(kept[1]):
        with _keeping:
            if key in _kept_records:
                _kept_records.move_to_end(key)
        return _copied(kept[2])
    # Stamped before reading: a file changed while the record is made is made again next time.
    files = {path: stamp(path) for path in _made_from(entry, metrics_from_events)}
    record = _made(session_id, entry, metrics_from_events)
    weight = max(1, sum(len(points) for points in record.scalars.values()))
    with _keeping:
        if (old := _kept_records.pop(key, None)) is not None:
            _kept_points -= max(1, sum(len(points) for points in old[2].scalars.values()))
        if weight <= REMEMBERED_POINTS:
            _kept_records[key] = (made_as, files, record)
            _kept_points += weight
        while _kept_points > REMEMBERED_POINTS:
            _, (_, _, forgotten) = _kept_records.popitem(last=False)
            _kept_points -= max(1, sum(len(points) for points in forgotten.scalars.values()))
    return _copied(record)


def _made_from(entry: _Located, metrics_from_events: bool) -> list[str]:
    """Every file a session's record is made from: its config, its events and
    TensorBoard files, its task's matrix values and record, and its directory
    (a file added or removed there: an extension, the store's summary)."""
    session_dir = entry.session_dir
    files = [session_dir, os.path.join(session_dir, CONFIG_FILE), *entry.event_files]
    if metrics_from_events:
        files.append(os.path.join(session_dir, SESSION_EVENTS_FILE))
    if entry.task_dir is not None:
        files += [os.path.join(entry.task_dir, VARIANT_FILE), os.path.join(entry.task_dir, TASK_RECORD_FILE)]
    return files


def _copied(record: SessionRecord) -> SessionRecord:
    """A record of its own: changing it changes nothing kept (points are frozen, so shared)."""
    return dataclasses.replace(
        record, config=copy.deepcopy(record.config), variant=copy.deepcopy(record.variant),
        variant_paths=dict(record.variant_paths), writers=list(record.writers),
        attempts=[dataclasses.replace(attempt) for attempt in record.attempts],
        scalars={tag: list(points) for tag, points in record.scalars.items()}, rewritten=dict(record.rewritten),
        problems=list(record.problems), source=copy.deepcopy(record.source))


def _made(session_id: str, entry: _Located, metrics_from_events: bool) -> SessionRecord:
    session_dir = entry.session_dir
    problems: list[str] = []
    config = _load_config(session_dir, problems)
    variant, variant_paths = ({}, {})
    task = None
    if entry.task_dir is not None:
        task = _task_name(entry.task_dir, entry.root)
        variant, variant_paths = _load_variant(entry.task_dir, config, problems)
    extensions = len(glob.glob(os.path.join(glob.escape(session_dir), EXTENSION_CONFIG_GLOB)))

    by_writer: dict[str, list[str]] = {}
    for path in entry.event_files:
        writer = os.path.relpath(os.path.dirname(path), session_dir).replace(os.sep, "/")
        by_writer.setdefault(writer, []).append(path)
    from_events = event_store_metrics(session_dir) if metrics_from_events else None
    if not by_writer and from_events is None and metrics_from_events:
        problems.append("no TensorBoard event files")
    if by_writer and not tensorboard_installed():
        problems.append(f"its TensorBoard files are not read: {TENSORBOARD_MISSING}")
        by_writer = {}
    writers = sorted(by_writer)
    attempts: list[Attempt] = []
    scalars: dict[str, list[Point]] = {}
    rewritten: dict[str, int] = {}
    for writer in writers:
        prefix = f"{writer}/" if len(writers) > 1 else ""
        merged, writer_attempts = _merge_writer(by_writer[writer], session_dir, problems)
        attempts.extend(writer_attempts)
        for tag, (points, count) in merged.items():
            scalars[prefix + tag] = points
            if count:
                rewritten[prefix + tag] = count
    if from_events is not None:
        _add_event_metrics(from_events, scalars, rewritten, attempts, problems, by_writer=bool(by_writer))
    for tag, points in scalars.items():
        bad = sum(1 for point in points if not math.isfinite(point.value))
        if bad:
            problems.append(f"{tag}: {bad} non-finite value(s) (nan/inf)")
    record = SessionRecord(
        session_id=session_id,
        session_dir=session_dir,
        task=task,
        config=config,
        variant=variant,
        variant_paths=variant_paths,
        extensions=extensions,
        writers=writers,
        attempts=attempts,
        scalars=dict(sorted(scalars.items())),
        rewritten=rewritten,
        problems=problems,
    )
    record.code, record.config_file, record.note, record.source = _task_facts(entry.task_dir, record.problems)
    return record


def _add_event_metrics(from_events, scalars: dict[str, list[Point]], rewritten: dict[str, int],
                       attempts: list[Attempt], problems: list[str], *, by_writer: bool) -> None:
    """The metrics a session's events recorded, added to what its TensorBoard
    files hold: a tag those files have keeps their points (as reports did
    before the events were read); a tag only the events have is added, and
    said when the session has TensorBoard files too (two sources, so no tag
    is taken from them silently)."""
    problems.extend(from_events.problems)
    added = [tag for tag in from_events.scalars if tag not in scalars]
    for tag in added:
        scalars[tag] = from_events.scalars[tag]
        if tag in from_events.rewritten:
            rewritten[tag] = from_events.rewritten[tag]
    if by_writer and added:
        problems.append(f"from its {SESSION_EVENTS_FILE} (its TensorBoard files do not have them): "
                        + ", ".join(added))
    if not by_writer:
        # The launches that recorded, as attempts (a TensorBoard writer's are its files).
        attempts.extend(Attempt(path=SESSION_EVENTS_FILE, first_wall_time=first, points=points, damage=None)
                        for _, (first, points) in sorted(from_events.launches.items()))


def _merge_writer(
        paths: Iterable[str],
        session_dir: str,
        problems: list[str],
) -> tuple[dict[str, tuple[list[Point], int]], list[Attempt]]:
    """A writer's event files merged by step, the later attempt winning."""
    files = []
    attempts = []
    for path in paths:
        relative = os.path.relpath(path, session_dir).replace(os.sep, "/")
        try:
            read = read_event_file(path)
        except OSError as error:
            problems.append(f"{relative}: cannot be read ({error})")
            continue
        if read.damage is not None:
            problems.append(f"{relative}: {read.damage}")
        files.append((read, relative))
        attempts.append(Attempt(
            path=relative,
            first_wall_time=read.first_wall_time,
            points=sum(len(points) for points in read.scalars.values()),
            damage=read.damage,
        ))
    # Attempts in the order they ran; a file with no scalars has no time
    # and changes nothing.
    files.sort(key=lambda item: (item[0].first_wall_time is None, item[0].first_wall_time or 0.0, item[1]))
    attempts.sort(key=lambda a: (a.first_wall_time is None, a.first_wall_time or 0.0, a.path))

    merged: dict[str, dict[int, Point]] = {}
    rewritten: dict[str, int] = {}
    for read, relative in files:
        for tag, points in read.scalars.items():
            by_step = merged.setdefault(tag, {})
            seen_here: set[int] = set()
            for point in points:
                if point.step in seen_here:
                    problems.append(
                        f"{relative}: {tag} is written twice at step {point.step} "
                        "in one attempt; the later value is used"
                    )
                elif point.step in by_step:
                    rewritten[tag] = rewritten.get(tag, 0) + 1
                seen_here.add(point.step)
                by_step[point.step] = point
    return (
        {
            tag: ([by_step[step] for step in sorted(by_step)], rewritten.get(tag, 0))
            for tag, by_step in merged.items()
        },
        attempts,
    )


#: libyaml's safe loader where PyYAML was built with it (the same documents, several times faster); else PyYAML's own.
_SAFE_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def _parse_yaml(text: str) -> Any:
    return yaml.load(text, Loader=_SAFE_LOADER)


def _load_config(session_dir: str, problems: list[str]) -> dict | None:
    path = os.path.join(session_dir, CONFIG_FILE)
    if not os.path.isfile(path):
        problems.append(f"no {CONFIG_FILE}; its hyperparameters are unknown")
        return None
    try:
        config = parsed(path, _parse_yaml)
    except (OSError, UnicodeDecodeError, yaml.YAMLError) as error:
        problems.append(f"{CONFIG_FILE} cannot be read ({error}); its hyperparameters are unknown")
        return None
    if not isinstance(config, dict):
        problems.append(f"{CONFIG_FILE} is not a mapping; its hyperparameters are unknown")
        return None
    return config


def component_entry(config: dict | None, component: str) -> tuple[str, ...] | None:
    """Where `component`'s entry is in a session config: at the top level
    or in one of the component groups; None when it is in neither."""
    if config is None:
        return None
    if component in config and component not in COMPONENT_GROUPS:
        return (component,)
    for group in COMPONENT_GROUPS:
        entries = config.get(group)
        if isinstance(entries, dict) and component in entries:
            return (group, component)
    return None


def variant_label(address: dict) -> str:
    """How a varied value is labelled: `component:path`, or `path`."""
    segments = address["path"]
    if isinstance(segments, str):
        segments = [segments]
    path_text = format_path(tuple(segments))
    component = address.get("component")
    return f"{component}:{path_text}" if component else path_text


def _load_variant(
        task_dir: str,
        config: dict | None,
        problems: list[str],
) -> tuple[dict[str, Any], dict[str, str | None]]:
    path = os.path.join(task_dir, VARIANT_FILE)
    try:
        items = parsed(path, json.loads)
        values: dict[str, Any] = {}
        paths: dict[str, str | None] = {}
        for item in items:
            address = item["address"]
            segments = address["path"]
            if isinstance(segments, str):
                segments = [segments]
            path_text = format_path(tuple(segments))
            component = address.get("component")
            label = variant_label(address)
            values[label] = item["value"]
            if not component:
                paths[label] = path_text
                continue
            entry = component_entry(config, component)
            if entry is None:
                paths[label] = None
                if config is not None:
                    problems.append(
                        f"matrix value {label}: component {component!r} is not in "
                        f"{CONFIG_FILE}; only the label {label!r} can name it as a seed key"
                    )
            else:
                paths[label] = format_path(entry + tuple(segments))
        return values, paths
    except (OSError, ValueError, TypeError, KeyError) as error:
        problems.append(f"{VARIANT_FILE} cannot be read ({error!r}); its matrix values are unknown")
        return {}, {}
