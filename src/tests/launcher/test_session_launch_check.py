"""A session checked against the GPUs launching it would give
(`actions.missions.session_launch_check`), as compiling the launch checks it."""

import subprocess

import pytest

from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.missions import session_launch_check
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.errors import HpcError

HOSTS = """\
default_host: two
hosts:
  two:
    connection: local
    scheduler: {kind: builtin, gpus: 2}
    directories: {missions: /m, python_environments: /e, datasets: /d}
  counted:
    connection: local
    scheduler: {kind: builtin}
    directories: {missions: /m, python_environments: /e, datasets: /d}
"""


@pytest.fixture
def hosts(tmp_path):
    path = tmp_path / "hosts.yaml"
    path.write_text(HOSTS)
    return path


@pytest.fixture
def session_file(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "session.yaml").write_text("session_config: {}\n")
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root / "session.yaml"


def with_ddp(world_size, backend="nccl", device="cuda"):
    return {"session_config": {"device": device}, "ddp": {"world_size": world_size, "backend": backend}}


def check(session_file, hosts, session, host=None, gpus=None):
    return session_launch_check(session_file, session, HostSelection(hosts, host), RecordingReporter(), gpus=gpus)


def test_nccl_needs_as_many_gpus_as_its_world_size_no_more_no_fewer(session_file, hosts):
    session = with_ddp(2)

    assert check(session_file, hosts, session, gpus=2).problems == ()
    for gpus in (1, 3):
        checked = check(session_file, hosts, session, gpus=gpus)
        assert checked.gpus_needed == 2
        (problem,) = checked.problems
        assert "world_size == gpus" in problem and f"gpus {gpus}" in problem


def test_with_no_gpus_chosen_the_session_gets_the_hosts_pool(session_file, hosts):
    assert check(session_file, hosts, with_ddp(2)).problems == ()
    (problem,) = check(session_file, hosts, with_ddp(4)).problems
    assert "world_size 4 is more than the 2 GPU(s)" in problem
    # A pool the host counts itself is not known before the launch: nothing is refused here.
    assert check(session_file, hosts, with_ddp(4), host="counted").problems == ()


def test_the_projects_gpus_apply_when_none_are_chosen(session_file, hosts):
    (session_file.parent / "naavik-project.yaml").write_text("quick_run_defaults: {per_experiment: {gpus: 1}}\n")

    (problem,) = check(session_file, hosts, with_ddp(2)).problems
    assert "gpus 1" in problem
    assert check(session_file, hosts, with_ddp(2), gpus=2).problems == ()


def test_gloo_is_not_tied_to_gpus_and_one_process_uses_at_most_one(session_file, hosts):
    gloo = with_ddp(4, backend="gloo", device="cpu")
    assert check(session_file, hosts, gloo, gpus=0).gpus_needed == 0
    assert check(session_file, hosts, gloo, gpus=0).problems == ()

    single = {"session_config": {"device": "cuda"}}
    assert check(session_file, hosts, single, gpus=1).problems == ()
    (problem,) = check(session_file, hosts, single, gpus=2).problems
    assert "configures no 'ddp'" in problem
    assert check(session_file, hosts, {"session_config": {"device": "cuda:1"}}, gpus=1).gpus_needed == 2


def test_a_host_or_project_that_cannot_be_read_is_refused(session_file, hosts):
    with pytest.raises(HpcError, match="nowhere"):
        check(session_file, hosts, with_ddp(2), host="nowhere")
    (session_file.parent / "naavik-project.yaml").write_text("quick_run_defaults: {per_experiment: {gpus: many}}\n")
    with pytest.raises(HpcError, match="gpus"):
        check(session_file, hosts, with_ddp(2))
