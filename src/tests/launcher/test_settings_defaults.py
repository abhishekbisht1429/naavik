"""What a setting the file leaves out is said to be is what the file's parser
makes of leaving it out."""

import subprocess

import pytest
import yaml

from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.actions.settings import host_settings, project_settings
from naavik.launcher.config.schema import parse_project, parse_resources
from naavik.launcher.errors import Problems

DIRECTORIES = {"missions": "/m", "python_environments": "/e", "datasets": "/d"}
HOSTS = {"builtin": {"connection": "local", "scheduler": {"kind": "builtin"}, "directories": DIRECTORIES},
         "slurm": {"connection": {"ssh": "c"}, "scheduler": {"kind": "slurm", "max_array_size": 10},
                   "directories": DIRECTORIES}}


def write(path, hosts, default="builtin"):
    path.write_text(yaml.safe_dump({"hosts": hosts, **({"default_host": default} if default else {})}))
    return HostSelection(path, None)


def with_value(entry, path, value):
    copy = yaml.safe_load(yaml.safe_dump(entry))
    node = copy
    *parents, last = path.split(".")
    for key in parents:
        node = node.setdefault(key, {})
    node[last] = value
    return copy


@pytest.mark.parametrize("name", HOSTS)
def test_writing_a_hosts_default_changes_nothing(tmp_path, name):
    report = RecordingReporter()
    selection = write(tmp_path / "hosts.yaml", HOSTS)
    unset = [entry for entry in host_settings(name, selection, report).entries if entry.editable and not entry.is_set]
    assert unset
    plain = load_host(HostSelection(selection.hosts_file, name), report)
    for entry in unset:
        assert (entry.default is None) != (entry.unset_means is None), entry.path
        if entry.default is not None:
            written = write(tmp_path / "written.yaml", {**HOSTS, name: with_value(HOSTS[name], entry.path, entry.default)})
            assert load_host(HostSelection(written.hosts_file, name), report) == plain, entry.path


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "naavik-project.yaml").write_text("code: {}\n")
    return root


def defaults(root, selection=None):
    found = project_settings(root, selection, RecordingReporter() if selection else None)
    return {entry.path: entry for entry in found.entries if entry.editable}


def test_writing_the_projects_defaults_changes_nothing(tmp_path, project):
    def resources(raw):
        problems = Problems()
        found = parse_resources(parse_project(raw, "p").run_defaults.resources, "p", problems)
        problems.raise_if_any()
        return found

    found = defaults(project, write(tmp_path / "hosts.yaml", HOSTS))
    for path, entry in found.items():
        assert (entry.default is None) != (entry.unset_means is None), path
        if entry.default is not None and "per_experiment" in path:
            assert resources(with_value({}, path, entry.default)) == resources({}), path
    assert found["quick_run_defaults.per_experiment.gpus"].default == 0


@pytest.mark.parametrize("hosts, default", [(HOSTS, "slurm"), ({"builtin": HOSTS["builtin"]}, None)])
def test_the_projects_host_is_the_one_a_launch_takes(tmp_path, project, hosts, default):
    selection = write(tmp_path / "hosts.yaml", hosts, default)
    try:
        taken = load_host(selection, RecordingReporter()).name
    except Exception:
        taken = None
    assert defaults(project, selection)["quick_run_defaults.host"].default == taken


def test_a_default_host_that_cannot_be_known_says_why(tmp_path, project):
    entry = defaults(project, HostSelection(tmp_path / "none.yaml", None))["quick_run_defaults.host"]
    assert entry.default is None and "does not exist" in entry.unset_means
    entry = defaults(project, write(tmp_path / "hosts.yaml", HOSTS, None))["quick_run_defaults.host"]
    assert entry.default is None and "default_host" in entry.unset_means
