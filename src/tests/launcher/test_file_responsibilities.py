"""What naavik-project.yaml and hosts.yaml each say: the earlier forms mean
what they did, and a launch says what runs, where and with what."""

from __future__ import annotations

import copy
import json
import subprocess
from types import SimpleNamespace

import pytest
import yaml

from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.missions import compile_session_mission
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.compile.compiler import compile_plan
from naavik.launcher.config.schema import (
    code_source,
    declared_code,
    parse_mission_file,
    parse_profiles,
    parse_project,
)
from naavik.launcher.errors import HpcError, PlanError
from naavik.launcher.services import resume as resuming
from naavik.launcher.scheduler.host import HostDialect, HostSettings
from naavik.launcher.scheduler import get_scheduler
from tests.hpc.batch_repo import TRAINING_CONFIG, FakeFacts, compile_repo, make_repo, manifest
from tests.launcher.test_hosts_file import CURRENT, IDENTITY, same_host

BASE = {"connection": {"ssh": "cluster"}}
NOW = {**BASE, "scheduler": {"slurm": {"max_array_size": 1000, "partitions": {"gpu_jobs": "g", "cpu_jobs": "c"}}},
       "missions_directory": "/m", "datasets_directory": "/d"}
OLD = {**BASE, "scheduler": {"kind": "slurm", "max_array_size": 1000, "partitions": {"gpu_jobs": "g", "cpu_jobs": "c"}},
       "directories": {"missions": "/m", "datasets": "/d", "python_environments": "/e"}}


def host(entry):
    return parse_profiles({"hosts": {"h": copy.deepcopy(entry)}}, "h", "hosts.yaml")


# Each earlier form is its current one ---------------------------------------------------------


@pytest.mark.parametrize("old, now", [
    ({"use_existing": "/p"}, {"existing": {"path": "/p"}}),
    ({"use_existing": "/p", "activate_with_conda_run": True}, {"existing": {"path": "/p", "activate_with_conda_run": True}}),
    ({"interpreter_from": "uv"}, {"venv": {"directory": "/e", "base_python": "uv"}}),
    ({"interpreter_from": "uv", "conda_packages": ["x=1"]}, {"venv": {"directory": "/e", "base_python": "uv"}}),
    ({"site_interpreter": IDENTITY, "bootstrap_interpreter": "/py"},
     {"venv": {"directory": "/e", "base_python": {"on_host": {"interpreter": "/py", "identity": IDENTITY}}}}),
    ({"kind": "conda", "interpreter_from": "conda"}, {"conda": {"directory": "/e"}}),
    ({"kind": "conda", "interpreter_from": "conda", "bootstrap_interpreter": "/py", "activate_with_conda_run": True},
     {"conda": {"directory": "/e", "bootstrap_interpreter": "/py", "activate_with_conda_run": True}}),
    ({}, {"venv": {"directory": "/e"}}),
])
def test_an_earlier_python_environment_is_the_current_one(old, now):
    earlier = host({**OLD, "python_environment": old})
    assert same_host(earlier, host({**NOW, "python_environment": now}))
    assert earlier.renamed and not host({**NOW, "python_environment": now}).renamed


def test_what_the_environment_was_told_elsewhere_is_inside_it():
    build = {"walltime": "00:30:00", "cpus": 2, "memory": "8G"}
    earlier = host({**OLD, "python_environment": {"interpreter_from": "uv"},
                    "environment_build": {"on": "compute_node", "allocation": build},
                    "data_preparation": {"on": "login_node"},
                    "shell_commands_before": {"everything": ["a"], "environment_build": ["b"]}})
    now = host({**NOW, "data_preparation_runs_on": "login_node", "shell_commands_before": {"everything": ["a"]},
                "python_environment": {"venv": {"directory": "/e", "base_python": "uv", "build_on": {"compute_node": build},
                                                "shell_commands_before_build": ["b"]}}})
    assert same_host(earlier, now)
    # An environment in its current form takes what is still said elsewhere.
    mixed = host({**NOW, "directories": {"python_environments": "/e"}, "python_environment": {"venv": {"base_python": "uv"}},
                  "environment_build": {"on": "login_node"}})
    assert mixed.roots["envs"] == "/e" and mixed.setup_location == "login"


