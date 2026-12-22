"""A checkpoint field may name a launch's checkpoint by reference
(`launch:<launch id>/<experiment>@<iteration or latest>`): a launch resolves
it when it is compiled, where the run starts (copied there when it is held on
another host), and records what it took; the receipt names the launches its
training experiments start from (`trained_from`). The checkpoints come from a
port (a fake one here)."""

from __future__ import annotations

import json

import pytest
import yaml

from naavik.components.builtin.model import TrainedModel, TrainedModelConfig
from naavik.components.json_schema import CHECKPOINT_KEYWORD, json_schema
from naavik.launcher.compile.compiler import compile_plan
from naavik.launcher.compile.data import CHECKPOINT_KEY_FILES, CONTENT_KEY_AT_LAUNCH, CheckpointContent, resolve_upload_contents
from naavik.launcher.compile.render import plan_files
from naavik.launcher.config.schema import parse_profiles
from naavik.launcher.errors import PlanError
from naavik.launcher.ports.repository import GitRepository
from naavik.launcher.actions.file_and_launch_graph import dependents
from naavik.launcher.services.batches import BatchView, as_json, load_receipts, select
from naavik.launcher.services.launch_graph import launch_graph
from naavik.launcher.services.receipt import source_missions, trained_from
from naavik.session.checkpoint_references import (
    CheckpointReference,
    parse_reference,
    references_in,
)
from naavik.session.imports import ComponentImport, import_entry_schema, import_manifest
from tests.hpc.batch_repo import CLOCK, PROFILE, FakeFacts, make_repo
from tests.launcher.test_checkpoint_copies import BIGRED, HeldElsewhere, copy_of, uploads
from tests.launcher.test_from_mission import SOURCE, Port, checkpoint

IMPORT_AT = ["import_components", "backbone", "checkpoint"]


def reference(experiment="short/base/000", which=2000):
    return f"launch:{SOURCE}/{experiment}@{which}"


def fine_tuning_config(checkpoint_text=None):
    return {"sessions": [{
        "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "components_package": "my_project.components"},
        "import_components": {"backbone": {"checkpoint": checkpoint_text or reference()}},
    }]}


def mission(**recipe):
    return {
        "format_version": 1, "name": "fine-tune",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "python_packages": {"requirements_file": "requirements/hpc.txt"},
        "base": {"config_file": "configs/fine-tune.yaml"},
        "jobs": {"train": {
            "per_experiment": {"walltime": "00:30:00", "gpus": 1, "cpus": 8, "memory": "32G"},
            "recipes": [{"name": "ft", **recipe}],
        }},
    }


def compile_with(tmp_path, manifest=None, port=None, config=None):
    root = make_repo(tmp_path, manifest=manifest or mission(),
                     extra_files={"configs/fine-tune.yaml": yaml.safe_dump(config or fine_tuning_config())})
    return compile_plan(
        manifest_path="batch.yaml", repository=GitRepository(root),
        profile=parse_profiles(PROFILE, None, "profiles.yaml"), facts=FakeFacts(root),
        clock=CLOCK, checkpoint_facts=port if port is not None else Port())


def imported(task):
    return task.config["sessions"][0]["import_components"]["backbone"]["checkpoint"]


# What a reference is -------------------------------------------------------------------------------


def test_a_reference_names_a_launch_an_experiment_and_an_iteration_or_the_latest():
    assert parse_reference(reference()) == CheckpointReference(SOURCE, "short/base/000", 2000)
    assert parse_reference(reference(which="latest")) == CheckpointReference(SOURCE, "short/base/000", None)
    assert str(parse_reference(reference(which="latest"))) == reference(which="latest")
    for wrong in ("launch:", f"launch:{SOURCE}", f"launch:{SOURCE}/short/base/000", f"launch:{SOURCE}/x@last"):
        with pytest.raises(ValueError, match="is not a checkpoint reference: write launch:<launch id>"):
            parse_reference(wrong)


def test_the_references_in_a_config_are_found_with_where_they_are():
    config = {"a": [{"checkpoint": reference()}, "runs/x"], "b": {"c": reference(which="latest")}, "d": 3}
    assert list(references_in(config)) == [(("a", 0, "checkpoint"), reference()),
                                           (("b", "c"), reference(which="latest"))]


def test_a_checkpoint_field_says_so_in_its_schema():
    assert json_schema(TrainedModelConfig)["properties"]["model_checkpoint_path"][CHECKPOINT_KEYWORD] is True
    entry = import_entry_schema()
    assert entry["properties"]["checkpoint"][CHECKPOINT_KEYWORD] is True
    assert entry["properties"]["instance_name"]["default"] == "imported"
    assert CHECKPOINT_KEYWORD not in entry["properties"]["instance_name"]


