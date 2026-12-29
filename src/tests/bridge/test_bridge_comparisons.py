"""Sessions of missions and runs compared from the bridge, as `summarize`
compares them, and their metric curves."""

import json
import math

import pytest

pytest.importorskip("fastapi")

from naavik.launcher.ports.targets import Target, this_machine  # noqa: E402
from naavik.reporting.__main__ import main  # noqa: E402
from tests.reporting.helpers import config, losses, write_session  # noqa: E402
from tests.reporting.test_summarize_batch import batch, receipt, receipts  # noqa: F401,E402 (fixture)


@pytest.fixture
def mission(tmp_path, receipts):  # noqa: F811
    """A mission that ran here: two seeds of one setting."""
    batch_dir = batch(tmp_path / "here", "sweep-1")
    receipt(receipts, "sweep-1", batch_dir, this_machine())
    return batch_dir


def test_a_mission_is_compared_as_summarize_compares_it(api, mission, capsys):
    response = api.get("/api/v1/comparisons/summary", params={"mission": "sweep-1", "metric": "loss:min"})
    assert response.status_code == 200, response.text
    summary = response.json()
    assert main(["summarize", "--mission", "sweep-1", "--metric", "loss:min", "--format", "json"]) == 0
    cli = json.loads(capsys.readouterr().out)
    assert [s["session_id"] for s in summary["sessions"]] == [s["session"] for s in cli["sessions"]]
    assert [s["metrics"]["loss"]["best"] for s in summary["sessions"]] == \
        [s["metrics"]["loss"]["best"] for s in cli["sessions"]]
    (group,) = summary["groups"]
    stats = {(item["tag"], item["field"]): item["stats"] for item in group["stats"]}
    assert stats[("loss", "best")] == cli["groups"][0]["stats"]["loss"]["best"]
    assert group["members"] == cli["groups"][0]["members"] and summary["shared"] == cli["shared"]
    assert summary["fields"] == ["last", "best"] and summary["metrics"] == [{"tag": "loss", "direction": "min"}]
    assert "scalars" not in summary["sessions"][0]["record"]


def test_a_mission_from_elsewhere_is_read_from_the_repositorys_fetched_copy(api, receipts, bridge_repository):  # noqa: F811
    receipt(receipts, "sweep-2", "/scratch/sweep-2", Target("ssh", "cluster"))
    absent = api.get("/api/v1/comparisons/summary", params={"mission": "sweep-2"})
    assert (absent.status_code, absent.json()["code"]) == (409, "not_fetched")
    assert "`naavik fetch sweep-2`" in absent.json()["message"]
    batch(bridge_repository / "hpc-results", "sweep-2")
    found = api.get("/api/v1/comparisons/summary", params={"mission": "sweep-2"}).json()
    assert len(found["sessions"]) == 2


@pytest.mark.parametrize("params, message", [
    ({}, "at least one directory"),
    ({"mission": "sweep-1", "metric": "nothing"}, "no session writes the tag"),
])
def test_what_cannot_be_compared_is_refused_with_why(api, mission, params, message):
    response = api.get("/api/v1/comparisons/summary", params=params)
    assert (response.status_code, response.json()["code"]) == (422, "invalid")
    assert message in response.json()["message"]


def test_the_curves_of_a_mission_have_each_session_and_its_seed_groups_band(api, mission):
    response = api.get("/api/v1/comparisons/curves", params={"mission": "sweep-1", "curve": "loss"})
    assert response.status_code == 200, response.text
    curves = response.json()
    assert curves["tags"] == ["loss"] and len(curves["sessions"]) == 2 and curves["problems"] == []
    assert [point["step"] for point in curves["sessions"][0]["points"]] == [1, 2]
    (band,) = curves["bands"]
    assert [point["stats"]["n"] for point in band["points"]] == [2, 2]
    assert band["points"][0]["stats"]["mean"] == 2.0
    without = api.get("/api/v1/comparisons/curves",
                      params={"mission": "sweep-1", "curve": "loss", "seed_groups": False}).json()
    assert without["bands"] == []


def test_curves_need_a_tag_and_room_for_their_extremes(api, mission):
    assert api.get("/api/v1/comparisons/curves", params={"mission": "sweep-1"}).status_code == 422
    response = api.get("/api/v1/comparisons/curves", params={"mission": "sweep-1", "curve": "loss", "max_points": 2})
    assert (response.status_code, response.json()["code"]) == (422, "invalid")


