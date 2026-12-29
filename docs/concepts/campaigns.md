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
one -- by what it runs, never by its folder (an analysis of a launch made
as a mission file in the builder is saved in `missions/launch-analysis/`;
one started from the launch's page is a launch of its session file's own
mission, with no file). The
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
session, a session includes a shared component), moving as they settle and
slowing together till they rest,
like Obsidian's graph view, in bright colours on a dark ground. Drag a dot
and its neighbours follow; drag a ring by its outline and its group moves;
drag anywhere else to pan, and scroll to zoom. The view follows the dots as
they first settle (and again when they move to other rings or tiers);
**Everything in sight** brings every dot back into view from where it is
now. Above the graph is one row: the search and the state buttons on the
left; **Shown**, **View** (rings, states hidden, names, tiers, layout, lone dots: a
dot on it when any is not as it first was) and Graph | List on the right. On the graph are
zoom, **Everything in sight** and **Forces** (top right) and the legend
(bottom left). The graph fills what is left of the window. Hovering over a dot makes it glow, writes its name, lights its lines
and says what it is, and nothing else dims; double-clicking opens its page
in a tab of its own (Home stays in its tab), as its panel's **Open** does.
A mission is called by its mission's name (its file's `name:`), beside its
dot, in the side panel and on the trail, with its file's path on hover and in
the panel; any other file by its file's name. The search finds a dot by its
path or by the name beside it.
Selecting one opens its side panel: a file's path, campaign and problem,
what it uses and what uses it, and its launches, with **Open**, pin,
rename, duplicate (a session), delete and (for a file in no campaign) **Move into a campaign**; a
launch's state, host and time, the file it was launched from, the launches
it runs after or analyses and those following it, and its experiments, with
**Open** and delete; an experiment's state, settings and launch, with
**Open**. Anything the panel names selects its own dot. The graph is read again every
half minute while Home is open; a dot already drawn stays where it is.

A session's, a mission's and a launch's page has the same graph around it
(**Graph around it** in its header): what is a step from it at first,
further on asking, its launches shown. On a launch's page that graph draws
what it runs after and what analyses it, as lines between launches; its
**Launch dependencies** still say which of their jobs it waited for.

- **Colours:** by kind at first, the same in every repository: missions
  and sessions by their type too (missions in teal, blue and green: training
  teal, analysis blue, a deep sea-green for one running both; sessions in pink and violet:
  training, analysis), as launches (one analysing others' checkpoints is an
  analysis launch), grey when the type is not known. A colour in the legend
  hides or shows its dots, and
  the legend folds to its top line; hover and **List** say the type in
  words.
- **Dots:** every dot is a glowing neon ring, larger the more lies under it:
  the dots of later tiers it reaches down its lines, each counted once
  (a shared component used by many sessions, a mission over many launches
  and their experiments), on a log scale to a most, the same with **Tiers**
  on or off; it counts only what is shown, and a kind
  with no tier is larger the more lines it has instead;
  a launch has a small dot at its middle in its state's
  colour, as its state's badge (green completed, blue running, yellow waiting, red failed,
  orange interrupted, grey cancelled or unknown), and an experiment's ring is
  all in its state's colour (cream before it was first observed; the
  legend's **Experiments** swatch shows the colours they take); a launch or an experiment
  running glows in the running blue, the glow brightening and fading in
  place, still seen zoomed out (lit and steady where the system asks for
  less motion); a missing file has a
  dashed ring, and one with a problem is circled in red. Only the hovered
  and the selected dots' names are written: **All names** writes every
  one.
- **Lines:** grey and solid, as a file includes, runs or installs another
  and a launch runs after another; the three that say where a launch came
  from each have a pattern and a colour of their own, so they are told
  apart at a glance: **launched from** (a launch to its file) in violet
  dashes, **analyses the checkpoints of** in blue dots, **was trained from
  the checkpoints of** in teal dashes and dots. The legend draws each beside
  its words; hover still says them on the line.
  A line keeps out of a ring that holds neither of its ends: it goes round
  its edge instead of through it (it still crosses a ring an end of it is
  in).
