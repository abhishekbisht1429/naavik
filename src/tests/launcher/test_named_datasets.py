"""Named datasets bind session paths to explicit entries on the launch host."""

import copy
import json

import pytest
import yaml

from naavik.config_files import ConfigFileError, load_session
from naavik.data import DataRequirement
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import TRAINING_CONFIG, make_repo
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_data_requirements import checked, data_project, launched, port, requirement  # noqa: F401
from tests.launcher.test_host_end_to_end import here, record, wait_for  # noqa: F401
from tests.launcher.test_path_placeholders import compiled, flowers, host, repo


REFERENCE = "${dataset:flowers}"


def existing(root):
    return {"already_on_host": {"root": str(root)}}


def test_the_same_session_uses_the_selected_host_dataset(tmp_path):
    project = repo(tmp_path, REFERENCE)
    for location in ("/shared/flowers", "/scratch/flowers"):
        target = host(datasets={"flowers": existing(location), "unused": existing("/unused")})
        result = compiled(project, target)
        assert set(flowers(result)) == {location}
        assert result.plan.preflight["cluster_paths"] == [location]
        (artifact,) = [artifact for artifact in result.plan.artifacts if artifact.kind == "cluster"]
        assert (artifact.source, artifact.location) == ("flowers", location)


def test_a_host_with_named_datasets_needs_no_legacy_cache_directory():
    raw = {"hosts": {"cluster": {
        "connection": {"ssh": "cluster"},
        "scheduler": {"builtin": {}},
        "missions_directory": "/missions",
        "datasets": {"flowers": existing("/shared/flowers")},
    }}}
    profile = parse_profiles(raw, "cluster", "hosts.yaml")
    assert profile.datasets == {"flowers": "/shared/flowers"}
    assert profile.roots["data"] is None


@pytest.mark.parametrize("options, message", [
    ({"already_on_host": {"root": "relative"}}, "must be an absolute path"),
    ({"already_on_host": {"root": None}}, "must be an absolute path"),
    ({"already_on_host": {}}, "root is required"),
    ({"already_on_host": {"root": "/shared", "runs_on": "login_node"}}, "unknown field 'runs_on'"),
    ({"already_on_host": {"root": "/shared"}, "download_on_host": {}}, "must be exactly one"),
])
def test_a_bad_entry_names_the_host_dataset_key(options, message):
    with pytest.raises(PlanError, match=message) as error:
        host(datasets={"flowers": options})
    assert "hosts.cluster.datasets.flowers" in str(error.value)


def test_a_dataset_reference_can_come_from_a_varied_override(tmp_path):
    project = repo(tmp_path, "/as-written", recipe={"matrix": [
        {"component": "flowers102", "path": "root", "values": [REFERENCE, "/unmanaged"]},
    ]})
    result = compiled(project, host(datasets={"flowers": existing("/shared/flowers")}))
    assert flowers(result) == ["/shared/flowers", "/unmanaged"]
    assert result.plan.preflight["cluster_paths"] == ["/shared/flowers"]


def test_an_explicit_reference_excludes_legacy_delivery_and_checks_the_split(tmp_path):
    project = repo(tmp_path, REFERENCE)
    target = host(datasets={"flowers": existing("/cluster/flowers")}, data_modes={"default": "upload"},
                  path_map={"/cluster": "/unexpected"})
    spec = DataRequirement("flowers102", "root", "1", subpath="train")
    copied_here = []
    result = compiled(project, target, code_facts=port([requirement(spec, path="/cluster/flowers")]),
                      fetch_data_here=lambda sha, manifest, tasks, facts: copied_here.extend(
                          item for requirements in facts.requirements.values() for item in requirements))
    assert copied_here == []
    assert set(flowers(result)) == {"/cluster/flowers"}
    assert result.plan.preflight["cluster_paths"] == ["/cluster/flowers", "/cluster/flowers/train"]
    assert not any(artifact.kind in {"upload", "prepare"} for artifact in result.plan.artifacts)


def test_missing_reference_names_the_session_field_and_host_entry(tmp_path):
    with pytest.raises(PlanError, match=r"flowers102\.root.*hosts\.cluster\.datasets\.flowers"):
        compiled(repo(tmp_path, REFERENCE), host())


def test_a_direct_session_requires_a_launch_host_for_a_dataset_reference(tmp_path):
    project = repo(tmp_path, REFERENCE)
    with pytest.raises(ConfigFileError, match=r"flowers102\.root.*use naavik launch"):
        load_session(project / "configs/train.yaml")


def test_a_named_dataset_rejects_a_legacy_source_for_the_same_input(tmp_path):
    project = repo(tmp_path, REFERENCE, data_sources=[{
        "name": "legacy", "address": {"component": "flowers102", "path": "root"},
        "already_on_host": {"path": "/legacy"},
    }])
    with pytest.raises(PlanError, match=r"legacy.*flowers102.*hosts\.cluster\.datasets\.flowers"):
        compiled(project, host(datasets={"flowers": existing("/shared")}))


def test_a_managed_component_cannot_download_at_construction(tmp_path):
    config = copy.deepcopy(TRAINING_CONFIG)
    config["sessions"][0]["flowers102"].update(root=REFERENCE, download=True)
    project = make_repo(tmp_path, config=config)
    with pytest.raises(PlanError, match=r"flowers102\.download: true conflicts"):
        compiled(project, host(datasets={"flowers": existing("/shared")}))


def test_a_mission_launch_uses_a_named_existing_dataset(tmp_path, here, checked, capsys):
    root = tmp_path / "shared" / "local-data"
    root.mkdir(parents=True)
    (root / "data.bin").write_text("example")
    settings = yaml.safe_load(here.read_text())
    entry = settings["profiles"]["cluster"]
    entry["datasets"] = {"local-data": existing(root)}
    del entry["roots"]["data"]
    here.write_text(yaml.safe_dump(settings))
    project = data_project(tmp_path, "${dataset:local-data}")

    mission, _ = launched(project, here, capsys)
    wait_for(lambda: record(mission, "cpu/c0/000"), "the task's record")
    assert record(mission, "cpu/c0/000")["exit_status"] == 0
    plan = json.loads((mission / "plan.json").read_text())
    assert plan["preflight"]["cluster_paths"] == [str(root)]
    assert not (root.parent / "fetches").exists()
