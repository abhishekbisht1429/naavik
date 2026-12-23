"""Turning loaded sessions into a comparison: the hyperparameters that differ,
each chosen metric per session, and sessions that differ only in their seed grouped
into mean ± std."""

from __future__ import annotations

import fnmatch
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from naavik.reporting.config_paths import (
    canonical,
    covers,
    flatten,
    normalize_path,
    same_value,
)
import re

from naavik.reporting.config_paths import format_path, parse_path
from naavik.summaries import SummaryOperators, summary_operators
from naavik.reporting.sessions import (
    Discovery,
    ReportError,
    SessionRecord,
    component_entry,
    variant_label,
)

DIRECTIONS = ("min", "max")
DEFAULT_SEED_KEYS = ("session_config.rng_seed",)
#: Differ between sessions by construction, so they say nothing about a session's
#: hyperparameters: every HPC task has its own `sessions_dir`, and the engine
#: picks a free rendezvous port (and fills in the address) at each launch,
#: wherever the `ddp` entry is listed. `ddp.world_size` is compared: it
#: changes the global batch size.
DEFAULT_IGNORED_KEYS = (
    "session_config.sessions_dir",
    "ddp.master_addr",
    "ddp.master_port",
    "resources.ddp.master_addr",
    "resources.ddp.master_port",
)
#: A cell for a hyperparameter a session's config does not have.
ABSENT = "absent"
#: A cell for a session whose config could not be read.
UNKNOWN = "unknown"
#: A group's cell for a setting its members do not agree on (`GroupSummary.varies` has their values): members
#: grouped by what they are known to be (`summarize_sessions`' `configurations`), not by these settings.
VARIES = "varies"
FIELDS = ("last", "best", "mean_last_n")
#: The implementation of the summary operators reports are computed with.
OPERATORS = "numpy"


def usual_keys(seed_keys: Sequence[str] | None, ignored_keys: Sequence[str] | None) -> bool:
    """Whether sessions are compared by the usual seed and ignored keys (None: the usual ones). Then those known
    to be of one configuration can be grouped as such (`summarize_sessions`' `configurations`); other keys are
    the asker's own rule, and stand."""
    return ((seed_keys is None or tuple(seed_keys) == DEFAULT_SEED_KEYS)
            and (ignored_keys is None or tuple(ignored_keys) == DEFAULT_IGNORED_KEYS))


@dataclass(frozen=True)
class Metric:
    """A tag to report. With a direction, its best value is reported too."""

    tag: str
    direction: str | None = None

    def __post_init__(self):
        if not isinstance(self.tag, str) or not self.tag:
            raise ReportError(f"a metric needs a tag; got {self.tag!r}")
        if self.direction not in (None, *DIRECTIONS):
            raise ReportError(
                f"metric {self.tag!r}: the direction must be min or max; got "
                f"{self.direction!r}"
            )

    @classmethod
    def parse(cls, text: str) -> Metric:
        """`tag`, `tag:min` or `tag:max`."""
        tag, separator, direction = text.rpartition(":")
        if separator and direction in DIRECTIONS:
            return cls(tag, direction)
        return cls(text)


@dataclass(frozen=True)
class Column:
    """A hyperparameter column: a matrix value or a config path."""

    name: str
    source: str          # "matrix" | "config"
    seed: bool


@dataclass
class MetricSummary:
    tag: str
    last: float
    last_step: int
    best: float | None
    best_step: int | None
    mean_last_n: float | None
    points: int
    rewritten: int
    nonfinite: int
    duration_s: float


@dataclass
class Stats:
    """One metric field over a group's members. Non-finite member values are
    left out (`nonfinite` counts them); `missing` counts members without
    the tag."""

    mean: float | None
    std: float | None
    min: float | None
    max: float | None
    n: int
    nonfinite: int
    missing: int


@dataclass
class SessionSummary:
    record: SessionRecord
    hyperparameters: dict[str, Any]
    metrics: dict[str, MetricSummary]
    group: str | None = None

    @property
    def session_id(self) -> str:
        return self.record.session_id


