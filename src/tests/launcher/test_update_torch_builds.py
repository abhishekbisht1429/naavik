"""`naavik update-requirements` with torch builds: one pinned file for the
hosts of each. uv is a stand-in that has the torch of each index; no network."""

from __future__ import annotations

import json
import os
import subprocess
import sys

import pytest
import yaml

from naavik.cli import main as naavik_cli
from naavik.launcher.actions.requirements_file import needs_update
from naavik.launcher.config.requirements import parse_requirements

SHA = "a" * 40
FRAMEWORK = f"naavik @ git+https://example.org/naavik.git@{SHA}"
PYPROJECT = f'[project]\nname = "proj"\ndependencies = ["torch>=2.13", "{FRAMEWORK}"]\n'
PYTHON = f"{sys.version_info.major}.{sys.version_info.minor}"
PROJECT = "code: {framework_from: installed, python_paths: ['.']}\n"
DEFAULT, CU126 = "requirements/missions.txt", "requirements/missions-cu126.txt"
INDEX = "https://download.pytorch.org/whl/cu126"

#: As uv: torch of the backend asked for, else the default one; a version it is given is kept where that index
#: has it, and the CUDA libraries are those of the torch chosen.
UV = """\
#!{python}
import json, pathlib, sys
here = pathlib.Path({here!r})
args = sys.argv[1:]
out = pathlib.Path(args[args.index("--output-file") + 1])
kept = dict(line.split("==") for line in out.read_text().split())
backend = args[args.index("--torch-backend") + 1] if "--torch-backend" in args else "default"
with open(here / "calls.jsonl", "a") as log:
    log.write(json.dumps(dict(backend=backend, kept=kept, args=args)) + "\\n")
offers = json.loads((here / "indexes.json").read_text())[backend]
torch = kept.get("torch") if kept.get("torch") in offers else offers[-1]
library = "nvidia-cudnn-cu12==9.10" if "cu126" in torch else "nvidia-cudnn-cu13==9.20"
numpy = kept.get("numpy", "2.6.0")
out.write_text("\\n".join(["torch==" + torch, library, "numpy==" + numpy, {framework!r}]) + "\\n")
"""


class Indexes:
    def __init__(self, folder):
        self.folder = folder
        self.have(default=["2.13.0"], cu126=["2.13.0+cu126"])

    def have(self, **offers):
        (self.folder / "indexes.json").write_text(json.dumps(offers))

    def calls(self):
        log = self.folder / "calls.jsonl"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []


@pytest.fixture
def indexes(tmp_path, monkeypatch):
    folder = tmp_path / "tools"
    (folder / "bin").mkdir(parents=True)
    uv = folder / "bin" / "uv"
    uv.write_text(UV.format(python=sys.executable, here=str(folder), framework=FRAMEWORK))
    uv.chmod(0o755)
    monkeypatch.setenv("PATH", f"{folder / 'bin'}{os.pathsep}{os.environ['PATH']}")
    # uv beside the Python running comes first: there is none beside this one.
    python = folder / "bin" / "python"
    python.symlink_to(sys.executable)
    monkeypatch.setattr(sys, "executable", str(python))
    return Indexes(folder)


@pytest.fixture
def root(tmp_path, monkeypatch):
    for kind in ("CONFIG", "DATA", "STATE", "CACHE"):
        monkeypatch.setenv(f"XDG_{kind}_HOME", str(tmp_path / "xdg" / kind.lower()))
    root = tmp_path / "repo"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "pyproject.toml").write_text(PYPROJECT)
    (root / "naavik-project.yaml").write_text(PROJECT)
    monkeypatch.chdir(root)
    return root


def update(*args) -> int:
    return naavik_cli(["update-requirements", "--yes", *args])


def pins(root, name):
    return {pin.name: pin.version for pin in parse_requirements((root / name).read_text(), name).pins}


def packages(root):
    return yaml.safe_load((root / "naavik-project.yaml").read_text())["python_packages"]


def test_a_build_gets_a_file_beside_the_default_one(root, indexes):
    assert update("--torch-build", "cu126") == 0
    assert pins(root, DEFAULT)["torch"] == "2.13.0"
    assert pins(root, CU126) == {"torch": "2.13.0+cu126", "nvidia-cudnn-cu12": "9.10", "naavik": None,
                                 "numpy": pins(root, DEFAULT)["numpy"]}
    # A host finds that torch only on its build's index.
    assert f"--extra-index-url {INDEX}" in (root / CU126).read_text() and INDEX not in (root / DEFAULT).read_text()
    assert packages(root) == {"requirements_file": DEFAULT, "python_version": PYTHON, "torch_builds": {"cu126": CU126}}


def test_from_then_on_every_file_is_refreshed_together(root, indexes, capsys):
    assert update("--torch-build", "cu126") == 0
    before = (root / DEFAULT).read_text(), (root / CU126).read_text()
    assert update() == 0 and ((root / DEFAULT).read_text(), (root / CU126).read_text()) == before
    assert capsys.readouterr().out.count("is up to date") == 2
    (root / "pyproject.toml").write_text(PYPROJECT.replace("torch>=2.13", "torch>=2.13,<3"))
    assert "is out of date" in needs_update(root, "cu126")
    assert update() == 0 and needs_update(root) is None and needs_update(root, "cu126") is None


