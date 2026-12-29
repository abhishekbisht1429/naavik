"""Named dataset copies resolve through the launcher's standard upload plan."""

import copy

import pytest

from naavik.data import DataRequirement
from naavik.launcher.compile.data import CONTENT_KEY_AT_LAUNCH
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import HpcError, PlanError
from tests.hpc.batch_repo import FakeFacts, TRAINING_CONFIG, make_repo, with_upload_contents
from tests.launcher.test_data_requirements import port, requirement
from tests.launcher.test_named_datasets import REFERENCE
from tests.launcher.test_path_placeholders import compiled, flowers, host, repo

SOURCE = "/work/datasets/flowers"


def copying(source=SOURCE, **placement):
    return {"copy_from_here": {"source": source, **placement}}


@pytest.mark.parametrize(("options", "expected"), [
    ({"cache_directory": "/scratch/cache"}, "/scratch/cache/abc/work/datasets/flowers"),
    ({"destination": "/scratch/flowers"}, "/scratch/flowers"),
])
def test_a_named_copy_uses_its_own_paths_and_hashes_the_shared_input_once(tmp_path, options, expected):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"]["root"] = REFERENCE
    config["sessions"][0]["flowers102#test"] = {"root": REFERENCE, "split": "test"}
    project = make_repo(tmp_path, config=config)
    facts = FakeFacts(project, existing=[SOURCE], contents={SOURCE: ("abc", 3, 4096)})
    target = host(
        datasets={"flowers": copying(**options), "unused": copying("/missing", destination="/unused")},
        data_modes={"default": "fetch"}, path_map={"/work": "/unwanted"},
    )
    split = DataRequirement("flowers102", "root", "1", subpath="test")
    before_launch = expected.replace("/abc/", f"/{CONTENT_KEY_AT_LAUNCH}/")
    result = compiled(project, target, facts=facts, code_facts=port([
        requirement(path=before_launch), requirement(split, path=before_launch, component="flowers102#test"),
    ]))
    assert facts.content_calls == []                     # read when the mission is launched
    result = with_upload_contents(result, facts)
    assert facts.content_calls == [SOURCE]
    assert set(flowers(result)) == {expected}
    assert all(task.config["sessions"][0]["flowers102#test"]["root"] == expected for task in result.plan.tasks)
    assert result.plan.preflight["cluster_paths"] == [expected, expected + "/test"]
    (upload,) = [a for a in result.plan.artifacts if a.kind == "upload"]
    assert (upload.source, upload.location, upload.key) == ("flowers", expected, "abc")
    assert (upload.details["local"], upload.details["size"]) == (SOURCE, 4096)
    assert not any(a.kind == "prepare" for a in result.plan.artifacts)


@pytest.mark.parametrize(("options", "message"), [
    ({"source": SOURCE}, "exactly one of cache_directory or destination"),
    ({"source": SOURCE, "cache_directory": "/cache", "destination": "/other"},
     "exactly one of cache_directory or destination"),
    ({"source": "relative", "destination": "/data"}, "source must be an absolute path"),
    ({"source": SOURCE, "destination": None}, "destination must be an absolute path"),
])
def test_copy_settings_validate_absolute_paths_and_the_placement_choice(options, message):
    with pytest.raises(PlanError, match=message) as error:
        host(datasets={"flowers": {"copy_from_here": options}})
    assert "hosts.cluster.datasets.flowers.copy_from_here" in str(error.value)


def test_missing_copy_source_is_reported_on_the_host_entry(tmp_path):
    project = repo(tmp_path, REFERENCE)
    target = host(datasets={"flowers": copying(destination="/target/flowers")})
    with pytest.raises(PlanError, match=r"hosts\.cluster\.datasets\.flowers\.copy_from_here.*exists"):
        compiled(project, target)


def test_local_copy_destination_cannot_be_inside_its_source(tmp_path):
    project = repo(tmp_path, REFERENCE)
    target = parse_profiles({"hosts": {"here": {
        "connection": "local", "scheduler": {"builtin": {"gpus": 2}}, "missions_directory": "/missions",
        "python_environment": {"existing": {"path": "/env"}},
        "datasets": {"flowers": copying(destination=SOURCE + "/nested")},
    }}}, "here", "hosts.yaml")
    with pytest.raises(PlanError, match="overlaps the copy destination"):
        compiled(project, target, facts=FakeFacts(project, existing=[SOURCE]))


@pytest.mark.parametrize(("second", "message"), [
    ("/remote/flowers", "different content to the same location"),
    ("/remote/flowers/extra", "conflicting destinations"),
])
def test_copy_destinations_cannot_overwrite_each_other(tmp_path, second, message):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"]["root"] = REFERENCE
    config["sessions"][0]["flowers102#extra"] = {"root": "${dataset:extra}", "split": "test"}
    project = make_repo(tmp_path, config=config)
    extra = "/work/datasets/extra"
    target = host(datasets={
        "flowers": copying(destination="/remote/flowers"),
        "extra": copying(extra, destination=second),
    })
    facts = FakeFacts(project, existing=[SOURCE, extra])
    with pytest.raises((PlanError, HpcError), match=message):   # compiling, or the launch reading them
        with_upload_contents(compiled(project, target, facts=facts), facts)