@dataclass
class GroupSummary:
    name: str
    hyperparameters: dict[str, Any]
    members: list[str]
    seeds: list[str]
    stats: dict[tuple[str, str], Stats]
    #: The settings its members do not agree on, each with their values in the members' order, each once (their
    #: cell in `hyperparameters` is `VARIES`). Empty when members are grouped by their settings: only sessions
    #: grouped as given (`summarize_sessions`' `configurations`) may differ in one, their code say.
    varies: dict[str, list[Any]] = field(default_factory=dict)


@dataclass
class Summary:
    roots: list[str]
    metrics: list[Metric]
    last_n: int | None
    columns: list[Column]
    sessions: list[SessionSummary]
    #: None when sessions are not grouped by seed.
    groups: list[GroupSummary] | None
    seed_keys: list[str]
    #: Config paths (and matrix labels) equal in every session with a config.
    shared: dict[str, Any]
    #: Sessions whose config could not be read: `shared` says nothing about them.
    unknown_config_sessions: list[str]
    ignored_keys: list[str]
    sort: Metric | None
    problems: list[str] = field(default_factory=list)

    @property
    def fields(self) -> list[str]:
        """The metric fields reported, in order."""
        fields = ["last"]
        if any(metric.direction for metric in self.metrics):
            fields.append("best")
        if self.last_n is not None:
            fields.append("mean_last_n")
        return fields


def summarize_sessions(
        discovery: Discovery,
        metrics: Sequence[Metric | str] | None = (),
        *,
        tags: Sequence[str] = (),
        last_n: int | None = None,
        group_by_seed: bool = True,
        seed_keys: Sequence[str] = DEFAULT_SEED_KEYS,
        ignored_keys: Sequence[str] = DEFAULT_IGNORED_KEYS,
        sort: str | None = None,
        configurations: Mapping[str, Any] | None = None,
) -> Summary:
    """Compare the sessions `discover_sessions` found.

    `metrics` are the tags to report (`Metric` or `"tag[:min|:max]"`);
    `tags` adds every tag matching these globs; with neither, every scalar
    tag is reported. `metrics=None` reports no tag at all: the sessions, the
    settings they differ in and their seed groups only (so sessions that
    write no scalar can be compared by their settings). `last_n` adds the
    mean of each tag's last N points: of the finite ones among them.
    `sort` names a metric with a direction to order sessions and groups by.
    `configurations`: sessions known to be of the same configuration, by
    session id, each with its configuration's key (who knows the launches
    gives them: `naavik.comparison.configurations.run_configurations`). Such
    sessions are one seed group when their keys are equal, and only then,
    whatever their recorded configs say; the others are grouped by their
    configs, as when none is given.
    """
    sessions = discovery.sessions
    if not sessions:
        raise ReportError(
            "no sessions found under " + ", ".join(discovery.roots)
            + (" (" + "; ".join(discovery.problems) + ")" if discovery.problems else "")
        )
    if last_n is not None and (isinstance(last_n, bool) or not isinstance(last_n, int) or last_n <= 0):
        raise ReportError(f"last_n must be a positive integer; got {last_n!r}")
    chosen = [] if metrics is None and not tags else _choose_metrics(sessions, metrics or (), tags)
    sort_metric = _sort_metric(sort, chosen)
    # A source setting (`source iteration`) is named as written: no config
    # path starts with `source ` (a top-level key with a space is quoted).
    ignored = [key if isinstance(key, str) and key.startswith(SOURCE_PREFIX)
               else _path(key, "ignored key") for key in ignored_keys]
    seeds = [_seed_key(key) for key in seed_keys] if group_by_seed else []

    problems = list(discovery.problems)
    flat = {session.session_id: _flat_config(session, ignored) for session in sessions}
    _add_session_fact(CODE_KEY, "code", {session.session_id: session.code for session in sessions}, sessions, flat, ignored,
                  problems)
    _add_session_fact(CONFIG_KEY, "config file",
                  {session.session_id: session.config_file for session in sessions}, sessions, flat, ignored, problems,
                  partly_known=False)
    _add_source(sessions, flat, ignored, problems, [_seed_key(key) for key in seed_keys])
    # Each session's seeds as config paths: a `component:path` key resolves to
    # where that component's entry is in the session's own config.
    session_seeds = {session.session_id: _config_seeds(session, seeds) + _source_seeds(flat[session.session_id], seeds)
                     for session in sessions}
    columns, shared = _columns(sessions, flat, seeds, session_seeds)
    given = dict(configurations or {}) if group_by_seed else {}
    if group_by_seed and any(session.session_id not in given for session in sessions):
        # The seed tells apart only the sessions grouped by their configs.
        unmatched = [key for key in seeds if not _found_anywhere(key, sessions, flat)]
        if unmatched:
            raise ReportError(
                "seed key(s) " + ", ".join(unmatched) + " are in no session's config "
                "or matrix; give the path of the seed with --seed-key, or "
                "turn grouping off with --no-seed-groups"
            )

    summaries, asked = [], []           # asked: (a session's metrics, the metric, its points, rewritten)
    for session in sessions:
        for message in session.problems:
            problems.append(f"{session.session_id}: {message}")
        values = {}
        for column in columns:
            values[column.name] = _cell(session, flat[session.session_id], column)
        metric_summaries = {}
        for metric in chosen:
            points = session.scalars.get(metric.tag)
            if not points:
                problems.append(f"{session.session_id}: {metric.tag} is not written by this session")
                continue
            asked.append((metric_summaries, metric, points, session.rewritten.get(metric.tag, 0)))
        summaries.append(SessionSummary(session, values, metric_summaries))
    for (metric_summaries, metric, _, _), made in zip(asked, _metric_summaries(
            [(metric, points, rewritten) for _, metric, points, rewritten in asked], last_n)):
        metric_summaries[metric.tag] = made

    groups = None
    if group_by_seed:
        groups = _groups(summaries, flat, columns, seeds, session_seeds, chosen, last_n, problems, given)
    if sort_metric is not None:
        summaries.sort(key=lambda summary: _order(
            summary.metrics.get(sort_metric.tag) and summary.metrics[sort_metric.tag].best,
            sort_metric.direction,
        ))
        if groups is not None:
            groups.sort(key=lambda group: _order(
                group.stats[(sort_metric.tag, "best")].mean, sort_metric.direction,
            ))
    if groups is not None:
        # Named in the order shown.
        renamed = {group.name: f"G{index}" for index, group in enumerate(groups, 1)}
        for group in groups:
            group.name = renamed[group.name]
        for summary in summaries:
            summary.group = renamed[summary.group]
        problems = [_rename_groups(message, renamed) for message in problems]
    return Summary(
        roots=list(discovery.roots),
        metrics=chosen,
        last_n=last_n,
        columns=columns,
        sessions=summaries,
        groups=groups,
        seed_keys=seeds,
        shared=shared,
        unknown_config_sessions=[session.session_id for session in sessions if session.config is None],
        ignored_keys=ignored,
        sort=sort_metric,
        problems=problems,
    )


