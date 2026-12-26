"""Sides compared (`comparison.sides`): what was picked in the checkout's
graph (experiments, launches, tags, config files), grouped into sides, how
each side and the baseline are related, what differs between them and how
the side did against the baseline. Read-only, nothing live."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request

from naavik.bridge.api.errors import ApiError
from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.comparisons import ComparedValueView
from naavik.bridge.api.v1.overview import OverviewOutcomeView, SpreadView, VerdictView, _directed
from naavik.bridge.api.v1.routing import Reading, Reported, domain_route

router = APIRouter(tags=["comparisons"])


class PickView(ApiModel):
    """One thing picked (`comparison.picks.Pick`): its target; what it is (`experiment`, `launch`, `tag`,
    `mission_file`, `session_file`, `included_file`); its nodes in the file-and-launch graph (a tag's: its
    members); the experiments it stands for."""

    target: str
    kind: str
    nodes: list[str]
    experiments: list[str]


class SideView(ApiModel):
    """A side as it is compared (`comparison.sides.SideRead`)."""

    name: str
    picks: list[PickView]
    #: The experiments that count on it; those it names that count on another side or on none (`elsewhere`);
    #: of those that count, the ones not placed among the configurations (analyses, or what they ran is unknown).
    experiments: list[str]
    elsewhere: list[str]
    unplaced: list[str]
    #: What its experiments run: `training`, `analysis`, `mixed`, `nothing`.
    runs: str
    #: How many configurations it has runs of: `point` (one), `set`, `no_runs`.
    shape: str
    #: Its cells (`SidesView.cells`, by index): its runs of each configuration.
    cells: list[int]
    #: The session files it picks, as written now: each one's starting point (`SidesView.starts`, by index;
    #: null: it does not read as a session).
    files: list[int | None]
    #: The best of its cells with a score (null: none has one), and the lowest and highest of their means.
    best: int | None
    low: float | None
    high: float | None
    #: Its launches whose runs are not on this machine (fetch them).
    not_here: list[str]


class SideCellView(ApiModel):
    """A side's runs of one configuration: the configuration (its `key`, as a mission overview of the same
    targets names it), the runs, and their score (null: no finished run with the outcome)."""

    configuration: str
    experiments: list[str]
    score: SpreadView | None


class SideFactView(ApiModel):
    """A setting that differs among the configurations placed (`component`, null for the session's own entries,
    and `path` in it; `address` as mission files write it)."""

    component: str | None
    path: list[str]
    address: str


class SideStartView(ApiModel):
    """A starting point: a session file as written (one per content: `version`, from 1; `commit` null: as it is
    now, never launched so), and its configuration's `key`."""

    session_file: str
    commit: str | None
    version: int
    configuration: str


class SideValueView(ComparedValueView):
    """A value of a setting on a side, and the graph node that sets it (`file:<path>`: the session file, a file
    it includes, the mission file whose recipe overrides or sweeps it; null: none does: filled in when launched,
    or the code's default)."""

    node: str | None


class SideDifferenceView(ApiModel):
    """A setting among the sides: each side's values of it (none: the side has no configuration), and what that
    makes it: `same` (one value on every side), `between` (each side has one, not all the same), `inside` (a
    side has several)."""

    fact: int
    kind: str
    values: list[list[SideValueView]]
    #: Who agrees: the sides (`SidesView.sides`, by index) in groups having the same values of it; of them,
    #: those whose configurations do not have the setting (`lacking`). A side with no configuration is in neither.
    groups: list[list[int]]
    lacking: list[int]


class SideComponentView(ApiModel):
    """A component (null: the session's own entries) the sides do not agree on: its settings that differ
    (`SidesView.facts`, by index), the sides in groups that agree on all of them, and the sides without it."""

    component: str | None
    facts: list[int]
    groups: list[list[int]]
    lacking: list[int]


class StageView(ApiModel):
    """A launch of one side joined to a launch of the other: `source` was `relation` (`trained_from`,
    `analyses`) `target`; `forward`: `source` is of the side (not of the baseline)."""

    relation: str
    source: str
    target: str
    forward: bool


class RelatedView(ApiModel):
    """How a side and the baseline are related, as picked (`comparison.picks.Related`): `same` (the same runs),
    `under` (the side's runs are among the baseline's) or `holds` (the reverse), `overlap` (some are both's:
    `common`), `stage` (`stages`), `side_by_side` (under `shared`: graph nodes, the nearest first), `apart`."""

    kind: str
    common: list[str]
    stages: list[StageView]
    shared: list[str]


