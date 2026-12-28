"""What sessions recorded, presented (`naavik.presentation`), for the sessions
`/comparisons/summary` compares: the curves of a scalar quantity, whole or as
what changed since a cursor; what they recorded; and where they come from."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Body, Depends, Query, Request

from naavik.bridge.api.model import ApiModel
from naavik.bridge.api.v1.comparisons import Compared
from naavik.bridge.api.v1.routing import FromDomain, Reading, domain_route
from naavik.presentation import DEFAULT_POINTS, AnalysedCheckpoint, ChartFields, ChartMeasure, ChartPick

router = APIRouter(tags=["presentation"])


class LineBucketView(FromDomain):
    """What a session recorded in one bucket of iterations (`presentation.LineBucket`)."""

    #: The bucket's first iteration: what an update replaces it by.
    start: int
    count: int
    #: Values not finite, left out of the rest.
    nonfinite: int
    mean: float | None
    low: float | None
    low_iteration: int | None
    high: float | None
    high_iteration: int | None
    #: None when that value is not finite.
    first_value: float | None
    first_value_iteration: int
    last_value: float | None
    last_value_iteration: int


class PresentedLineView(FromDomain):
    """A session's values of the quantity (`presentation.Line`)."""

    session_id: str
    group: str | None
    values: int
    nonfinite: int
    #: In whole curves every bucket holding a value; in an update the buckets to replace.
    buckets: list[LineBucketView]
    #: In an update: the starts of the buckets shown that hold nothing now.
    removed: list[int]


class BandBucketView(FromDomain):
    """A seed group in one bucket, each member counting once (`presentation.BandBucket`)."""

    start: int
    seeds: int
    missing: int
    mean: float
    #: None with fewer than two members.
    deviation: float | None
    lowest_mean: float
    highest_mean: float
    low: float
    high: float


class PresentedBandView(FromDomain):
    """A seed group's values of the quantity (`presentation.Band`)."""

    group: str
    members: int
    buckets: list[BandBucketView]
    #: In an update: the starts of the buckets shown in which no member has a finite value now.
    removed: list[int]


class PresentedCurvesView(FromDomain):
    """A scalar quantity over iterations (`presentation.Curves`)."""

    quantity: str
    #: How many iterations a bucket spans; 1: every recorded value.
    bucket_width: int
    first_iteration: int | None
    last_iteration: int | None
    lines: list[PresentedLineView]
    bands: list[PresentedBandView]
    notes: list[str]
    cursor: str


class CurvesUpdateView(FromDomain):
    """What changed in curves since a cursor (`presentation.CurvesUpdate`)."""

    #: True: `curves` holds everything and replaces what is shown.
    reset: bool
    curves: PresentedCurvesView | None
    #: Without a reset: the changed lines and bands, each with only the buckets to replace or add
    #: and the starts of those to take away.
    lines: list[PresentedLineView]
    bands: list[PresentedBandView]
    notes: list[str]
    #: What to ask the next update with.
    cursor: str


@domain_route(router, "/presentation/curves", CurvesUpdateView)
def presented_curves(
        quantity: str = Query(..., description="The scalar quantity (its tag) whose curves to give."),
        first_iteration: int | None = Query(None, description="The first iteration shown (the first recorded when left out)."),
        last_iteration: int | None = Query(None, description="The last iteration shown (the last recorded when left out)."),
        max_points: int = Query(DEFAULT_POINTS, description="The most points a line is drawn with; a longer one "
                                                            "is shown in buckets of iterations, keeping its extremes."),
        cursor: str | None = Query(None, description="The cursor of the curves shown or of the last update: only "
                                                     "what changed since is given."),
        compared: Compared = Depends()):
    """The curves of `quantity` for the sessions compared as
    `/comparisons/summary` compares them: each session's line and each seed
    group's band. Without a cursor, or when the buckets shown no longer mean
    what they did, a reset holding everything; else the buckets to replace."""
    from naavik.presentation import Budget, IterationRange, curves_update

    return curves_update(compared.selection(), quantity, cursor,
                         iterations=IterationRange(first_iteration, last_iteration), budget=Budget(points=max_points))


class QuantityView(FromDomain):
    """Something the sessions recorded (`presentation.Quantity`)."""

    name: str
    #: "scalar", "tensor", "table", "summary" or "picture".
    kind: str
    sessions: int
    recordings: int
    first_iteration: int
    last_iteration: int
    #: Of a tensor, table or picture (its height and width).
    shape: list[int] | None
    dtype: str | None
    columns: list[str] | None
    view: str | None
    #: What it can be drawn as.
    views: list[str]
    #: The iterations it was recorded at, as runs (first, last, step) of evenly spaced ones.
    recorded_at: list[tuple[int, int, int]]