# -- choosing ------------------------------------------------------------------


def _choose_metrics(sessions, metrics, tags) -> list[Metric]:
    available = sorted({tag for session in sessions for tag in session.scalars})
    chosen: dict[str, Metric] = {}
    for item in metrics:
        metric = Metric.parse(item) if isinstance(item, str) else item
        if not isinstance(metric, Metric):
            raise ReportError(f"a metric is a Metric or 'tag[:min|:max]'; got {item!r}")
        if metric.tag not in available:
            raise ReportError(
                f"no session writes the tag {metric.tag!r}; the tags written are: "
                + (", ".join(available) or "(none)")
            )
        if metric.tag in chosen and chosen[metric.tag] != metric:
            raise ReportError(f"metric {metric.tag!r} is given twice with different directions")
        chosen[metric.tag] = metric
    for pattern in tags:
        if not isinstance(pattern, str) or not pattern:
            raise ReportError(f"a tag glob must be a non-empty string; got {pattern!r}")
        matched = [tag for tag in available if fnmatch.fnmatchcase(tag, pattern)]
        if not matched:
            raise ReportError(
                f"no tag matches {pattern!r}; the tags written are: "
                + (", ".join(available) or "(none)")
            )
        for tag in matched:
            chosen.setdefault(tag, Metric(tag))
    if not metrics and not tags:
        chosen = {tag: Metric(tag) for tag in available}
    if not chosen:
        raise ReportError("the sessions found write no scalars")
    return list(chosen.values())


