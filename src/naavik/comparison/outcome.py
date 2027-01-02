"""Configurations scored by an outcome: a metric, how a run's points of it
are read, and which way is better.

`scored` gives each run's reading, each configuration's score over its
finished runs, each link's verdict, the best with those not clearly worse
than it, the path to the best, and what each setting does. `pair_verdict` is
the verdict between any two configurations, by the same rule; `cells_read`
is that rule over parts of configurations (`Cell`: a side's runs of one).

**The verdict.** Two configurations' scores differ by more than chance when
the difference is past its margin: the noise of the difference (its standard
error) times Student's 5% point. The noise comes from how far runs of one
configuration lie apart (their seeds): that spread pooled over every
configuration compared (`SeedSpread`), so a pair with one run a side is
judged by what the others' seeds show; a side whose own runs lie wider apart
than that counts by its own. Over equal configurations about one verdict in
twenty says "better", whatever the number of runs. With no configuration run
twice nothing is known of the noise, and the verdict only says whose mean is
ahead (`ONE_RUN`). Runs of unequal length are compared at the step all of
them reached.

A verdict carries what else may explain a difference (`Verdict.cautions`):
the code differs, a step is not the same amount of data, runs failed or
stopped on a side, the noise is borrowed from other configurations.

**What a setting does** (`SettingEffect`): over the pairs of configurations
that differ in it alone, in how many each of its values is ahead, in how many
of those past the noise, and by how much at the median."""

from __future__ import annotations

import json
import math
import re
import statistics
from collections import deque
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Iterable, Mapping, Sequence

from naavik.comparison.config import value_key
from naavik.sorted_json import sorted_json

if TYPE_CHECKING:
    from naavik.comparison.structure import Configuration, ConfigurationGraph

#: How a run's points of the outcome's metric are read (`reporting`'s fields):
#: its last point, its best, the mean of its last `Outcome.last_n`.
READINGS = ("last", "best", "mean_last_n")
#: The points `mean_last_n` reads.
LAST_N = 5
#: How a run stands (`run_state`): its record says it ended well, it is
#: running, it stopped part way (interrupted, preempted or cancelled: it can
#: be resumed), it has not started, it failed.
FINISHED, RUNNING, STOPPED, QUEUED, FAILED = "finished", "running", "stopped", "queued", "failed"
#: A verdict: one side better by more than the margin; about equal (within it); no configuration compared has two
#: runs (no noise to measure, the mean ahead said); not known (a side has no finished run with the metric).
BETTER, ABOUT, ONE_RUN, UNKNOWN = "better", "about", "one_run", "unknown"
#: What else may explain a difference (`Verdict.cautions`): the runs compared are of more than one commit; the two
#: differ in a setting that changes how much data a step sees (an equal step is not equal data); a side has failed
#: or stopped runs, left out of its score; a side has one run, so its noise is what other configurations' seeds show.
CODE, DATA_PER_STEP, RUNS_LEFT_OUT, SPREAD_BORROWED = "code", "data_per_step", "runs_left_out", "spread_borrowed"
CAUTIONS = (CODE, DATA_PER_STEP, RUNS_LEFT_OUT, SPREAD_BORROWED)
#: Cautions of sides compared (`comparison.sides`): each side's best of several configurations was picked, and
#: the more were tried, the luckier the best looks; one side was trained from the other's checkpoints, so its
#: score carries the other's training.
PICKED_BEST = "picked_best"
CARRIES_EARLIER = "carries_earlier"

#: Student's two-sided 5% point by degrees of freedom, 1 to 30 (beyond: `_five_percent_point`'s series).
_T = (12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131,
      2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042)
#: The settings that change how much data a step sees, by how their name ends: a batch's size, and how many
#: processes each take one.
_DATA_PER_STEP = ("batch_size", "world_size")


def _five_percent_point(freedom: int) -> float:
    """How many standard errors a difference must pass to be past chance one time in twenty, the spread known
    from `freedom` runs past one a configuration."""
    if freedom <= len(_T):
        return _T[freedom - 1]
    z = 1.959964
    return z + (z ** 3 + z) / (4 * freedom) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * freedom ** 2)