@domain_route(router, "/presentation/quantities", list[QuantityView])
def presented_quantities(compared: Compared = Depends()):
    """What the sessions compared recorded, by name: each scalar, tensor and
    table, how many sessions record it and over which iterations."""
    from naavik.presentation import quantities

    return quantities(compared.selection())


class ProvenanceView(FromDomain):
    """Where a session's values come from (`presentation.Provenance`)."""

    session_id: str
    campaign: str | None
    mission_file: str | None
    launch: str | None
    job: str | None
    recipe: str | None
    experiment: str | None


class ProvenanceNodeView(FromDomain):
    """One level of the tree of sessions (`presentation.ProvenanceNode`)."""

    #: campaign, mission, launch, job, recipe, experiment or session.
    level: str
    name: str | None
    sessions: int
    children: list[ProvenanceNodeView]


class SessionsProvenanceView(FromDomain):
    """Where the sessions compared come from (`presentation.SessionsProvenance`)."""

    sessions: list[ProvenanceView]
    tree: list[ProvenanceNodeView]


@domain_route(router, "/presentation/provenance", SessionsProvenanceView)
def presented_provenance(compared: Compared = Depends()):
    """Where each session compared comes from (campaign, mission file,
    launch, job, recipe, experiment), and all of them as a tree."""
    from naavik.presentation import provenance

    return provenance(compared.selection())


class AcrossPointView(FromDomain):
    """The sessions of a line at one x, each counting once (`presentation.AcrossPoint`)."""

    x: float
    sessions: int
    mean: float
    deviation: float | None
    low: float
    high: float


class AcrossLineView(FromDomain):
    """The sessions that share every other setting (`presentation.AcrossLine`)."""

    name: str
    settings: dict[str, Any]
    points: list[AcrossPointView]


class AcrossView(FromDomain):
    """One value per session against a setting they differ in (`presentation.Across`)."""

    quantity: str
    field: str
    x: str
    lines: list[AcrossLineView]
    notes: list[str]


@domain_route(router, "/presentation/across", AcrossView)
def presented_across(
        quantity: str = Query(..., description="The scalar quantity (its tag)."),
        x: str = Query(..., description="The setting on the x axis: a column of the summary (a hyperparameter, "
                                        "or `source iteration` for analyses of checkpoints)."),
        field: str = Query("last", description="The value of each session: `last`, `best` (with `best`), "
                                               "`mean_last_n` (with `last_n`) or `mean` (of all its values)."),
        best: str | None = Query(None, description="Which way is best, for `field=best`: `min` or `max`."),
        compared: Compared = Depends()):
    """`field` of `quantity` of each session compared, against the setting
    `x`: a line per combination of the other settings, seeds merged."""
    from naavik.presentation import across

    return across(compared.selection(), quantity, x, field=field, best=best, last_n=compared.last_n)


class AnalysisCellView(FromDomain):
    """One analysis of one checkpoint, as one value of its quantity (`presentation.AnalysisCell`)."""

    #: The analysis's own settings, and its name from them.
    analysis: str
    settings: dict[str, Any]
    #: The training launch and experiment whose checkpoint it analysed, and that checkpoint's iteration.
    launch: str
    experiment: str
    checkpoint: int
    #: Which value of the quantity (a family's key, a tensor's label); None for a scalar.
    entry: str | None
    #: The analysis session shown (the newest repeat), and how many repeats there are.
    session_id: str
    repeats: int
    #: The value asked for; None: not defined.
    value: float | None
    samples: int
    nonfinite: int
    missing_weight: int
    #: Over its samples: their mean, sample deviation (None with fewer than two), lowest and highest.
    mean: float | None
    deviation: float | None
    low: float | None
    high: float | None
    #: The analysis session file it ran (None: its launch ran one file, not recorded per task).
    file: str | None
    #: The analysis's own launch and experiment (None: not found under a launch).
    analysis_launch: str | None
    analysis_experiment: str | None
    #: The session ids of its older repeats.
    others: list[str]
    #: Where it stands along training as asked: its checkpoint's iteration, or its share of training (0 to 1).
    at: float | None


class AnalysisValuesView(FromDomain):
    """A quantity of the analyses of a training's checkpoints (`presentation.AnalysisValues`)."""

    quantity: str
    field: str
    #: What the analyses' iterations are to the quantity: `sample` or `progress`.
    role: str
    repeats: str
    #: The axis the entries are along; None for a scalar.
    axis: str | None
    cells: list[AnalysisCellView]
    notes: list[str]
    #: What a place along training is: `iteration` or `share` (of its run's training).
    along: str


class EntryAxisView(FromDomain):
    """One named axis of a quantity's entries (`presentation.EntryAxis`)."""

    name: str
    labels: list[str]


