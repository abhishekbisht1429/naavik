"""A host's Python environment, named paths and datasets already on it are changed for a client; the forms
of them that name programs, run commands or decide where data is written stay by hand."""

from __future__ import annotations

import pytest
import yaml

from naavik.launcher.actions.hosts import HostSelection
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.actions.settings import Change, host_settings, plan_host_change
from naavik.launcher.errors import PlanError

HOSTS = """\
default_host: box
hosts:
  box:
    connection: local
    scheduler: {builtin: {gpus: [0, 1]}}
    missions_directory: /d/m
    datasets_directory: /d/s
    python_environment:
      venv: {directory: /d/e, base_python: uv, build_on: {compute_node: {cpus: 2}}}   # built here
    paths: {imagenet: /data/shared/imagenet}
    datasets:
      places: {already_on_host: {root: /data/shared/places}}
  delivering:
    connection: local
    scheduler: {builtin: {}}
    missions_directory: /d/m
    datasets_directory: /d/s
    python_environment:
      venv: {directory: /d/e, base_python: {on_host: {interpreter: /usr/bin/python3.12}}}
    datasets:
      places: {download_on_host: {root: /data/me/places}}
"""


@pytest.fixture
def hosts(tmp_path):
    path = tmp_path / "config" / "hosts.yaml"
    path.parent.mkdir()
    path.write_text(HOSTS)
    return HostSelection(hosts_file=path)


def entries(selection, host):
    return {entry.path: entry for entry in host_settings(host, selection, RecordingReporter()).entries}


def changed(selection, host, *changes):
    """The host's entry after `changes`, saved: as the file reads back."""
    sha256 = host_settings(host, selection, RecordingReporter()).sha256
    plan = plan_host_change(host, changes, selection, RecordingReporter(), expected_sha256=sha256)
    plan.save()
    return yaml.safe_load(plan.after)["hosts"][host]


def test_the_three_are_shown_editable_in_their_usual_forms(hosts):
    box = entries(hosts, "box")
    assert box["python_environment"].editable
    assert box["python_environment"].value["venv"]["directory"] == "/d/e"
    assert box["python_environment"].command == "naavik show-site-interpreter --host box"
    assert box["paths"].editable and box["paths"].value == {"imagenet": "/data/shared/imagenet"}
    assert box["datasets"].editable and box["datasets"].value == {"places": {"already_on_host": {"root": "/data/shared/places"}}}


def test_forms_that_name_programs_or_write_data_are_shown_by_hand_with_why(hosts):
    delivering = entries(hosts, "delivering")
    for path in ("python_environment", "datasets"):
        entry = delivering[path]
        assert not entry.editable and entry.reason and yaml.safe_load(entry.example)


@pytest.mark.parametrize("environment", [
    {"existing": {"path": "/opt/envs/training"}},
    {"venv": {"directory": "/scratch/envs", "base_python": "uv"}},
    {"conda": {"directory": "/scratch/envs", "conda_executable": "/opt/miniconda3/bin/conda"}},
    {"conda": {"directory": "/scratch/envs", "build_on": {"compute_node": {"cpus": 4}}}},
])
def test_the_python_environment_is_changed_to_each_usual_form(hosts, environment):
    after = changed(hosts, "box", Change("python_environment", environment))
    assert after["python_environment"] == environment
    # Nothing else of the host moves.
    assert after["paths"] == {"imagenet": "/data/shared/imagenet"} and after["scheduler"] == {"builtin": {"gpus": [0, 1]}}


@pytest.mark.parametrize("environment", [
    {"venv": {"directory": "/d/e", "base_python": {"on_host": {"interpreter": "/usr/bin/python3"}}}},
    {"venv": {"directory": "/d/e"}},                                              # the site's interpreter
    {"venv": {"directory": "/d/e", "base_python": "uv", "shell_commands_before_build": ["module load x"]}},
    {"conda": {"directory": "/d/e", "bootstrap_interpreter": "/usr/bin/python3"}},
    {"existing": {"path": "/opt/env", "activate_with_conda_run": True}},
    {"use_existing": {"path": "/opt/env"}},                                       # an earlier name
    {"venv": {"directory": "/d/e", "base_python": "uv"}, "conda": {"directory": "/d/e"}},
    "/opt/env",
])
def test_a_python_environment_that_names_programs_or_runs_commands_is_refused(hosts, environment):
    with pytest.raises(PlanError, match="by hand"):
        changed(hosts, "box", Change("python_environment", environment))


def test_a_python_environment_the_hosts_file_does_not_take_is_refused(hosts):
    with pytest.raises(PlanError):
        changed(hosts, "box", Change("python_environment", {"existing": {"path": "relative/env"}}))


def test_the_python_environment_is_not_taken_out_here(hosts):
    with pytest.raises(PlanError, match="by hand"):
        changed(hosts, "box", Change("python_environment", remove=True))


def test_a_change_inside_another_of_the_same_set_is_refused(hosts):
    with pytest.raises(PlanError, match="inside python_environment"):
        changed(hosts, "box", Change("python_environment", {"venv": {"directory": "/x", "base_python": "uv"}}),
                Change("python_environment.venv.build_on", {"compute_node": {"cpus": 8}}))


def test_named_paths_are_added_changed_and_taken_out(hosts):
    after = changed(hosts, "box", Change("paths", {"imagenet": "/scratch/imagenet", "places": "/scratch/places"}))
    assert after["paths"] == {"imagenet": "/scratch/imagenet", "places": "/scratch/places"}
    assert "paths" not in changed(hosts, "box", Change("paths", remove=True))


@pytest.mark.parametrize("paths", [{"imagenet": "relative/imagenet"}, {"imagenet": "/a/${b}"}, {"bad name!": "/a"}])
def test_named_paths_the_hosts_file_does_not_take_are_refused(hosts, paths):
    with pytest.raises(PlanError):
        changed(hosts, "box", Change("paths", paths))


def test_datasets_already_on_the_host_are_added_and_moved(hosts):
    datasets = {"places": {"already_on_host": {"root": "/scratch/places"}},
                "imagenet": {"already_on_host": {"root": "/data/shared/imagenet"}}}
    assert changed(hosts, "box", Change("datasets", datasets))["datasets"] == datasets


@pytest.mark.parametrize("dataset", [
    {"download_on_host": {"root": "/data/me/places"}},
    {"prepare_on_host": {"root": "/data/me/places", "recipe": "places"}},
    {"copy_from_here": {"source": "/home/me/places", "destination": "/data/me/places"}},
    {"already_on_host": {"root": "/data/me/places", "extra": 1}},
])
def test_a_dataset_that_decides_where_data_is_written_is_refused(hosts, dataset):
    with pytest.raises(PlanError, match="by hand"):
        changed(hosts, "box", Change("datasets", {"places": dataset}))
