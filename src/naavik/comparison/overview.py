"""A mission's launches seen at once (the mission page's overview): every
configuration their experiments ran (`same_configuration`, across
launches), placed by the settings it changed from its session file as
written, joined to the configurations it differs from least; each scored
by an outcome (a metric, how it is read, which way is better) over its runs.

The structure comes from the settings alone (`configuration_graph`): a
starting point per session file as written (each version of it: one per
content, in the order first launched), each configuration's level (1 and
how many settings it changed from its own starting point, counted from the
values, whatever set them), the configuration it grew from, and the links:
each configuration is linked to those it differs from least (all of them on
a tie), a difference counting each setting apart and the session file as
one, however many of its values differ. The outcome sets only what is on it
(`comparison.outcome.scored`): each configuration's score, each link's
verdict, the best, the path to it and what each setting does."""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Iterable, Mapping, Sequence

from naavik.comparison.config import SEEDS, Fact, Value, value_key
from naavik.comparison.configurations import configurations
from naavik.comparison.effective import LAUNCH, EffectiveConfig, is_analysis, written_session_files
from naavik.comparison.checkpoint_paths import launch_folders
from naavik.comparison.outcome import (  # noqa: F401  (theirs; kept importable from here)
    ABOUT, BETTER, FAILED, FINISHED, LAST_N, ONE_RUN, QUEUED, READINGS, RUNNING, STOPPED, UNKNOWN, BestSoFar,
    ConfigurationScore, Outcome, Run, RunScore, Scored, Spread, Verdict, best_so_far, configuration_score,
    default_outcome, higher_is_better, pair_verdict, ranked, run_scores, run_state, scored)

#: A link's kinds: one setting apart, the session file apart (one step,
#: however many of its values differ), several steps at once.
SETTING, FILE, SEVERAL = "setting", "file", "several"
#: In the matrix of every configuration's value of every fact: it does not count there (`ConfigComparison.counted`).
NOT_COUNTED = -1


# -- the structure ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Start:
    """A starting point: a session file as written (with its includes) at
    the commit a launch ran; one per content, so a file edited between
    launches has one per version."""

    session_file: str
    #: The commit of the first launch that ran it.
    commit: str | None
    #: Its version among its file's starting points, from 1 in the order first launched.
    version: int
    #: Its configuration (`ConfigurationGraph.nodes`): the one that ran it as
    #: written, else one no experiment ran (its `experiments` empty).
    node: int
    #: Each of `ConfigurationGraph.facts`' values as the file writes it.
    written: tuple[Value, ...]
    #: Of an analysis graph (`analysed.analysis_graph`): the training's session file the analyses read, and its version.
    source: str | None = None
    source_version: int | None = None


@dataclass(frozen=True)
class Configuration:
    """Experiments of the same configuration but the seed, from every launch
    (`same_configuration`); or a starting point no experiment ran (none)."""

    experiments: tuple[str, ...]
    #: Its starting point (`ConfigurationGraph.starts`): of the session files
    #: its experiments ran, the one it changed fewest settings of.
    start: int
    #: 1 and how many settings it changed from its starting point.
    level: int
    #: Those settings (`ConfigurationGraph.facts`, by index).
    changes: tuple[int, ...]
    #: The configuration it grew from: of its starting point's at a lower
    #: level, the one it differs from least (the highest level, then the first
    #: on a tie); None for a starting point's own.
    parent: int | None


@dataclass(frozen=True)
class Link:
    """Two configurations (`a` < `b`), one of them among those the other differs from least."""

    a: int
    b: int
    #: The settings they differ in (`ConfigurationGraph.facts`, by index), but
    #: those where their session files as written differ (`file`).
    settings: tuple[int, ...]
    #: Where their session files as written differ and so do they: one step, however many.
    file: tuple[int, ...]

    @property
    def steps(self) -> int:
        return len(self.settings) + (1 if self.file else 0)

    @property
    def kind(self) -> str:
        return SEVERAL if self.steps > 1 else FILE if self.file else SETTING


