"""A real builtin scheduler hands a compute environment to login preparation."""

import copy
import json
import sys
from dataclasses import replace
from pathlib import Path
from textwrap import dedent

import pytest
import yaml

from naavik.launcher.actions.cancellation import Cancellation, OperationCancelled
from naavik.launcher.config.schema import PROJECT_FILE, parse_profiles
from naavik.launcher.ports.local import LocalExecutor, LocalFilesystem, LocalSourceStager
from naavik.launcher.remote.lease import MARKER_SUFFIX, write_marker
from naavik.launcher.remote.runtime import interpreter_identity
from naavik.launcher.scheduler import get_scheduler
from naavik.launcher.scheduler.host_submitter import HostSubmitter
from naavik.launcher.services.login_step import LoginSubmitter
from naavik.launcher.services.status import fetch_batches, task_rows
from naavik.launcher.services.submit import submit
from tests.hpc.batch_repo import TRAINING_CONFIG, compile_repo, make_repo
from tests.hpc.services.test_artifact_services import prepare_batch, run as submit_with_fakes
from tests.hpc.fakes import FakeSubmitter
from tests.hpc.test_end_to_end import environment  # noqa: F401
from tests.launcher.test_host_runner import wait_final, wait_for


@pytest.fixture
def launch(tmp_path, monkeypatch, environment):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    executor, filesystem = LocalExecutor(), LocalFilesystem()
    scheduler = HostSubmitter(executor)
    gate = tmp_path / "finish-build"
    dataset = tmp_path / "prepared"
    ran = tmp_path / "experiment-ran"
    receipt = None

    def run(*, fail_build=False, warm=False):
        project = {
            "dataset_preparations": {"build_data": {
                "command": [
                    "python", "-c",
                    "from pathlib import Path; import sys; out = Path(sys.argv[1]); "
                    "out.mkdir(); (out / 'payload').write_text(sys.executable)", "{path}",
                ],
                "content_version": "1",
            }},
        }
        manifest = {
            "format_version": 1, "name": "cold-environment", "project_file": PROJECT_FILE,
            "code": {"framework_from": "installed", "python_paths": ["."]},
            "python_packages": {"requirements_file": "requirements/hpc.txt",
                                "python_version": f"{sys.version_info.major}.{sys.version_info.minor}"},
            "base": {"config_file": "configs/train.yaml"},
            "jobs": {"cpu": {"per_experiment": {"walltime": "01:00:00", "cpus": 1, "memory": "2G"},
                             "recipes": [{"name": "one"}]}},
        }
        config = copy.deepcopy(TRAINING_CONFIG)
        config["sessions"][0]["flowers102"]["root"] = "${dataset:examples}"
        repository = make_repo(tmp_path, manifest=manifest, config=config, extra_files={
            PROJECT_FILE: yaml.safe_dump(project), "my_project/components.py": "",
        })
        host_file = {"hosts": {"cluster": {
            "connection": "local", "missions_directory": str(tmp_path / "remote" / "missions"),
            "scheduler": {"builtin": {}},
            "python_environment": {"venv": {
                "directory": str(tmp_path / "envs"),
                "base_python": {"on_host": {"interpreter": sys.executable, "identity": interpreter_identity()}},
            }},
            "datasets": {"examples": {"prepare_on_host": {
                "root": str(dataset), "recipe": "build_data", "runs_on": "login_node",
            }}},
            "shell_commands_before": {"data_preparation": [
                'test -x "$(command -v python)"',
                *([] if warm else ['test -f "$NAAVIK_TEST_SETUP_RECORD"']),
            ]},
        }}, "default_host": "cluster"}
        compiled = compile_repo(repository, profile_data=host_file)
        plan = compiled.plan
        batch = Path(plan.batch_dir)
        setup_record = batch / "nodes/setup/record.json"
        monkeypatch.setenv("NAAVIK_TEST_SETUP_RECORD", str(setup_record))
        profile = parse_profiles(host_file, "cluster", "hosts.yaml")
        dialect = get_scheduler(plan.scheduler).dialect(profile.scheduler_settings)
        # Keep the real job scripts and scheduler. Substitute a gated offline
        # environment build and a tiny experiment that checks the prepared data.
        build = dedent("""
            import json
            import sys
            import time
            from pathlib import Path

            gate, env, source, marker, record = map(Path, sys.argv[1:6])
            while not gate.exists():
                time.sleep(0.1)
            if sys.argv[7] == "fail":
                record.write_text(json.dumps({"status": "failed", "error": "simulated build failure"}))
                sys.exit(1)
            env.parent.mkdir(parents=True, exist_ok=True)
            env.symlink_to(source, target_is_directory=True)
            marker.write_text(sys.argv[6])
            record.write_text(json.dumps({"status": "built"}))
        """)
        location = plan.environment["location"]
        if warm:
            Path(location).parent.mkdir(parents=True)
            Path(location).symlink_to(environment, target_is_directory=True)
            write_marker(filesystem, location, plan.environment["key"])
        setup = plan.node("setup")
        setup = replace(setup, script=dialect.render(
            setup, plan.batch_id, plan.batch_dir, [
                sys.executable, "-c", build, str(gate), location, str(environment),
                location + MARKER_SUFFIX, str(setup_record),
                json.dumps({"key": plan.environment["key"]}), "fail" if fail_build else "success",
            ], None))
        group = plan.node("group-cpu")
        group = replace(group, script=dialect.render(
            group, plan.batch_id, plan.batch_dir,
            [sys.executable, "-c", "from pathlib import Path; import sys; "
             "assert Path(sys.argv[1]).is_file(); Path(sys.argv[2]).touch()", str(dataset / "payload"), str(ran)],
            None))
        plan = replace(plan, nodes=(setup, plan.node("prepare-examples-0"), group))
        nonlocal receipt
        receipt = submit(plan, compiled.manifest.raw, stager=LocalSourceStager(repository),
                         filesystem=filesystem, executor=executor, submitter=scheduler,
                         receipts_dir=str(tmp_path / "receipts"))
        return plan, receipt

    yield run, gate, dataset, ran
    if receipt is not None:
        batch = receipt.data["batch_dir"]
        login = LoginSubmitter(batch, "host", executor, filesystem)
        for _, ref in reversed(receipt.submitted_jobs()):
            if ref.startswith("login:"):
                login.cancel(ref)
            elif ref in get_scheduler("host").job_states(executor)([ref]):
                scheduler.cancel(ref)


