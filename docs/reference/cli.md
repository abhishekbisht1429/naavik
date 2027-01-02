# CLI Reference

[← Docs](../README.md) · [Project README](../../README.md)

Use `naavik` to run experiments and inspect their results. This page lists its
commands; the engine's own options, for a program of your own, are on
[Running the engine from Python](engine.md). For a walkthrough, start with
[your first run](../guide/00-naavik-first-run.md), then
[Running missions](../guide/08-missions.md).

## The `naavik` command

The package installs `naavik` for launching missions and reading results.
You can also use `navik` or `python -m naavik.cli`:


| Command | Does | Guide |
|---|---|---|
| `naavik init [--host NAME] [--hosts-file PATH] [--gpus all\|none\|N\|0,1] [--python-paths P] [--dry-run] [--yes]` | write the project file, a host for this machine, and the requirements file, for `naavik launch` (never overwrites; asks before adding to an existing hosts file) | [Your first run](../guide/00-naavik-first-run.md#launch-it-on-a-host) |
| `naavik update-requirements [--upgrade] [--extra NAME] [--extra-index-url URL] [--torch-build BUILD] [--dry-run] [--yes]` | make or refresh the pinned requirements files from `pyproject.toml`: the default one and one per torch build | [Setting up a project](../guide/10-mission-projects.md#making-it-naavik-update-requirements) |
| `naavik migrate-settings [--write] [--choose ID=VALUE] [--hosts-file PATH]` | show (or write) the hosts, project and mission files in their current form | [Earlier names](earlier-names.md#naavik-migrate-settings) |
| `naavik validate / render / launch MISSION_FILE` | check, preview, or launch a mission | [Running missions](../guide/08-missions.md) |
| `naavik run CONFIG [--override PATH=VALUE] [--note TEXT] [--debug]` | run the session of CONFIG here, in this process: one run, no launch | [Running a config](../guide/04-configuration.md#running-a-config) |
| `naavik run --resume-session SESSION_DIR` / `--resume-session-from-checkpoint CHECKPOINT` | continue a session from its latest checkpoint (said in the log), or from the checkpoint given | [Resume](../guide/05-checkpoints-and-resume.md#resume) |
| `naavik launch --session CONFIG [--override PATH=VALUE] [--note TEXT] [--gpus N] [--walltime T] [--detach] [--after LAUNCH]` | CONFIG as a mission of one experiment on a host, followed to its end | [`naavik launch --session`](../guide/08-missions.md#one-session-file-followed-naavik-launch---session) |
| `naavik validate / render / launch MISSION_FILE --job J --recipe J/R` | only part of a mission file | [Running missions](../guide/08-missions.md#5-checking-a-mission-validate-and-render) |
| `naavik validate MISSION_FILE --check-uploads` | read the copies from this machine for their content keys and sizes, as a launch does | [Running missions](../guide/08-missions.md#5-checking-a-mission-validate-and-render) |
| `naavik validate / render / launch ... --code-from commit\|working_tree` | run the commit you made, or the working tree as a snapshot, whatever `code_to_run` says | [Uncommitted work](../guide/08-missions.md#uncommitted-work-code_to_run-working_tree) |
| `naavik launches / status / logs / cancel / resume / fetch` | follow, stop, continue, and collect launches (`naavik missions` is the earlier name of `launches`) | [Running missions](../guide/08-missions.md#7-keeping-track-of-your-launches) |
| `naavik extend LAUNCH --override PATH=VALUE ... [--experiment NAME] [--checkpoint NAME=PATH] [--walltime T]` | continue finished experiments from their latest checkpoints with changed settings (the engine's extension rules), as a new attempt | [Extending finished experiments](../guide/08-missions.md#extending-finished-experiments-extend) |
| `naavik launches --all-hosts` | the launches on every host | [Every host at once](../guide/08-missions.md#every-host-at-once---all-hosts) |
| `naavik launches --analysing LAUNCH` / `--trained-from LAUNCH` | the launches analysing that launch's checkpoints / whose training starts from them (a fine-tune's checkpoint references or `from_mission` into an import's checkpoint) | [Checkpoint references](../guide/08-missions.md#starting-from-another-launchs-checkpoint-a-checkpoint-reference) |
| `naavik events LAUNCH EXPERIMENT` / `SESSION_DIR [--type PATTERN] [--follow]` | a session's events, one JSON line each, read on its host or here | [Events](../guide/08-missions.md#events) |
| `naavik hosts [HOST] [--hosts-file PATH] [--json]` | the hosts of the hosts file; with HOST, what it is doing now for you: its GPUs (memory, which of your experiments holds each, or busy outside naavik; a Slurm host lists none) and your queued and running jobs, with why those waiting wait | [Hosts](../guide/08-missions.md#hosts-this-machine-an-ssh-machine-or-a-cluster) |
| `naavik checkpoints LAUNCH [--experiment GLOB] [--fetched-copy [DIR]] [--json]` | every complete checkpoint of a launch's experiments (its iteration, the run's iterations, when it was written; from its manifest, no tensor read), with what each experiment varied; read on the mission's host, read-only, or from its copy fetched into DIR (default: [the project's fetched directory](../guide/08-missions.md#where-fetched-launches-are-kept)) | [Choosing checkpoints](../guide/08-missions.md#analysing-another-missions-checkpoints-from_mission) |
| `naavik failures LAUNCH [--json]` | a launch's failed experiments, grouped by the last line of each one's recorded error with numbers, paths and hex ids masked, or by state when it has none (killed, no record); read with its status, no log read | [What failed](../guide/08-missions.md#what-failed-and-how-failures) |
| `naavik gpu-hours LAUNCH [--json]` | a launch's GPU time from the runs of its experiments (every attempt), read on its host and in this machine's run registry: per run, the distinct GPUs its workers used x its hours (a run still going: to now; one without its end: to its last event, each marked); how many experiments have a run |
| `naavik disk-use LAUNCH [--json]` | how much disk a launch takes on its host: its directory and each experiment's, the largest first, from one read-only `du -sk` there (exit 1 when its directory is gone) |
| `naavik annotate TARGET [EXPERIMENT] (--star \| --unstar \| --tag TAG \| --untag TAG \| --note TEXT \| --clear-note) [--json]` | change one annotation of a mission (TARGET its id), one of its experiments, or a run (TARGET its run id): a star, a tag, or its one note; kept on this machine, records unchanged | [Stars, tags and notes](../guide/08-missions.md#stars-tags-and-notes-annotate) |
| `naavik annotations [--starred] [--tag TAG] [--json]` | every mission, experiment and run annotated here, with its star, tags and note | [Stars, tags and notes](../guide/08-missions.md#stars-tags-and-notes-annotate) |
| `naavik show-site-interpreter` | print a site interpreter's identity | [Running missions](../guide/08-missions.md#1-the-hosts-file-your-machines-on-your-machine) |
| `naavik summarize ROOT... [--runs RUN] [--mission LAUNCH]` | compare sessions | [Comparing sessions](../guide/12-comparing-sessions.md) |
| `naavik runs list / show / diff / sync` | every recorded run | [Every run is recorded](../guide/13-run-registry.md) |
| `naavik campaigns list / show / new / move / rename / new-session / new-mission` | a repository's campaigns, and the files made and moved into them | [`naavik campaigns`](#naavik-campaigns) |
| `naavik tags list / show / create / add / remove / members / rename / recolour / describe / delete / undo / redo / import-annotations` | a checkout's tags on its config files, launches and experiments, kept on this machine with every change undoable; what a tag selects through the graph | [`naavik tags`](#naavik-tags) |
| `naavik compare TARGET... [--metric TAG[:min\|:max]] [--fetched DIR] [--repository PATH] [--json]` | experiments' configs compared by what they mean: what differs (each value with where it comes from), the experiments of the same configuration but the seed, and what they share; then, when their runs are here, how each configuration did by `--metric`, the best, and what each setting does. A TARGET is an experiment (`experiment:<launch ID>/<name>`), a launch (`launch:<ID>` or the ID: its experiments), a tag (`tag:<name>`: the experiments it selects in the checkout at `--repository`) or a config file of that checkout (`file:<path>`: the experiments under a mission file, a session file or a file sessions include). Exit status `2` for a TARGET that names nothing | [Comparing experiments](../concepts/comparing.md) |
| `naavik compare --side NAME=TARGET[,TARGET...]... [--baseline NAME] [--step N] [--metric TAG[:min\|:max]] [--fetched DIR] [--repository PATH] [--json]` | what is named compared as sides: how each side and the baseline (the first, or `--baseline`) are related in the checkout's graph, what differs between them with the file that sets each value, and how the side did: the verdict between two configurations, where a run sits among the rest of what it is part of, sets pair by pair, or by the best of each. A session file is compared as written now, run or not; `--step` reads no verdict further than a step. Exit status `2` for a side that cannot be read | [Sides](../concepts/comparing.md#sides) |
| `naavik delete TARGET... [--campaign NAME]... [--yes] [--repository PATH]` | delete files of the repository (a TARGET naming one) and launches (any other TARGET, a launch's ID) or whole campaigns as one deletion, recorded in the version history: the plan is printed first (what goes with them, what is in the way, the results kept on hosts) and asked about on a terminal; elsewhere `--yes` is needed. Refused while something left depends on them or a launch still runs | [Deleting and restoring](../concepts/campaigns.md#deleting-and-restoring) |
| `naavik deletions list [--json] / show ID / restore ID [--yes]` | every deletion, newest first; what one removed; everything it removed brought back as it was (refused when a file is at one of its paths again) | [Deleting and restoring](../concepts/campaigns.md#deleting-and-restoring) |
| `naavik components list / schema NAME / roles / events` | the registered components and the configuration each accepts, the declared roles, the event types | [`naavik components`](#naavik-components) |
| `naavik bridge [--port PORT] [--no-browser]` | the control room's local server for this repository (in progress: its API so far) | [`naavik bridge`](#naavik-bridge) |

`naavik <command> --help` lists every option. The earlier entry points run
the same code: `python -m naavik.hpc <command>` and
`python -m naavik.reporting summarize`; so do the same paths under the
framework's earlier name, `training_framework` ([the framework's own
names](earlier-names.md#the-frameworks-own-names)). Earlier names are kept
as aliases: `submit` (`launch`), `batches` and `missions` (`launches`; `missions` says that in a later release it lists missions), `probe-python`
(`show-site-interpreter`), `--target` / `--profile` (`--host`), `--targets` /
`--profiles` (`--hosts-file`), `--task` (`--experiment`), `--tasks`
(`--experiments`). Flags are spelled out in full: an abbreviation is
refused.

`validate`, `render`, and `launch` check every experiment's config with the
mission's own code ([step 9](../guide/08-missions.md#5-checking-a-mission-validate-and-render));
`NAAVIK_CODE_CHECK=0` skips it, with a warning, recorded in the
receipt. `naavik launch --session` exits with the experiment's exit status (`130`
when Ctrl-C stopped following). `naavik run` takes no project file and no host:
it puts the current directory first on the import path (as `python -m`
does), prints the run id and the session directory, and refuses the launch
options (`--gpus`, `--walltime`, `--detach`, `--host`, ...), naming `naavik
launch --session`.

## `naavik runs`

The [run registry](../guide/13-run-registry.md): every engine launch's
record. Also `python -m naavik.runs`.

| Command | Does |
|---|---|
| `naavik runs list [--since AGE] [--state S] [--host H] [--mission LAUNCH] [--where KEY=VALUE] [--limit N] [--json]` | recorded runs, newest first (at most 50 by default; `--limit 0`: all); `--mission`: that launch's, [read on its host](../guide/13-run-registry.md#a-launchs-runs) |
| `naavik runs show RUN [--mission LAUNCH] [--json]` | one run in detail: launch, code, environment, devices, sessions, checkpoints, outcome |
| `naavik runs diff A B [--mission LAUNCH] [--all-keys]` | what differs in code, config, environment, and devices (`--all-keys`: also `sessions_dir` and the rendezvous address and port) |
| `naavik runs sync [--host H ... \| --all-hosts] [--hosts-file FILE]` | copy runs recorded on SSH hosts (default: the hosts file's `default_host`); see [Across machines](../guide/13-run-registry.md#across-machines) |

`RUN`, `A`, `B`: a run id or any unique beginning of one. Every command takes
`--registry PATH` (default `$NAAVIK_RUNS`, else
`~/.local/share/naavik/runs`). Exit status `2` with the reason
on standard error when a run is not found, is ambiguous, or the registry is
turned off. Environment variables: `NAAVIK_RUNS=PATH|off`,
`NAAVIK_RUNS_SNAPSHOT=0`.

## `naavik campaigns`

A repository's [campaigns](../concepts/config-files-and-session-edits.md#campaigns):
the missions of one purpose, with the session files and shared components
they are made from. Every command takes `--repository PATH` (default: the
current folder); nothing is ever committed.

| Command | Does |
|---|---|
| `naavik campaigns list [--json]` | every campaign: its sessions, missions and launches (from this machine's receipts), and its description or why it cannot be used |
| `naavik campaigns show NAME [--json]` | one campaign: its session and mission files, and its launches with their status |
| `naavik campaigns new NAME [--description TEXT]` | make a campaign: `<layout.campaigns>/NAME/campaign.yaml` |
| `naavik campaigns move PATH... --to NAME [--dry-run]` | move files that are in no campaign into one (sessions to its `sessions/`, missions to its `missions/`, fragments to its `shared-components/`), every reference to and from them rewritten; the moves and rewritten names are printed first (`--dry-run`: only printed) |
| `naavik campaigns rename PATH NAME [--dry-run]` | give a session, mission or shared component file a new name in its folder (`.yaml` kept unless given), every file naming it rewritten and a mission's `name:` following its file's name when they were the same; the plan is printed first (`--dry-run`: only printed). Recorded in the version history, so the launches made from it follow it and undo takes it back |
| `naavik campaigns new-session NAME --components-package P [--iterations N \| --epochs N] --seed S --sessions-dir D [--campaign C] [--type T] [--device D]` | a new session file in the campaign's `sessions/`; one of `--iterations` and `--epochs` for a training session, neither for an analysis (`--type analysis`), which runs one pass |
| `naavik campaigns new-mission NAME --session PATH... [--campaign C]` | a new mission file in the campaign's `missions/`, running those sessions of the campaign (as `naavik launch --session` would run the first; one recipe more per further session) |

`--campaign` defaults to `scratch`, the default campaign, made when first
used; any other campaign must exist. Exit status `2` with every reason on
standard error for what is refused: a name that is not one folder name, a
campaign that does not exist, an existing file, a mission naming another
campaign's session, a move breaking what a campaign's files may name, a new
name that is no file name or is taken.

## `naavik tags`

A checkout's [tags](../concepts/tags.md): names put on its config files, the
launches made from it here and their experiments, each with a colour and a
description. Every command takes `--repository PATH` (default: the current
folder). A TARGET is a graph id (`file:<path>`, `launch:<ID>`,
`experiment:<launch ID>/<name>`) or a path to one of the checkout's files.

| Command | Does |
|---|---|
| `naavik tags list [--json]` | every tag, in the order made: its colour, how many it is on (and how many of those are not in the graph now), its description |
| `naavik tags show NAME [--json]` | one tag: what it is on (a file where it is now), and what is not in the graph now |
| `naavik tags create NAME [--colour COLOUR] [--description TEXT]` | make a tag (its colour: lime, violet, orange or sky, by name or `#rrggbb`; the next of them unless given) |
| `naavik tags add NAME TARGET...` | put a tag on what the graph has (made when there is none); putting it on twice changes nothing |
| `naavik tags remove NAME TARGET...` | take a tag off |
| `naavik tags members NAME [--of file\|launch\|experiment] [--direct] [--json]` | what a tag selects: what it is on, then what hangs under those in the graph (never another launch); `--direct`: only what it is on |
| `naavik tags rename NAME NEW_NAME`, `recolour NAME COLOUR`, `describe NAME TEXT` | change a tag's name, colour or description |
| `naavik tags delete NAME` | delete a tag (undo brings it back) |
| `naavik tags undo`, `naavik tags redo` | take back the latest change to the tags; make it again |
| `naavik tags import-annotations` | copy in the tags annotations put on this checkout's launches and experiments (those on runs and other checkouts' launches counted and left out) |

Exit status `2` with the reason on standard error for what is refused: a
target not in the graph or not well formed, a name taken or not well
formed, a colour that is not one of the four, no tag by that name, nothing to undo
or redo.

## `naavik components`

The component catalog: every component registered for a session type (the
built-ins and those of a `components_package`), read from the code each
time it is asked, so it never falls behind it. Also `python -m
naavik.components`.

| Command | Does |
|---|---|
| `naavik components list [--session-type training\|analysis] [--components-package PKG] [--json]` | each registered name, its kind (`resource`, `stateful_resource`, `hook`, `step`) and summary; `--json`: every entry |
| `naavik components schema NAME [--session-type T] [--components-package PKG]` | one component's entry as JSON: kind, the group a session may list it under besides the top level (`resources`, `hooks`, `steps`), class, session types, dependencies, context keys read and written, `singleton` / `rank_zero_only`, deprecation, and the JSON Schema (2020-12) of its configuration |
| `naavik components roles [--session-type T] [--components-package PKG] [--json]` | the roles declared for a session type, with their kind and description |
| `naavik components events [--components-package PKG] [--json]` | every event type: name, version, delivery, summary; `--json` adds the JSON Schema of its data |

`--components-package PKG` imports that package first, as a session naming
it does. A schema is read from the `config_schema` annotations, the same
ones the parser checks values against ([declaring a configuration
schema](../concepts/component-model.md#declaring-a-configuration-schema)).
A field whose annotation leaves the value open (`Any`) is marked
`"x-naavik-untyped": true`; a string naming code the framework imports
(`compute.function`, a dataset's dotted `transform`,
`layer_inspector.module_types`) is marked `"x-naavik-code": true`. A list
whose items are named by a key says which: `"x-naavik-item-key": "match"` on
`optimizer.param_groups` ([picking an item](mission-files.md#addresses)). Exit
status `2` with the reason on standard error for an unknown component or a
package that cannot be imported.

The same catalog from Python, in `naavik.components.catalog`:
`component_catalog(session_type)` (every entry), `component_entry(name,
session_type)` (one, `KeyError` if unregistered), `role_catalog(session_type)`
(the declared roles) and `event_catalog()` (every event type: name, version,
delivery, and the JSON Schema of its data).

## `naavik bridge`

The control room's server, for the repository it is started in: the
control room's UI at its address, and its API under `/api/v1`. It needs
`pip install 'naavik[bridge]'` (FastAPI and uvicorn); without them it exits
with status `2` naming the extra. Also `python -m naavik.bridge`.

The UI is built when naavik is installed with `NAAVIK_BUILD_UI=1 pip install
'.[bridge]'` from a clone (it needs Node.js 22 or later; any other value
than `0` or `1` is refused), or with `cd bridge-ui && npm ci && npm run
build`. Without it the bridge still starts, says so, and its address shows
how to build it; the API is served either way. Every address of the UI
(`/launches/...`) can be opened or reloaded; the earlier ones go where they are now (a launch's `/missions/LAUNCH/...` to `/launches/LAUNCH/...`, `/mission-files/...` to `/missions/...`). Each page has its own nonce in
its `Content-Security-Policy`: no script but the UI's, no style element
without the nonce.

So far the API reads (`GET`; the OpenAPI description is
`/api/v1/openapi.json`):

| Route | Gives |
|---|---|
| `/meta` | the naavik and API versions, the repository |
| `/missions?since&name&live&active&all_hosts&campaign&launched_file&analysing&trained_from&cursor&limit` | the launches, newest first, a page at a time, as `naavik launches` lists them (`analysing` / `trained_from`: only those analysing / trained from that launch's checkpoints; each with its `source_missions` and `trained_from`); each with its `campaign` (of the file it was launched from; null outside campaigns or when unknown); `campaign=NAME`: only that campaign's; `launched_file=PATH`: only those launched from that file (a path from the repository's root), followed through the renames and moves recorded since; each with the `mission_file_version` it ran (null when it cannot be known) and `file_now`, where its file is now (null when it is gone) |
| `/missions/LAUNCH` | its experiments and setup steps, read on its host and queue |
| `/launched-files` | every file the launches made from here were launched from (a mission file, or a session file launched by itself), the one launched from last first: its `path`, `launch_count` and `newest` launch; from the receipts here |
| `/missions/LAUNCH/mission-file` | the file it was launched from, as it ran it: `path`, `commit`, `version`, `text`, and `problem` when they cannot be known |
| `/missions/LAUNCH/mission-file/difference?compared_with` | how another launch's file (`compared_with`, its ID), or without it the file as it is now, differs from this launch's: `left`, `right`, `same`, `difference` (unified) |
| `/missions/LAUNCH/experiments/NAME` | one experiment: state, record, session config (`config_text`: its file exactly as on the host; `config`: parsed), attempts, checkpoints |
| `/missions/LAUNCH/events`, `/missions/LAUNCH/experiments/NAME/events` (and `.../snapshot`) | the mission's own events (launch, resume, cancel); an experiment's session events, read on its host (`404` until its session starts) |
| `/missions/LAUNCH/experiments/NAME/output?attempt&tail` | an experiment's raw output as `output.text` events, terminal codes kept; with `tail=BYTES`, from a line's start in about its last `BYTES` |
| `/missions/LAUNCH/experiments/NAME/files` | the files of its latest session, listed on its host (`path` relative to the session directory, `size`, `modified`): regular files only, not checkpoints or unfinished data files |
| `/missions/LAUNCH/experiments/NAME/file?path` | one of those files, read on its host: images and text (`png`, `jpg`, `gif`, `webp`, `svg`, `txt`, `log`, `md`, `yaml`, `csv`, `json`) as their type, any other as a download; each with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`. A path outside the session directory (`..`, an absolute path, a link leading out) is `400 failed`; checkpoints, unfinished or missing files `404`; a file over 50 MiB `413 too_large` (fetch the mission to open it) |
| `/missions/LAUNCH/checkpoints?fetched_copy` | every complete checkpoint of its experiments (iteration, the run's iterations, when written; from the manifests), with what each varied, read where it ran or (`fetched_copy`) from its copy in the project's fetched directory, as `naavik checkpoints` |
| `/missions/LAUNCH/failures` | its failed experiments grouped by how they failed (`signature`, each experiment's state, detail and whole `error`), the largest group first, as `naavik failures` |
| `/missions/LAUNCH/gpu-hours` | its GPU time from its recorded runs (each run: `gpus`, `gpu_hours`, `open_ended`; `experiments_with_runs` of `experiment_count`), as `naavik gpu-hours` |
| `/missions/LAUNCH/runs`, `/missions/LAUNCH/runs/RUN`, `/missions/LAUNCH/runs/A/diff/B?all_keys` | the mission's runs, read on its host (`where`, `problems`: what could not be read), as `naavik runs list / show / diff --mission` |
| `/missions/LAUNCH/chain` | the missions it runs after (`after`: each `mission` and the `jobs` of it it waited for when launched) and those launched from here that run after it (`runs_after_it`, newest first), from the receipts here |
| `/missions/LAUNCH/disk-use` | its disk use on its host (`kib`, each experiment's, the largest first; `problem` when its directory is gone), as `naavik disk-use` |
| `/hosts`, `/hosts/HOST/usage` | the hosts of the hosts file, and what one is doing now for you, as `naavik hosts [HOST] --json` (a host not in the hosts file `422 invalid`) |
| `/runs?cursor&limit&state`, `/runs/RUN`, `/runs/A/diff/B?all_keys` | the run registry, as `naavik runs list / show / diff` (a run by the start of its id; `state=running`: only the runs going now) |
| `/annotations?starred&tag`, `POST /annotations` | every annotated launch, experiment and run (`target`, `starred`, `tags`, `note`, `changed`), only the starred or one tag's when asked; a change (`{target, kind: star\|tag\|note, value, present}`) answers what the target has now, as `naavik annotate` |
| `/tags`, `POST /tags`, `POST /tags/members`, `POST /tags/edit`, `POST /tags/delete`, `POST /tags/undo`, `POST /tags/redo` | the checkout's [tags](../concepts/tags.md) as `naavik tags` keeps them: each `{name, colour, description, members, gone}` (`members`: what it is on in the graph now, a file where it is now; `gone`: what is not in the graph now) and `steps` (`{undo, redo}`: what each would take back or make again, null: nothing), and `palette` (the colours a tag may have, `{name, colour}`, in the order new tags take them). A tag made (`{name, colour, description}`), put on or taken off graph ids (`{name, nodes, present}`), renamed or given another colour or description (`{name, rename_to, colour, description}`), deleted (`{name}`), undone or redone; each answers the tags after it. Refused (`400 failed`): a node not in the graph or not well formed, a name taken, a colour not one of the palette's; no tag by that name: `404`; nothing to undo or redo: `409 nothing_to_undo` |
| `/tags/members?name&of&direct` | what a tag selects (`items`, each `{node, direct}`): what it is on, then what hangs under those in the graph (never another launch); only files, launches or experiments with `of`; `direct`: only what it is on |
| `/missions/overview?file&target&metric&reading&launch&analysis&quantity&own&part&field&checkpoint`, `/missions/overview/verdict?a&b&...` | launches seen at once: a mission `file`'s, or those of the experiments `target`s name (as `/comparisons/config` takes them, of any files): the configurations their experiments ran, placed and linked, each scored by the outcome (`metric`, read as `reading`) over its runs read here, the best and the path to it, what each setting does, each launch (`here`: its runs are on this machine; its `file` and `number`), and the checkpoints each experiment was given (`started_from`: the setting that names it, its path, and the run that saved it, of any launch known here); the verdict between any two configurations by their `key`s |
| `/comparisons/config?target` | experiments' configs compared by what they mean, as `naavik compare --json` gives them (`target` repeatable: `experiment:<launch ID>/<name>`, `launch:<ID>`, `tag:<name>` of the bridge's checkout): `experiments`, `components` (each `{name, implementation, present}`), `varying` and `shared` facts (each `{component, path, address, values}`, a value `{value, present, default, origin}`, an origin `{kind, file, at, as_written}`), `groups` (the same configuration but the seed), `defaults_filled`, `problems`. A target naming nothing: `400 failed`; no such launch or experiment: `404` |
| `/comparisons/sides?side&baseline&metric&reading&step` | what was picked compared as sides, as `naavik compare --side ... --json` gives it (`side` repeatable, `NAME=TARGET[,TARGET...]`; targets as `/comparisons/config` takes them, and `file:<path>`): `sides` (each with its `picks`, the `experiments` that count on it, its `cells` and `shape`), `cells` (a side's runs of one configuration, with their `score`), `facts`, `differences` (each side's values of a setting, each with the graph `node` that sets it; `same`, `between` or `inside`), and `against` (each side against the `baseline`: how they are `related`, the `reading` (`pair`, `within`, `matched`, `best_of_each`, or with a `reason`: `same_runs`, `unread`, `not_alternatives`, `analyses`), its `verdict`, `matched` pairs or where a run sits `within`) |
| `/comparisons/summary?mission&target&run&metric&tag&metrics&last_n&seed_groups&seed_key&ignore_key&include&exclude&sort` | the sessions of launches and recorded runs compared as `summarize` compares them (a launch read where it ran when that is this machine, else from its copy in the project's fetched directory, never downloaded; never a path): columns, each session's hyperparameters and metrics (its scalars left out; `metrics=false`: without any metric, so also sessions that write none, `422 invalid` with `metric` or `tag`), seed groups with their stats, `shared`, problems, and `sources`: where each mission is read (`fetched`: from a copy, with its `host` and `fetched_at`, the last fetch); a mission that ran elsewhere with no copy `409 not_fetched`, a problem per such mission located at its place in the request (`["mission", i]`); with `target` (as `/comparisons/config` takes it) the sessions of the experiments named, of their launches read here, the others named in `not_here` (refused only when none is here); what cannot be compared `422 invalid`; `tensorboard_command`: the command showing the sessions compared that have TensorBoard files in TensorBoard, each under its session id (null when none has) |
| `/comparisons/records?target` | what the experiments' runs recorded beside their configs (`target` as `/comparisons/config` takes it): `facts`, each `{group, name, values, differs, unit}` with a value per experiment (`group`: `code`, `where`, `environment`, `devices`, `cost`; `unit`: `hours` or `count` when its values add up over experiments, else null; the environment and devices of its latest run, the cost over every run of it), `attempts`, and `not_here`: the launches whose records are not on this machine |
| `/comparisons/curves?curve&max_points&...` (the same sources and options) | the metric curves of `curve` tags: each session's points, each seed group's band (per step: mean, std, min, max, `n`, `missing`), a curve over `max_points` reduced keeping its extremes (`reduced_from`) |
| `/presentation/curves?quantity&first_iteration&last_iteration&max_points&cursor&...` (the same sources and options) | a scalar quantity's curves as `naavik.presentation` gives them, read from the sessions' events: a line per session and a band per seed group in buckets of iterations (each member counting once in a band), within `max_points`; without `cursor` a reset holding everything, with the cursor of the curves shown only the buckets that changed, to replace by their `start` ([Presenting what sessions record](../concepts/presenting-recorded-values.md)) |
| `/presentation/across?quantity&x&field&best&...` (the same sources and options) | one value per session (`field`: `last`, `best` with `best=min\|max`, `mean_last_n` with `last_n`, `mean` of all its values) against the setting `x` (a column of the summary): a line per combination of the other settings, seeds merged, each point with how many sessions, their mean, deviation, lowest and highest |
| `/presentation/analysis/values?quantity&field&repeats&...` (the same sources and options) | a quantity of the analyses of a training's checkpoints: a cell per analysis, checkpoint and entry (a family's key, a tensor's label), with the `value` asked for (`field`: `mean`, `sum`, `min`, `max`, `last`; left out: by the quantity's combine strategy, `422 combine_not_chosen` when nothing says one) and what the analysis says over its samples (`samples`, `nonfinite`, `missing_weight`, `mean`, `deviation`, `low`, `high`), the analysis `session_id` shown and its `repeats`. `repeats`: `newest` (an analysis run again is shown by its newest repeat) or `pooled` |
| `/presentation/analysis/combine?session_file`, `POST /presentation/analysis/combine` (body: `session_file`, `quantity`, `combine`, `weight`, `sample_axis`, `present`) | the combine strategies chosen for this repository's analyses, kept on the bridge's machine: each for a quantity of an analysis session file (`combine`: `none`, `mean`, `sum`, `min`, `max`, `last`, `concat`), standing in place of what the session file's `data_recorder` says; `present: false` removes one |
| `/presentation/analysis/combined?quantity&view&at&bins&low&high&across&column&...` (the same sources and options, narrowed to one analysis) | that analysis's quantity combined over its batches by its strategy, as `view` draws it: one value of its own shape (`mean`, `sum`, `min`, `max`, `last`) or every value kept (`concat`: numbers in order, a tensor joined along its sample axis, a table's rows appended); `422 combine_not_chosen` when nothing says a strategy |
| `POST /presentation/analysis/chart?along&repeats&analysis&...` (body: `measures`, `keep`, `held`, `averaged`, `bins`, `checkpoints`) | a chart of the analyses as `presentation.analysis_chart` gives it: 1 to 3 measures (a quantity's value, one entry or every entry, or its change from the checkpoint before or the last) at each value of the coordinates kept (`place along training`, a setting, an entry axis; at most two), every other coordinate held at one value, averaged over (each analysis counting once) or a series; with `bins`, one measure counted in a histogram per series. Each coordinate says how it was treated |
| `/presentation/analysis/chart-fields?analysis&...`, `POST /presentation/chart-check` (body: `fields`, `placed`) | every coordinate and measure on offer for charts of the analyses; and what a placement of them in the slots `x`, `y`, `z`, `colour` makes (`form`: spread, against, lines, categories, path, grid, surface; the measures and coordinates to ask the chart for), or by which rule it makes none, and for every field and slot whether it can still go there (reads nothing) |
| `/presentation/experiment/curves?mission&experiment&quantity&cursor&first_iteration&last_iteration&max_points`, `/presentation/experiment/quantities?mission&experiment` | one experiment's latest session read on its host: the curve of each `quantity` (repeatable, with its `cursor` in the same order) as `/presentation/curves` gives it, and what the session recorded; `404 not_found` until its session has started |
| `/presentation/experiment/chart-fields?mission&experiment`, `POST /presentation/experiment/chart?mission&experiment` (body: `measures`, `keep`, `held`, `bins`) | one experiment's latest session's numbers batch by batch: what a chart of them can place (`batch`, a dict's axis, each number), and the chart, every value as recorded (`presentation.batch_fields`, `batch_chart`) |
| `/presentation/experiment/value?mission&experiment&quantity&iteration&view&at&bins&low&high&across&column&colour_by`, `/presentation/experiment/values-compared?mission&experiment&other_mission&other_experiment&quantity&iteration&view&at&bins` | a tensor or table an experiment's latest session recorded, read on its host and given as `view` draws it (line, heatmap, image, histogram, scatter, table; `at`: the index of each leading axis not drawn; `column`: a table's columns drawn or a scatter's coordinates; `colour_by`: a scatter's colouring column, or another quantity with one value per point); and one quantity of two experiments: two tensors on one scale with A − B and how far apart they are (two scatters side by side), two tables matched row by row |
| `/presentation/quantities?...`, `/presentation/provenance?...` (the same sources and options) | what the sessions compared recorded, by name (kind, how many sessions and recordings, iterations, a tensor's or table's shape and columns); and where each comes from (campaign, mission file, launch, job, recipe, experiment), also as a tree |
| `/catalog/components[/NAME]`, `/catalog/roles`, `/catalog/events` (`?session_type&components_package`) | the repository's component catalog, read in a separate process, so the project's code never runs in the bridge (with the project file's `code.python_paths` on its path, as a launch has them); each component's `origin` says whether the framework or the project provides it |
| `/catalog/optional-components` (`?session_type`) | the optional built-ins (`naavik[vision]`'s datasets), each with its kind, summary and extra, and either its full catalog entry or `unavailable`: why the repository's environment cannot import its package; read once in a process of its own |

It reads and edits the repository's session files (every `.yaml` / `.yml`
file of its working tree with `session_config` or `includes` at its top):

| Route | Gives |
|---|---|
| `/configs` | the session files, each with why it does not load (`problem`) |
| `/configs/PATH` | one (and `POST /configs/resolve` too: `components`, each the session's component as its instance name, the registered component it is, and the keys to its entry): its text as written, its content's `sha256`, the files it is built from, and the session they make as a tree: mappings, lists, and scalars as written (`text` and `tag`, never a bare number: `3e-4` stays `3e-4`), each with its origin (the file setting it, an override, or the framework) |
| `POST /configs/resolve` | an edit (`base_file`, the `sources` as read, `overrides`: each a `value` as `{text, tag}`, a `value_yaml` for a mapping or list, or `remove`; a `path` through a component group, `hooks.NAME.KEY`, is that component's; `hooks.NAME` adds a component in that group, or sets the whole entry of the one listed there; `includes`: shared files, from the repository's root, it is about to include) as the session it makes now; `conflict` when a file it started from changed since; a value that does not read as its tag is refused (`422 invalid_request`), its problem located at the path it sets |
| `POST /configs/overrides` | a whole session as YAML text over an edit's base (`{edit, yaml}`; the edit's own overrides not used): the fewest overrides that make it, each at its path in the session, a scalar as written in the text (`1.0e-3` stays `1.0e-3`); text that is not YAML or not a mapping `422`, a base that changed `409 conflict` |
| `POST /configs` | an edit saved as a session file (`target`), the base's comments and text kept (`201`) |
| `/session-addresses/PATH` | each place of the session a session file makes (`at`: the keys and list positions of its tree), with the address a mission file's `overrides` / `vary` writes for it (`{component, path}` inside a component listed in a group, else the path from the session's top; a list item as `{key: value}` by a plain key unique among its items, `name` first; a list item no key names is left out); `field_schema`: the JSON Schema of a value's field when it is known (a component's parameter, an import's checkpoint), so a checkpoint field (`x-naavik-checkpoint`) gets a checkpoint picker) |
| `/mission-files` | the mission files: every `.yaml` / `.yml` file of the working tree whose top lists `jobs` |
| `/mission-files/PATH` | one: its text as written, its content's `sha256`, the mapping its YAML says (what a draft edits) and its `version` (what a launch of it now would record as `mission_file_version`; null when it cannot be known); `recipe_experiments`: how many experiments each recipe makes, by job (`combinations` of its `vary` values, `combinations_run` by its `selection_rules`, and `experiments`, those of every session file it runs; null for one per checkpoint it takes) |
| `POST /vary-combinations` | which combinations of a recipe's `vary` rows run by its `selection_rules` (`{vary, selection_rules}`, as the mission file holds them): `settings` (each as a rule writes it, `component:path`), `total`, `running`, the first 1000 `combinations` (each its `values`, whether it `runs` and the `rules` it matches, by `list` and `index`) and the rules' `problems`, each located at its rule; read from the recipe alone, nothing compiled |
| `POST /mission-files/preview` | a draft (`{path, mission, host, jobs, recipes, code_from}`: the mapping as it would be saved at `path`; `code_from` as `--code-from`) compiled for the host with every check a launch makes, nothing written or staged: the `experiments` it would launch (`name`, `group`: its job, `experiment`: its recipe, `variant` as `{address, value}`, `config_file`) and every problem, located (a refused `overrides` / `vary` entry at its row); `launch_only` problems (not committed as it is, uncommitted changes: none when it would run a snapshot) leave the experiments listed, any other leaves none; `code_from`, how a launch would take the code, and `snapshot`, what the working tree's snapshot would take (null when it runs a commit, or nothing is uncommitted) |
| `/mission-draft/PATH` | a new mission file's mapping that runs the session file `PATH` as it is (its job says no resources yet), for the builder to start from; a repository without a project file `400 failed` |
| `POST /mission-draft/analysis` | a new mission file's mapping analysing picked checkpoints (`{session_file, mission, picks}`, picks: experiment -> iterations): a recipe per set of iterations, each with its `from_mission` |
| `POST /mission-files` | a draft saved as a mission file (`{path, mission, expected_sha256}`, `201`): a new file (its folder made), or the existing mission file changed only where it differs, its comments and the text of the rest kept; saved with problems (preview says them), never committed; one without `jobs` `422`; an existing file that is not a mission file `409 conflict` |
| `POST /configs/check` | an edit checked as `naavik launch --session` would (`{edit, host, note, gpus, walltime, fresh_env}`; every compiler check, the configs checked with the repository's code in their own process; no data fetched): its problems, each where it is (a conflict among them), or what launching would do |
| `/config-graph` | every config file of the repository as one graph: `files` (each `path`, `kind`: session, fragment, mission, project, requirements, other or missing, why it cannot be used `problem`, a session's `session_type`, when it was last changed on disk `modified`, a mission's `runs_session_types`: those of the session files it runs, sorted, null when one does not load or it runs none; `declared_name`: a mission's `name`, null for the other kinds and a mission giving none), `references` (`source` names `target` by `relation`: includes, runs, uses_project, installs, written `at`), `problems` |
| `/graphs/file-and-launch`, `/graphs/launches` | a graph as one view: its `kinds` and `relations` (every one it may have), `nodes` (each `{id, kind, label, data}`; `data` tagged by `type`: `file`, a config file as in `/config-graph` with its `campaign`, whether `shared`, and its `subfolder` (its folder below the folder its kind goes in: a campaign's `sessions/`, `missions/` or shared component folder, or the repository's; "" directly in it); `launch`, a launch as in `/missions`, as last observed; `experiment`, an experiment with its `launch`, `campaign`, `name`, `values` (its overrides as text) and `state` as last observed (null: not observed yet); null: nothing known, as for a launch named by another whose receipt is not here), `edges` (each `{source, target, relation}`) and `problems`. `file-and-launch`: the repository's config files (`file:<path>`) and the launches made from it here (`launch:<ID>`), each `launched_from` its file where it is now, with `runs_after` and `analyses` between launches, and their experiments (`experiment:<launch ID>/<name>`), each `experiment_of` its launch; `launches`: every launch here, ids its ID |
| `/sessions/PATH/execution-graph` | the execution graph a session file would build, planned from it with the repository's code in its own process (nothing built): `nodes` in run order (each with `requires`, `wraps`, `activates`, `reads`, `writes`, `cadence`; `keys_unknown`, `order_unknown`, `cadence_unknown` for what is not known before it is built), `edges`, the calls of each phase (`setup`, `pre_iteration`, `steps`, `post_iteration`, `teardown`), `role_bindings`, `consumer_bindings`, `dataflow`, and `text` as a session prints it. A config building would refuse: `422 invalid`; code that cannot be imported: `422 project_code_failed` (`504 project_code_timeout`) |
| `POST /shared-components` | a new shared component file (`{entry, values, campaign, fragment, session_type, components_package}`): `{entry: values}` written in the repository's `shared-components/` (or the campaign's), its values checked by the repository's code in its own process; `201` with its `path` and `sha256`; an existing file, a bad entry or values: `422 invalid` |
| `POST /session-edits/execution-graph` | the execution graph of the session an edit makes (`{base_file, sources, overrides}`, as `POST /configs/resolve` takes it), planned as a saved file's is (the same fields); an edit that does not apply: `422 invalid` (`409 conflict` when a file changed since the edit started) |
| `POST /session-edits/launch-check` | the launch of an edit (the body `launch` takes, its `overrides`, `vary`, `selection_rules` and `analysed` included; `host` and `gpus` null: as the project or the host says) checked against the GPUs it would give, each experiment's session made and checked as compiling the launch does: `gpus_needed` (the most any experiment needs: its device and ddp's nccl processes) and `problems` (nccl: exactly one GPU per process; none chosen: the host's pool; no `ddp`: at most one GPU); nothing compiled; `409 conflict` when a file changed since the edit started |
| `POST /session-edits/plan` | a session edit (`{session_file, sources, changes}`, each change an `override` as `POST /configs/resolve` takes them and a `scope`: `this_session`, the session's own file, or `shared`, the shared file its component comes from (a shared component is refused in `this_session` unless copied by the same edit); or, by its `kind`, `{kind: share_component, entry, level: campaign|repository, fragment}` moving a component's entry into a new shared fragment the session includes, or `{kind: stop_taking_component, entry}` copying a shared component into the session's file, no longer taken from the shared one, or `{kind: drop_session_changes, entry}` taking what the session's file sets of a shared component out of it, or `{kind: include_shared, file}` having it include a shared component file of its campaign or the repository) planned, nothing written: each change's `file` and the other sessions and missions it reaches (`shared_with`), `would_write` (each file's new text), `problems`, every affected session's `checks` (with the repository's code in its own process), `saveable` |
| `POST /session-edits` | the edit saved: every file of its plan or none (`201`, each `path` and `sha256`); refused unless saveable (`422 invalid`, or `409 conflict` when a file changed since the edit started), and for a file the editor never writes (`403 not_writable`) |
| `/campaigns`, `/campaigns/NAME` | every campaign (one: `404` when there is none), each with its `description`, `folder`, why it cannot be used (`problem`), and its `sessions`, `missions` and `shared_components` |
| `/outside-campaigns` | the repository's config files in no campaign: its `shared_components` (at its root, shared by every campaign) and the sessions, missions and fragments to move into one (`in_no_campaign`) |
| `POST /campaigns` | a new campaign (`{name, description}`, `201`); refused (`422 invalid`) for a name that is not one folder name, or an existing campaign |
| `POST /campaign-moves/plan`, `POST /campaign-moves` | files that are in no campaign (`{paths, campaign}`) moved into one: the plan (`moves` each `{source, destination}`, `rewritten` names each `{file, old, new}`, `would_write`, `problems`, `movable`; nothing written), then the move (`201`: every file or none, the moved files removed, never committed; `422 invalid` when not movable) |
| `POST /shared-file-moves/plan`, `POST /shared-file-moves` | shared component files moved between their campaign and the global components (`{paths, level: "repository"}`, or `{paths, level: "campaign", campaign}` for global files brought into it; `422` for a campaign without its level or a level without it): the plan and the move as for `campaign-moves` (`campaign` null: the global components). Refused when a file would name one it may not (a global file its campaign's; a file of another campaign one brought into this one), when a file is at that level already, or in another campaign |
| `POST /file-renames/plan`, `POST /file-renames` | a session, mission or shared component file renamed in its folder (`{path, name}`; `.yaml` kept unless given): the plan as for `campaign-moves`, with `mission_names` (each `{file, old, new}`: a mission's `name:` following its file's name when they were the same), then the rename (`201`, recorded in the version history with origin `rename`, so the launches made from the file follow it and undo takes it back). Refused (`422 invalid`) for a name that is no file name or is taken, a file of another kind, or a repository whose history cannot be recorded |
| `POST /deletions/plan`, `POST /deletions` | files, launches and campaigns (`{files, launches, campaigns}`) deleted as one deletion: the plan (`files` and `launches` it removes, `blocked_by` each `{kind, name, reason, of}`: what is left that depends on one of them, `reason` the relation or `running`; `kept` each `{launch, host}`: results left on hosts; `warnings`; `problems`; `deletable`), then the deletion (`201`, recorded in the version history with origin `delete`). Refused (`409 conflict`) while something is in the way |
| `/deletions?file&launch`, `/deletions/{deletion}` | every deletion, newest first (`file=PATH` / `launch=ID`: those that removed it), or one: `{id, time, summary, files, launches, restored, gone}`, each file `{path, history, back}` and launch `{launch, back}` (`back`: here again); `404` for none |
| `/deletions/{deletion}/files/{path}` | a file as the deletion removed it (`{path, text}`); `404` for a file it did not remove |
| `POST /deletions/{deletion}/restore/plan`, `POST /deletions/{deletion}/restore` | what a restore brings back (`{deletion, files, launches, problems, restorable}`), then the restore (`201`, recorded with origin `restore`). Refused (`409 conflict`) when a file is at one of its paths or a launch is here again |
| `POST /launched-files/bring-back`, `POST /launched-files/file-now` | a launch's file that is gone from the repository: brought back as the launch ran it (`{launch}`, `201 {path}`), or followed to the file it is now (`{launched, now}`, `204`: recorded as a move in its history) |
| `/session-imports` | the JSON Schema of one `import_components` entry (`entry`; `from_entry`, of one under `from`), its `checkpoint` a checkpoint field (`x-naavik-checkpoint`) |
| `/session-imports/components?checkpoint=` | the components an import of that checkpoint may name, each with what it `brings`; `problem` when it cannot be read, `at_launch` when a launch gives or finds it |
| `/session-config` | what a `session_config` holds: the fields it must give (`required`), those it may give with their defaults (`optional`), and those of which it gives exactly one (`run_length`) |
| `/project-layout`, `/session-types` | where new session and mission files go (the project file's `layout`, else `configs` and `missions`); the session types a new session may have |
| `POST /sessions/new/check` | whether `POST /sessions/new` would write the same body, writing nothing: `{path, field_problems, problems, saveable, components_package}` (the dotted name the file would hold: a folder or `.py` path typed is converted, `components_package_for`), each problem on the field it is about (`name`, `campaign`, `session_type`, `session_config.<field>`), the components package imported by the repository's own code (as the catalog reads it) once every other field is valid |
| `POST /sessions/new` | a new session file (`{name, session_type, session_config, campaign}`) at `<campaign>/sessions/<name>.yaml` (`campaign` null: `scratch`, the default campaign, made on first use; `201`); refused (`422 invalid`, each problem located at its field) for what `/sessions/new/check` finds: a name leaving the folder, a campaign that does not exist, an unregistered type, a `session_config` the session refuses, an existing file, a components package the repository's code cannot import |
| `POST /mission-files/new` | a new mission file (`{name, mission, campaign}`) at `<campaign>/missions/<name>.yaml` (`201`; default campaign as above); refused (`422 invalid`) for one without `jobs`, one running another campaign's session, a campaign that does not exist, an existing file |

Every path is the repository's: one leading out of it, through `..`, a
link or an include, is refused (`403` `path_outside`; an include, `422`
`invalid_config`). A save writes only a `.yaml` / `.yml` session file there:
never the project file, `.git/`, or a file that is not a session file (`403`
`not_writable`); over an existing one only with `expected_sha256`, its hash
as read (`409` `conflict` otherwise, or when it changed since). A mission
file is saved under the same rules, over an existing mission file only. A
session edit writes the session's own file and the fragments its shared
changes go to, never the project file or `.git/`, each only as it was when
the edit started (its `sources`' hashes).

It also runs what `naavik resume`, `cancel`, `fetch` and `runs sync` do, as
operations, and launches an edit (`launch`, as `naavik launch --session`
with the edit's overrides; the body as `/configs/check`'s) or a committed
mission file (`launch` with `{mission_file, jobs, recipes, host,
fresh_env, code_from}`, as `naavik launch MISSION_FILE --job --recipe
--code-from`; one not committed is refused unless it runs as a snapshot of
the working tree (`code_from: working_tree`, or `code_to_run`), the bridge never commits; exactly one of `edit` and
`mission_file`, and `note` / `gpus` / `walltime` only with an edit; the
summary names the `session_file` or the `mission_file`, and its
`experiments`), in two steps:
`POST /operations/KIND/prepare` (KIND: `launch`, `resume`, `extend`,
`cancel`, `fetch`, `sync`; the body as the command's options; `extend`'s
`overrides` as `naavik extend --override` takes them, at least one) answers what
it would do (`summary`) and a `prepared` id, kept 10 minutes in the bridge's
memory; `POST /operations/KIND` with `{prepared}` runs it (`202`) and
answers the operation. A fetch copies into [the project's fetched
directory](../guide/08-missions.md#where-fetched-launches-are-kept).

| Route | Gives |
|---|---|
| `/operations?mission&cursor&limit`, `/operations/OPERATION` | the operations, newest first: kind, launch, state (`running`, `succeeded`, `failed`, `cancelled`, `interrupted`), what it was confirmed as doing, its result or error |
| `/operations/OPERATION/events` (and `.../snapshot`) | the operation's log, which is all there is of it: `operation.started` (its kind, launch and summary), what it reports as it runs (`operation.progress`, `.info`, `.note`, `.warning`, and `operation.amount_done`: how far a long step is, `done` of `total` `unit`s), the questions it asks and how they were answered (`operation.question_asked`, `.question_answered`), `operation.cancel_requested`, ended by `operation.finished` (its state, result, error); a log a stopped bridge left open is `interrupted`, and nothing is written into it |
| `POST /operations/OPERATION/cancel` | asks it to stop before its next step (`409` `operation_ended` once it has ended); one waiting for an answer stops at once |
| `POST /operations/OPERATION/answer` with `{question_id, answer}` | answers the question it waits on (its record's `question`: `question`, `text`, `choices`, `default`, `answer_by`, `details`), and it goes on; `404` when it waits on no such question, `400` for an answer not among its `choices`; unanswered by `answer_by` (10 minutes), its `default` is taken |

An operation does only what was shown: run, the action prepares itself
again and, when what it acts on changed meanwhile (a launch: its code, a
config, the host's settings), fails with `plan_changed` and does nothing;
a launch reads its copies from this machine as it runs (their content keys)
and, when the pending uploads are over the host's `confirm_uploads_over` or
of an unknown size, asks `confirm_uploads` (`upload_and_launch` or
`do_not_upload`, the default) before uploading; declined, it is staged and
not submitted; while another operation (or the CLI) changes the launch,
it fails with `mission_locked`. A `prepared` id confirmed already, expired,
or of another kind is `410` `prepared_gone`. Operations are kept in
`$XDG_STATE_HOME/naavik/bridge/operations/` for 14 days; one running when
the bridge stopped is `interrupted` when it starts again.

A listing's `next_cursor` asks for its next page (none on the last); a
cursor that names nothing is refused (`invalid_cursor`). Something that
does not exist is `404` `not_found`; a run id's start shared by several runs
`409` `ambiguous`; a host out of reach `502` `host_unreachable`.

The `events` and `output` routes are server-sent events
(`text/event-stream`): each message is `events` (`{events, reset}`; `reset`
when the place asked for is beyond what is kept), its `id` a cursor; a
number JSON cannot hold (NaN, infinity: a loss gone NaN) is written as
`null`, as in every other answer of the bridge. A
client resumes after the last `id` it got with the `Last-Event-ID` header
(or `?cursor=`) and gets no event twice. `?types=a,b` keeps the events of
those types (patterns, as `naavik events --type`); `?follow=false` ends with
an `end` message once caught up, otherwise the stream goes on until the
client leaves. A read that fails once the stream has started (the host
stops answering) ends it with one `error` message, without an `id`: the
error in the one shape below, with its HTTP `status`. Stopped (Ctrl-C), the
bridge gives the requests still open 2 seconds, then ends them, streams
included. `.../snapshot` is where the events stand: the last event of
each type, whether the writer closed them (and how), and the cursor to
stream on from.

Every error is in one shape, `{code, message, problems}` (`ErrorBody` in
the contract). The contract is `python -m naavik.bridge.api openapi`,
committed as `bridge-ui/openapi.json`; the UI's client is generated from it
(`cd bridge-ui && npm run api`), and both are checked current in CI. To work
on the UI: `naavik bridge --no-browser`, then `cd bridge-ui && npm ci && npm
run dev` and open the dev server's address with the bridge's `#token=...`
(`NAAVIK_BRIDGE_PORT` when the bridge is not on 8790). The end-to-end
flows (`bridge-ui/e2e/`, in a browser against a real bridge: a launch followed to
its experiment; a session file edited, checked and launched on a local host,
then cancelled and run again; a mission file built from a session file,
previewed, saved, committed and launched; a local launch's sessions compared, with their
curves drawn) run with the
bridge's tests once the UI is built and its browser installed (`cd
bridge-ui && npx playwright install --with-deps chromium`;
`src/tests/bridge/test_bridge_e2e.py` skips otherwise).

It opens on **Campaigns** (`/campaigns`): a card per campaign (its
description, how many missions, sessions and shared components), **New
campaign**, the global components (the repository's shared components,
which every campaign may include), and the files in no campaign, picked and moved into one
(**Plan the move** shows every move and rewritten name; **Move** writes
them). A campaign's page (`/campaigns/NAME`) has **Missions** (its mission
files as cards: name, when edited, the sessions it runs, its launches in short with the newest one's
state; **New mission** from one of its sessions, saved in its `missions/`),
**Sessions** (a tab per type, filtered by name; **New session**, its
length in iterations or epochs as the bridge describes a `session_config` of its type (none for an analysis, which runs one pass);
a list of cards, one per session, by folder, pinned ones first: its name,
which opens its canvas, when it was edited, the shared files it includes
(three, the rest on **Show more**; each tagged this campaign or global), and
**Show usage in missions**: those running it; the side tabs collapse to a strip),
**Shared components** (two tabs: **This campaign** and **Global
components**; a filter by name, component class or category, and **New
shared component**, made in this campaign or globally; a list of cards,
one per file: its name, which opens the file's canvas, its components (six,
the rest on **Show more**; each tagged with its category), each opening the canvas zoomed in on it,
**Show usage**: the sessions and missions using it, and (its share icon) **Share globally** or
**Bring into campaign NAME**: the move planned first, with the files to move with it) and
**Launches** (its launches). The open tab is in the address
(`?tab=sessions`), so going back returns to it; a session's back link opens
its campaign's **Sessions**. A list of config files shows those changed in the last
week, pinned ones first with a line below them; **Load older** shows the rest. The launches list shows
those in progress apart, above all of them.

The UI is a page in the middle and **tool windows** on its edges, opened
as they are needed: nothing is open at first, and a strip on each edge
shows the windows that can show something now (an icon each, named on
hover, also **Alt+1..9**; **Esc** or the button again closes it; its menu moves it to
another edge). On the left **Campaigns** (each campaign, opening its page;
**New campaign**) and **Components** (the components shared by every
campaign; **New shared component**); on the right, the full
height, **Changes** (a session edit's review: it opens by itself),
and **Operations**; at the foot of the left strip
**Hosts**: a host chosen is shown in the window itself (its GPUs, your jobs
by launch; **All hosts** goes back), and its settings in a dialog; with
**Cmd** or **Ctrl** held each opens as a page in a tab. Where each window is,
and which are open, is kept in this browser. The top bar starts with the project's name (the
folder of the repository the bridge serves, which the browser tab's title
says too; it links to the campaigns), and ends with the naavik version (the
repository's full path on hover). **Starred & tagged** and **Comparisons**
are links in the top bar, and its **Theme** button chooses System, Light,
Dark or **Neon** (a dark theme in neon colours; the default), kept in this browser.

**Components** (`/components`) has **Configured**: the shared components
of the repository or of a campaign, or a campaign's session with each of
its components' level (this session, shared in the campaign, shared across
campaigns, included, a framework default) and file; and **Component
classes**: every component class (a registered component, as the CLI
calls it) by category, the project's apart from the framework's (its
`origin`). The project's classes are read with the **Project components
package** given there (a session's `components_package`, kept in this
browser). **New shared component** chooses its component class as a
session canvas's **Insert** does (the project's or Naavik's, by category,
searched, as cards; the chosen one's name and suffix on the right); then
(**Next**) it fills its values as a form and saves it as a shared
component file, globally or in a campaign.

A shared component file opens as its canvas (`/component-files/PATH`):
every component it defines and the wiring between them, all in view, the
file's components listed on the left, and the one chosen (in the list or
the canvas, where it is outlined) with its form on the right (**Hide the
form**; the form's place is kept until then). A component's
address (`/components/INSTANCE/PATH`) is the same canvas zoomed in on it.
Changes go to one component at a time; **Save component** first shows the
sessions it affects. **Edit as YAML** opens the file's text.

Pages open in **tabs** across the middle. A link opens its page in the tab
showing; with **Cmd** or **Ctrl** held, or with the middle button, in a tab
of its own (or the tab already at that page). Each tab keeps its own back
and forward, and a tab left keeps what it had: unsaved changes, scroll, the
canvas's view. The address bar is the tab showing. A tab with unsaved
changes has a dot, and leaving its page or closing it asks first; a tab's
menu (right click) closes the others or all. **Pin** in that menu moves a
tab to a row of pinned tabs above the others: it holds its page (a link
from it opens in a tab of its own), has a pin in place of its × (a click
unpins it), is closed from its menu, and is left open by closing the others
or all. A tab closed comes back with
**Reopen closed tab** (at the end of the tabs, or in that menu): the last ten
are remembered, without changes that were not saved. The open tabs are kept
in this browser.

Under the tabs is the **trail** of the tab showing: the way to its page, that
page last, in bold. Following a link adds its page on the right; a page on
the trail clicked is gone back to as it was left, and those after it come off
(the browser's forward still goes to them), so a page is on the trail once.
A file is one page: renamed, moved or its rename undone, it is at its new
address in every tab, trail and closed tab, and one deleted comes off the
trails. The browser's back returns to a page in the tab it was in. A tab opened
at a page starts with what that page belongs to: a launch under its mission and
campaign, an experiment under its launch, and an analysis under the launch whose
checkpoints it analyses. Pages that do not fit fold into **…**. The trail is a bar of its
own with a line under it; once the page under it is scrolled, a shadow along
that line shows the page going under it.

A page's **Back to …** button goes to the page before it on the trail, named
as the trail names it ("Back to Launch yesterday 00:26"), as clicking that page on
the trail does. With nothing before it (a tab opened at the page, its trail
starting at it), it goes to what the page belongs to. A launch is named by when
it was made, in your zone: "today 15:07", "yesterday 00:26", its weekday within
the week ("Mon 15:22"), else its date ("12-07 05:57"); a page open across
midnight renames it when it is next drawn. When the page before it
is not what the page belongs to, an **Up to …** button beside it goes there,
unless the page already links it (a launch's "of mission …"). A launch just
made, or a file just renamed, moved or deleted, is in the trail, the map and
Home at once: their graph is read again after each change.

The round button at a page's bottom right corner projects the **map**: Home's
graph, small, about the dot of the page showing
([the map](../concepts/campaigns.md#the-map-where-a-page-is)).

A session opens as its canvas (`/sessions/PATH`), under one bar with its
name, its type, **Launch** (it as it is now, with any edit: first asked the
host, GPUs, walltime, code and note it runs with, blank ones as the project or
host says; GPUs that do not fit the session's `ddp` (nccl: exactly one GPU per
process) are shown and Continue is disabled, as the launch would refuse them;
**Remember these choices** keeps them and the engine parameters, less the note,
in this browser for the repository's next launch), **New mission
from it** and **Edit as fields**; its **Session settings** open from the canvas's
top left. At the top the hooks that run only around the session; below them
a panel per group (**This session** first, above the steps, with what the
session gets without writing it; **Shared**: from a fragment, with the
number of sessions sharing it), its components laid out by what needs what
(what is needed above); below
those the steps down a lane in the order they run, inside a frame per
iteration hook (outermost: the one called first; each frame, and the
steps, in the middle of the one around it), each tier's frames in a
band naming the tier (a before bar and an after bar each). Relations run
between pins: what a component needs, into a pin on a step's (or a hook's
before bar's) left or a resource's top, coloured by how it is filled; the
keys passed on, one line per writer and set of keys, split off to each
reader of just those (a dot at each split), from a write pin at the
writer's bottom (a hook's before bar) to a read pin on the reader's top (a
hook's after bar), its keys on hover and all of them on a click; what a
component brings along, while you point at it. **Legend** says what each
line's look means; pointing at a node or a line makes its lines glow. No
two lines run along one line (but the parts of one that splits), and crossings are kept to as few as the
layout allows. The canvas is always editable: Insert, wiring, roles and
Delete are there as it opens, each change waiting in **Changes**.
Panels, and the components in them, can be dragged, and the iteration as one
(kept per session in the browser; **Reset layout**). A node opens its
form in a dialog; a shared component's asks whether a change is for this
session only (the default) or for every session sharing it. The **Changes**
window lists the edit, each affected session's check, and **Save** writes
every file it changes or none (**Show source**: those files as they would
be written); see
[session edits](../concepts/config-files-and-session-edits.md#the-session-edit).
**Edit as fields** opens the editor below, whose **Open canvas** comes back.

The UI's pages: the launches (filters in the address: `/launches?active=1&since=7d`), a
launch (`/launches/LAUNCH`: of which mission, linked; its experiments, steps, its own events, live, and its operations;
what it runs after and what runs after it; Resume, Resume or restart
(those without a checkpoint run again from their config; both ask for every experiment the page shows
stopped, one cancelled by itself included, which `naavik resume` takes only when named), Extend (the
overrides, one PATH=VALUE a line, and which finished experiments), Fetch
and Cancel), an experiment (its live progress and metrics,
raw output from its last 256 KiB in its **Logs** tab, record, its [runs](../guide/13-run-registry.md#a-launchs-runs) (each its page; two compared; a notice when one says otherwise than the launch how it ended), its config file as written on
its host, attempts, checkpoints), a recorded run of this machine by its address (`/runs/RUN`), sessions compared (`/comparisons?mission=..&experiment=LAUNCH/EXPERIMENT&metric=loss:min`: seed groups
with each metric's mean ± std, the sessions with the hyperparameters that differ, a
metric column ordered best first by its direction, the config they share, problems; the curves of
the tags picked, a line per session and each seed group's mean with its ±std and min-max
bands, refreshed while sessions run; a launch's **Compare sessions**), the session files and the editor of one (`/configs/PATH`: an
outline of the session, marking what the edit changed, values from an
include and problems; a form of the selected part, each value typed from
its component's schema with its base value, default and reset, a field
the schema has and the session does not shown with its default greyed
out (typed over, it is set), a required one marked required, an optional
one with no default offered to add, a
[deprecated](../concepts/component-model.md#deprecated-keys) one only where the
session writes it, with what to do instead (a folded line tells of the
others); the
changes: the overrides as recorded, problems, each opening its place,
the check as `launch` would run it as typing settles, Launch, and Save as
a session file; wiring as selects, a component's dependencies offering
the session's instances of the component each names, the roles offering
the components of their kind; Add component from the catalog, under its
group when the session has that group (else at the top level), under a name the session does not have; and a YAML view of the
whole session, applied as the fewest overrides over the base), the
missions (`/missions`: every mission file, each with how many launches it
has and its newest, a session file launched by itself as its generated
mission file; and the files launched from that are no longer in the
repository), a mission
(`/missions/PATH`: its overview, with its launches listed under Mission history, each with the version of the file it ran,
v1, v2, … and whether that is the file now, one launch's file shown or
compared with the file now, two launches' files compared; then its Mission summary, version history and YAML, and
Preview launch, one box with a host (and a host per job, each host's jobs one launch) and the code to run, what it
would launch, what launching would do, and Launch) and the
sweep builder (**Edit mission**, `/missions/PATH?edit=true`, or a new one
from a session file at `/missions/new?from=PATH`: the mission's name and note; jobs added, renamed and
removed, each with its resources (one added or taken away), the most at
once (`max_parallel_experiments`) and its `stop_grace_period`; each recipe's
sessions (one written as `config_file`, more as `config_files`), overrides
and vary rows as forms, with a list of their combinations to tick
(`selection_rules`); under **Advanced** the project file, the engine
options (one a line) and `code`, `code_to_run`, `python_packages` and
`data_sources` as YAML; a row's address picked from the session's places,
the experiments it would make and its problems previewed as typing
settles for a picked host, with the files as they are, each problem on its
row; the launches it runs after (After); Save / Save as, the file's comments
kept; **Back to its mission page**, where it is launched), the
operations, and an operation (what it was to do, its log as
it runs, how it ended; Cancel while it runs). An action's button prepares
it and shows what it would do; Confirm runs that, and only that (it is
checked again as it starts), and a drawer follows it. A field the API
always answers is required in the contract, and one with a default may be
left out of a request (`ApiModel`; the client is generated with
`--default-non-nullable false`).

| Option | Does |
|---|---|
| `--port PORT` | the port (default `8790`; `0` picks a free one) |
| `--no-browser` | print the address without opening a browser |

- **Where it listens.** `127.0.0.1` only; there is no option for another
  address. From another machine, tunnel the port:
  `ssh -L 8790:127.0.0.1:8790 HOST`, then open the same address.
- **The token.** Each start makes a new one. The address it prints and
  opens carries it after `#token=`, a part the browser never sends to a
  server. Every `/api/` request needs it as `Authorization: Bearer TOKEN`;
  a query string or cookie is never read.
- **Other pages.** A request whose `Host` is not `127.0.0.1:PORT` or
  `localhost:PORT` is refused, and so is a change (`POST`, `PUT`, `PATCH`,
  `DELETE`) whose `Origin` is not the bridge's own.
- **One per user.** The running bridge holds
  `$XDG_STATE_HOME/naavik/bridge/bridge.lock` (mode `0600`: its pid, port
  and token). A second start prints the running one's address and exits
  with status `1`; so does a port in use. Outside a Git repository it exits
  with status `2`.

A number that is not finite (NaN, infinity) is `null`. Every error has one shape: `{"code", "message", "problems": [{"kind",
"message", "location"}]}`; a client branches on `code`. A refusal's `message` says what could not be
done and its `problems` say why, one each (nothing can be resumed: each experiment and its reason); the
command line prints the same reasons listed under its `error:` line. A message names an option by its
flag, as the command line spells it; the API's field is that name with `_` for `-`, plural when the
option repeats (`--restart` is `restart`, `--experiment` is `experiments`).

## Session summaries

`summarize` is a separate program, not a flag of your training entry point:
it reads finished (or running) sessions and compares them, one row per
session directory (a resumed session is one session, of several runs). See
[Comparing sessions](../guide/12-comparing-sessions.md) for what the report holds.

```bash
naavik summarize ROOT [ROOT ...] [options]
# or: python -m naavik.reporting summarize ROOT [ROOT ...] [options]
```

| Argument | Default | Meaning |
|---|---|---|
| `ROOT` | | A directory to look for sessions (`session_*` directories) in: a `sessions_dir`, a directory above several, one session directory, a launch directory, or a launch's fetched copy. A ROOT, `--runs` or `--mission` is needed |
| `--runs RUN` | | The session directories of a [recorded run](../guide/13-run-registry.md) (a run id or a unique beginning; repeatable) |
| `--mission LAUNCH` | | A launch (its ID or its receipt): read on this machine when it ran here, else from its fetched copy; never downloaded (repeatable) |
| `--fetched DIR` | the project's fetched directory | Where `naavik fetch` put launches from other hosts |
| `--metric TAG[:min\|:max]` | every tag, last only | A scalar tag to report; with a direction its best value too (repeatable) |
| `--tags GLOB` | | Also report every tag matching `GLOB`, last value only (repeatable) |
| `--last-n N` | | Also report the mean of each tag's last `N` points |
| `--sort TAG` | session id | Order groups and sessions by the best value of this `--metric` (it needs a direction) |
| `--include GLOB` / `--exclude GLOB` | | Choose sessions by id (repeatable) |
| `--seed-key KEY` | `session_config.rng_seed` | A seed: a config path, or `component:path` inside that component's entry wherever it is listed; replaces the default (repeatable) |
| `--no-seed-groups` | | Report sessions only, without grouping over seeds |
| `--ignore-key PATH` | | A config path not to compare, added to the defaults `session_config.sessions_dir`, `ddp.master_addr`, `ddp.master_port`, `resources.ddp.master_addr`, `resources.ddp.master_port` (repeatable) |
| `--no-default-ignores` | | Compare the default ignored keys too |
| `--format markdown\|csv\|json` | `markdown` | Output format |
| `--table groups\|sessions` | `groups` (`sessions` with `--no-seed-groups`) | With `--format csv`: which table |
| `--output PATH`, `-o PATH` | standard output | Where to write the report; never inside a session directory |
| `--strict` | | Exit with status 1 when the report lists problems |

Exit status: `0` the report was written; `1` it was written, has problems,
and `--strict` was given; `2` no report could be made (no sessions, a tag no session
writes, an unknown seed key, conflicting options), with the reason on
standard error.

## Running the engine yourself

The engine's own options (`--config`, `--resume-session`, `--extend-session`,
`--override`, `--debug`, and the process-monitoring timeouts), for a program
of your own such as `python -m my_project.train`, are on
[Running the engine from Python](engine.md).

---

**See also:** [Architecture and process model](../concepts/architecture.md)
explains what these timeouts are measuring.