class MatchedView(ApiModel):
    """Two sides' configurations paired, each pair differing in the same settings alone (`facts`; none: the
    same configurations ran on both sides): the pairs (the baseline's cell, the side's), each one's verdict;
    of the pairs with a score on both sides (`of`), those the side is ahead in, those past the noise (`clear`),
    those the baseline is ahead in past it (`behind`); the median of how much better the side is (`gain`); the
    cells of the baseline and of the side with no pair."""

    pairs: list[list[int]]
    facts: list[int]
    verdicts: list[VerdictView]
    of: int
    ahead: int
    clear: int
    behind: int
    gain: float | None
    unmatched: list[list[int]]


class NearView(ApiModel):
    cell: int
    facts: list[int]
    verdict: VerdictView


class WithinView(ApiModel):
    """Where a run sits among the rest of what it is part of: its cell and the rest's; of the rest's with a
    score (`of`), those it is ahead of, clearly (`clear`), and those clearly ahead of it (`behind`); its place
    by the mean (1: the best); the rest's configurations it differs from least; and, of a session file picked,
    the settings it changed from the file as written (null: the whole is no session file)."""

    part: int
    rest: list[int]
    of: int
    ahead: int
    clear: int
    behind: int
    place: int | None
    nearest: list[NearView]
    changed: list[int] | None


class AgainstView(ApiModel):
    """A side against the baseline: how they are related, and how the side reads: `pair` (a verdict between two
    configurations), `within` (a run among the rest of what it is part of), `matched` (pair by pair),
    `best_of_each` (the verdict between each side's best: it carries the caution `picked_best`), or, with a
    `reason` and no verdict, `same_runs`, `unread`, `not_alternatives`, `analyses`. `apart`: the settings the two
    differ in, each having one value; `mixed`: those varying inside one of them."""

    related: RelatedView
    reading: str
    verdict: VerdictView | None
    matched: MatchedView | None
    within: WithinView | None
    reason: str | None
    apart: list[int]
    mixed: list[int]


class SidesView(Reported):
    """Sides compared (`comparison.sides.compare_sides`). Settings are named by their place in `facts`, cells by
    theirs in `cells` (a verdict's `better` is a cell), starting points by theirs in `starts`."""

    #: Null: nothing to score by (no run read here writes a metric).
    outcome: OverviewOutcomeView | None
    #: Every metric the runs read here write, the most written first.
    tags: list[str]
    sides: list[SideView]
    #: The side the others are read against (`sides`, by index).
    baseline: int
    #: The step no verdict reads further than (null: each at the step all its runs reached).
    upto: int | None
    cells: list[SideCellView]
    facts: list[SideFactView]
    starts: list[SideStartView]
    differences: list[SideDifferenceView]
    components: list[SideComponentView]
    #: Each side against the baseline (null: the baseline itself), in `sides`' order.
    against: list[AgainstView | None]
    #: The experiments sides that only overlap both name: they count on neither.
    shared: list[str]
    problems: list[str]


@domain_route(router, "/comparisons/sides", SidesView)
def compare_sides(request: Request,
                  side: list[str] = Query(..., description="A side, `NAME=TARGET[,TARGET...]`: its name and what "
                                          "it is: experiments (`experiment:<launch id>/<name>`), launches "
                                          "(`launch:<id>`), tags (`tag:<name>`), config files (`file:<path>`: a "
                                          "mission file, a session file or a file sessions include); repeatable."),
                  baseline: str | None = Query(None, description="The side the others are read against, by its "
                                                                 "name (none: the first)."),
                  metric: str | None = Query(None, description="The outcome's metric, `tag[:max|:min]` (which "
                                                               "way is better; default max); none: one chosen."),
                  reading: str = Query("mean_last_n", description="How a run's points are read: `last`, `best`, "
                                                                  "or `mean_last_n` (of its last 5)."),
                  step: int | None = Query(None, description="Read no verdict further than this step."),
                  listing: Reading = Depends()):
    """What was picked, compared as sides: sides share no run (one two sides name counts on the side that names
    it most closely, or on neither when they only overlap); every run that counts and every session file picked
    (as written now, run or not) is placed among the configurations; each side reads against the baseline by what
    meets what."""
    return _answered(request, side, baseline, metric, reading, step, listing)