def test_a_session_built_directly_says_a_reference_needs_a_launch(tmp_path):
    with pytest.raises(FileNotFoundError, match="is a checkpoint reference .*naavik run or naavik launch"):
        TrainedModel({"model_checkpoint_path": reference()})
    spec = ComponentImport("backbone", reference(), resource="backbone", legacy=False)
    with pytest.raises(FileNotFoundError, match=r"import_components\.backbone\.checkpoint is a checkpoint reference"):
        import_manifest(spec, reference())


# Resolved when a launch is compiled ----------------------------------------------------------------


def test_a_reference_becomes_the_experiments_checkpoint_where_it_runs_and_is_recorded(tmp_path):
    compiled = compile_with(tmp_path)
    [task] = compiled.plan.tasks
    path = checkpoint("short/base/000", 2000).path
    assert imported(task) == path
    assert task.checkpoints == ({"reference": reference(), "at": IMPORT_AT, "mission": SOURCE,
                                 "experiment": "short/base/000", "iteration": 2000, "checkpoint": path},)
    assert task.source is None
    assert f"listed the checkpoints of {SOURCE} on cluster" in compiled.plan.notes
    plan = json.loads(plan_files(compiled.plan, compiled.manifest.raw)["plan.json"])
    assert plan["tasks"][0]["checkpoints"] == [dict(task.checkpoints[0])]


def test_latest_is_the_newest_complete_checkpoint_when_compiled(tmp_path):
    compiled = compile_with(tmp_path, config=fine_tuning_config(reference(which="latest")))
    [task] = compiled.plan.tasks
    assert imported(task) == checkpoint("short/base/000", 2000).path
    assert task.checkpoints[0]["iteration"] == 2000
    assert task.checkpoints[0]["reference"] == reference(which="latest")


def test_references_in_overrides_and_vary_are_resolved_and_the_launch_is_listed_once(tmp_path):
    port = Port()
    manifest = mission(vary=[{"path": "import_components.backbone.checkpoint",
                              "values": [reference(), reference("long/full/000", "latest")]}])
    compiled = compile_with(tmp_path, manifest, port)
    assert [imported(task) for task in compiled.plan.tasks] == [checkpoint("short/base/000", 2000).path,
                                                                 checkpoint("long/full/000", 5000).path]
    assert [task.checkpoints[0]["experiment"] for task in compiled.plan.tasks] == ["short/base/000", "long/full/000"]
    assert port.calls == [SOURCE]


@pytest.mark.parametrize("text, said", [
    (reference(which=3000), "short/base/000 of .* has no complete checkpoint at iteration 3000 "
                            r"\(it has: 1000, 2000\)"),
    (reference("short/base/002", "latest"), "short/base/002 of .* has no complete checkpoint yet"),
    (reference("nope/000"), r"has no experiment nope/000 \(it has: short/base/000, short/base/001, "),
    (f"launch:{SOURCE}/short", "is not a checkpoint reference"),
])
def test_a_reference_that_cannot_be_resolved_says_why_and_where(tmp_path, text, said):
    with pytest.raises(PlanError, match=r"train/ft/000: import_components\.backbone\.checkpoint: .*" + said):
        compile_with(tmp_path, config=fine_tuning_config(text))


def test_a_launch_that_cannot_be_read_is_named_with_the_reference(tmp_path):
    with pytest.raises(PlanError, match=f"{reference()}: no receipt"):
        compile_with(tmp_path, port=Port(problems=["no receipt"]))


def test_a_reference_to_a_launch_this_one_runs_after_is_refused(tmp_path):
    manifest = {**mission(), "after": [SOURCE]}
    with pytest.raises(PlanError, match="this mission runs after .* take it with a recipe's from_mission"):
        compile_with(tmp_path, manifest)


def test_a_checkpoint_held_on_another_host_is_copied_where_the_run_starts(tmp_path):
    compiled = compile_with(tmp_path, port=HeldElsewhere())
    [task] = compiled.plan.tasks
    expected = copy_of("short/base/000", 2000)
    assert imported(task) == task.checkpoints[0]["checkpoint"] == expected
    assert task.checkpoints[0]["copied_from"] == {"host": BIGRED, "checkpoint": checkpoint("short/base/000", 2000).path}
    assert [artifact.location for artifact in uploads(compiled)] == [expected]


