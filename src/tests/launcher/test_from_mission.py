"""A recipe may take its experiments from another mission's checkpoints
(`from_mission`): one experiment per chosen checkpoint, its path written at
`into`, each recording its source. The checkpoints come from a port (a fake
one here); missions without `from_mission` are unchanged."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
import yaml

from tests.hpc.fake_cluster import fake_cluster  # noqa: F401 (fixture)
from tests.hpc.batch_repo import CLOCK, PROFILE, FakeFacts, make_repo
from naavik.launcher.compile.compiler import (
    SourceCheckpoint,
    SourceMission,
    compile_plan,
)
from naavik.launcher.compile.render import plan_files
from naavik.launcher.config.schema import parse_mission_file, parse_profiles
from naavik.launcher.errors import PlanError
from naavik.launcher.ports.repository import GitRepository

SOURCE = "arch-20261118T090000Z-9e04101571a2"

ANALYSIS = {"sessions": [{
    "session_type": "analysis",
    "session_config": {"rng_seed": 0, "sessions_dir": "./runs",
                       "components_package": "my_project.components"},
    "trained_model": {"model_checkpoint_path": "unset"},
    "test_set": {"split": "test", "batch_size": 64},
}]}


def mission(**recipe):
    return {
        "format_version": 1, "name": "eval-arch",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "python_packages": {"requirements_file": "requirements/hpc.txt"},
        "base": {"config_file": "configs/analysis.yaml"},
        "jobs": {"eval": {
            "per_experiment": {"walltime": "00:30:00", "gpus": 1, "cpus": 8, "memory": "32G"},
            "recipes": [{"name": "test-set", "from_mission": {"id": SOURCE}, **recipe}],
        }},
    }


def checkpoint(name, iteration):
    return SourceCheckpoint(f"/m/{SOURCE}/tasks/{name}/sessions/s/checkpoints/{iteration}", iteration)


#: The source mission: three experiments; short/base/002 has no checkpoint yet.
FOUND = {
    "short/base/000": (checkpoint("short/base/000", 2000), checkpoint("short/base/000", 1000)),
    "short/base/001": (checkpoint("short/base/001", 1000),),
    "short/base/002": (),
    "long/full/000": (checkpoint("long/full/000", 5000),),
}


class Port:
    def __init__(self, found=None, problems=()):
        self.found = FOUND if found is None else found
        self.problems = list(problems)
        self.calls = []

    def __call__(self, mission_id):
        self.calls.append(mission_id)
        return SourceMission(dict(self.found), list(self.problems), "on cluster")


def compile_with(tmp_path, manifest, port=None, config=ANALYSIS):
    root = make_repo(tmp_path, manifest=manifest,
                     extra_files={"configs/analysis.yaml": yaml.safe_dump(config)})
    return compile_plan(
        manifest_path="batch.yaml", repository=GitRepository(root),
        profile=parse_profiles(PROFILE, None, "profiles.yaml"), facts=FakeFacts(root),
        clock=CLOCK, checkpoint_facts=port if port is not None else Port())


def checkpoint_of(task):
    return task.config["sessions"][0]["trained_model"]["model_checkpoint_path"]


def test_one_experiment_per_latest_checkpoint_with_its_source(tmp_path):
    compiled = compile_with(tmp_path, mission())
    tasks = compiled.plan.tasks
    assert [task.name for task in tasks] == ["eval/test-set/000", "eval/test-set/001", "eval/test-set/002"]
    assert [task.source["experiment"] for task in tasks] == ["short/base/000", "short/base/001", "long/full/000"]
    assert tasks[0].source == {"mission": SOURCE, "experiment": "short/base/000",
                               "checkpoint": checkpoint("short/base/000", 2000).path, "iteration": 2000,
                               "into": {"component": "trained_model", "path": ["model_checkpoint_path"]},
                               "variant": []}
    assert [checkpoint_of(task) for task in tasks] == [task.source["checkpoint"] for task in tasks]
    notes = "\n".join(compiled.plan.notes)
    assert f"listed the checkpoints of {SOURCE} on cluster" in notes
    assert "short/base/002 of " in notes and "left out" in notes


def test_the_plan_and_so_each_record_carry_the_source(tmp_path):
    compiled = compile_with(tmp_path, mission())
    plan = json.loads(plan_files(compiled.plan, compiled.manifest.raw)["plan.json"])
    assert [task["source"]["iteration"] for task in plan["tasks"]] == [2000, 1000, 5000]


def test_all_checkpoints_and_vary_make_each_combination_checkpoint_slowest(tmp_path):
    manifest = mission(vary=[{"component": "test_set", "path": "batch_size", "values": [32, 64]}])
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"].update(
        checkpoint="all", experiments=["short/*"])
    tasks = compile_with(tmp_path, manifest).plan.tasks
    assert [(task.source["experiment"], task.source["iteration"],
             task.config["sessions"][0]["test_set"]["batch_size"]) for task in tasks] == [
        ("short/base/000", 1000, 32), ("short/base/000", 1000, 64),
        ("short/base/000", 2000, 32), ("short/base/000", 2000, 64),
        ("short/base/001", 1000, 32), ("short/base/001", 1000, 64)]
    # The checkpoint is not a varied value: it is the source.
    assert all([item["address"]["path"] for item in task.variant] == [["batch_size"]] for task in tasks)


def test_a_mission_is_asked_for_once(tmp_path):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"]["experiments"] = ["short/*"]
    manifest["jobs"]["eval"]["recipes"].append(
        {"name": "long", "from_mission": {"id": SOURCE, "experiments": ["long/*"]}})
    port = Port()
    compile_with(tmp_path, manifest, port)
    assert port.calls == [SOURCE]


def test_one_checkpoint_analysed_twice_alike_is_refused(tmp_path):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"].append(
        {"name": "again", "from_mission": {"id": SOURCE, "experiments": ["long/*"]}})
    with pytest.raises(PlanError, match="eval/test-set/002 and eval/again/000 resolve to the same config"):
        compile_with(tmp_path, manifest)


def test_another_into_address(tmp_path):
    config = copy.deepcopy(ANALYSIS)
    config["sessions"][0]["probe"] = {"weights": "unset"}
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"]["into"] = {"component": "probe", "path": "weights"}
    tasks = compile_with(tmp_path, manifest, config=config).plan.tasks
    assert [task.config["sessions"][0]["probe"]["weights"] for task in tasks] == \
        [task.source["checkpoint"] for task in tasks]


@pytest.mark.parametrize("change, message", [
    ({"experiments": ["nope/*"]}, r"experiments: 'nope/\*' matches no experiment of " + SOURCE),
    ({"experiments": ["short/base/002"]}, "no experiment of .* it chooses has a complete checkpoint"),
    ({"into": {"component": "nowhere", "path": "x"}}, "component 'nowhere' is not listed"),
])
def test_what_cannot_be_chosen_is_an_error(tmp_path, change, message):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"].update(change)
    with pytest.raises(PlanError, match=message):
        compile_with(tmp_path, manifest)


@pytest.mark.parametrize("key, entry", [
    ("vary", {"component": "trained_model", "path": "model_checkpoint_path", "values": ["a", "b"]}),
    ("overrides", {"component": "trained_model", "path": [], "value": {}}),
])
def test_into_set_by_vary_or_overrides_too_is_an_error(tmp_path, key, entry):
    if entry["path"] == []:
        entry = {"component": "trained_model", "path": "model_checkpoint_path", "value": "x"}
    with pytest.raises(PlanError, match=rf"recipes\[test-set\]\.{key}: .* is where from_mission writes"):
        compile_with(tmp_path, mission(**{key: [entry]}))


@pytest.mark.parametrize("key, entry", [
    ("overrides", {"path": "session_config.max_iterations", "value": 5}),
    ("vary", {"path": "session_config.epochs", "values": [1, 2]}),
])
def test_a_run_length_set_for_an_analysis_is_refused(tmp_path, key, entry):
    # An analysis takes no run length (it runs one pass): the value would not be used.
    with pytest.raises(PlanError, match=rf"recipes\[test-set\]\.{key}: .* is not used by a session of type 'analysis'"):
        compile_with(tmp_path, mission(**{key: [entry]}))


def test_a_training_session_cannot_take_checkpoints(tmp_path):
    config = copy.deepcopy(ANALYSIS)
    del config["sessions"][0]["session_type"]
    with pytest.raises(PlanError, match="session is a 'training' session; from_mission needs an analysis"):
        compile_with(tmp_path, mission(), config=config)


def test_problems_reading_the_source_are_named_with_the_recipe(tmp_path):
    port = Port(problems=[f"no receipt for {SOURCE} on this machine"])
    with pytest.raises(PlanError, match=rf"recipes\[test-set\]\.from_mission: no receipt for {SOURCE}"):
        compile_with(tmp_path, mission(), port)


def test_without_a_port_from_mission_is_refused_not_ignored(tmp_path):
    root = make_repo(tmp_path, manifest=mission(),
                     extra_files={"configs/analysis.yaml": yaml.safe_dump(ANALYSIS)})
    with pytest.raises(PlanError, match="cannot list another mission's checkpoints"):
        compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                     profile=parse_profiles(PROFILE, None, "profiles.yaml"),
                     facts=FakeFacts(root), clock=CLOCK)


@pytest.mark.parametrize("change, message", [
    ({"id": "arch"}, r"from_mission.id must be a launch's ID"),
    ({"id": None}, r"from_mission.id is required"),
    ({"checkpoint": "best"}, r"from_mission.checkpoint must be one of latest, all"),
    ({"experiments": "short/*"}, r"from_mission.experiments must be a list"),
    ({"experiments": ["a", "a"]}, r"from_mission.experiments names an experiment or glob twice"),
    ({"into": {"component": "x", "key": "y"}}, r"from_mission.into: unknown field\(s\) key"),
    ({"colour": "red"}, r"from_mission: unknown field 'colour'"),
])
def test_from_mission_is_read_strictly(change, message):
    manifest = mission()
    origin = manifest["jobs"]["eval"]["recipes"][0]["from_mission"]
    origin.update(change)
    if origin.get("id") is None:
        del origin["id"]
    with pytest.raises(PlanError, match=message):
        parse_mission_file(manifest, "m.yaml")


def test_from_mission_defaults():
    (job,) = parse_mission_file(mission(), "m.yaml").groups
    origin = job.experiments[0].from_mission
    assert origin.as_json() == {"id": SOURCE, "experiments": [], "checkpoint": "latest",
                                "into": {"component": "trained_model", "path": "model_checkpoint_path"}}


def test_a_mission_without_from_mission_never_asks_and_names_no_source(tmp_path):
    from tests.hpc.batch_repo import compile_repo

    compiled = compile_repo(make_repo(tmp_path))
    plan = json.loads(plan_files(compiled.plan, compiled.manifest.raw)["plan.json"])
    assert all("source" not in task for task in plan["tasks"])
    port = Port()
    root = make_repo(tmp_path / "again")
    compile_plan(manifest_path="batch.yaml", repository=GitRepository(root),
                 profile=parse_profiles(PROFILE, None, "profiles.yaml"), facts=FakeFacts(root),
                 clock=CLOCK, checkpoint_facts=port)
    assert port.calls == []


# The real port: the source's receipt, its host, its checkpoints -------------------------------

from tests.hpc.test_end_to_end import COMPONENTS, environment, session  # noqa: E402,F401 (fixture)
from tests.launcher.test_host_end_to_end import here, launch, record, wait_for  # noqa: E402,F401


def trained_and_analysis_repo(tmp_path):
    """One repository: a training mission (two seeds, checkpoints at 2 and
    4) and an analysis mission over its checkpoints."""
    training = session(max_iterations=4)
    training["checkpointer"] = {"checkpoint_every": 2}
    analysis = {"session_type": "analysis",
                "session_config": {"rng_seed": 0, "sessions_dir": "./runs", "max_iterations": 1,
                                   "device": "cpu", "components_package": "my_project.components",
                                   "show_execution_graph": False},
                "trained_model": {"model_checkpoint_path": "unset"}}
    train_mission = {
        "format_version": 1, "name": "train",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "base": {"config_file": "configs/train.yaml",
                 "engine_options": ["--process_timeout_on_join", "30"]},
        "jobs": {"cpu": {"per_experiment": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"},
                         "max_parallel_experiments": 2,
                         "recipes": [{"name": "seeds", "vary": [
                             {"path": "session_config.rng_seed", "values": [1, 2]}]}]}},
    }
    return make_repo(tmp_path, manifest=train_mission, config={"sessions": [training]},
                     requirements=None, extra_files={
                         "my_project/components.py": COMPONENTS.read_text(),
                         "configs/analysis.yaml": yaml.safe_dump({"sessions": [analysis]})})


def analysis_mission(source_id, **origin):
    return {
        "format_version": 1, "name": "eval",
        "code": {"framework_from": "installed", "python_paths": ["."]},
        "base": {"config_file": "configs/analysis.yaml",
                 "engine_options": ["--process_timeout_on_join", "30"]},
        "jobs": {"eval": {"per_experiment": {"walltime": "00:30:00", "cpus": 2, "memory": "4G"},
                          "recipes": [{"name": "test", "from_mission": {"id": source_id, **origin}}]}},
    }


def commit(root, relative, data):
    import subprocess

    (root / relative).parent.mkdir(parents=True, exist_ok=True)
    (root / relative).write_text(yaml.safe_dump(data))
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", relative],
                   cwd=root, check=True)


def test_an_analysis_mission_runs_over_a_trained_missions_checkpoints(tmp_path, here, capsys):
    from naavik.cli import main as naavik_cli

    root = trained_and_analysis_repo(tmp_path)
    train_dir, train_receipt = launch(root, here, capsys)
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all(record(train_dir, name) for name in names), "the training records")
    assert all(record(train_dir, name)["exit_status"] == 0 for name in names)

    commit(root, "missions/eval.yaml", analysis_mission(train_receipt["batch_id"]))
    # validate lists the checkpoints, and says it did.
    assert naavik_cli(["validate", str(root / "missions/eval.yaml"), "--targets", str(here)]) == 0
    out = capsys.readouterr().out
    assert f"note: listed the checkpoints of {train_receipt['batch_id']} on host 'cluster' (read-only)" in out
    assert "ok: 2 experiment(s) in 1 job(s)" in out
    assert "not data sources" not in out              # a checkpoint path is not data to copy

    assert naavik_cli(["launch", str(root / "missions/eval.yaml"), "--targets", str(here), "--yes"]) == 0
    eval_dir = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])
    plan = json.loads((eval_dir / "plan.json").read_text())
    sources = [task["source"] for task in plan["tasks"]]
    assert [(s["experiment"], s["iteration"]) for s in sources] == [("cpu/seeds/000", 4), ("cpu/seeds/001", 4)]
    for task, source in zip(plan["tasks"], sources):
        wait_for(lambda: record(eval_dir, task["name"]), f"{task['name']}'s record")
        done = record(eval_dir, task["name"])
        assert done["exit_status"] == 0, done.get("error")
        kept = {key: value for key, value in done["source"].items() if key != "training_config"}
        assert kept == source                     # the record names what it analysed
        # and keeps the config its checkpoint was trained with: its seed too, whether or not it was varied
        trained = yaml.safe_load((train_dir / "tasks" / source["experiment"] / "config.yaml").read_text())
        assert done["source"]["training_config"]["session_config"]["rng_seed"] == \
            trained["sessions"][0]["session_config"]["rng_seed"]
        config = yaml.safe_load((eval_dir / "tasks" / task["name"] / "config.yaml").read_text())
        assert config["sessions"][0]["trained_model"]["model_checkpoint_path"] == source["checkpoint"]
        assert source["checkpoint"].startswith(str(train_dir))


def test_a_mission_analysing_another_is_listed_as_its_analysis(tmp_path, here, capsys):
    from naavik.cli import main as naavik_cli

    root = trained_and_analysis_repo(tmp_path)
    train_dir, train_receipt = launch(root, here, capsys)
    names = ["cpu/seeds/000", "cpu/seeds/001"]
    wait_for(lambda: all(record(train_dir, name) for name in names), "the training records")
    commit(root, "missions/eval.yaml", analysis_mission(train_receipt["batch_id"]))
    assert naavik_cli(["launch", str(root / "missions/eval.yaml"), "--targets", str(here), "--yes"]) == 0
    eval_dir = Path(capsys.readouterr().out.split("submitted: ")[1].splitlines()[0])

    assert naavik_cli(["missions", "--json", "--analysing", train_receipt["batch_id"]]) == 0
    analyses = json.loads(capsys.readouterr().out)
    assert naavik_cli(["missions", "--json"]) == 0
    every = {entry["batch_id"]: entry for entry in json.loads(capsys.readouterr().out)}

    assert [entry["batch_id"] for entry in analyses] == [eval_dir.name]
    assert analyses[0]["source_missions"] == [train_receipt["batch_id"]]
    assert "source_missions" not in every[train_receipt["batch_id"]]       # a training mission analyses none
    assert train_receipt["source_missions"] == []


def test_all_checkpoints_and_an_unmatched_glob(tmp_path, here, capsys):
    from naavik.cli import main as naavik_cli

    root = trained_and_analysis_repo(tmp_path)
    train_dir, train_receipt = launch(root, here, capsys)
    wait_for(lambda: all(record(train_dir, f"cpu/seeds/00{i}") for i in (0, 1)), "the training records")
    commit(root, "missions/eval.yaml",
           analysis_mission(train_receipt["batch_id"], checkpoint="all", experiments=["cpu/seeds/000"]))
    assert naavik_cli(["validate", str(root / "missions/eval.yaml"), "--targets", str(here)]) == 0
    assert "ok: 2 experiment(s)" in capsys.readouterr().out          # iterations 2 and 4
    commit(root, "missions/eval.yaml", analysis_mission(train_receipt["batch_id"], experiments=["gpu/*"]))
    assert naavik_cli(["validate", str(root / "missions/eval.yaml"), "--targets", str(here)]) == 2
    assert "'gpu/*' matches no experiment" in capsys.readouterr().err


def test_a_source_without_a_receipt_here_is_named(tmp_path, here, capsys):
    from naavik.cli import main as naavik_cli

    root = trained_and_analysis_repo(tmp_path)
    commit(root, "missions/eval.yaml", analysis_mission(SOURCE))
    assert naavik_cli(["validate", str(root / "missions/eval.yaml"), "--targets", str(here)]) == 2
    err = capsys.readouterr().err
    assert f"recipes[test].from_mission: no receipt for {SOURCE} on this machine" in err


# Where the source is read from -----------------------------------------------------------------


def hosts_profile(name):
    from tests.launcher.test_hosts_file import CURRENT as HOSTS

    data = copy.deepcopy(HOSTS)
    data["hosts"]["gpubox"] = dict(copy.deepcopy(HOSTS["hosts"]["cluster"]), connection={"ssh": "gpubox"})
    data["hosts"]["here"] = {
        "connection": "local", "scheduler": {"kind": "builtin"},
        "directories": {"missions": "/m", "python_environments": "/e", "datasets": "/d"},
        "python_environment": {"use_existing": "/opt/env"}}
    return parse_profiles(data, name, "hosts.yaml")


def write_receipt(directory, **changes):
    receipt = {"batch_id": SOURCE, "batch_dir": f"/scratch/me/batches/{SOURCE}", "status": "submitted",
               "staged": True, "nodes": {}, "profile": "cluster", "created": "2026-11-18T09:00:00+00:00",
               "task_count": 1, "ssh_host": "cluster", **changes}
    receipt = {key: value for key, value in receipt.items() if value is not None}
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{SOURCE}.json").write_text(json.dumps(receipt))
    return directory


def read(tmp_path, host, **kwargs):
    from naavik.launcher.services.source_mission import read_source_mission

    return read_source_mission(SOURCE, hosts_profile(host), **kwargs)


def test_a_fetched_copy_is_read_for_a_mission_on_this_machine(tmp_path, fake_cluster, monkeypatch):
    monkeypatch.setenv("FAKE_SSH_DOWN", "1")        # the training's host is not reached: its copy here is all there is
    copy_dir = tmp_path / "hpc-results" / SOURCE
    (copy_dir / "groups" / "short").mkdir(parents=True)
    (copy_dir / "groups" / "short" / "tasks.tsv").write_text(
        "index\ttask\n0\tshort/base/000\n1\tshort/base/001\n")
    checkpoint_dir = copy_dir / "tasks/short/base/000/sessions/session_1/checkpoints/iteration_7"
    checkpoint_dir.mkdir(parents=True)
    (checkpoint_dir / "manifest.json").write_text(json.dumps({"iteration": 7}))
    lr = lambda value: [{"address": {"component": "optimizer", "path": ["optimizer", "kwargs", "lr"]},  # noqa: E731
                         "value": value}]
    (copy_dir / "plan.json").write_text(json.dumps({"tasks": [
        {"name": "short/base/000", "variant": lr(0.001)}, {"name": "short/base/001", "variant": lr(0.01)}]}))
    found = read(tmp_path, "here", receipts_dir=write_receipt(tmp_path / "receipts"),
                 fetched=str(tmp_path / "hpc-results"))
    assert found.problems == []
    assert found.experiments == {"short/base/000": (SourceCheckpoint(str(checkpoint_dir), 7),),
                                 "short/base/001": ()}
    assert found.variants == {"short/base/000": tuple(lr(0.001)), "short/base/001": tuple(lr(0.01))}
    assert found.where == f"from its fetched copy {copy_dir}"


@pytest.mark.parametrize("host, changes, message", [
    # Another host's checkpoints are copied, and listed on that host for this
    # machine too when it has no fetched copy (test_checkpoint_copies.py:
    # test_a_training_elsewhere_without_a_fetched_copy_is_listed_on_its_host);
    # those of another machine's own missions cannot be reached from here.
    ("gpubox", {"ssh_host": None, "target": {"transport": "local", "host": "labbox"}},
     rf"{SOURCE} ran on the machine labbox itself \(connection: local there\), which this machine cannot "
     "reach; launch the analysis from labbox"),
    ("cluster", {"staged": None, "status": "failed"}, rf"{SOURCE} never reached its host \(failed\)"),
    ("cluster", {"ssh_host": None}, "does not record its host"),
])
def test_where_a_source_cannot_be_read_is_said(tmp_path, host, changes, message):
    found = read(tmp_path, host, receipts_dir=write_receipt(tmp_path / "receipts", **changes),
                 fetched=str(tmp_path / "hpc-results"))
    assert found.experiments == {} and len(found.problems) == 1
    assert __import__("re").search(message, found.problems[0]), found.problems[0]


def test_a_damaged_receipt_is_a_problem_not_a_crash(tmp_path):
    directory = tmp_path / "receipts"
    directory.mkdir()
    (directory / f"{SOURCE}.json").write_text("{not json")
    found = read(tmp_path, "cluster", receipts_dir=directory)
    assert "cannot be read" in found.problems[0]


def test_a_source_whose_directory_is_gone_is_named(tmp_path):
    import socket

    receipts = write_receipt(tmp_path / "receipts", ssh_host=None, batch_dir=str(tmp_path / "gone"),
                             target={"transport": "local", "host": socket.gethostname()})
    found = read(tmp_path, "here", receipts_dir=receipts)
    assert found.problems and "mission directory" in found.problems[0] and "not found" in found.problems[0]


def hand_made_mission(directory, plan=True):
    """A mission directory as a launch leaves it: an experiment table, a
    plan, and one complete checkpoint."""
    (directory / "groups" / "cpu").mkdir(parents=True)
    (directory / "groups" / "cpu" / "tasks.tsv").write_text("index\ttask\n0\tcpu/seeds/000\n")
    checkpoint_dir = directory / "tasks/cpu/seeds/000/sessions/session_1/checkpoints/iteration_4"
    checkpoint_dir.mkdir(parents=True)
    (checkpoint_dir / "manifest.json").write_text(json.dumps({"iteration": 4}))
    if plan:
        (directory / "plan.json").write_text(json.dumps({"tasks": [{"name": "cpu/seeds/000", "variant": [
            {"address": {"path": ["session_config", "rng_seed"]}, "value": 41}]}]}))
    return checkpoint_dir


def local_receipt(tmp_path, mission_dir):
    import socket

    return write_receipt(tmp_path / "receipts", ssh_host=None, batch_dir=str(mission_dir),
                         target={"transport": "local", "host": socket.gethostname()})


def test_the_same_host_gives_each_experiments_checkpoints_and_varied_values(tmp_path):
    mission_dir = tmp_path / "missions" / SOURCE
    checkpoint_dir = hand_made_mission(mission_dir)
    found = read(tmp_path, "here", receipts_dir=local_receipt(tmp_path, mission_dir))
    assert found.problems == [] and found.where == "on host 'here' (read-only)"
    assert found.experiments == {"cpu/seeds/000": (SourceCheckpoint(str(checkpoint_dir), 4),)}
    assert found.variants == {"cpu/seeds/000": (
        {"address": {"path": ["session_config", "rng_seed"]}, "value": 41},)}


def test_a_source_without_its_plan_is_named(tmp_path):
    mission_dir = tmp_path / "missions" / SOURCE
    hand_made_mission(mission_dir, plan=False)
    found = read(tmp_path, "here", receipts_dir=local_receipt(tmp_path, mission_dir))
    assert found.problems == [f"the plan of {SOURCE} ({mission_dir}/plan.json) cannot be read: "
                              f"cat: {mission_dir}/plan.json: No such file or directory"]


def test_each_experiment_carries_its_sources_varied_values(tmp_path):
    class WithVariants(Port):
        def __call__(self, mission_id):
            found = super().__call__(mission_id)
            found.variants = {name: ({"address": {"path": ["session_config", "rng_seed"]},
                                      "value": number},)
                              for number, name in enumerate(found.experiments)}
            return found

    tasks = compile_with(tmp_path, mission(), WithVariants()).plan.tasks
    assert [task.source["variant"][0]["value"] for task in tasks] == [0, 1, 3]


# Particular checkpoints: `checkpoint: [iterations]` ----------------------------------------------


def test_listed_iterations_take_exactly_those_checkpoints(tmp_path):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"].update(
        experiments=["short/base/000"], checkpoint=[2000, 1000])
    tasks = compile_with(tmp_path, manifest).plan.tasks
    assert [(task.source["experiment"], task.source["iteration"]) for task in tasks] == [
        ("short/base/000", 1000), ("short/base/000", 2000)]
    (job,) = parse_mission_file(manifest, "m.yaml").groups
    assert job.experiments[0].from_mission.as_json()["checkpoint"] == [1000, 2000]


def test_an_iteration_an_experiment_lacks_is_a_problem_at_the_recipe_not_left_out(tmp_path):
    from naavik.launcher.errors import Item, ProblemKind

    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"].update(experiments=["short/*"], checkpoint=[1000])
    with pytest.raises(PlanError) as refused:
        compile_with(tmp_path, manifest)
    (problem,) = [item for item in refused.value.located if "checkpoint" in item.message]
    assert "short/base/002 of " in problem.message and "no complete checkpoint at iteration 1000" in problem.message
    assert "(it has: none)" in problem.message
    assert problem.kind is ProblemKind.MISSING_REFERENCE
    assert problem.location.path == ("jobs", "eval", "recipes", Item(0, "test-set"), "from_mission", "checkpoint")
    assert not any("it chooses has a complete" in item.message for item in refused.value.located)


@pytest.mark.parametrize("checkpoint, message", [
    ([], "must be latest, all, or a non-empty list of iterations"),
    ([1000, "2000"], "must be latest, all, or a non-empty list of iterations"),
    ([1000, True], "must be latest, all, or a non-empty list of iterations"),
    ([-1], "must be latest, all, or a non-empty list of iterations"),
    ([1000, 1000], "names an iteration twice"),
])
def test_listed_iterations_are_read_strictly(checkpoint, message):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"]["checkpoint"] = checkpoint
    with pytest.raises(PlanError, match=rf"from_mission.checkpoint {message}"):
        parse_mission_file(manifest, "m.yaml")


def test_the_checkpoints_of_a_mission_it_runs_after_are_chosen_when_each_task_starts(tmp_path):
    manifest = dict(mission(), after=[SOURCE])
    found = SourceMission({name: () for name in FOUND}, [], "on cluster", {}, f"/m/{SOURCE}")
    tasks = compile_with(tmp_path, manifest, lambda mission_id: found).plan.tasks
    assert [task.source["experiment"] for task in tasks] == list(FOUND)
    assert all(task.source["checkpoint"] is None and task.source["chosen_at_start"] == {"mission_dir": f"/m/{SOURCE}"}
               for task in tasks)


# A rule: `checkpoint: {multiple_of, at_least, at_most, latest}` ---------------------------------


def rule_tasks(tmp_path, rule, **origin):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"].update(checkpoint=rule, **origin)
    compiled = compile_with(tmp_path, manifest)
    return [(task.source["experiment"], task.source["iteration"]) for task in compiled.plan.tasks], compiled.plan.notes


def test_a_rule_takes_each_experiments_checkpoints_it_matches(tmp_path):
    tasks, notes = rule_tasks(tmp_path, {"multiple_of": 2000})
    assert tasks == [("short/base/000", 2000)]
    assert any("short/base/001, short/base/002, long/full/000 of " in note
               and "has no complete checkpoint the rule matches; left out" in note for note in notes)


def test_a_rules_range_and_latest_keep_each_experiments_newest_within_it(tmp_path):
    tasks, _ = rule_tasks(tmp_path / "a", {"at_most": 4000, "latest": 1})
    assert tasks == [("short/base/000", 2000), ("short/base/001", 1000)]
    tasks, _ = rule_tasks(tmp_path / "b", {"at_least": 1000}, experiments=["short/*"])
    assert tasks == [("short/base/000", 1000), ("short/base/000", 2000), ("short/base/001", 1000)]


def test_a_rule_matching_no_checkpoint_of_any_experiment_is_a_problem(tmp_path):
    with pytest.raises(PlanError, match="has a complete checkpoint the rule matches, so it makes no experiment"):
        rule_tasks(tmp_path, {"at_least": 9000})


def test_a_rule_is_kept_as_written_in_the_mission_file():
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"]["checkpoint"] = {"latest": 2, "multiple_of": 500}
    (job,) = parse_mission_file(manifest, "m.yaml").groups
    assert job.experiments[0].from_mission.as_json()["checkpoint"] == {"multiple_of": 500, "latest": 2}


@pytest.mark.parametrize("rule, message", [
    ({}, r"from_mission.checkpoint as a rule gives one of multiple_of, at_least, at_most, latest at least"),
    ({"multiple_of": None}, r"from_mission.checkpoint as a rule gives one of multiple_of"),
    ({"multiple_of": 0}, r"from_mission.checkpoint.multiple_of must be an integer >= 1; got 0"),
    ({"latest": True}, r"from_mission.checkpoint.latest must be an integer >= 1; got True"),
    ({"at_least": -1}, r"from_mission.checkpoint.at_least must be an integer >= 0; got -1"),
    ({"at_most": 1.5}, r"from_mission.checkpoint.at_most must be an integer >= 0; got 1.5"),
    ({"at_least": 5, "at_most": 1}, r"from_mission.checkpoint: at_least 5 is more than at_most 1"),
    ({"every": 5}, r"from_mission.checkpoint: unknown field 'every'"),
])
def test_a_rule_is_read_strictly(rule, message):
    manifest = mission()
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"]["checkpoint"] = rule
    with pytest.raises(PlanError, match=message):
        parse_mission_file(manifest, "m.yaml")


def test_a_rule_over_a_mission_it_runs_after_is_refused(tmp_path):
    from naavik.launcher.errors import ProblemKind

    manifest = dict(mission(), after=[SOURCE])
    manifest["jobs"]["eval"]["recipes"][0]["from_mission"]["checkpoint"] = {"multiple_of": 1000}
    found = SourceMission({name: () for name in FOUND}, [], "on cluster", {}, f"/m/{SOURCE}")
    with pytest.raises(PlanError) as refused:
        compile_with(tmp_path, manifest, lambda mission_id: found)
    (problem,) = [item for item in refused.value.located if "rule" in item.message]
    assert "runs after" in problem.message and problem.kind is ProblemKind.CONFLICT
    assert problem.location.path[-2:] == ("from_mission", "checkpoint")