@dataclass(frozen=True)
class ConfigurationGraph:
    """`configuration_graph`'s answer."""

    #: Every experiment placed, in the order given (those whose session is not
    #: known are left out, said in `problems`).
    experiments: tuple[str, ...]
    #: Each one's seed (`SEEDS`), in that order (None: it has none).
    seeds: tuple[Any, ...]
    #: The settings whose values differ between the configurations or the
    #: starting points, each with every configuration's value (`nodes`' order).
    facts: tuple[Fact, ...]
    #: Of `facts`, whether every starting point writes the same value (the
    #: session files agree on it; some recipe changed it).
    common: tuple[bool, ...]
    #: The settings every configuration and starting point shares (each with every configuration's value).
    shared: tuple[Fact, ...]
    starts: tuple[Start, ...]
    nodes: tuple[Configuration, ...]
    links: tuple[Link, ...]
    #: Whether every component's defaults are filled in (`config_comparison`).
    defaults_filled: bool = False
    problems: tuple[str, ...] = ()
    #: Of `facts`, whether each is a setting of the training the analyses read (an analysis graph,
    #: `analysed.analysis_graph`); empty: none is.
    sources: tuple[bool, ...] = ()
    #: Of `shared`, the same.
    shared_sources: tuple[bool, ...] = ()
    #: What comes with a component not every configuration has: its settings equal in every one that has it
    #: (each with every configuration's value). The component's own fact (`the X entry`) is the one in `facts`.
    within: tuple[Fact, ...] = ()
    #: Each experiment's commit, in `experiments`' order (None: not known); empty: none is known. The code is not
    #: a setting: a configuration may hold runs of several (`commits_of`).
    commits: tuple[str | None, ...] = ()

    def node_of(self, experiment: str) -> int:
        """The configuration of `experiment`."""
        return self._nodes_by_experiment[experiment]

    def commits_of(self, node: int) -> tuple[str, ...]:
        """The commits configuration `node`'s experiments ran, each once in the order met: more than one, and
        the same settings ran on code that may differ."""
        commit = dict(zip(self.experiments, self.commits))
        return tuple(dict.fromkeys(commit[experiment] for experiment in self.nodes[node].experiments
                                   if commit.get(experiment)))

    @property
    def _nodes_by_experiment(self) -> dict[str, int]:
        found = self.__dict__.get("_by_experiment")
        if found is None:
            found = {experiment: index for index, node in enumerate(self.nodes) for experiment in node.experiments}
            object.__setattr__(self, "_by_experiment", found)
        return found