# -- the outcome -----------------------------------------------------------------------------


@dataclass(frozen=True)
class Outcome:
    """What a run is scored by: a metric (`tag`), how its points are read
    (`READINGS`), and which way is better."""

    tag: str
    reading: str = "mean_last_n"
    higher_is_better: bool = True
    last_n: int = LAST_N

    def __post_init__(self):
        if self.reading not in READINGS:
            raise ValueError(f"a reading is one of {', '.join(READINGS)}; got {self.reading!r}")
        if isinstance(self.last_n, bool) or not isinstance(self.last_n, int) or self.last_n <= 0:
            raise ValueError(f"last_n must be a positive integer; got {self.last_n!r}")

    def read(self, points: Sequence, upto: int | None = None) -> float | None:
        """The reading of `points` (each with `step` and `value`, by step), of
        those up to step `upto` (None: all); None when it is not a finite number."""
        return self.read_at(points, upto)[0]

    def read_at(self, points: Sequence, upto: int | None = None) -> tuple[float | None, int | None]:
        """`read`'s reading and the step it is of (`read_many`)."""
        return self.read_many([points], upto)[0]

    def read_many(self, runs: Sequence[Sequence], upto: int | None = None) -> list[tuple[float | None, int | None]]:
        """Each of `runs`' readings, as a report reads it (`reporting.summary.read_runs`), and the step it is of."""
        from naavik.reporting.summary import read_runs

        kept = runs if upto is None else [[point for point in points if point.step <= upto] for points in runs]
        return read_runs(kept, self.reading, higher_is_better=self.higher_is_better, last_n=self.last_n)

    def better(self, value: float, than: float) -> bool:
        return value > than if self.higher_is_better else value < than

    def gain(self, value: float, over: float) -> float:
        """How much better `value` is than `over` (negative: worse)."""
        return value - over if self.higher_is_better else over - value


#: What a lower value of is better: words a name has anywhere in it, and those a part of it ends with (`err`,
#: `grad_norm`; not `interrupted`, `normalized_acc`).
_LOWER_ANYWHERE = ("loss", "error", "perplexity", "distance")
_LOWER_ENDING = ("err", "norm")


def higher_is_better(name: str) -> bool:
    """Whether a higher value of `name` (a metric's tag, a quantity an analysis recorded) is better, as its name
    suggests: lower for a loss, an error, a perplexity, a distance or a norm. The one guess every outcome starts
    with; who asks may say otherwise."""
    name = name.lower()
    return not (any(word in name for word in _LOWER_ANYWHERE)
                or any(part.endswith(_LOWER_ENDING) for part in re.split(r"[^a-z]+", name)))


def default_outcome(tags: Sequence[str], *, reading: str = "mean_last_n") -> Outcome | None:
    """An outcome to start with, of `tags` (the most written first): a
    validation metric (val, eval, test) when there is one, an accuracy before
    a loss; which way is better as its name suggests (`higher_is_better`). None for no tag."""
    if not tags:
        return None

    def rank(tag: str) -> tuple:
        name = tag.lower()
        held_out = any(word in name for word in ("val", "eval", "test"))
        kind = 0 if "acc" in name else 1 if "loss" in name else 2
        return (not held_out, kind)

    tag = min(tags, key=rank)
    return Outcome(tag, reading=reading, higher_is_better=higher_is_better(tag))


# -- runs and scores -------------------------------------------------------------------------


def run_state(state: str | None) -> str | None:
    """How a run stands (`FINISHED` ... `FAILED`) from its row's state
    (`services.status`); None when not known: no row, or a row whose
    state says it is not (`NOT_KNOWN_STATES`: never taken as waiting).
    One that will never run (`NEVER_RAN_STATES`) failed; it does not wait."""
    if state is None:
        return None
    if state == "done":
        return FINISHED
    if state == "running":
        return RUNNING
    from naavik.launcher.services.status import NEVER_RAN_STATES, NOT_KNOWN_STATES, STOPPED_STATES, ended_failing

    if state in NOT_KNOWN_STATES:
        return None
    if state in STOPPED_STATES:
        return STOPPED
    if ended_failing(state) or state in NEVER_RAN_STATES:
        return FAILED
    return QUEUED


