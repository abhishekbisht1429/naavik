"""Which launch, experiment and checkpoint a setting's value is the path of: told by the folders of the launches
known here, whichever way the value was set."""

from types import SimpleNamespace

import pytest

from naavik.comparison.checkpoint_paths import CheckpointSource, checkpoint_of, launch_folders
from tests.comparison.launches import launched, recipe, session

FOLDERS = {"/scratch/sweep-1": "sweep-1", "/scratch/sweep-1/nested": "inner-2"}


def test_a_path_to_a_runs_checkpoint_under_a_launchs_folder_names_its_launch_experiment_and_checkpoint():
    path = "/scratch/sweep-1/tasks/probes/sweep/003/sessions/session_20261219/checkpoints/20261219_235509_701145412"

    assert checkpoint_of(path, FOLDERS) == CheckpointSource("sweep-1", "probes/sweep/003", None, "20261219_235509_701145412")
    assert checkpoint_of("/scratch/sweep-1/tasks/probes/sweep/003/sessions/s/checkpoints/1950", FOLDERS).iteration == 1950


def test_anything_else_names_no_checkpoint():
    for value in ("/scratch/other/tasks/probes/sweep/003/sessions/s/checkpoints/1", "/scratch/sweep-1/tasks/probes",
                  "none", 3, None, ["/scratch/sweep-1/tasks/a/b/c/d"]):
        assert checkpoint_of(value, FOLDERS) is None


def test_the_deepest_folder_holding_it_is_its_launch():
    found = checkpoint_of("/scratch/sweep-1/nested/tasks/j/r/000/sessions/s/checkpoints/7", FOLDERS)

    assert (found.launch, found.experiment, found.iteration) == ("inner-2", "j/r/000", 7)


def test_launches_are_known_by_their_folders():
    views = [SimpleNamespace(batch_dir="/scratch/a/", batch_id="a"), SimpleNamespace(batch_dir=None, batch_id="b"),
             SimpleNamespace(batch_dir="/", batch_id="c")]

    assert launch_folders(views) == {"/scratch/a": "a"}


def test_the_overview_names_the_checkpoint_a_later_launch_started_from(tmp_path, monkeypatch):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.actions.receipts import load_receipt
    from naavik.launcher.services.receipt import default_receipts_dir

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))       # where the bridge finds launches
    receipts = default_receipts_dir()
    config = session()
    config["sessions"][0]["fine_tuned_model"]["init"] = "none"
    first = launched(tmp_path, recipe("sweep", overrides=[]), config=config, receipts=receipts)
    folder = load_receipt(first.launch, first.receipts)[1]["batch_dir"].rstrip("/")
    checkpoint = f"{folder}/tasks/probes/sweep/001/sessions/s/checkpoints/20261219_235509_701145412"
    launched(tmp_path, recipe("again", overrides=[], vary=[
        {"component": "fine_tuned_model", "path": "init", "values": [checkpoint]}]),
        config=config, root=first.root, receipts=first.receipts, files={"notes.txt": "again"})
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=first.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})

    overview = api.get("/api/v1/missions/overview", params={"file": "batch.yaml"}).json()

    (init,) = [fact for fact in overview["facts"] if fact["path"] == ["init"]]
    sources = [value["source"] for value in init["values"] if value["value"] == checkpoint]
    assert sources and all(source == {"launch": first.launch, "experiment": "probes/sweep/001", "iteration": None,
                                      "checkpoint": "20261219_235509_701145412"} for source in sources)
    assert all(value["source"] is None for value in init["values"] if value["value"] != checkpoint)
