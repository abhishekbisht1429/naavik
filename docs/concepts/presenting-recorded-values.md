# Presenting what sessions record

[← Docs](../README.md) · [Project README](../../README.md)

A session records values while it runs. `naavik.presentation` reads them
wherever they were recorded, reduces them to what can be shown, and gives
**presentations**: data with what it means, for a renderer to draw. The
control room draws them; a notebook or a script can too. A presentation has
no colours and names no chart library.

Today it presents **curves**: one scalar quantity of several sessions over
iterations. The comparison table and the curves of the Comparisons page are
still `naavik.reporting`'s ([Comparing sessions](../guide/12-comparing-sessions.md));
tensors, tables and the scalars that only TensorBoard files hold are not
presented yet.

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
presentation.quantities(sessions)                # each scalar, tensor and table, by name
presentation.provenance(summary, sources)        # each session's campaign, mission file, launch, experiment
```

`quantities` lists what the sessions recorded: a `Quantity` per name with
its kind (`scalar`, `tensor`, `table`), how many sessions record it, how
many values or files there are and the iterations they span; a tensor's
shape and element type, a table's columns, and the chart its config
suggests. Tensors and tables are listed from the `session.data_saved`
events of their files; their values are not presented yet.

`provenance` places each session: the launch whose directory (or fetched
copy) holds it, the mission file and campaign that launch's receipt records,
and its experiment, `<job>/<recipe>/<NNN>`. `sources` is where the launches
are read (`reporting.sources.mission_sources`). A session run without a
launch has none of these. `tree` nests the sessions under campaign, mission,
launch, job, recipe and experiment.

## Curves

```python
from naavik import presentation
from naavik.reporting import discover_sessions, summarize_sessions

summary = summarize_sessions(discover_sessions("runs"))
sessions = presentation.recorded_sessions(summary)       # each with its seed group
shown = presentation.curves(sessions, "optimizer/last_loss")
```

`Curves` has a **line** per session and a **band** per seed group (the
sessions that differ only in their seed, as the summary groups them).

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

## What changed since

Curves carry a `cursor`. Asking with it gives only what changed:

```python
update = presentation.curves_update(sessions, "optimizer/last_loss", shown.cursor)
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
`/presentation/quantities` and `/presentation/provenance`.

## How values are combined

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