@dataclass(frozen=True)
class Run:
    """One experiment's run: how it stands (`run_state`; None: not known,
    scored as finished when it has the metric) and its points of the
    outcome's metric by step (None: its data is not here)."""

    experiment: str
    state: str | None
    points: tuple | None


@dataclass(frozen=True)
class Spread:
    """Values over runs: their mean, sample standard deviation (None for one), count."""

    mean: float
    std: float | None
    n: int

    @classmethod
    def of(cls, values: Sequence[float]) -> "Spread | None":
        if not values:
            return None
        return cls(statistics.fmean(values), statistics.stdev(values) if len(values) > 1 else None, len(values))


@dataclass(frozen=True)
class SeedSpread:
    """How far runs of one configuration lie apart (their seeds), over every configuration with more than one
    finished run: their variances pooled, each weighed by its runs past one."""

    std: float
    #: The runs past one a configuration it is known from: the more, the surer.
    freedom: int

    @classmethod
    def of(cls, configurations: Iterable[Sequence[float]]) -> "SeedSpread | None":
        """Of each configuration's runs' values; None when none has two."""
        total, freedom = 0.0, 0
        for values in configurations:
            if len(values) > 1:
                total += (len(values) - 1) * statistics.variance(values)
                freedom += len(values) - 1
        return cls(math.sqrt(total / freedom), freedom) if freedom else None


@dataclass(frozen=True)
class RunScore:
    experiment: str
    state: str | None
    #: Its reading (to where it got); None: no point of the metric, or its data is not here.
    value: float | None
    #: Its last point's step.
    last_step: int | None
    #: The step its reading is of (`Outcome.read_at`): its best point's when read by the best, else its last's;
    #: scored by an analysis, the iteration of the checkpoint whose value it is. None: no reading.
    value_step: int | None = None


@dataclass(frozen=True)
class ConfigurationScore:
    """A configuration's score: over its finished runs (None: none with the
    metric); its running and stopped runs so far, apart; how many failed,
    and how many are not read (not here)."""

    score: Spread | None
    so_far: Spread | None
    failed: int
    unread: int


@dataclass(frozen=True)
class Verdict:
    """Two configurations' (a link's: its ends): the difference of their scores (`b`'s
    less `a`'s, at `step`: the step both reached, None when their runs
    ended at one), its noise (the standard error of the difference, from the
    seed spread of the configurations compared; None when none has two
    runs), the margin it must pass (the noise times Student's 5% point), and
    the better one (`BETTER`: past the margin; `ONE_RUN`: by the means)."""

    verdict: str
    difference: float | None = None
    noise: float | None = None
    step: int | None = None
    better: int | None = None
    margin: float | None = None
    #: What else may explain the difference (`CAUTIONS`), in that order.
    cautions: tuple[str, ...] = ()


@dataclass(frozen=True)
class ValueEffect:
    """One value of a setting, over the pairs it is in that have a score on both sides."""

    #: The value as its configurations have it (the session file's: its starting point, `ConfigurationGraph.starts`).
    value: Any
    #: The configurations in the pairs that have it.
    configurations: tuple[int, ...]
    #: Those pairs, and in how many its side's mean is ahead; of those, in how many past the noise (`BETTER`).
    of: int
    wins: int
    clear: int
    #: Over those pairs, the median of how much better its side is than the other (negative: worse); None: no pair.
    gain: float | None


