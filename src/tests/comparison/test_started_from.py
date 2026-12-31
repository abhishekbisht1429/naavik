"""The checkpoints an experiment was given and the runs that saved them (`checkpoint_paths.started_from`), as an
overview says them of each experiment, whichever launch of those known here saved them."""

from __future__ import annotations

import pytest

from naavik.comparison.checkpoint_paths import CheckpointSource, checkpoint_of, started_from
from naavik.comparison.effective import EffectiveConfig
from naavik.launcher.services.origins import LAUNCH, Origin
from tests.comparison.launches import launched, launched_analysing, recipe, session
from tests.comparison.test_mission_overview import LR

LAUNCH_ID = "pretraining-20261201T080000Z-0123456789ab"
OTHER_ID = "warmup-20261202T080000Z-ba9876543210"
FOLDERS = {f"/scratch/{LAUNCH_ID}": LAUNCH_ID, f"/scratch/{OTHER_ID}": OTHER_ID}


def saved(launch: str, experiment: str, name: str, root: str = "/scratch") -> str:
    return f"{root}/{launch}/tasks/{experiment}/sessions/session_1/checkpoints/{name}"


def config(session: dict, origins: dict | None = None) -> EffectiveConfig:
    return EffectiveConfig(experiment="experiment:ft/a/b/000", launch="ft", name="a/b/000", session=session,
                           origins=origins or {})


def told(session: dict, **more) -> list[tuple]:
    return [(item.at, item.source.launch, item.source.experiment, item.source.iteration)
            for item in started_from(config(session, more.get("origins")), FOLDERS, more.get("recorded"))]


def test_every_import_of_a_session_names_the_run_it_starts_from():
    session = {"session_config": {"rng_seed": 1}, "import_components": {
        "backbone": {"checkpoint": saved(LAUNCH_ID, "j/sweep/001", "2000")},
        "from": [{"component_names": ["neck"], "checkpoint": saved(OTHER_ID, "j/base/000", "500")},
                 {"component_names": ["head"], "checkpoint": "/somewhere/else/weights.pt"}]}}

    assert told(session) == [
        ("import_components.backbone.checkpoint", LAUNCH_ID, "j/sweep/001", 2000),
        ("import_components.from.0.checkpoint", OTHER_ID, "j/base/000", 500)]


def test_a_components_setting_is_named_by_its_component_wherever_the_session_lists_it():
    path = saved(LAUNCH_ID, "j/sweep/001", "2000")

    assert [at for at, *_ in told({"model": {"weights": path}})] == ["model: weights"]
    assert [at for at, *_ in told({"resources": {"model": {"weights": path}}})] == ["model: weights"]


def test_a_checkpoint_copied_to_another_host_is_of_the_launch_its_folder_is_named_for():
    copied = saved(LAUNCH_ID, "j/sweep/001", "2000", root="/other-host/checkpoint-copies/8f3a")

    assert told({"model": {"weights": copied}}) == [("model: weights", LAUNCH_ID, "j/sweep/001", 2000)]
    assert checkpoint_of(copied, FOLDERS) == CheckpointSource(LAUNCH_ID, "j/sweep/001", 2000, "2000")
    unknown = saved("never-heard-of-20261201T080000Z-0123456789ab", "j/sweep/001", "2000")
    assert checkpoint_of(unknown, FOLDERS) is None


def test_the_iteration_a_folder_does_not_say_is_the_one_the_launch_recorded():
    session = {"model": {"weights": saved(LAUNCH_ID, "j/sweep/001", "20261219_235509_701145412")}}
    place = ("model", "weights")

    def iteration(**more):
        return told(session, **more)[0][3]

    assert iteration() is None
    referred = Origin(LAUNCH, "s.yaml", as_written=f"launch:{LAUNCH_ID}/j/sweep/001@4000")
    assert iteration(origins={place: referred}) == 4000
    newest = Origin(LAUNCH, "s.yaml", as_written=f"launch:{LAUNCH_ID}/j/sweep/001@latest")
    assert iteration(origins={place: newest}) is None
    recorded = {"mission": LAUNCH_ID, "experiment": "j/sweep/001", "iteration": 3000}
    assert iteration(recorded=recorded) == 3000
    assert iteration(recorded={**recorded, "experiment": "j/sweep/002"}) is None       # of another checkpoint


