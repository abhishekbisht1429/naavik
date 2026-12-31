"""Launches at once (`comparison.overview`: a mission file's, or those of the
experiments compared): their configurations across launches, placed by the
settings each changed from its session file as written and linked to those
it differs from least, each scored by an outcome over its runs (local or
fetched copies). Read-only, nothing live."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Sequence

from fastapi import APIRouter, Depends, Query, Request

from naavik.bridge.api.errors import ApiError
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.comparisons import ComparedValueView, OriginView
from naavik.comparison.checkpoint_paths import checkpoint_of
from naavik.bridge.api.v1.routing import Reading, Reported, domain_route

router = APIRouter(tags=["missions"])



class CheckpointSourceView(ApiModel):
    """The checkpoint a value is the path of (`comparison.checkpoint_paths.CheckpointSource`): its launch, its
    experiment, the iteration (null: its folder is named by when it was saved) and its folder's name."""

    launch: str
    experiment: str
    iteration: int | None
    checkpoint: str


class OverviewValueView(ComparedValueView):
    """A configuration's value of a setting (`ComparedValueView`), and the checkpoint it is the path of (null: it
    is not one's, as far as the launches known here tell)."""

    source: CheckpointSourceView | None = None

class OverviewOutcomeView(ApiModel):
    """What runs are scored by: a metric, how its points are read (`last`,
    `best`, `mean_last_n`: the mean of its last `last_n`), which way is better.
    Of an analysis mission: a quantity its analyses recorded (read as
    `MissionOverviewView.outcome_field` of `outcome_part`), a run's points
    its checkpoints analysed (`last`: the latest, `best`)."""

    tag: str
    reading: str
    higher_is_better: bool
    last_n: int


class SpreadView(ApiModel):
    """Values over runs: their mean, sample standard deviation (null for one), how many."""

    mean: float
    std: float | None
    n: int


class BestSoFarView(ApiModel):
    """The best configuration by a launch's runs and those before it (by the rule of `MissionOverviewView.best`),
    its score's mean, and how much better than the best before it (null: no better, or none before)."""

    configuration: int
    value: float
    gain: float | None


class OverviewLaunchView(ApiModel):
    """A launch of the mission (the first launched first): when, its commit
    and file version, how it stands as last observed, whether its runs are
    read here (else fetch it), its experiments and the settings they differ in."""

    launch: str
    #: Its number among its file's launches (1 the first launched), whichever are asked; of launches of more
    #: than one file (`target`s), among those compared; null: not known.
    number: int | None = None
    #: The file it was launched from, from its repository's root (null: its receipt records none).
    file: str | None = None
    created: datetime | None
    commit: str | None
    #: Its commit differs from the launch before it's.
    commit_changed: bool
    mission_file_version: str | None
    #: That version's number among those launched, 1 the first (null: not known).
    version_number: int | None = None
    state: str | None
    experiment_states: dict[str, int] | None
    host: str | None
    here: bool
    experiments: list[str]
    #: Indices into `facts`.
    varied: list[int]
    problems: list[str]
    #: Null: no configuration scored yet by then.
    best_so_far: BestSoFarView | None = None


class OverviewSourceView(ApiModel):
    """The training experiment an analysis read: its launch, its name, the checkpoint's iteration."""

    experiment: str
    launch: str
    name: str
    iteration: int


class StartedFromView(ApiModel):
    """A checkpoint an experiment was given: the setting that names it (`at`, its address), its path as the session
    has it, and the run that saved it: its experiment (its graph id), launch and name; its iteration (null: not
    known)."""

    at: str
    path: str
    experiment: str
    launch: str
    name: str
    iteration: int | None


class OverviewExperimentView(ApiModel):
    """An experiment placed: its configuration, seed, how its run stands
    (`finished`, `running`, `stopped`, `queued`, `failed`; null: not known)
    and its reading of the outcome (null: none, or not read here)."""

    experiment: str
    launch: str
    name: str
    configuration: int
    seed: Any
    #: How it stands: finished, running, stopped, queued or failed.
    state: str | None
    #: Its state as its launch's status says it (`timeout`, `cancelled`).
    status: str | None = None
    value: float | None
    last_step: int | None
    #: The step `value` was read at: its last point's (`last`; `mean_last_n`: the last of the points it is among), its
    #: best point's (`best`); scored by an analysis (and an analysis experiment's), the iteration of the checkpoint
    #: whose value it is. Null: no value.
    value_step: int | None = None
    #: Of an analysis experiment: the training experiment whose checkpoint it analysed (null: not known here).
    source: OverviewSourceView | None = None
    #: The checkpoints of runs known here it was given, in its session's order: those it started from (a training
    #: may import from several), or the one it analyses. Empty: none, or of no launch known here.
    started_from: list[StartedFromView] = []