@dataclass(frozen=True)
class SettingEffect:
    """What one setting does: the configurations that differ in it alone, paired (the links one step long), and
    each of its values over those pairs."""

    #: The setting (`ConfigurationGraph.facts`, by index); None: the session file as written.
    fact: int | None
    #: The pairs (`ConfigurationGraph.links`, by index).
    pairs: tuple[int, ...]
    #: Its values in the pairs, in order: numbers by size, then the rest as written.
    values: tuple[ValueEffect, ...]
    #: Of `values`, the one ahead in most of its pairs (ties: in the larger share of them, then by the larger
    #: gain); None: none is ahead in any (no pair has a score on both sides).
    winner: int | None


@dataclass(frozen=True)
class Scored:
    """`scored`'s answer: the outcome, each run's reading (in
    `ConfigurationGraph.experiments`' order), each configuration's score, each
    link's verdict, the best configuration and the path to it."""

    outcome: Outcome
    runs: tuple[RunScore, ...]
    nodes: tuple[ConfigurationScore, ...]
    links: tuple[Verdict, ...]
    #: The best score with a finished run (ties: more runs, then the first).
    best: int | None
    #: Configurations from a starting point to the best, and the links between them; empty: none.
    path: tuple[int, ...] = ()
    path_links: tuple[int, ...] = ()
    #: Every step of the path is better: past the noise where it is known (else it is the shortest anyway, with
    #: its steps that are worse or within the noise).
    path_improves: bool = True
    #: Every configuration on the path has a score (else none such joins the best: the shortest through any).
    path_scored: bool = True
    #: What to know of the path, when there is a best: why there is none, or that it passes unscored configurations.
    path_note: str | None = None
    #: The configurations with a finished run's score, the best first (by the same rule as `best`).
    ranking: tuple[int, ...] = ()
    #: Those the best is not clearly better than (its verdict against each is not `BETTER` for it), in
    #: `ranking`'s order: with them, the best is the best by its mean only.
    rivals: tuple[int, ...] = ()
    #: The seed spread the verdicts' noise comes from, at the runs' ends (None: no configuration has two runs).
    spread: SeedSpread | None = None
    #: What each setting does, in `ConfigurationGraph.facts`' order, the session file first.
    effects: tuple[SettingEffect, ...] = ()


def scored(graph: "ConfigurationGraph", runs: Mapping[str, Run], outcome: Outcome) -> Scored:
    """`graph` scored by `outcome` over `runs` (by experiment; one not given: not read)."""
    read = Reading(graph, runs, outcome)
    by_experiment = read.ends
    nodes = []
    for node in graph.nodes:
        mine = [by_experiment[experiment] for experiment in node.experiments]
        nodes.append(ConfigurationScore(
            score=configuration_score(node, by_experiment),
            so_far=Spread.of([run.value for run in mine if run.state in (RUNNING, STOPPED) and run.value is not None]),
            failed=sum(run.state == FAILED for run in mine),
            unread=sum(experiment not in runs or runs[experiment].points is None for experiment in node.experiments)))

    links = tuple(read.verdict(link.a, link.b) for link in graph.links)
    ranking = ranked([node.score for node in nodes], outcome)
    best = ranking[0] if ranking else None
    made = Scored(outcome, tuple(by_experiment[experiment] for experiment in graph.experiments), tuple(nodes), links,
                  best, ranking=ranking, spread=read.spread(None), effects=setting_effects(graph, links, outcome))
    if best is None:
        return made
    rivals = tuple(other for other in ranking[1:] if not _clearly(read.verdict(best, other), best))
    return _with_path(replace(made, rivals=rivals), graph)


def run_scores(graph: "ConfigurationGraph", runs: Mapping[str, Run], outcome: Outcome) -> dict[str, RunScore]:
    """Each of `graph`'s experiments' reading of `outcome` (`runs` by experiment; one not given: not read)."""
    given = [runs.get(experiment) for experiment in graph.experiments]
    points = [() if run is None or run.points is None else run.points for run in given]
    return {experiment: RunScore(experiment, None if run is None else run.state, value, of[-1].step if of else None, step)
            for experiment, run, of, (value, step) in zip(graph.experiments, given, points, outcome.read_many(points))}