def _sort_metric(sort, chosen) -> Metric | None:
    if sort is None:
        return None
    for metric in chosen:
        if metric.tag == sort:
            if metric.direction is None:
                raise ReportError(
                    f"cannot sort by {sort!r}: give it a direction, "
                    f"--metric {sort}:min or {sort}:max"
                )
            return metric
    raise ReportError(f"cannot sort by {sort!r}: it is not a --metric of this report")


def _path(text, what) -> str:
    try:
        return normalize_path(text)
    except ValueError as error:
        raise ReportError(f"{what}: {error}") from None


# -- hyperparameters -------------------------------------------------------------


#: The settings a session's code and training config file are compared as.
CODE_KEY = "code"
CONFIG_KEY = "config"


def _add_session_fact(key, what, values, sessions, flat, ignored, problems, partly_known=True) -> None:
    """Compare a fact of each session (its code, its config file) like a setting
    named `key`, so sessions that differ in it are never one seed group. Only
    when some session's value is known (reports of older sessions are unchanged); an
    unknown value is `unknown`. With `partly_known` False, a value some sessions
    do not know is compared only when the known ones differ: a fact that older
    sessions did not record then never parts them from newer ones that agree."""
    known = {value for value in values.values() if value}
    if not known or any(covers(name, key) for name in ignored):
        return
    if not partly_known and len(known) == 1 and not all(values.values()):
        return
    clashing = sorted({path for config in flat.values() if config
                       for path in config if covers(key, path)})
    if clashing:
        problems.append(f"the sessions' {what} is not compared: their configs have "
                        f"{', '.join(clashing)} (pass --ignore-key {key} to silence)")
        return
    for session in sessions:
        if flat[session.session_id] is not None:
            flat[session.session_id][key] = values[session.session_id] or "unknown"


#: How the facts of the checkpoint an analysis session analysed are named among
#: its settings (`source iteration`, `source <label>`): never a config path.
SOURCE_PREFIX = "source "


def _add_source(sessions, flat, ignored, problems, seed_keys) -> None:
    """For a session of a recipe with `from_mission`: compare what trained the
    checkpoint it analysed, in place of the checkpoint's path (which differs
    between every two sessions): the source experiment's varied values
    (`source <label>`) and the checkpoint's iteration (`source iteration`).
    The source's seed is a seed (`_source_seeds`), so analyses of sessions that
    differ only in their training seed are one group. A setting the sources
    differ in that one's launch did not vary (another's did; or a seed key) is
    read from that one's training config (`_add_trained_values`)."""
    said: dict[str, dict[str, Any]] = {}
    for session in sessions:
        source, config = session.source, flat[session.session_id]
        if source is None or config is None:
            continue
        path = _into_path(session.config, source.get("into"))
        if path is None:
            problems.append(f"{session.session_id}: its record does not say where its checkpoint was "
                            "written (from_mission into); it is compared by the checkpoint's path")
        else:
            for key in [key for key in config if covers(path, key)]:
                del config[key]
        facts = {f"{SOURCE_PREFIX}iteration": source.get("iteration")}
        for item in source.get("variant") or ():
            facts[SOURCE_PREFIX + variant_label(item["address"])] = item["value"]
        said[session.session_id] = facts
        for key, value in facts.items():
            if not any(covers(name, key) for name in ignored):
                config[key] = value
    _add_trained_values(sessions, flat, ignored, said, seed_keys)