class OverviewFactView(ApiModel):
    """A setting whose value differs between configurations or starting
    points, each configuration's value (`configurations`' order); `common`:
    every session file writes the same value (a recipe changed it)."""

    component: str | None
    path: list[str]
    address: str
    common: bool
    values: list[OverviewValueView]
    #: A setting of the training the analyses read (an analysis mission's), not of their own.
    source: bool = False


class SharedFactView(ApiModel):
    """A setting every configuration and session file shares, and its value."""

    component: str | None
    path: list[str]
    address: str
    value: Any
    present: bool
    default: bool
    origin: OriginView | None
    source: bool = False


class OverviewStartView(ApiModel):
    """A starting point: a session file as written at a commit (one per
    version of it: `version`, from 1); its configuration; each of `facts`'
    values as the file writes it."""

    session_file: str
    commit: str | None
    version: int
    configuration: int
    written: list[ComparedValueView]
    #: Of an analysis mission: the training's session file the analyses read, and its version.
    source_file: str | None = None
    source_version: int | None = None


class OverviewAnalysedPointView(ApiModel):
    """A configuration's value at a checkpoint (its training iteration), over its training and analysis seeds."""

    iteration: int
    value: SpreadView


class OverviewConfigurationView(ApiModel):
    """A configuration: experiments equal in every setting but the seed,
    from every launch (none: a starting point no experiment ran); its
    starting point and level (1 and how many settings it changed from it:
    `changes`, indices into `facts`), the one it grew from (`parent`), and
    its score: over its finished runs, its running ones so far, how many
    failed, how many are not read here."""

    experiments: list[str]
    launches: list[str]
    start: int
    level: int
    changes: list[int]
    parent: int | None
    score: SpreadView | None
    so_far: SpreadView | None
    failed: int
    unread: int
    #: Its place by its score among those with one, 1 the best (ties: more runs, then the first); null: no score.
    rank: int | None = None
    #: What a link names it by: the same while launches are added (`comparison.overview.configuration_keys`).
    key: str = ""
    #: The commits its experiments ran, each once: more than one, and the same settings ran on code that may differ.
    commits: list[str] = []
    #: Of an analysis mission: its values along the checkpoints analysed, over its training runs.
    along: list[OverviewAnalysedPointView] = []


class VerdictView(ApiModel):
    """Two configurations' verdict (`comparison.outcome.Verdict`), linked or not: `better` (the difference is past
    its `margin`), `about` (within it), `one_run` (no configuration compared has two runs, so no noise is known:
    the mean ahead), `unknown`; the difference (the second's less the first's, at `step`: the step both reached,
    null when their runs ended at one), its noise (the standard error of the difference, from the seed spread of
    the configurations compared), the margin (the noise times Student's 5% point) and the better one."""

    verdict: str
    difference: float | None
    noise: float | None
    step: int | None
    better: int | None
    margin: float | None = None
    #: What else may explain the difference: `code` (the runs compared are of more than one commit),
    #: `data_per_step` (the two differ in a batch's size or the processes: an equal step is not equal data),
    #: `runs_left_out` (a side has failed or stopped runs, not in its score), `spread_borrowed` (a side has one
    #: run: its noise is what other configurations' seeds show). Of sides compared also `picked_best` (each side's
    #: best of several was picked) and `carries_earlier` (one side was trained from the other's checkpoints).
    cautions: list[str] = []

    @classmethod
    def of(cls, verdict) -> dict:
        """`verdict`'s fields (None: not known), for a view that has them."""
        from naavik.comparison.outcome import UNKNOWN, Verdict

        return VerdictView.model_validate(Verdict(UNKNOWN) if verdict is None else verdict,
                                          from_attributes=True).model_dump()


class SeedSpreadView(ApiModel):
    """How far runs of one configuration lie apart (`comparison.outcome.SeedSpread`): the verdicts' noise comes
    from it. `freedom`: the runs past one a configuration it is known from."""

    std: float
    freedom: int


class ValueEffectView(ApiModel):
    """One value of a setting over the pairs it is in that have a score on both sides: in how many (`of`) its
    side's mean is ahead (`wins`), in how many of those past the noise (`clear`), and the median of how much
    better its side is (`gain`; negative: worse)."""

    #: The value (the session file's: its starting point, an index into `starts`).
    value: Any
    #: The configurations in the pairs that have it.
    configurations: list[int]
    of: int
    wins: int
    clear: int
    gain: float | None


class SettingEffectView(ApiModel):
    """What one setting does (`comparison.outcome.SettingEffect`): the configurations that differ in it alone,
    paired, and each of its values over those pairs."""

    #: The setting (an index into `facts`); null: the session file.
    fact: int | None
    #: The pairs (indices into `links`).
    pairs: list[int]
    #: Its values in order: numbers by size, then the rest as written.
    values: list[ValueEffectView]
    #: Of `values`, the one ahead in most of its pairs (null: none is ahead in any).
    winner: int | None


