"""What a setting the file leaves out is said to be is what the file's parser
makes of leaving it out."""

import subprocess

import pytest
import yaml

from naavik.launcher.actions.hosts import HostSelection, load_host
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.actions.settings import host_settings, project_settings
from naavik.launcher.config.schema import code_source, declared_code, parse_profiles, parse_project

DIRECTORIES = {"missions_directory": "/m", "datasets_directory": "/d"}
HOSTS = {"builtin": {"connection": "local", "scheduler": {"builtin": {}}, **DIRECTORIES,
                     "python_environment": {"venv": {"directory": "/e"}}},
         "slurm": {"connection": {"ssh": "c"}, "scheduler": {"slurm": {"max_array_size": 10}}, **DIRECTORIES,
                   "python_environment": {"conda": {"directory": "/e"}}}}
PROFILE = parse_profiles({"hosts": HOSTS}, "builtin", "hosts.yaml")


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


def test_writing_the_projects_defaults_changes_nothing(tmp_path, project):
    entries = [entry for entry in project_settings(project).entries if entry.editable]
    assert entries
    for entry in entries:
        assert (entry.default is None) != (entry.unset_means is None), entry.path
        if entry.default is not None:
            written = parse_project(with_value({}, entry.path, entry.default), "p")
            assert code_source(PROFILE, declared_code(written.mission_file_keys)).written \
                == code_source(PROFILE, declared_code(parse_project({}, "p").mission_file_keys)).written
