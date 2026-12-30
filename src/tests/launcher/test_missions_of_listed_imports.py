"""A mission addresses the checkpoint of an import that lists its components
(`import_components.from`) once for all of them: by its key when it is the
only one, by a value of its own when it is in a list."""

from __future__ import annotations

import pytest

from naavik.launcher.services.receipt import trained_from
from naavik.session.checkpoint_references import references_in
from tests.launcher.test_checkpoint_references import compile_with, fine_tuning_config, mission, reference
from tests.launcher.test_from_mission import SOURCE, checkpoint

NAMES = ["encoder", "decoder"]


def listing_config(*entries):
    """A session with these entries under `from`: one as it is, several as a list."""
    config = fine_tuning_config()
    listed = [{"component_names": NAMES, "checkpoint": "unset", **entry} for entry in entries]
    config["sessions"][0]["import_components"] = {"from": listed[0] if len(listed) == 1 else listed}
    return config


def listed(task):
    found = task.config["sessions"][0]["import_components"]["from"]
    return found if isinstance(found, list) else [found]


ONE = (listing_config({}), "import_components.from.checkpoint", 0)
IN_A_LIST = (listing_config({"instance_name": "teacher"}, {"instance_name": "student"}),
             "import_components.from[instance_name=student].checkpoint", 1)


@pytest.mark.parametrize("config, path, at", [ONE, IN_A_LIST])
def test_from_mission_makes_a_run_per_checkpoint(tmp_path, config, path, at):
    manifest = mission(from_mission={"id": SOURCE, "experiments": ["short/*"], "into": {"path": path}})
    compiled = compile_with(tmp_path, manifest, config=config)

    assert [listed(task)[at]["checkpoint"] for task in compiled.plan.tasks] == [
        checkpoint("short/base/000", 2000).path, checkpoint("short/base/001", 1000).path]
    assert all(entry["component_names"] == NAMES for task in compiled.plan.tasks for entry in listed(task))
    assert all(entry["checkpoint"] == "unset" for task in compiled.plan.tasks
               for index, entry in enumerate(listed(task)) if index != at)
    assert trained_from(compiled.plan) == [SOURCE]


@pytest.mark.parametrize("config, path, at", [ONE, IN_A_LIST])
def test_varying_the_checkpoint_makes_a_run_per_checkpoint_not_per_component(tmp_path, config, path, at):
    references = [reference("short/base/000", 2000), reference("short/base/001", "latest")]
    manifest = mission(vary=[{"path": path, "values": references}])
    compiled = compile_with(tmp_path, manifest, config=config)
    assert [listed(task)[at]["checkpoint"] for task in compiled.plan.tasks] == [
        checkpoint("short/base/000", 2000).path, checkpoint("short/base/001", 1000).path]


def test_a_launchs_checkpoint_is_found_in_a_listed_import():
    [session] = listing_config({"checkpoint": reference()})["sessions"]
    assert [path for path, _ in references_in(session)] == [("import_components", "from", "checkpoint")]
