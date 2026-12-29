"""Sides compared: what was picked (`picks`), grouped into sides, set apart,
and read by one outcome against a baseline.

A side is one or more targets (an experiment, a launch, a tag, a config
file); it stands for the experiments under them. How a side and the
baseline are related (`picks.related`) is said before anything is compared,
and decides how they are read.

**Sides share no run.** An experiment two sides name counts on the one that
names it most closely (the side whose runs are all among the other's: a run
against the launch it is of reads as the run against the rest of the
launch); named by sides that only overlap, it counts on neither
(`Sides.shared`).

**One engine.** Every experiment that counts, and every session file picked
(as it is written now, run or not), are placed in one configuration graph
(`experiments.compare_experiments`). A side's runs of one configuration are a
cell (`outcome.Cell`): the same configuration on two sides is two cells.

**How a side reads against the baseline** (`Against.reading`), by what meets
what:

- one configuration against one: the verdict (`outcome`'s rule), `PAIR`;
- a run among the rest of what it is part of: where it sits, `WITHIN` (a part of
  several configurations reads against the rest as a set does);
- a set against a set: `MATCHED` where their configurations pair up, each
  pair differing in the same thing alone (nothing: the same configurations
  ran on both sides); else `BEST_OF_EACH`, the verdict between each side's
  best, which says the best was picked (`outcome.PICKED_BEST`). A mean over
  unlike configurations is never a result;
- a side trained from the other's checkpoints is compared as any other, before and
  after: every verdict says its score carries the other's training
  (`outcome.CARRIES_EARLIER`);
- nothing to judge: the same runs (`SAME_RUNS`); a side with no run, or no
  metric written (`UNREAD`: its settings still compare); an analysis and
  training (`NOT_ALTERNATIVES`: an analysis is about the training it
  analyses); analyses among themselves (`ANALYSES`: compared on their
  mission's overview, scored by what they recorded).

**What differs** (`Sides.differences`): each setting that differs among the
configurations placed, with every side's values of it: the same on every
side, different between sides each uniform in it, or varying inside a side.
Only sides that differ in one thing alone can say what that thing does
(`Against.apart`, `Against.mixed`)."""

from __future__ import annotations

import os
import statistics
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Mapping, Sequence

from naavik.comparison.config import Fact, Value, value_key
from naavik.comparison.effective import ComparisonError, is_analysis, parts_of, session_file_now
from naavik.comparison.experiments import Compared, compare_experiments, launches_of
from naavik.comparison.outcome import (
    BETTER, CARRIES_EARLIER, PICKED_BEST, UNKNOWN, Cell, Outcome, Reading, Spread, Verdict, cells_read, ranked)
from naavik.comparison.picks import (
    HOLDS, SAME, SESSION_FILE, STAGE, UNDER, Pick, Related, checkout_graph, configs_of, nodes_of, picked, related)

if TYPE_CHECKING:
    from naavik.graphs import Graph

#: What a side's experiments run: training sessions, analyses, both, or it has none.
TRAINING, ANALYSIS, MIXED, NOTHING = "training", "analysis", "mixed", "nothing"
#: How many configurations a side has runs of: one (`POINT`), several (`SET`), none (`NO_RUNS`).
POINT, SET, NO_RUNS = "point", "set", "no_runs"
#: How a side reads against the baseline (see the module).
PAIR, WITHIN, MATCHED, BEST_OF_EACH, SAME_RUNS, UNREAD, NOT_ALTERNATIVES, ANALYSES = (
    "pair", "within", "matched", "best_of_each", "same_runs", "unread", "not_alternatives", "analyses")
#: A setting among the sides (`Difference.kind`): every side has the one same value; each side has one value and
#: they are not all the same; a side has several.
THE_SAME, BETWEEN, INSIDE = "same", "between", "inside"
#: How many of the nearest configurations a run is read against where it sits (`Within.nearest`).
NEAREST = 3


@dataclass(frozen=True)
class Side:
    """A side to compare: its name and what it is (`targets.experiments_of`'s forms)."""

    name: str
    targets: tuple[str, ...]


