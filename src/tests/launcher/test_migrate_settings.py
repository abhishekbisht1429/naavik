"""`naavik migrate-settings`: the files in their current forms, meaning what
they did; what would not is left to choose."""

from __future__ import annotations

import subprocess

import pytest
import yaml

from naavik.cli import main as naavik_cli
from naavik.launcher.actions.migration import plan_migration
from naavik.launcher.config.schema import parse_profiles, parse_project
from naavik.launcher.errors import HpcError, PlanError
from tests.launcher.test_hosts_file import IDENTITY, same_host

HOSTS = """\
# my machines
default_host: box
hosts:
  box:   # under the desk
    connection: local   # here
    scheduler: {kind: builtin, gpus: [0, 1]}
    directories: {missions: /d/m, python_environments: /d/e, datasets: /d/s}
    python_environment: {use_existing: /env}
    run_code_from: commit
  cluster:
    connection: {ssh: cluster}
    scheduler:
      kind: slurm
      max_array_size: 1000
      sbatch_options: {account: lab}
    directories: {missions: /d/m, python_environments: /d/e, datasets: /d/s}
    python_environment: {interpreter_from: uv}
    environment_build: {"on": login_node}
    data_preparation: {allocation: {walltime: "02:00:00", cpus: 2, memory: 8G}}
    shell_commands_before: {everything: [a], environment_build: [b]}
"""
PROJECT = """\
# the project
code: {framework_from: installed, python_paths: [src]}   # pip
code_transfer: {method: git_bundle, commit: main}
python_packages: {requirements_file: r.txt, python_version: "3.12"}
quick_run_defaults: {host: box, max_parallel_experiments: 2}
"""
MISSION = """\
# a sweep
version: 1
name: sweep
project_file: naavik-project.yaml
base: {config_file: s.yaml}
jobs: {a: {per_experiment: {gpus: 1}, recipes: [{name: r}]}}   # one
"""


@pytest.fixture
def files(tmp_path, monkeypatch):
    root = tmp_path / "repo"
    (root / "missions").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "naavik-project.yaml").write_text(PROJECT)
    (root / "missions" / "sweep.yaml").write_text(MISSION)
    hosts = tmp_path / "hosts.yaml"
    hosts.write_text(HOSTS)
    monkeypatch.chdir(root)
    return hosts, root


def migrated(files, **choices):
    hosts, root = files
    migration = plan_migration(hosts, root, choices.pop("choices", {}))
    for plan in migration.plans:
        plan.save()
    return migration


def read(path):
    return yaml.safe_load(path.read_text())


def ids(migration):
    return {item.id for item in migration.pending}


def set_host(hosts, name, **changes):
    raw = read(hosts)
    raw["hosts"][name].update(changes)
    hosts.write_text(yaml.safe_dump(raw))


def test_what_keeps_its_meaning_is_migrated_and_comments_are_kept(files):
    hosts, root = files
    before = {name: parse_profiles(read(hosts), name, "h") for name in ("box", "cluster")}
    migration = migrated(files)
    assert not migration.pending
    for name, profile in before.items():
        after = parse_profiles(read(hosts), name, "h")
        assert after.renamed == ()
        import dataclasses
        assert same_host(dataclasses.replace(profile, host_worktree=None), after)
    assert "# my machines" in hosts.read_text() and "# here" in hosts.read_text()
    project = root / "naavik-project.yaml"
    assert read(project) == {
        "code": {"framework_from": "installed", "python_paths": ["src"]},
        "python_packages": {"requirements_file": "r.txt", "python_version": "3.12"},
        "code_to_run": {"commit": {"ref": "main", "transfer": "git_bundle"}}}
    assert "# pip" in project.read_text() and parse_project(read(project), "p").renamed == ()
    mission = root / "missions" / "sweep.yaml"
    assert read(mission)["format_version"] == 1 and "# one" in mission.read_text()
    assert not migrated(files).plans                                    # nothing left to do