def test_the_builds_have_the_same_versions_where_their_index_has_them(root, indexes, capsys):
    indexes.have(default=["2.13.0", "2.14.0"], cu126=["2.13.0+cu126", "2.14.0+cu126", "2.14.1+cu126"])
    assert update("--upgrade", "--torch-build", "cu126") == 0
    assert (pins(root, DEFAULT)["torch"], pins(root, CU126)["torch"]) == ("2.14.0", "2.14.0+cu126")
    capsys.readouterr()
    # The default one goes on where the build's index ends: the build stays, and that is said.
    indexes.have(default=["2.16.0"], cu126=["2.14.0+cu126", "2.14.1+cu126"])
    assert update("--upgrade") == 0
    assert (pins(root, DEFAULT)["torch"], pins(root, CU126)["torch"]) == ("2.16.0", "2.14.1+cu126")
    assert "pins torch 2.14.1+cu126, and the project's default file torch 2.16.0" in capsys.readouterr().out


def test_an_index_added_to_a_pinned_file_changes_its_torch(root, indexes):
    """The default file made with a build's index, and it once kept the torch pinned before."""
    assert update() == 0 and pins(root, DEFAULT)["torch"] == "2.13.0"
    assert update("--extra-index-url", INDEX) == 0
    assert pins(root, DEFAULT)["torch"] == "2.13.0+cu126"
    assert update() == 0 and pins(root, DEFAULT)["torch"] == "2.13.0+cu126"


def test_another_torch_than_the_build_is_never_written(root, indexes, capsys):
    indexes.have(default=["2.13.0"], cu126=["2.16.0"])
    assert update("--torch-build", "cu126") == 2
    assert "would not install the torch build cu126: it pins torch 2.16.0" in capsys.readouterr().err
    assert not (root / CU126).exists() and not (root / DEFAULT).exists()


def test_files_written_by_hand_are_left(root, indexes, capsys):
    (root / "requirements").mkdir()
    (root / DEFAULT).write_text(f"torch==2.13.0\nnumpy==2.5.0\n{FRAMEWORK}\n")
    assert update("--torch-build", "cu126") == 0
    assert f"{DEFAULT} was not made by" in capsys.readouterr().out
    # The versions chosen by hand are the project's; its other build follows them.
    assert pins(root, CU126)["numpy"] == "2.5.0" and (root / DEFAULT).read_text().startswith("torch==2.13.0\n")
    (root / CU126).write_text(f"torch==2.13.0+cu126\n{FRAMEWORK}\n")
    assert update("--torch-build", "cu126") == 2 and "left as it is" in capsys.readouterr().err


@pytest.mark.parametrize("project, args, message", [
    ("", ("--torch-build", "CUDA 12.6"), "must be the name of a torch build"),
    ("python_packages: {torch_builds: [cu126]}\n", (), "must be a mapping of torch builds"),
])
def test_what_names_no_build_is_refused(root, indexes, capsys, project, args, message):
    (root / "naavik-project.yaml").write_text(PROJECT + project)
    assert update(*args) == 2 and message in capsys.readouterr().err and indexes.calls() == []


def test_a_launch_at_a_terminal_offers_the_file_of_the_hosts_build(root, indexes, tmp_path, monkeypatch, capsys):
    assert update() == 0
    (root / "m.yaml").write_text(yaml.safe_dump({
        "format_version": 1, "name": "m", "project_file": "naavik-project.yaml", "base": {"config_file": "s.yaml"},
        "jobs": {"j": {"per_experiment": {"gpus": 0}, "recipes": [{"name": "r"}]}}}))
    git = ["git", "-c", "user.email=t@t", "-c", "user.name=t"]
    subprocess.run([*git, "add", "-A"], check=True)
    subprocess.run([*git, "commit", "-qm", "made"], check=True)
    hosts = tmp_path / "hosts.yaml"
    hosts.write_text(yaml.safe_dump({"default_host": "v100", "hosts": {"v100": {
        "connection": "local", "scheduler": {"builtin": {"gpus": []}}, "missions_directory": str(tmp_path / "m"), "datasets_directory": str(tmp_path / "d"),
        "python_environment": {"venv": {"directory": str(tmp_path / "e"), "base_python": "uv",
                                        "torch_build": "cu126"}}}}}))
    monkeypatch.setattr("sys.stdin.isatty", lambda: True, raising=False)
    monkeypatch.setattr("builtins.input", lambda question: "y")
    assert naavik_cli(["launch", str(root / "m.yaml"), "--hosts-file", str(hosts)]) == 1
    out = capsys.readouterr().out
    assert "names no requirements file for the torch build cu126" in out and "launch again" in out
    assert pins(root, CU126)["torch"] == "2.13.0+cu126"