class AnalysisQuantityView(FromDomain):
    """A quantity the analyses recorded, once (`presentation.AnalysisQuantity`)."""

    name: str
    #: `scalar`, `family`, `tensor` or `summary`.
    kind: str
    #: The axis its entries are along, and their labels; None and [] for a scalar.
    axis: str | None
    entries: list[str]
    #: `sample` or `progress`, and the values it may be asked for by name.
    role: str
    fields: list[str]
    #: How its records, one per batch, are combined into an analysis's result; None: not combined. Where that
    #: comes from: `config` (the session file's `data_recorder`), `override` (chosen with
    #: `/presentation/analysis/combine`), `mixed` (the analyses shown do not agree: `combine` is None), None.
    combine: str | None
    combine_source: str | None
    #: The strategies it can be combined by.
    combines: list[str]
    #: The axis of a tensor that holds its samples; None: none, or not a tensor.
    sample_axis: str | None
    #: The most records (one per batch) any one analysis shown has of it.
    batches: int
    #: The analysis session file a choice of its strategy is made for; None: the analyses shown ran several.
    session_file: str | None
    #: The quantity weighing its values (None: 1 each); the quantities it is the weight of.
    weight: str | None
    weighs: list[str]
    #: How many of the analyses shown recorded it.
    analyses: int
    #: Its entries' axes each apart, with their labels (`axis` and `entries` flatten them); [] for a scalar.
    axes: list[EntryAxisView]


class AnalysedWithView(FromDomain):
    """A combination of the analysis's own settings a run was analysed with (`presentation.AnalysedWith`)."""

    #: The analysis's own settings by name, its own seed among them.
    settings: dict[str, Any]
    checkpoints: list[int]


class AnalysedRunView(FromDomain):
    """A training run whose checkpoints were analysed (`presentation.AnalysedRun`)."""

    launch: str
    experiment: str
    #: Its settings by name, seeds among them.
    settings: dict[str, Any]
    checkpoints: list[int]
    #: Each combination of the analysis's own settings it was analysed with, in the order first met.
    analysed_with: list[AnalysedWithView]
    #: The iterations its training was resolved to; None: not recorded where it was analysed.
    total_iterations: int | None


class AnalysisSettingView(FromDomain):
    """A setting the analyses differ in (`presentation.AnalysisSetting`)."""

    name: str
    #: `analysis` (the analysis's own) or `training` (its training run's).
    of: str
    values: list[Any]
    seed: bool


class AnalysisQuantitiesView(FromDomain):
    """What the analyses measured, and over what (`presentation.AnalysisQuantities`)."""

    analysis: str | None
    quantities: list[AnalysisQuantityView]
    runs: list[AnalysedRunView]
    settings: list[AnalysisSettingView]
    notes: list[str]
    #: The analysis launches whose analyses these are, in the order first met.
    launches: list[str]


_ANALYSIS_FIELD = Query(None, description="The value of each analysis over its batches: `mean`, `sum`, `min`, `max` "
                                          "or `last`; left out: by the quantity's combine strategy (refused with "
                                          "`combine_not_chosen` when it has none).")
_REPEATS = Query("newest", description="An analysis run again on a checkpoint: `newest` (its newest repeat stands "
                                       "for it) or `pooled` (every repeat's samples as one analysis's).")
_ANALYSIS = Query(None, description="Only the analyses that ran this analysis session file; left out: every one.")
_CHECKPOINTS = Body(None, embed=True, description="Only the analyses of these checkpoints, each a training run's "
                                                 "checkpoint as one analysis analysed it: its launch, experiment, "
                                                 "iteration and the analysis's own settings (as `analysed_with` "
                                                 "gives them); left out: every one. Sent by POST.")
_ALONG = Query("iteration", description="Where an analysis is placed along training: `iteration` (its checkpoint's "
                                        "training iteration) or `share` (that iteration's share of its run's "
                                        "training, 0 to 1).")


@domain_route(router, "/presentation/analysis/quantities", AnalysisQuantitiesView)
def presented_analysis_quantities(analysis: str | None = _ANALYSIS, compared: Compared = Depends()):
    """What the analyses compared measured, each quantity once; the training
    runs they analysed and the settings they differ in."""
    from naavik.presentation import analysis_quantities

    return analysis_quantities(compared.selection(), analysis=analysis, combines=_combines(compared.root))


def _combines(repository) -> dict:
    """The combine strategies chosen for the repository's analyses (`actions.combine_choices`)."""
    from naavik.launcher.actions.combine_choices import combine_choices

    return combine_choices(repository)


class CombineChoiceView(ApiModel):
    """How a quantity of the analyses of an analysis session file is combined
    over their batches, as chosen where results are shown: it stands in
    place of what the session file's `data_recorder` says."""

    #: The analysis session file, as its launches record it (`configs/probe.yaml`).
    session_file: str
    quantity: str
    #: `none`: not combined, whatever the session file says.
    combine: Literal["none", "mean", "sum", "min", "max", "last", "concat"]
    #: The scalar a `mean` weighs each value by; None: every value alike.
    weight: str | None = None
    #: The axis of a tensor that holds its samples; None: the one the session file says, if any.
    sample_axis: str | None = None


