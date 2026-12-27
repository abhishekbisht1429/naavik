"""What sessions recorded (`presentation.quantities`) and where they come from
(`presentation.provenance`): known from their events, their launch's directory and its receipt."""

from __future__ import annotations

import json
import subprocess

import pytest
import yaml

from naavik import events, presentation
from naavik.components.builtin.data_recording import SessionDataSaved
from naavik.components.builtin.observability import SessionMetrics
from naavik.launcher.ports.targets import Target, this_machine
from naavik.presentation import NotFetched, PresentationError, Provenance, Quantity, RecordedSession, Selection
from naavik.session.session_events import SESSION_EVENTS_FILE


def record(session_dir, *recorded) -> RecordedSession:
    session_dir.mkdir(parents=True, exist_ok=True)
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        for event in recorded:
            writer.emit(event)
    return RecordedSession(session_dir.name, str(session_dir))


def tensor(iteration, shape=(3, 3), **more):
    return SessionDataSaved(name="confusion", iteration=iteration, path=f"data/confusion/{iteration}.npy",
                            kind="tensor", shape=shape, dtype="float32", view="heatmap", **more)


def test_quantities_are_what_the_sessions_recorded_by_name(tmp_path):
    a = record(tmp_path / "a", SessionMetrics(iteration=1, loss=2.0, values={"acc": 0.1}),
               SessionMetrics(iteration=5, loss=1.0, values={"acc": 0.4}), tensor(1), tensor(5, shape=(4, 4)),
               SessionDataSaved(name="stats", iteration=5, path="data/stats/5.csv", kind="table", shape=(3, 2),
                                columns=("class", "support")))
    b = record(tmp_path / "b", SessionMetrics(iteration=9, values={"acc": 0.7}), tensor(9))
    found = presentation.quantities([a, b])
    assert found == [
        Quantity("acc", "scalar", sessions=2, recordings=3, first_iteration=1, last_iteration=9,
                 recorded_at=((1, 9, 4),)),
        Quantity("confusion", "tensor", sessions=2, recordings=3, first_iteration=1, last_iteration=9,
                 shape=(4, 4), dtype="float32", view="heatmap",          # as its latest file in the first session
                 views=("line", "heatmap", "image", "histogram", "table"), recorded_at=((1, 9, 4),)),
        Quantity("optimizer/last_loss", "scalar", sessions=1, recordings=2, first_iteration=1, last_iteration=5,
                 recorded_at=((1, 5, 4),)),
        Quantity("stats", "table", sessions=1, recordings=1, first_iteration=5, last_iteration=5,
                 shape=(3, 2), columns=("class", "support"), views=("line", "histogram", "scatter", "table"),
                 recorded_at=((5, 5, 1),)),
    ]
    assert presentation.quantities([]) == [] and presentation.quantities([RecordedSession("none", str(tmp_path))]) == []


def test_the_iterations_a_quantity_was_recorded_at_are_runs_of_evenly_spaced_ones(tmp_path):
    every = [SessionMetrics(iteration=batch, values={"acc": 0.5}) for batch in range(1, 158)]
    some = [SessionMetrics(iteration=batch, values={"probe": 1.0}) for batch in (10, 20, 30, 31, 32, 70)]
    session = record(tmp_path / "a", *every, *some, tensor(40), tensor(80), tensor(120), tensor(157))
    at = {each.name: each.recorded_at for each in presentation.quantities([session])}
    assert at["acc"] == ((1, 157, 1),)                              # every batch: one run
    assert at["probe"] == ((10, 30, 10), (31, 32, 1), (70, 70, 1))  # each run evenly spaced; one alone is a run of one
    assert at["confusion"] == ((40, 120, 40), (157, 157, 1))        # a file per recording, placed alike
    covered = [batch for first, last, step in at["probe"] for batch in range(first, last + 1, step)]
    assert covered == [10, 20, 30, 31, 32, 70]


def test_a_file_recorded_again_or_described_badly_is_handled_and_said(tmp_path):
    a = record(tmp_path / "a", tensor(5, shape=(2, 2)), tensor(5, shape=(3, 3)),           # a resume: its file replaced
               SessionMetrics(iteration=1, values={"acc": 1.0}))
    record(tmp_path / "a", tensor(1, shape=(9, 9)))                                        # an earlier iteration, later
    path = tmp_path / "a" / SESSION_EVENTS_FILE
    lines = path.read_text().splitlines()
    broken = json.loads(lines[1])
    broken["data"] = {"name": "confusion", "iteration": "soon"}
    path.write_text("\n".join(lines + [json.dumps({**broken, "seq": 99})]) + "\n")
    (confusion,) = [quantity for quantity in presentation.quantities([a]) if quantity.kind == "tensor"]
    assert (confusion.recordings, confusion.shape, confusion.first_iteration) == (2, (3, 3), 1)
    notes = presentation.curves([a], "acc").notes
    assert sum("a session.data_saved event (seq 99) cannot be read" in note for note in notes) == 1


def test_a_tensor_recorded_before_tensors_were_named_so_is_a_tensor(tmp_path):
    a = record(tmp_path / "a", SessionDataSaved(name="old", iteration=1, path="data/old/1.npy", kind="array", shape=(2,)))
    assert [(quantity.name, quantity.kind, quantity.shape) for quantity in presentation.quantities([a])] == [
        ("old", "tensor", (2,))]