class OverviewLinkView(VerdictView):
    """Two configurations (`a` < `b`), one among those the other differs
    from least: the settings apart (`settings`) and the session files' own
    (`file`, one step however many); `kind` `setting`, `file` or `several`.
    And its verdict, from `a` to `b`."""

    a: int
    b: int
    settings: list[int]
    file: list[int]
    steps: int
    kind: str


class OverviewAnalysisVersionView(ApiModel):
    """A version of an analysis mission's analyses: the settings it fixes, and those that differ from the one before."""

    settings: dict[str, Any]
    differs: list[str]


class OverviewAnalysisMissionView(ApiModel):
    """A mission file whose launches analysed these launches' checkpoints: its launches (the first first), those
    read here (the rest: fetch them), the launches each read, the quantity `analysed` shows of it."""

    file: str | None
    launches: list[str]
    here: list[str]
    reads: dict[str, list[str]]
    quantity: str | None
    problems: list[str]
    #: The versions of its analyses, in the order first met (none when it has one): what each fixes (its code,
    #: config file and the leaves it has or lacks) and which of those differ from the version before.
    versions: list[OverviewAnalysisVersionView] = []
    #: The analysis session files its analyses of `quantity` ran (none: not known): what a results page is of.
    files: list[str] = []
    #: Each of `launches`' number among its file's launches (null: not known).
    numbers: list[int | None] = []


class OverviewAnalysisEntryView(ApiModel):
    """What may be asked of an analysis mission file: a quantity it recorded with one combination of its own
    settings (by name, its own seed left out), and how many configurations were analysed with it."""

    file: str | None
    quantity: str
    #: `scalar`, `family`, `tensor` or `summary`; its entries (a family's keys, a tensor's labels).
    kind: str
    entries: list[str]
    #: `sample` or `progress`, and the fields it may be read as by name.
    role: str
    fields: list[str]
    #: How it is combined over an analysis's batches: what it is read as when no field is asked; None: nothing
    #: says one, and no configuration is scored by it.
    combine: str | None = None
    settings: dict[str, Any]
    configurations: int
    #: Whether a higher value is better, as its quantity's name suggests: what an outcome of it starts with.
    higher_is_better: bool = True
    #: Those of its settings that name it among its mission's entries (what varies within a version; the rest are
    #: its version's), and its version (an index into its mission's `versions`; null: it has one).
    named: dict[str, Any] = {}
    version: int | None = None


class OverviewAnalysedView(ApiModel):
    """A configuration as an analysis entry (`analysis_entries`, of the quantity its mission shows) found it
    along training, and the analysis experiments that did."""

    configuration: int
    entry: int
    points: list[OverviewAnalysedPointView]
    analyses: list[str]
    launches: list[str]
    #: Its score by the entry, as an outcome of it scores a configuration (each training run at its latest checkpoint
    #: analysed or its best, as `analysis` asks, else the latest; then over the runs), and its place by it, 1 the best.
    score: SpreadView | None = None
    rank: int | None = None
    #: The checkpoint `score` is read at (null: not one for all its runs).
    iteration: int | None = None


class OverviewAnalysisOutcomeView(ApiModel):
    """The outcome from analyses the configurations are scored by: an entry (`analysis_entries`), read as
    `field` (null: by its combine strategy) of its `part` (a family's key, a tensor's label; null: their mean), at each
    configuration's latest checkpoint analysed or its best."""

    entry: int
    file: str | None
    quantity: str
    settings: dict[str, Any]
    part: str | None
    field: str | None
    checkpoint: str
    higher_is_better: bool


class OverviewQuantityView(ApiModel):
    """What an analysis mission's analyses recorded: a quantity, its kind (`scalar`, `family`, `tensor`,
    `summary`) and entries, its role, the fields it may be read as by name, and how it is combined over an
    analysis's batches (`combine`, what it is read as when no field is asked; null: nothing says one)."""

    name: str
    kind: str
    entries: list[str]
    role: str
    fields: list[str]
    combine: str | None = None


class OverviewTrainedView(ApiModel):
    """A training launch an analysis mission read: the file it was launched from, its number among that file's."""

    launch: str
    file: str | None
    number: int


class OverviewComponentView(ApiModel):
    """A component instance of the configurations (`structure.ConfigurationGraph.components`): its name, the
    registered component it is, and which configurations have it (by `configurations`)."""

    name: str
    component: str
    present: list[bool]