class CombineChoiceList(ApiModel):
    items: list[CombineChoiceView]


def _choices(chosen: dict, session_file: str | None = None) -> CombineChoiceList:
    return CombineChoiceList(items=[
        CombineChoiceView(session_file=file, quantity=quantity, **choice.as_json())
        for (file, quantity), choice in chosen.items() if session_file is None or file == session_file])


@router.get("/presentation/analysis/combine", response_model=CombineChoiceList)
def chosen_combines(request: Request,
                    session_file: str | None = Query(None, description="Only the choices for this analysis "
                                                                       "session file; left out: every one.")):
    """The combine strategies chosen for this repository's analyses."""
    return _choices(_combines(request.app.state.settings.repository), session_file)


class CombineChoiceChange(CombineChoiceView):
    """A choice set (`present`), or removed: what the session file says stands again (`combine` is then not read)."""

    combine: Literal["none", "mean", "sum", "min", "max", "last", "concat"] = "none"
    present: bool = True


@router.post("/presentation/analysis/combine", response_model=CombineChoiceList)
def choose_combine(body: CombineChoiceChange, request: Request):
    """Choose how a quantity of an analysis session file's analyses is
    combined over their batches, or remove the choice; the choices for that
    file now."""
    from naavik.launcher.actions.combine_choices import choose_combine as choose
    from naavik.presentation import PresentationError
    from naavik.quantities import CombineChoice

    choice = None
    if body.present:
        try:
            choice = CombineChoice(body.combine, body.weight, body.sample_axis)
        except ValueError as problem:
            raise PresentationError(str(problem)) from None
    return _choices(choose(request.app.state.settings.repository, body.session_file, body.quantity, choice),
                    body.session_file)


@domain_route(router, "/presentation/analysis/values", AnalysisValuesView)
def presented_analysis_values(
        quantity: str = Query(..., description="The quantity: a scalar's tag, a family's name, or a tensor's."),
        field: str | None = _ANALYSIS_FIELD, repeats: str = _REPEATS, analysis: str | None = _ANALYSIS,
        entry: str | None = Query(None, description="Only this entry of a quantity with an axis (a family's key, "
                                                    "a tensor's label)."),
        along: str = _ALONG, checkpoints: list[AnalysedCheckpoint] | None = _CHECKPOINTS,
        compared: Compared = Depends()):
    """`quantity` of the analyses compared: a cell per analysis, checkpoint
    and entry, with its value and what it says over its samples."""
    from naavik.presentation import analysis_values

    return analysis_values(compared.selection(), quantity, field=field, repeats=repeats, analysis=analysis, entry=entry,
                           along=along, checkpoints=checkpoints, combines=_combines(compared.root))


def _experiment_analysis(mission: str, experiment: str, reading: Reading):
    """An experiment's latest session as the one analysis it is: whether it
    still runs or has ended, read on its host."""
    from naavik.launcher.actions.experiments import analysis_of
    from naavik.presentation import RecordedAnalysis

    session = _experiment_session(mission, experiment, reading)
    known = analysis_of(mission, experiment, **reading.arguments)
    source = known.source or {}
    iteration = source.get("iteration")
    return RecordedAnalysis(session, known.session_file, (str(source.get("mission", "")), str(source.get("experiment", ""))),
                            iteration if isinstance(iteration, int) else 0, mission, experiment)


def _experiment_session(mission: str, experiment: str, reading: Reading):
    """An experiment's latest session as `naavik.presentation` reads it: its
    events where they are, on its host."""
    from naavik.launcher.actions.experiments import experiment_events
    from naavik.presentation import RecordedSession

    from naavik.launcher.actions.experiments import experiment_file

    found = experiment_events(mission, experiment, **reading.arguments)
    return RecordedSession(experiment, found.session_dir, store=found.store, host=str(found.host),
                           read_file=lambda path: experiment_file(mission, experiment, path,
                                                                  **reading.arguments).content)


@domain_route(router, "/presentation/experiment/curves", list[CurvesUpdateView])
def presented_experiment_curves(
        mission: str = Query(..., description="The launch, by its ID."),
        experiment: str = Query(..., description="The experiment, by its name."),
        quantity: list[str] = Query(..., description="A scalar quantity (its tag) whose curve to give (repeatable)."),
        cursor: list[str] = Query([], description="The cursor of each quantity's curve shown, in the quantities' "
                                                  "order (empty: none); only what changed since is given."),
        first_iteration: int | None = Query(None, description="The first iteration shown."),
        last_iteration: int | None = Query(None, description="The last iteration shown."),
        max_points: int = Query(DEFAULT_POINTS, description="The most points a line is drawn with."),
        reading: Reading = Depends()):
    """The curves of one experiment's latest session, read on its host: one
    answer per quantity, as `/presentation/curves` gives it; 404 until its
    session has started."""
    from naavik.presentation import Budget, IterationRange, curves_update

    session = _experiment_session(mission, experiment, reading)
    cursors = cursor + [""] * (len(quantity) - len(cursor))
    return [curves_update([session], each, since or None, iterations=IterationRange(first_iteration, last_iteration),
                          budget=Budget(points=max_points)) for each, since in zip(quantity, cursors)]


