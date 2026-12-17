# Campaigns

[← Docs](../README.md) · [Project README](../../README.md)

A **campaign** is the missions of one purpose (say, *how ViTs scale*), with
the session files and shared component configurations they are made from.
It sits above the mission: a repository holds campaigns, a campaign holds
sessions and the missions that run them.

```text
repository
 ├─ shared-components/              global components: every campaign's
 └─ campaigns/
     ├─ vit-scaling/                one campaign: its folder's name is its name
     │   ├─ campaign.yaml           its description
     │   ├─ sessions/               its session files
     │   ├─ missions/               its mission files
     │   └─ shared-components/      configurations its sessions share
     └─ scratch/                    the default campaign
```

(`campaigns/` and `shared-components/` are the project file's
`layout.campaigns` and `layout.shared_components`.)

## Why campaigns

Without them, every session and mission of a repository sits in one
folder, and a fragment shared by two sessions is shared by every session
that includes it, whatever it is for. A campaign keeps one purpose's files
together and apart from the others':

- **A campaign depends on no other campaign.** Its files name only files of
  their own campaign and the repository's shared components, so a
  campaign's mission runs only its own campaign's sessions. A launch,
  `naavik validate` and `naavik render` refuse a mission or session that
  reaches into another campaign, before any host is asked; the control
  room's mission builder says so in its preview. To use another campaign's
  file, copy it, or move it into the campaign.
- **Sharing has a level.** A component's configuration is shared in its
  campaign (`<campaign>/shared-components/`) or globally: **global
  components**, in the repository's `shared-components/`, which every
  campaign may include. Either can be brought back into one session alone,
  and a file moves between its campaign and the global components
  (`moves.move_shared_files`, every include of it rewritten): shared
  globally unless it includes its campaign's files (move them with it),
  brought into a campaign only when no other campaign's file uses it.
- **Launches have a campaign**: the campaign of the file they were launched
  from, so a campaign's launches can be listed apart. In the control room a
  campaign's launches are grouped by their state, and in each state by the
  file they were launched from (a launch whose receipt records no file, by
  the name its id starts with), or by a value of their experiments' sessions
  ([Missions](../guide/08-missions.md)).

Every new session goes in a campaign: one made without naming a campaign
goes in the default campaign, `scratch`, made the first time it is needed.

## Working with campaigns