- **Rings** (in **View**, a switch for each kind; **Campaigns** on at first):
  **Campaigns** draws a circle round each campaign's files and launches, its
  name along the top. **Folders** rings each folder of sessions and shared
  components (a session and the shared components in the mirrored folder
  share one; a chain of folders holding the same files is one ring, and a
  folder holding one file has none).
  **Missions** rings a mission file with
  the launches made from it and their experiments, named as the mission is
  (its `name`, as its dot is, not its file's: a mission drafted from a
  session keeps that session's file name); an analysis launch is in
  its own analysis mission's ring; a launch whose file is gone, in one named
  as its newest launch recorded. Sessions and shared components, which missions share, are
  in none. **Launches** rings a launch with its experiments, named as the
  trail names it, once two of them or more are shown. Rings nest in that
  order: folder and mission rings inside their campaign's, launch rings
  inside their mission's; with an outer
  kind off, the inner rings take its place. Without tiers, missions and
  launches stay in their campaign's ring, in a lane of their own round its
  folder rings (as wide as they need); with tiers, see **Tiers**. Shared components
  every campaign uses are in none, and are kept out of them. The rings are
  soft: a dot dragged out stretches its ring and drifts back; a ring dragged
  into another, with tiers too, pushes it aside, and both go back when let go. With every
  switch off there are none. A mission's ring is in its mission's colour
  (training teal, analysis blue, mixed sea-green; one whose file is gone, as
  its launches' type gives) and a launch's in its launch's (slate violet, plum
  for an analysis launch: apart from every state's colour its experiments take); campaigns are a pale pearl frame and folders orchid.
  **View** shows each kind's colours beside its switch. A ring
  inside another is drawn thinner and fainter, its name in smaller, lighter
  type, so the outer rings read first. A ring's name is written along its
  edge, and only when it fits there: zoomed out, the small rings' names go,
  and come back as you zoom in. Hovering a ring's outline says its name. Rings chosen before there were switches carry
  over ("by folder": Campaigns and Folders; "No rings": none).
- **Tiers** (in **View**, a pill as **All names** and **Lone dots**: lit when on):
  lays the dots out on circles by what they are made from: shared components
  and other files first, then sessions, missions, launches, and experiments
  last (the project's own files, when shown, before them all). Inside each
  ring its first tier is in the middle and each next tier on a circle round
  it, further out (a campaign: its shared components in the middle, its
  sessions round them, its mission rings round those; a mission in the middle
  of its launch rings, each launch in the middle of its experiments); one
  hanging from a tier two or more up (a session file launched on its own: its
  launch hangs from the session) goes on the circle just past it, beside the
  missions, not a circle out; a mission's ring whose file is gone (nothing
  above it in its campaign) stands with the other missions' rings, as does
  anything with nothing above it on its tier's circle. The rings inside a ring stand whole on the
  circle of their top tier, and the dots in no ring go round the graph's
  middle the same way, so with every ring off the whole graph is one set of
  circles round one middle. Which way round each dot goes follows what hangs
  under it: each branch takes a slice of its parent's turn as large as how
  much hangs under it, beside what it shares the most with, so lines cross
  less; a launch's experiments sit together, however many, and a tier too
  crowded for its circle goes round on a few close circles. Each ring is
  round the middle of what it holds, so no two rings overlap. The places are
  worked out once for what is shown, so the same graph lands the same way
  each time; a dot or a ring dragged away and let go glides back to its place
  (most of the way in under a second, slowing as it comes in).
- **What is shown:** the search lights the dots it matches and dims the
  rest; **Shown** chooses the kinds (the project and requirements files are
  hidden at first: every mission uses the project file, which would pull
  everything into one star). **Launches** among them shows the launches made
  from here, each joined to the file it was launched from (where it is
  now), to the launch it runs after and to those whose checkpoints it
  analyses. **Experiments** among them shows each launch's experiments,
  joined to it, as last observed; while the graph is shown (Home, the map,
  a page's own graph) the bridge asks each host about its launches not yet
  ended, as a launches view does, and the graph is read again as each host
  answers, so a launch that ended is drawn so without its page being opened
  (a launch never observed, whose receipt does not name its experiments,
  has none until its host answers). **Lone dots** hides
  the files nothing names.
- **States:** once launches or experiments are shown, buttons with how many
  are running, waiting, failed, partly failed (some experiments done, the
  others failed: its middle dot half green, half red), done and stopped. One
  or more of them chosen, those dots stay lit and the rest dim; no dot moves
  or goes. The counts stay those of all of them. One whose state is not known
  is under none of them.
- **Tags** (Home): the **Tags** button opens a panel below it listing the
  checkout's [tags](tags.md), each with how many things it is on and its
  description; hovering over a dot says its tags. A click on a tag lights
  it, another turns it off. Up to four tags can be lit at once, each in a
  colour of its own: its own colour when no other lit tag has it, otherwise
  the first free one, kept while it is lit. With the pointer over a tag's
  row, only what that tag selects is lit. The button shows the lit tags'
  colours. Each tag's menu renames it, describes it, gives it another colour
  or deletes it; a new tag is made by name at the foot, and each change is
  undone and redone there. What a lit tag selects keeps its lit look and
  gets a soft glow in the tag's colour outside its ring. A dot in several
  lit tags has its glow shared equally among their colours, clockwise from
  the top. The launches of the experiments among them stay lit without a
  glow, and the rest dim, as with the states. While tags are lit, no dot
  glows in its own colour, so a glow always means a tag; no dot moves. The
  side panel of a file, launch or experiment lists its tags, each taken off
  with its ✕, and puts one more on by name (an existing tag, or a new one).
- **Hide** (in **View**): a chip for each of those states, with how many are
  in it. The states chosen are not drawn, nor what a hidden launch holds (its
  experiments), so the failed launches and experiments you rarely need are
  out of the way; the rest close up. A hidden state has no button to light.
  Files, the page you are on and the selected dot always stay.
- **Forces** sets how hard dots push apart, how long a line is, how hard
  they are pulled to the middle, how hard a dot with more lines pulls the
  rest (like gravity: **Pull of big dots**), how hard a dot is pulled to
  its ring and to its tier, and the room each dot keeps round itself
  (**Space between dots**: more room spreads the dots, and their rings grow
  with them); **Lay out again** replays the settling.
- **Kept in this browser:** the kinds shown, the colouring and the colours
  hidden, the legend folded, the states hidden, the rings, **All names**,
  **Tiers** (and rows or circles), the layout, **Lone dots**, the forces and
  how far a graph around a page reaches are kept in this browser's local
  storage, so Home opens as you left it (every graph around a page shares
  one set). The search and the selection start empty on each visit.
  **Reset to defaults**, under **Forces** (**Settings** in the disk), puts every kept choice back.
- **List** shows the same dots as a table.

### The map: where a page is

Every page but Home has a round button at its bottom right corner that projects
a small map out of it: this same graph, launches and experiments shown, in its
tiers. It opens on the page's own dot, pulsing, with what is joined to it in
sight; the pages the tab went through stay lit. Zoom out for the rest; the
button with the target puts the page back in the middle.

- A click on a dot opens its page in the tab, and the map goes there at the
  zoom it has. With **Cmd** or **Ctrl** held the page opens in a tab of its own.
- A run, a comparison of runs within a launch and an analysis's results are
  shown at their launch, a campaign at its ring; a page that is none of them
  (the hosts' jobs, a comparison) at the last page before it that is.
- The map hides the states Home's **View** hides, and rings with every kind
  of ring (campaigns, folders, missions, launches). The state buttons light
  and dim as above (closing the map forgets them). The last button opens the
  map large, with the search and every filter; its **Hide** is Home's.
- The button or **Escape** closes it. Opened again it starts anew: only where
  the dots are is remembered. The graph is read while the map is open, not
  before.

Any graph in the control room is drawn by one module (`bridge-ui/src/ui/graphs`),
built as the figures are: a graph and its style become a *scene* (`model.ts`),
which a *renderer* draws (`renderers/renderer.ts`). d3's force layout, drawn
on a canvas, is the one adapter today (`d3Force.ts`), kept honest by a
conformance suite (`e2e/graphs-conformance.spec.ts`) that another library's
adapter would pass too. The bridge serves the graphs as one view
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

## Duplicating a session

A session file is duplicated with the copy icon beside its pencil (on its
card, at the top of its page, or in Home's side panel). The copy goes in the
same folder under a name you give (`<name>-copy` unless changed), never over
an existing file, and opens. It keeps the session's comments and text, and
its `includes` name the same shared files. It has a history of its own, and
none of the original's launches or missions. It is made from the file as
saved, so on the session's page it waits for unsaved changes. A session that
does not load is not duplicated; the dialog says why.

## Renaming a mission

A mission is called by the `name:` its file gives it, which need not be its
file's name: an analysis mission's file is named by when it was made. On a
mission's page the pencil beside its name renames the mission, and the one
beside its path renames its file. Renaming the mission changes what it is
called everywhere and what starts the IDs of its next launches; its file is
renamed with it only when it was named after the mission, and otherwise
keeps its name. It is recorded in the file's history like a file's rename.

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