@domain_route(router, "/presentation/experiment/quantities", list[QuantityView])
def presented_experiment_quantities(mission: str = Query(..., description="The launch, by its ID."),
                                    experiment: str = Query(..., description="The experiment, by its name."),
                                    reading: Reading = Depends()):
    """What one experiment's latest session recorded, read on its host."""
    from naavik.presentation import quantities

    return quantities([_experiment_session(mission, experiment, reading)])


class ValueLineView(FromDomain):
    """Values against an x (`presentation.ValueLine`); None: not finite there."""

    name: str
    x: list[float]
    y: list[float | None]


class ValueCellsView(FromDomain):
    """A grid of values, row by row, and the range its colours span (`presentation.ValueCells`)."""

    rows: int
    columns: int
    values: list[float | None]
    low: float
    high: float
    #: The names of the axes down the rows and across the columns (`row` and `column` unless declared).
    row_axis: str
    column_axis: str
    #: Each row's and column's label where declared (null: their index).
    row_labels: list[str] | None
    column_labels: list[str] | None


class ValueHistogramView(FromDomain):
    """Counts in equal bins (`presentation.ValueHistogram`)."""

    edges: list[float]
    counts: list[int]
    nonfinite: int


class ValueImageView(FromDomain):
    """Pixels: base64 of width × height × 4 bytes (RGBA), row by row (`presentation.ValueImage`)."""

    width: int
    height: int
    rgba: str
    low: float
    high: float


class ValueScatterView(FromDomain):
    """Points of two or three coordinates and what colours them (`presentation.ValueScatter`)."""

    x_axis: str
    y_axis: str
    #: Null: the points are 2-D.
    z_axis: str | None
    x: list[float | None]
    y: list[float | None]
    z: list[float | None] | None
    #: What the colours say (null: no colour); a label per point (classes) or a number per point (a scale).
    colour_by: str | None
    labels: list[str] | None
    #: The labels, as they first appear.
    label_order: list[str]
    shades: list[float | None] | None
    #: How many points were recorded (more than shown, when thinned).
    recorded: int
    #: Each point's path (an analysed run's places along training, in order); null: no paths.
    paths: list[str] | None


class ValuePictureView(FromDomain):
    """A picture as it was recorded: base64 of a PNG file (`presentation.ValuePicture`)."""

    width: int
    height: int
    png: str


class ValueTableView(FromDomain):
    """Rows of cells under column names (`presentation.ValueTable`)."""

    columns: list[str]
    rows: list[list[Any]]
    total_rows: int


class RecordedValueView(FromDomain):
    """A recorded tensor, table or picture as a view draws it (`presentation.RecordedValue`)."""

    quantity: str
    kind: str
    iteration: int
    iterations: list[int]
    shape: list[int]
    dtype: str | None
    columns: list[str] | None
    view: str
    views: list[str]
    at: list[int]
    lines: list[ValueLineView]
    cells: ValueCellsView | None
    histogram: ValueHistogramView | None
    image: ValueImageView | None
    table: ValueTableView | None
    scatter: ValueScatterView | None
    picture: ValuePictureView | None
    notes: list[str]
    #: Of a quantity combined over an analysis's batches (`/presentation/analysis/combined`): the strategy and how
    #: many batches it combines; null each: one iteration's value.
    combine: str | None
    batches: int | None


class DifferenceView(FromDomain):
    """How far two tensors are apart (`presentation.Difference`)."""

    elements: int
    differing: int
    nonfinite: int
    greatest: float
    mean: float


class ComparedTableView(FromDomain):
    """Two tables row by row (`presentation.ComparedTable`)."""

    key_column: str | None
    #: (name, whether it is numbers in both).
    columns: list[tuple[str, bool]]
    #: (key, A's cells, B's cells, A − B per column).
    rows: list[tuple[str, list[Any], list[Any], list[float | None]]]
    total_rows: int
    only_a: list[str]
    only_b: list[str]


class ValuesComparedView(FromDomain):
    """One quantity of two experiments at an iteration both recorded it (`presentation.ValuesCompared`)."""

    quantity: str
    iteration: int
    iterations: list[int]
    a: RecordedValueView | None
    b: RecordedValueView | None
    difference: RecordedValueView | None
    summary: DifferenceView | None
    table: ComparedTableView | None
    notes: list[str]


