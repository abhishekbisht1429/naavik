"""Sessions compared, read-only (`summarize`): `naavik.reporting`'s summary
of the sessions of launches and recorded runs on this machine, and their
metric curves (`reporting.curves`)."""

from __future__ import annotations

from typing import Any, Sequence

from fastapi import APIRouter, Depends, Query, Request

from naavik.bridge.api.errors import ApiError
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.routing import FromDomain, domain_route
from naavik.reporting.curves import DEFAULT_MAX_POINTS
from naavik.reporting.summary import DEFAULT_IGNORED_KEYS, DEFAULT_SEED_KEYS

router = APIRouter(tags=["comparisons"])


class Compared:
    """Which sessions to compare and how (a route's dependency), as
    `summarize` takes them: launches (read where they ran when that is this
    machine, else from the repository's fetched copies; never downloaded)
    and recorded runs, never a path. With `target`s: the sessions of the
    experiments they name, of their launches read here; the others are
    named (`not_here`), not refused."""

    def __init__(
            self,
            request: Request,
            mission: list[str] = Query([], description="A launch, by its ID (repeatable)."),
            target: list[str] = Query([], description="What to compare, as `/comparisons/config` takes it: an "
                                      "experiment (`experiment:<launch id>/<name>`), a launch (`launch:<id>`) or "
                                      "a tag (`tag:<name>`); repeatable. Their launches not here are left out "
                                      "(the summary's `not_here`), unless none is here."),
            run: list[str] = Query([], description="A recorded run, by its id or the start of it (repeatable)."),
            include: list[str] = Query([], description="Only sessions whose id matches one of these globs."),
            exclude: list[str] = Query([], description="Not sessions whose id matches one of these globs."),
            metric: list[str] = Query([], description="A tag to report, `tag[:min|:max]` (repeatable); "
                                                      "with no metric and no tag, every tag."),
            tag: list[str] = Query([], description="Every tag matching this glob too (repeatable)."),
            last_n: int | None = Query(None, description="Also the mean of each tag's last N points."),
            seed_groups: bool = Query(True, description="Group sessions that differ only in their seed."),
            seed_key: list[str] = Query(list(DEFAULT_SEED_KEYS), description="The seed's config path "
                                                                             "(or `component:path`)."),
            ignore_key: list[str] = Query(list(DEFAULT_IGNORED_KEYS), description="Config keys left out "
                                          "of the comparison (each with what is under it)."),
            sort: str | None = Query(None, description="Order by this metric (it needs a direction)."),
    ):
        self.root = request.app.state.settings.repository
        self.missions, self.runs, self.include, self.exclude = list(mission), run, list(include), exclude
        self.metrics, self.tags, self.last_n, self.seed_groups = metric, tag, last_n, seed_groups
        self.seed_keys, self.ignored_keys, self.sort = seed_key, ignore_key, sort
        #: The targets' launches whose runs are not on this machine (fetch them).
        self.not_here: list[str] = []
        if target:
            self._named(target)

    def _named(self, targets: list[str]) -> None:
        """Read the sessions `targets` name: their launches here join `missions`, their sessions `include`."""
        from naavik.comparison.targets import chosen, session_globs
        from naavik.launcher.actions.experiments import fetch_destination
        from naavik.reporting.sources import NotFetched, mission_sources

        if self.runs:
            raise ApiError(422, "invalid", "targets name launches' experiments: compare them without recorded runs")
        found = chosen(targets, root=self.root)
        fetched = fetch_destination(self.root)
        for launch in found.launches:
            if launch in self.missions:
                continue
            try:
                mission_sources([launch], fetched=fetched)
            except NotFetched:
                self.not_here.append(launch)
            else:
                self.missions.append(launch)
        if not self.missions:
            mission_sources(found.launches, fetched=fetched)          # none is here: refused, naming each
        self.include += session_globs(found, self.missions)

    def sources(self):
        """Where each mission is read (`reporting.sources.mission_sources`)."""
        from naavik.launcher.actions.experiments import fetch_destination
        from naavik.reporting.sources import mission_sources

        return mission_sources(self.missions, fetched=fetch_destination(self.root))

    def selection(self):
        """The same sessions, as `naavik.presentation` selects them."""
        from naavik.launcher.actions.experiments import fetch_destination
        from naavik.presentation import Selection

        return Selection(launches=tuple(self.missions), runs=tuple(self.runs), include=tuple(self.include),
                         exclude=tuple(self.exclude), seed_groups=self.seed_groups, seed_keys=tuple(self.seed_keys),
                         ignored_keys=tuple(self.ignored_keys), fetched=str(fetch_destination(self.root)))

    def summary(self, *, metrics: bool = True):
        """The sessions compared (`summarize_sessions`). `metrics` False: with no metric, so also sessions
        that write none; refused when one is asked for."""
        from naavik.launcher.actions.experiments import fetch_destination
        from naavik.reporting import discover_sessions, summarize_sessions
        from naavik.reporting.sources import session_roots

        if not metrics and (self.metrics or self.tags):
            raise ApiError(422, "invalid", "metrics=false compares without any metric: drop metric and tag")
        from naavik.reporting.summary import usual_keys

        sources = self.sources()
        roots = session_roots(runs=self.runs) + [source.path for source in sources]
        discovery = discover_sessions(*roots, include=self.include, exclude=self.exclude)
        same = {}
        if self.seed_groups and sources and usual_keys(self.seed_keys, self.ignored_keys):
            # The launches' runs grouped as their overview groups them (the one rule).
            from naavik.comparison.configurations import run_configurations

            same = run_configurations(sources, discovery.sessions)
        return summarize_sessions(discovery, self.metrics if metrics else None, tags=self.tags, last_n=self.last_n,
                                  group_by_seed=self.seed_groups, seed_keys=self.seed_keys,
                                  ignored_keys=self.ignored_keys, sort=self.sort, configurations=same)