def configuration_score(node: "Configuration", runs: Mapping[str, RunScore]) -> Spread | None:
    """A configuration's score: over those of its runs (one not in `runs`: left out) that finished with the metric."""
    return Spread.of([runs[experiment].value for experiment in _finished(node, runs)])


def _finished(node: "Configuration", runs: Mapping[str, RunScore]) -> list[str]:
    """Those of a configuration's experiments whose run (one not in `runs`: left out) finished with the metric."""
    return _finished_of(node.experiments, runs)


def _finished_of(experiments: Sequence[str], runs: Mapping[str, RunScore]) -> list[str]:
    """Those of `experiments` whose run (one not in `runs`: left out) finished with the metric."""
    return [experiment for experiment in experiments
            if experiment in runs and runs[experiment].state in (FINISHED, None) and runs[experiment].value is not None]


def ranked(scores: Sequence[Spread | None], outcome: Outcome) -> tuple[int, ...]:
    """The places of `scores` (None: none, left out), the best first (ties: more runs, then the first)."""
    sign = -1 if outcome.higher_is_better else 1
    return tuple(sorted((index for index, score in enumerate(scores) if score is not None),
                        key=lambda index: (sign * scores[index].mean, -scores[index].n, index)))


@dataclass(frozen=True)
class BestSoFar:
    """The best configuration by what some launches found, its score's mean, and by how much that is better than
    the best before (None: no better, or none before)."""

    configuration: int
    value: float
    gain: float | None


def best_so_far(graph: "ConfigurationGraph", outcome: Outcome,
                after: Iterable[Mapping[str, RunScore]]) -> tuple[BestSoFar | None, ...]:
    """The best after each launch, by the rule of `Scored.best`: `after`, each launch's and those before it's
    readings by experiment. None: none scored yet."""
    made: list[BestSoFar | None] = []
    before: float | None = None
    for runs in after:
        scores = [configuration_score(node, runs) for node in graph.nodes]
        first = next(iter(ranked(scores, outcome)), None)
        if first is None:
            made.append(None)
            continue
        value = scores[first].mean
        gain = abs(value - before) if before is not None and outcome.better(value, before) else None
        made.append(BestSoFar(first, value, gain))
        before = value
    return tuple(made)


# -- the verdict -----------------------------------------------------------------------------


def pair_verdict(graph: "ConfigurationGraph", runs: Mapping[str, Run], outcome: Outcome, a: int, b: int,
                 readings: Mapping[str, RunScore] | None = None) -> Verdict:
    """The verdict between any two configurations of `graph`, linked or not (a link's is this): `b`'s less `a`'s,
    over their finished runs with the metric, at the step all of them reached; its noise from the seed spread of
    all of `graph`'s configurations (see the module). `readings`: the runs' (`run_scores`; None: read here)."""
    return Reading(graph, runs, outcome, readings).verdict(a, b)


@dataclass(frozen=True)
class Cell:
    """Some of one configuration's experiments, compared as a configuration is: a side's runs of it
    (`cells_read`). The same configuration run on two sides is two cells."""

    #: Its configuration (`ConfigurationGraph.nodes`, by index).
    node: int
    experiments: tuple[str, ...]


def cells_read(graph: "ConfigurationGraph", runs: Mapping[str, Run], outcome: Outcome, cells: Sequence[Cell],
               readings: Mapping[str, RunScore] | None = None) -> "Reading":
    """`cells` read by `outcome`: each one's score (`Reading.score`) and the verdict between any two
    (`Reading.verdict`, by cell index), by `pair_verdict`'s rule; the noise from the seed spread of the cells
    (runs of one configuration on two sides are not each other's seeds). `readings`: as `pair_verdict`'s."""
    return Reading(graph, runs, outcome, readings, cells)


def _clearly(verdict: Verdict, node: int) -> bool:
    """Whether `verdict` says `node` is the better past the noise."""
    return verdict.verdict == BETTER and verdict.better == node