@pytest.mark.parametrize("environment, chosen, value, found", [
    ({"use_existing": "current"}, "python_environment", "/env", {"existing": {"path": "/env"}}),
    ({"kind": "conda", "interpreter_from": "uv"}, "python_environment", "convert", {"conda": {"directory": "/d/e"}}),
    ({"kind": "conda"}, "python_environment", "convert", {"conda": {"directory": "/d/e"}}),
    ({"interpreter_from": "conda"}, "python_environment", "uv", {"venv": {"directory": "/d/e", "base_python": "uv"}}),
    ({"interpreter_from": "uv", "bootstrap_interpreter": "/py"}, "python_environment", "drop",
     {"venv": {"directory": "/d/e", "base_python": "uv"}}),
    ({"interpreter_from": "uv", "bootstrap_interpreter": "/py"}, "python_environment", "on_host",
     {"venv": {"directory": "/d/e", "base_python": {"on_host": {"interpreter": "/py"}}}}),
    ({"interpreter_from": "uv", "activate_with_conda_run": True}, "activate_with_conda_run", "drop",
     {"venv": {"directory": "/d/e", "base_python": "uv"}}),
    ({"kind": "conda", "interpreter_from": "conda", "conda_packages": ["x=1"]}, "conda_packages", "drop",
     {"conda": {"directory": "/d/e"}}),
])
def test_an_environment_that_would_change_is_left_to_choose(files, environment, chosen, value, found):
    hosts, _ = files
    set_host(hosts, "box", python_environment=environment)
    before = parse_profiles(read(hosts), "box", "h")
    migration = migrated(files)
    assert ids(migration) == {f"box:{chosen}"} and migration.pending[0].choices
    left = parse_profiles(read(hosts), "box", "h")                      # beside what was migrated
    assert (left.env, left.roots, left.setup_location) == (before.env, before.roots, before.setup_location)
    assert not migrated(files, choices={f"box:{chosen}": value}).pending
    assert read(hosts)["hosts"]["box"]["python_environment"] == found
    assert parse_profiles(read(hosts), "box", "h").renamed == ()


def test_site_environments_with_an_identity_need_no_choice(files):
    hosts, _ = files
    set_host(hosts, "box", python_environment={"site_interpreter": IDENTITY, "bootstrap_interpreter": "/py"})
    assert not migrated(files).pending
    assert read(hosts)["hosts"]["box"]["python_environment"]["venv"]["base_python"] == {
        "on_host": {"identity": IDENTITY, "interpreter": "/py"}}


@pytest.mark.parametrize("key, old", [("data_preparation_runs_on", "data_preparation"), ("build_on", "environment_build")])
def test_an_allocation_without_every_limit_is_left_to_choose(files, key, old):
    hosts, _ = files
    set_host(hosts, "cluster", **{old: {"allocation": {"cpus": 2}}})
    identity = f"cluster:{key}"
    assert ids(migrated(files)) == {identity}
    assert read(hosts)["hosts"]["cluster"][old] == {"allocation": {"cpus": 2}}
    for wrong in ("x", {"gpu": 1}, {"memory": "8G"}):
        with pytest.raises(HpcError):
            migrated(files, choices={identity: wrong})
    migrated(files, choices={identity: {"walltime": "01:00:00", "memory": "8G"}})
    entry = read(hosts)["hosts"]["cluster"]
    step = entry[key] if key in entry else entry["python_environment"]["venv"][key]
    assert step == {"compute_node": {"cpus": 2, "walltime": "01:00:00", "memory": "8G"}} and old not in entry


def test_hosts_that_take_the_code_differently_are_left_to_choose(files):
    hosts, root = files
    set_host(hosts, "box", run_code_from="working_tree", working_tree_untracked_limit="10M")
    migration = migrated(files)
    assert ids(migration) == {"box:run_code_from", "naavik-project.yaml:code_to_run"}
    effects = dict(next(item for item in migration.pending if "project" in item.id).choices)
    assert "box: working_tree -> commit" in effects["commit"] and "cluster: commit -> working_tree" in effects["working_tree"]
    assert read(hosts)["hosts"]["box"]["run_code_from"] == "working_tree"
    assert "code_transfer" in read(root / "naavik-project.yaml")
    migrated(files, choices={"naavik-project.yaml:code_to_run": "working_tree"})
    assert read(root / "naavik-project.yaml")["code_to_run"] == {"working_tree": {"untracked_limit": "10M"}}
    assert not migrated(files, choices={"box:run_code_from": "drop"}).pending
    assert "run_code_from" not in read(hosts)["hosts"]["box"]


def test_a_hosts_limit_for_snapshots_is_left_to_choose(files):
    hosts, _ = files
    set_host(hosts, "box", working_tree_untracked_limit="10M")
    assert ids(migrated(files)) == {"box:working_tree_untracked_limit"}
    assert not migrated(files, choices={"box:working_tree_untracked_limit": "drop"}).pending


def test_what_a_project_says_of_a_session_or_a_host_is_left_to_choose(files):
    _, root = files
    project = root / "naavik-project.yaml"
    project.write_text("quick_run_defaults: {host: cluster, per_experiment: {gpus: 1}}\n"
                       "python_packages: {}\n"
                       "data_sources:\n- name: d\n  address: {component: c, path: p}\n  already_on_host: {path: /x}\n")
    choices = {"naavik-project.yaml:host": "drop", "naavik-project.yaml:per_experiment": "drop",
               "naavik-project.yaml:requirements_file": "r.txt", "naavik-project.yaml:python_version": 3.12,
               "naavik-project.yaml:data_sources.d.path": "drop"}
    assert ids(migrated(files)) == set(choices)
    assert read(project)["quick_run_defaults"] == {"host": "cluster", "per_experiment": {"gpus": 1}}
    assert not migrated(files, choices=choices).pending
    found = read(project)
    assert "quick_run_defaults" not in found and found["data_sources"][0]["already_on_host"] == {}
    assert found["python_packages"] == {"requirements_file": "r.txt", "python_version": "3.12"}