@pytest.fixture
def bridge(tmp_path, monkeypatch):
    """`(launch, ask)`: launch missions whose receipts a bridge reads; ask it."""
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token
    from naavik.launcher.services.receipt import default_receipts_dir

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    receipts = default_receipts_dir()

    def ask(root, launch):
        token = new_token()
        api = TestClient(create_app(BridgeSettings(repository=root), token=token, port=8790),
                         base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
        answered = api.get("/api/v1/missions/overview", params={"target": [f"launch:{launch}"]})
        assert answered.status_code == 200, answered.text
        return answered.json()

    return receipts, ask


def test_an_overview_of_one_launch_names_the_runs_of_another_it_started_from(tmp_path, bridge):
    from naavik.launcher.actions.receipts import load_receipt

    receipts, ask = bridge
    made = session()
    made["sessions"][0]["fine_tuned_model"]["init"] = "none"
    trained = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), config=made,
                       receipts=receipts)
    folder = load_receipt(trained.launch, receipts)[1]["batch_dir"].rstrip("/")
    here = f"{folder}/tasks/probes/sweep/001/sessions/s/checkpoints/20261219_235509_701145412"
    copied = saved(trained.launch, "probes/sweep/000", "4000", root="/far/checkpoint-copies/8f3a")
    tuned = launched(tmp_path, recipe("tune", overrides=[], vary=[
        {"component": "fine_tuned_model", "path": "init", "values": [here, copied, "none"]}]),
        config=made, root=trained.root, receipts=receipts)

    overview = ask(trained.root, tuned.launch)

    started = {item["name"]: item["started_from"] for item in overview["experiments"]}
    at = {"at": "fine_tuned_model: init", "launch": trained.launch}
    assert started == {
        "probes/tune/000": [{**at, "path": here, "name": "probes/sweep/001", "iteration": None,
                             "experiment": trained.experiment("probes/sweep/001")}],
        "probes/tune/001": [{**at, "path": copied, "name": "probes/sweep/000", "iteration": 4000,
                             "experiment": trained.experiment("probes/sweep/000")}],
        "probes/tune/002": []}
    # The setting's values say it too, by the same rule, though the launch that saved them was not asked about.
    (init,) = [fact for fact in overview["facts"] if fact["path"] == ["init"]]
    assert {value["source"]["experiment"] for value in init["values"] if value["source"]} == {
        "probes/sweep/001", "probes/sweep/000"}


def test_an_analysis_says_the_run_it_analyses(tmp_path, bridge):
    from naavik.launcher.services.batches import load_receipts
    from naavik.comparison.checkpoint_paths import launch_folders
    from naavik.comparison.overview import checkpoints_started_from

    receipts, _ = bridge
    trained = launched(tmp_path, recipe("sweep", overrides=[], vary=[{**LR, "values": [0.001, 0.003]}]), receipts=receipts)
    analysis = launched_analysing(tmp_path, trained, {"probes/sweep/000": 10, "probes/sweep/001": 20})
    views = load_receipts(str(receipts))
    (mine,) = [view for view in views if view.batch_id == analysis.launch]
    names = [analysis.experiment(f"eval/test-set/00{index}") for index in range(2)]

    found = checkpoints_started_from([mine], {analysis.launch: names}, launch_folders(views))

    assert {experiment: [(item.source.launch, item.source.experiment, item.source.iteration) for item in items]
            for experiment, items in found.items()} == {
        names[0]: [(trained.launch, "probes/sweep/000", 10)], names[1]: [(trained.launch, "probes/sweep/001", 20)]}