def test_an_earlier_allocation_without_a_limit_has_none_and_a_current_one_the_default():
    earlier = host({**OLD, "data_preparation": {"allocation": {"cpus": 2}}}).preparation_resources
    assert (earlier.walltime, earlier.cpus, earlier.memory) == (None, 2, None)
    now = host({**NOW, "data_preparation_runs_on": {"compute_node": {"cpus": 2}}}).preparation_resources
    assert (now.walltime, now.cpus, now.memory) == ("01:00:00", 2, "16G")
    assert host(NOW).preparation_resources.cpus == 4 and host({**NOW, "data_preparation_runs_on": "compute_node"}) == host(NOW)


@pytest.mark.parametrize("entry, message", [
    ({"python_environment": {"kind": "pixi"}}, "kind must be one of"),
    ({"python_environment": {"interpreter_from": "brew"}}, "interpreter_from must be one of"),
    ({"directories": []}, "directories must be a mapping"),
    ({"directories": {"missions": "/m", "datasets": "/d", "other": "/o"}}, "unknown field 'other'"),
    ({"environment_build": {"on": "login_node", "x": 1}}, "unknown field 'x'"),
    ({"environment_build": []}, "must be a mapping"),
    ({"data_preparation": {"allocation": []}}, "must be a mapping"),
    ({"data_preparation": {"on": "x"}}, "must be one of"),
    ({"python_environment": "uv"}, "exactly one of"),
    ({"python_environment": {"venv": []}}, "mapping"),
    ({"python_environment": {"use_existing": "current"}}, "connection: local"),
])
def test_a_wrong_earlier_form_is_refused(entry, message):
    with pytest.raises(PlanError, match=message):
        host({**OLD, **entry})


def test_the_environment_key_is_the_same_whichever_form(tmp_path):
    root = make_repo(tmp_path, manifest=manifest(environment={"requirements": "requirements/hpc.txt", "python": "3.12"}))

    def key(entry):
        return compile_repo(root, profile_data={"default_host": "h", "hosts": {"h": entry}}).plan.environment["key"]

    uv = key({**NOW, "python_environment": {"venv": {"directory": "/e", "base_python": "uv"}}})
    assert uv == key({**OLD, "python_environment": {"interpreter_from": "uv"}})
    conda = key({**NOW, "python_environment": {"conda": {"directory": "/e"}}})
    assert conda == key({**OLD, "python_environment": {"kind": "conda", "interpreter_from": "conda"}}) != uv


# Which code runs ------------------------------------------------------------------------------


def declared(text):
    return declared_code(parse_project(yaml.safe_load(text), "p").mission_file_keys)


def test_the_command_then_the_declaration_then_the_hosts_earlier_key_decide():
    import dataclasses

    plain, old = host(NOW), host({**NOW, "run_code_from": "working_tree", "working_tree_untracked_limit": "1K"})
    assert code_source(plain, None).mode == "commit" and code_source(plain, None).origin == "the default"
    assert code_source(old, None).mode == "snapshot" and "run_code_from" in code_source(old, None).origin
    assert code_source(old, None).limit == 1024
    assert code_source(old, declared("code_to_run: {commit: {}}")).mode == "commit"
    assert code_source(plain, declared("code_to_run: {working_tree: {untracked_limit: 2K}}")).limit == 2048
    forced = dataclasses.replace(plain, worktree="commit", code_from_command=True)
    found = code_source(forced, declared("code_to_run: {working_tree: {}}"))
    assert (found.mode, found.origin) == ("commit", "--code-from")
    assert "the commit" in found.describe()


def current_mission(**changes):
    raw = {**manifest(), **changes}
    return {key: value for key, value in raw.items() if value is not None}


def committed(root, message="change"):
    subprocess.run(["git", "add", "-A"], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message], cwd=root, check=True)


