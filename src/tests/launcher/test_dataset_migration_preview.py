"""The migration reports effective legacy delivery and matching named settings."""

from naavik.data import DataRequirement
from tests.hpc.batch_repo import FakeFacts, with_upload_contents
from tests.launcher.test_data_requirements import port, requirement
from tests.launcher.test_path_placeholders import compiled, host, repo


SOURCE = "/work/flowers"


def source(delivery, **options):
    return [{"name": "flowers", "address": {"component": "flowers102", "path": "root"}, delivery: options}]


def test_copy_preview_preserves_the_cache_key_and_destination(tmp_path):
    project = repo(tmp_path, SOURCE, data_sources=source("copy_from_here"))
    target = host()
    facts = FakeFacts(project, existing=[SOURCE], contents={SOURCE: ("cache-key", 2, 100)})
    legacy = compiled(project, target, facts=facts, preview_data_migration=True)
    (delivery,) = legacy.data_migration["deliveries"]
    assert delivery["session_value"] == "${dataset:flowers}"
    # The key is read when the mission is launched; the preview names its place.
    assert delivery["old_destination"] == delivery["new_destination"] == "/scratch/me/data/<content key>/work/flowers"
    assert delivery["datasets"] == {"flowers": {"copy_from_here": {
        "source": SOURCE, "cache_directory": "/scratch/me/data",
    }}}
    migrated = repo(tmp_path / "migrated", delivery["session_value"])
    result = with_upload_contents(compiled(migrated, host(datasets=delivery["datasets"]), facts=facts), facts)
    (copy,) = [artifact for artifact in result.plan.artifacts if artifact.kind == "upload"]
    (before,) = [artifact for artifact in with_upload_contents(legacy, facts).plan.artifacts
                 if artifact.kind == "upload"]
    assert (copy.key, copy.location) == (before.key, before.location) == (
        "cache-key", "/scratch/me/data/cache-key/work/flowers")


def test_copy_with_a_declared_version_needs_cache_review(tmp_path):
    project = repo(tmp_path, SOURCE, data_sources=source("copy_from_here", content_version="1"))
    facts = FakeFacts(project, existing=[SOURCE])
    target = host(path_map={"/work": "/shared", "/work/flowers": "/scratch/flowers"})
    report = compiled(project, target, facts=facts, preview_data_migration=True).data_migration
    (delivery,) = report["deliveries"]
    assert delivery["old_destination"] == "/scratch/flowers"
    assert delivery["new_destination"] is None
    assert "declared content version" in delivery["review"]
    assert "longest match" in report["warnings"][0]


def test_download_preview_distinguishes_the_session_root_and_prepared_split(tmp_path):
    project = repo(tmp_path, SOURCE)
    split = DataRequirement("flowers102", "root", "1", key={"split": "test"}, subpath="test")
    facts = port([requirement(split, path=SOURCE)])
    target = host(data_modes={"default": "fetch"}, path_map={"/work": "/scratch"}, prepare_location="login")
    report = compiled(project, target, code_facts=facts, preview_data_migration=True).data_migration
    (delivery,) = report["deliveries"]
    assert delivery["old_destination"] == delivery["new_destination"] == "/scratch/flowers/test"
    assert delivery["datasets"] == {"flowers102": {"download_on_host": {
        "root": "/scratch/flowers", "runs_on": "login_node",
    }}}
    assert "other requirements" in report["warnings"][0]


def test_custom_recipe_keeps_its_name_and_warns_about_commit_identity(tmp_path):
    command = ["python", "-m", "prepare", "{path}"]
    project = repo(tmp_path, SOURCE, data_sources=source("prepare_on_host", command=command, content_version="1"))
    report = compiled(project, host(prepare_location="login"), preview_data_migration=True).data_migration
    (delivery,) = report["deliveries"]
    assert delivery["datasets"] == {"flowers": {"prepare_on_host": {
        "root": SOURCE, "recipe": "flowers", "runs_on": "login_node",
    }}}
    assert delivery["dataset_preparations"] == {"flowers": {"command": command, "content_version": "1"}}
    assert "whole commit" in delivery["review"]
