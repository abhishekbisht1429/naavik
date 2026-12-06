"""Preparation follows the destination while cache markers identify the content."""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

from naavik.launcher.compile.render import plan_files
from naavik.launcher.remote.prepare import run_prepare
from naavik.launcher.remote.runtime import StdlibFilesystem
from naavik.launcher.services.artifacts import DataPreparer
from naavik.launcher.remote.preflight import compare
from naavik.launcher.remote.task import preflight_facts
from tests.hpc.batch_repo import PROFILE, TRAINING_CONFIG, compile_repo, make_repo, manifest
from tests.launcher.test_data_requirements import compile_with, port, profile, requirement


def test_same_content_at_two_destinations_is_prepared_and_reused_independently(tmp_path):
    first, second = (tmp_path / "data" / name for name in ("first", "second"))
    settings = manifest()
    settings["data"] = {"sources": [{
        "name": "images",
        "target": {"component": "flowers102", "path": "root"},
        "prepare": {
            "command": [sys.executable, "-c",
                        "from pathlib import Path; import sys; Path(sys.argv[1]).mkdir(parents=True)",
                        "{path}"],
            "version": "1",
        },
    }]}
    settings["groups"]["probes"]["experiments"][0]["matrix"] = [
        {"component": "flowers102", "path": "root", "values": [str(first), str(second)]},
    ]
    target = copy.deepcopy(PROFILE)
    target["profiles"]["cluster"]["roots"]["batches"] = str(tmp_path / "batches")
    repo = make_repo(tmp_path, manifest=settings)
    plan = compile_repo(repo, profile_data=target).plan
    first_node, second_node = (node for node in plan.nodes if node.kind == "prepare")
    first_artifact, second_artifact = (item for item in plan.artifacts if item.kind == "prepare")
    assert first_artifact.key == second_artifact.key

    directory = Path(plan.batch_dir)
    (directory / "source").mkdir(parents=True)
    for relative, content in plan_files(plan, settings).items():
        path = directory / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
    plan_file = str(directory / "plan.json")
    readiness = DataPreparer(plan, StdlibFilesystem(), None)

    assert run_prepare(plan_file, first_node.id) == 0
    assert first.is_dir() and readiness.ready(first_node)
    assert not second.exists() and not readiness.ready(second_node)
    assert run_prepare(plan_file, second_node.id) == 0
    assert second.is_dir() and readiness.ready(second_node)
    record = json.loads((directory / "nodes" / second_node.id / "record.json").read_text())
    assert record["location"] == str(second) and record["status"] == "prepared"


def test_a_shared_download_rewrites_every_consuming_address(tmp_path):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102#val"] = {"root": "/placeholder/flowers", "split": "val"}
    repo = make_repo(tmp_path, config=config)
    checked = port([requirement(), requirement(component="flowers102#val")])
    target = profile({"default": "fetch"}, path_map={"/placeholder": "/remote"})
    plan = compile_with(repo, checked, target).plan

    (step,) = [node for node in plan.nodes if node.kind == "prepare"]
    assert all(step.id in node.depends_on for node in plan.nodes if node.kind == "task_set")
    for task in plan.tasks:
        session = task.config["sessions"][0]
        assert session["flowers102"]["root"] == session["flowers102#val"]["root"] == "/remote/flowers"


def test_only_plans_with_shared_prepare_keys_need_the_new_remote_capability():
    expected = {"protocol_version": 2}
    current = preflight_facts({"preflight": {"components_packages": [], "cluster_paths": []}})
    earlier = {**current, "capabilities": ["resume", "restart", "extend"]}

    assert compare(earlier, expected, "/source", prepare_keys=["a", "b"]) == []
    (error,) = compare(earlier, expected, "/source", prepare_keys=["a", "a"])
    assert "same data content at multiple destinations" in error
    assert compare(current, expected, "/source", prepare_keys=["a", "a"]) == []
