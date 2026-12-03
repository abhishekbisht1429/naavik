"""Changing the hosts file and the project file for a client: only safe
entries, everything else by hand and untouched."""

from __future__ import annotations

import os
import stat

import pytest
import yaml

from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.actions.settings import (
    PYTHON_ENVIRONMENTS,
    Change,
    NewHost,
    host_settings,
    plan_host_change,
    plan_new_host,
    plan_project_change,
    project_settings,
)
from naavik.launcher.errors import HpcError, NotFound, PlanError, ProblemKind

HOSTS = """\
# my machines
default_host: box
hosts:
  box:   # under the desk
    connection: local
    scheduler: {builtin: {gpus: [0, 1]}}   # two cards
    missions_directory: /d/m
    datasets_directory: /d/s
    python_environment: {venv: {directory: /d/e, base_python: uv}}
    shell_commands_before:
      everything: ["module load x"]
  cluster:
    connection: {ssh: cluster}
    scheduler:
      slurm:
        max_array_size: 1000
        sbatch_options: {account: lab, constraint: a100}
    missions_directory: /d/m
    datasets_directory: /d/s
"""
PROJECT = """\
# the project
code:
  framework_from: installed   # pip
  python_paths: [src]
code_to_run:
  commit: {ref: main}   # which
"""
DIRECTORIES = {"missions": "/n/m", "python_environments": "/n/e", "datasets": "/n/d"}


@pytest.fixture
def hosts(tmp_path):
    path = tmp_path / "config" / "hosts.yaml"
    path.parent.mkdir()
    path.write_text(HOSTS)
    return HostSelection(hosts_file=path)


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    (root / "naavik-project.yaml").write_text(PROJECT)
    return root


def change(selection, host, *changes, **options):
    sha256 = host_settings(host, selection, RecordingReporter()).sha256
    return plan_host_change(host, changes, selection, RecordingReporter(), expected_sha256=sha256, **options)


def entries(settings):
    return {entry.path: entry for entry in settings.entries}


def test_a_hosts_entries_say_their_values_and_which_are_changed_by_hand_and_how(hosts):
    box = entries(host_settings("box", hosts, RecordingReporter()))
    assert box["scheduler.builtin.gpus"].editable and box["scheduler.builtin.gpus"].value == [0, 1]
    assert not box["data_preparation_runs_on"].is_set and box["data_preparation_runs_on"].editable
    commands = box["shell_commands_before"]
    assert not commands.editable and commands.value == {"everything": ["module load x"]}
    assert commands.reason and yaml.safe_load(commands.example)
    assert box["python_environment"].command == "naavik show-site-interpreter --host box"
    assert not {"scheduler.slurm.max_array_size", "scheduler.slurm.sbatch_options"} & set(box)             # Slurm's
    cluster = entries(host_settings("cluster", hosts, RecordingReporter()))
    assert cluster["scheduler.slurm.sbatch_options.account"].value == "lab"
    assert "scheduler.builtin.gpus" not in cluster
    assert host_settings("box", hosts, RecordingReporter()).is_default
    assert not host_settings("cluster", hosts, RecordingReporter()).is_default


def test_every_key_of_a_host_and_a_project_is_shown(hosts, project):
    from naavik.launcher.config.schema import HOST_KEYS, PROJECT_KEYS

    tops = {path.split(".")[0] for path in entries(host_settings("box", hosts, RecordingReporter()))}
    assert tops >= HOST_KEYS
    assert {path.split(".")[0] for path in entries(project_settings(project))} >= PROJECT_KEYS


