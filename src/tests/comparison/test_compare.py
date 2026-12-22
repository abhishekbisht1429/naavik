"""Experiments of the same configuration but the seed
(`naavik.comparison.same_configuration`), also across launches on hosts
whose paths differ; what a TARGET names (an experiment, a launch, a tag);
and `naavik compare` and `/comparisons/config`, which give the same."""

from __future__ import annotations

import json

import pytest

from naavik import comparison, tags
from naavik.cli import main as naavik
from naavik.launcher.services.receipt import default_receipts_dir
from tests.comparison.launches import launched, recipe


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    """Each test's own receipts and tags."""
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))


def compared(*experiments, receipts):
    return comparison.config_comparison(comparison.effective_configs(experiments, receipts_dir=receipts),
                                        defaults=None)


def test_experiments_equal_but_for_the_seed_are_one_configuration(tmp_path):
    launch = launched(tmp_path)
    names = [launch.experiment(f"probes/frozen/{n:03d}") for n in range(4)]

    groups = comparison.same_configuration(compared(*names, receipts=launch.receipts))

    assert groups == ((names[0], names[1]), (names[2], names[3]))


def test_launches_on_hosts_whose_paths_differ_pair_by_the_paths_as_written(tmp_path):
    seeds = recipe(vary=[{"path": "session_config.rng_seed", "values": [1]}])
    here = launched(tmp_path, seeds, folder="here", datasets="/here/datasets")
    there = launched(tmp_path, seeds, root=here.root, datasets="/there/datasets")
    other = launched(tmp_path, recipe(vary=[{"path": "session_config.rng_seed", "values": [2]}],
                                      overrides=[]), root=here.root, datasets="/here/datasets")
    names = [launch.experiment("probes/frozen/000") for launch in (here, there, other)]

    found = compared(*names, receipts=here.receipts)

    root = [fact for fact in found.varying if fact.path == ("root",)]
    assert [value.value for value in root[0].values] == ["/here/datasets/flowers", "/there/datasets/flowers",
                                                         "/here/datasets/flowers"]
    assert comparison.same_configuration(found) == ((names[0], names[1]), (names[2],))


def test_a_target_names_an_experiment_a_launch_or_a_tag(tmp_path):
    receipts = default_receipts_dir()
    launch = launched(tmp_path, receipts=receipts)
    every = tuple(launch.experiment(f"probes/frozen/{n:03d}") for n in range(4))
    tags.add(launch.root, "low-lr", [launch.experiment("probes/frozen/002"), launch.experiment("probes/frozen/003")])

    assert comparison.experiments_of([f"launch:{launch.launch}"]) == every
    assert comparison.experiments_of([launch.launch, every[0]]) == every
    assert comparison.experiments_of(["tag:low-lr"], root=launch.root) == every[2:]
    for target in ("sweep", "run:abc", "tag:low-lr"):
        with pytest.raises(comparison.ComparisonError):
            comparison.experiments_of([target])


def test_naavik_compare_prints_what_differs_and_what_is_one_configuration(tmp_path, capsys):
    launch = launched(tmp_path, receipts=default_receipts_dir())
    capsys.readouterr()

    assert naavik(["compare", f"launch:{launch.launch}", "--json"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert [fact["address"] for fact in printed["varying"]] == ["session_config.rng_seed", "optimizer: optimizer.kwargs.lr"]
    assert [len(group) for group in printed["groups"]] == [2, 2]
    assert printed["varying"][1]["values"][2]["origin"]["kind"] == "vary"

    assert naavik(["compare", launch.experiment("probes/frozen/000"), launch.experiment("probes/frozen/002")]) == 0
    differ, shared = capsys.readouterr().out.split("Shared")
    assert "optimizer: optimizer.kwargs.lr" in differ and "rng_seed" not in differ
    assert "session_config.rng_seed = 41" in shared

    assert naavik(["compare", "nothing"]) == 2
    assert "names no experiment, launch or tag" in capsys.readouterr().err


def test_the_bridge_compares_as_naavik_compare_does(tmp_path, capsys):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from naavik.bridge.api import BridgeSettings, create_app
    from naavik.bridge.api.auth import new_token

    launch = launched(tmp_path, receipts=default_receipts_dir())
    token = new_token()
    api = TestClient(create_app(BridgeSettings(repository=launch.root), token=token, port=8790),
                     base_url="http://127.0.0.1:8790", headers={"Authorization": f"Bearer {token}"})
    tags.add(launch.root, "low-lr", [launch.experiment("probes/frozen/002"), launch.experiment("probes/frozen/003")])

    answered = api.get("/api/v1/comparisons/config", params={"target": [f"launch:{launch.launch}"]})
    assert answered.status_code == 200, answered.text
    capsys.readouterr()
    naavik(["compare", f"launch:{launch.launch}", "--json"])
    assert answered.json() == json.loads(capsys.readouterr().out)

    tagged = api.get("/api/v1/comparisons/config", params={"target": ["tag:low-lr"]}).json()
    assert len(tagged["experiments"]) == 2 and [fact["address"] for fact in tagged["varying"]] == ["session_config.rng_seed"]
    refused = api.get("/api/v1/comparisons/config", params={"target": ["nothing"]})
    assert refused.status_code == 400