@domain_route(router, "/presentation/experiment/value", RecordedValueView)
def presented_experiment_value(
        mission: str = Query(..., description="The launch, by its ID."),
        experiment: str = Query(..., description="The experiment, by its name."),
        quantity: str = Query(..., description="The tensor, table or picture recorded, by its name."),
        iteration: int | None = Query(None, description="The iteration it was recorded at (its latest when left out)."),
        view: str | None = Query(None, description="What it is drawn as: line, heatmap, image, histogram or table "
                                                   "(the suggested one when left out)."),
        at: list[int] = Query([], description="The index of each leading axis the view does not draw."),
        bins: int = Query(30, description="A histogram's bins."),
        low: float | None = Query(None, description="With `high`: the range colours, grey levels or bins span."),
        high: float | None = Query(None),
        across: str | None = Query(None, description="A table drawn as lines: the column on x (the row number when left out)."),
        column: list[str] = Query([], description="A table's columns drawn, or the one counted, or a scatter's "
                                                  "coordinates (repeatable)."),
        colour_by: str | None = Query(None, description="A scatter: the table's column, or another quantity recorded "
                                                         "at the same iteration (one value per point), its points are "
                                                         "coloured by."),
        reading: Reading = Depends()):
    """A tensor, table or picture one experiment's latest session recorded,
    read on its host and given as `view` draws it (a picture: as it is)."""
    from naavik.presentation import recorded_value

    return recorded_value(_experiment_session(mission, experiment, reading), quantity, iteration=iteration, view=view,
                          at=at, bins=bins, over=None if low is None or high is None else (low, high),
                          across=across, columns=column or None, colour_by=colour_by)


@domain_route(router, "/presentation/analysis/combined", RecordedValueView)
def presented_analysis_combined(
        quantity: str = Query(..., description="The quantity: a scalar's tag, a family's name, a tensor's or a table's."),
        analysis: str | None = _ANALYSIS,
        view: str | None = Query(None, description="What it is drawn as: line, heatmap, image, histogram, scatter or "
                                                   "table (the suggested one when left out)."),
        at: list[int] = Query([], description="The index of each leading axis the view does not draw."),
        bins: int = Query(30, description="A histogram's bins."),
        low: float | None = Query(None, description="With `high`: the range colours, grey levels or bins span."),
        high: float | None = Query(None),
        across: str | None = Query(None, description="A table drawn as lines: the column on x (the row number when left out)."),
        column: list[str] = Query([], description="A table's columns drawn, or the one counted, or a scatter's coordinates."),
        compared: Compared = Depends()):
    """`quantity` of the one analysis compared (narrow to it: its launch and
    its experiment), combined over its batches by its strategy: one value of
    its own shape (`mean`, `sum`, `min`, `max`, `last`), or every value kept
    (`concat`). Refused with `combine_not_chosen` when nothing says a
    strategy."""
    from naavik.presentation import combined_value

    return combined_value(compared.selection(), quantity, analysis=analysis, combines=_combines(compared.root), view=view,
                          at=at, bins=bins, over=None if low is None or high is None else (low, high), across=across,
                          columns=column or None)


@domain_route(router, "/presentation/experiment/values-compared", ValuesComparedView)
def presented_experiment_values_compared(
        mission: str = Query(..., description="A's launch, by its ID."),
        experiment: str = Query(..., description="A's experiment, by its name."),
        other_mission: str = Query(..., description="B's launch."),
        other_experiment: str = Query(..., description="B's experiment."),
        quantity: str = Query(..., description="The tensor, table or picture both recorded, by its name."),
        iteration: int | None = Query(None, description="An iteration both recorded it at (the latest when left out)."),
        view: str | None = Query(None, description="What two tensors are drawn as."),
        at: list[int] = Query([], description="The index of each leading axis the view does not draw."),
        bins: int = Query(30, description="A histogram's bins."),
        reading: Reading = Depends()):
    """One quantity of two experiments: two tensors on one scale with A − B,
    two tables matched row by row, two pictures side by side."""
    from naavik.presentation import compared_values

    return compared_values(_experiment_session(mission, experiment, reading),
                           _experiment_session(other_mission, other_experiment, reading), quantity,
                           iteration=iteration, view=view, at=at, bins=bins)


# -- charts of the analyses' values (`naavik.presentation.charts`, `chart_rules`; spec §12) ------------


class ChartMeasureView(FromDomain):
    """What a chart measures (`presentation.ChartMeasure`)."""

    quantity: str
    #: The value of each analysis (`mean`, `min`, `max`, `last`); null: the first its role has.
    field: str | None
    #: One entry of a quantity with entries; null: every entry (its axes then coordinates of the chart).
    entry: str | None
    #: `previous` or `final`: how far it moved within each analysed run, every entry together; null: itself.
    change: str | None
    #: `l2` or `relative`.
    distance: str
    #: The measure said: `acc`, `norm/fc1`, `norm: change from the previous checkpoint`.
    name: str