def test_a_safe_change_keeps_everything_else_and_is_read_back(hosts):
    plan = change(hosts, "box", Change("scheduler.builtin.gpus", 1), Change("data_preparation_runs_on", "login_node"),
                  Change("python_environment.venv.build_on", {"compute_node": {"walltime": "02:00:00", "cpus": 2}}))
    assert hosts.hosts_file.read_text() == HOSTS                                    # only planned
    assert "-    scheduler: {builtin: {gpus: [0, 1]}}" in plan.diff
    plan.save()
    text = hosts.hosts_file.read_text()
    assert "# my machines" in text and "# under the desk" in text and "# two cards" in text
    expected = yaml.safe_load(HOSTS)
    box = expected["hosts"]["box"]
    box["scheduler"]["builtin"]["gpus"], box["data_preparation_runs_on"] = 1, "login_node"
    box["python_environment"]["venv"]["build_on"] = {"compute_node": {"walltime": "02:00:00", "cpus": 2}}
    assert yaml.safe_load(text) == expected
    profile = load_host(HostSelection(hosts.hosts_file, "box"), RecordingReporter())
    assert profile.setup_resources.walltime == "02:00:00" and profile.scheduler_settings.gpus == 1


def test_a_safe_entry_is_taken_out_and_the_default_host_set(hosts):
    change(hosts, "cluster", Change("scheduler.slurm.sbatch_options.account", remove=True), Change("dataset_delivery", remove=True),
           make_default=True).save()
    read = yaml.safe_load(hosts.hosts_file.read_text())
    assert read["default_host"] == "cluster"
    assert read["hosts"]["cluster"]["scheduler"]["slurm"]["sbatch_options"] == {"constraint": "a100"}
    assert read["hosts"]["box"] == yaml.safe_load(HOSTS)["hosts"]["box"]


@pytest.mark.parametrize("path", [
    "shell_commands_before", "shell_commands_before.everything", "connection", "connection.ssh", "missions_directory",
    "datasets_directory", "python_environment", "python_environment.venv", "scheduler", "scheduler.slurm", "run_code_from",
    "python_environment.venv.build_on",                              # it has no venv
    "scheduler.slurm.sbatch_options", "scheduler.slurm.sbatch_options.constraint", "local_to_host_paths", "nothing", "",
    "scheduler.builtin.gpus",                                                # the builtin scheduler's
])
@pytest.mark.parametrize("remove", [False, True])
def test_an_entry_that_is_not_safe_is_refused(hosts, path, remove):
    with pytest.raises(PlanError, match="by hand"):
        change(hosts, "cluster", Change(path, None if remove else "x", remove))


@pytest.mark.parametrize("path, value", [
    ("scheduler.slurm.max_array_size", 0), ("data_preparation_runs_on", "elsewhere"), ("scheduler.slurm.partitions.gpu_jobs", "a\n#SBATCH --wrap=x"),
    ("scheduler.slurm.sbatch_options.account", "a\r#x"), ("scheduler.slurm.sbatch_options.account", {"a": 1}),
    ("data_preparation_runs_on", {"compute_node": {"memory": "lots"}}), ("data_preparation_runs_on", None), ("dataset_delivery", {"default": object()}),
])
def test_a_value_the_hosts_file_does_not_take_is_refused(hosts, path, value):
    with pytest.raises(PlanError):
        change(hosts, "cluster", Change(path, value))
    assert hosts.hosts_file.read_text() == HOSTS


def test_an_entry_changed_twice_is_refused(hosts):
    with pytest.raises(PlanError, match="twice"):
        change(hosts, "box", Change("scheduler.builtin.gpus", 1), Change("scheduler.builtin.gpus", 2))


def test_a_file_changed_meanwhile_is_not_written(hosts):
    plan = change(hosts, "box", Change("scheduler.builtin.gpus", 1))
    hosts.hosts_file.write_text(HOSTS + "# later\n")
    with pytest.raises(PlanError) as refused:
        plan.save()
    assert refused.value.located[0].kind is ProblemKind.CONFLICT
    with pytest.raises(PlanError, match="has changed"):
        plan_host_change("box", [], hosts, RecordingReporter(), expected_sha256=plan.sha256)
    assert hosts.hosts_file.read_text() == HOSTS + "# later\n"