class MissionOverviewView(Reported):
    """Launches at once (`comparison.overview.mission_overview`): a mission file's, or those of the experiments
    `targets` name."""

    #: The mission file asked of (null: `targets` were).
    file: str | None
    #: What was asked to be compared in place of a file's launches (none: `file` was).
    targets: list[str] = []
    launches: list[OverviewLaunchView]
    experiments: list[OverviewExperimentView]
    facts: list[OverviewFactView]
    shared: list[SharedFactView]
    #: What comes with a component not every configuration has (its own fact, `the X entry`, is in `facts`): its
    #: settings, equal in every configuration that has it, with their value there.
    within: list[SharedFactView] = []
    #: Every component of any configuration, in the order first met (one with no setting of its own is here alone).
    components: list[OverviewComponentView] = []
    starts: list[OverviewStartView]
    configurations: list[OverviewConfigurationView]
    links: list[OverviewLinkView]
    #: Every metric its runs read here write, the most written first (an analysis mission's: `quantities`).
    tags: list[str]
    #: Those of `tags` a lower value of is better, as their names suggest: what an outcome of one starts with.
    lower_is_better: list[str] = []
    #: Null: nothing to score by (no run read here writes a metric).
    outcome: OverviewOutcomeView | None
    #: The best configuration (null: none has a finished run with the outcome).
    best: int | None
    #: Configurations from a starting point to the best, and the links between; empty: none.
    path: list[int]
    path_links: list[int]
    #: Every step of the path is better, past the noise where it is known (else it is the shortest, with its
    #: steps that are worse or within the noise).
    path_improves: bool
    #: Every configuration on the path has a score (else the shortest through any: drawn so).
    path_scored: bool
    path_note: str | None
    #: The configurations the best is not clearly better than (its verdict against each is not `better` for it),
    #: the best of them first: with any, the best is the best by its mean only.
    rivals: list[int] = []
    #: The seed spread the verdicts' noise comes from (null: no configuration has two finished runs).
    seed_spread: SeedSpreadView | None = None
    #: What each setting does, the session file first.
    effects: list[SettingEffectView] = []
    defaults_filled: bool
    problems: list[str]
    #: The analysis missions that read these launches' checkpoints, by mission file.
    analyses: list[OverviewAnalysisMissionView]
    analysis_entries: list[OverviewAnalysisEntryView]
    analysed: list[OverviewAnalysedView]
    #: The outcome from analyses the configurations are scored by (null: the runs' own, `outcome`).
    analysis: OverviewAnalysisOutcomeView | None
    #: Each configuration's score by `outcome` (the runs' own), whatever they are scored by.
    training_scores: list[SpreadView | None]
    #: Each configuration's place by it, 1 the best (null: no score).
    training_ranks: list[int | None] = []
    #: `training`; or `analysis`: an analysis mission's, its configurations on the training configurations it read.
    kind: str = "training"
    #: Of an analysis mission: what its analyses recorded; the training launches it read.
    quantities: list[OverviewQuantityView] = []
    trained: list[OverviewTrainedView] = []
    #: Of an analysis mission: [how many of the training's configurations it read, of how many].
    training_read: tuple[int, int] | None = None
    #: Of an analysis mission: how its analyses are read, `field` (its quantity's first, else null) of `part`
    #: (a family's key, a tensor's label; null: their mean).
    outcome_field: str | None = None
    outcome_part: str | None = None

    @classmethod
    def of(cls, file: str | None, found, warnings: list[str], targets: Sequence[str] = ()) -> "MissionOverviewView":
        from naavik.comparison import parts_of
        from naavik.comparison.overview import configuration_keys, higher_is_better
        from naavik.launcher.actions.file_and_launch_graph import experiment_node

        graph, scored = found.graph, found.scored

        folders = getattr(found, "folders", {})

        def value(item) -> OverviewValueView:
            source = checkpoint_of(item.value, folders) if item.present else None
            return OverviewValueView.model_validate(item, from_attributes=True).model_copy(update={
                "source": None if source is None else CheckpointSourceView(
                    launch=source.launch, experiment=source.experiment, iteration=source.iteration,
                    checkpoint=source.checkpoint)})

        def spread(item) -> SpreadView | None:
            return None if item is None else SpreadView(mean=item.mean, std=item.std, n=item.n)

        launches, before = [], None
        for launch in found.launches:
            launches.append(OverviewLaunchView(
                launch=launch.launch, number=launch.number, file=launch.file, version_number=launch.version_number,
                created=launch.created, commit=launch.commit,
                commit_changed=before is not None and launch.commit is not None and launch.commit != before,
                mission_file_version=launch.mission_file_version, state=launch.state,
                experiment_states=launch.experiment_states, host=launch.host, here=launch.here,
                experiments=list(launch.experiments), varied=list(launch.varied), problems=list(launch.problems),
                best_so_far=None if launch.best_so_far is None else
                BestSoFarView.model_validate(launch.best_so_far, from_attributes=True)))
            before = launch.commit if launch.commit is not None else before
        experiments = []
        for index, experiment in enumerate(graph.experiments):
            launch, name = parts_of(experiment)
            run = scored.runs[index] if scored is not None else None
            reading, last_step, value_step = (None, None, None) if run is None else (run.value, run.last_step, run.value_step)
            if found.kind == "analysis":
                reading, last_step = found.experiment_values.get(experiment, (None, None))
                value_step = None if reading is None else last_step       # its own checkpoint's
            source = found.sources.get(experiment)
            experiments.append(OverviewExperimentView(
                experiment=experiment, launch=launch, name=name, configuration=graph.node_of(experiment),
                seed=graph.seeds[index], state=found.states.get(experiment), status=found.statuses.get(experiment), value=reading, last_step=last_step,
                value_step=value_step,
                source=None if source is None else OverviewSourceView(
                    experiment=source[0], launch=parts_of(source[0])[0], name=parts_of(source[0])[1],
                    iteration=source[1]),
                started_from=[StartedFromView(
                    at=item.at, path=item.path, experiment=experiment_node(item.source.launch, item.source.experiment),
                    launch=item.source.launch, name=item.source.experiment, iteration=item.source.iteration)
                    for item in found.started_from.get(experiment, ())]))
        configurations = []
        ranks = _places(scored)
        keys = configuration_keys(graph)
        for index, node in enumerate(graph.nodes):
            score = scored.nodes[index] if scored is not None else None
            configurations.append(OverviewConfigurationView(
                experiments=list(node.experiments),
                launches=list(dict.fromkeys(parts_of(experiment)[0] for experiment in node.experiments)),
                start=node.start, level=node.level, changes=list(node.changes), parent=node.parent,
                score=None if score is None else spread(score.score),
                so_far=None if score is None else spread(score.so_far),
                failed=0 if score is None else score.failed,
                unread=len(node.experiments) if score is None else score.unread,
                rank=ranks.get(index), key=keys[index], commits=list(graph.commits_of(index)),
                along=[OverviewAnalysedPointView(iteration=point.iteration, value=spread(point.value))
                       for point in (found.along[index] if found.along else ())]))
        links = []
        for index, link in enumerate(graph.links):
            links.append(OverviewLinkView(
                a=link.a, b=link.b, settings=list(link.settings), file=list(link.file), steps=link.steps,
                kind=link.kind, **VerdictView.of(None if scored is None else scored.links[index])))
        outcome = found.outcome
        return cls(
            file=file, targets=list(targets), launches=launches, experiments=experiments,
            facts=[OverviewFactView(component=fact.component, path=list(fact.path), address=fact.address,
                                    common=graph.common[index], values=[value(item) for item in fact.values],
                                    source=bool(graph.sources and graph.sources[index]))
                   for index, fact in enumerate(graph.facts)],
            shared=[SharedFactView(component=fact.component, path=list(fact.path), address=fact.address,
                                   value=fact.values[0].value, present=fact.values[0].present,
                                   default=fact.values[0].default,
                                   origin=None if fact.values[0].origin is None else
                                   OriginView.model_validate(fact.values[0].origin, from_attributes=True),
                                   source=bool(graph.shared_sources and graph.shared_sources[index]))
                    for index, fact in enumerate(graph.shared) if fact.values],
            within=[SharedFactView(component=fact.component, path=list(fact.path), address=fact.address,
                                   value=first.value, present=first.present, default=first.default,
                                   origin=None if first.origin is None else
                                   OriginView.model_validate(first.origin, from_attributes=True))
                    for fact in graph.within
                    for first in [next((item for item in fact.values if item.present), None)] if first is not None],
            components=[OverviewComponentView(name=item.name, component=item.implementation, present=list(item.present))
                        for item in graph.components],
            starts=[OverviewStartView(session_file=start.session_file, commit=start.commit, version=start.version,
                                      configuration=start.node, written=[value(item) for item in start.written],
                                      source_file=start.source, source_version=start.source_version)
                    for start in graph.starts],
            configurations=configurations, links=links, tags=list(found.tags),
            lower_is_better=[tag for tag in found.tags if not higher_is_better(tag)],
            outcome=None if outcome is None else OverviewOutcomeView(
                tag=outcome.tag, reading=outcome.reading, higher_is_better=outcome.higher_is_better,
                last_n=outcome.last_n),
            best=None if scored is None else scored.best,
            path=[] if scored is None else list(scored.path),
            path_links=[] if scored is None else list(scored.path_links),
            path_improves=True if scored is None else scored.path_improves,
            path_scored=True if scored is None else scored.path_scored,
            path_note=None if scored is None else scored.path_note,
            rivals=[] if scored is None else list(scored.rivals),
            seed_spread=None if scored is None or scored.spread is None else
            SeedSpreadView.model_validate(scored.spread, from_attributes=True),
            effects=[] if scored is None else
            [SettingEffectView.model_validate(effect, from_attributes=True) for effect in scored.effects],
            defaults_filled=graph.defaults_filled, problems=list(found.problems), warnings=warnings,
            kind=found.kind, outcome_field=found.field, outcome_part=found.part,
            quantities=[OverviewQuantityView(name=each.name, kind=each.kind, entries=list(each.entries), role=each.role,
                                             fields=list(each.fields), combine=each.combine)
                        for each in found.quantities],
            trained=[OverviewTrainedView(launch=launch, file=file, number=number) for launch, file, number in found.trained],
            training_read=found.training_read,
            **_analyses(found, spread))