class SidesAsked(ApiModel):
    """`GET /comparisons/sides`' arguments in a body: for sides naming more experiments than an address holds."""

    side: list[str]
    baseline: str | None = None
    metric: str | None = None
    reading: str = "mean_last_n"
    step: int | None = None


class ComponentNodeView(ApiModel):
    """A component of the sides compared (`comparison.components.ComponentCompared`): its node's `id` and `kind`
    (`step`, `hook`, `resource`; `component`: not known, its session could not be planned; `settings`: the
    session's own entries), what it is called, the registered
    component it is (null for the session's own entries), the sides that have it, its settings that differ
    (`SidesView.facts`, by index) and the sides in groups that agree on them (one group: the same)."""

    id: str
    kind: str
    label: str
    component: str | None
    sides: list[int]
    facts: list[int]
    groups: list[list[int]]


class ComponentEdgeView(ApiModel):
    """An arrow between two components (`relation`: `requires`, `wraps`, `companion`, `reads`; source needs,
    wraps, brings along or reads from target), the sides that have it and, of `reads`, the keys read."""

    source: str
    target: str
    relation: str
    sides: list[int]
    asked: list[str]


class ComponentsComparedView(Reported):
    """The components the sides are made of, laid over each other as one graph
    (`comparison.components.components_compared`): its kinds of node and relations, its nodes and edges; the
    sides' names and the baseline as `SidesView` gives them; what each side's components were read from (null:
    not known, `problems` saying why)."""

    kinds: list[str]
    relations: list[str]
    nodes: list[ComponentNodeView]
    edges: list[ComponentEdgeView]
    sides: list[str]
    baseline: int
    read_from: list[str | None]
    problems: list[str]


@router.post("/comparisons/components", response_model=ComponentsComparedView)
def compare_components_asked(body: SidesAsked, request: Request, listing: Reading = Depends()) -> Any:
    """The components of the sides compared, as one graph: asked as `/comparisons/sides` is; each side's
    session is planned with the repository's code in its own process; nothing is written."""
    from naavik.bridge.api.v1.configs import _root
    from naavik.comparison.components import compare_components

    found = _compared(request, body.side, body.baseline, body.metric, body.reading, body.step, listing)
    made = compare_components(found, root=_root(request), receipts_dir=listing.arguments["receipts_dir"])
    return ComponentsComparedView(
        kinds=list(made.graph.schema.node_kinds), relations=list(made.graph.schema.relation_names()),
        nodes=[ComponentNodeView(id=node.id, kind=node.kind, label=node.data.name, component=node.data.component,
                                 sides=list(node.data.sides), facts=list(node.data.facts),
                                 groups=[list(group) for group in node.data.groups]) for node in made.graph.nodes],
        edges=[ComponentEdgeView(source=edge.source, target=edge.target, relation=edge.relation,
                                 sides=list(sides), asked=list(asked))
               for edge, sides, asked in zip(made.graph.edges, made.edge_sides, made.asked)],
        sides=[side.name for side in found.sides], baseline=found.baseline, read_from=list(made.read_from),
        problems=list(made.problems), warnings=listing.warnings)


class PlanValueView(ApiModel):
    """What a plan says at a line: `present` false when it does not say it (`value` null then)."""

    present: bool
    value: Any = None


class PlanLineView(ApiModel):
    """One thing the plans say (`comparison.plans.PlanLine`): where (`path`: the keys down to it, a named item of
    a list by its name), each side's value, and the sides with a plan in groups that agree (one group: the same)."""

    path: list[str]
    values: list[PlanValueView]
    groups: list[list[int]]


class PlansComparedView(Reported):
    """The sides' mission files compared as plans, line by line (`comparison.plans.plans_compared`): the sides'
    names and the baseline as `SidesView` gives them; what each side's plan was read from (`file:<path>`: as
    written now; `launch:<id>`: as that launch ran it; null: it has none, `no_plan` saying why for that side,
    and `problems` saying it of each by name)."""

    lines: list[PlanLineView]
    sides: list[str]
    baseline: int
    read_from: list[str | None]
    no_plan: list[str | None]
    problems: list[str]


