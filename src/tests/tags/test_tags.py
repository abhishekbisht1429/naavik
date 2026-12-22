"""A checkout's tags (`naavik.tags`, `naavik tags`): made, put on what its
file-and-launch graph has and taken off, renamed, coloured, described and
deleted, each change undone and redone; a tagged file followed when it is
renamed; what a tag selects through the graph; members gone and back;
the annotations' tags imported; two writers at once; one checkout's tags
apart from another's."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from naavik import tags
from naavik.cli import main as naavik
from naavik.graphs import Edge, Graph, Node, Relation, Schema
from naavik.launcher.actions.file_and_launch_graph import EXPERIMENT_OF, LAUNCHED_FROM

SWEEP = "sweep-20261220T090000Z-0123456789ab"
PROBE = "probe-20261221T090000Z-0123456789cd"
OTHER = "eval-20261219T090000Z-abcdef012345"


@pytest.fixture
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    return tmp_path / "state"


@pytest.fixture
def repository(state, tmp_path, capsys):
    """A checkout with a campaign, a session and a mission running it (made as `naavik campaigns` makes them)."""
    root = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "naavik-project.yaml").write_text("layout: {}\n")
    for argv in (["new", "vit"],
                 ["new-session", "small", "--campaign", "vit", "--components-package", "p", "--epochs", "1",
                  "--seed", "0", "--sessions-dir", "runs"],
                 ["new-mission", "sweep", "--campaign", "vit", "--session", str(root / "campaigns/vit/sessions/small.yaml")]):
        assert naavik(["campaigns", *argv, "--repository", str(root)]) == 0, capsys.readouterr().err
    capsys.readouterr()
    return root


SESSION, MISSION = "file:campaigns/vit/sessions/small.yaml", "file:campaigns/vit/missions/sweep.yaml"


def run(capsys, root: Path, *argv: str) -> tuple[int, str, str]:
    capsys.readouterr()
    code = naavik(["tags", *argv, "--repository", str(root)])
    out, err = capsys.readouterr()
    return code, out, err


def listed(capsys, root: Path) -> list[dict]:
    code, out, err = run(capsys, root, "list", "--json")
    assert code == 0, err
    return json.loads(out)


def graph(*, launches: bool = True) -> Graph:
    """A file-and-launch graph as `with_experiments` makes it: a mission running a session; the launch made
    from the mission and its two experiments; a launch analysing it, and its experiment."""
    files = [Node("file:m.yaml", "mission", None), Node("file:s.yaml", "session", None)]
    made = [Node(f"launch:{SWEEP}", "launch", None), Node(f"launch:{PROBE}", "launch", None),
            *(Node(f"experiment:{SWEEP}/main/{n:03d}", "experiment", None) for n in (0, 1)),
            Node(f"experiment:{PROBE}/main/000", "experiment", None)]
    edges = [Edge("file:m.yaml", "file:s.yaml", "runs")]
    if launches:
        edges += [Edge(f"launch:{SWEEP}", "file:m.yaml", LAUNCHED_FROM), Edge(f"launch:{PROBE}", f"launch:{SWEEP}", "analyses"),
                  *(Edge(f"experiment:{SWEEP}/main/{n:03d}", f"launch:{SWEEP}", EXPERIMENT_OF.name) for n in (0, 1)),
                  Edge(f"experiment:{PROBE}/main/000", f"launch:{PROBE}", EXPERIMENT_OF.name)]
    schema = Schema(("mission", "session", "launch", "experiment"), (
        Relation("runs", ("mission",), ("session",)), Relation(LAUNCHED_FROM, ("launch",), ("mission",)),
        EXPERIMENT_OF, Relation("analyses", ("launch",), ("launch",))))
    return Graph(schema, tuple(files + (made if launches else [])), tuple(edges))


def test_a_tag_put_on_a_config_file_is_listed_shown_and_follows_the_file_when_it_is_renamed(repository, capsys):
    code, out, err = run(capsys, repository, "add", "baseline", str(repository / "campaigns/vit/sessions/small.yaml"))
    assert code == 0, err

    assert listed(capsys, repository) == [{"name": "baseline", "colour": tags.TAG_COLOURS[0], "description": "",
                                           "members": [SESSION], "gone": []}]
    code, out, _ = run(capsys, repository, "show", "baseline")
    assert code == 0 and SESSION in out

    assert naavik(["campaigns", "rename", str(repository / "campaigns/vit/sessions/small.yaml"), "tiny", "--repository", str(repository)]) == 0
    assert listed(capsys, repository)[0]["members"] == ["file:campaigns/vit/sessions/tiny.yaml"]
    assert run(capsys, repository, "remove", "baseline", "file:campaigns/vit/sessions/tiny.yaml")[0] == 0
    assert listed(capsys, repository)[0]["members"] == []


def test_each_change_to_the_tags_is_undone_and_redone_in_turn(repository, capsys):
    steps = [("create", "ablation", "--colour", "violet", "--description", "what each piece adds"),
             ("add", "ablation", SESSION, MISSION),
             ("rename", "ablation", "pieces"),
             ("recolour", "pieces", "#F87F02"),
             ("describe", "pieces", "each piece alone"),
             ("delete", "pieces")]
    seen = []
    for step in steps:
        code, _, err = run(capsys, repository, *step)
        assert code == 0, err
        seen.append(listed(capsys, repository))
    assert seen[-2] == [{"name": "pieces", "colour": "#f87f02", "description": "each piece alone",
                         "members": [SESSION, MISSION], "gone": []}]
    assert seen[-1] == []

    for before in reversed([[], *seen[:-1]]):
        assert run(capsys, repository, "undo")[0] == 0
        assert listed(capsys, repository) == before
    code, _, err = run(capsys, repository, "undo")
    assert code == 2 and "nothing to undo" in err
    for after in seen:
        assert run(capsys, repository, "redo")[0] == 0
        assert listed(capsys, repository) == after


@pytest.mark.parametrize("argv, refusal", [
    (("add", "x", f"launch:{SWEEP}"), "is not in it"),
    (("add", "x", "launch:sweep"), "launch"),
    (("add", "x", "nothing:here"), "neither a graph id"),
    (("add", " x", SESSION), "no spaces at its ends"),
    (("create", "x", "--colour", "blue"), "one of lime"),
    (("create", "x", "--colour", "#3b888c"), "one of lime"),
    (("rename", "nobody", "y"), "no tag is named"),
    (("members", "nobody"), "no tag is named"),
])
def test_what_is_not_in_the_graph_or_not_well_named_is_refused_and_nothing_written(repository, capsys, argv, refusal):
    code, _, err = run(capsys, repository, *argv)

    assert code == 2 and refusal in err
    assert listed(capsys, repository) == []
    assert tags.undo_state(repository) == tags.UndoState(undo=None, redo=None)


def test_a_name_is_one_tag_and_putting_it_on_twice_changes_nothing(repository, capsys):
    assert run(capsys, repository, "create", "baseline")[0] == 0
    code, _, err = run(capsys, repository, "create", "baseline")
    assert code == 2 and "already" in err
    assert run(capsys, repository, "create", "ablation")[0] == 0
    code, _, err = run(capsys, repository, "rename", "ablation", "baseline")
    assert code == 2 and "already" in err

    run(capsys, repository, "add", "baseline", SESSION)
    before = tags.undo_state(repository)
    run(capsys, repository, "add", "baseline", SESSION)
    assert listed(capsys, repository)[0]["members"] == [SESSION]
    assert tags.undo_state(repository) == before
    assert [tag["colour"] for tag in listed(capsys, repository)] == list(tags.TAG_COLOURS[:2])


def test_a_tag_has_one_of_four_colours_by_name_or_hex_and_one_kept_in_an_older_colour_reads_as_the_nearest(
        repository, capsys):
    assert tags.TAG_COLOURS == tuple(tags.TAG_COLOUR_NAMES.values()) and len(set(tags.TAG_COLOURS)) == 4
    colour = tags.TAG_COLOUR_NAMES
    assert run(capsys, repository, "create", "best", "--colour", "Sky")[0] == 0
    assert listed(capsys, repository)[0]["colour"] == colour["sky"]
    # The colours an older naavik gave tags (amber, cyan, olive, pink) read as the nearest of the four.
    assert [tags.palette_colour(old) for old in ("#A86B02", "#7df9ff", "#a5c569", "#fd4acf")] == [
        colour["orange"], colour["sky"], colour["lime"], colour["violet"]]
    assert [tags.palette_colour(each) for each in tags.TAG_COLOURS] == list(tags.TAG_COLOURS)


def test_the_command_line_names_the_tag_colours(capsys):
    with pytest.raises(SystemExit):
        naavik(["tags", "create", "--help"])
    out = capsys.readouterr().out
    assert all(name in out for name in tags.TAG_COLOUR_NAMES)


def test_a_tag_selects_what_hangs_under_what_it_is_on_never_another_launch(tmp_path, state):
    root, made = tmp_path, graph()
    tags.add(root, "sweep", [f"launch:{SWEEP}"], graph=made)
    tags.add(root, "session", ["file:s.yaml"], graph=made)

    assert tags.members(root, "sweep", graph=made) == (
        tags.Selected(f"launch:{SWEEP}", True), tags.Selected(f"experiment:{SWEEP}/main/000", False),
        tags.Selected(f"experiment:{SWEEP}/main/001", False))
    assert [item.node for item in tags.members(root, "session", of="experiment", graph=made)] == [
        f"experiment:{SWEEP}/main/000", f"experiment:{SWEEP}/main/001"]
    assert [item.node for item in tags.members(root, "session", of="launch", graph=made)] == [f"launch:{SWEEP}"]
    assert tags.members(root, "session", within=False, graph=made) == (tags.Selected("file:s.yaml", True),)
    with pytest.raises(tags.TagError):
        tags.members(root, "session", of="run", graph=made)


def test_a_member_not_in_the_graph_now_stays_and_is_there_again_when_it_comes_back(tmp_path, state):
    root = tmp_path
    tags.add(root, "baseline", [f"launch:{SWEEP}", f"experiment:{SWEEP}/main/001", "file:s.yaml"], graph=graph())

    (gone,) = tags.here(root, graph=graph(launches=False))
    assert (gone.members, gone.gone) == (("file:s.yaml",), (f"launch:{SWEEP}", f"experiment:{SWEEP}/main/001"))
    (back,) = tags.here(root, graph=graph())
    assert (back.members, back.gone) == ((f"launch:{SWEEP}", f"experiment:{SWEEP}/main/001", "file:s.yaml"), ())
    assert tags.tags_by_node(root, graph=graph()) == {node: ("baseline",) for node in back.members}


def test_the_annotations_tags_on_this_checkouts_launches_are_imported_once(tmp_path, state):
    from naavik.launcher.actions.annotations import annotate, target_of
    from naavik.runs.ids import new_run_id

    marks = tmp_path / "annotations"
    for target, tag in ((target_of(mission=SWEEP), "baseline"), (target_of(mission=SWEEP, experiment="main/001"), "best"),
                        (target_of(mission=SWEEP, experiment="main/001"), "baseline"), (target_of(mission=OTHER), "baseline"),
                        (target_of(run=new_run_id()), "baseline")):
        annotate(target, "tag", tag, directory=marks)
    root = tmp_path / "checkout"
    root.mkdir()

    done = tags.import_annotation_tags(root, graph=graph(), annotations_dir=marks)
    assert done == tags.Imported(added=3, runs=1, not_here=1)
    assert [(tag.name, tag.members) for tag in tags.here(root, graph=graph())] == [
        ("baseline", (f"launch:{SWEEP}", f"experiment:{SWEEP}/main/001")), ("best", (f"experiment:{SWEEP}/main/001",))]
    assert tags.import_annotation_tags(root, graph=graph(), annotations_dir=marks).added == 0


def test_each_checkout_has_its_own_tags(tmp_path, state):
    one, other = tmp_path / "one", tmp_path / "other"
    one.mkdir(), other.mkdir()
    tags.add(one, "baseline", ["file:s.yaml"], graph=graph())

    assert [tag.name for tag in tags.tags(one)] == ["baseline"]
    assert tags.tags(other) == ()


def test_two_processes_tagging_at_once_lose_nothing(repository):
    source = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    environment = {**os.environ, "PYTHONPATH": source}
    writers = [subprocess.Popen(
        [sys.executable, "-c",
         "from naavik.cli import main\n"
         f"for n in range(6): assert main(['tags', 'add', f'w{writer}-{{n}}', '{SESSION}', '--repository', "
         f"'{repository}']) == 0"],
        env=environment, stdout=subprocess.DEVNULL) for writer in (1, 2)]
    assert [writer.wait(timeout=300) for writer in writers] == [0, 0]

    assert sorted(tag.name for tag in tags.tags(repository)) == sorted(f"w{writer}-{n}" for writer in (1, 2) for n in range(6))
