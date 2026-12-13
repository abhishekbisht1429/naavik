"""The analyses of a launch from the bridge placed along training by share
of their run's training, and charted over two settings and against each other."""

import pytest

pytest.importorskip("fastapi")

from naavik import presentation  # noqa: E402
from naavik.launcher.ports.targets import this_machine  # noqa: E402
from tests.presentation.test_along_training import long  # noqa: E402
from tests.presentation.test_analyses import LR_SETTING, analysis  # noqa: E402
from tests.reporting.test_summarize_batch import receipt, receipts  # noqa: F401,E402 (fixture)

PLACE = presentation.PLACE_ALONG_TRAINING


def chart(api, mission, body, **query):
    api.headers["Origin"] = str(api.base_url).rstrip("/")                                     # asked by POST, from the bridge's page
    return api.post("/api/v1/presentation/analysis/chart", params={"mission": mission, **query}, json=body)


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
    across = chart(api, "probe-1", {"measures": [{"quantity": "acc"}], "keep": [PLACE]}, along="share")
    assert across.status_code == 200, across.text
    assert across.json()["along"] == "share"
    assert sorted({point["at"][0] for line in across.json()["series"] for point in line["points"]}) == [0.25, 0.5, 1.0]
    values = api.get("/api/v1/presentation/analysis/values", params=asked).json()
    assert values["along"] == "share" and {cell["at"] for cell in values["cells"]} == {0.25, 0.5, 1.0}
    measured = api.get("/api/v1/presentation/analysis/quantities", params={"mission": "probe-1"}).json()
    assert sorted(run["total_iterations"] for run in measured["runs"]) == [20, 40]
    refused = chart(api, "probe-1", {"measures": [{"quantity": "acc", "change": "previous"}], "keep": [PLACE]}, along="epoch")
    assert refused.status_code == 422 and "placed along training by one of iteration, share" in refused.json()["message"]


def test_one_value_over_two_settings_at_a_place_along_training(api, lengths):
    asked = {"measures": [{"quantity": "acc"}], "keep": [LR_SETTING, "probe.depth"]}
    shown = chart(api, "probe-1", {**asked, "held": {PLACE: 0.5}}, along="share")
    assert shown.status_code == 200, shown.text
    said = shown.json()
    place = next(each for each in said["coordinates"] if each["name"] == PLACE)
    assert (place["held"], place["values"]) == (0.5, [0.25, 0.5, 1.0])
    (series,) = said["series"]
    assert [(point["at"], point["measures"][0]["mean"], point["measures"][0]["analyses"]) for point in series["points"]] == [
        ([0.1, 1], 11.0, 1), ([0.1, 2], 12.0, 1), ([0.5, 1], 21.0, 1), ([0.5, 2], 22.0, 1)]
    assert presentation.AnalysisChart.from_json(said).keep == (LR_SETTING, "probe.depth")

    held = chart(api, "probe-1", {**asked, "held": {PLACE: 10, "probe.depth": 1}})
    assert held.status_code == 422 and "is kept on an axis: it is not also held or averaged over" in held.json()["message"]
    for wrong in ([1], "lr=1"):
        assert chart(api, "probe-1", {**asked, "held": wrong}).status_code == 422


def test_one_value_against_itself_is_refused_saying_why(api, lengths):
    refused = chart(api, "probe-1", {"measures": [{"quantity": "acc"}, {"quantity": "acc"}]})
    assert refused.status_code == 422 and "each measure of a chart is another value" in refused.json()["message"]


def test_points_of_one_value_against_another_along_training(api, tmp_path, receipts):  # noqa: F811
    root = tmp_path / "here" / "probe-2"
    for index, (lr, checkpoint) in enumerate([(0.1, 10), (0.1, 20), (0.5, 10)]):
        analysis(root, index, lr=lr, seed=1, checkpoint=checkpoint, values=[{"acc": checkpoint + lr, "loss": checkpoint}])
    receipt(receipts, "probe-2", root, this_machine())
    shown = chart(api, "probe-2", {"measures": [{"quantity": "loss"}, {"quantity": "acc"}]})
    assert shown.status_code == 200, shown.text
    said = shown.json()
    assert ([(each["quantity"], each["field"]) for each in said["measures"]], said["keep"]) == ([("loss", "mean"), ("acc", "mean")], [])
    # A run's points on one path, each at its place along training (by which a client may colour it).
    assert [(each["name"], [(point["place"], point["measures"][0]["mean"]) for point in each["points"]]) for each in said["series"]] == [
        (f"{LR_SETTING}=0.1", [(10.0, 10.0), (20.0, 20.0)]), (f"{LR_SETTING}=0.5", [(10.0, 10.0)])]
    assert presentation.AnalysisChart.from_json(said).series[0].name == f"{LR_SETTING}=0.1"