def configuration_graph(configs: Sequence[EffectiveConfig], *, defaults="catalog",
                        apart_checkpoints: bool = False) -> ConfigurationGraph:
    """The configurations `configs` (experiments, the first launched first)
    ran, placed by the settings each changed from its session file as
    written and linked as the module says. `defaults`: as `config_comparison`'s.
    `apart_checkpoints`: the checkpoint each one was given (a `from_mission`'s)
    does not tell configurations apart (analyses: what each analysed is its own matter)."""
    import numpy as np

    configs = list(configs)
    written_of = written_session_files(configs)
    files: dict[str, EffectiveConfig] = {}
    for config, written in zip(configs, written_of):
        if written is not None:
            files.setdefault(written.experiment, written)
    found = configurations(configs, beside=files.values(), defaults=defaults, apart_checkpoints=apart_checkpoints)
    problems = list(found.problems)
    position = {experiment: index for index, experiment in enumerate(found.comparison.experiments)}
    placed = [config for config in configs if config.experiment in position]
    facts = [fact for fact in found.facts if (fact.component, fact.path) not in SEEDS]

    # The starting points: a file's content as written, once each.
    start_of_file: dict[str, int] = {}
    starts_found: list[tuple[str, EffectiveConfig]] = []          # (content, a written file of it)
    by_content: dict[str, int] = {}
    for written in files.values():
        if written.experiment not in position:
            problems.append(f"{written.session_file} as written at {(written.commit or '?')[:12]} does not read: "
                            "configurations are placed without it")
            continue
        content = json.dumps(written.session, sort_keys=True, default=repr)
        if content not in by_content:
            by_content[content] = len(starts_found)
            starts_found.append((content, written))
        start_of_file[written.experiment] = by_content[content]
    start_of_config = {config.experiment: start_of_file.get(written.experiment) if written is not None else None
                       for config, written in zip(configs, written_of)}
    for config in placed:
        if start_of_config[config.experiment] is None:
            problems.append(f"{config.experiment}: its session file as written cannot be read; it is placed "
                            "by its own values")

    # The configurations of the experiments (`configurations`: the one rule).
    groups = [group.experiments for group in found.groups]
    member_column = {config.experiment: position[config.experiment] for config in placed}
    seed_of = {experiment: seed for group in found.groups for experiment, seed in zip(group.experiments, group.seeds)}

    def key(value: Value) -> str:
        return value_key(value)

    compared = found.comparison

    def cell(fact: Fact, column: int) -> str | None:
        """What `column` is compared by in `fact`; None: it does not count there (`ConfigComparison.counted`: a
        setting of a component it does not have, a component one of its bindings names)."""
        return key(fact.values[column]) if compared.counted(fact, column) else None

    def filled_at_launch(value: Value) -> bool:
        origin = value.origin
        return value.present and origin is not None and origin.kind == LAUNCH and origin.as_written is None

    written_columns = [position[written.experiment] for _, written in starts_found]

    def changes_from(column: int, start: int) -> list[int]:
        made = []
        for index, fact in enumerate(facts):
            value = fact.values[column]
            if filled_at_launch(value):
                continue
            if compared.differ(fact, column, written_columns[start]):
                made.append(index)
        return made

    raw_nodes: list[dict] = []           # experiments, start, changes, column of its values
    for group in groups:
        column = member_column[group[0]]
        candidates = sorted({start_of_config[member] for member in group if start_of_config[member] is not None})
        if candidates:
            choices = [(len(changes := changes_from(column, start)), start, changes) for start in candidates]
            _, start, changes = min(choices, key=lambda choice: (choice[0], choice[1]))
        else:
            start, changes = None, []
        raw_nodes.append({"experiments": tuple(group), "start": start, "changes": changes, "column": column})
    # A starting point no experiment ran as written.
    start_node: dict[int, int] = {}
    for index, node in enumerate(raw_nodes):
        if node["start"] is not None and not node["changes"]:
            start_node.setdefault(node["start"], index)
    for start in range(len(starts_found)):
        if start not in start_node:
            start_node[start] = len(raw_nodes)
            raw_nodes.append({"experiments": (), "start": start, "changes": [], "column": written_columns[start]})
    # A configuration whose file could not be read starts from the first starting point (or its own).
    for index, node in enumerate(raw_nodes):
        if node["start"] is None:
            if starts_found:
                node["start"] = 0
                node["changes"] = changes_from(node["column"], 0)
            else:
                starts_found.append((f"own:{index}", None))
                written_columns.append(node["column"])
                start_node[len(starts_found) - 1] = index
                node["start"] = len(starts_found) - 1

    # The facts that differ between configurations or starting points, by node.
    columns = [node["column"] for node in raw_nodes]
    varying_index, kept, shared, within = [], [], [], []
    for index, fact in enumerate(facts):
        values = tuple(fact.values[column] for column in columns)
        cells = [cell(fact, column) for column in (*columns, *written_columns)]
        if len(set(cells) - {None}) > 1:
            varying_index.append(index)
            kept.append(Fact(fact.component, fact.path, values))
        else:
            # Shared by all; or what comes with a component not all of them have.
            (within if None in cells else shared).append(Fact(fact.component, fact.path, values))
    renumber = {old: new for new, old in enumerate(varying_index)}

    count, width = len(raw_nodes), len(kept)
    codes: dict[str, int] = {}

    def code(fact: Fact, column: int) -> int:
        """`column`'s value of `fact` as a number, equal for equal values; `NOT_COUNTED`: it does not count there."""
        found_cell = cell(fact, column)
        return NOT_COUNTED if found_cell is None else codes.setdefault(found_cell, len(codes))

    full = [facts[old] for old in varying_index]
    matrix = np.array([[code(fact, column) for fact in full] for column in columns],
                      dtype=np.int64).reshape(count, width)
    written_matrix = np.array([[code(fact, column) for fact in full]
                               for column in (written_columns[node["start"]] for node in raw_nodes)],
                              dtype=np.int64).reshape(count, width)
    launch_filled = np.array([[filled_at_launch(fact.values[column]) for fact in full] for column in columns],
                             dtype=bool).reshape(count, width)
    hollow = np.array([not node["experiments"] for node in raw_nodes], dtype=bool)
    start_of = np.array([node["start"] for node in raw_nodes], dtype=np.int64)
    level = np.array([1 + len(node["changes"]) for node in raw_nodes], dtype=np.int64)

    links, parents = _linked(matrix, written_matrix, launch_filled, hollow, start_of, level, start_node)

    nodes = tuple(Configuration(node["experiments"], node["start"], int(level[index]),
                                tuple(renumber[change] for change in node["changes"] if change in renumber),
                                parents[index])
                  for index, node in enumerate(raw_nodes))
    versions: dict[str, int] = {}
    starts = []
    for index, (_, written) in enumerate(starts_found):
        if written is None:
            starts.append(Start(session_file="(not known)", commit=None, version=1, node=start_node[index],
                                written=tuple(facts[old].values[written_columns[index]] for old in varying_index)))
            continue
        versions[written.session_file] = versions.get(written.session_file, 0) + 1
        starts.append(Start(written.session_file, written.commit, versions[written.session_file], start_node[index],
                            tuple(facts[old].values[written_columns[index]] for old in varying_index)))
    common = tuple(len({key(start.written[index]) for start in starts}) <= 1 for index in range(width))
    seeds = tuple(seed_of[config.experiment] for config in placed)
    return ConfigurationGraph(
        experiments=tuple(config.experiment for config in placed), seeds=seeds, facts=tuple(kept), common=common,
        shared=tuple(shared), starts=tuple(starts), nodes=nodes, links=links,
        defaults_filled=found.defaults_filled, problems=tuple(problems),
        commits=tuple(config.commit for config in placed), within=tuple(within))