def test_conda_packages_move_to_the_project(files):
    hosts, root = files
    conda = {"kind": "conda", "interpreter_from": "conda", "conda_packages": ["x=1"]}
    set_host(hosts, "box", python_environment=conda)
    move = {"box:conda_packages": "move"}
    with pytest.raises(HpcError, match="repository"):
        plan_migration(hosts, None, move)
    project = (root / "naavik-project.yaml").read_text()
    (root / "naavik-project.yaml").write_text("code: {}\n")
    with pytest.raises(HpcError, match="python_packages"):
        migrated(files, choices=move)
    (root / "naavik-project.yaml").unlink()
    with pytest.raises(HpcError, match="cannot be moved"):
        migrated(files, choices=move)
    (root / "naavik-project.yaml").write_text(project)
    set_host(hosts, "cluster", python_environment={**conda, "conda_packages": ["y"]})
    with pytest.raises(HpcError, match="not the same list"):
        migrated(files, choices={**move, "cluster:conda_packages": "move"})
    set_host(hosts, "cluster", python_environment=conda)
    migrated(files, choices={**move, "cluster:conda_packages": "move"})
    assert read(root / "naavik-project.yaml")["python_packages"]["conda_packages"] == ["x=1"]


def test_the_earliest_names_are_migrated_too(files):
    hosts, _ = files
    hosts.write_text(yaml.safe_dump({"default": "box", "profiles": {"box": {
        "local": True, "scheduler": "host", "host": {"gpus": 1}, "roots": {"batches": "/m", "envs": "/e", "data": "/d"},
        "env": {"existing": "/env"}}}}))
    assert not migrated(files).pending
    assert read(hosts) == {"default_host": "box", "hosts": {"box": {
        "connection": "local", "scheduler": {"builtin": {"gpus": 1}}, "missions_directory": "/m",
        "datasets_directory": "/d", "python_environment": {"existing": {"path": "/env"}}}}}


def test_what_cannot_be_read_is_left_as_it_is(files):
    hosts, root = files
    set_host(hosts, "cluster", missions_directory="relative", directories={"datasets": "/d"})
    before = read(hosts)["hosts"]["cluster"]
    (root / "naavik-project.yaml").write_text("code_transfer: {method: rsync}\n")
    (root / "missions" / "sweep.yaml").write_text(MISSION + "groups: {}\n")
    migration = migrated(files)
    assert len([note for note in migration.notes if "left as it is" in note]) == 3
    assert read(hosts)["hosts"]["cluster"] == before
    (root / "naavik-project.yaml").write_text("code: [\n")
    assert any("not valid YAML" in note for note in migrated(files).notes)
    hosts.write_text("hosts: [a]\n")
    with pytest.raises(HpcError, match="mapping"):
        migrated(files)
    hosts.write_text("hosts: {}\nprofiles: {}\n")
    with pytest.raises(HpcError, match="both"):
        migrated(files)


def test_a_choice_that_is_not_one_is_refused(files):
    set_host(files[0], "box", python_environment={"kind": "conda", "interpreter_from": "uv"})
    with pytest.raises(HpcError, match="must be one of convert"):
        migrated(files, choices={"box:python_environment": "x"})
    with pytest.raises(HpcError, match="nothing to choose is called box:nothing"):
        migrated(files, choices={"box:nothing": "x"})


def test_a_file_changed_meanwhile_is_not_written(files):
    hosts, root = files
    migration = plan_migration(hosts, root, {})
    hosts.write_text(HOSTS + "# later\n")
    with pytest.raises(PlanError):
        migration.plans[0].save()


def test_the_command_shows_then_writes_and_says_what_is_left(files, capsys, tmp_path, monkeypatch):
    hosts, root = files
    set_host(hosts, "box", run_code_from="working_tree")
    command = ["migrate-settings", "--hosts-file", str(hosts)]
    before = hosts.read_text()
    assert naavik_cli(command) == 1
    out = capsys.readouterr().out
    assert hosts.read_text() == before and "nothing was written" in out
    assert "--choose 'box:run_code_from=drop'" in out
    assert naavik_cli([*command, "--write", "--choose", "box:run_code_from=drop"]) == 1
    assert f"wrote {hosts}" in capsys.readouterr().out
    assert naavik_cli([*command, "--write"]) == 0
    assert naavik_cli(command) == 0
    assert "in their current form" in capsys.readouterr().out
    for wrong in ("box", "box=[", ):
        assert naavik_cli([*command, "--choose", wrong]) == 2
    assert naavik_cli([*command, "--choose", "a=1", "--choose", "a=2"]) == 2
    monkeypatch.chdir(tmp_path)
    capsys.readouterr()
    assert naavik_cli(command) == 0 and "not in a git repository" in capsys.readouterr().out
