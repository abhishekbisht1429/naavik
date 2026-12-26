# Comparing experiments

[← Docs](../README.md) · [Project README](../../README.md)

You can compare any experiments: from one launch or several, made from one
mission file or from different ones. A comparison starts from **what each
experiment ran**, and it looks at the meaning of each setting, not just at
paths in a file. It names where each value comes from, so you can see why
two experiments differ.

## Configs compared by what they mean

`naavik.comparison.config_comparison(configs)` compares the sessions the
experiments ran. It compares the settings, not the files' text:

- **Component by component.** A component is matched by its instance name
  (`optimizer`, `logger#train`), wherever the session lists it: at the top
  level or under a group. So two layouts of one session compare equal. A
  component one experiment has and another lacks is **one difference**: a
  fact of its own, *the `other_model` entry*, there or not. Its settings are
  compared only among the experiments that have it, and those equal wherever
  it is **come with it**: they are listed once, and never tell an experiment
  with the component from one without, however many they are. Where a
  binding names the component (`role_bindings: {model: other_model}`, or a
  component's `dependency_bindings`), the binding is what differs: a
  component that took another's place is then one difference,
  `role_bindings.model: fine_tuned_model → other_model`. With no binding
  between them, one removed and one added are two.
- **Defaults filled in.** A setting a session leaves out is compared as its
  default. So a value set to its default is no difference. The defaults
  are those **the launch kept in its receipt**: what its own code filled in
  when it was launched ([what an experiment ran](#what-an-experiment-ran)).
  A launch whose receipt keeps none gets the defaults of its repository's
  catalog **as the code is now**; when that catalog cannot be read, nothing
  is filled in and the comparison says why.
- **Numbers as numbers.** `1e-3` equals `0.001`, and `1` equals `1.0`, but
  `true` is not `1`. Lists are compared whole.
- **Ignored:** what differs between experiments by construction, namely
  each experiment's own folder (`session_config.sessions_dir`) and the
  rendezvous address and port a launch picks for `ddp`.

The answer lists every component and which experiments have it. It also
lists every setting (each a *fact*, addressed as mission files address
it, such as `optimizer: optimizer.kwargs.lr`), split into those that
**vary**, those all the experiments **share**, and those that come with a
component not all of them have (`within`). Each experiment's value
comes with its origin. A setting filled in from its default has the origin
`default`.

## The same configuration

Experiments are **the same configuration** when they are equal in every
setting but the seed. Their seeds then make them replicates.
`naavik.comparison.same_configuration(comparison)` groups them. This works
across launches: two launches of one recipe on hosts whose named paths
differ (`${path:datasets}` is `/here/datasets` on one host and
`/there/datasets` on the other) still pair. A path filled in when launched
is compared as its file writes it. Checkpoint references are compared as
they resolved, so two experiments starting from different checkpoints are
never one configuration.

## `naavik compare`

```
naavik compare TARGET... [--metric TAG[:min|:max]] [--fetched DIR]
                         [--repository PATH] [--json]
```

A TARGET is one of these:

- an experiment: `experiment:<launch ID>/<group>/<recipe>/<number>`;
- a launch: `launch:<ID>`, or the ID alone, meaning its experiments;
- a tag: `tag:<name>`, the experiments the
  [tag](tags.md#what-a-tag-selects) selects in the checkout at
  `--repository`;
- a config file of that checkout: `file:<path>`, the experiments under it
  in the graph of what was made from what. A mission file stands for the
  experiments of every launch made from it; a session file for the
  experiments that ran it, as their receipts say (still those of a mission
  file that has stopped running it since); a file sessions include for the
  experiments of the session files that include it.

The command prints:

1. **What differs**, each experiment's value with where it comes from.
2. **What comes with a component** not every experiment has.
3. **The experiments of the same configuration**, apart from the seed.
4. **What they all share.**

`--json` gives all of it, as the bridge's `/comparisons/config` does.

When their runs are here (where they ran, or fetched copies in `--fetched`,
by default where `naavik fetch` run here puts them), it then prints **how
they did**:

1. **Each configuration's score** by `--metric` (by default a held-out
   metric their runs write, better the way its name suggests): the mean of
   its finished runs, and how far they lie apart.
2. **The best**, and the configurations it is not clearly better than.
3. **The verdict between each configuration and those it differs from
   least**, with what else may explain it.
4. **What each setting does**: over the pairs that differ in it alone, how
   often each value is better, and how often past the noise.

A difference counts by the rule the mission page's overview uses
([when a difference counts](../guide/08-missions.md)). With `--json` this is
under `outcome`, which is left out when no run is here. Experiments of any
launches can be compared this way: the same code makes a mission's overview
from all of its launches' experiments.

## Whatever is chosen, one view

A mission's overview and a comparison of chosen experiments are one answer,
asked two ways: of a mission file (its launches), or of **targets**
(`experiment:`, `launch:`, `tag:`), whatever files they were launched from.
Launches of one file keep the numbers that file's page gives them; launches
of several files are numbered among those compared, and each says its file.

Beside the configs and the scores, `naavik.comparison.records` gives what
each experiment's runs recorded: its **code** (the commit; whether with
uncommitted changes), **where** it ran, its **environment** (python, torch,
CUDA, the packages' hash, the framework's version and commit), its
**devices**, and its **cost** over every run of it (resumes and restarts:
how many, their hours, GPU-hours, how the latest ended). The environment and
devices are its latest run's.

All of it is read on this machine: where a launch ran, or its fetched copy.
A launch that is not here is named (`here` false in the overview,
`not_here` in the sessions' summary and the records), so a page shows what
it has and offers to fetch the rest. Nothing is asked of another host.

## Sides

Whatever can be picked in the graph can be put on a side and compared with
another: runs, launches, tags, mission files, session files, the files
sessions include.

```
naavik compare --side NAME=TARGET[,TARGET...] --side NAME=TARGET[,TARGET...]
               [--baseline NAME] [--step N] [--metric TAG[:min|:max]]
               [--fetched DIR] [--repository PATH] [--json]
```

A side stands for the experiments under its targets. The first side is the
baseline unless `--baseline` names another; each other side is read against
it.

**How two sides are related** is read off the graph before anything is
compared, and is said first:

| They are | Meaning |
|---|---|
| side by side | both hang under something: a launch, a mission file, a session file, a file both include |
| one part of the other | a run against the launch or file it is of |
| overlapping | some runs are named by both |
| a stage | one's launch was trained from, or analyses, the other's |
| the same | both stand for the same runs |
| apart | nothing in the checkout joins them |

**Sides share no run.** A run two sides name counts on the side that names
it most closely: a run against its launch reads as the run against the rest
of the launch. Named by sides that only overlap, it counts on neither.

**What differs** is each setting that differs among them, with every side's
values and the file that sets each one: the session file, a file it
includes, or the mission file whose recipe overrides or sweeps it. A setting
is the same on every side, different between sides that each have one value
of it, or varying inside a side. Only sides that differ in one thing alone
can say what that thing does.

**How the side did** depends on what meets what:

| What meets what | How it is read |
|---|---|
| one configuration against one | the verdict, by the rule the overview uses |
| a run and the rest of what it is part of | where it sits: ahead of how many, past the noise of how many, and its nearest neighbours |
| a set against a set whose configurations pair up, each pair differing in the same thing alone | pair by pair: in how many the side is ahead, in how many past the noise, and the median gain |
| sets that do not pair up | the verdict between the best of each, marked as picked: the more were tried, the luckier the best looks |

A mean over unlike configurations is never given as a result.

A **session file** on a side is compared as it is written now, whether
anything ran it. Two files nobody ran compare by what they say. A run
against the session file it ran also says what the run changed from the
file.

Among more than two sides, each setting that differs says **who agrees**:
the sides in groups having the same of it (`agree: quick, hot | slow` at the
prompt; `groups` in the answer), and each component the sides do not agree
on says the same for all its settings. The control room also lays the sides'
**components** over each other as one graph (`/comparisons/components`): a
component every side has, one only some have, and the arrows between them
(what each needs, reads, brings along or wraps), each side's worked out from
the session file it picks or the session its first run ran.

**Mission files** compare as plans (`/comparisons/plans`): line by line,
a job matched by its name, a recipe by its name, an override or a varied
setting by the setting it names, each line with every side's value and who
agrees. A side's plan is the mission file it picks as written now, or, of a
side that is one launch, the mission file as that launch ran it: two launches
of a file edited in between show the edit. `naavik compare --side` prints the lines
that differ after the sides, when two sides or more have a plan.
The control room also gives the two texts line by line
(`/comparisons/text-difference`: two config files as written now, or the
mission files two launches ran).

Analyses are not read as alternatives to the training they analyse: score
the training's runs by what the analysis recorded instead
([the mission page](../guide/08-missions.md)). `--step N` reads no verdict
further than step N, for runs of different lengths.

## What an experiment ran

When a launch is made, its receipt records each experiment's resolved
session: the session with its includes merged and the mission's overrides,
sweep values and checkpoints written in. This session is what the
experiment ran, and it is kept as it was, whatever changes in the files
afterwards. `naavik.comparison.effective_config("experiment:<launch
ID>/<group>/<recipe>/<number>")` gives that session, and **where each value
comes from**:

| Origin | The value comes from |
|---|---|
| `vary` | the recipe's sweep (`jobs.G.recipes[R].vary[i]` in the mission file) |
| `checkpoint` | the recipe's `from_mission`: the path of the checkpoint it starts from |
| `override` | the recipe's `overrides[i]` |
| `session` | the experiment's session file |
| `include` | a file the session file includes |
| `launch` | was filled in when it was launched: a host's named paths (`${path:NAME}`), dataset roots, checkpoint references |
| `default` | was left out, and its default is filled in when compared |

Origins are worked out by **attribution**. The mission file and the session
file (with its includes) are read at the commit the launch runs. Each value
is then given to the last layer that wrote its place: the sweep, then the
checkpoint, then the overrides, else the file that sets it (when the value
is still the file's), else the launch.

A launch does this once, when it is made, and **keeps the answer in its
receipt**, with two more things: each session file as written (what the
experiments changed is counted from it), and what the code filled in where
the session says nothing (each component's defaults, and `session_config`'s,
as the launch's own code check reports them). What ran can then be compared
later without the repository as it was at that commit, and whatever the code
has become since.

Three limits:

- **Launches made before receipts recorded sessions** have no session to
  compare. The comparison says so.
- **Launches made before receipts kept origins** are attributed when asked,
  from git. When their repository or commit is gone, the session is still
  known, but where its values come from is not. The comparison says why.
- **Launches whose receipt keeps no defaults** (made before receipts did, or
  with the code check off) get the defaults of their repository's code as it
  is now. `naavik compare` says which it used.
