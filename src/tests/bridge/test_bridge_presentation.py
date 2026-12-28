"""The curves of a scalar quantity from the bridge (`naavik.presentation`): whole without a
cursor, and with one only the buckets that changed."""

import pytest

pytest.importorskip("fastapi")

from naavik import events, presentation  # noqa: E402
from naavik.components.builtin.observability import SessionMetrics  # noqa: E402
from naavik.launcher.ports.targets import this_machine  # noqa: E402
from naavik.session.session_events import SESSION_EVENTS_FILE  # noqa: E402
from tests.reporting.test_summarize_batch import batch, receipt, receipts  # noqa: F401,E402 (fixture)

URL = "/api/v1/presentation/curves"
PLACE = presentation.PLACE_ALONG_TRAINING


def record(session_dir, values):
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        for iteration, value in values:
            writer.emit(SessionMetrics(iteration=iteration, values={"acc": value}))


@pytest.fixture
def seeds(tmp_path, receipts):  # noqa: F811
    """A mission that ran here: two seeds of one setting, each recording `acc` in its events."""
    batch_dir = batch(tmp_path / "here", "sweep-1")
    receipt(receipts, "sweep-1", batch_dir, this_machine())
    first, second = sorted(batch_dir.glob("tasks/g/e/*/sessions/session_*"))
    record(first, [(iteration, 50.0 if iteration == 2 else 1.0) for iteration in range(1, 41)])
    record(second, [(iteration, 3.0) for iteration in range(4, 41, 4)])
    return first, second


def test_curves_without_a_cursor_are_whole(api, seeds):
    response = api.get(URL, params={"mission": "sweep-1", "quantity": "acc"})
    assert response.status_code == 200, response.text
    update = response.json()
    assert update["reset"] and update["lines"] == [] and update["bands"] == []
    curves = update["curves"]
    assert (curves["quantity"], curves["bucket_width"], curves["notes"]) == ("acc", 1, [])
    assert [(line["values"], len(line["buckets"])) for line in curves["lines"]] == [(40, 40), (10, 10)]
    (band,) = curves["bands"]
    assert band["members"] == 2 and [bucket["seeds"] for bucket in band["buckets"]][:4] == [1, 1, 1, 2]
    assert band["buckets"][3] == {"start": 4, "seeds": 2, "missing": 0, "mean": 2.0, "deviation": pytest.approx(2 ** 0.5),
                                  "lowest_mean": 1.0, "highest_mean": 3.0, "low": 1.0, "high": 3.0}
    assert update["cursor"] == curves["cursor"]


def test_curves_with_a_cursor_are_the_buckets_that_changed(api, seeds):
    """What the bridge gives is what `presentation` gives: applied, the updates are the whole curves asked anew."""
    asked = {"mission": "sweep-1", "quantity": "acc", "max_points": 8}
    shown = presentation.CurvesUpdate.from_json(api.get(URL, params=asked).json()).curves
    assert shown.bucket_width == 32 and shown.lines[0].buckets[0].high == 50.0

    record(seeds[0], [(41, 9.0)])                                   # an append: the last bucket
    raw = api.get(URL, params={**asked, "cursor": shown.cursor}).json()
    assert not raw["reset"] and raw["curves"] is None
    assert [[bucket["start"] for bucket in line["buckets"]] for line in raw["lines"]] == [[33]]
    shown = presentation.apply_update(shown, presentation.CurvesUpdate.from_json(raw))

    record(seeds[0], [(2, 1.5)])                                    # a resume replaces the spike: an earlier bucket
    raw = api.get(URL, params={**asked, "cursor": shown.cursor}).json()
    assert [[bucket["start"] for bucket in line["buckets"]] for line in raw["lines"]] == [[1]]
    shown = presentation.apply_update(shown, presentation.CurvesUpdate.from_json(raw))
    assert shown.lines[0].buckets[0].high == 1.5

    anew = presentation.CurvesUpdate.from_json(api.get(URL, params=asked).json()).curves
    assert shown == anew
    stale = api.get(URL, params={**asked, "cursor": "not a cursor"}).json()
    assert stale["reset"] and presentation.Curves.from_json(stale["curves"]) == anew