def _analyses(found, spread) -> dict:
    from naavik.comparison.overview import higher_is_better

    analyses, asked, training = found.analyses, found.analysis, found.training_scored
    entries = [] if analyses is None else analyses.entries
    training_places = _places(training)
    return dict(
        analyses=[] if analyses is None else [
            OverviewAnalysisMissionView(file=mission.file, launches=list(mission.launches), here=list(mission.here),
                                        reads={launch: list(reads) for launch, reads in mission.reads},
                                        quantity=mission.quantity, problems=list(mission.problems),
                                        versions=[OverviewAnalysisVersionView(settings=dict(version.settings),
                                                                              differs=list(version.differs))
                                                  for version in mission.versions],
                                        files=list(mission.files), numbers=list(mission.numbers))
            for mission in analyses.missions],
        analysis_entries=[OverviewAnalysisEntryView(
            file=entry.file, quantity=entry.quantity, kind=entry.kind, entries=list(entry.entries), role=entry.role,
            fields=list(entry.fields), combine=entry.combine, settings=dict(entry.settings),
            configurations=entry.configurations,
            higher_is_better=higher_is_better(entry.quantity), named=dict(entry.named), version=entry.version)
            for entry in entries],
        analysed=[] if analyses is None else [OverviewAnalysedView(
            configuration=item.configuration, entry=item.entry, launches=list(item.launches),
            analyses=list(item.analyses), points=[OverviewAnalysedPointView(iteration=point.iteration,
                                                                            value=spread(point.value))
                                                  for point in item.points],
            score=spread(item.score), rank=item.rank, iteration=item.iteration)
            for item in analyses.analysed],
        analysis=None if asked is None else OverviewAnalysisOutcomeView(
            entry=analyses.asked, file=asked.file, quantity=asked.quantity, settings=dict(asked.settings),
            part=asked.entry, field=asked.field, checkpoint=asked.checkpoint,
            higher_is_better=asked.higher_is_better),
        training_scores=[None if training is None else spread(node.score)
                         for node in (training.nodes if training is not None else found.graph.nodes)],
        training_ranks=[training_places.get(index) for index in range(len(found.graph.nodes))])