def launched(compiled):
    """The plan as the launch has it once it has read each checkpoint copy's content where it is held."""
    def contents(copies):
        return {copy.location: CheckpointContent({name: f"{at}{name}" for name in CHECKPOINT_KEY_FILES}, 3, 10)
                for at, copy in enumerate(copies)}
    return resolve_upload_contents(compiled.plan, lambda local: pytest.fail("no copy from this machine"), contents)


def test_a_launch_names_the_copy_of_a_checkpoint_held_elsewhere_by_its_content_key_where_the_task_records_it(tmp_path):
    [task] = launched(compile_with(tmp_path, port=HeldElsewhere())).tasks
    assert CONTENT_KEY_AT_LAUNCH not in imported(task)
    assert task.checkpoints[0]["checkpoint"] == imported(task)


def test_a_launch_names_each_varied_copy_by_its_content_key(tmp_path):
    manifest = mission(vary=[{"path": "import_components.backbone.checkpoint",
                              "values": [reference(), reference("short/base/000", 1000)]}])
    plan = launched(compile_with(tmp_path, manifest, HeldElsewhere()))
    assert CONTENT_KEY_AT_LAUNCH not in json.dumps(plan.as_json())
    assert [task.checkpoints[0]["checkpoint"] for task in plan.tasks] == [imported(task) for task in plan.tasks]


# What the receipt says -----------------------------------------------------------------------------


def test_a_training_launch_records_what_it_starts_from_and_an_analysis_what_it_analyses(tmp_path):
    training = compile_with(tmp_path / "training").plan
    assert (trained_from(training), source_missions(training)) == ([SOURCE], [])
    analysis_config = fine_tuning_config()
    analysis_config["sessions"][0]["session_type"] = "analysis"
    analysis = compile_with(tmp_path / "analysis", config=analysis_config).plan
    assert (trained_from(analysis), source_missions(analysis)) == ([], [SOURCE])


def test_launches_are_listed_by_what_they_were_trained_from():
    fine_tune = BatchView({"batch_id": "ft-1", "trained_from": [SOURCE]}, "local")
    other = BatchView({"batch_id": "other-1"}, "local")
    assert [view.batch_id for view in select([fine_tune, other], trained_from=SOURCE)] == ["ft-1"]
    assert [entry.get("trained_from") for entry in as_json([fine_tune, other], tasks=False)] == [[SOURCE], None]


def test_a_fine_tune_is_joined_to_the_launch_it_was_trained_from_and_depends_on_it(tmp_path):
    receipts = tmp_path / "receipts"
    receipts.mkdir()
    for batch_id, extra in (("pretrain", {}), ("fine-tune", {"trained_from": ["pretrain", "gone"]})):
        (receipts / f"{batch_id}.json").write_text(json.dumps(
            {"batch_id": batch_id, "batch_dir": f"/runs/{batch_id}", "status": "submitted", "nodes": {},
             "created": CLOCK.isoformat(), **extra}))
    graph = launch_graph(load_receipts(str(receipts)))
    assert [(edge.target, edge.relation) for edge in graph.out_edges("fine-tune")] == [
        ("pretrain", "trained_from"), ("gone", "trained_from")]
    assert graph.node("gone").kind == "missing_launch"
    assert dependents(graph, "pretrain") == ("fine-tune",)


# from_mission into an import's checkpoint of a training session -------------------------------------


def test_from_mission_into_an_imports_checkpoint_makes_a_fine_tune_per_checkpoint(tmp_path):
    manifest = mission(from_mission={"id": SOURCE, "experiments": ["short/*"],
                                     "into": {"path": "import_components.backbone.checkpoint"}})
    compiled = compile_with(tmp_path, manifest, config=fine_tuning_config("unset"))
    tasks = compiled.plan.tasks
    assert [imported(task) for task in tasks] == [checkpoint("short/base/000", 2000).path,
                                                  checkpoint("short/base/001", 1000).path]
    assert [task.source["experiment"] for task in tasks] == ["short/base/000", "short/base/001"]
    assert (trained_from(compiled.plan), source_missions(compiled.plan)) == ([SOURCE], [])


def test_from_mission_into_any_other_field_of_a_training_session_is_still_refused(tmp_path):
    config = fine_tuning_config()
    config["sessions"][0]["optimizer"] = {"lr": 0.1}
    manifest = mission(from_mission={"id": SOURCE, "into": {"path": "optimizer.lr"}})
    with pytest.raises(PlanError, match="session is a 'training' session; from_mission needs an analysis session "
                                        r".* or `into` an import's checkpoint .* optimizer\.lr is not one"):
        compile_with(tmp_path, manifest, config=config)