@dataclass(frozen=True)
class SideRead:
    """A side as it is compared."""

    name: str
    picks: tuple[Pick, ...]
    #: The experiments that count on it (graph ids), in the order named.
    experiments: tuple[str, ...]
    #: Those it names that count on another side, or on none (`Sides.shared`).
    elsewhere: tuple[str, ...]
    #: Of `experiments`, those not placed among the configurations: analyses, or what they ran is not known.
    unplaced: tuple[str, ...]
    #: What its experiments run (`TRAINING`, `ANALYSIS`, `MIXED`, `NOTHING`).
    runs: str
    #: Its cells (`Sides.cells`, by index): its runs of each configuration.
    cells: tuple[int, ...]
    #: The session files it picks, as written now: each one's starting point (`ConfigurationGraph.starts`, by
    #: index; None: it does not read as a session, said in `Sides.problems`), in its picks' order.
    files: tuple[int | None, ...]
    #: `POINT`, `SET`, `NO_RUNS`.
    shape: str
    #: The best of its cells with a score (None: none has one), and the lowest and highest of their means.
    best: int | None = None
    low: float | None = None
    high: float | None = None
    #: Its launches whose runs' data is not here (fetch them to read their outcome).
    not_here: tuple[str, ...] = ()


@dataclass(frozen=True)
class Matched:
    """Two sides' configurations paired, each pair differing in the same thing alone."""

    #: The pairs: (the baseline's cell, the side's), `Sides.cells` by index.
    pairs: tuple[tuple[int, int], ...]
    #: What every pair differs in (`ConfigurationGraph.facts`, by index); none: the same configurations ran on
    #: both sides.
    facts: tuple[int, ...]
    #: Each pair's verdict (the side's less the baseline's).
    verdicts: tuple[Verdict, ...]
    #: The pairs with a score on both sides; in how many the side's mean is ahead; in how many past the noise
    #: (`clear`), and in how many the baseline is ahead past it (`behind`).
    of: int
    ahead: int
    clear: int
    behind: int
    #: Over those pairs, the median of how much better the side is (negative: worse); None: no pair has scores.
    gain: float | None
    #: The cells of the baseline, and of the side, with no pair.
    unmatched: tuple[tuple[int, ...], tuple[int, ...]] = ((), ())


@dataclass(frozen=True)
class Near:
    """One of the configurations nearest a run where it sits: its cell, what the two differ in
    (`ConfigurationGraph.facts`, by index), and the verdict (the run's less its)."""

    cell: int
    facts: tuple[int, ...]
    verdict: Verdict


@dataclass(frozen=True)
class Within:
    """Where a run sits among the rest of what it is part of."""

    #: The part's cell, and the rest's cells.
    part: int
    rest: tuple[int, ...]
    #: The rest's cells with a score; of them, those the part's mean is ahead of, those it is ahead of past the
    #: noise (`clear`), and those ahead of it past the noise (`behind`).
    of: int
    ahead: int
    clear: int
    behind: int
    #: Its place among them all by the mean (1: the best); None: it has no score.
    place: int | None
    #: The rest's configurations it differs from least (`NEAREST` at most), the nearest first.
    nearest: tuple[Near, ...]
    #: When the whole is a session file picked: what the part changed from the file as written
    #: (`ConfigurationGraph.facts`, by index); None: the whole is no session file.
    changed: tuple[int, ...] | None = None


@dataclass(frozen=True)
class Against:
    """A side against the baseline."""

    #: How the side (first) and the baseline (second) are related, as they were picked (`picks.related`).
    related: Related
    reading: str
    #: `PAIR`, `BEST_OF_EACH`: the verdict (the side's less the baseline's; `better`: a cell of `Sides.cells`).
    verdict: Verdict | None = None
    matched: Matched | None = None
    within: Within | None = None
    #: Why there is no verdict to give (None: there is one).
    reason: str | None = None
    #: The settings (`ConfigurationGraph.facts`, by index) the two differ in, each having one value of it
    #: (`apart`: one alone, and the difference is its), and those varying inside one of them (`mixed`).
    apart: tuple[int, ...] = ()
    mixed: tuple[int, ...] = ()