class ChartCoordinateView(FromDomain):
    """A coordinate of a chart's analyses and what the chart does with it (`presentation.ChartCoordinate`)."""

    name: str
    #: `place`, `setting` or `entries`.
    of: str
    ordered: bool
    values: list[Any]
    #: `kept`, `series`, `point`, `held`, `averaged` or `pooled`.
    treatment: str
    held: Any


class ChartStatisticView(FromDomain):
    """One measure at one point, each analysis there counting once (`presentation.ChartStatistic`)."""

    analyses: int
    mean: float | None
    deviation: float | None
    low: float | None
    high: float | None


class ChartPointView(FromDomain):
    """A point of a series (`presentation.ChartPoint`)."""

    #: Its value of each kept coordinate, in the chart's `keep` order.
    at: list[Any]
    #: Its place along training when the place is a point of the series (a path's order); else null.
    place: float | None
    measures: list[ChartStatisticView]


class ChartSeriesView(FromDomain):
    """The analyses that share every series coordinate's value (`presentation.ChartSeries`)."""

    name: str
    settings: dict[str, Any]
    points: list[ChartPointView]
    histogram: ValueHistogramView | None


class AnalysisChartView(FromDomain):
    """A chart of the analyses' values (`presentation.AnalysisChart`)."""

    measures: list[ChartMeasureView]
    keep: list[str]
    coordinates: list[ChartCoordinateView]
    series: list[ChartSeriesView]
    #: Each measure's least and greatest value shown (null: none).
    ranges: list[tuple[float, float] | None]
    bins: int | None
    along: str
    repeats: str
    notes: list[str]


class ChartFieldView(FromDomain):
    """A coordinate or a measure a chart can place in a slot (`presentation.ChartField`)."""

    name: str
    #: `coordinate` or `measure`.
    kind: str
    #: A coordinate: `place`, `setting` or `entries`; a measure: `value` or `entries`.
    of: str
    ordered: bool
    values: list[Any]
    axes: list[str]
    fields: list[str]
    #: A measure's combine strategy (the value it has when none is asked for by name); None: nothing says one.
    combine: str | None


class ChartFieldsView(FromDomain):
    """Every coordinate and measure on offer for charts of the analyses (`presentation.ChartFields`)."""

    fields: list[ChartFieldView]


class ChartOfferView(FromDomain):
    """Whether a field placed in a slot can still make a chart, and if not why (`presentation.ChartOffer`)."""

    field: str
    one_value: bool
    slot: str
    fits: bool
    reason: str | None


class ChartCheckView(FromDomain):
    """What the picks placed in slots make (`presentation.ChartCheck`)."""

    complete: bool
    #: `spread`, `against`, `lines`, `categories`, `path`, `grid` or `surface`; null while incomplete.
    form: str | None
    #: What to ask `/presentation/analysis/chart` for.
    measures: list[ChartMeasureView]
    keep: list[str]
    reason: str | None
    offers: list[ChartOfferView]


_MEASURES = Body(None, embed=True, description="What the chart measures: 1 to 3, each a quantity with its value, one "
                                              "entry or every entry, or its change along training.")


@domain_route(router, "/presentation/analysis/chart", AnalysisChartView)
def presented_analysis_chart(
        measures: list[ChartMeasure] | None = _MEASURES,
        keep: list[str] | None = Body(None, embed=True, description="The coordinates on the chart's axes (at most "
                                                                    "two): `place along training`, a setting, an "
                                                                    "axis of a measure's entries."),
        held: dict[str, Any] | None = Body(None, embed=True, description="Coordinates held at one value each."),
        averaged: list[str] | None = Body(None, embed=True, description="Settings averaged over, each analysis "
                                                                        "counting once."),
        bins: int | None = Body(None, embed=True, description="One measure counted in this many equal bins per "
                                                              "series; null: points."),
        repeats: str = _REPEATS, analysis: str | None = _ANALYSIS, along: str = _ALONG,
        checkpoints: list[AnalysedCheckpoint] | None = _CHECKPOINTS, compared: Compared = Depends()):
    """A chart of the analyses compared: its measures at each value of the
    coordinates kept, every other coordinate held, averaged or a series."""
    from naavik.presentation import analysis_chart

    return analysis_chart(compared.selection(), measures or (), keep or (), held=held, averaged=averaged or (),
                          bins=bins, along=along, repeats=repeats, analysis=analysis, checkpoints=checkpoints,
                          combines=_combines(compared.root))


