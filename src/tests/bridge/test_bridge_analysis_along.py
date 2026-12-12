"""The analyses of a launch from the bridge placed along training by share
of their run's training, and laid out over two settings."""

import json

import pytest

pytest.importorskip("fastapi")

from naavik import presentation  # noqa: E402
from naavik.launcher.ports.targets import this_machine  # noqa: E402
from tests.presentation.test_along_training import long  # noqa: E402
from tests.presentation.test_analyses import LR_SETTING, analysis  # noqa: E402
from tests.reporting.test_summarize_batch import receipt, receipts  # noqa: F401,E402 (fixture)


@pytest.fixture
def lengths(tmp_path, receipts):  # noqa: F811
    """An analysis launch that ran here: lr=0.1 trained 20 iterations, lr=0.5 40; each analysed with its
    depth 1 and 2 at checkpoints 10 and 20, recording `acc` = the checkpoint + depth."""
    root = tmp_path / "here" / "probe-1"
    index = 0
    for lr, total in ((0.1, 20), (0.5, 40)):
        for checkpoint in (10, 20):
            for depth in (1, 2):
                analysis(root, index, lr=lr, seed=1, checkpoint=checkpoint, depth=depth,
                         values=[{"acc": checkpoint + depth}])
                long(root, index, total)
                index += 1
    receipt(receipts, "probe-1", root, this_machine())
    return root


def test_analyses_are_placed_by_share_of_their_runs_training(api, lengths):
    asked = {"mission": "probe-1", "quantity": "acc", "along": "share"}
    across = api.get("/api/v1/presentation/analysis/across-checkpoints", params=asked)
    assert across.status_code == 200, across.text
    assert across.json()["x"] == "share of training"
    assert sorted({point["x"] for line in across.json()["lines"] for point in line["points"]}) == [0.25, 0.5, 1.0]
    values = api.get("/api/v1/presentation/analysis/values", params=asked).json()
    assert values["along"] == "share" and {cell["at"] for cell in values["cells"]} == {0.25, 0.5, 1.0}
    measured = api.get("/api/v1/presentation/analysis/quantities", params={"mission": "probe-1"}).json()
    assert sorted(run["total_iterations"] for run in measured["runs"]) == [20, 40]
    refused = api.get("/api/v1/presentation/analysis/change", params={**asked, "along": "epoch"})
    assert refused.status_code == 422 and "placed along training by one of iteration, share" in refused.json()["message"]


def test_one_value_over_two_settings_at_a_place_along_training(api, lengths):
    asked = {"mission": "probe-1", "quantity": "acc", "rows": LR_SETTING, "columns": "probe.depth"}
    shown = api.get("/api/v1/presentation/analysis/over-settings", params={**asked, "along": "share", "at": 0.5})
    assert shown.status_code == 200, shown.text
    said = shown.json()
    assert (said["at"], said["points"], said["cells"]["row_labels"]) == (0.5, [0.25, 0.5, 1.0], ["0.1", "0.5"])
    assert said["cells"]["values"] == [11.0, 12.0, 21.0, 22.0] and said["analyses"] == [1, 1, 1, 1]
    assert presentation.ValueOverSettings.from_json(said).rows == LR_SETTING

    held = api.get("/api/v1/presentation/analysis/over-settings", params={
        **asked, "rows": "probe.depth", "columns": LR_SETTING, "at": 10, "fixed": json.dumps({"probe.depth": 1})})
    assert held.status_code == 422 and "is not also held at one value" in held.json()["message"]
    for fixed in ("[1]", "lr=1"):
        refused = api.get("/api/v1/presentation/analysis/over-settings", params={**asked, "fixed": fixed})
        assert refused.status_code == 422 and "a JSON object of name and value" in refused.json()["message"]


def test_one_value_against_itself_is_refused_saying_why(api, lengths):
    refused = api.get("/api/v1/presentation/analysis/against", params={"mission": "probe-1", "x": "acc", "y": "acc"})
    assert refused.status_code == 422 and "each axis shows another value" in refused.json()["message"]


def test_points_of_one_value_against_another_along_training(api, tmp_path, receipts):  # noqa: F811
    root = tmp_path / "here" / "probe-2"
    for index, (lr, checkpoint) in enumerate([(0.1, 10), (0.1, 20), (0.5, 10)]):
        analysis(root, index, lr=lr, seed=1, checkpoint=checkpoint, values=[{"acc": checkpoint + lr, "loss": checkpoint}])
    receipt(receipts, "probe-2", root, this_machine())
    shown = api.get("/api/v1/presentation/analysis/against", params={
        "mission": "probe-2", "x": "loss", "y": "acc", "colour_by": "place along training"})
    assert shown.status_code == 200, shown.text
    said = shown.json()
    assert (said["x"], said["y"], said["z"], said["fields"]) == ("loss", "acc", None, ["mean", "mean"])
    assert (said["scatter"]["x"], said["scatter"]["shades"]) == ([10.0, 20.0, 10.0], [10.0, 20.0, 10.0])
    assert said["scatter"]["paths"] == [f"{LR_SETTING}=0.1", f"{LR_SETTING}=0.1", f"{LR_SETTING}=0.5"]
    assert presentation.ValuesAgainst.from_json(said).scatter.paths == tuple(said["scatter"]["paths"])
