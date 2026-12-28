"""How a quantity of an analysis is combined over its batches, from the
bridge: said with each quantity, chosen and removed with
`POST /presentation/analysis/combine` (kept on the bridge's machine), and never
assumed: a value per analysis of a quantity nothing says how to combine is
refused, saying a strategy is left to choose."""

import pytest

pytest.importorskip("fastapi")

from naavik.launcher.ports.targets import this_machine  # noqa: E402
from tests.presentation.test_analyses import FILE, analysis  # noqa: E402
from tests.reporting.test_summarize_batch import receipt, receipts  # noqa: F401,E402 (fixture)

PLACE = "place along training"
COMBINE = "/api/v1/presentation/analysis/combine"
ASKED = {"mission": "probe-1"}


@pytest.fixture
def api(api):
    """A client of the bridge's own page (a POST comes from it)."""
    api.headers["Origin"] = str(api.base_url).rstrip("/")
    return api


@pytest.fixture
def probed(tmp_path, receipts):  # noqa: F811
    """An analysis launch that ran here on two checkpoints: `loss` 1 then 3 over its two batches (of 3 samples and
    of 1, `n`), with no strategy said, and `acc` a mean weighed by `n` as its session file says."""
    root = tmp_path / "here" / "probe-1"
    for index, checkpoint in enumerate((10, 20)):
        analysis(root, index, lr=0.1, seed=1, checkpoint=checkpoint, combine=None, declared={"acc": {"weight": "n"}},
                 values=[{"loss": 1.0, "acc": 0.2, "n": 3}, {"loss": 3.0, "acc": 0.6, "n": 1}])
    receipt(receipts, "probe-1", root, this_machine())
    return root


def quantities(api) -> dict:
    found = api.get("/api/v1/presentation/analysis/quantities", params=ASKED).json()["quantities"]
    return {each["name"]: (each["combine"], each["combine_source"]) for each in found}


def values(api, quantity: str):
    return api.get("/api/v1/presentation/analysis/values", params={**ASKED, "quantity": quantity})


def test_a_strategy_is_what_the_session_file_says_or_what_is_chosen_and_never_assumed(api, probed):
    assert quantities(api) == {"loss": (None, None), "n": (None, None), "acc": ("mean", "config")}
    assert api.get("/api/v1/presentation/analysis/quantities", params=ASKED).json()["quantities"][1]["combines"] == [
        "mean", "sum", "min", "max", "last", "concat"]
    refused = values(api, "loss")
    assert (refused.status_code, refused.json()["code"]) == (422, "combine_not_chosen")
    assert "loss has no combine" in refused.json()["message"]
    chart = api.post("/api/v1/presentation/analysis/chart", params=ASKED, json={"measures": [{"quantity": "loss"}], "keep": [PLACE]})
    assert (chart.status_code, chart.json()["code"]) == (422, "combine_not_chosen")
    assert [cell["value"] for cell in values(api, "acc").json()["cells"]] == [pytest.approx(0.3)] * 2

    chosen = api.post(COMBINE, json={"session_file": FILE, "quantity": "loss", "combine": "sum"})
    assert chosen.status_code == 200 and chosen.json()["items"] == [
        {"session_file": FILE, "quantity": "loss", "combine": "sum", "weight": None, "sample_axis": None}]
    assert quantities(api)["loss"] == ("sum", "override")
    summed = values(api, "loss").json()
    assert (summed["field"], [cell["value"] for cell in summed["cells"]]) == ("sum", [4.0, 4.0])
    chart = api.post("/api/v1/presentation/analysis/chart", params=ASKED, json={"measures": [{"quantity": "loss"}], "keep": [PLACE]})
    assert chart.status_code == 200 and chart.json()["measures"][0]["field"] == "sum"
    fields = api.get("/api/v1/presentation/analysis/chart-fields", params=ASKED).json()["fields"]
    assert {each["name"]: each["combine"] for each in fields if each["kind"] == "measure"} == {
        "acc": "mean", "loss": "sum", "n": None}

    # A choice stands in place of what the session file says: its weight too.
    api.post(COMBINE, json={"session_file": FILE, "quantity": "loss", "combine": "mean", "weight": "n"})
    api.post(COMBINE, json={"session_file": FILE, "quantity": "acc", "combine": "none"})
    assert quantities(api) == {"loss": ("mean", "override"), "n": (None, None), "acc": (None, "override")}
    assert [cell["value"] for cell in values(api, "loss").json()["cells"]] == [pytest.approx(1.5)] * 2
    assert values(api, "acc").json()["code"] == "combine_not_chosen"
    assert [each["quantity"] for each in api.get(COMBINE, params={"session_file": FILE}).json()["items"]] == ["loss", "acc"]
    assert api.get(COMBINE, params={"session_file": "configs/other.yaml"}).json()["items"] == []

    # Removed: what the session file says stands again.
    left = api.post(COMBINE, json={"session_file": FILE, "quantity": "acc", "present": False})
    assert left.status_code == 200 and [each["quantity"] for each in left.json()["items"]] == ["loss"]
    api.post(COMBINE, json={"session_file": FILE, "quantity": "loss", "present": False})
    assert quantities(api) == {"loss": (None, None), "n": (None, None), "acc": ("mean", "config")}
    assert api.get(COMBINE).json()["items"] == []


@pytest.mark.parametrize("body, status", [
    ({"session_file": FILE, "quantity": "loss", "combine": "median"}, 422),
    ({"session_file": FILE, "quantity": "loss", "combine": "sum", "weight": "n"}, 422),
    ({"session_file": "", "quantity": "loss", "combine": "sum"}, 400),
])
def test_a_choice_that_does_not_read_is_refused_and_nothing_is_kept(api, probed, body, status):
    assert api.post(COMBINE, json=body).status_code == status
    assert api.get(COMBINE).json()["items"] == []


def test_one_analysis_quantity_is_given_combined_over_its_batches(api, probed):
    one = {**ASKED, "include": "eval/probe/000"}
    combined = "/api/v1/presentation/analysis/combined"
    refused = api.get(combined, params={**one, "quantity": "loss"})
    assert (refused.status_code, refused.json()["code"]) == (422, "combine_not_chosen")
    api.post(COMBINE, json={"session_file": FILE, "quantity": "loss", "combine": "concat"})
    kept = api.get(combined, params={**one, "quantity": "loss"}).json()
    assert (kept["combine"], kept["batches"], kept["shape"], kept["view"], kept["lines"][0]["y"]) == ("concat", 2, [2], "line", [1.0, 3.0])
    counted = api.get(combined, params={**one, "quantity": "loss", "view": "histogram", "bins": 2}).json()
    assert counted["histogram"]["counts"] == [1, 1]
    weighed = api.get(combined, params={**one, "quantity": "acc", "view": "table"}).json()       # as its session file says
    assert (weighed["combine"], weighed["table"]["rows"]) == ("mean", [[pytest.approx(0.3)]])
    both = api.get(combined, params={**ASKED, "quantity": "loss"})
    assert (both.status_code, both.json()["code"]) == (422, "invalid") and "2 are selected" in both.json()["message"]
    by_name = {each["name"]: each for each in api.get("/api/v1/presentation/analysis/quantities", params=one).json()["quantities"]}
    assert (by_name["loss"]["batches"], by_name["loss"]["session_file"], by_name["loss"]["combine"]) == (2, FILE, "concat")