@router.post("/comparisons/plans", response_model=PlansComparedView)
def compare_plans_asked(body: SidesAsked, request: Request, listing: Reading = Depends()) -> Any:
    """The mission files of the sides compared as plans: asked as `/comparisons/sides` is; a side's plan is the
    mission file it picks as written now, or the one its launch ran; nothing is written."""
    from naavik.bridge.api.v1.configs import _root
    from naavik.comparison.plans import ABSENT, plans_of

    found = _compared(request, body.side, body.baseline, body.metric, body.reading, body.step, listing)
    made = plans_of(found, root=_root(request), receipts_dir=listing.arguments["receipts_dir"])
    return PlansComparedView(
        lines=[PlanLineView(path=list(line.path), groups=[list(group) for group in line.groups],
                            values=[PlanValueView(present=value is not ABSENT, value=None if value is ABSENT else value)
                                    for value in line.values]) for line in made.lines],
        sides=[side.name for side in found.sides], baseline=found.baseline, read_from=list(made.read_from),
        no_plan=list(made.no_plan),
        problems=[f"{side.name}: {why}" for side, why in zip(found.sides, made.no_plan) if why is not None],
        warnings=listing.warnings)


class TextSources(ApiModel):
    """Two texts to compare: each `file:<path>` (a config file of the repository, as written now) or
    `launch:<id>` (the mission file as that launch ran it), as `read_from` of the compared plans and components
    names them."""

    left: str
    right: str


class TextDifferenceView(Reported):
    """How the text of `right` differs from that of `left` (`comparison.plans.TextDifference`): their unified
    difference, left to right; empty when they are the `same`, or either cannot be read (`problems` saying which)."""

    left: str
    right: str
    same: bool
    difference: str
    problems: list[str]


@router.post("/comparisons/text-difference", response_model=TextDifferenceView)
def compare_texts(body: TextSources, request: Request, listing: Reading = Depends()) -> Any:
    """The text of two files, or of the mission files two launches ran, line by line; nothing is written."""
    from naavik.bridge.api.v1.configs import _root
    from naavik.comparison.plans import text_difference

    made = text_difference(body.left, body.right, root=_root(request), receipts_dir=listing.arguments["receipts_dir"])
    return TextDifferenceView(left=made.left, right=made.right, same=made.same, difference=made.difference,
                              problems=list(made.problems), warnings=listing.warnings)


@router.post("/comparisons/sides", response_model=SidesView)
def compare_sides_asked(body: SidesAsked, request: Request, listing: Reading = Depends()) -> Any:
    """As `GET /comparisons/sides`, asked in a body; nothing is written."""
    return _answered(request, body.side, body.baseline, body.metric, body.reading, body.step, listing)


def _answered(request: Request, side: list[str], baseline: str | None, metric: str | None, reading: str,
              step: int | None, listing: Reading) -> SidesView:
    from naavik.comparison.commands import sides_json

    found = _compared(request, side, baseline, metric, reading, step, listing)
    return SidesView.model_validate({**sides_json(found), "warnings": listing.warnings})


def _compared(request: Request, side: list[str], baseline: str | None, metric: str | None, reading: str,
              step: int | None, listing: Reading):
    """The sides asked, compared (`comparison.sides.Sides`)."""
    from naavik.bridge.api.v1.configs import _config_file_graph, _root
    from naavik.comparison.commands import sides_asked
    from naavik.comparison.outcome import Outcome
    from naavik.comparison.picks import checkout_graph
    from naavik.comparison.sides import compare_sides as compared
    from naavik.launcher.actions.experiments import fetch_destination
    from naavik.launcher.actions.listing import list_missions

    root = _root(request)
    sides, base = sides_asked(side, baseline)
    tag, higher = _directed(metric)
    try:
        outcome = None if not tag else Outcome(tag, reading=reading, higher_is_better=higher is not False)
        Outcome("-", reading=reading)
    except ValueError as error:
        raise ApiError(422, "invalid", str(error)) from None
    receipts = listing.arguments["receipts_dir"]
    found = compared(sides, root=root, fetched=str(fetch_destination(root)), receipts_dir=receipts,
                     views=list_missions(**listing.arguments, observed=True).views, outcome=outcome, reading=reading,
                     baseline=base, upto=step,
                     graph=checkout_graph(root, receipts_dir=receipts, files=_config_file_graph(request)))
    return found
