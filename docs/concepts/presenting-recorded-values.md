# Presenting what sessions record

[← Docs](../README.md) · [Project README](../../README.md)

A session records values while it runs. `naavik.presentation` reads them
wherever they were recorded, reduces them to what can be shown, and gives
**presentations**: data with what it means, for a renderer to draw. The
control room draws them; a notebook or a script can too. A presentation has
no colours and names no chart library.

It presents scalars as **curves** (one quantity of several sessions over
iterations) and **across** (one value per session against a setting the
sessions differ in), and a recorded **tensor, table or picture** as a line, a grid, a
histogram, an image or rows. The comparison table is still
`naavik.reporting`'s ([Comparing sessions](../guide/12-comparing-sessions.md)).

## What is recorded, and where it sits

Every recorded value has three coordinates:

- **what** it is: its *quantity* (`optimizer/last_loss`, `acc`,
  `class_accuracy/class_1`);
- **where** it came from: its session (and, above it, the experiment, job,
  launch, mission and campaign it belongs to);
- **when**: the session's *iteration*.

A step never talks to the presentation: it returns values, and the session
file names the ones to record under
[`data_recorder`](../reference/builtin-components.md#data_recorder). A number
(or a dict of numbers: one quantity per entry, `name/key`) named under
`scalars` becomes a `session.metrics` event, and that is where curves read
it from:

```python
@reads("logits", "labels")
@writes("class_accuracy")
@step("class_report")
class ClassReport(Step):
    def run(self, session, logits, labels):
        ...
        return {"class_0": 0.91, "class_1": 0.78}       # two quantities
```

```yaml
class_report: {}
data_recorder:
  scalars: {call_every: 10, values: {class_accuracy: class_accuracy}}
```

A resumed run records the iterations after its checkpoint again. At each
iteration the value recorded last is the one presented.

## What was recorded, and where it comes from

```python
from naavik import presentation

selection = presentation.Selection(launches=("sweep-20261203-101500-ab12cd3",))
presentation.quantities(selection)               # each scalar, tensor and table, by name
presentation.provenance(selection)               # each session's campaign, mission file, launch, experiment
```

A `Selection` says which sessions: those of `launches` (by ID; read where
they ran when that is this machine, else from their fetched copy), of
recorded `runs`, and under `directories`; `include` and `exclude` narrow
them, and `seed_groups` says whether sessions that differ only in their
seed form a group. It is all a user of the package gives: how sessions are
found and read is the package's own. What cannot be presented raises
`PresentationError` (`NotFetched` for launches that ran elsewhere and have
no copy here).

`quantities` lists what the sessions recorded: a `Quantity` per name with
its kind (`scalar`, `tensor`, `table`), how many sessions record it, how
many values or files there are and the iterations they span; a tensor's
shape and element type, a table's columns, and the chart its config
suggests, and `views`, what it can be drawn as. Tensors and tables are listed
from the `session.data_saved` events of their files, and each file is read in
the format its event names (`naavik.data_files`: `npy`, `csv`; another format
is another `DataFileFormat` there, with nothing here to change).

`provenance` places each session: the launch whose directory (or fetched
copy) holds it, the mission file and campaign that launch's receipt records,
and its experiment, `<job>/<recipe>/<NNN>`. A session run without a
launch has none of these. `tree` nests the sessions under campaign, mission,
launch, job, recipe and experiment.

## Curves

```python
selection = presentation.Selection(directories=("runs",))
shown = presentation.curves(selection, "optimizer/last_loss")
```

`Curves` has a **line** per session and a **band** per seed group (the
sessions that differ only in their seed).

**Buckets.** Iterations are shown in buckets. When every line fits the
budget (`Budget(points=2000)`: the most points a line is drawn with), a
bucket is one iteration and every recorded value is shown. A longer line is
shown in buckets of a power of two iterations, each named by its first
iteration (`start`) and saying its count, mean, lowest and highest value
(with the iteration of each), and first and last value. A spike therefore
stays visible however far the line is reduced, and `notes` says what was
reduced. Values that are not finite are left out and counted.

**Bands.** In each bucket a member of the group counts **once**, by its mean
there, however many values it recorded. The band says how many members have
a value (`seeds`), the mean and the sample standard deviation of their
means, the lowest and highest of their means, and the lowest and highest
value any member recorded. Ten zeros of one seed and a single 10 of another
give a mean of 5, not the 10/11 of the eleven values together: a band is
variation across seeds, not across recorded values. With every value shown
(buckets of one iteration) it is the band `reporting.curves` gives.

**A range.** `iterations=IterationRange(3, 90)` shows only those iterations.
A bucket the range cuts is summarised from its values inside the range, so
a spike just outside it is not shown.

**TensorBoard files.** A session that has TensorBoard files is presented as
reports show it: for a tag those files have, their points. Such a tag has no
place in a store to continue from, so an update of it is a reset when its
points changed. A tag only the session's events have is read on from them.

## One value per session, against a setting

```python
shown = presentation.across(selection, "acc", "optimizer.optimizer.kwargs.lr", field="best", best="max")
```

`Across` takes one value per session (`field`: its `last` value, its `best`
with `best="min"` or `"max"`, `mean_last_n` with `last_n`, or `mean`, the
mean of all its finite values; a mean leaves out the values that are not
finite and a note says how many) and places it
at the session's value of `x`, a setting the sessions differ in: a
hyperparameter by its config path, or `source iteration`, the training
iteration of the checkpoint an analysis session analysed. There is a line
per combination of the other settings. Sessions that differ only in their
seed are on one line, and at each x every session counts once: the point
says how many, their mean, sample standard deviation, lowest and highest.
A session without the value, or without a number for x, is left out and
said in `notes`.

**A session on another host.** A `RecordedSession` may carry its event
`store` (and the `host` it is on) instead of being a directory here. Its
events are then read where they are, only the bytes appended since the last
read. This is how the control room shows a running experiment's curves:
`GET /api/v1/presentation/experiment/curves?mission&experiment&quantity&cursor`
(a quantity and its cursor repeatable), and
`/presentation/experiment/quantities` for what it recorded.

## Analyses of a training's checkpoints

An analysis session analysed one checkpoint of one training session, and
went through *samples* doing it: the batches of a test set, or one sample
when it ran a single iteration. Its values of a quantity are reduced over
those samples to one summary per *entry* of the quantity: one for a scalar,
one per key for a family, one per index for a tensor. A tensor's declared
sample axis and the session's iterations are its samples together, so a
batch recorded inside one value, or one value per iteration, is the same
analysis.

```python
from naavik.presentation import PLACE_ALONG_TRAINING as PLACE, ChartMeasure

cells = presentation.analysis_values(selection, "acc")              # a cell per analysis and checkpoint
lines = presentation.analysis_chart(selection, [ChartMeasure("acc")], [PLACE])            # through training
grid = presentation.analysis_chart(selection, [ChartMeasure("norm")], [PLACE, "layer"])   # entries x checkpoints
moved = presentation.analysis_chart(selection, [ChartMeasure("norm", change="previous")], [PLACE])
```

- `analysis_values` gives an `AnalysisValues`: a cell (`AnalysisCell`) per
  analysis, checkpoint and entry, with the `value` asked for and what the
  analysis says over its samples: how many it counts (`samples`) and left
  out (`nonfinite`, `missing_weight`), their `mean`, `deviation`, `low` and
  `high`, the analysis session shown and how many `repeats` there are.
- `analysis_chart` gives an `AnalysisChart`, every chart of these values as
  one expression: 1 to 3 measures at each value of the coordinates it
  keeps (the place along training, a setting, an axis of a quantity's
  entries). A point is the analyses that differ only in a seed, the
  analysis's own or the training's, each counting once: its spread is
  across those analyses, not over any one's samples. A coordinate not kept
  is a series (a setting, or an entry axis), held at one value, or averaged
  over; each says which. Through training, a quantity with an axis has a
  series per entry, or keeps the axis too (entries x checkpoints). A
  measure with `change="previous"` or `"final"` is how far an analysis of
  one training session stands from the checkpoint before or from its last,
  every entry of the quantity together (`distance`: `l2` or `relative`).
  Two or three measures with nothing kept are values against each other, a
  run's points one path in order; `bins` counts one measure in a histogram
  per series.
- `chart_fields` and `check_chart` say what can be charted and what a
  placement of fields in the slots `x`, `y`, `z` and `colour` makes, in
  any order, or which rule it breaks.

**What a value is: the combine strategy.** An analysis records a quantity
once per batch; its *combine strategy* says how those records become its
one value: `mean`, `sum`, `min`, `max` or `last` (or `concat`: every value
kept, below). The strategy is said where the quantity is recorded
(`data_recorder`'s `combine`; a `weight` alone says `mean`, and
`role: progress` alone says `last`), or chosen where results are shown: a
`CombineChoice` per analysis session file and quantity, passed as
`combines`, stands in place of what was recorded (`CombineChoice("none")`:
not combined, whatever was recorded). Nothing else picks one: asking for a
quantity's value with no `field` and no strategy raises `CombineNotChosen`,
and analyses that disagree on a quantity's strategy are refused until a
choice settles it. A request may still name the value it wants itself
(`field`). A mean is weighed by the weight the quantity declares (a batch's
size for a batch's mean), so a smaller last batch counts for what it is; a
value whose weight was not recorded is left out of the mean and counted,
never given a weight of 1; a sum is the plain sum of the records. What a
quantity declares -- its strategy, its role, its weight, that its dict is a
family, a tensor's axis names, labels and sample axis -- is read from the
session's `session.quantities_declared` event
([`data_recorder`](../reference/builtin-components.md)); nothing is
inferred from a name or a shape, and analyses that do not agree on a
quantity's axis or role are refused.

```python
from naavik.quantities import CombineChoice

chosen = {("configs/probe.yaml", "loss"): CombineChoice("mean", weight="batch_size")}
cells = presentation.analysis_values(selection, "loss", combines=chosen)
whole = presentation.combined_value(one_analysis, "scores", combines={
    ("configs/probe.yaml", "scores"): CombineChoice("concat", sample_axis="image")})
```

`combined_value` gives one analysis's quantity combined over its batches as
`recorded_value` gives a value recorded at one iteration, drawn by the same
views. A reducing strategy gives one value of the quantity's own shape (a
tensor's samples and its batches together are what is combined, so its
sample axis is left out). `concat` keeps every value: a number per batch as
the numbers in order, a family as a row per batch, a tensor's batches
joined along its sample axis, a table's rows appended (a table has no other
strategy). A `concat` of more values than are read when presenting is
refused, saying what to do (a reducing strategy, or a `summaries` section);
it is never sampled. The bridge keeps the choices made on its pages on its
own machine (`naavik.launcher.actions.combine_choices`: an event store
under the state directory, by repository, session file and quantity); the
sessions and the session file are not written to.