def _linked(matrix, written_matrix, launch_filled, hollow, start_of, level, start_node: Mapping[int, int]):
    """Each node's links to those it differs from least, and its parent (`ConfigurationGraph`): `matrix` each
    node's value of every fact (codes, a row each), `written_matrix` its starting point's as written,
    `launch_filled` where a launch filled a value in, `hollow` the nodes no experiment ran, `start_of` and
    `level` each one's, `start_node` each starting point's node."""
    import numpy as np

    count = len(matrix)
    links: dict[tuple[int, int], Link] = {}
    parents: list[int | None] = []
    for x in range(count):
        # Apart where both count and their values differ (`ConfigComparison.differ`).
        differ = (matrix != matrix[x]) & (matrix != NOT_COUNTED) & (matrix[x] != NOT_COUNTED)
        # A starting point no experiment ran is not apart from one in what a launch filled in.
        differ &= ~((hollow[:, None] & launch_filled[x][None, :]) | (hollow[x] & launch_filled))
        files_apart = written_matrix != written_matrix[x]
        steps = (differ & ~files_apart).sum(axis=1) + (differ & files_apart).any(axis=1)
        steps[x] = np.iinfo(np.int64).max
        if count > 1:
            least = steps.min()
            for y in np.flatnonzero(steps == least):
                a, b = sorted((x, int(y)))
                if (a, b) not in links:
                    row, apart = differ[y], files_apart[y]
                    links[(a, b)] = Link(a, b, tuple(int(i) for i in np.flatnonzero(row & ~apart)),
                                         tuple(int(i) for i in np.flatnonzero(row & apart)))
        if start_node.get(int(start_of[x])) == x:
            parents.append(None)
            continue
        below = np.flatnonzero((start_of == start_of[x]) & (level < level[x]))
        if below.size == 0:
            parents.append(start_node.get(int(start_of[x])))
            continue
        parents.append(int(min(below, key=lambda y: (steps[y], -level[y], y))))
    return tuple(links[pair] for pair in sorted(links)), parents


# -- what names a configuration, and how a launch's runs stand --------------------------------