@dataclass(frozen=True)
class Difference:
    """A setting that differs among the configurations placed: each side's values of it, each once in the
    order met (none: the side has no configuration), and what that makes it (`THE_SAME`, `BETWEEN`, `INSIDE`)."""

    fact: int
    values: tuple[tuple[Value, ...], ...]
    kind: str
    #: Who agrees: the sides (by index) in groups having the same values of it, in the order met; those of
    #: them whose configurations do not have the setting at all (`lacking`). A side with no configuration is in
    #: neither. Two sides are the smallest case: one group (the same), or two.
    groups: tuple[tuple[int, ...], ...] = ()
    lacking: tuple[int, ...] = ()


@dataclass(frozen=True)
class ComponentRead:
    """A component (None: the session's own entries) whose settings are not the same on every side: its
    settings that differ (`Sides.facts`, by index), the sides in groups that agree on all of them, and the
    sides that do not have it (none of its settings)."""

    component: str | None
    facts: tuple[int, ...]
    groups: tuple[tuple[int, ...], ...]
    lacking: tuple[int, ...]


@dataclass(frozen=True)
class Sides:
    """`compare_sides`' answer."""

    sides: tuple[SideRead, ...]
    baseline: int
    #: Every experiment that counts and every session file picked, placed and scored (`compare_experiments`).
    compared: Compared
    #: Every side's runs of each configuration, and each cell's score (None: no finished run with the metric).
    cells: tuple[Cell, ...]
    scores: tuple[Spread | None, ...]
    #: Each side against the baseline (None: the baseline itself), in `sides`' order.
    against: tuple[Against | None, ...]
    differences: tuple[Difference, ...]
    #: The components the sides do not agree on, each with who agrees (`components_read`).
    components: tuple[ComponentRead, ...] = ()
    #: The experiments sides that only overlap both name: they count on neither.
    shared: tuple[str, ...] = ()
    #: The step no verdict reads further than (None: each at the step all its runs reached).
    upto: int | None = None
    problems: tuple[str, ...] = ()

    @property
    def facts(self) -> tuple[Fact, ...]:
        """The settings that differ among the configurations placed (`Difference.fact` and every `facts` here)."""
        return self.compared.graph.facts