**Which session stands for an analysis.** Where an analysis stands is its
*placement*: which analysis it is (its session file and its own settings),
which training session, and which checkpoint. Sessions with one placement
are *repeats*: the same analysis run on the same checkpoint again. The
newest repeat stands for its placement, whole: a quantity it did not record
is absent there and said, never taken from an older repeat, which may have
run other code. `repeats="pooled"` takes every repeat's samples as one
analysis's instead. Analyses that differ in a setting of their own are
different analyses, never merged; those that differ only in a seed of
their own are separate analyses on one line. `across` with x
`source iteration` takes the newest repeat too.

**Three spreads, not one.** An analysis's `deviation` is over its own
samples. A point's deviation across checkpoints is across analyses, each
counting once, whatever each one's sample count. The variance of all their
samples pooled is neither. A presentation gives the first two under those
names and never one in place of the other.

A tensor of more than 2,000,000 values in one file is not reduced when
presenting: a session records its summary where it computes it
(`data_recorder`'s `summaries` section: the value reduced over its samples
on the session's own device, a summary per entry written). A quantity
recorded so is presented by every function above exactly as its samples
would be, and `recorded_value` draws it as the mean of each entry.

## A recorded tensor, table or picture

```python
session = presentation.RecordedSession("a", "runs/a/session_20261203_101500")
shown = presentation.recorded_value(session, "attention/l3", view="heatmap", at=[2])
compared = presentation.compared_values(session, other, "attention/l3")
```

`recorded_value` reads the file `data_recorder` wrote at an iteration (its
latest unless one is named) and gives it as `view` draws it; without a view,
as its config suggests or its shape does. `RecordedValue` says the view, the
views it could be drawn as, the iterations it was recorded at, and exactly
one of:

- `lines` (**line**): a tensor's values by index, a table's columns against
  the row number or another column (`across`, `columns`);
- `cells` (**heatmap**): a grid row by row with the range its colours span,
  its axes named as the recorder declared them (`row_axis`, `column_axis`,
  and a label per index when it gave them; by index otherwise);
- `histogram`: counts in `bins` equal bins, and how many values were left
  out (not finite, or outside `over`);
- `image`: pixels of a CHW (1, 3 or 4 channels) or HW tensor, `uint8` as it
  is, any other type scaled between its least and greatest value;
- `table`: rows of cells;
- `picture`: a picture the session drew (`data_recorder`'s `pictures`), as it
  was recorded: base64 of its PNG file and its size. It has no other view, and
  two sessions' pictures are compared side by side, with no difference;
- `scatter`: points of a tensor of N × 2 or N × 3, or of a table's two or
  three columns of numbers (`columns`; by default its first two), named by
  the declared labels of the tensor's last axis (x, y, z otherwise) or by
  the columns. `colour_by` colours them by a table's column or by another
  quantity recorded at the same iteration with one value per point: names,
  and whole numbers with few distinct values, as classes (`labels`), other
  numbers as a scale (`shades`).

A tensor of any rank is drawn as a line or grid of a slice: the view draws
the trailing axes and `at` fixes the leading ones at an index each. A file
here is read as it is used, so a slice reads only its part. Within the
budget a long line keeps its extremes, a large grid is pooled (each cell the
mean of a block), a long table is cut and a crowd of points past
`Budget.scatter_points` is thinned evenly, each point keeping its colour;
`notes` says which.

`compared_values` gives one quantity of two sessions at an iteration both
recorded it: two tensors on one scale and, when their shapes are equal,
A − B (its colours centred on 0) with how far apart they are; two tables
matched row by row, by a column of unique names when both have one. Two
sessions' points are given side by side, with no difference: the figure
draws them together.

The bridge serves these for experiments, read on their hosts, at
`/presentation/experiment/value` and `/presentation/experiment/values-compared`.

## What changed since

Curves carry a `cursor`. Asking with it gives only what changed:

```python
update = presentation.curves_update(selection, "optimizer/last_loss", shown.cursor)
shown = presentation.apply_update(shown, update)          # what curves(...) gives now
```

An update holds the buckets that hold a value recorded since the cursor,
each as it is now, to **replace** the ones shown by their `start`: a new
value changes the last bucket, a resumed run changes earlier ones. (Adding
new values to what is shown would keep a value a resume replaced.) A bucket
that holds nothing to show any more (a band's, when a resume recorded its
values again as not finite) is named in `removed`. An update is a
`reset`, holding everything, when the cursor is of other curves or the
buckets no longer mean what they did: a line outgrew its bucket width, or a
session's events are another file now.

The bridge serves the same at
`GET /api/v1/presentation/curves?quantity&first_iteration&last_iteration&max_points&cursor`
with the session selection of `/comparisons/summary`, as it serves
`/presentation/across?quantity&x&field&best`, `/presentation/quantities` and
`/presentation/provenance`.

## Figures in the control room

The control room draws every presentation with one module, `ui/figures`.
A page gives it a presentation and a label and gets a figure; the pages that
show an experiment's metrics, compared curves, values across checkpoints and
recorded tensors and tables all do. Every figure has the same controls:

- the wheel zooms and dragging pans (along x; with shift, along y; a grid
  along both; an image about the pointer);
- buttons zoom in and out, switch dragging to selecting the part to zoom to,
  and show everything again;
- a logarithmic y axis for curves and lines;
- under the pointer, a read-out of every series at that x, values first;
- a legend that hides and shows a series; a long curve has an overview strip
  of the whole run under it.

Zooming into a long curve asks for that range in full detail and draws it in
place of the reduced one. A reader's view (zoom, pan, hidden series) stays
when the data changes under it: a range is kept by iteration, so it stays
on the same iterations as a running curve grows. A long curve has a range
row under it: show earlier or later, everything, the last 1k, 10k or 100k
iterations, and, while the experiment runs, follow the latest (the arrow
keys, Home and End do the same). Each curve moves alone. An experiment
page's curves are in groups by their tag: `dct/kl` in `dct`, named `kl`
there (the optimizer's first, a tag with no `/` under "Other" last); a
group folds. A curve pinned (the pin by its name) is shown first, under
"Pinned", on every experiment page recording it; pins are kept in the
browser. A picture the session recorded is in the group its name says, after
that group's curves (`attention/map` in `attention`), pinned the same way. Under
it is an axis of the iterations it was recorded at, a tick each: drag along it or
press a place on it (the nearest recorded iteration is shown), or step with its
buttons, the arrow keys, Home and End; it shows the newest until another is
chosen, and **Follow latest** goes back to that while the experiment runs. The
wheel zooms into the picture and dragging moves it, kept from one iteration to
the next. The **Data** tab slides through any recorded value the same way.
Where a curve's values are not finite (a loss gone NaN), its line
breaks, a red mark along the bottom edge says where, a stretch with no finite
value is shaded, and the read-out there says how many; the x axis reaches the
last iteration recorded, finite or not. A running experiment's latest values
say "NaN", "+∞" or "−∞" in red ("—": not recorded); its stream writes such a
number as the string "NaN", "Infinity" or "-Infinity", which JSON can hold.
A figure's settings (the gear) choose how many points a line is
drawn with, how often a running or compared experiment is asked for new
values, and what a long running curve opens on; they are kept in the
browser.

A grid can also be drawn as a surface, its height and colour the value;
points of three coordinates are drawn in a box. A 3-D figure is turned by
dragging or the arrow keys, brought nearer by the wheel, seen from above,
the front or the side, and made taller or flatter. A scatter has a legend
of its classes (past eight, the rest together as "other") or a colour
scale; "Join in order" draws each class's points as a path, in the order
they were recorded. A browser without WebGL says it cannot draw 3-D
figures and keeps the flat ones. Colour does one job at a time: a fixed order
of hues for which series, one hue for how much, two hues either side of a
neutral zero for a difference.

## How it is put together

A user of the package sees `naavik.presentation` and nothing behind it.
Inside, each concern has one place, and each module uses only the ones
before it:

- `presentations` holds the types a presentation is given as: plain
  numbers and texts, no arrays;
- `reading` is the only module that knows how values are written to a
  session's events, and reads a data file through the format its event
  names (`naavik.data_files`);
- `selecting` is the only one that knows how sessions are found, compared
  and launched;
- `computing` names the summary operators everything is computed with;
- `field` is the algebra (where entries are, and how they are restricted,
  pushed forward, merged, gathered and lifted) and `series` one session's
  stream with its buckets; both know nothing of naavik;
- `expressions` composes each presentation from them (curves, bands,
  across), `values` the views of one tensor or table, `space` what was
  recorded and where it comes from;
- `updates` is the cursor of what was read and how an update is applied;
- `decoding` is the one place summaries become the plain numbers a
  presentation holds, so the one place that says an undefined statistic or
  a value that is not finite as nothing, never as a number.

Every statistic of recorded values -- a mean, a spread, an extreme, a
pooled grid, a histogram, a difference -- is computed by the summary
operators (`naavik.summaries`), an interface with more than one
implementation; this package holds arrays and arranges them, and does no
arithmetic on recorded values itself. A test keeps that so, and keeps
recording and presenting from importing each other: they share
`naavik.summaries` and `naavik.data_files`.

The control room's figures (`bridge-ui/src/ui/figures`) are put together
the same way. A presentation becomes a *scene* (`scenes.ts`): what is drawn
-- lines, bands, a grid, bars, dots -- with its axes, legend, colours and
read-out, and nothing of how. A *renderer* (`renderers/renderer.ts`)
draws a scene and is driven through a small view (zoom, follow, turn,
view from); the figure's controls, legend, read-out and range row are
React, its own. Each renderer is an adapter, the only file that imports
its drawing library: ECharts draws 2-D scenes (`echarts2d.ts`), three.js
3-D ones (`three3d.ts`), each loaded when first needed, and a test keeps
the libraries there. Another library is another adapter, kept honest by
one conformance suite (`e2e/figures-conformance.spec.ts`) that runs every
adapter in a real browser, under the bridge's content security policy, on
a test-only page (`lab/`); a library that needs `eval` fails it.


A presentation is computed with a few operators over *fields*
(`naavik.presentation.field`): values at coordinates, each entry holding a
summary (count, mean and spread, lowest and highest, first and last) that
can be merged with another in any order.

- `push_forward` gives every entry new coordinates and merges the entries
  that land together: putting iterations into buckets, dropping an axis and
  regrouping sessions by seed group are all this.
- `restrict` keeps some entries; `merge` combines two fields.
- `lift` reads a statistic out of every entry and enters it again as one
  value. It is how a session's mean in a bucket becomes one member of its
  seed group, and the one operator whose place in an expression changes
  the answer.

A line is the session's values pushed forward into buckets. A band is every
member's buckets lifted by their mean, then pushed forward onto the group.