def experiment_statuses(view: Any, experiments: Iterable[str]) -> dict[str, str | None]:
    """Each of a launch's `experiments` (full names) with its state as the launch's status (`view`) says it."""
    from naavik.launcher.services.status import is_task

    rows = {row.name: row.state for row in view.rows or () if is_task(row, view.receipt)}
    return {experiment: rows.get(experiment.split("/", 1)[1]) for experiment in experiments}


def configuration_keys(graph: ConfigurationGraph) -> tuple[str, ...]:
    """Each configuration's key (`graph.nodes`' order), to name it by in a link: the same while launches are added
    (from its starting point's file and version and the settings it changed from it, with their values as written);
    two alike (none should be) told apart by a count."""
    import hashlib

    made: list[str] = []
    seen: dict[str, int] = {}
    for index, node in enumerate(graph.nodes):
        start = graph.starts[node.start]
        changed = sorted([graph.facts[fact].address, value_key(graph.facts[fact].values[index])] for fact in node.changes)
        key = hashlib.sha1(json.dumps([start.session_file, start.version, changed]).encode()).hexdigest()[:12]
        seen[key] = seen.get(key, 0) + 1
        made.append(key if seen[key] == 1 else f"{key}-{seen[key]}")
    return tuple(made)


# -- a mission's launches --------------------------------------------------------------------


@dataclass(frozen=True)
class LaunchFacts:
    """A launch of the overview: when, at which commit and file version, how
    it stands (as last observed), whether its runs are read here (where it
    ran, or a fetched copy), its experiments and the settings they differ in."""

    launch: str
    created: datetime | None
    commit: str | None
    mission_file_version: str | None
    state: str | None
    experiment_states: dict[str, int] | None
    host: str | None
    #: Its runs' data is here (where it ran, or a fetched copy); else fetch it.
    here: bool
    experiments: tuple[str, ...]
    #: The settings its configurations differ in (`ConfigurationGraph.facts`, by index).
    varied: tuple[int, ...] = ()
    problems: tuple[str, ...] = ()
    #: Its number among its file's launches, and its file version's (`BatchView.number`, `version_number`).
    number: int | None = None
    version_number: int | None = None
    #: The best configuration by its runs and those of the launches before it (None: none scored yet).
    best_so_far: BestSoFar | None = None


@dataclass(frozen=True)
class MissionOverview:
    """`mission_overview`'s answer."""

    #: The launches, the first launched first.
    launches: tuple[LaunchFacts, ...]
    graph: ConfigurationGraph
    #: Every metric the runs read here write, the most written first.
    tags: tuple[str, ...]
    #: The outcome scored by (the one asked; else `default_outcome`); None: no metric to score by.
    outcome: Outcome | None
    scored: Scored | None
    #: The runs `scored` is over, by experiment (`verdict` reads them again).
    runs: Mapping[str, Run] = field(default_factory=dict)
    #: Each run's state (`run_state`), by experiment.
    states: Mapping[str, str | None] = field(default_factory=dict)
    #: Each experiment's state as its launch's status says it (`timeout`, `cancelled`); None: not known.
    statuses: Mapping[str, str | None] = field(default_factory=dict)
    problems: tuple[str, ...] = ()
    #: The analyses of the launches' checkpoints (`analysed.analyses_of`; None: none asked of).
    analyses: Any = None
    #: The analysis outcome the configurations are scored by (`scored`), when one was asked and found.
    analysis: Any = None
    #: The configurations scored by `outcome` (as `scored` when no analysis outcome is asked).
    training_scored: Scored | None = None
    #: `training`, or `analysis`: the launches' own analyses (`analysed.analysis_overview`), their configurations
    #: placed on the training configurations they read.
    kind: str = "training"
    #: Of an analysis overview: each analysis experiment's value of the outcome at its checkpoint, and the checkpoint.
    experiment_values: Mapping[str, tuple[float | None, int | None]] = field(default_factory=dict)
    #: Of an analysis overview: each configuration's values along the checkpoints analysed, over its training runs
    #: (`analysed.AnalysedPoint`s).
    along: tuple[tuple, ...] = ()
    #: Of an analysis overview: each analysis experiment's training experiment and the checkpoint it analysed.
    sources: Mapping[str, tuple[str, int]] = field(default_factory=dict)
    #: The folder of each launch known here (by folder: its launch), to tell which checkpoint a value is the path of
    #: (`checkpoint_paths.checkpoint_of`).
    folders: Mapping[str, str] = field(default_factory=dict)
    #: Of an analysis overview: the training launches read, each with the file it was launched from and its number
    #: among that file's launches (the first 1).
    trained: tuple[tuple[str, str | None, int], ...] = ()
    #: Of an analysis mission: (how many of the training's configurations it read, of how many).
    training_read: tuple[int, int] | None = None
    #: Of an analysis overview: the quantity scored, the field read (None: its first), its entry (None: their mean).
    field: str | None = None
    part: str | None = None
    #: Of an analysis overview: what its analyses recorded (`presentation.AnalysisQuantity`), the most analyses first.
    quantities: tuple = ()

    def verdict(self, a: int, b: int) -> Verdict:
        """The verdict between any two of its configurations, by what they are scored by (`pair_verdict`)."""
        if self.scored is None:
            return Verdict(UNKNOWN)
        return pair_verdict(self.graph, self.runs, self.scored.outcome, a, b)