def _add_trained_values(sessions, flat, ignored, said, seed_keys) -> None:
    """Each analysed session's training value of every setting some source's
    launch varied and of every seed key (`source <label>`), read from its
    source's `training_config` where its variant does not say it: only where
    the sources differ in it, so a setting every source has alike is never a
    column, and records without a training config (older ones) are not parted
    from newer ones that agree with them."""
    from naavik.config_files.address import is_missing, parse_address, read

    analysed = [session for session in sessions if session.session_id in said]
    addresses: dict[str, Any] = {}
    for session in analysed:
        for item in session.source.get("variant") or ():
            addresses.setdefault(variant_label(item["address"]), item["address"])
    for key in seed_keys:
        match = _LABEL_KEY.match(key)
        addresses.setdefault(key, {"component": match.group("component"), "path": match.group("path")} if match
                             else {"path": key})
    for label, raw in addresses.items():
        key = SOURCE_PREFIX + label
        address, _ = parse_address(raw, key)
        if address is None or any(covers(name, key) for name in ignored):
            continue
        known, read_off = {}, {}
        for session in analysed:
            if key in said[session.session_id]:
                known[session.session_id] = said[session.session_id][key]
                continue
            trained = session.source.get("training_config")
            value = read(trained, address) if isinstance(trained, dict) else None
            if isinstance(trained, dict) and not is_missing(value):
                known[session.session_id] = read_off[session.session_id] = value
        if len({same_value(value) for value in known.values()}) > 1:
            for session_id, value in read_off.items():
                flat[session_id][key] = value


def _into_path(config, into) -> str | None:
    """Where `into` ({component?, path}) is in a session's config, or None."""
    if not isinstance(into, dict) or not isinstance(into.get("path"), list):
        return None
    segments = tuple(into["path"])
    if into.get("component") is None:
        return format_path(segments)
    entry = component_entry(config, into["component"])
    return None if entry is None else format_path(entry + segments)


def _source_seeds(config: dict | None, seeds: list[str]) -> list[str]:
    """The source's values compared (`source <label>`, as `_add_source` put them
    in the session's flat config) that are seeds: a seed key names the label
    (`data_manager:seed`) or covers its path."""
    found = []
    for name in config or ():
        label = name[len(SOURCE_PREFIX):]
        if name.startswith(SOURCE_PREFIX) and any(key == label or covers(key, label) for key in seeds):
            found.append(name)
    return found


def _flat_config(session: SessionRecord, ignored: list[str]) -> dict[str, Any] | None:
    if session.config is None:
        return None
    return {
        path: value for path, value in flatten(session.config).items()
        if not any(covers(key, path) for key in ignored)
    }


_LABEL_KEY = re.compile(r'(?P<component>[^.\[\]":]+):(?P<path>.+)\Z')


def _seed_key(text) -> str:
    """A seed key: a config path, or a matrix label `component:path` (the
    path inside that component's entry, wherever the entry is listed)."""
    match = _LABEL_KEY.match(text) if isinstance(text, str) else None
    if match is None:
        return _path(text, "seed key")
    return f"{match.group('component')}:{_path(match.group('path'), 'seed key')}"


def _config_seeds(session: SessionRecord, seeds: list[str]) -> list[str]:
    """`seeds` as config paths of this session; a `component:path` key whose
    component the session's config does not have names nothing in it."""
    paths = []
    for key in seeds:
        match = _LABEL_KEY.match(key)
        if match is None:
            paths.append(key)
            continue
        entry = component_entry(session.config, match.group("component"))
        if entry is not None:
            paths.append(format_path(entry + parse_path(match.group("path"))))
    return paths


def _is_seed(name: str, source: str, session_paths: dict[str, str | None], seeds: list[str]) -> bool:
    """Whether a config path, or a matrix label, is a seed: a seed key
    covers the config path; for a matrix value, it is the label itself
    (`data_manager:seed`) or covers where the value is in the session's config
    (`data_manager.seed`, `resources.data_manager.seed`)."""
    if source == "config":
        return any(covers(key, name) for key in seeds)
    path = session_paths.get(name)
    return any(key == name or (path is not None and covers(key, path)) for key in seeds)