def compiled(root, code_from=None):
    import dataclasses
    from datetime import datetime, timezone

    from naavik.launcher.ports.repository import GitRepository

    profile = parse_profiles(CURRENT, None, "hosts.yaml")
    if code_from is not None:
        profile = dataclasses.replace(profile, worktree={"working_tree": "snapshot"}.get(code_from, "commit"),
                                      code_from_command=True)
    return compile_plan(manifest_path="batch.yaml", repository=GitRepository(root), profile=profile,
                        facts=FakeFacts(root), clock=datetime.now(timezone.utc))


def test_a_mission_that_declares_the_working_tree_runs_it_unless_told_otherwise(tmp_path):
    root = make_repo(tmp_path, manifest=current_mission(code_to_run={"working_tree": {}}))
    (root / "new.txt").write_text("x")
    assert compiled(root).code.mode == "snapshot" and compiled(root).plan.base_sha
    with pytest.raises(PlanError, match="--code-from working_tree"):
        compiled(root, "commit")
    (root / "new.txt").unlink()
    assert compiled(root, "commit").plan.base_sha is None


def test_a_declared_commit_gives_way_to_the_working_tree_asked_for(tmp_path):
    root = make_repo(tmp_path, manifest=current_mission(code_to_run={"commit": {"ref": "v1", "transfer": {
        "git_clone": {"url": "https://example.org/x.git"}}}}))
    (root / "new.txt").write_text("x")
    found = compiled(root, "working_tree")
    assert found.plan.base_sha and found.manifest.source_strategy == "bundle"


def test_a_declaration_changed_but_not_committed_is_never_half_used(tmp_path):
    root = make_repo(tmp_path, manifest=current_mission(code_to_run={"working_tree": {}}))
    (root / "batch.yaml").write_text(yaml.safe_dump(current_mission(code_to_run={"commit": {}})))
    with pytest.raises(PlanError, match="uncommitted"):
        compiled(root)
    committed(root)
    assert compiled(root).code.mode == "commit"
    # The other way round, the working tree (with the change) is what runs.
    (root / "batch.yaml").write_text(yaml.safe_dump(current_mission(code_to_run={"working_tree": {}})))
    assert compiled(root).code.mode == "snapshot"


def test_a_declaration_that_differs_in_an_ignored_file_is_refused(tmp_path):
    """A clean tree whose file on disk is not the commit's (assumed unchanged)."""
    root = make_repo(tmp_path, manifest=current_mission(code_to_run={"working_tree": {}}))
    subprocess.run(["git", "update-index", "--assume-unchanged", "batch.yaml"], cwd=root, check=True)
    (root / "batch.yaml").write_text(yaml.safe_dump(current_mission(code_to_run={"commit": {}})))
    with pytest.raises(PlanError, match="code_to_run is commit on disk, but working_tree in the commit"):
        compiled(root)


@pytest.mark.parametrize("raw, message", [
    ("code_to_run: commit", "must be exactly one of"), ("code_to_run: null", "must be exactly one of"),
    ("code_to_run: {commit: {transfer: rsync}}", "must be exactly one of"),
    ("code_to_run: {commit: {transfer: {git_clone: {}}}}", "url"),
    ("code_to_run: {commit: {}}\ncode_transfer: {}", "earlier form"),
])
def test_a_wrong_code_to_run_is_refused(raw, message):
    with pytest.raises(PlanError, match=message):
        parse_project(yaml.safe_load(raw), "p")


def test_a_mission_and_its_project_do_not_both_say_the_code(tmp_path):
    root = make_repo(tmp_path, manifest=current_mission(project="p.yaml", source=None, code_to_run={"commit": {}}),
                     extra_files={"p.yaml": "code_transfer: {method: git_bundle}\n"})
    with pytest.raises(PlanError, match="code_to_run"):
        compiled(root)


# What the project needs and the host offers -----------------------------------------------------


def problems_with(tmp_path, offered, **mission):
    root = make_repo(tmp_path, manifest=current_mission(**mission))
    try:
        return compile_repo(root, profile_data={"default_host": "h", "hosts": {"h": {**NOW, **offered}}}).plan.notes
    except PlanError as error:
        return error.problems