# -- the summary -----------------------------------------------------------------------------


class MetricView(FromDomain):
    """A tag reported (`reporting.Metric`); with a direction its best too."""

    tag: str
    #: "min", "max", or None.
    direction: str | None


class ColumnView(FromDomain):
    """A hyperparameter column (`reporting.Column`)."""

    name: str
    #: "matrix" (a value of a mission's matrix) or "config" (a config path).
    source: str
    seed: bool


class AttemptView(FromDomain):
    """One event file of a session: one launch of it (`reporting.Attempt`)."""

    path: str
    first_wall_time: float | None
    points: int
    damage: str | None


class MetricSummaryView(FromDomain):
    """A tag of one session (`reporting.MetricSummary`); a value that is not
    finite is null."""

    tag: str
    last: float | None
    last_step: int
    best: float | None
    best_step: int | None
    mean_last_n: float | None
    points: int
    rewritten: int
    nonfinite: int
    duration_s: float


class StatsView(FromDomain):
    """A metric field over a group's members (`reporting.Stats`)."""

    mean: float | None
    std: float | None
    min: float | None
    max: float | None
    n: int
    nonfinite: int
    missing: int


class SessionRecordView(FromDomain):
    """What a compared session is (`reporting.SessionRecord`, its scalars
    left out: `/comparisons/curves` gives them)."""

    session_dir: str
    task: str | None
    #: The mission's matrix values, by label.
    variant: dict[str, Any]
    extensions: int
    writers: list[str]
    attempts: list[AttemptView]
    #: Points a later attempt wrote again, per tag.
    rewritten: dict[str, int]
    problems: list[str]
    code: str | None
    config_file: str | None
    note: str | None
    source: dict[str, Any] | None


class SessionSummaryView(FromDomain):
    """One session compared (`reporting.SessionSummary`)."""

    session_id: str
    record: SessionRecordView
    #: Its value of each column, by the column's name.
    hyperparameters: dict[str, Any]
    metrics: dict[str, MetricSummaryView]
    #: Its seed group's name, when grouped.
    group: str | None


class GroupStatsView(ApiModel):
    tag: str
    #: "last", "best" or "mean_last_n".
    field: str
    stats: StatsView


class GroupSummaryView(ApiModel):
    """Sessions that differ only in their seed (`reporting.GroupSummary`)."""

    name: str
    hyperparameters: dict[str, Any]
    members: list[str]
    seeds: list[str]
    stats: list[GroupStatsView]
    #: The settings its members do not agree on (their cell in `hyperparameters` is `varies`), each with their
    #: values: runs of one configuration whose code differs, say.
    varies: dict[str, list[Any]] = {}

    @classmethod
    def of(cls, group) -> "GroupSummaryView":
        return cls(name=group.name, hyperparameters=group.hyperparameters, members=group.members,
                   seeds=group.seeds, varies=group.varies,
                   stats=[GroupStatsView(tag=tag, field=field, stats=StatsView.model_validate(stats))
                          for (tag, field), stats in group.stats.items()])