def mission_overview(views: Sequence, *, fetched: str, outcome: Outcome | None = None,
                     reading: str = "mean_last_n", defaults="catalog", analysing: Sequence = (),
                     analysis: Any = None) -> MissionOverview:
    """The overview of the launches `views` (`services.batches.BatchView`,
    with their last observations): their experiments' configurations, from
    their receipts, and their runs, read where they ran when that is here,
    else from their copies in `fetched` (a launch with neither is not here:
    its configurations placed, its runs not read). `outcome`: what to score
    by (None: `default_outcome` of the metrics written, read by `reading`).
    `analysing`: launches (views) that may have analysed these launches'
    checkpoints (`analysed.analyses_of`; an analysis experiment of these
    launches' own is read as such too, never placed as a configuration);
    `analysis` (`analysed.AnalysisAsked`): score the configurations by that
    analysis outcome instead (`training_scored` keeps `outcome`'s)."""
    from naavik.launcher.services.batches import oldest_first
    from naavik.launcher.services.receipt import recorded_experiments

    from naavik.comparison.effective import effective_configs
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.launcher.errors import HpcError

    views = oldest_first(view for view in views if view.receipt_path is not None)
    problems: list[str] = []
    experiments: list[str] = []
    of_launch: dict[str, tuple[str, ...]] = {}
    for view in views:
        names = recorded_experiments(view.receipt)
        if not names:
            problems.append(f"{view.batch_id} was launched before receipts recorded its experiments' sessions: "
                            "it is not placed")
        of_launch[view.batch_id] = tuple(experiment_node(view.batch_id, name) for name in names)
        experiments += of_launch[view.batch_id]
    configs = []
    for view in views:
        try:
            configs += effective_configs(of_launch[view.batch_id], receipts_dir=_receipts_dir(view))
        except HpcError as error:
            problems.append(f"{view.batch_id} is not placed: {error}")
    # An analysis of these launches' own checkpoints is a value of what it analysed, not a configuration.
    from naavik.comparison.analysed import analyses_of, reading_at

    configs = [config for config in configs if not is_analysis(config)]
    graph = configuration_graph(configs, defaults=defaults)

    states: dict[str, str | None] = {}
    statuses: dict[str, str | None] = {}
    runs: dict[str, Run] = {}
    records: dict[str, Any] = {}
    launches = []
    for view in views:
        statuses.update(experiment_statuses(view, of_launch[view.batch_id]))
        here, read_problems = _read_runs(view, fetched, records)
        launches.append(LaunchFacts(
            launch=view.batch_id, created=view.created, commit=_commit(view.receipt),
            mission_file_version=view.mission_file_version, state=view.state,
            experiment_states=view.experiment_states,
            host=None if view.host is None else view.host.host,
            here=here, experiments=of_launch[view.batch_id],
            varied=_varied(graph, of_launch[view.batch_id]), problems=tuple(read_problems),
            number=view.number, version_number=view.version_number))

    states.update({experiment: run_state(status) for experiment, status in statuses.items()})
    here_of = {experiment: launch.here for launch in launches for experiment in launch.experiments}
    counts: dict[str, int] = {}
    for record in records.values():
        for tag in record.scalars:
            counts[tag] = counts.get(tag, 0) + 1
    tags = tuple(sorted(counts, key=lambda tag: (-counts[tag], tag)))
    outcome = outcome or default_outcome(tags, reading=reading)
    if outcome is not None:
        for experiment in experiments:
            record = records.get(experiment)
            here = here_of[experiment]
            runs[experiment] = Run(experiment, states.get(experiment),
                                   None if not here else tuple(record.scalars.get(outcome.tag, ())) if record else ())
    training = None if outcome is None else scored(graph, runs, outcome)
    found = analyses_of(graph, [view.batch_id for view in views], [*views, *analysing], fetched=fetched,
                        asked=analysis)
    shown, asked, over = training, None, runs
    if analysis is not None and found.asked is not None:
        asked, over = analysis, found.runs
        shown = scored(graph, over, Outcome(analysis.quantity, reading=reading_at(analysis.checkpoint),
                                            higher_is_better=analysis.higher_is_better))
    if shown is not None:
        launches = with_best_so_far(launches, graph, shown.outcome, _cumulated(launches, shown))
    return MissionOverview(
        launches=tuple(launches), graph=graph, tags=tags, outcome=outcome, scored=shown, runs=over, states=states, statuses=statuses,
        problems=tuple(problems) + graph.problems + found.problems, analyses=found, analysis=asked,
        training_scored=training, folders=launch_folders([*views, *analysing]))