def test_conda_packages_of_the_project_go_to_a_conda_environment(tmp_path):
    packages = {"requirements_file": "requirements/hpc.txt", "python_version": "3.12", "conda_packages": ["x=1"]}
    mission = {"environment": None, "python_packages": packages}
    conda = {"python_environment": {"conda": {"directory": "/e"}}}
    root = make_repo(tmp_path / "a", manifest=current_mission(**mission))
    plan = compile_repo(root, profile_data={"default_host": "h", "hosts": {"h": {**NOW, **conda}}}).plan
    assert plan.environment["key"] == compile_repo(root, profile_data={"default_host": "h", "hosts": {"h": {
        **OLD, "python_environment": {"kind": "conda", "interpreter_from": "conda"}}}}).plan.environment["key"]
    venv = problems_with(tmp_path / "b", {"python_environment": {"venv": {"directory": "/e", "base_python": "uv"}}}, **mission)
    assert any("needs a conda environment" in text for text in venv)
    existing = problems_with(tmp_path / "c", {"python_environment": {"existing": {"path": "/p"}}}, **mission)
    assert any("conda_packages are not installed" in text.replace("\n", " ") for text in existing)
    assert any("nothing of it is installed" in text for text in existing)
    both = make_repo(tmp_path / "d", manifest=current_mission(**mission))
    with pytest.raises(PlanError, match="same setting"):
        compile_repo(both, profile_data={"default_host": "h", "hosts": {"h": {
            **OLD, "python_environment": {"kind": "conda", "interpreter_from": "conda", "conda_packages": ["x=1"]}}}})


def test_a_host_without_a_python_environment_is_read_and_launches_nothing(tmp_path):
    assert host(NOW).roots["envs"] is None
    assert any("has no python_environment" in text for text in problems_with(tmp_path, {}))


def test_what_is_missing_names_both_files(tmp_path):
    (text,) = problems_with(tmp_path, {"python_environment": {"conda": {"directory": "/e"}}}, environment=None)[:1]
    assert "hosts.yaml: hosts.h.python_environment.conda" in text and "naavik-project.yaml" in text


def test_python_packages_without_a_key_says_so():
    raw = {"format_version": 1, "name": "x", "code": {"framework_from": "installed", "python_paths": ["."]},
           "python_packages": {"python_version": "3.12"}, "base": {"config_file": "c.yaml"},
           "jobs": {"a": {"per_experiment": {}, "recipes": [{"name": "r"}]}}}
    assert "requirements_file" in parse_mission_file(raw, "m.yaml").advice[0]


# A session launched directly ------------------------------------------------------------------


def session_repo(tmp_path, session=None, project=""):
    root = make_repo(tmp_path, extra_files={
        "naavik-project.yaml": "code: {framework_from: installed, python_paths: [.]}\n"
                               "python_packages: {requirements_file: requirements/hpc.txt, python_version: '3.12'}\n" + project,
        "s.yaml": yaml.safe_dump(session or {**TRAINING_CONFIG["sessions"][0]})})
    return root / "s.yaml"


def session_hosts(tmp_path, gpus="all", **entry):
    path = tmp_path / "hosts.yaml"
    path.write_text(yaml.safe_dump({"default_host": "box", "hosts": {
        "box": {"connection": "local", "scheduler": {"builtin": {"gpus": gpus}}, "missions_directory": "/m",
                "datasets_directory": "/d", "python_environment": {"existing": {"path": "/p"}}, **entry},
        "cluster": {**NOW, "python_environment": {"existing": {"path": "/p"}}}}}))
    return path


def launched(tmp_path, pool="all", session=None, host=None, project="", code_from=None, **options):
    report = RecordingReporter()
    mission, profile = compile_session_mission(
        session_repo(tmp_path, session, project), HostSelection(session_hosts(tmp_path, pool), host, code_from),
        facts_for=FakeFacts, report=report, **options)
    return mission.plan, profile, report


def with_device(device, world_size=None):
    session = copy.deepcopy(TRAINING_CONFIG["sessions"][0])
    session.setdefault("session_config", {})["device"] = device
    if world_size is not None:
        session["components"] = [*session.get("components", []), "ddp"]
        session["ddp"] = {"backend": "nccl", "world_size": world_size}
    return session