def test_a_private_or_linked_file_stays_so(hosts, tmp_path):
    real = tmp_path / "real.yaml"
    hosts.hosts_file.rename(real)
    os.chmod(real, 0o600)
    hosts.hosts_file.symlink_to(real)
    change(hosts, "box", Change("scheduler.builtin.gpus", 1)).save()
    assert hosts.hosts_file.is_symlink() and stat.S_IMODE(real.stat().st_mode) == 0o600
    assert yaml.safe_load(real.read_text())["hosts"]["box"]["scheduler"]["builtin"]["gpus"] == 1


def test_a_change_that_would_change_another_host_is_refused(hosts):
    hosts.hosts_file.write_text(
        "hosts:\n  a:\n    connection: local\n    scheduler: &s {builtin: {gpus: 1}}\n"
        "    missions_directory: /m\n    datasets_directory: /d\n"
        "  b:\n    connection: local\n    scheduler: *s\n"
        "    missions_directory: /m\n    datasets_directory: /d\n")
    with pytest.raises(HpcError, match="by hand"):
        change(hosts, "a", Change("scheduler.builtin.gpus", 2))
    change(hosts, "a", Change("confirm_uploads_over", "1G")).save()


def test_a_hosts_file_that_cannot_be_changed_says_why(hosts):
    with pytest.raises(NotFound, match="nowhere"):
        host_settings("nowhere", hosts, RecordingReporter())
    hosts.hosts_file.write_text("profiles:\n  box: {ssh_host: x}\n")
    with pytest.raises(HpcError):
        host_settings("box", hosts, RecordingReporter())
    hosts.hosts_file.write_text("hosts: [")
    with pytest.raises(PlanError, match="not valid YAML"):
        host_settings("box", hosts, RecordingReporter())
    hosts.hosts_file.write_text("hosts: [a]")
    with pytest.raises(PlanError, match="must be a mapping"):
        host_settings("box", hosts, RecordingReporter())
    hosts.hosts_file.unlink()
    with pytest.raises(NotFound):
        host_settings("box", hosts, RecordingReporter())


def test_a_host_that_is_not_accepted_is_shown_with_why_and_corrected(hosts):
    hosts.hosts_file.write_text(HOSTS.replace("gpus: [0, 1]", "gpus: many"))
    settings = host_settings("box", hosts, RecordingReporter())
    assert "gpus" in settings.problem
    change(hosts, "box", Change("scheduler.builtin.gpus", "all")).save()
    assert host_settings("box", hosts, RecordingReporter()).problem is None


@pytest.mark.parametrize("environment", sorted(PYTHON_ENVIRONMENTS))
def test_a_host_is_added_and_the_default_is_left_as_it_was(hosts, environment):
    plan_new_host(NewHost("new", None, "builtin", DIRECTORIES, environment), hosts, RecordingReporter()).save()
    text = hosts.hosts_file.read_text()
    assert "# under the desk" in text
    read = yaml.safe_load(text)
    assert read["default_host"] == "box" and {k: read["hosts"][k] for k in ("box", "cluster")} == yaml.safe_load(HOSTS)["hosts"]
    added = read["hosts"]["new"].get("python_environment")
    if environment == "by_hand":
        assert added is None
    else:
        assert list(added) == [{"current": "existing", "uv": "venv", "conda": "conda"}[environment]]
    assert load_host(HostSelection(hosts.hosts_file, "new"), RecordingReporter()).local


def test_the_first_host_makes_the_hosts_file(tmp_path):
    selection = HostSelection(hosts_file=tmp_path / "new" / "hosts.yaml")
    plan_new_host(NewHost("c", "login.example", "slurm", DIRECTORIES, "uv", 500), selection, RecordingReporter()).save()
    profile = load_host(HostSelection(selection.hosts_file, "c"), RecordingReporter())
    assert profile.ssh_host == "login.example" and profile.scheduler_settings.max_array_size == 500