def step_row(plan, receipt):
    files = fetch_batches(LocalExecutor(), [plan.batch_dir])[plan.batch_dir]
    return next(row for row in task_rows(receipt.data, files, {}) if row.name == "prepare-examples-0")


def test_a_login_recipe_and_its_experiment_run_after_the_compute_build(launch):
    run, gate, dataset, ran = launch
    plan, receipt = run()
    assert receipt.status == "submitted"
    assert not Path(plan.environment["interpreter"]).exists()
    wait_for(lambda: step_row(plan, receipt).waiting_for == "dependency", "the dependency wait")
    assert "setup (job " in step_row(plan, receipt).detail
    assert not dataset.exists() and not ran.exists()
    gate.touch()
    job = wait_final(receipt.node("group-cpu")["job_ref"])
    assert job["elements"] == {"0": "completed"}, job
    assert ran.exists() and (dataset / "payload").read_text() == plan.environment["interpreter"]
    wait_for(lambda: step_row(plan, receipt).state == "done", "the preparation to finish")


def test_a_ready_environment_lets_the_login_recipe_start_without_a_build(launch):
    run, _, dataset, ran = launch
    plan, receipt = run(warm=True)
    assert receipt.node("setup")["status"] == "already ready"
    job = wait_final(receipt.node("group-cpu")["job_ref"])
    assert job["elements"] == {"0": "completed"}, job
    assert ran.exists() and (dataset / "payload").read_text() == plan.environment["interpreter"]


@pytest.mark.parametrize("stop", ["build_failure", "cancel_build", "cancel_preparation"])
def test_a_blocked_login_recipe_cancels_its_held_experiment(launch, stop):
    run, gate, dataset, ran = launch
    plan, receipt = run(fail_build=stop == "build_failure")
    wait_for(lambda: step_row(plan, receipt).waiting_for == "dependency", "the dependency wait")
    if stop == "build_failure":
        gate.touch()
        expected = "simulated build failure"
    elif stop == "cancel_build":
        assert HostSubmitter(LocalExecutor()).cancel(receipt.node("setup")["job_ref"]).ok
        expected = "ended without a setup record"
    else:
        login = LoginSubmitter(plan.batch_dir, plan.scheduler, LocalExecutor(), LocalFilesystem())
        assert login.cancel(receipt.node("prepare-examples-0")["job_ref"]).ok
        expected = "cancelled"
    job = wait_final(receipt.node("group-cpu")["job_ref"])
    assert job["elements"] == {"0": "cancelled"}, job
    state = "cancelled" if stop == "cancel_preparation" else "failed"
    wait_for(lambda: step_row(plan, receipt).state == state, "the preparation to stop")
    assert expected in step_row(plan, receipt).detail
    assert not dataset.exists() and not ran.exists()


def test_cancelling_handover_stops_the_submitted_build_and_held_experiments(tmp_path):
    compiled = prepare_batch(tmp_path, prepare_location="login")
    cancellation = Cancellation()
    scheduler = FakeSubmitter()

    def progress(message):
        if message.startswith("submitted group-probes"):
            cancellation.cancel()

    with pytest.raises(OperationCancelled, match="cancelled before submitting prepare-inat-0") as error:
        submit_with_fakes(compiled, tmp_path, submitter=scheduler, cancellation=cancellation, progress=progress)
    assert scheduler.cancelled == ["1001", "1000"]
    assert error.value.receipt.status == "failed"
    assert not Path(compiled.plan.batch_dir, "nodes/prepare-inat-0/login").exists()