@pytest.mark.parametrize("gpus, device, fits", [
    ("all", "cuda", True), ([0, 1], "cuda:1", True), ([0, 1], "cuda:2", False), (2, "cuda:2", False), ([], "cuda", False),
    ([], "cpu", True), (2, "cuda", True)])
def test_a_session_gets_the_hosts_whole_pool_and_no_limits(tmp_path, gpus, device, fits):
    if not fits:
        with pytest.raises(PlanError):
            launched(tmp_path, gpus, with_device(device))
        return
    plan, _, _ = launched(tmp_path, gpus, with_device(device))
    (node,) = [node for node in plan.nodes if node.kind == "task_set"]
    resources = node.resources
    assert (resources.gpus, resources.walltime, resources.cpus, resources.memory) == ("all", None, None, None)
    assert resources.min_gpus == (0 if device == "cpu" else 1 + int(device.partition(":")[2] or 0))
    assert next(n for n in plan.as_json()["nodes"] if n["id"] == node.id)["resources"]["gpus"] == "all"


def test_a_number_of_gpus_is_taken_as_asked(tmp_path):
    plan, _, _ = launched(tmp_path, "all", with_device("cuda"), gpus=1, walltime="01:00:00")
    (node,) = [node for node in plan.nodes if node.kind == "task_set"]
    assert node.resources.gpus == 1 and node.resources.walltime == "01:00:00"


def test_a_host_with_an_allocation_takes_a_mission_file_instead(tmp_path):
    with pytest.raises(HpcError, match="per_experiment: {walltime"):
        launched(tmp_path, "all", host="cluster")


def test_earlier_project_defaults_are_still_used(tmp_path):
    plan, profile, report = launched(tmp_path, "all", with_device("cpu"), project=(
        "quick_run_defaults: {host: cluster, per_experiment: {walltime: '01:00:00', gpus: 0, cpus: 2, memory: 8G}}\n"))
    (node,) = [node for node in plan.nodes if node.kind == "task_set"]
    assert profile.name == "cluster" and node.resources.cpus == 2
    assert any("quick_run_defaults" in str(event) for event in report.events)


@pytest.mark.parametrize("session, usable, refused", [
    (with_device("cuda"), 0, True), (with_device("cuda"), 1, False), (with_device("cuda:1"), 1, True),
    (with_device("cpu"), 0, False)])
def test_the_hosts_gpus_are_counted_before_anything_is_staged(tmp_path, session, usable, refused):
    plan, profile, _ = launched(tmp_path, "all", session)

    class Executor:
        def run(self, command, **_):
            if "nvidia-smi" in command[-1]:
                return SimpleNamespace(status=0, stdout="".join(f"{i}\n" for i in range(usable)), stderr="")
            return SimpleNamespace(status=0, stdout="True\n", stderr="")

    problems = get_scheduler("host").target_check(Executor(), profile.scheduler_settings, plan)
    assert bool(problems) == refused


def test_a_resumed_session_gets_the_whole_pool_again_and_one_with_a_count_keeps_it(tmp_path):
    def resumed(plan, pool):
        data = json.loads(plan.canonical())
        (node,) = [node for node in plan.nodes if node.kind == "task_set"]
        chosen = [resuming.Candidate("t", node.group, 0, "interrupted", "/ck", 1, 10)]
        attempt = resuming.build_attempt(data, {}, chosen, HostDialect(HostSettings(gpus=pool)), resuming.ResourceChanges())
        return attempt.groups[0].script

    whole = launched(tmp_path / "whole", [0, 1], with_device("cuda:1"))[0]
    script = resumed(whole, (0, 1))
    assert "gpus=all" in script and "min-gpus=2" in script
    with pytest.raises(HpcError, match=r"requests 2 GPU\(s\)"):          # the pool shrank meanwhile
        resumed(whole, (0,))
    counted = resumed(launched(tmp_path / "counted", 2, gpus=1)[0], 2)
    assert "gpus=1" in counted and "min-gpus" not in counted