@pytest.mark.parametrize("new", [
    NewHost("box", None, "builtin", DIRECTORIES, "uv"),                    # there already
    NewHost("a b", None, "builtin", DIRECTORIES, "uv"),
    NewHost("n", "-oProxyCommand=x", "builtin", DIRECTORIES, "uv"),
    NewHost("n", "h", "builtin", DIRECTORIES, "current"),                  # this machine's only
    NewHost("n", None, "other", DIRECTORIES, "uv"),
    NewHost("n", None, "slurm", DIRECTORIES, "uv"),                        # no max_array_size
    NewHost("n", None, "builtin", DIRECTORIES, "/bin/sh"),
    NewHost("n", None, "builtin", {**DIRECTORIES, "missions": "relative"}, "uv"),
    NewHost("n", None, "builtin", {**DIRECTORIES, "missions": "/a\n/b"}, "uv"),
    NewHost("n", None, "builtin", {**DIRECTORIES, "other": "/a"}, "uv"),
])
def test_a_host_that_cannot_be_added_is_refused(hosts, new):
    with pytest.raises(PlanError):
        plan_new_host(new, hosts, RecordingReporter())


def test_the_projects_safe_entries_are_changed_and_no_others(project):
    settings = project_settings(project)
    shown = entries(settings)
    assert shown["code_to_run"].value == {"commit": {"ref": "main"}} and not shown["code"].editable
    plan_project_change(project, [Change("code_to_run", {"working_tree": {"untracked_limit": "10M"}})],
                        expected_sha256=settings.sha256).save()
    text = (project / "naavik-project.yaml").read_text()
    assert "# pip" in text
    assert yaml.safe_load(text)["code_to_run"] == {"working_tree": {"untracked_limit": "10M"}}
    for path in ("code", "code.python_paths", "layout", "data_sources", "python_packages", "code_transfer",
                 "quick_run_defaults", "code_to_run.commit.transfer"):
        with pytest.raises(PlanError, match="by hand"):
            plan_project_change(project, [Change(path, {})], expected_sha256=project_settings(project).sha256)


def test_where_a_host_takes_the_code_from_is_changed_by_hand(project):
    clone = {"commit": {"transfer": {"git_clone": {"url": "https://example.com/x.git"}}}}
    with pytest.raises(PlanError, match="by hand"):
        plan_project_change(project, [Change("code_to_run", clone)], expected_sha256=project_settings(project).sha256)
    (project / "naavik-project.yaml").write_text(yaml.safe_dump({"code_to_run": clone}))
    entry = entries(project_settings(project))["code_to_run"]
    assert not entry.editable and entry.reason and yaml.safe_load(entry.example)


@pytest.mark.parametrize("value", [{}, "commit", {"commit": {}, "working_tree": {}}, {"commit": {"branch": "x"}},
                                   {"commit": {"ref": ""}}, {"working_tree": {"untracked_limit": "lots"}}])
def test_a_value_the_project_file_does_not_take_is_refused(project, value):
    with pytest.raises(PlanError):
        plan_project_change(project, [Change("code_to_run", value)], expected_sha256=project_settings(project).sha256)


def test_a_project_file_that_cannot_be_changed_says_why(project, tmp_path):
    file = project / "naavik-project.yaml"
    file.write_text("run_defaults: {target: box}\n")
    with pytest.raises(HpcError, match="earlier names"):
        project_settings(project)
    file.write_text("[]\n")
    with pytest.raises(PlanError, match="must be a mapping"):
        project_settings(project)
    file.write_text("layout: {sessions: 0}\n")
    assert project_settings(project).problem
    file.unlink()
    with pytest.raises(NotFound, match="naavik init"):
        project_settings(project)
    (tmp_path / "outside.yaml").write_text(PROJECT)
    file.symlink_to(tmp_path / "outside.yaml")
    with pytest.raises(HpcError, match="outside the repository"):
        project_settings(project)
