"""Resuming asks the launch's environment for its facts (slow: it imports the
project's components) only when what was found before may no longer hold."""

from __future__ import annotations

import json
import subprocess
import threading
import time

import pytest

from tests.hpc.services.test_resume import plan_json
from naavik.launcher.errors import HpcError
from naavik.launcher.ports import ExecResult
from naavik.launcher.ports.local import LocalExecutor, LocalFilesystem
from naavik.launcher.remote.lease import write_marker
from naavik.launcher.services.resume import check_cluster

FS = LocalFilesystem()


class Host(LocalExecutor):
    """This machine, where a preflight answers `facts` and is counted."""

    def __init__(self, data, capabilities=("resume", "restart")):
        self.data, self.capabilities, self.preflights = data, list(capabilities), 0
        self.started, self.go_on = threading.Event(), threading.Event()
        self.go_on.set()
        self.filesystem_hangs = False

    def facts(self):
        return {"protocol_versions": [1], "capabilities": self.capabilities, "interpreter": {},
                "components": {}, "cluster_paths": {str(self.data): self.data.exists()},
                "framework": {"file": "/env/lib/naavik/__init__.py", "distribution": "0.5.0"}}

    def run(self, argv, context=None, timeout=None):
        if "--preflight" not in argv:
            if self.filesystem_hangs and timeout is not None:
                raise subprocess.TimeoutExpired(argv, timeout)
            return super().run(argv, context, timeout)
        self.preflights += 1
        self.started.set()
        assert self.go_on.wait(30)
        return ExecResult(0, json.dumps(self.facts()) + "\n", "")


def git(directory, *argv):
    return subprocess.run(["git", "-C", str(directory), "-c", "user.name=t", "-c", "user.email=t@t", *argv],
                          check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def launch(tmp_path):
    """(its plan, its host): staged, its managed environment ready."""
    source, env, data = tmp_path / "b" / "source", tmp_path / "env", tmp_path / "data"
    for directory in (source, env, data):
        directory.mkdir(parents=True)
    (env / "python").write_text("")
    write_marker(FS, str(env), "key")
    git(source, "init", "--quiet")
    (source / "model.py").write_text("a = 1\n")
    (source / "other.py").write_text("b = 1\n")
    git(source, "add", ".")
    git(source, "commit", "--quiet", "-m", "one")
    plan = dict(plan_json(str(tmp_path / "b")), sha=git(source, "rev-parse", "HEAD"),
                environment={"managed": True, "location": str(env), "key": "key"},
                preflight={"protocol_version": 1, "cluster_paths": [str(data)],
                           "framework": {"location": "environment", "distribution": "0.5.0"}})
    return plan, Host(data)


def test_a_second_resume_uses_what_the_first_found(launch):
    plan, host = launch
    check_cluster(plan, FS, host)
    check_cluster(plan, FS, host, restart=True)
    assert host.preflights == 1


def test_the_facts_of_the_launchs_own_setup_are_enough(launch, tmp_path):
    plan, host = launch
    record = tmp_path / "b" / "nodes" / "setup" / "record.json"
    record.parent.mkdir(parents=True)
    record.write_text(json.dumps({"status": "built", "environment_key": "key", "sha": plan["sha"],
                                  "facts": host.facts()}))
    check_cluster(plan, FS, host)
    assert host.preflights == 0


def test_files_a_run_leaves_in_the_source_do_not_count_as_a_change(launch, tmp_path):
    plan, host = launch
    check_cluster(plan, FS, host)
    (tmp_path / "b" / "source" / "__pycache__").mkdir()
    (tmp_path / "b" / "source" / "__pycache__" / "model.pyc").write_text("")
    check_cluster(plan, FS, host)
    assert host.preflights == 1


@pytest.mark.parametrize("change", ["edited", "deleted", "another commit", "damaged record"])
def test_a_launch_not_as_it_was_checked_is_checked_in_full(launch, tmp_path, change):
    plan, host = launch
    check_cluster(plan, FS, host)
    source = tmp_path / "b" / "source"
    if change == "edited":
        (source / "model.py").write_text("a = 22\n")
    elif change == "deleted":
        (source / "other.py").unlink()
    elif change == "another commit":
        git(source, "commit", "--quiet", "--allow-empty", "-m", "two")
    else:
        for path in (tmp_path / "b").glob("*.json"):
            path.write_text("{")
    check_cluster(plan, FS, host)
    assert host.preflights == 2


def test_a_purged_environment_and_a_missing_data_path_are_still_refused(launch, tmp_path):
    plan, host = launch
    check_cluster(plan, FS, host)
    (tmp_path / "data").rmdir()
    with pytest.raises(HpcError, match="data path .* does not exist"):
        check_cluster(plan, FS, host)
    (tmp_path / "data").mkdir()
    (tmp_path / "env" / "python").unlink()
    with pytest.raises(HpcError, match="no longer ready"):
        check_cluster(plan, FS, host)


def test_a_source_that_cannot_be_read_in_time_is_checked_in_full(launch):
    plan, host = launch
    check_cluster(plan, FS, host)
    host.filesystem_hangs = True
    check_cluster(plan, FS, host)
    assert host.preflights == 2


def test_what_was_found_never_refuses_by_itself(launch):
    """An environment updated since may do what it could not."""
    plan, host = launch
    host.capabilities = ["resume"]
    check_cluster(plan, FS, host)
    with pytest.raises(HpcError, match="predates restarting"):
        check_cluster(plan, FS, host, restart=True)
    host.capabilities = ["resume", "restart"]
    check_cluster(plan, FS, host, restart=True)


def test_an_environment_not_managed_is_checked_once_per_resume(launch):
    plan, host = launch
    plan["environment"] = {"managed": False}
    found = check_cluster(plan, FS, host)
    check_cluster(plan, FS, host, checked=found)           # confirming it
    assert host.preflights == 1
    check_cluster(plan, FS, host)                          # another resume
    assert host.preflights == 2


@pytest.mark.parametrize("fails", [False, True])
def test_resumes_prepared_at_once_share_one_check(launch, fails):
    plan, host = launch
    if fails:
        host.capabilities = []
    host.go_on.clear()
    outcomes = []

    def prepare():
        try:
            outcomes.append(check_cluster(plan, FS, host)["capabilities"])
        except HpcError as error:
            outcomes.append(str(error))

    threads = [threading.Thread(target=prepare) for _ in range(3)]
    for thread in threads:
        thread.start()
    assert host.started.wait(30)
    time.sleep(0.5)                                        # the others reach the check
    host.go_on.set()
    for thread in threads:
        thread.join(30)
    assert len(outcomes) == 3 and host.preflights == 1
    assert all(("predates resume" in o) if fails else o == ["resume", "restart"] for o in outcomes)