class MissionSourceView(FromDomain):
    """Where a compared mission is read (`reporting.sources.MissionSource`)."""

    mission: str
    path: str
    #: False: read where it ran, on this machine.
    fetched: bool
    #: Where it ran, when it was fetched (None: the receipt does not say).
    host: str | None
    #: When its copy was last fetched (None: a copy made by hand).
    fetched_at: str | None


class SummaryView(ApiModel):
    """Sessions compared (`reporting.Summary`), and where each launch is
    read (`sources`, in the order asked)."""

    metrics: list[MetricView]
    last_n: int | None
    #: The metric fields reported, in order.
    fields: list[str]
    columns: list[ColumnView]
    sessions: list[SessionSummaryView]
    #: None when sessions are not grouped by seed.
    groups: list[GroupSummaryView] | None
    seed_keys: list[str]
    #: Config paths (and matrix labels) equal in every session with a config.
    shared: dict[str, Any]
    #: Sessions whose config could not be read: `shared` says nothing about them.
    unknown_config_sessions: list[str]
    ignored_keys: list[str]
    sort: MetricView | None
    problems: list[str]
    sources: list[MissionSourceView]
    #: Launches `target`s name whose runs are not on this machine: left out (fetch them).
    not_here: list[str] = []
    #: The command showing the sessions compared in TensorBoard, each under
    #: its session id (`reporting.sources.tensorboard_command`), of those with
    #: TensorBoard files; None for none.
    tensorboard_command: str | None

    @classmethod
    def of(cls, summary, sources, not_here: Sequence[str] = ()) -> "SummaryView":
        from naavik.reporting.sources import tensorboard_command

        return cls(not_here=list(not_here), tensorboard_command=tensorboard_command(
                       {session.session_id: session.record.session_dir for session in summary.sessions
                        if session.record.writers}),         # those with TensorBoard files
                   metrics=[MetricView.model_validate(metric) for metric in summary.metrics],
                   last_n=summary.last_n, fields=summary.fields,
                   columns=[ColumnView.model_validate(column) for column in summary.columns],
                   sessions=[SessionSummaryView.model_validate(session) for session in summary.sessions],
                   groups=None if summary.groups is None else [GroupSummaryView.of(g) for g in summary.groups],
                   seed_keys=summary.seed_keys, shared=summary.shared,
                   unknown_config_sessions=summary.unknown_config_sessions,
                   ignored_keys=summary.ignored_keys,
                   sort=None if summary.sort is None else MetricView.model_validate(summary.sort),
                   problems=summary.problems,
                   sources=[MissionSourceView.model_validate(source) for source in sources])


@domain_route(router, "/comparisons/summary", SummaryView)
def compare_sessions(metrics: bool = Query(True, description="False: without any metric -- the sessions, the settings "
                                                              "they differ in and their seed groups -- so also "
                                                              "sessions that write none. Refused with a metric or a tag."),
                     compared: Compared = Depends()):
    """The sessions of launches (`mission`) and runs (`run`) compared (`summarize`): the
    hyperparameters that differ, each metric per session, and sessions that
    differ only in their seed grouped (mean, std, min, max)."""
    return SummaryView.of(compared.summary(metrics=metrics), compared.sources(), compared.not_here)


# -- curves ----------------------------------------------------------------------------------


class PointView(FromDomain):
    step: int
    value: float
    wall_time: float


class SessionCurveView(FromDomain):
    """A session's points of `tag` (`reporting.curves.SessionCurve`)."""

    session_id: str
    tag: str
    points: list[PointView]
    #: Values left out as not finite.
    nonfinite: int
    #: How many points there were before it was reduced (None: not reduced).
    reduced_from: int | None


class BandPointView(FromDomain):
    step: int
    stats: StatsView


class GroupBandView(FromDomain):
    """A seed group's `tag` at each step (`reporting.curves.GroupBand`)."""

    group: str
    tag: str
    points: list[BandPointView]
    reduced_from: int | None


class CurvesView(FromDomain):
    """Metric curves of compared sessions (`reporting.curves.Curves`)."""

    tags: list[str]
    sessions: list[SessionCurveView]
    #: Empty when sessions are not grouped by seed.
    bands: list[GroupBandView]
    problems: list[str]