def _columns(sessions, flat, seeds, session_seeds) -> tuple[list[Column], dict[str, Any]]:
    columns: list[Column] = []
    shared: dict[str, Any] = {}
    # Matrix values first: they are the hyperparameters a batch varies.
    labels: dict[str, None] = {}
    for session in sessions:
        labels.update(dict.fromkeys(session.variant))
    tasks = [session for session in sessions if session.task is not None]
    for label in labels:
        values = {same_value(session.variant.get(label, ABSENT)) for session in tasks}
        # Where the value is can differ between sessions (top level or a group).
        seed = any(
            _is_seed(label, "matrix", session.variant_paths, seeds)
            for session in tasks if label in session.variant
        )
        if len(values) > 1 or len(tasks) < len(sessions):
            columns.append(Column(label, "matrix", seed))
        else:
            shared[f"matrix {label}"] = tasks[0].variant[label]
    configs = [config for config in flat.values() if config is not None]
    paths: dict[str, None] = {}
    for config in configs:
        paths.update(dict.fromkeys(config))
    for path in paths:
        values = {same_value(config.get(path, ABSENT)) for config in configs}
        if len(values) > 1:
            seed = any(
                _is_seed(path, "config", {}, session_seeds[session.session_id])
                for session in sessions if flat[session.session_id] is not None and path in flat[session.session_id]
            )
            columns.append(Column(path, "config", seed))
        else:
            shared[path] = configs[0][path]
    return columns, shared


def _found_anywhere(key, sessions, flat) -> bool:
    """Whether some session has the seed key (a seed equal in every session is a
    shared setting, not a column, and still a seed key that exists)."""
    for session in sessions:
        config = flat[session.session_id] or {}
        if any(covers(seed, path) for seed in _config_seeds(session, [key]) for path in config):
            return True
        if any(_is_seed(label, "matrix", session.variant_paths, [key]) for label in session.variant):
            return True
    return False


def _cell(session: SessionRecord, config: dict | None, column: Column) -> Any:
    if column.source == "matrix":
        return session.variant.get(column.name, ABSENT)
    if config is None:
        return UNKNOWN
    return config.get(column.name, ABSENT)


# -- metrics ---------------------------------------------------------------------


def operators() -> SummaryOperators:
    """The summary operators every number of a report is computed with
    (`naavik.summaries`): what `naavik.presentation` computes with too, so a
    report and a chart of the same sessions say the same."""
    return summary_operators(OPERATORS)


def _metric_summaries(asked, last_n) -> list[MetricSummary]:
    """Each of `asked` ((the metric, a session's points of its tag in step
    order, how many were rewritten)) read off the one summary of its points;
    the mean of its last `last_n`, off the summary of those. Every one is
    summarised at once: a run of points each."""
    if not asked:
        return []
    compute = operators()
    every = [points for _, points, _ in asked]
    whole = compute.parts(compute.of_runs(
        [point.step for points in every for point in points], [point.value for points in every for point in points],
        _starts(every), position=[index for points in every for index in range(len(points))],
        wall_time=[point.wall_time for points in every for point in points]))
    mean_last_n = [None] * len(asked)
    if last_n is not None:
        # Of the finite values among them (NaN when there is none): one that is not finite is
        # left out, as it is of every other statistic, and counted in `nonfinite`.
        last = [points[-last_n:] for points in every]
        mean_last_n = [float(mean) for mean in compute.mean(compute.of_runs(
            [point.step for points in last for point in points], [point.value for points in last for point in points],
            _starts(last)))]
    made = []
    for entry, (metric, points, rewritten) in enumerate(asked):
        best = best_step = None
        if metric.direction is not None and whole["count"][entry]:
            # The lowest (or highest) finite value, at the earliest step it was reached.
            end = "low" if metric.direction == "min" else "high"
            best, best_step = float(whole[end][entry]), int(whole[f"{end}_iteration"][entry])
        made.append(MetricSummary(
            tag=metric.tag,
            last=float(whole["last_value"][entry]),
            last_step=int(whole["last_iteration"][entry]),
            best=best,
            best_step=best_step,
            mean_last_n=mean_last_n[entry],
            points=len(points),
            rewritten=rewritten,
            nonfinite=int(whole["nonfinite"][entry]),
            duration_s=float(whole["last_wall_time"][entry]) - float(whole["first_wall_time"][entry]),
        ))
    return made