def compare_sides(sides: Sequence[Side], *, root: str | os.PathLike, fetched: str,
                  receipts_dir: str | os.PathLike | None = None, views: Sequence | None = None,
                  outcome: Outcome | None = None, reading: str = "mean_last_n", baseline: int = 0,
                  upto: int | None = None, defaults="catalog", graph: "Graph | None" = None) -> Sides:
    """`sides` compared (see the module), of the checkout at `root`. `fetched`, `outcome`, `reading`,
    `defaults`: as `compare_experiments`'s. `views`: the launches known here, of which those of the experiments
    named are read (None: theirs, from `receipts_dir`). `baseline`: the side the others are read against. `upto`: no verdict reads
    further than this step. `graph`: the checkout's file-and-launch graph with its experiments (None: read).
    ComparisonError for a target that names nothing to compare, or no side."""
    sides = tuple(sides)
    if not sides:
        raise ComparisonError("nothing to compare: name a side")
    if not 0 <= baseline < len(sides):
        raise ComparisonError(f"the baseline is one of the {len(sides)} sides (from 0), not {baseline}")
    known = graph if graph is not None else checkout_graph(root, receipts_dir=receipts_dir)
    ran: dict = {}
    if any(target.startswith("file:") for side in sides for target in side.targets):
        # A file stands for what ran it, which the receipts say: every experiment's, read once.
        from naavik.launcher.actions.file_and_launch_graph import EXPERIMENT

        ran = configs_of((node.id for node in known.of_kind(EXPERIMENT)), receipts_dir=receipts_dir)
    picks = [tuple(picked(target, known, root=root, receipts_dir=receipts_dir, configs=ran or None)
                   for target in side.targets) for side in sides]
    named = [tuple(dict.fromkeys(experiment for pick in mine for experiment in pick.experiments)) for mine in picks]
    wanted = dict.fromkeys(experiment for mine in named for experiment in mine)
    ran.update(configs_of((experiment for experiment in wanted if experiment not in ran), receipts_dir=receipts_dir))
    configs = {experiment: ran.get(experiment) for experiment in wanted}
    session_files = {experiment: None if config is None else config.session_file
                     for experiment, config in configs.items()}
    counted, shared = _apart(named)

    problems: list[str] = []
    files, file_of = [], []
    for mine in picks:
        for pick in mine:
            if pick.kind != SESSION_FILE:
                continue
            try:
                files.append(session_file_now(root, pick.path))
                file_of.append(pick)
            except ComparisonError as error:
                problems.append(str(error))
    every = tuple(experiment for mine in counted for experiment in mine)
    if views is None:
        views = launches_of(every, receipts_dir=receipts_dir)
    else:
        named_launches = {parts_of(experiment)[0] for experiment in every}
        views = [view for view in views if view.batch_id in named_launches]
    compared = compare_experiments(every, views, fetched=fetched, outcome=outcome, reading=reading,
                                   defaults=defaults, files=files)
    placed = dict(zip(file_of, compared.graph.placed_files))

    cells: list[Cell] = []
    made = []
    node_of = _nodes(compared)
    for index, side in enumerate(sides):
        mine, counts = _cells(node_of, counted[index]), set(counted[index])
        made.append(SideRead(
            name=side.name, picks=picks[index], experiments=counted[index],
            elsewhere=tuple(experiment for experiment in named[index] if experiment not in counts),
            unplaced=tuple(experiment for experiment in counted[index] if experiment not in node_of),
            runs=_runs(counted[index], configs),
            cells=tuple(range(len(cells), len(cells) + len(mine))),
            files=tuple(placed.get(pick) for pick in picks[index] if pick.kind == SESSION_FILE),
            shape=POINT if len(mine) == 1 else SET if mine else NO_RUNS,
            not_here=tuple(launch for launch in dict.fromkeys(parts_of(experiment)[0] for experiment in counted[index])
                           if compared.here.get(launch) is False)))
        cells += mine
    read = None if compared.scored is None else cells_read(compared.graph, compared.runs, compared.scored.outcome, cells)
    scores = tuple(None if read is None else read.score(index) for index in range(len(cells)))
    made = [_ranged(side, scores, None if read is None else read.outcome) for side in made]

    whole = [Pick(side.name, "side", nodes_of(mine), names) for side, mine, names in zip(sides, picks, named)]
    against = tuple(
        None if index == baseline else _against(
            known, compared, read, cells, scores, made[index], made[baseline],
            related(known, whole[index], whole[baseline], session_files), upto)
        for index in range(len(sides)))
    differences = _differences(compared, cells, made)
    return Sides(sides=tuple(made), baseline=baseline, compared=compared, cells=tuple(cells), scores=scores,
                 against=against, differences=differences,
                 components=components_read(compared.graph.facts, differences), shared=shared, upto=upto,
                 problems=tuple(problems) + compared.problems)


def node_behind(value: Value) -> str | None:
    """The node of the checkout's graph that sets `value`: the file its origin names (the session file, a file
    it includes, the mission file whose recipe overrides or sweeps it). None: no file does (it was filled in when
    launched, or is the code's default), or the value is absent."""
    from naavik.launcher.actions.file_and_launch_graph import file_node

    origin = value.origin if value.present else None
    return file_node(origin.file) if origin is not None and origin.file else None


# -- sides set apart, and their cells --------------------------------------------------------


def _apart(named: Sequence[Sequence[str]]) -> tuple[list[tuple[str, ...]], tuple[str, ...]]:
    """(the experiments that count on each side, those that count on none): see the module."""
    sets = [set(mine) for mine in named]
    holders: dict[str, list[int]] = {}
    for index, mine in enumerate(named):
        for experiment in mine:
            holders.setdefault(experiment, []).append(index)
    owner: dict[str, int | None] = {}
    for experiment, held in holders.items():
        closest = min(held, key=lambda index: len(sets[index]))
        owner[experiment] = closest if all(sets[closest] < sets[other] for other in held if other != closest) else None
    counted = [tuple(experiment for experiment in mine if owner[experiment] == index)
               for index, mine in enumerate(named)]
    return counted, tuple(experiment for experiment, index in owner.items() if index is None)


def _nodes(compared: Compared) -> Mapping[str, int]:
    """Each experiment placed, with its configuration."""
    graph = compared.graph
    return {experiment: index for index, node in enumerate(graph.nodes) for experiment in node.experiments}