def _places(scored) -> dict[int, int]:
    """Each scored configuration's place by its score, 1 the best."""
    return {} if scored is None else {configuration: place for place, configuration in enumerate(scored.ranking, 1)}


class OverviewAsk:
    """What an overview is asked with (the dependency of each route about one): a mission file's launches, or the
    experiments `target`s name (of any files), and what their configurations are scored by."""

    def __init__(self, request: Request,
                 file: str | None = Query(None, description="The mission file, from the repository's root (its "
                                                            "launches: those launched from it)."),
                 target: list[str] = Query([], description="In place of `file`, what to compare, of any files: "
                                           "an experiment (`experiment:<launch id>/<name>`), a launch "
                                           "(`launch:<id>`: its experiments) or a tag (`tag:<name>`: the "
                                           "experiments it selects); repeatable."),
                 metric: str | None = Query(None, description="The outcome's metric, `tag[:max|:min]` (which "
                                                              "way is better; default max); none: one chosen."),
                 reading: str = Query("mean_last_n", description="How a run's points are read: `last`, "
                                                                 "`best`, or `mean_last_n` (of its last 5)."),
                 launch: list[str] = Query([], description="Only these of its launches (repeatable); none: all."),
                 analysis: str | None = Query(None, description="Score by an outcome from analyses instead: the "
                                                                "mission file whose launches analysed these "
                                                                "launches' checkpoints (with `quantity`)."),
                 quantity: str | None = Query(None, description="That outcome's quantity, `name[:max|:min]` "
                                                                "(which way is better; default max)."),
                 own: str | None = Query(None, description="The analysis's own settings it ran with, a JSON "
                                                           "object by name (its own seed left out; none: none)."),
                 part: str | None = Query(None, description="Of a family or tensor quantity, this entry (a key, "
                                                            "a label); none: their mean."),
                 field: str | None = Query(None, description="How each analysis is read (`mean`, `sum`, "
                                                             "`min`, `max`, `last`); none: by its quantity's "
                                                             "combine strategy."),
                 checkpoint: str = Query("latest", description="At each configuration's `latest` checkpoint "
                                                               "analysed, or its `best`.")) -> None:
        self.request, self.file, self.metric, self.reading, self.launch = request, file, metric, reading, launch
        self.target = target
        if bool(file) == bool(target):
            raise ApiError(422, "invalid", "an overview is of a mission file (`file`) or of what `target`s name: "
                                           "give one of them")
        self.analysis, self.quantity, self.own, self.part = analysis, quantity, own, part
        self.field, self.checkpoint = field, checkpoint

    def views(self, listing: Reading):
        """(the launches asked, as last observed; of their experiments, those chosen: None, every one)."""
        from naavik.bridge.api.v1.configs import _root
        from naavik.launcher.actions.listing import list_missions

        root = _root(self.request)
        only = None
        if self.target:
            from naavik.comparison import parts_of
            from naavik.comparison.targets import experiments_of

            only = experiments_of(self.target, root=root, receipts_dir=listing.arguments["receipts_dir"])
            launches = {parts_of(experiment)[0] for experiment in only}
            views = [view for view in list_missions(**listing.arguments, observed=True).views
                     if view.batch_id in launches]
        else:
            views = list_missions(**listing.arguments, observed=True, launched_file=self.file, repository=root).views
        if self.launch:
            views = [view for view in views if view.batch_id in set(self.launch)]
        return views, only

    def _launches(self, listing: Reading):
        """(the outcome asked, the analysis outcome asked, the launches asked, where fetched copies are, of the
        launches' experiments those chosen)."""
        from naavik.bridge.api.v1.configs import _root
        from naavik.comparison.outcome import Outcome
        from naavik.launcher.actions.experiments import fetch_destination

        tag, higher = _directed(self.metric)
        try:
            outcome = None if not tag else Outcome(tag, reading=self.reading, higher_is_better=higher is not False)
            Outcome("-", reading=self.reading)
        except ValueError as error:
            raise ApiError(422, "invalid", str(error)) from None
        asked = self._analysis_asked()
        views, only = self.views(listing)
        return outcome, asked, views, str(fetch_destination(_root(self.request))), only

    def compared(self, listing: Reading):
        """The launches' experiments compared by their runs' own outcome (`comparison.overview.mission_compared`:
        what the overview is made of, kept between requests), for one who needs no more than that; None when
        the overview asked is not that (an analysis mission's, or scored by an analysis outcome): ask `found`."""
        from naavik.comparison.overview import mission_compared

        outcome, asked, views, fetched, only = self._launches(listing)
        if asked is not None or (views and all(view.source_missions for view in views)):
            return None
        return mission_compared(views, fetched=fetched, outcome=outcome, reading=self.reading, only=only)

    def found(self, listing: Reading):
        """The overview asked (`comparison.overview.MissionOverview`)."""
        from naavik.comparison.overview import mission_overview as overview
        from naavik.launcher.actions.listing import list_missions

        outcome, asked, views, fetched, only = self._launches(listing)
        if views and all(view.source_missions for view in views):
            # An analysis mission: its configurations on the training configurations it read.
            from naavik.comparison.analysed import analysis_overview

            name, higher = _directed(self.quantity)
            try:
                return analysis_overview(views, fetched=fetched, training_views=list_missions(**listing.arguments).views,
                                         quantity=name or None, field=self.field, part=self.part,
                                         checkpoint=self.checkpoint, higher_is_better=higher, only=only,
                                         combines=self._combines())
            except ValueError as error:
                raise ApiError(422, "invalid", str(error)) from None
        ours = {view.batch_id for view in views}
        known = list_missions(**listing.arguments).views
        analysing = [view for view in known if ours & set(view.source_missions)]
        return overview(views, fetched=fetched, outcome=outcome, reading=self.reading, analysing=analysing,
                        analysis=asked, only=only, combines=self._combines(), known=known)

    def _combines(self) -> dict:
        """The combine strategies chosen for this repository's analyses (`actions.combine_choices`)."""
        from naavik.bridge.api.v1.configs import _root
        from naavik.launcher.actions.combine_choices import combine_choices

        return combine_choices(_root(self.request))

    def _analysis_asked(self):
        """The outcome from analyses asked (`analysed.AnalysisAsked`); None: none."""
        import json

        from naavik.comparison.analysed import AnalysisAsked

        if self.analysis is None:
            return None
        if not self.quantity:
            raise ApiError(422, "invalid", "an outcome from analyses names its quantity")
        name, higher = _directed(self.quantity)
        try:
            settings = {} if not self.own else json.loads(self.own)
        except ValueError:
            settings = None
        if not isinstance(settings, dict):
            raise ApiError(422, "invalid", f"own is a JSON object of settings by name; got {self.own!r}")
        try:
            return AnalysisAsked(self.analysis, name, settings, entry=self.part, field=self.field,
                                 checkpoint=self.checkpoint, higher_is_better=higher is not False)
        except ValueError as error:
            raise ApiError(422, "invalid", str(error)) from None


