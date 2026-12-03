"""What a session is launched with where nothing is chosen."""

import subprocess

import pytest

from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.missions import session_launch_defaults
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.errors import HpcError

HOST = """\
  {name}:
    connection: local
    scheduler: {{kind: builtin, gpus: 2}}
    directories: {{missions: /m, python_environments: /e, datasets: /d}}
    run_code_from: {code}
"""


@pytest.fixture
def hosts(tmp_path):
    path = tmp_path / "hosts.yaml"
    path.write_text("default_host: a\nhosts:\n" + HOST.format(name="a", code="commit") + HOST.format(name="b", code="working_tree"))
    return path


@pytest.fixture
def session(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "session.yaml").write_text("session_config: {}\n")
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root / "session.yaml"


def defaults(session, hosts, host=None):
    return session_launch_defaults(session, HostSelection(hosts, host), RecordingReporter())


def test_without_project_defaults_the_default_host_and_no_limits(session, hosts):
    found = defaults(session, hosts)
    assert (found.host, found.host_from, found.code_from, found.scheduler) == ("a", "hosts_file", "commit", "host")
    assert (found.gpus, found.walltime, found.cpus, found.memory) == (None, None, None, None)
    assert found.gpu_pool == "2" and found.refused is None


def test_the_projects_defaults_and_the_chosen_hosts_code(session, hosts):
    (session.parent / "naavik-project.yaml").write_text(
        "quick_run_defaults: {host: b, per_experiment: {gpus: 1, walltime: '02:00:00', cpus: 4, memory: 8G}}\n")
    found = defaults(session, hosts)
    assert (found.host, found.host_from, found.code_from) == ("b", "project", "working_tree")
    assert (found.gpus, found.walltime, found.cpus, found.memory) == (1, "02:00:00", 4, "8G")
    chosen = defaults(session, hosts, "a")
    assert (chosen.host, chosen.host_from, chosen.code_from, chosen.gpus) == ("a", "chosen", "commit", 1)


def test_defaults_that_cannot_be_known_say_why(session, hosts):
    with pytest.raises(HpcError, match="nowhere"):
        defaults(session, hosts, "nowhere")
    (session.parent / "naavik-project.yaml").write_text("quick_run_defaults: {per_experiment: {memory: lots}}\n")
    with pytest.raises(HpcError, match="memory"):
        defaults(session, hosts)
    (session.parent / "naavik-project.yaml").unlink()
    with pytest.raises(HpcError, match="project file"):
        defaults(session, hosts)