class OriginView(FromDomain):
    """Where a value comes from (`comparison.Origin`): `session`, `include`,
    `override`, `vary`, `checkpoint`, `launch` or `default`; the file and
    where in the mission file; a value filled in when launched, as written."""

    kind: str
    file: str | None
    at: str | None
    as_written: str | None


class ComparedValueView(FromDomain):
    """One experiment's value of a fact (`comparison.Value`): absent when it
    lacks the setting or its component; `default` when filled in."""

    value: Any
    present: bool
    default: bool
    origin: OriginView | None


class FactView(FromDomain):
    """A setting (`component`, null for the session's own entries, and `path`
    in it; `address` as mission files write it) and each experiment's value."""

    component: str | None
    path: list[str]
    address: str
    values: list[ComparedValueView]


class ComparedComponentView(FromDomain):
    name: str
    implementation: str
    present: list[bool]


class ConfigComparisonView(FromDomain):
    """Experiments' configs compared by what they mean (`comparison.config_comparison`):
    what varies, what is shared and what comes with a component not all have, and the groups of the same
    configuration but the seed."""

    experiments: list[str]
    groups: list[list[str]] = []
    components: list[ComparedComponentView]
    varying: list[FactView]
    shared: list[FactView]
    defaults_filled: bool
    problems: list[str]
    #: What comes with a component not every experiment has (its own fact, `the X entry`, is in `varying`): its
    #: settings, equal in every experiment that has it.
    within: list[FactView] = []


@domain_route(router, "/comparisons/config", ConfigComparisonView)
def compare_configs(request: Request,
                    target: list[str] = Query(..., description="An experiment (`experiment:<launch id>/<name>`), a "
                                                                "launch (`launch:<id>`: its experiments) or a tag "
                                                                "(`tag:<name>`: the experiments it selects); repeatable.")):
    """Experiments' configs compared by what they mean: component by component, defaults filled in, each value
    with where it comes from."""
    from naavik.bridge.api.v1.configs import _root
    from naavik.comparison.commands import compared

    found, groups = compared(target, root=_root(request))
    return ConfigComparisonView.model_validate(found, from_attributes=True).model_copy(
        update={"groups": [list(group) for group in groups]})


class RecordFactView(FromDomain):
    """One thing the runs' records say (`comparison.records.RecordFact`): of each experiment, in their order."""

    #: `code`, `where`, `environment`, `devices` or `cost`.
    group: str
    name: str
    #: Null: the experiment has no record of it.
    values: list[Any]
    #: The experiments with a record do not all say the same.
    differs: bool
    #: What its values count when they add up over experiments (`hours`, `count`: several experiments' is their
    #: sum); null: they are said, not added.
    unit: str | None


class RecordsView(FromDomain):
    """What experiments' runs recorded beside their configs (`comparison.records.ExperimentRecords`)."""

    experiments: list[str]
    facts: list[RecordFactView]
    #: How many runs (attempts) each experiment has a record of.
    attempts: list[int]
    #: The launches whose records are not on this machine (fetch them).
    not_here: list[str]
    problems: list[str]


@domain_route(router, "/comparisons/records", RecordsView)
def compare_records(request: Request,
                    target: list[str] = Query(..., description="What to compare, as `/comparisons/config` takes "
                                                                "it; repeatable.")):
    """What the experiments' runs recorded beside their configs: the code each ran, where, its environment and
    devices (of its latest run), and what it cost over every run of it; read on this machine (where the launch
    ran, or its fetched copy), a launch not here named in `not_here`."""
    from naavik.bridge.api.v1.configs import _root
    from naavik.comparison.records import experiment_records
    from naavik.comparison.targets import experiments_of
    from naavik.launcher.actions.experiments import fetch_destination

    root = _root(request)
    return experiment_records(experiments_of(target, root=root), fetched=fetch_destination(root))


@domain_route(router, "/comparisons/curves", CurvesView)
def compare_curves(curve: list[str] = Query(..., description="A tag whose curves to give (repeatable)."),
                   max_points: int = Query(DEFAULT_MAX_POINTS, description="The most points of a curve; "
                                           "a longer one is reduced, keeping its extremes."),
                   compared: Compared = Depends()):
    """The curves of `curve` tags for the sessions compared as
    `/comparisons/summary` compares them: each session's, and each seed
    group's band."""
    from naavik.reporting.curves import session_curves

    return session_curves(compared.summary(), curve, max_points=max_points)