def _directed(asked: str | None) -> tuple[str | None, bool | None]:
    """A name as asked, `name[:max|:min]`: the name, and whether higher is better (None: not said)."""
    if asked and asked.endswith((":max", ":min")):
        return asked[:-4], asked.endswith(":max")
    return asked, None


@domain_route(router, "/missions/overview", MissionOverviewView)
def mission_overview(ask: OverviewAsk = Depends(), listing: Reading = Depends()):
    """A mission's launches at once: the configurations their experiments
    ran (equal but the seed, across launches), placed by the settings each
    changed from its session file as written and linked to those it differs
    from least; each scored by the outcome over its runs read here (where
    they ran or fetched copies); the best and the path to it; the launches
    whose runs are not here (fetch them). The analyses of their checkpoints
    (by the launches whose receipts name them as their source), by analysis
    mission file: what may be asked of them, each configuration's values
    along training; with `analysis` and `quantity`, the configurations are
    scored by that outcome from analyses (`training_scores`: by the runs' own)."""
    return MissionOverviewView.of(ask.file, ask.found(listing), listing.warnings, ask.target)


@domain_route(router, "/missions/overview/verdict", VerdictView)
def mission_verdict(a: str = Query(..., description="A configuration of the overview, by its `key`."),
                    b: str = Query(..., description="Another, by its `key`."),
                    ask: OverviewAsk = Depends(), listing: Reading = Depends()):
    """The verdict between any two configurations of a mission's overview (asked as it is), linked or not: from
    `a` to `b`, by the rule of its links' (their finished runs, read at the step all of them reached)."""
    from naavik.comparison.structure import configuration_keys

    found = ask.compared(listing) or ask.found(listing)
    keys = configuration_keys(found.graph)
    for key in (a, b):
        if key not in keys:
            raise ApiError(404, "not_found", f"{ask.file or 'what is compared'} has no configuration {key!r} "
                                             f"among the launches asked")
    return found.verdict(keys.index(a), keys.index(b))


