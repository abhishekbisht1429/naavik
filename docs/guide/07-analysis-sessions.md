# Analysis Sessions

[← Docs](../README.md) · [Project README](../../README.md)

An analysis session drives a model recovered from a training checkpoint through
the same component lifecycle a training session uses, with its own registry and
defaults. This page covers writing an analysis step, configuring the source
checkpoint, and running the result.

It assumes you have read [Resources, hooks, and steps](01-resources-hooks-steps.md)
and [Configuration](04-configuration.md).

## Writing an analysis step

Analysis sessions use the same resource, hook, step, context, and iteration
lifecycle as training sessions. Their effective registry combines shared
components with components registered using `session_type="analysis"`:

```python
from dataclasses import dataclass

from naavik.components import Step, configuration_schema, requires_resource, step


@dataclass(frozen=True)
class ReportConfig:
    output_path: str


@step("report", session_type="analysis")
@configuration_schema(ReportConfig)
@requires_resource("trained_model")
class ReportStep(Step):
    def run(self, session):
        model = self.get_dependency("trained_model").model
        # Analyze the model and write the report to self.cfg.output_path.
        ...
```

The built-in [generic steps](../reference/generic-steps.md) work in analysis
sessions too (see [Building an iteration](03-building-an-iteration.md) for how
they fit together): `load_batch` names the batch, and `forward`
calls `trained_model.model` without gradients, so a custom step can start
from the model's outputs:

```yaml
load_batch: {fields: [inputs, targets]}
forward: {args: [inputs], outputs: logits}
report: {output_path: ./report.json}   # a step that consumes the output
```

The `ReportStep` above accesses the model directly. To consume `logits`
instead, declare `@reads("logits")` and accept `logits` in its `run` method.

## Recording results

