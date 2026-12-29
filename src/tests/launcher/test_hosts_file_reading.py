"""The hosts file's YAML: what is not YAML and a key written twice are
refused by everything that reads it."""

from __future__ import annotations

import pytest
import yaml

from naavik.launcher.__main__ import main
from naavik.launcher.actions.hosts import HostSelection, list_hosts, load_host
from naavik.launcher.actions.reporting import RecordingReporter
from naavik.launcher.actions.settings import host_settings
from naavik.launcher.config.hosts_file import read_hosts_file
from naavik.launcher.errors import PlanError, ProblemKind
from naavik.launcher.services.init import default_host, insert_host
from naavik.runs.__main__ import RunsError
from naavik.runs.sync import hosts_to_sync

HOST = """\
default_host: box
hosts:
  box:
    connection: local
    scheduler: {builtin: {}}
    missions_directory: /m
    datasets_directory: /d
    paths:
      imagenet: /a
"""
TWICE = HOST + "      imagenet: /b\n"


def test_a_key_written_twice_is_refused_naming_it_its_lines_and_place():
    with pytest.raises(PlanError) as caught:
        read_hosts_file(TWICE, "hosts.yaml")
    (problem,) = caught.value.located
    assert problem.message == "hosts.yaml:hosts.box.paths.imagenet is written twice (lines 9 and 10); keep one"
    assert problem.kind is ProblemKind.CONFLICT
    assert problem.location.path == ("hosts", "box", "paths", "imagenet")


def test_every_key_written_twice_is_listed():
    with pytest.raises(PlanError) as caught:
        read_hosts_file("a: 1\na: 2\nb: [{c: 1, c: 2}]\na: 3\n", "hosts.yaml")
    assert [str(problem.location) for problem in caught.value.located] == [
        "hosts.yaml:a", "hosts.yaml:b[0].c", "hosts.yaml:a"]


@pytest.mark.parametrize("text", [
    "", HOST, "a: 12:30:00\nb: 3e-4\nc: 2024-01-01\n1: x\n'1': y\n",
    "x: &x {k: 1, l: 2}\ny: {<<: *x, k: 3}\nz: &z {<<: *x, l: 4}\nw: {<<: *z, k: 5}\nv: *z\n",
    "x: &x {k: 1}\ny: &y {l: 1}\nz:\n  <<: *x\n  <<: *y\n",
    "same: {a: {k: 1}, b: {k: 1}}\n",
])
def test_other_text_reads_as_yaml_reads_it(text):
    assert read_hosts_file(text, "hosts.yaml") == yaml.safe_load(text)


@pytest.mark.parametrize("text", ["a: [", "? {c: 1}\n: 2\n", "a: 1\n---\nb: 2\n", "a: !unknown 1\n"])
def test_text_that_is_not_yaml_is_refused_naming_the_file(text):
    with pytest.raises(PlanError, match="hosts.yaml is not valid YAML"):
        read_hosts_file(text, "hosts.yaml")


@pytest.fixture
def hosts(tmp_path):
    path = tmp_path / "hosts.yaml"
    path.write_text(TWICE)
    return HostSelection(hosts_file=path)


@pytest.mark.parametrize("read", [
    lambda hosts: load_host(hosts, RecordingReporter()),
    lambda hosts: list_hosts(hosts, RecordingReporter()),
    lambda hosts: host_settings("box", hosts, RecordingReporter()),
])
def test_what_reads_the_hosts_file_refuses_it(hosts, read):
    with pytest.raises(PlanError, match="paths.imagenet is written twice"):
        read(hosts)


def test_syncing_runs_refuses_it(hosts):
    with pytest.raises(RunsError, match="paths.imagenet is written twice"):
        hosts_to_sync(hosts.hosts_file)


@pytest.mark.parametrize("command", [["missions", "--all-hosts"], ["migrate-settings"]])
def test_the_commands_refuse_it(hosts, command, capsys, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    assert main([*command, "--hosts-file", str(hosts.hosts_file)]) != 0
    assert "paths.imagenet is written twice" in capsys.readouterr().err
    assert hosts.hosts_file.read_text() == TWICE


def test_no_host_is_added_to_it():
    directories = {"missions": "/m", "datasets": "/d", "python_environments": "/e"}
    insertion = insert_host(TWICE, "other", "all", directories, "hosts.yaml")
    assert insertion.text is None and "written twice" in insertion.reason
    assert default_host(TWICE) is None and default_host(HOST) == "box"
