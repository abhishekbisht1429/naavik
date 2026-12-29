"""Charts of a launch's analyses from the bridge (`/presentation/analysis/chart`, `chart-fields`,
`/presentation/chart-check`): the fields on offer, what a placement in slots makes, and the chart it asks
for, of the checkpoints named or every one."""

import pytest

pytest.importorskip("fastapi")

from tests.bridge.test_bridge_analysed_checkpoints import api, named, probed  # noqa: F401,E402 (fixtures)
from tests.presentation.test_analyses import LR_SETTING  # noqa: E402
from tests.reporting.test_summarize_batch import receipts  # noqa: F401,E402 (fixture)

PLACE = "place along training"
ASKED = {"mission": "probe-1"}


def test_the_fields_on_offer_a_check_and_the_chart_it_asks_for(api, probed):
    fields = api.get("/api/v1/presentation/analysis/chart-fields", params=ASKED)
    assert fields.status_code == 200, fields.text
    offered = {(each["kind"], each["name"]): each for each in fields.json()["fields"]}
    assert {("coordinate", PLACE), ("coordinate", LR_SETTING), ("coordinate", "probe.depth"), ("coordinate", "layer"),
            ("measure", "acc"), ("measure", "norm")} <= set(offered)
    placed = {"x": {"measure": {"quantity": "acc"}}, "y": {"coordinate": PLACE}, "colour": {"coordinate": "probe.depth"}}
    checked = api.post("/api/v1/presentation/chart-check", json={"fields": fields.json(), "placed": placed})
    assert checked.status_code == 200, checked.text
    check = checked.json()
    assert (check["complete"], check["form"], check["keep"]) == (True, "lines", [PLACE])
    assert [measure["name"] for measure in check["measures"]] == ["acc"]
    chart = api.post("/api/v1/presentation/analysis/chart", params=ASKED,
                     json={"measures": [{"quantity": "acc"}], "keep": check["keep"], "held": {LR_SETTING: 0.1}})
    assert chart.status_code == 200, chart.text
    shown = chart.json()
    assert [series["settings"] for series in shown["series"]] == [{"probe.depth": 1}, {"probe.depth": 2}]
    assert [[point["measures"][0]["mean"] for point in series["points"]] for series in shown["series"]] == [[11.0, 21.0], [12.0, 22.0]]


def test_a_chart_of_the_checkpoints_named_alone(api, probed):
    at_10 = named(api, lambda lr, depth, checkpoint: checkpoint == 10)
    chart = api.post("/api/v1/presentation/analysis/chart", params=ASKED,
                     json={"measures": [{"quantity": "norm", "entry": "fc1"}], "keep": [LR_SETTING],
                           "averaged": ["probe.depth"], "checkpoints": at_10})
    assert chart.status_code == 200, chart.text
    (series,) = chart.json()["series"]
    assert [(point["at"], point["measures"][0]["mean"]) for point in series["points"]] == [([0.1], 5.75), ([0.5], 55.75)]


def test_what_makes_no_chart_is_said(api, probed):
    refused = api.post("/api/v1/presentation/analysis/chart", params=ASKED,
                       json={"measures": [{"quantity": "acc"}], "averaged": [PLACE]})
    assert refused.status_code == 422 and "never averaged over" in refused.json()["message"]
    fields = api.get("/api/v1/presentation/analysis/chart-fields", params=ASKED).json()
    checked = api.post("/api/v1/presentation/chart-check", json={"fields": fields, "placed": {
        "x": {"coordinate": LR_SETTING}, "y": {"coordinate": "probe.depth"}, "z": {"coordinate": PLACE}}}).json()
    assert checked["complete"] is False and checked["reason"].startswith("rule 14")