def launched(root, launch: str, seeds=(1, 2)):
    """A launch directory with an experiment per seed, each with a session that recorded `acc`."""
    for index, seed in enumerate(seeds):
        task = root / launch / "tasks" / "train" / "sweep" / f"{index:03d}"
        session_dir = task / "sessions" / "session_20261031_120000"
        record(session_dir, SessionMetrics(iteration=1, values={"acc": 0.5}))
        config = {"session_config": {"rng_seed": seed, "sessions_dir": str(task / "sessions"), "max_iterations": 10,
                                     "components_package": "my_project.components"}}
        (session_dir / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
        (task / "variant.json").write_text("[]")
    return root / launch


@pytest.fixture
def receipts(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    directory = tmp_path / "state" / "naavik" / "submissions"
    directory.mkdir(parents=True)
    return directory


def receipt(receipts, launch: str, directory, target, **more):
    (receipts / f"{launch}.json").write_text(json.dumps({
        "batch_id": launch, "batch_dir": str(directory), "status": "submitted", "nodes": {},
        **target.receipt_fields(), **more}))


def test_a_session_is_placed_by_its_launch_its_receipt_and_its_experiment(tmp_path, receipts):
    repository = tmp_path / "repository"
    subprocess.run(["git", "init", "-q", str(repository)], check=True)
    first, second = launched(tmp_path / "ran", "sweep-1"), launched(tmp_path / "ran", "sweep-2", seeds=(3,))
    receipt(receipts, "sweep-1", first, this_machine(), manifest="campaigns/vit/missions/sweep.yaml",
            repository=str(repository))
    receipt(receipts, "sweep-2", second, this_machine())                     # records no file
    alone = record(tmp_path / "alone" / "session_20261031_130000", SessionMetrics(iteration=1, values={"acc": 0.9}))
    (tmp_path / "alone" / "session_20261031_130000" / "config.yaml").write_text(yaml.safe_dump({"session_config": {
        "rng_seed": 7, "sessions_dir": str(tmp_path / "alone"), "max_iterations": 10,
        "components_package": "my_project.components"}}), encoding="utf-8")
    selection = Selection(launches=("sweep-1", "sweep-2"), directories=(alone.session_dir,))

    placed = presentation.provenance(selection)
    by_launch: dict = {}
    for session in placed.sessions:
        by_launch.setdefault(session.launch, []).append(session)
    in_first = by_launch["sweep-1"]
    assert [(s.campaign, s.mission_file, s.experiment, s.job, s.recipe) for s in in_first] == [
        ("vit", "campaigns/vit/missions/sweep.yaml", "train/sweep/000", "train", "sweep"),
        ("vit", "campaigns/vit/missions/sweep.yaml", "train/sweep/001", "train", "sweep")]
    (in_second,) = by_launch["sweep-2"]
    assert (in_second.campaign, in_second.mission_file, in_second.experiment) == (None, None, "train/sweep/000")
    (run,) = by_launch[None]                               # under a directory: of no launch
    assert (run.campaign, run.mission_file, run.experiment, run.job, run.recipe) == (None, None, None, None, None)
    assert isinstance(run, Provenance) and run.session_dir == alone.session_dir

    def shape(nodes):
        return [(node.level, node.name, node.sessions, shape(node.children)) for node in nodes]

    campaigns = {node.name: node for node in placed.tree}
    assert set(campaigns) == {"vit", None} and campaigns["vit"].sessions == 2 and campaigns[None].sessions == 2
    assert shape(campaigns["vit"].children) == [("mission", "campaigns/vit/missions/sweep.yaml", 2, [
        ("launch", "sweep-1", 2, [("job", "train", 2, [("recipe", "sweep", 2, [
            ("experiment", "train/sweep/000", 1, [("session", in_first[0].session_id, 1, [])]),
            ("experiment", "train/sweep/001", 1, [("session", in_first[1].session_id, 1, [])])])])])])]
    assert sorted(node.name or "" for node in campaigns[None].children[0].children) == ["", "sweep-2"]

    # The same selection gives its sessions' curves and what they recorded.
    assert len(presentation.curves(selection, "acc").lines) == 4
    assert [(quantity.name, quantity.sessions) for quantity in presentation.quantities(selection)] == [("acc", 4)]


def test_a_selection_that_cannot_be_read_is_refused_with_why(tmp_path, receipts):
    receipt(receipts, "elsewhere", "/scratch/elsewhere", Target("ssh", "cluster"))
    with pytest.raises(NotFetched, match="naavik fetch elsewhere") as refused:
        presentation.curves(Selection(launches=("elsewhere",), fetched=str(tmp_path / "copies")), "acc")
    (missing,) = refused.value.missing
    assert (missing.index, missing.launch) == (0, "elsewhere") and "fetch it first" in missing.message
    for selection, why in ((Selection(launches=("unknown",)), "no receipt for it"),
                           (Selection(), "at least one directory"),
                           (Selection(directories=(str(tmp_path / "nowhere"),)), "is not a directory")):
        with pytest.raises(PresentationError, match=why):
            presentation.provenance(selection)