A step returns what it computes into the iteration context (`@writes`), and a
recorder named in the session file records it; a component never writes
results itself. [`data_recorder`](../reference/builtin-components.md#data_recorder)
(enabled by default) records each value in the section of its kind: numbers
under `scalars`, which appear in comparisons; tensors and tables under
`tensors` and `tables`, and figures the session draws under `pictures`, each written to a data file in the
session directory:

```yaml
data_recorder:
  scalars: {call_every: 1, values: {test/acc: accuracy}}
  tensors:
    call_every: 1
    values: {attention/l3: {key: attention_map, view: heatmap}}  # with a suggested chart
  tables:
    call_every: 1
    values: {layers/stats: layer_stats}                          # {column: values}
  pictures:
    call_every: 1
    values: {attention/map: attention_figure}                    # a matplotlib figure
```

In the control room, an experiment's page shows them in its **Data** tab as
they are written: a recorded value at an iteration (the newest unless you
slide to another on the axis under it), drawn as its `view` or as its shape suggests (a 1-D tensor as
a line, 2-D as a heatmap, CHW with 1, 3 or 4 channels as an image), and
switchable to the other charts that can draw it (a histogram with your
number of bins, a table, a heatmap as a surface); a tensor of more axes is
sliced, its leading axes chosen by sliders. Points -- a tensor of N × 2 or
N × 3, or a table's two or three columns of numbers -- can be drawn as a
scatter (three coordinates in 3-D), coloured by a column or by another
value recorded at the same iteration with one value per point, such as
class labels:

```yaml
    values:
      latent/pca: {key: latent_2d, view: scatter}   # N x 2 or N x 3
      latent/class: labels                          # N class ids, to colour by
``` Its **Files** tab lists the session's files on its host
(not checkpoints) and previews pictures, text and tensors; any file can be
downloaded, up to 50 MiB.

An experiment that analyses a checkpoint has a page without tabs: what it
recorded (its numbers, then this data) comes first, then its log, and its
files, attempts and records are under **Run details** (see
[an analysis experiment's page](08-missions.md#building-a-mission-file-in-the-control-room)).

### Saying what the numbers are

An analysis usually goes through a test set batch by batch, and what it
records at each iteration is one batch's result. The numbers alone do not
say that, so the recorder's entries do; what you declare decides how the
results are summarised across the checkpoints you analyse
([Presenting recorded values](../concepts/presenting-recorded-values.md#analyses-of-a-trainings-checkpoints)):

```yaml
data_recorder:
  scalars:
    call_every: 1
    values:
      test/acc: {key: batch_accuracy, weight: batch_size}   # a batch's mean, weighed by its size
      batch_size: batch_size
      norm: {key: layer_norms, family: layer}               # a dict: one value per layer
  summaries:
    call_every: 1
    values:
      activations:                                          # [batch, layer, unit]: too large to keep whole
        key: activations_per_sample
        axes: [sample, layer, unit]
        sample_axis: sample
```

- **`weight`**: a batch's mean stands for as many samples as the batch has.
  Name the scalar holding that count, and the mean over the test set is
  the samples' mean, whatever the size of the last batch. Without it every
  batch counts alike.
- **`family`**: a dict of numbers (a value per layer) is recorded as one
  name per key; declared a family, it is one quantity with a `layer` axis,
  shown as a grid of layers against checkpoints.
- **`axes`, `labels`, `sample_axis`** (tensors): what a tensor's axes are
  called, and which one holds the batch. Every sample then counts once, and
  the other axes are what the charts are laid out by.
- **`combine`**: how the quantity's records, one per batch, become the
  analysis's result: `mean`, `sum`, `min`, `max`, `last`, or `concat` (keep
  every value: a tensor's batches joined along its `sample_axis`, a table's
  rows appended). naavik assumes none: a quantity recorded without one has
  no single value per analysis until you choose one, here or on its page in
  the bridge (below). A `weight` already says `mean`, and `role: progress`
  already says `last`.
- **`role: progress`**: an analysis that fits something step by step (a
  probe trained on the checkpoint) declares `role: progress` for that
  quantity, whose last value is then its result.
- **`summaries`** in place of `tensors`: the value is reduced over its
  sample axis in the session, on its own device, and only a summary per
  entry is written. Its mean, spread and extremes are presented exactly as
  the samples' would be; the samples themselves are not kept.

### Combine over batches, on the pages

Every place the bridge shows an analysis's quantity has the same control,
**Combine over batches**, with the quantity's strategy:

- `config` beside it: the strategy comes from the session file
  (`data_recorder`'s `combine`, `weight` or `role`).
- Choosing another value makes an `override`: kept by the bridge on its own
  machine for that session file and quantity, used by every chart, table
  and overview of it, and removed by the arrow beside it (the session file
  then stands again). A mean can be given a `weight` (another recorded
  scalar), a tensor a `sample_axis`.
- `none`: the quantity is not combined. Its values batch by batch are still
  shown; a chart across checkpoints of it says `<name> has no combine; a
  chart across checkpoints needs one value per run` and offers the control.

### An analysis run's page

Its **Recorded** section is a tree round its root of the names of what it
recorded, split at `/`: `geometry/dice` and `geometry/iou` are `geometry`
with two branches, each part of a name on a circle of its own. Out from each
leaf goes the line of its batches, the first inmost, a ring at every batch
that recorded the value, and at its end how many did. Drag to move it; Ctrl
or ⌘ and the wheel, a pinch, or its buttons zoom: batches drawn as small dots
come apart into rings. It is as high as the screen leaves it. A branch clicked closes or opens.

- **A leaf clicked** adds its chart batch by batch below the tree (a tensor,
  table or picture: its viewer); clicked again, the chart goes. The chart has
  **Combine over batches** control and the combined result of each quantity on
  it, over the batches recorded so far while the analysis runs.
- **Add chart** opens the chart editor of the results page with `batch` in
  place of the iteration: a value against the batch, a dict's entries against
  the batch, values against each other (a point per batch), or a value's
  distribution over the batches. These are the values as recorded: nothing is
  combined in them.

## Configuring the source checkpoint

An analysis configuration is a session file like a training one. The shared
`trained_model` resource and the analysis `data_recorder` are default roots. Because the
trained-model resource has no default checkpoint, configure its checkpoint
path in the component mapping:

```yaml
session_type: analysis

session_config:
  rng_seed: 42
  sessions_dir: ./analysis-runs
  components_package: my_project.analysis_components
  device: cpu
  show_execution_graph: true

trained_model:
  model_checkpoint_path: ./sessions/session_.../checkpoints/<checkpoint-name>

report:
  output_path: ./analysis-runs/report.json
```

To analyse every checkpoint of a training launch instead of one, a mission
file's recipe can take them from it: one experiment per checkpoint, its path
written at `trained_model.model_checkpoint_path`, compared in summaries by
the training settings behind it. See
[`from_mission`](08-missions.md#analysing-another-missions-checkpoints-from_mission).

An analysis session takes no run length: it runs one pass. With an analysis
`data_manager` that is its data once, in order, an iteration per batch;
without one, its steps once. To go over something several times, loop inside
a step. `max_iterations` or `epochs` in an analysis file is not used (a
warning says so, and a later release refuses it)
([details](04-configuration.md#run-length-in-epochs)).

Because it is one pass, an analysis's progress is shown by stage and not by
iteration: its setup, the hooks and steps of an iteration in the order they
run, and its teardown. A run under the engine says these once, as a
`session.plan` event in its `events.jsonl` (how many iterations, and the
component ids of each part), and each `session.progress` event names the
stage it is at (`phase` and `component`). The bridge's pages draw them as a
strip ([an analysis experiment's page](08-missions.md)).

## Running an analysis

For direct execution, construct the concrete analysis subclass:

```python
from naavik.session import AnalysisSession


session = AnalysisSession(analysis_config)
```

Run it like any config:

```bash
naavik run my_project/analysis.yaml
```

To analyse every checkpoint of a launch's experiments at once, a mission
file's recipe takes them with
[`from_mission`](08-missions.md#analysing-another-missions-checkpoints-from_mission).

The configured `trained_model.model_checkpoint_path` must identify a framework
`TrainingSession` checkpoint, not a standalone model state dictionary. The
source session must expose a model through the `model` resource role, directly
or through a role binding, and that resource must
provide `to(device)` and `eval()`. During analysis setup, `trained_model` loads
the source session on CPU, moves the recovered model -- and every part it was
wired to, whether or not it holds the part as a submodule -- to the analysis
device,
places it in evaluation mode, and exposes it as `.model` -- a component that
declares `@requires_resource("trained_model")` reads it with
`self.get_dependency("trained_model").model`. Gradients remain available to
custom analysis steps for attribution, while the built-in `forward` step
defaults to `no_grad: true`; set it to `false` when its output needs gradients.
Analysis does not activate the training
checkpointer by default.

`layer_inspector` is an available opt-in building block for analysis `Step`s
that need per-layer activations — it automates layer discovery and
forward-hook lifecycle management, leaving interpretation of the captured
tensors (heatmaps or anything else) to the `Step`. See [`layer_inspector` in the
built-in component reference](../reference/builtin-components.md#layer_inspector)
for its configuration and API.

`trained_model` rebuilds only the model and what it was wired to, so a
component of the training run that no longer builds does not block analysis.
A single-file checkpoint from before 0.5.0 is read with unrestricted Python
deserialization; load one only from a trusted source.

---

**Reference:** the analysis built-ins — `trained_model`, the analysis
`data_manager`, and `layer_inspector` — are documented in the
[built-in component reference](../reference/builtin-components.md#analysis-built-ins).