def _cells(node_of: Mapping[str, int], experiments: Sequence[str]) -> list[Cell]:
    """`experiments` by configuration (`node_of`: each one placed), in the order first met."""
    found: dict[int, list[str]] = {}
    for experiment in experiments:
        if experiment in node_of:
            found.setdefault(node_of[experiment], []).append(experiment)
    return [Cell(node, tuple(mine)) for node, mine in found.items()]


def _runs(experiments: Sequence[str], configs: Mapping[str, Any]) -> str:
    kinds = {ANALYSIS if is_analysis(configs[experiment]) else TRAINING
             for experiment in experiments if configs.get(experiment) is not None}
    return NOTHING if not kinds else MIXED if len(kinds) > 1 else kinds.pop()


def _ranged(side: SideRead, scores: Sequence[Spread | None], outcome: Outcome | None) -> SideRead:
    mine = [scores[cell] for cell in side.cells]
    if outcome is None or not any(mine):
        return side
    means = [score.mean for score in mine if score is not None]
    return replace(side, best=side.cells[ranked(mine, outcome)[0]], low=min(means), high=max(means))


# -- a side against the baseline -------------------------------------------------------------


def _against(graph, compared: Compared, read: Reading | None, cells: Sequence[Cell],
             scores: Sequence[Spread | None], side: SideRead, base: SideRead, how: Related,
             upto: int | None) -> Against:
    from naavik.launcher.services.launch_graph import TRAINED_FROM

    found = _read_against(compared, read, cells, scores, side, base, how, upto)
    if how.kind != STAGE or not any(stage.relation == TRAINED_FROM.name for stage in how.stages):
        return found

    def carried(verdict: Verdict) -> Verdict:
        return verdict if verdict.difference is None else replace(verdict, cautions=(*verdict.cautions, CARRIES_EARLIER))

    return replace(found, verdict=None if found.verdict is None else carried(found.verdict),
                   matched=None if found.matched is None else replace(
                       found.matched, verdicts=tuple(carried(verdict) for verdict in found.matched.verdicts)))


def _read_against(compared: Compared, read: Reading | None, cells: Sequence[Cell],
                  scores: Sequence[Spread | None], side: SideRead, base: SideRead, how: Related,
                  upto: int | None) -> Against:
    apart, mixed = _settings_apart(compared, cells, side, base)
    said = {"related": how, "apart": apart, "mixed": mixed}
    from naavik.launcher.services.launch_graph import ANALYSES as ANALYSES_ANOTHER

    kinds = {side.runs, base.runs}
    if ANALYSIS in kinds and kinds - {ANALYSIS, NOTHING}:
        analysed = how.kind == STAGE and any(stage.relation == ANALYSES_ANOTHER.name for stage in how.stages)
        return Against(reading=NOT_ALTERNATIVES, **said, reason=(
            "an analysis is about the training it analyses, not an alternative to it: score the training's runs by "
            "what the analysis recorded" if analysed else
            "analyses and training sessions are not alternatives to each other: compare analyses with analyses, "
            "training with training"))
    if kinds == {ANALYSIS} or kinds == {ANALYSIS, NOTHING}:
        return Against(reading=ANALYSES, **said, reason=(
            "analyses are compared on their mission's overview, scored by what they recorded"))
    if how.kind == SAME:
        return Against(reading=SAME_RUNS, **said, reason="the two sides stand for the same thing")
    for one in (side, base):
        if one.shape == NO_RUNS:
            return Against(reading=UNREAD, **said, reason=_no_runs(one))
    if read is None:
        return Against(reading=UNREAD, **said, reason="no metric to score by: no run of theirs read here writes one")
    part, whole = (side, base) if how.kind == UNDER else (base, side) if how.kind == HOLDS else (None, None)
    if part is not None and part.shape == POINT:
        return Against(reading=WITHIN, **said, within=_within(compared, read, cells, scores, part, whole, upto))
    if side.shape == POINT and base.shape == POINT:
        return Against(reading=PAIR, **said, verdict=read.verdict(base.cells[0], side.cells[0], upto=upto))
    matched = _matched(compared, read, cells, base, side, upto)
    if matched is not None:
        return Against(reading=MATCHED, **said, matched=matched)
    if side.best is None or base.best is None:
        return Against(reading=BEST_OF_EACH, **said, verdict=Verdict(UNKNOWN), reason=(
            "no configuration of a side has a finished run with the metric"))
    verdict = read.verdict(base.best, side.best, upto=upto)
    several = any(sum(scores[cell] is not None for cell in one.cells) > 1 for one in (side, base))
    return Against(reading=BEST_OF_EACH, **said, verdict=(
        replace(verdict, cautions=(*verdict.cautions, PICKED_BEST)) if several else verdict))


