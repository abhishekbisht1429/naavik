"""The analyses of a launch from the bridge narrowed to the checkpoints a
client names in the request's body (POST); asked by GET, every one."""

import pytest

pytest.importorskip("fastapi")

from naavik.launcher.ports.targets import this_machine  # noqa: E402
from tests.presentation.test_analyses import LR_SETTING, analysis  # noqa: E402
from tests.reporting.test_summarize_batch import receipt, receipts  # noqa: F401,E402 (fixture)

PLACE = "place along training"
#: Each presentation of the analyses: its route, what it asks in the query and in the body.
ROUTES = {
    "values": ("values", {"quantity": "acc"}, {}),
    "a chart through training": ("chart", {}, {"measures": [{"quantity": "acc"}], "keep": [PLACE]}),
    "a chart of entries through training": ("chart", {}, {"measures": [{"quantity": "norm"}], "keep": [PLACE, "layer"]}),
    "a chart of a change": ("chart", {}, {"measures": [{"quantity": "norm", "change": "previous"}], "keep": [PLACE]}),
    "a chart over settings": ("chart", {}, {"measures": [{"quantity": "acc"}], "keep": [LR_SETTING, "probe.depth"], "held": {PLACE: 20}}),
    "a chart against": ("chart", {}, {"measures": [{"quantity": "acc"}, {"quantity": "norm", "entry": "fc2"}]}),
    "a histogram": ("chart", {}, {"measures": [{"quantity": "norm", "entry": "fc1"}], "bins": 4,
                                  "averaged": [LR_SETTING, "probe.depth"]}),
}


@pytest.fixture
def api(api):
    """A client of the bridge's own page (a POST comes from it)."""
    api.headers["Origin"] = str(api.base_url).rstrip("/")
    return api


@pytest.fixture
def probed(tmp_path, receipts):  # noqa: F811
    """An analysis launch that ran here: lr 0.1 and 0.5, each analysed with depth 1 and 2 at checkpoints 10 and
    20, recording `acc` = the checkpoint + depth (+ 100 for lr 0.5) and a norm per layer."""
    root = tmp_path / "here" / "probe-1"
    index = 0
    for lr in (0.1, 0.5):
        for checkpoint in (10, 20):
            for depth in (1, 2):
                acc = checkpoint + depth + (100 if lr == 0.5 else 0)
                analysis(root, index, lr=lr, seed=1, checkpoint=checkpoint, depth=depth, declared={"norm": {"family": "layer"}},
                         values=[{"acc": acc, "norm/fc1": acc / 2, "norm/fc2": acc / 4}])
                index += 1
    receipt(receipts, "probe-1", root, this_machine())
    return root


def named(api, keep) -> list[dict]:
    """The analysed checkpoints of launch probe-1 that `keep` (lr, depth, checkpoint) keeps, as a client is shown them."""
    runs = api.get("/api/v1/presentation/analysis/quantities", params={"mission": "probe-1"}).json()["runs"]
    return [{"launch": run["launch"], "experiment": run["experiment"], "iteration": checkpoint, "settings": made["settings"]}
            for run in runs for made in run["analysed_with"] for checkpoint in made["checkpoints"]
            if keep(run["settings"][LR_SETTING], made["settings"]["probe.depth"], checkpoint)]


def test_the_analyses_of_the_checkpoints_named_alone_are_given(api, probed):
    asked = {"mission": "probe-1", "quantity": "acc"}
    depth_2 = named(api, lambda lr, depth, checkpoint: depth == 2)
    narrowed = api.post("/api/v1/presentation/analysis/values", params=asked, json={"checkpoints": depth_2})
    assert narrowed.status_code == 200, narrowed.text
    assert sorted(cell["value"] for cell in narrowed.json()["cells"]) == [12.0, 22.0, 112.0, 122.0]
    every = api.get("/api/v1/presentation/analysis/values", params=asked).json()
    assert len(every["cells"]) == 8
    # Posted without naming any: every one, as by GET.
    assert api.post("/api/v1/presentation/analysis/values", params=asked, json={}).json() == every
    one = named(api, lambda lr, depth, checkpoint: (lr, depth, checkpoint) == (0.5, 1, 20))
    lines = api.post("/api/v1/presentation/analysis/chart", params={"mission": "probe-1"}, json={
        "measures": [{"quantity": "acc"}], "keep": [PLACE], "checkpoints": one}).json()["series"]
    assert [[(point["at"], point["measures"][0]["mean"]) for point in line["points"]] for line in lines] == [[([20.0], 121.0)]]


@pytest.mark.parametrize("route", ROUTES)
def test_each_analysis_presentation_is_narrowed_by_post_and_refuses_naming_nothing_analysed(api, probed, route):
    name, query, body = ROUTES[route]
    path, asked = f"/api/v1/presentation/analysis/{name}", {"mission": "probe-1", **query}
    some = named(api, lambda lr, depth, checkpoint: lr == 0.5)
    every = api.post(path, params=asked, json=body)                                # naming none: every one
    posted = api.post(path, params=asked, json={**body, "checkpoints": some})
    assert (every.status_code, posted.status_code) == (200, 200), (every.text, posted.text)
    assert posted.json() != every.json()
    nothing = api.post(path, params=asked, json={**body, "checkpoints": [{**some[0], "iteration": 15}]})
    assert nothing.status_code == 422, nothing.text
    assert "none of the 1 analysed checkpoints named is among the analyses selected" in nothing.json()["message"]
    refused = api.post(path, params=asked, json={**body, "checkpoints": [{**some[0], "iteration": -1}]})
    assert refused.status_code == 422 and "iteration is an integer of at least 0" in refused.text


def test_a_route_reading_a_body_without_a_default_cannot_be_served_by_get_and_says_so():
    from fastapi import APIRouter, Body

    from naavik.bridge.api.v1.routing import domain_route

    with pytest.raises(TypeError, match="/picked: a parameter read from the body has a default, .* picks has none"):
        @domain_route(APIRouter(), "/picked", list[int])
        def picked(picks: list[int] = Body(..., embed=True)):
            return picks


def test_one_value_over_one_setting_and_counted_in_bins(api, probed):
    over = api.post("/api/v1/presentation/analysis/chart", params={"mission": "probe-1"}, json={
        "measures": [{"quantity": "acc"}], "keep": [LR_SETTING], "held": {PLACE: 20}, "averaged": ["probe.depth"]})
    assert over.status_code == 200, over.text
    (series,) = over.json()["series"]
    assert [(point["at"], point["measures"][0]["mean"]) for point in series["points"]] == [([0.1], 21.5), ([0.5], 121.5)]
    counted = api.post("/api/v1/presentation/analysis/chart", params={"mission": "probe-1"}, json={
        "measures": [{"quantity": "acc"}], "bins": 2, "averaged": [LR_SETTING, "probe.depth"]}).json()
    (series,) = counted["series"]
    assert (series["histogram"]["counts"], series["histogram"]["edges"]) == ([4, 4], [11.0, 66.5, 122.0])