def test_a_range_and_what_no_session_records_are_served_as_presentation_gives_them(api, seeds):
    ranged = api.get(URL, params={"mission": "sweep-1", "quantity": "acc", "first_iteration": 3, "last_iteration": 6}).json()
    assert (ranged["curves"]["first_iteration"], ranged["curves"]["last_iteration"]) == (3, 6)
    assert [[bucket["start"] for bucket in line["buckets"]] for line in ranged["curves"]["lines"]] == [[3, 4, 5, 6], [4]]
    absent = api.get(URL, params={"mission": "sweep-1", "quantity": "nothing"}).json()
    assert absent["curves"]["notes"] == ["nothing is written by no session"]
    assert [line["buckets"] for line in absent["curves"]["lines"]] == [[], []]


@pytest.mark.parametrize("params, message", [
    ({"quantity": "acc"}, "at least one directory"),
    ({"mission": "sweep-1", "quantity": "acc", "max_points": 2}, "points is an integer of at least 4"),
    ({"mission": "sweep-1", "quantity": "acc", "first_iteration": 9, "last_iteration": 2}, "ends at or after its start"),
])
def test_what_cannot_be_presented_is_refused_with_why(api, seeds, params, message):
    response = api.get(URL, params=params)
    assert (response.status_code, response.json()["code"]) == (422, "invalid")
    assert message in response.json()["message"]
    assert api.get(URL, params={"mission": "sweep-1"}).status_code == 422          # no quantity named


def test_what_the_sessions_recorded_and_where_they_come_from(api, seeds):
    quantities = api.get("/api/v1/presentation/quantities", params={"mission": "sweep-1"})
    assert quantities.status_code == 200, quantities.text
    assert quantities.json() == [{"name": "acc", "kind": "scalar", "sessions": 2, "recordings": 50, "first_iteration": 1,
                                  "last_iteration": 40, "shape": None, "dtype": None, "columns": None, "view": None,
                                  "views": ["line"], "recorded_at": [[1, 40, 1]]}]
    provenance = api.get("/api/v1/presentation/provenance", params={"mission": "sweep-1"}).json()
    assert [(session["launch"], session["experiment"], session["job"], session["recipe"], session["campaign"])
            for session in provenance["sessions"]] == [("sweep-1", "g/e/000", "g", "e", None),
                                                       ("sweep-1", "g/e/001", "g", "e", None)]
    (campaign,) = provenance["tree"]
    launch = campaign["children"][0]["children"][0]
    assert (campaign["level"], campaign["sessions"], launch["level"], launch["name"]) == ("campaign", 2, "launch", "sweep-1")
    assert api.get("/api/v1/presentation/provenance").status_code == 422           # nothing to compare


def test_a_value_per_session_against_a_setting(api, seeds):
    asked = {"mission": "sweep-1", "quantity": "acc", "seed_groups": False}
    shown = api.get("/api/v1/presentation/across", params={**asked, "x": "session_config.rng_seed"})
    assert shown.status_code == 200, shown.text
    (line,) = shown.json()["lines"]
    assert [(point["x"], point["sessions"], point["mean"]) for point in line["points"]] == [(1.0, 1, 1.0), (2.0, 1, 3.0)]
    refused = api.get("/api/v1/presentation/across", params={**asked, "x": "depth"})
    assert (refused.status_code, refused.json()["code"]) == (422, "invalid")


def test_the_mean_of_all_of_a_sessions_values_is_asked_for_by_its_name(api, seeds):
    shown = api.get("/api/v1/presentation/across", params={
        "mission": "sweep-1", "quantity": "acc", "seed_groups": False, "x": "session_config.rng_seed", "field": "mean"})
    assert shown.status_code == 200, shown.text
    assert shown.json()["field"] == "mean" and [len(line["points"]) for line in shown.json()["lines"]] == [2]


def test_a_launch_from_elsewhere_without_a_copy_is_said_as_for_comparisons(api, receipts):  # noqa: F811
    from naavik.launcher.ports.targets import Target

    receipt(receipts, "sweep-2", "/scratch/sweep-2", Target("ssh", "cluster"))
    absent = api.get(URL, params={"mission": "sweep-2", "quantity": "acc"})
    assert (absent.status_code, absent.json()["code"]) == (409, "not_fetched")
    assert "`naavik fetch sweep-2`" in absent.json()["message"]


from tests.bridge.test_bridge_operations import on_a_cluster  # noqa: F401,E402 (fixture)
from tests.hpc.fake_cluster import fake_cluster  # noqa: F401,E402 (fixture)