def with_best_so_far(launches: Sequence[LaunchFacts], graph: ConfigurationGraph, outcome: Outcome,
                     after: Iterable[Mapping[str, RunScore]]) -> list[LaunchFacts]:
    """`launches` (the first launched first), each with the best after it (`best_so_far`)."""
    return [replace(launch, best_so_far=best)
            for launch, best in zip(launches, best_so_far(graph, outcome, after))]


def _cumulated(launches: Sequence[LaunchFacts], made: Scored) -> Iterable[dict[str, RunScore]]:
    """After each launch, the readings of its experiments and those before."""
    readings = {run.experiment: run for run in made.runs}
    so_far: dict[str, RunScore] = {}
    for launch in launches:
        so_far.update({experiment: readings[experiment] for experiment in launch.experiments if experiment in readings})
        yield so_far


def _receipts_dir(view):
    from pathlib import Path

    return Path(view.receipt_path).parent       # receipts are `<directory>/<launch>.json`


def _commit(receipt: Mapping) -> str | None:
    commit = receipt.get("sha")
    return commit if isinstance(commit, str) and commit else None


def _read_runs(view, fetched: str, records: dict) -> tuple[bool, list[str]]:
    """Read `view`'s runs into `records` (by experiment): whether they are here, and what could not be read."""
    from naavik.launcher.actions.file_and_launch_graph import experiment_node
    from naavik.reporting import discover_sessions
    from naavik.reporting.sessions import ReportError
    from naavik.reporting.sources import NotFetched, mission_sources

    try:
        (source,) = mission_sources([view.receipt_path], fetched=fetched)
    except NotFetched:
        return False, []
    except ReportError as error:
        return False, [f"its runs cannot be read: {error}"]
    try:
        discovery = discover_sessions(source.path)
    except ReportError as error:
        return True, [f"its runs cannot be read: {error}"]
    for record in discovery.sessions:
        if record.task is None:
            continue
        experiment = experiment_node(view.batch_id, record.task)
        earlier = records.get(experiment)
        if earlier is None or _last_time(record) >= _last_time(earlier):
            records[experiment] = record
    return True, []


def _last_time(record) -> float:
    return max((points[-1].wall_time for points in record.scalars.values() if points), default=0.0)


def _varied(graph: ConfigurationGraph, experiments: Sequence[str]) -> tuple[int, ...]:
    placed = set(graph.experiments)
    nodes = sorted({graph.node_of(experiment) for experiment in experiments if experiment in placed})
    return tuple(index for index, fact in enumerate(graph.facts)
                 if len({value_key(fact.values[node]) for node in nodes}) > 1)
