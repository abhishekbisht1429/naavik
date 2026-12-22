# Tags: naming what you will compare

[← Docs](../README.md) · [Project README](../../README.md)

A **tag** is a name you give to things in a checkout, so you can find them
again and compare them: `baseline`, `lr-sweep`, `ablation`. You can tag
anything the checkout's file-and-launch graph draws: a config file
(`file:<path>`), a launch made from it on this machine (`launch:<ID>`), or one
of that launch's experiments (`experiment:<launch ID>/<name>`). Each tag has a
colour and a description. Tags are not
[annotations](../guide/08-missions.md#stars-tags-and-notes-annotate), which put tags, a star or a
note on any launch, experiment or run. A tag here belongs to one checkout and
its graph.

## Where tags are kept

The tags are kept on this machine, one set per checkout, in naavik's own
store: `$XDG_STATE_HOME/naavik/version-trees/tags/`. Nothing is written into
the repository, and Git never sees them. Every change to the tags is
recorded as a version: making, putting on, taking off, renaming,
recolouring, describing or deleting a tag. **Undo** takes back the latest
change and **redo** makes it again, as for the
[config history](config-history.md). Two programs changing the tags at once
lose nothing, because each change is written under the store's lock.

A tag has one of four colours: lime, violet, orange or sky. A new tag
takes the next one unless you give one, by its name or its `#rrggbb`. They are
the glows Home's graph draws round what lit tags select. On the graph's dark
background no more than four soft glows stay told apart, so there are four.
A tag kept in a colour an older naavik gave it reads as the nearest of the
four. A tag's name is at most 64 characters, with no spaces at its ends.

## What a tag stays on

- **A config file you rename or move** through naavik keeps its tags.
  naavik follows the file through the moves recorded since it was tagged.
- **A launch or an experiment that is not in the graph now** keeps its tag.
  Examples: a deleted launch, or experiments whose launch has not been
  observed yet. Listings show these apart, as `gone`. When the launch is
  restored, the tag applies to it again.
- **Only what the graph has can be tagged.** A launch made from another
  checkout, or a run, is refused.

## What a tag selects

A tag is on what you put it on (`direct`). It also **selects what hangs
under** those things in the graph:

- a tag on a launch selects that launch's experiments;
- a tag on a mission file selects the launches made from it, and their
  experiments;
- a tag on a session file selects the missions running it, and everything
  under those.

Selection follows the graph's edges backwards, along `experiment_of`,
`launched_from` and the config files' own relations. It never goes from one
launch to another. A launch that runs after, analyses or was trained from a
tagged launch is not selected by that tag. `naavik tags members NAME
--of experiment` lists the experiments a tag selects. Comparing builds on
this.

## On Home

Home's **Tags** button, among its graph's controls, opens a panel listing the
tags; a click on one lights what it selects on Home's graph and dims the rest. Up to four tags can be lit at once, each
glowing round what it selects in a colour of its own, and the pointer over a
tag's row shows only that tag's. The panel also renames, describes,
recolours, deletes and makes tags, with undo and redo. A dot's side panel
puts tags on it and takes them off
([Home's graph](campaigns.md#home-the-repository-as-a-graph)).

## Commands and routes

`naavik tags` makes and changes tags, and lists them
([the command](../reference/cli.md#naavik-tags)). The bridge serves the same
store under `/api/v1/tags` ([the routes](../reference/cli.md#naavik-bridge)). Either
one sees the other's changes at once.

`naavik tags import-annotations` copies in the tags that annotations already
put on this checkout's launches and experiments. Run it once to start from
those. It skips run targets and launches of other checkouts, and counts them.