def test_a_value_that_is_not_finite_is_null(api, mission):
    task = mission / "tasks" / "g" / "e" / "002"
    write_session(task / "sessions", losses(math.inf), config(lr=math.nan, sessions_dir=str(task / "sessions")))
    (task / "variant.json").write_text("[]")
    response = api.get("/api/v1/comparisons/summary",
                       params={"mission": "sweep-1", "metric": "loss", "seed_groups": False})
    assert response.status_code == 200, response.text
    session = next(s for s in response.json()["sessions"] if s["session_id"].startswith("g/e/002"))
    assert None in session["hyperparameters"].values()


def test_a_mission_not_fetched_yet_is_refused_naming_where_it_was_asked(api, mission, receipts):  # noqa: F811
    receipt(receipts, "sweep-2", "/scratch/sweep-2", Target("ssh", "cluster"))
    refused = api.get("/api/v1/comparisons/summary", params={"mission": ["sweep-1", "sweep-2"]})
    assert (refused.status_code, refused.json()["code"]) == (409, "not_fetched")
    (problem,) = refused.json()["problems"]
    assert problem["location"]["path"] == ["mission", 1] and "`naavik fetch sweep-2`" in problem["message"]
    curves = api.get("/api/v1/comparisons/curves", params={"mission": "sweep-2", "curve": "loss"})
    assert curves.json()["code"] == "not_fetched"


def test_a_comparison_says_where_each_mission_is_read(api, mission, receipts, bridge_repository):  # noqa: F811
    receipt(receipts, "sweep-2", "/scratch/sweep-2", Target("ssh", "cluster"))
    copy = batch(bridge_repository / "hpc-results", "sweep-2")
    params = {"mission": ["sweep-1", "sweep-2"]}
    here, by_hand = api.get("/api/v1/comparisons/summary", params=params).json()["sources"]
    assert (here["mission"], here["path"], here["fetched"]) == ("sweep-1", str(mission), False)
    assert (by_hand["mission"], by_hand["fetched"], by_hand["host"]) == ("sweep-2", True, "cluster")
    assert by_hand["path"] == str(copy) and by_hand["fetched_at"] is None    # copied by hand
    (copy / "fetched.json").write_text(json.dumps({"last_fetch": "2026-11-28T10:00:00+00:00"}))
    fetched = api.get("/api/v1/comparisons/summary", params=params).json()["sources"][1]
    assert fetched["fetched_at"] == "2026-11-28T10:00:00+00:00"


def test_sessions_that_write_no_metric_are_compared_when_none_is_asked_for(api, tmp_path, receipts):  # noqa: F811
    """An analysis may record no scalar (masks, tensors): which checkpoint it analysed is still said."""
    task = tmp_path / "here" / "analysis-1" / "tasks" / "at" / "probe" / "000"
    write_session(task / "sessions", {}, config(sessions_dir=str(task / "sessions")))
    source = {"mission": "sweep-1", "experiment": "g/e/000", "iteration": 10, "checkpoint": "/c/iteration_10"}
    (task / "variant.json").write_text("[]")
    (task / "record.json").write_text(json.dumps({"exit_status": 0, "source": source}))
    receipt(receipts, "analysis-1", tmp_path / "here" / "analysis-1", this_machine())
    every_tag = api.get("/api/v1/comparisons/summary", params={"mission": "analysis-1"})
    assert (every_tag.status_code, every_tag.json()["code"]) == (422, "invalid")        # every tag, and there is none
    response = api.get("/api/v1/comparisons/summary", params={"mission": "analysis-1", "metrics": False})
    assert response.status_code == 200, response.text
    (session,) = response.json()["sessions"]
    assert (session["metrics"], session["record"]["source"]) == ({}, source)


def test_a_comparison_without_metrics_has_the_same_sessions_settings_and_groups(api, mission):
    params = {"mission": "sweep-1"}
    with_them = api.get("/api/v1/comparisons/summary", params=params).json()
    without = api.get("/api/v1/comparisons/summary", params={**params, "metrics": False}).json()
    assert without["metrics"] == [] and all(session["metrics"] == {} for session in without["sessions"])
    for same in ("columns", "shared", "sources", "seed_keys"):
        assert without[same] == with_them[same]
    assert [session["record"] for session in without["sessions"]] == [session["record"] for session in with_them["sessions"]]
    assert [group["members"] for group in without["groups"]] == [group["members"] for group in with_them["groups"]]


@pytest.mark.parametrize("asked", [{"metric": "loss"}, {"tag": "lo*"}, {"sort": "loss"}])
def test_asking_for_a_metric_and_for_none_is_refused(api, mission, asked):
    response = api.get("/api/v1/comparisons/summary", params={"mission": "sweep-1", "metrics": False, **asked})
    assert (response.status_code, response.json()["code"]) == (422, "invalid"), response.text