def read_runs(runs: Sequence[Sequence], reading: str, *, higher_is_better: bool = True,
              last_n: int | None = None) -> list[tuple[float | None, int | None]]:
    """Each of `runs` (its points of one metric, in step order) read as a report reads it (`MetricSummary`): its
    last value, its best, or the mean of the finite ones among its last `last_n`; and the step that is of (the
    best's, else the last point's). (None, None) when that is not a finite number, or there is no point."""
    if reading not in FIELDS:
        raise ValueError(f"a run is read by one of {', '.join(FIELDS)}; got {reading!r}")
    metric = Metric("read", "max" if higher_is_better else "min")
    held = [index for index, points in enumerate(runs) if points]
    summaries = _metric_summaries([(metric, runs[index], 0) for index in held], last_n if reading == "mean_last_n" else None)
    made: list[tuple[float | None, int | None]] = [(None, None)] * len(runs)
    for index, summary in zip(held, summaries):
        value = getattr(summary, reading)
        if value is not None and math.isfinite(value):
            made[index] = (value, summary.best_step if reading == "best" else summary.last_step)
    return made


def _starts(runs) -> list[int]:
    """Where each of `runs` begins when they are laid end to end."""
    starts, at = [], 0
    for run in runs:
        starts.append(at)
        at += len(run)
    return starts


def _order(value, direction):
    """Sort key: best first, sessions without a value last."""
    if value is None or not math.isfinite(value):
        return (1, 0.0)
    return (0, value if direction == "min" else -value)


# -- seed groups -----------------------------------------------------------------


def _groups(summaries, flat, columns, seeds, session_seeds, chosen, last_n, problems, given) -> list[GroupSummary]:
    keyed: dict[Any, list[SessionSummary]] = {}
    for summary in summaries:
        session = summary.record
        config = flat[session.session_id]
        if session.session_id in given:
            # Known to be of this configuration: grouped by it, whatever its recorded config says.
            key = ("configuration", given[session.session_id])
        elif config is None:
            # Unknown hyperparameters match no other session.
            key = ("unknown config", session.session_id)
        else:
            key = (
                tuple(sorted(
                    (path, same_value(value)) for path, value in config.items()
                    if not any(covers(seed, path) for seed in session_seeds[session.session_id])
                )),
                tuple(sorted(
                    (label, same_value(value)) for label, value in session.variant.items()
                    if not _is_seed(label, "matrix", session.variant_paths, seeds)
                )),
            )
        keyed.setdefault(key, []).append(summary)

    plain_columns = [column for column in columns if not column.seed]
    groups, wanted = [], []         # wanted: each group's stats, as (values, missing) until computed at once
    for index, members in enumerate(keyed.values(), 1):
        name = f"#{index}"
        seed_parts = []
        for member in members:
            member.group = name
            seed_parts.append(_seed_parts(member.record, flat[member.session_id], seeds,
                                          session_seeds[member.session_id]))
        # Repeats are found on every seed value; the cells leave out values
        # equal in every member (an analysis session's own seed, say), which
        # tell the members apart no more than the group's name does.
        full_texts = [_format_seeds(parts) for parts in seed_parts]
        repeated = sorted({text for text in full_texts if full_texts.count(text) > 1})
        seed_texts = _distinguishing_seed_texts(seed_parts)
        for text in repeated:
            sessions = [m.session_id for m, s in zip(members, full_texts) if s == text]
            problems.append(
                f"group {name}: sessions {', '.join(sessions)} have the same seed ({text}); "
                "a repeated session is counted twice in the group's statistics"
            )
        stats = {}
        wanted.append(stats)
        for metric in chosen:
            ends = {m.session_id: m.metrics[metric.tag].last_step for m in members if metric.tag in m.metrics}
            if len(set(ends.values())) > 1:
                problems.append(
                    f"group {name}: {metric.tag} ends at different steps ("
                    + ", ".join(f"{session_id}: {step}" for session_id, step in ends.items())
                    + "); its last values are not from the same iteration"
                )
            for name_field in FIELDS:
                if name_field == "best" and metric.direction is None:
                    continue
                if name_field == "mean_last_n" and last_n is None:
                    continue
                stats[(metric.tag, name_field)] = _member_values(members, metric.tag, name_field)
        said, varies = {}, {}
        for column in plain_columns:
            values = {same_value(member.hyperparameters[column.name]): member.hyperparameters[column.name]
                      for member in members}
            if len(values) > 1:
                said[column.name], varies[column.name] = VARIES, list(values.values())
            else:
                said[column.name] = members[0].hyperparameters[column.name]
        groups.append(GroupSummary(
            name=name,
            hyperparameters=said,
            members=[member.session_id for member in members],
            seeds=seed_texts,
            stats=stats,
            varies=varies,
        ))
    keys = [(stats, key) for stats in wanted for key in stats]
    for (stats, key), computed in zip(keys, stats_of_many([stats[key] for stats, key in keys])):
        stats[key] = computed
    return groups