class RecordedQuantityView(ApiModel):
    """What analyses recorded of one quantity (`comparison.analysed.RecordedQuantity`): its value at each checkpoint
    analysed (`points`: [iteration, value]); of a family or tensor, each entry's (its first 16) at each of
    `iterations` (`grid`: [entry, [value or null]])."""

    name: str
    kind: str
    role: str
    fields: list[str]
    entries: int
    field: str | None
    points: list[tuple[int, float]]
    grid: list[tuple[str, list[float | None]]]
    iterations: list[int]
    problem: str | None


class RecordedView(Reported):
    """Everything some of an analysis mission's experiments recorded, a quantity each, the most analysed first."""

    quantities: list[RecordedQuantityView]


@domain_route(router, "/missions/overview/recorded", RecordedView)
def mission_recorded(request: Request,
                     file: str | None = Query(None, description="The analysis mission file, from the repository's "
                                                                "root (none: the experiments' launches, of any file)."),
                     experiment: list[str] = Query([], description="Its analysis experiments (repeatable; "
                                                                   "`experiment:<launch>/<name>`), say those of a "
                                                                   "configuration of its overview."),
                     listing: Reading = Depends()):
    """What the analysis experiments asked recorded: every quantity, its value
    at each checkpoint they analysed (over them), and a family's or tensor's
    entries at each; read where they ran or from fetched copies."""
    from naavik.bridge.api.v1.configs import _root
    from naavik.comparison import parts_of
    from naavik.comparison.analysed import recorded
    from naavik.launcher.actions.experiments import fetch_destination
    from naavik.launcher.actions.listing import list_missions

    root = _root(request)
    if file:
        views = list_missions(**listing.arguments, launched_file=file, repository=root).views
    else:
        launches = {parts_of(each)[0] for each in experiment}
        views = [view for view in list_missions(**listing.arguments).views if view.batch_id in launches]
    from naavik.launcher.actions.combine_choices import combine_choices

    found = recorded(views, experiment, fetched=str(fetch_destination(root)), combines=combine_choices(root))
    return RecordedView(quantities=[RecordedQuantityView(
        name=item.name, kind=item.kind, role=item.role, fields=list(item.fields), entries=item.entries, field=item.field,
        points=list(item.points), grid=[(entry, list(values)) for entry, values in item.grid],
        iterations=list(item.iterations), problem=item.problem) for item in found], warnings=listing.warnings)