def _no_runs(side: SideRead) -> str:
    if side.unplaced:
        return f"what {side.name}'s experiments ran is not known here"
    if side.elsewhere:
        return f"every run {side.name} names counts on another side"
    return f"nothing was run from {side.name}"


def _apart_in(compared: Compared, first: int, second: int) -> tuple[int, ...]:
    """The settings (`facts`, by index) the configurations `first` and `second` differ in."""
    return tuple(index for index, fact in enumerate(compared.graph.facts)
                 if value_key(fact.values[first]) != value_key(fact.values[second]))


def _matched(compared: Compared, read: Reading, cells: Sequence[Cell], base: SideRead, side: SideRead,
             upto: int | None) -> Matched | None:
    """The two sides' cells paired where each is the other's one nearest, by the thing most pairs differ in
    alone; None: fewer than two pairs differ in the same thing."""
    apart = {(a, b): _apart_in(compared, cells[a].node, cells[b].node) for a in base.cells for b in side.cells}

    def nearest(cell: int, others: Sequence[int], key) -> int | None:
        least = min(len(apart[key(cell, other)]) for other in others)
        found = [other for other in others if len(apart[key(cell, other)]) == least]
        return found[0] if len(found) == 1 else None

    pairs = [(a, b) for a in base.cells
             if (b := nearest(a, side.cells, lambda mine, other: (mine, other))) is not None
             and nearest(b, base.cells, lambda mine, other: (other, mine)) == a]
    by_what: dict[tuple[int, ...], list[tuple[int, int]]] = {}
    for pair in pairs:
        by_what.setdefault(apart[pair], []).append(pair)
    if not by_what:
        return None
    facts, found = max(by_what.items(), key=lambda item: (len(item[1]), -len(item[0])))
    if len(found) < 2:
        return None
    verdicts = tuple(read.verdict(a, b, upto=upto) for a, b in found)
    gains = [read.outcome.gain(verdict.difference, 0.0) for verdict in verdicts if verdict.difference is not None]
    return Matched(
        pairs=tuple(found), facts=facts, verdicts=verdicts, of=len(gains), ahead=sum(gain > 0 for gain in gains),
        clear=sum(verdict.verdict == BETTER and verdict.better == b for verdict, (_, b) in zip(verdicts, found)),
        behind=sum(verdict.verdict == BETTER and verdict.better == a for verdict, (a, _) in zip(verdicts, found)),
        gain=statistics.median(gains) if gains else None,
        unmatched=(tuple(cell for cell in base.cells if cell not in {a for a, _ in found}),
                   tuple(cell for cell in side.cells if cell not in {b for _, b in found})))


def _within(compared: Compared, read: Reading, cells: Sequence[Cell], scores: Sequence[Spread | None],
            part: SideRead, whole: SideRead, upto: int | None) -> Within:
    (mine,) = part.cells
    verdicts = {other: read.verdict(other, mine, upto=upto) for other in whole.cells}
    scored = [other for other in whole.cells if verdicts[other].difference is not None]
    gains = {other: read.outcome.gain(verdicts[other].difference, 0.0) for other in scored}
    apart = {other: _apart_in(compared, cells[mine].node, cells[other].node) for other in whole.cells}
    near = sorted(whole.cells, key=lambda other: (len(apart[other]), other))[:NEAREST]
    changed = None
    graph = compared.graph
    starts = [start for start in whole.files if start is not None]
    if starts:
        # Of several session files picked, the one the run was made from.
        own = graph.starts[graph.nodes[cells[mine].node].start].session_file
        start = next((start for start in starts if graph.starts[start].session_file == own), starts[0])
        changed = _apart_in(compared, cells[mine].node, graph.starts[start].node)
    return Within(
        part=mine, rest=whole.cells, of=len(scored), ahead=sum(gains[other] > 0 for other in scored),
        clear=sum(verdicts[other].verdict == BETTER and verdicts[other].better == mine for other in scored),
        behind=sum(verdicts[other].verdict == BETTER and verdicts[other].better == other for other in scored),
        place=None if scores[mine] is None else 1 + sum(gains[other] < 0 for other in scored),
        nearest=tuple(Near(other, apart[other], verdicts[other]) for other in near), changed=changed)