class Reading:
    """A graph's runs read by an outcome: each at its end (`ends`), and those finished up to any step all of a
    pair reached, with the seed spread there; each step read once. What is compared (`cells`) is each
    configuration with all its experiments, or the cells given (`cells_read`)."""

    def __init__(self, graph: "ConfigurationGraph", runs: Mapping[str, Run], outcome: Outcome,
                 ends: Mapping[str, RunScore] | None = None, cells: Sequence[Cell] | None = None):
        self.graph, self.runs, self.outcome = graph, runs, outcome
        self.ends = run_scores(graph, runs, outcome) if ends is None else ends
        self.cells: tuple[Cell, ...] = (tuple(Cell(index, node.experiments) for index, node in enumerate(graph.nodes))
                                        if cells is None else tuple(cells))
        #: Each cell's experiments whose run finished with the metric.
        self.finished = [_finished_of(cell.experiments, self.ends) for cell in self.cells]
        self._values: dict[int | None, dict[str, float | None]] = {
            None: {experiment: self.ends[experiment].value for side in self.finished for experiment in side}}
        self._spreads: dict[int | None, SeedSpread | None] = {}
        self._commit = dict(zip(graph.experiments, graph.commits))

    def values(self, step: int | None) -> dict[str, float | None]:
        """Each finished run's reading of its points up to `step` (None: all of them)."""
        if step not in self._values:
            every = [experiment for side in self.finished for experiment in side]
            found = self.outcome.read_many([self.runs[experiment].points for experiment in every], step)
            self._values[step] = {experiment: value for experiment, (value, _) in zip(every, found)}
        return self._values[step]

    def score(self, cell: int) -> Spread | None:
        """A cell's score: over its runs that finished with the metric, each read at its end."""
        return Spread.of([self.ends[experiment].value for experiment in self.finished[cell]])

    def spread(self, step: int | None) -> SeedSpread | None:
        """The seed spread of the cells, their runs read up to `step`."""
        if step not in self._spreads:
            values = self.values(step)
            self._spreads[step] = SeedSpread.of(
                [[values[experiment] for experiment in side if values[experiment] is not None] for side in self.finished])
        return self._spreads[step]

    def verdict(self, a: int, b: int, *, upto: int | None = None) -> Verdict:
        """The verdict between the cells `a` and `b` (see the module). `upto`: read no further than this step
        (who was ahead then); None: at the step all their runs reached."""
        sides = [self.finished[a], self.finished[b]]
        if not all(sides):
            return Verdict(UNKNOWN)
        ends = {self.runs[experiment].points[-1].step for side in sides for experiment in side}
        step = min(ends) if len(ends) > 1 else None
        if upto is not None and upto < min(ends):
            step = upto
        values = self.values(step)
        left, right = ([values[experiment] for experiment in side if values[experiment] is not None] for side in sides)
        if not left or not right:
            return Verdict(UNKNOWN, step=step)
        first, second = Spread.of(left), Spread.of(right)
        difference = second.mean - first.mean
        better = None if difference == 0 else (b if self.outcome.better(second.mean, first.mean) else a)
        spread = self.spread(step)
        cautions = self._cautions(a, b, sides, borrowed=spread is not None and 1 in (first.n, second.n))
        if spread is None:
            return Verdict(ONE_RUN, difference, None, step, better, cautions=cautions)
        # The spread of all, or a side's own where its runs lie wider apart.
        noise = math.sqrt(sum(max(spread.std, side.std or 0.0) ** 2 / side.n for side in (first, second)))
        margin = _five_percent_point(spread.freedom) * noise
        if difference != 0 and abs(difference) > margin:
            return Verdict(BETTER, difference, noise, step, better, margin, cautions)
        return Verdict(ABOUT, difference, noise, step, None, margin, cautions)

    def _cautions(self, a: int, b: int, sides: Sequence[Sequence[str]], *, borrowed: bool) -> tuple[str, ...]:
        graph = self.graph
        commits = {self._commit.get(experiment) for side in sides for experiment in side} - {None}
        states = [self.ends[experiment].state for cell in (a, b) for experiment in self.cells[cell].experiments
                  if experiment in self.ends]
        first, second = self.cells[a].node, self.cells[b].node
        found = {
            CODE: len(commits) > 1,
            DATA_PER_STEP: any(fact.path and str(fact.path[-1]).endswith(_DATA_PER_STEP)
                               and value_key(fact.values[first]) != value_key(fact.values[second])
                               for fact in graph.facts),
            RUNS_LEFT_OUT: any(state in (FAILED, STOPPED) for state in states),
            SPREAD_BORROWED: borrowed,
        }
        return tuple(caution for caution in CAUTIONS if found[caution])