def _seed_parts(session: SessionRecord, config: dict | None, seeds: list[str],
                config_seeds: list[str]) -> dict[str, Any]:
    """The session's seed values by path, from its config and its matrix values."""
    parts = {}
    for path, value in (config or {}).items():
        if any(covers(seed, path) for seed in config_seeds):
            parts[path] = value
    for label, value in session.variant.items():
        if _is_seed(label, "matrix", session.variant_paths, seeds):
            parts.setdefault(session.variant_paths[label] or label, value)
    return parts


def _format_seeds(parts: dict[str, Any]) -> str:
    """`value` for one seed, `path=value, ...` for several, `none` for none."""
    if len(parts) == 1:
        return canonical(next(iter(parts.values())))
    return ", ".join(f"{path}={canonical(value)}" for path, value in sorted(parts.items())) or "none"


def _distinguishing_seed_texts(seed_parts: list[dict[str, Any]]) -> list[str]:
    """Each member's seeds without those equal in every member of a group of
    more than one (all kept when that would leave a member with none)."""
    if len(seed_parts) < 2:
        return [_format_seeds(parts) for parts in seed_parts]
    common = {path for path in seed_parts[0]
              if all(path in parts and same_value(parts[path]) == same_value(seed_parts[0][path])
                     for parts in seed_parts)}
    texts = []
    for parts in seed_parts:
        kept = {path: value for path, value in parts.items() if path not in common}
        texts.append(_format_seeds(kept if kept else parts))
    return texts


def _member_values(members, tag, name_field) -> tuple[list[float], int]:
    """(the members' values of a metric's field, how many members have none)."""
    values = []
    missing = 0
    for member in members:
        summary = member.metrics.get(tag)
        value = None if summary is None else getattr(summary, name_field)
        if value is None:
            missing += 1
        else:
            values.append(value)
    return values, missing


def stats_of(values: Sequence[float], missing: int = 0) -> Stats:
    """`values` (of members; `missing`: members without one) as `Stats`:
    non-finite values left out and counted."""
    return stats_of_many([(values, missing)])[0]


def stats_of_many(each: Sequence[tuple[Sequence[float], int]]) -> list[Stats]:
    """The `Stats` of each (values, missing), as `stats_of` gives it: all of them computed at once."""
    if not each:
        return []
    compute = operators()
    values = [value for of_one, _ in each for value in of_one]
    entry = [index for index, (of_one, _) in enumerate(each) for _ in of_one]
    merged = compute.merged(compute.of_values([1] * len(values), values), entry, len(each))
    return _stats_of_entries(merged, [missing for _, missing in each])


def _stats_of_entries(summaries, missing: Sequence[int]) -> list[Stats]:
    """Each entry of `summaries` as `Stats` (each of its values one member's;
    `missing[entry]`: the members without one), its statistics read once."""
    compute = operators()
    parts, mean, deviation = compute.parts(summaries), compute.mean(summaries), compute.sample_deviation(summaries)
    made = []
    for index, of_entry in enumerate(missing):
        count = int(parts["count"][index])
        made.append(Stats(
            mean=float(mean[index]) if count else None,
            std=float(deviation[index]) if count > 1 else None,
            min=float(parts["low"][index]) if count else None,
            max=float(parts["high"][index]) if count else None,
            n=count,
            nonfinite=int(parts["nonfinite"][index]),
            missing=of_entry,
        ))
    return made


def _rename_groups(message: str, renamed: dict[str, str]) -> str:
    if message.startswith("group #"):
        name, _, rest = message[len("group "):].partition(":")
        return f"group {renamed.get(name, name)}:{rest}"
    return message