@domain_route(router, "/presentation/analysis/chart-fields", ChartFieldsView)
def presented_chart_fields(analysis: str | None = _ANALYSIS, compared: Compared = Depends()):
    """Every coordinate and measure on offer for charts of the analyses compared."""
    from naavik.presentation import analysis_quantities, chart_fields

    return chart_fields(analysis_quantities(compared.selection(), analysis=analysis, combines=_combines(compared.root)))


@domain_route(router, "/presentation/experiment/combine", list[AnalysisQuantityView])
def presented_experiment_combine(request: Request, mission: str = Query(..., description="The launch, by its ID."),
                                 experiment: str = Query(..., description="The experiment, by its name."),
                                 reading: Reading = Depends()):
    """How each value one analysis experiment's latest session recorded is
    combined over its batches (as `/presentation/analysis/quantities` says
    it), read on its host, while it runs too."""
    from naavik.presentation import analysis_quantities

    return list(analysis_quantities(_experiment_analysis(mission, experiment, reading),
                                    combines=_combines(request.app.state.settings.repository)).quantities)


@domain_route(router, "/presentation/experiment/values", AnalysisValuesView)
def presented_experiment_values(
        request: Request, mission: str = Query(..., description="The launch, by its ID."),
        experiment: str = Query(..., description="The experiment, by its name."),
        quantity: str = Query(..., description="The quantity: a scalar's tag, a family's name, or a tensor's."),
        entry: str | None = Query(None, description="Only this entry of a quantity with an axis."),
        reading: Reading = Depends()):
    """`quantity` of one analysis experiment's latest session combined over
    the batches it has recorded so far, a cell per entry, as
    `/presentation/analysis/values` gives it. Refused with
    `combine_not_chosen` when nothing says a strategy."""
    from naavik.presentation import analysis_values

    return analysis_values(_experiment_analysis(mission, experiment, reading), quantity, entry=entry,
                           combines=_combines(request.app.state.settings.repository))


@domain_route(router, "/presentation/experiment/combined", RecordedValueView)
def presented_experiment_combined(
        request: Request, mission: str = Query(..., description="The launch, by its ID."),
        experiment: str = Query(..., description="The experiment, by its name."),
        quantity: str = Query(..., description="The quantity: a scalar's tag, a family's name, a tensor's or a table's."),
        view: str | None = Query(None, description="What it is drawn as: line, heatmap, image, histogram, scatter or "
                                                   "table (the suggested one when left out)."),
        reading: Reading = Depends()):
    """`quantity` of one analysis experiment's latest session combined over
    the batches it has recorded so far, as `/presentation/analysis/combined`
    draws it."""
    from naavik.presentation import combined_value

    return combined_value(_experiment_analysis(mission, experiment, reading), quantity, view=view,
                          combines=_combines(request.app.state.settings.repository))


@domain_route(router, "/presentation/experiment/chart-fields", ChartFieldsView)
def presented_experiment_chart_fields(mission: str = Query(..., description="The launch, by its ID."),
                                      experiment: str = Query(..., description="The experiment, by its name."),
                                      reading: Reading = Depends()):
    """Every coordinate and measure on offer for charts of one experiment's
    latest session batch by batch: `batch`, each family's axis, and each
    number it recorded."""
    from naavik.presentation import batch_fields

    return batch_fields(_experiment_session(mission, experiment, reading))


@domain_route(router, "/presentation/experiment/chart", AnalysisChartView)
def presented_experiment_chart(
        mission: str = Query(..., description="The launch, by its ID."),
        experiment: str = Query(..., description="The experiment, by its name."),
        measures: list[ChartMeasure] | None = _MEASURES,
        keep: list[str] | None = Body(None, embed=True, description="The coordinates on the chart's axes (at most "
                                                                    "two): `batch`, an axis of a measure's entries."),
        held: dict[str, Any] | None = Body(None, embed=True, description="Coordinates held at one value each."),
        bins: int | None = Body(None, embed=True, description="One measure counted over the batches in this many "
                                                              "equal bins per series; null: points."),
        reading: Reading = Depends()):
    """A chart of the numbers one experiment's latest session recorded, batch
    by batch, read on its host: each value as recorded, nothing combined."""
    from naavik.presentation import batch_chart

    return batch_chart(_experiment_session(mission, experiment, reading), measures or (), keep or (), held=held, bins=bins)


@domain_route(router, "/presentation/chart-check", ChartCheckView)
def presented_chart_check(
        fields: ChartFields | None = Body(None, embed=True, description="The fields on offer, as "
                                                                        "`/presentation/analysis/chart-fields` gave them."),
        placed: dict[str, ChartPick] | None = Body(None, embed=True, description="What is placed in each slot "
                                                                                  "(`x`, `y`, `z`, `colour`)."),
):
    """What the picks placed in slots make, and for every field and slot
    whether it can still make a chart (reads nothing)."""
    from naavik.presentation import check_chart

    return check_chart(fields or ChartFields(()), placed or {})