def test_an_experiments_curves_are_read_on_its_host(on_a_cluster, api):  # noqa: F811
    mission = on_a_cluster.name
    task = sorted(path.parent for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[0]
    experiment = task.relative_to(on_a_cluster / "tasks").as_posix()
    session_dir = sorted((task / "sessions").glob("session_*"))[-1]              # its latest session
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        for iteration in (1, 2, 3):
            writer.emit(SessionMetrics(iteration=iteration, loss=4.0 - iteration, values={"acc": iteration / 10}))
    asked = {"mission": mission, "experiment": experiment}
    url = "/api/v1/presentation/experiment/curves"

    found = api.get("/api/v1/presentation/experiment/quantities", params=asked)
    assert found.status_code == 200, found.text
    assert [(quantity["name"], quantity["recordings"]) for quantity in found.json()] == [
        ("acc", 3), ("optimizer/last_loss", 3)]
    loss, acc = api.get(url, params={**asked, "quantity": ["optimizer/last_loss", "acc"]}).json()
    assert loss["reset"] and [bucket["mean"] for bucket in loss["curves"]["lines"][0]["buckets"]] == [3.0, 2.0, 1.0]
    assert loss["curves"]["lines"][0]["session_id"] == experiment and loss["curves"]["bands"] == []

    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:   # it trains on
        writer.emit(SessionMetrics(iteration=4, loss=0.5, values={"acc": 0.9}))
    loss_update, acc_anew = api.get(url, params={**asked, "quantity": ["optimizer/last_loss", "acc"],
                                                 "cursor": [loss["cursor"]]}).json()
    assert not loss_update["reset"]
    assert [bucket["start"] for bucket in loss_update["lines"][0]["buckets"]] == [4]
    assert acc_anew["reset"] and len(acc_anew["curves"]["lines"][0]["buckets"]) == 4       # no cursor given for it
    missing = api.get(url, params={"mission": mission, "experiment": "no/such/000", "quantity": "acc"})
    assert (missing.status_code, missing.json()["code"]) == (404, "not_found")


def test_an_experiments_numbers_are_charted_batch_by_batch_on_its_host(on_a_cluster, api):  # noqa: F811
    from naavik.quantities import SessionQuantitiesDeclared

    api.headers["Origin"] = str(api.base_url).rstrip("/")                                     # a chart is asked by POST
    mission = on_a_cluster.name
    task = sorted(path.parent for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[0]
    experiment = task.relative_to(on_a_cluster / "tasks").as_posix()
    session_dir = sorted((task / "sessions").glob("session_*"))[-1]
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionQuantitiesDeclared(quantities={"geometry": {"family": "metric"}}))
        for batch in (1, 2, 3):
            writer.emit(SessionMetrics(iteration=batch, values={"acc": batch / 10, "geometry/dice": batch / 4,
                                                                "geometry/iou": batch / 8}))
    asked = {"mission": mission, "experiment": experiment}
    recorded = {each["name"]: each["recorded_at"] for each in
                api.get("/api/v1/presentation/experiment/quantities", params=asked).json()}
    assert recorded["acc"] == [[1, 3, 1]] and recorded["geometry/dice"] == [[1, 3, 1]]

    fields = api.get("/api/v1/presentation/experiment/chart-fields", params=asked)
    assert fields.status_code == 200, fields.text
    assert [(each["name"], each["kind"], each["of"]) for each in fields.json()["fields"]] == [
        ("batch", "coordinate", "place"), ("metric", "coordinate", "entries"),
        ("acc", "measure", "value"), ("geometry", "measure", "entries")]
    # The one check route says what a placement of them makes.
    checked = api.post("/api/v1/presentation/chart-check", json={"fields": fields.json(), "placed": {
        "x": {"coordinate": "batch"}, "y": {"measure": {"quantity": "geometry"}}}})
    assert checked.status_code == 200, checked.text
    checked = checked.json()
    assert (checked["form"], checked["keep"]) == ("lines", ["batch"])

    url = "/api/v1/presentation/experiment/chart"
    chart = api.post(url, params=asked, json={"measures": checked["measures"], "keep": checked["keep"]})
    assert chart.status_code == 200, chart.text
    assert chart.json()["along"] == "batch"
    assert [(each["name"], [point["measures"][0]["mean"] for point in each["points"]]) for each in chart.json()["series"]] == [
        ("metric=dice", [0.25, 0.5, 0.75]), ("metric=iou", [0.125, 0.25, 0.375])]
    counted = api.post(url, params=asked, json={"measures": [{"quantity": "acc"}], "bins": 2}).json()
    assert sum(counted["series"][0]["histogram"]["counts"]) == 3
    refused = api.post(url, params=asked, json={"measures": [{"quantity": "nothing"}], "keep": ["batch"]})
    assert (refused.status_code, refused.json()["code"]) == (422, "invalid")
    assert "recorded no number called 'nothing'" in refused.json()["message"]


def test_how_a_runs_values_are_combined_is_read_of_the_run_itself_wherever_it_is_and_while_it_goes_on(on_a_cluster, api):  # noqa: F811
    """What the run's page needs of a run its launch's comparison cannot give yet: on another host with no copy
    here, still running (no record), and started twice (two sessions: the latest is read)."""
    from naavik.quantities import SessionQuantitiesDeclared

    api.headers["Origin"] = str(api.base_url).rstrip("/")
    mission = on_a_cluster.name
    task = sorted(path.parent for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[0]
    asked = {"mission": mission, "experiment": task.relative_to(on_a_cluster / "tasks").as_posix()}
    (task / "record.json").unlink(missing_ok=True)
    first = sorted((task / "sessions").glob("session_*"))[-1]
    latest = first.with_name(first.name + "_later")
    latest.mkdir()
    for session_dir, scale in ((first, 100.0), (latest, 1.0)):
        with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
            writer.emit(SessionQuantitiesDeclared(quantities={"geometry/paired": {"family": "metric"}, "acc": {"combine": "max"}}))
            for batch in (1, 2, 3):
                writer.emit(SessionMetrics(iteration=batch, values={
                    "acc": scale * batch, "geometry/paired/delta_dice": scale * batch, "geometry/paired/delta_iou": -scale * batch}))
    selected = api.get("/api/v1/presentation/analysis/quantities", params={"mission": mission})
    assert selected.json()["code"] == "not_fetched"

    of_run = "/api/v1/presentation/experiment"
    found = api.get(f"{of_run}/combine", params=asked)
    assert found.status_code == 200, found.text
    by_name = {each["name"]: each for each in found.json()}
    assert (by_name["acc"]["combine"], by_name["acc"]["combine_source"]) == ("max", "config")
    geometry = by_name["geometry/paired"]
    assert (geometry["kind"], geometry["entries"], geometry["combine"]) == ("family", ["delta_dice", "delta_iou"], None)
    assert "mean" in geometry["combines"] and geometry["session_file"]                       # it can be chosen: its file is known

    one = {**asked, "quantity": "geometry/paired", "entry": "delta_iou"}
    assert api.get(f"{of_run}/values", params=one).json()["code"] == "combine_not_chosen"
    chosen = api.post("/api/v1/presentation/analysis/combine", json={
        "session_file": geometry["session_file"], "quantity": "geometry/paired", "combine": "mean"})
    assert chosen.status_code == 200, chosen.text
    (cell,) = api.get(f"{of_run}/values", params=one).json()["cells"]
    assert (cell["entry"], cell["value"], cell["samples"], cell["low"], cell["high"]) == ("delta_iou", -2.0, 3, -3.0, -1.0)
    api.post("/api/v1/presentation/analysis/combine", json={
        "session_file": geometry["session_file"], "quantity": "geometry/paired", "combine": "concat"})
    kept = api.get(f"{of_run}/combined", params={**asked, "quantity": "geometry/paired"}).json()
    assert (kept["combine"], kept["batches"], kept["shape"]) == ("concat", 3, [3, 2])


def test_an_experiments_recorded_tensor_is_read_on_its_host_and_compared(on_a_cluster, api):  # noqa: F811
    import numpy as np

    from naavik.components.builtin.data_recording import SessionDataSaved

    mission = on_a_cluster.name
    tasks = sorted(path.parent for path in on_a_cluster.glob("tasks/*/*/*/config.yaml"))[:2]
    names = [task.relative_to(on_a_cluster / "tasks").as_posix() for task in tasks]
    for task, offset in zip(tasks, (0.0, 1.0)):
        session_dir = sorted((task / "sessions").glob("session_*"))[-1]
        (session_dir / "data" / "weights").mkdir(parents=True)
        np.save(session_dir / "data" / "weights" / "3.npy", np.arange(4.0).reshape(2, 2) + offset)
        with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
            writer.emit(SessionDataSaved(name="weights", iteration=3, path="data/weights/3.npy", kind="tensor",
                                         shape=(2, 2), dtype="float64"))
    asked = {"mission": mission, "experiment": names[0], "quantity": "weights"}
    shown = api.get("/api/v1/presentation/experiment/value", params=asked)
    assert shown.status_code == 200, shown.text
    value = shown.json()
    assert (value["view"], value["iterations"], value["cells"]["values"]) == ("heatmap", [3], [0.0, 1.0, 2.0, 3.0])
    counted = api.get("/api/v1/presentation/experiment/value",
                      params={**asked, "view": "histogram", "bins": 2, "low": 0, "high": 2}).json()
    assert (counted["histogram"]["counts"], counted["histogram"]["nonfinite"]) == ([1, 2], 1)
    compared = api.get("/api/v1/presentation/experiment/values-compared",
                       params={**asked, "other_mission": mission, "other_experiment": names[1]}).json()
    assert compared["summary"] == {"elements": 4, "differing": 4, "nonfinite": 0, "greatest": 1.0, "mean": 1.0}
    assert compared["difference"]["cells"]["values"] == [-1.0] * 4 and compared["a"]["cells"]["high"] == 4.0
    refused = api.get("/api/v1/presentation/experiment/value", params={**asked, "quantity": "nothing"})
    assert (refused.status_code, refused.json()["code"]) == (422, "invalid")


# Analyses of a training's checkpoints ---------------------------------------------------------


@pytest.fixture
def probed(tmp_path, receipts):  # noqa: F811
    """An analysis mission that ran here: two seeds of one training setting analysed at checkpoints
    10 and 20, each recording `acc` (a batch's mean weighed by its size `n`) and a norm per layer;
    checkpoint 10 of the first seed analysed again, later."""
    from tests.presentation.test_analyses import analysis

    root = tmp_path / "here" / "probe-1"
    declared = {"acc": {"weight": "n"}, "norm": {"family": "layer"}}
    for index, (seed, checkpoint) in enumerate([(1, 10), (2, 10), (1, 20), (2, 20)]):
        level = seed + checkpoint / 10
        analysis(root, index, lr=0.1, seed=seed, checkpoint=checkpoint, declared=declared, values=[
            {"acc": level, "n": 4, "norm/fc1": level, "norm/fc2": 2 * level}, {"acc": level + 5, "n": 1, "norm/fc1": level, "norm/fc2": 2 * level}])
    analysis(root, 4, lr=0.1, seed=1, checkpoint=10, declared=declared, session="session_20261202_120000",
             values=[{"acc": 100.0, "n": 2, "norm/fc1": 0.0, "norm/fc2": 0.0}])
    receipt(receipts, "probe-1", root, this_machine())
    return root


def test_the_analyses_of_a_trainings_checkpoints_are_presented_by_checkpoint(api, probed):
    api.headers["Origin"] = str(api.base_url).rstrip("/")                                     # a chart is asked by POST
    asked = {"mission": "probe-1", "quantity": "acc"}
    values = api.get("/api/v1/presentation/analysis/values", params=asked)
    assert values.status_code == 200, values.text
    said = values.json()
    assert (said["field"], said["role"], said["repeats"], said["axis"], len(said["cells"])) == ("mean", "sample", "newest", None, 4)
    again = next(cell for cell in said["cells"] if (cell["experiment"], cell["checkpoint"]) == ("cpu/sweep/000", 10))
    assert (again["session_id"], again["repeats"], again["value"], again["samples"]) == ("eval/probe/004", 2, 100.0, 1)
    other = next(cell for cell in said["cells"] if (cell["experiment"], cell["checkpoint"]) == ("cpu/sweep/001", 10))
    assert (other["value"], other["low"], other["high"], other["missing_weight"]) == (4.0, 3.0, 8.0, 0)     # (4 * 3 + 8) / 5
    assert said["notes"] == ["cpu/sweep/000 at 10: analysed 2 times; the newest is shown (eval/probe/004)"]
    assert presentation.AnalysisValues.from_json(said).quantity == "acc"

    pooled = api.get("/api/v1/presentation/analysis/values", params={**asked, "repeats": "pooled", "field": "max"}).json()
    assert next(cell["value"] for cell in pooled["cells"] if cell["repeats"] == 2) == 100.0 and pooled["field"] == "max"

    def chart(body):
        return api.post("/api/v1/presentation/analysis/chart", params={"mission": "probe-1"}, json=body).json()

    across = chart({"measures": [{"quantity": "acc"}], "keep": [PLACE]})
    (line,) = across["series"]
    assert (across["along"], [(point["at"], point["measures"][0]["analyses"]) for point in line["points"]]) == (
        "iteration", [([10.0], 2), ([20.0], 2)])
    assert line["points"][1]["measures"][0]["mean"] == 4.5                                     # seeds 1 and 2 at 20: 4 and 5

    grid = chart({"measures": [{"quantity": "norm"}], "keep": [PLACE, "layer"]})
    assert next(each["values"] for each in grid["coordinates"] if each["name"] == "layer") == ["fc1", "fc2"]
    # At 10: the repeat's 0 and seed 2's 3.
    assert [(point["at"], point["measures"][0]["analyses"], point["measures"][0]["mean"]) for point in grid["series"][0]["points"]] == [
        ([10.0, "fc1"], 2, 1.5), ([10.0, "fc2"], 2, 3.0), ([20.0, "fc1"], 2, 3.5), ([20.0, "fc2"], 2, 7.0)]
    assert presentation.AnalysisChart.from_json(grid).keep == (PLACE, "layer")

    change = chart({"measures": [{"quantity": "norm", "change": "final"}], "keep": [PLACE]})
    assert change["measures"][0]["change"] == "final"
    assert [(point["at"], point["measures"][0]["mean"]) for point in change["series"][0]["points"]][1] == ([20.0], 0.0)
    assert [point["at"] for point in change["series"][0]["points"]] == [[10.0], [20.0]]


def test_what_the_analyses_cannot_be_asked_is_refused_saying_why(api, probed, seeds):
    api.headers["Origin"] = str(api.base_url).rstrip("/")
    for path, params, why in (
            ("values", {"quantity": "acc", "field": "median"}, "acc of an analysis is one of mean, sum, min, max, last; got 'median'"),
            ("values", {"quantity": "acc", "repeats": "oldest"}, "repeats are taken as one of newest, pooled"),
            ("values", {"quantity": "loss"}, "no analysis writes 'loss'"),
            ("chart", {"measures": [{"quantity": "acc"}], "keep": [PLACE, "head"]}, "the analyses have no coordinate 'head'"),
            ("chart", {"measures": [{"quantity": "acc", "change": "first"}]}, "a change is measured from one of previous, final")):
        if path == "chart":
            refused = api.post(f"/api/v1/presentation/analysis/{path}", params={"mission": "probe-1"}, json=params)
        else:
            refused = api.get(f"/api/v1/presentation/analysis/{path}", params={"mission": "probe-1", **params})
        assert (refused.status_code, refused.json()["code"]) == (422, "invalid"), refused.text
        assert why in refused.json()["message"]
    none = api.get("/api/v1/presentation/analysis/values", params={"mission": "sweep-1", "quantity": "acc"})   # a training launch
    assert none.status_code == 422 and "no selected session analysed a checkpoint" in none.json()["message"]
    assert api.get("/api/v1/presentation/analysis/values", params={"mission": "probe-1"}).status_code == 422   # no quantity


def test_what_the_analyses_measured_one_file_and_one_entry_at_a_time(api, probed):
    api.headers["Origin"] = str(api.base_url).rstrip("/")
    measured = api.get("/api/v1/presentation/analysis/quantities", params={"mission": "probe-1"})
    assert measured.status_code == 200, measured.text
    said = measured.json()
    by_name = {each["name"]: each for each in said["quantities"]}
    assert (by_name["norm"]["kind"], by_name["norm"]["entries"], by_name["n"]["weighs"]) == ("family", ["fc1", "fc2"], ["acc"])
    assert len(said["runs"]) == 2 and said["runs"][0]["launch"] == "train-20261118T090000Z-9e04101571a2"
    assert said["launches"] == ["probe-1"]
    assert presentation.AnalysisQuantities.from_json(said).quantities[0].name == "acc"

    one = api.get("/api/v1/presentation/analysis/values", params={
        "mission": "probe-1", "quantity": "norm", "entry": "fc2", "analysis": "configs/probe.yaml"}).json()
    assert {cell["entry"] for cell in one["cells"]} == {"fc2"} and len(one["cells"]) == 4
    again = next(cell for cell in one["cells"] if cell["repeats"] == 2)
    assert (again["file"], again["analysis_launch"], again["others"]) == ("configs/probe.yaml", "probe-1", ["eval/probe/000"])
    other = api.post("/api/v1/presentation/analysis/chart", params={"mission": "probe-1", "analysis": "configs/elsewhere.yaml"},
                     json={"measures": [{"quantity": "acc"}], "keep": [PLACE]})
    assert other.status_code == 422 and "they ran: configs/probe.yaml" in other.json()["message"]