# -- what a setting does ---------------------------------------------------------------------


def setting_effects(graph: "ConfigurationGraph", verdicts: Sequence[Verdict], outcome: Outcome
                    ) -> tuple[SettingEffect, ...]:
    """What each setting does (and the session file, where two configurations differ in it alone): `verdicts`,
    each of `graph.links`' (`scored`'s). A setting no two configurations differ in alone has none. Of what ran:
    a session file as written that no experiment ran did nothing to compare, and may leave a value to be asked
    at launch, which is no value that was tried."""
    pairs: dict[int | None, list[int]] = {}
    for index, link in enumerate(graph.links):
        if link.steps == 1 and graph.nodes[link.a].experiments and graph.nodes[link.b].experiments:
            pairs.setdefault(None if link.file else link.settings[0], []).append(index)

    def value_of(fact: int | None, node: int) -> tuple[str, Any]:
        if fact is None:
            return json.dumps(graph.nodes[node].start), graph.nodes[node].start
        value = graph.facts[fact].values[node]
        return value_key(value), value.value if value.present else None

    made = []
    for fact in sorted(pairs, key=lambda fact: -1 if fact is None else fact):
        values: dict[str, Any] = {}
        having: dict[str, dict[int, None]] = {}
        gains: dict[str, list[float]] = {}
        clear: dict[str, int] = {}
        for index in pairs[fact]:
            link, verdict = graph.links[index], verdicts[index]
            for node, sign in ((link.a, -1), (link.b, 1)):
                key, value = value_of(fact, node)
                values.setdefault(key, value)
                having.setdefault(key, {})[node] = None
                if verdict.difference is None:
                    continue
                gains.setdefault(key, []).append(sign * outcome.gain(verdict.difference, 0.0))
                clear[key] = clear.get(key, 0) + _clearly(verdict, node)
        ordered = sorted(values, key=lambda key: _in_order(values[key]))
        effects = tuple(ValueEffect(values[key], tuple(having[key]), len(gains.get(key, ())),
                                    sum(gain > 0 for gain in gains.get(key, ())), clear.get(key, 0),
                                    statistics.median(gains[key]) if gains.get(key) else None)
                        for key in ordered)
        ahead = [index for index, effect in enumerate(effects) if effect.wins > 0]
        winner = max(ahead, key=lambda index: (effects[index].wins, effects[index].wins / effects[index].of,
                                                effects[index].gain, -index), default=None)
        made.append(SettingEffect(fact, tuple(pairs[fact]), effects, winner))
    return tuple(made)