# -- what differs ----------------------------------------------------------------------------


def _side_nodes(compared: Compared, cells: Sequence[Cell], side: SideRead) -> tuple[int, ...]:
    """The configurations a side has: those it has runs of, and its session files as written."""
    starts = compared.graph.starts
    return tuple(dict.fromkeys([*(cells[cell].node for cell in side.cells),
                                *(starts[start].node for start in side.files if start is not None)]))


def _values(fact: Fact, nodes: Sequence[int]) -> tuple[Value, ...]:
    found: dict[str, Value] = {}
    for node in nodes:
        found.setdefault(value_key(fact.values[node]), fact.values[node])
    return tuple(found.values())


def _settings_apart(compared: Compared, cells: Sequence[Cell], side: SideRead, base: SideRead
                    ) -> tuple[tuple[int, ...], tuple[int, ...]]:
    """(the settings the two differ in, each having one value; those varying inside one of them)."""
    mine, theirs = _side_nodes(compared, cells, side), _side_nodes(compared, cells, base)
    apart, mixed = [], []
    if not mine or not theirs:
        return (), ()
    for index, fact in enumerate(compared.graph.facts):
        first, second = {value_key(fact.values[node]) for node in mine}, {value_key(fact.values[node]) for node in theirs}
        if len(first) > 1 or len(second) > 1:
            mixed.append(index)
        elif first != second:
            apart.append(index)
    return tuple(apart), tuple(mixed)


def _differences(compared: Compared, cells: Sequence[Cell], sides: Sequence[SideRead]) -> tuple[Difference, ...]:
    nodes = [_side_nodes(compared, cells, side) for side in sides]
    made = []
    for index, fact in enumerate(compared.graph.facts):
        values = tuple(_values(fact, mine) for mine in nodes)
        having = [mine for mine in values if mine]
        if any(len(mine) > 1 for mine in having):
            kind = INSIDE
        else:
            kind = THE_SAME if len({value_key(mine[0]) for mine in having}) <= 1 else BETWEEN
        made.append(Difference(index, values, kind, _agreeing([_held(mine) for mine in values]),
                               tuple(side for side, mine in enumerate(values)
                                     if mine and not any(value.present for value in mine))))
    return tuple(made)


def _held(values: Sequence[Value]) -> tuple[str, ...] | None:
    """What a side has of a setting, to tell sides apart by: its values' keys (None: no configuration)."""
    return tuple(sorted(value_key(value) for value in values)) if values else None


def _agreeing(held: Sequence[Any]) -> tuple[tuple[int, ...], ...]:
    """The sides in groups holding the same thing, in the order met; a side holding None is in none."""
    groups: dict[Any, list[int]] = {}
    for side, mine in enumerate(held):
        if mine is not None:
            groups.setdefault(mine, []).append(side)
    return tuple(tuple(group) for group in groups.values())


def components_read(facts: Sequence[Fact], differences: Sequence[Difference]) -> tuple[ComponentRead, ...]:
    """The components the sides do not agree on, in the order their settings come: for each, its settings that
    differ, the sides in groups that agree on every one of them, and the sides that have none of them."""
    of: dict[str | None, list[Difference]] = {}
    for item in differences:
        of.setdefault(facts[item.fact].component, []).append(item)
    made = []
    for component, items in of.items():
        sides = range(len(items[0].values))
        groups = _agreeing([None if not all(item.values[side] for item in items)
                            else tuple(_held(item.values[side]) for item in items) for side in sides])
        if len(groups) > 1:
            made.append(ComponentRead(component, tuple(item.fact for item in items), groups,
                                      tuple(side for side in sides if all(side in item.lacking for item in items))))
    return tuple(made)