From the command line ([`naavik campaigns`](../reference/cli.md#naavik-campaigns)):

```bash
naavik campaigns new vit-scaling --description "how ViTs scale"
naavik campaigns new-session small --campaign vit-scaling \
    --components-package my_project.components --iterations 10000 \
    --seed 0 --sessions-dir runs
naavik campaigns new-mission sweep --campaign vit-scaling \
    --session campaigns/vit-scaling/sessions/small.yaml
naavik campaigns show vit-scaling
```

In the control room ([`naavik bridge`](../reference/cli.md#naavik-bridge)),
**Campaigns** (in the top bar) lists the campaigns; a campaign's page has its missions, its
sessions, its shared components (what each file defines, and what uses
it) and its launches, with **New session** and **New mission** there. Its
missions and its sessions are in side tabs by session type (**Training**,
**Analysis**, ...): a mission in that of the sessions it runs, **Mixed**
for one running sessions of more than one type, **Not known** for one
running a session that does not load -- each shown only when it holds
one -- by what it runs, never by its folder (new analyses of a launch are
made in `missions/launch-analysis/`). The
**Components** page shows the components configured in the repository, a
campaign or one of its sessions, and makes a new shared component: its
values are filled in the same form as a component's on the session canvas,
and checked by the component's own code when it is saved. A component's dialog on
the session canvas shares it in the campaign or across campaigns, or keeps
a shared one in this session.

## Home: the repository as a graph

The control room opens on **Home**: a line of counts (campaigns, missions,
sessions, shared components, launches running, files with a problem), then
every config file as a dot and every reference as a line (a mission runs a
session, a session includes a shared component), moving as they settle,
like Obsidian's graph view. Drag a dot and its neighbours follow; scroll to
zoom, drag the empty space to pan. Hovering over a dot lights it, its lines
and its neighbours, and says what it is; double-clicking opens its page.
Selecting one opens its side panel: a file's path, campaign and problem,
what it uses and what uses it, and its launches, with **Open**, pin,
rename, delete and (for a file in no campaign) **Move into a campaign**; a
launch's state, host and time, the file it was launched from, the launches
it runs after or analyses and those following it, with **Open** and delete.
Anything the panel names selects its own dot. The graph is read again every
half minute while Home is open; a dot already drawn stays where it is.

A session's, a mission's and a launch's page has the same graph around it
(**Graph around it** in its header): what is a step from it at first,
further on asking, its launches shown. On a launch's page that graph draws
what it runs after and what analyses it, as lines between launches; its
**Launch dependencies** still say which of their jobs it waited for.

- **Colours:** by campaign at first (shared components and files in no
  campaign are groups too), or by kind, or by the state of the newest
  launch made from each file. A colour in the legend hides or shows its dots.
- **Shapes:** a mission is a diamond, a session a circle, a shared
  component a square; a missing file is hollow, and one with a problem is
  ringed in red. A dot grows with its lines.
- **What is shown:** the search lights the dots it matches and dims the
  rest; **Shown** chooses the kinds (the project and requirements files are
  hidden at first: every mission uses the project file, which would pull
  everything into one star). **Launches** among them shows the launches made
  from here, each joined to the file it was launched from (where it is
  now), to the launch it runs after and to those whose checkpoints it
  analyses. **Lone dots** hides the files nothing names.
- **Forces** sets how hard dots push apart, how long a line is, and how hard
  they are pulled to the middle; **Lay out again** replays the settling.
- **List** shows the same dots as a table.

Any graph in the control room is drawn by one module (`bridge-ui/src/ui/graphs`),
built as the figures are: a graph and its style become a *scene* (`model.ts`),
which a *renderer* draws (`renderers/renderer.ts`). ECharts' force layout is
the one adapter today (`echartsForce.ts`), kept honest by a conformance
suite (`e2e/graphs-conformance.spec.ts`) that another library's adapter
would pass too. The bridge serves the graphs as one view
(`/api/v1/graphs/file-and-launch`, `/api/v1/graphs/launches`).

## Renaming a file

A session, mission or shared component file is renamed in its folder with
the pencil beside its name (on its card or at the top of its page), or with
`naavik campaigns rename PATH NAME`. The new name is planned as it is
typed: every file naming it (a mission running the session, a session
including the shared file) is shown rewritten, and the rename is refused
when a session would load differently. A mission whose `name:` is its
file's name gets the new name too (the name that starts its launches'
IDs). The rename is recorded in the file's history, so **Undo** there takes
it back. Its launches stay with it: they are listed under the file where it
is now, through every rename and move recorded since they were launched,
and a launch's page names the file it was launched as. A rename made by
hand or with `git mv` is not followed. Nothing is committed.

## Deleting and restoring

A session, mission or shared component file, a launch, or a whole campaign
is deleted with the trash button beside it (on its card, at the top of its
page, on a launch's page), or with `naavik delete TARGET...`. The plan comes
first:

- **What goes with it.** A file goes with the launches made from it (their
  records on this machine: receipt, state, stars, tags and notes); a
  campaign with every file in it and their launches.
- **What is in the way.** A file is not deleted while something left
  depends on it: a mission running the session, a session including the
  shared file, a launch made from it or analysing its checkpoints. Delete
  them together, or change them first. A launch still running is cancelled
  first.
- **What is kept.** Results on hosts are never touched: a launch's
  experiments, checkpoints and logs stay on its host.

Nothing is moved to a trash: a deletion is recorded in the version history,
like any other change, so nothing is ever lost. **Deleted** (in the top
bar) or `naavik deletions list` shows every deletion, newest first; one
opened shows its files as they were and its launches, and **Restore**
(`naavik deletions restore ID`) brings everything back as it was, unless a
file is at one of its paths again. A launch whose file is gone says so on
its page: deleted (with a link to restore it), or gone some other way (by
hand, by Git), when it can be brought back as it was launched, or followed
to the file it is now if it was renamed outside naavik. Nothing is
committed.

## A repository made before campaigns

Its files are in no campaign, and keep working as before: files outside
campaigns name each other as they always have. Move them into a campaign
when you like: `naavik campaigns move PATH... --to NAME` (or **Not in a
campaign** on the control room's Campaigns page) plans the move first,
printing where each file goes and every reference rewritten, then writes
every file or none. The launches made from a moved file stay with it, as
with a rename. Nothing is committed.

## The details

The exact rules (what a file may name, how a move is planned, how a
launch's campaign is read, the sharing levels) are in
[Config files, the execution graph, and session edits](config-files-and-session-edits.md#campaigns).