def _in_order(value: Any) -> tuple:
    """A value's place among a setting's: numbers by size, then the rest as written, a number within a text by
    its size (`lr2` before `lr10`)."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return (0, value, ())
    text = value if isinstance(value, str) else sorted_json(value, default=repr)
    return (1, 0, tuple((0, int(part), "") if part.isdigit() else (1, 0, part.lower())
                        for part in re.split(r"(\d+)", text) if part))


# -- the path to the best --------------------------------------------------------------------


def _with_path(made: Scored, graph: "ConfigurationGraph") -> Scored:
    """`made` with the path to its best: the fewest links from a starting point, each step better (past the noise
    where it is known: the link's verdict says the next is the better); of those the one whose smallest gain is
    largest; when no such path, the shortest anyway; when no scored configurations join the best to a starting
    point, the fewest links through any, said to pass unscored ones."""
    best = made.best
    starts = {start.node for start in graph.starts}
    if best in starts:
        return replace(made, path=(best,))
    neighbours: dict[int, list[tuple[int, int]]] = {}
    for index, link in enumerate(graph.links):
        neighbours.setdefault(link.a, []).append((link.b, index))
        neighbours.setdefault(link.b, []).append((link.a, index))

    def through(node: int) -> bool:
        return node == best or made.nodes[node].score is not None

    distance = {best: 0}
    queue = deque([best])
    while queue:
        node = queue.popleft()
        for other, _ in neighbours.get(node, ()):
            if other not in distance and (through(other) or other in starts):
                distance[other] = distance[node] + 1
                if through(other):
                    queue.append(other)
    reached = [start for start in sorted(starts) if start in distance]
    if not reached:
        return _through_any(made, best, starts, neighbours)
    shortest = min(distance[start] for start in reached)
    sign = 1 if made.outcome.higher_is_better else -1

    def gain(node: int, other: int, link: int) -> float | None:
        verdict = made.links[link]
        if verdict.difference is None:
            return None
        return sign * verdict.difference * (1 if graph.links[link].b == other else -1)

    def walk(improving: bool):
        """For each node, the largest smallest gain on to the best along shortest links, and the next step."""
        value: dict[int, float] = {best: math.inf}
        step: dict[int, tuple[int, int]] = {}
        for node in sorted(distance, key=distance.get):
            if node == best:
                continue
            for other, link in neighbours.get(node, ()):
                if distance.get(other) != distance[node] - 1 or other not in value:
                    continue
                made_gain = gain(node, other, link)
                if made_gain is None:
                    # A starting point no experiment ran has no score to be better than.
                    if node not in starts:
                        continue
                    made_gain = math.inf
                elif improving and not (made.links[link].verdict in (BETTER, ONE_RUN)
                                        and made.links[link].better == other):
                    continue
                candidate = min(made_gain, value[other])
                if node not in value or candidate > value[node]:
                    value[node], step[node] = candidate, (other, link)
        return value, step

    for improving in (True, False):
        value, step = walk(improving)
        ends = [start for start in reached if distance[start] == shortest and start in value]
        if ends:
            node = max(ends, key=lambda start: (value[start], -start))
            path, path_links = [node], []
            while node != best:
                node, link = step[node]
                path.append(node)
                path_links.append(link)
            return replace(made, path=tuple(path), path_links=tuple(path_links), path_improves=improving)
    return _through_any(made, best, starts, neighbours)


def _through_any(made: Scored, best: int, starts: set[int], neighbours: dict[int, list[tuple[int, int]]]) -> Scored:
    """`made` with the shortest path to its best through any configurations, scored or not (none of scored ones
    joins it): of the shortest, the one through the fewest with no score, then from the first starting point."""
    distance = {best: 0}
    queue = deque([best])
    while queue:
        node = queue.popleft()
        for other, _ in neighbours.get(node, ()):
            if other not in distance:
                distance[other] = distance[node] + 1
                queue.append(other)
    reached = [start for start in sorted(starts) if start in distance]
    if not reached:
        return replace(made, path_note="no chain of links joins a starting point to the best")
    # How many with no score lie between each configuration and the best, along the fewest links, and the next step.
    unscored: dict[int, int] = {best: 0}
    step: dict[int, tuple[int, int]] = {}
    for node in sorted(distance, key=distance.get):
        if node == best:
            continue
        for other, link in neighbours.get(node, ()):
            if distance.get(other) != distance[node] - 1:
                continue
            count = unscored[other] + (other != best and made.nodes[other].score is None)
            if node not in unscored or count < unscored[node]:
                unscored[node], step[node] = count, (other, link)
    shortest = min(distance[start] for start in reached)
    node = min((start for start in reached if distance[start] == shortest), key=lambda start: (unscored[start], start))
    path, path_links = [node], []
    while node != best:
        node, link = step[node]
        path.append(node)
        path_links.append(link)
    return replace(made, path=tuple(path), path_links=tuple(path_links), path_improves=False, path_scored=False,
                   path_note="through configurations with no score yet")
