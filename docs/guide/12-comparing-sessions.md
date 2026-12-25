# Comparing Sessions

[← Docs](../README.md) · [Project README](../../README.md)

After a sweep you have many sessions, each in its session directory with
its recorded metrics and the config it ran with. `summarize` reads them
all and writes one report: the hyperparameters that differ between the
sessions, each metric you ask for, and the sessions that differ only in
their seed grouped into mean ± std. It works the same on local sessions, on
a launch directory, and on results brought back with
[`naavik fetch`](08-missions.md#11-getting-results-back).

It compares **sessions**, not runs: a session resumed or extended is several
runs (launches of the engine) but one session directory, and one row
([the terms](../concepts/missions-sessions-runs.md)).

A session's metrics come from two places:
- its events: [`data_recorder`](../reference/builtin-components.md#data_recorder),
  on by default, records the optimizer's values and the `scalars.values` you
  name in it as `session.metrics` events (in the session's `events.jsonl`); a
  value recorded at another cadence (a validation hook's) is recorded by an
  instance of its own (`data_recorder#validation`), and its events are read
  with the others';
- its TensorBoard files, when it uses the
  [`tensorboard`](../reference/builtin-components.md#tensorboard) resource
  with [`tensorboard_summaries`](../reference/builtin-components.md#tensorboard_summaries).

Both name a value the same way (`optimizer/last_loss`,
`optimizer/lr/group_0`, `optimizer/grad_norm`, `optimizer/completed_steps`,
and each named value, a mapping's entries as `name/key`), so a session
recording only events compares with one recording TensorBoard files. When a
session has both, a tag its TensorBoard files have is read from them (as
before events were read; they are usually written more often), and a tag
only its events have is added and listed in its problems. TensorBoard files
are read only where `tensorboard` is installed (`naavik[tensorboard]`);
elsewhere the session's problems say they were not read.

A long session's `events.jsonl` is mostly progress and log messages; only
its `session.metrics` events are decoded, and a session read before (the
bridge, a comparison asked again) reads only what was appended since. Both
kinds of reading are remembered up to two million points, those read
longest ago forgotten first.

## A first report

```bash
naavik summarize results/ \
  --metric train/loss:min --metric val/accuracy:max --sort val/accuracy
```

`results/` here holds one `sessions_dir` per learning rate and seed
(`results/lr0.001/seed41/session_<timestamp>/`, ...). The report (Markdown,
on standard output unless you pass `-o FILE`) starts with what it compared
and then has four sections:

```text
## Seed groups

| group | optimizer.optimizer.kwargs.lr | sessions | seeds | train/loss last | train/loss best | val/accuracy last | val/accuracy best |
|---|---|---|---|---|---|---|---|
| G1 | 0.001  | 3 | 41, 42, 43 | 0.5 ± 0.01 (n=3) | 0.5 ± 0.01 (n=3) | 0.772727 ± 0.00455 (n=3) | 0.772727 ± 0.00455 (n=3) |
| G2 | 0.0005 | 3 | 41, 42, 43 | 0.8 ± 0.01 (n=3) | 0.8 ± 0.01 (n=3) | 0.636364 ± 0.00455 (n=3) | 0.636364 ± 0.00455 (n=3) |

## Sessions

| session | group | optimizer.optimizer.kwargs.lr | session_config.rng_seed | extended | attempts | train/loss last | ... |
|---|---|---|---|---|---|---|---|
| lr0.001/seed41/session_20261031_104100 | G1 | 0.001 | 41 | - | 1 | 0.49 @ 1000 | ... |
...

## Shared settings

    ddp.world_size = 1
    optimizer.optimizer.kind = adamw
    session_config.max_iterations = 1000

Not compared (ignored keys): `session_config.sessions_dir`, `ddp.master_addr`, ...

## Problems

None.
```

- **Seed groups**: the sessions whose settings are equal except for the
  seed, with the mean ± sample standard deviation of each value over the
  group and the number of sessions it is over.
- **Sessions**: one row per session. The hyperparameter columns are only
  the settings that differ between the sessions compared; `value @ step`
  gives the step a value was logged at.
- **Shared settings**: every setting equal in all sessions, so the report
  says what was held fixed. When some sessions have no readable
  `config.yaml`, the section says so first: the settings are equal in the
  sessions with a config and unknown for the ones named.
- **Problems**: anything that makes a number less than it looks (below).
  Nothing is dropped or averaged over without appearing here.

## What is compared: sessions

Each session directory, `<sessions_dir>/session_<timestamp>/`, is one
session. The session writes its config to `config.yaml` there, and the
`tensorboard` resource writes its events to `Tensorboard_tensorboard/`
inside it (one directory per instance, `Tensorboard_tensorboard_<suffix>/`,
whose tags are then prefixed with the directory name).

A root can be a `sessions_dir`, any directory above several of them, a single
session directory, a launch directory, or a launch's fetched copy.
`--runs RUN` (repeatable) adds the session directories of a
[recorded run](13-run-registry.md) by its run id, so no root is needed:
`naavik summarize --runs 01M7KMT17KHK --runs 01M7KMT4A2T9`.
`--mission LAUNCH` (a launch's ID or its receipt; repeatable) adds a launch:
its launch directory when it ran on this machine (also [under an earlier
hostname](08-missions.md)), else its copy fetched by
`naavik fetch` (in [the project's fetched
directory](08-missions.md#where-fetched-launches-are-kept); `--fetched DIR`
for another place). It never downloads: a launch not fetched yet is an error saying so.
Several roots go in one report; each session's id then starts with its
root's name:

```bash
naavik summarize results/baseline results/sweep-2 --metric loss:min
```

A session's id is its path below the root. A launch's experiment is called
by its name, `<job>/<recipe>/<NNN>`, and its varied values from
`variant.json` are columns too, labelled like the mission file
(`optimizer:optimizer.kwargs.lr`). `--include GLOB` and `--exclude GLOB`
choose sessions by id.

## The values

`--metric TAG` reports the tag's last value. `TAG:min` or `TAG:max` also
reports its best value, the lowest or highest; the direction is never
guessed from the tag's name. `--last-n N` adds the mean of the last N
points, which is steadier than a single last value for a noisy loss; a
value among them that is not finite is left out of that mean and counted
(the mean is NaN only when none of them is finite).
`--tags GLOB` adds every tag matching it (`--tags 'optimizer/*'`). With no
`--metric` and no `--tags`, every scalar tag is reported, last value only.
`--sort TAG` orders groups and sessions by the best value of a `--metric`
with a direction.

Every point is read. TensorBoard's own reader keeps a sample of 10 000 points
per tag and, when a step goes backwards, drops later points without a word;
`summarize` reads the event files itself.

To look at the same sessions in TensorBoard itself,
`naavik.reporting.sources.tensorboard_command` gives the command to run,
each session under its name (`tensorboard --logdir_spec name:dir,...`); the
control room's comparison page shows it to copy. Nothing is served for you:
TensorBoard has no sign-in, so whoever runs it decides where it listens.

**Resumed sessions.** A resume is a new run of the same session: it adds a
new event file to the same writer directory (and a new writer to its
`events.jsonl`) and writes again the steps after the checkpoint it started
from. The files are ordered by when they were
written and merged by step, the later attempt winning: the values you get
are the ones the finished session actually went through. The `attempts`
column shows how many launches (runs) the session had and how many steps the
later ones rewrote.

**Extended sessions.** A session continued with `--extend-session` has
`config_extension_<timestamp>.yaml` files, counted in `extended`. Its
hyperparameters are the ones in `config.yaml`, that is the latest; the
earlier ones applied to the first part of the session.

## Seed groups

Sessions are grouped when every compared setting is equal except the seed
keys, by default `session_config.rng_seed`. Give other seeds with
`--seed-key` (repeatable; it replaces the default):

```bash
naavik summarize results/ --metric loss:min \
  --seed-key session_config.rng_seed --seed-key data_manager:seed
```

A seed key is a config path (`resources.data_manager.seed`) or, like a
`vary` address in a mission file, `component:path`: the path inside that
component's entry, wherever the entry is listed in each session's config
(the top level or a `resources`/`hooks`/`steps` group). `vary` values match
either form.

A seed key that no session has is an error, so a misspelt key does not turn
every session into a group of one. `--no-seed-groups` reports sessions only.
The report shows, rather than hides:

- a group of one session (no standard deviation, `n=1`);
- members whose metric ends at different steps (an unfinished or extended
  session), whose last values are not from the same iteration;
- two members with the same seed, which counts one configuration twice;
- non-finite values (a diverged session): shown in the session's row, left
  out of `best`, of the mean of the last N points and of the group
  statistics, and counted.

Every number of a report is computed with the same operators the control
room's charts are (`naavik.summaries`): a report and a chart of the same
sessions say the same.

A seed the report does not know about, such as a data manager's own seed
left at different values, simply separates the sessions: it shows up as a
column, so you can see why.

## Which settings are compared

Settings are compared by their path in `config.yaml`: `optimizer.optimizer.kwargs.lr`,
list items as `steps[0]`, and a key that is not a plain name quoted, as in
`["projection_head#student"].out_dim`. A setting one session has and another
does not is a column, `absent` where it is missing. Values of different
types are different (`1`, `1.0`, and `true` are three values).

Some settings differ between sessions by construction and are not compared:
`session_config.sessions_dir` (every experiment of a launch has its own) and the rendezvous
`ddp.master_addr` / `ddp.master_port` (the engine picks a free port at
every launch), at the top level or in a `resources` group. `ddp.world_size`
is compared: it changes the global batch size. `--ignore-key PATH` adds a
path (and everything under it) to these; `--no-default-ignores` compares
the defaults too.

**The code is compared too.** When some session's code is known, each
session gets a setting `code`: the commit it ran (12 characters), marked
`(snapshot)` for a working tree run as a snapshot, or `(dirty)` for a session
run outside naavik whose uncommitted changes were not kept. A launch's
experiment's comes from its `record.json` (next to `variant.json`), one run
outside naavik from the [run registry](13-run-registry.md), matched by its
session directory. Sessions on different code are never one seed group: a
group's spread is then seed noise, not a code change. The runs of a mission's
launches (`--mission`, and the control room's charts) are the exception: they
are grouped as the mission's overview groups them, by what each experiment's
receipt says it ran, so a band on a chart holds exactly a dot's runs. There
one configuration run on two commits is one group, whose `code` cell says
`varies` (the JSON report lists each value under `varies`), and the overview
marks it. Other `--seed-key` or `--ignore-key` choices keep the rule above. A session whose code
was not recorded (from before these records) shows `unknown`; when no
session's code is known, the report is as it was. `--ignore-key code` leaves
the code out. A config that has a `code` setting of its own is reported as a
problem and the code is not compared.

**So is the config file**: a setting `config`, the session file each
experiment was made from (every launched experiment records it; before
2026-12-10, only those of launches whose recipes used more than one, with a
recipe's `config_file:` or `config_files:`), under the same rules (`unknown`
when not recorded, `--ignore-key config` to leave it out), except that
sessions that did not record theirs are not parted by it from sessions that
agree on one: it is compared when the recorded files differ, or when every
session recorded its own.

**Notes are shown, not compared.** A session whose launch has a note
(`naavik launch --session --note`, a mission file's `note`), or whose run record has one
(`naavik run --note`),
gets it in a `note` column of the sessions table (and `note` in JSON), only
when some session has one. Sessions with different notes still share a seed
group.

### Analysis launches: compared by their training

The experiments of an analysis launch ([`from_mission`](08-missions.md#analysing-another-missions-checkpoints-from_mission))
differ in the checkpoint each one analyses, a path no two sessions share.
The path itself is not compared. What trained the checkpoint is compared in
its place:

- `source <label>`: each value the source experiment varied, labelled as in
  the training mission file (`source optimizer:optimizer.kwargs.lr`);
- `source iteration`: the checkpoint's iteration, so checkpoints from
  different points of training (`checkpoint: all`) are never one group.

Analyses of runs from launches that varied different settings (one launch
varied the seed, another fixed it in its file) are compared by every one of
them: each analysis task keeps the config its checkpoint was trained with
(`source.training_config` in its `record.json`, from the checkpoint's
manifest), and a `source <label>` its own launch did not vary, or a seed key,
is read from there. Only where the sources differ in it: a value every
source has alike is no column and not listed as shared, and a record written
before tasks kept the config (it has none) is not parted from newer ones
that agree with it.

The source's training seed is a seed (`source session_config.rng_seed`, or
whatever `--seed-key` names). Analyses of training sessions that differ only
in their seed therefore form one group, with the mean ± std over the
training seeds:

```text
## Seed groups

| group | source optimizer:optimizer.kwargs.lr | sessions | seeds | test/acc best |
|---|---|---|---|---|
| G1 | 0.001 | 2 | 41, 42 | 0.912 ± 0.004 (n=2) |
| G2 | 0.01  | 2 | 41, 42 | 0.874 ± 0.010 (n=2) |

## Sessions

| session | group | source experiment | source optimizer:optimizer.kwargs.lr | source session_config.rng_seed | ... |
|---|---|---|---|---|---|
| eval/test/000 | G1 | probe/lr/000 | 0.001 | 41 | ... |
| eval/test/001 | G1 | probe/lr/001 | 0.001 | 42 | ... |
```

Each session's seeds are its own (`session_config.rng_seed` of the analysis
session) and its source's. The `seeds` cell leaves out a seed equal in every
session of the group (here the analysis session's own), since it tells them
apart no more than the group does; a repeated seed is still found on all of
them (see [Problems](#problems-and---strict)). `source
iteration` equal in every session is listed under the shared settings. The
sessions table has a `source experiment` column (and `source` in JSON),
shown, not compared. `--ignore-key "source iteration"` (or any `source ...`
name, quoted, as the report writes it) leaves one out. A record that does
not say where its checkpoint was written is compared by the checkpoint's
path, and the report says so.

## Problems and `--strict`

The **Problems** section lists, among others: a truncated or corrupt event
file (with the byte it stopped at; what came before is kept), event files in
no session directory, a session without `config.yaml` (its hyperparameters
are `unknown`, and it is grouped with no other session), a tag missing in
some sessions, and the group problems above. With `--strict` the command
exits with status 1 when there are any, for scripts that must not go on with
a doubtful comparison. Options that cannot be met, such as a `--metric` no
session writes (the error lists the tags that exist), exit with status 2 and
write nothing.

## In the control room

`naavik bridge` shows the same report in a browser, on its **Comparisons**
page (or **Compare sessions** on a launch's page, or with runs picked on the
runs page). Pick launches and runs, type metrics as on the command line
(`loss:min`), and turn seed groups on or off; the address keeps all of it, so
a comparison can be bookmarked or sent. The page shows the seed groups and
the sessions as tables (click a metric's header to order by it, best first),
the shared settings, and the problems, and below them each metric's curves:
a line per session and, for each seed group, its mean with a ±std band and a
lighter min-max band. A long curve is thinned for drawing (its highest and
lowest points kept) and the page says so. It refreshes while sessions run.
When the sessions are [analyses](#analysis-launches-compared-by-their-training)
of checkpoints from more than one point of training (`source iteration`
differs), an **Across checkpoints** section comes before the curves: for each metric, its
value (last, best, mean of the last N, or mean of all its values, for an
analysis that goes through many batches; picked there) against the
iteration of the checkpoint analysed, a line per other setting that differs
(a seed group's mean, with a ±std band), so how a trained model's analysis
changes over its training is read at a glance.

That is the page's **Outcomes**. Launches' experiments (not recorded runs)
can be looked at through other lenses too, picked above the tables and kept
in the address; a graph [tag](../concepts/tags.md) can be picked beside
launches, for the experiments it selects, whatever launches they are of:

- **Overview**: the [mission overview](08-missions.md) of what is picked,
  whatever mission files its launches are of: their configurations on the
  ring or as a tree, each scored, the best and the way to it, the selected
  one with its runs and curves, what each setting does. A mission's own
  Overview tab is this view of every launch of its file.
- **Config**: what their configs differ in, by what they mean
  ([comparing](../concepts/comparing.md)): a column per group of the same
  configuration (*G1*, its experiments under it), each setting that differs
  under its component, each value with where it comes from (*vary*,
  *override*, *session file*, *default* when filled in). The components not
  every one has come first; what comes with such a component, and what all
  share, are folded below.
- **Code & environment**: what their runs recorded: the commit, the host,
  python, torch, CUDA and the packages, the framework's version, the devices.
- **Cost**: over every run of each (resumes and restarts): how many, their
  hours and GPU-hours, how the latest ended.

A column says the value its experiments agree on, else *varies (n)* (the
values its tooltip); what adds up (runs, hours) is summed over them. The
metrics and seed groups above belong to Outcomes and show with it.

Like the command, it reads only what is on this machine. A launch that ran
elsewhere and is not fetched yet is named with a "Fetch its metrics" button:
it is the Fetch operation of the launch page with what a comparison needs
only, every experiment's files but its checkpoints and logs (`naavik fetch
LAUNCH --state all --checkpoints none --no-logs`). It deletes nothing, is
small and can be repeated, so one click starts it, with nothing to confirm;
its plan is shown first only when something is wrong with it (a warning,
nothing to fetch, or it did not start). The mission overview's **Fetch**
buttons are the same. Once it succeeds the page compares again. A launch read from a copy says so,
with where it ran and when it was last fetched; the copy is not refreshed by
itself, so "Fetch again" brings what the experiments wrote since.

## Other formats and Python

`--format csv` writes one table, `--table groups` (the default) or
`--table sessions`, with every number in full and a column per statistic,
for a spreadsheet. `--format json` writes everything: groups, sessions with
their attempts, shared settings, and problems. The JSON keys are `sessions`,
`session` (each one's id), and `unknown_config_sessions`; for one release it
also carries the same values under the earlier keys `runs`, `run`, and
`unknown_config_runs`. The report is never written into a session directory.

The same is available from Python:

```python
from naavik.reporting import (
    discover_sessions, render_markdown, summarize_sessions,
)

discovery = discover_sessions("results/baseline", "results/sweep-2")
summary = summarize_sessions(discovery, ["train/loss:min", "val/accuracy:max"], last_n=5)
for group in summary.groups:
    stats = group.stats[("val/accuracy", "best")]
    print(group.hyperparameters, stats.mean, stats.std, stats.n)
print(render_markdown(summary))
```

Every option of the command line is described in the
[CLI reference](../reference/cli.md#session-summaries).

---

**See also:** [Running missions](08-missions.md) for
producing and fetching sweeps;
[Every run is recorded](13-run-registry.md) for the runs behind each session.
