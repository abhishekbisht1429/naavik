"""What an experiment ran (`naavik.comparison.effective_config`): its
session as its launch's receipt recorded it, and where each value comes
from: the recipe's sweep, its overrides, the session file or a file it
includes, or the launch itself; as launched, whatever changed since."""

from __future__ import annotations

import json
import shutil

import pytest
import yaml

from naavik import comparison
from naavik.comparison import Origin
from naavik.launcher.errors import NotFound
from tests.comparison.launches import commit, launched, recipe, session
from tests.hpc.batch_repo import manifest

RECIPE = "jobs.probes.recipes[frozen]"


def test_each_value_is_put_down_to_where_it_comes_from(tmp_path):
    launch = launched(tmp_path)

    config = comparison.effective_config(launch.experiment("probes/frozen/003"), receipts_dir=launch.receipts)

    assert config.problems == ()
    assert (config.launch, config.name, config.mission_file, config.session_file) == (
        launch.launch, "probes/frozen/003", "batch.yaml", "configs/train.yaml")
    assert config.session["resources"]["optimizer"]["optimizer"]["kwargs"]["lr"] == 0.0001
    assert config.session["session_config"]["rng_seed"] == 42
    origin = config.origin_of
    assert origin(("resources", "optimizer", "optimizer", "kwargs", "lr")) == Origin("vary", "batch.yaml", f"{RECIPE}.vary[0]")
    assert origin(("session_config", "rng_seed")) == Origin("vary", "batch.yaml", f"{RECIPE}.vary[1]")
    assert origin(("fine_tuned_model", "frozen")) == Origin("override", "batch.yaml", f"{RECIPE}.overrides[0]")
    assert origin(("resources", "optimizer", "optimizer", "name")) == Origin("session", "configs/train.yaml")
    assert origin(("flowers102", "split")) == Origin("include", "configs/data.yaml")
    # Filled in when it was launched, from the host's named paths.
    assert config.session["flowers102"]["root"] == "/scratch/datasets/flowers"
    assert origin(("flowers102", "root")) == Origin("launch", "configs/data.yaml", as_written="${path:datasets}/flowers")
    assert {origin.kind for origin in config.origins.values()} <= set(comparison.ORIGIN_KINDS)


def test_values_and_origins_are_as_launched_whatever_changed_since(tmp_path):
    launch = launched(tmp_path)
    before = comparison.effective_config(launch.experiment("probes/frozen/001"), receipts_dir=launch.receipts)
    later = manifest(environment={})
    later["groups"]["probes"]["experiments"] = [recipe(overrides=[], vary=[])]
    commit(launch.root, {"batch.yaml": yaml.safe_dump(later), "configs/data.yaml": "{}\n"})

    after = comparison.effective_config(launch.experiment("probes/frozen/001"), receipts_dir=launch.receipts)

    assert after == before
    assert after.origin_of(("session_config", "rng_seed")).kind == "vary"


def test_a_recipe_with_several_session_files_names_the_one_each_experiment_ran(tmp_path):
    small = session(max_iterations=5)
    launch = launched(tmp_path, recipe(config_files=["configs/train.yaml", "configs/small.yaml"],
                                       vary=[{"path": "session_config.rng_seed", "values": [1, 2]}]),
                      files={"configs/small.yaml": yaml.safe_dump(small)})

    configs = comparison.effective_configs([launch.experiment(f"probes/frozen/{n:03d}") for n in range(4)],
                                           receipts_dir=launch.receipts)

    assert [config.session_file for config in configs] == ["configs/train.yaml"] * 2 + ["configs/small.yaml"] * 2
    assert [config.session["session_config"]["max_iterations"] for config in configs] == [10, 10, 5, 5]
    assert configs[3].origin_of(("session_config", "max_iterations")) == Origin("session", "configs/small.yaml")


def test_a_launch_whose_files_cannot_be_read_still_says_what_it_ran(tmp_path):
    launch = launched(tmp_path)
    shutil.rmtree(launch.root)

    config = comparison.effective_config(launch.experiment("probes/frozen/000"), receipts_dir=launch.receipts)

    assert config.session["session_config"]["rng_seed"] == 41
    assert config.origins == {} and config.origin_of(("session_config", "rng_seed")) is None
    assert len(config.problems) == 1 and "not known" in config.problems[0]


def test_a_launch_made_before_receipts_recorded_sessions_says_so(tmp_path):
    launch = launched(tmp_path)
    receipt = launch.receipts / f"{launch.launch}.json"
    earlier = json.loads(receipt.read_text())
    del earlier["experiment_sessions"]
    receipt.write_text(json.dumps(earlier))

    config = comparison.effective_config(launch.experiment("probes/frozen/000"), receipts_dir=launch.receipts)

    assert config.session is None and "before receipts recorded" in config.problems[0]


def test_what_is_not_an_experiment_here_is_refused(tmp_path):
    launch = launched(tmp_path)

    with pytest.raises(NotFound):
        comparison.effective_config(launch.experiment("probes/frozen/009"), receipts_dir=launch.receipts)
    with pytest.raises(NotFound):
        comparison.effective_config("experiment:gone-20261220T090000Z-0123456789ab/probes/frozen/000",
                                    receipts_dir=launch.receipts)
    for given in (f"launch:{launch.launch}", f"experiment:{launch.launch}", "probes/frozen/000"):
        with pytest.raises(comparison.ComparisonError):
            comparison.effective_config(given, receipts_dir=launch.receipts)


def test_a_checkpoint_taken_from_another_mission_is_put_down_to_from_mission(tmp_path):
    from tests.comparison.launches import SOURCE, launched_from_checkpoints

    launch = launched_from_checkpoints(tmp_path)

    config = comparison.effective_config(launch.experiment("eval/test-set/000"), receipts_dir=launch.receipts)

    (place,) = [place for place, origin in config.origins.items() if origin.kind == "checkpoint"]
    assert SOURCE in str(config.origin_of(place).at)
    assert f"/m/{SOURCE}/tasks/short/base/" in config.session[place[0]][place[1]]
    assert config.origin_of(("test_set", "split")) == Origin("session", "configs/analysis.yaml")
