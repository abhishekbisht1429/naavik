"""`naavik update-requirements`: the pinned requirements file made from
`pyproject.toml`, with the tool that is there; what `init` and `launch` do
with it. The tools are stand-ins: no network, nothing installed."""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

import naavik
from naavik.cli import main as naavik_cli
from naavik.launcher.actions.requirements_file import needs_update
from naavik.launcher.config.requirements import parse_requirements
from naavik.launcher.config.schema import parse_project
from naavik.launcher.services import init as initializing
from naavik.launcher.errors import PlanError
from tests.hpc.batch_repo import TRAINING_CONFIG, compile_repo, make_repo, manifest, profile

SHA = "a" * 40
FRAMEWORK = f"naavik @ git+https://example.org/naavik.git@{SHA}"
RUNNING = f"{sys.version_info.major}.{sys.version_info.minor}"
PYPROJECT = f"""\
[project]
name = "proj"
dependencies = ["alpha>=1", "{FRAMEWORK}"]
[project.optional-dependencies]
more = ["beta"]
all = ["proj[more]"]
"""
PROJECT = "# mine\ncode: {framework_from: installed, python_paths: ['.']}\n"

#: Stand-ins: they record what they are asked and answer from `answers.json`.
TOOL = """\
#!{python}
import json, os, pathlib, sys
here = pathlib.Path({here!r})
answers = json.loads((here / "answers.json").read_text())
args = sys.argv[1:]
if args[:3] == ["-m", "pip", "--version"]:
    if answers.get("pip") is None:
        sys.exit(1)
    print("pip", answers["pip"], "from x")
    sys.exit(0)
def read(path):
    return pathlib.Path(path).read_text().split("\\n")[:-1]
uv = args[:2] == ["pip", "compile"]
if uv:
    asked, kept, out = args[2], args[args.index("--output-file") + 1], args[args.index("--output-file") + 1]
else:
    asked, kept, out = args[args.index("-r") + 1], args[args.index("-c") + 1] if "-c" in args else None, \\
        args[args.index("--report") + 1]
call = dict(tool="uv" if uv else "pip", args=args, asked=read(asked), kept=read(kept) if kept else [])
with open(here / "calls.jsonl", "a") as log:
    log.write(json.dumps(call) + "\\n")
if answers.get("fails") or (answers.get("conflict") and not uv and kept):
    print("no solution", file=sys.stderr)
    sys.exit(1)
if uv:
    pathlib.Path(out).write_text("".join(line + "\\n" for line in answers["pins"]))
else:
    pathlib.Path(out).write_text(json.dumps({{"install": answers["report"]}}))
"""


class Tools:
    def __init__(self, folder: Path):
        self.folder = folder
        self.answer(pip=None, pins=["alpha==1.0", FRAMEWORK])

    def answer(self, **answers):
        (self.folder / "answers.json").write_text(json.dumps(answers))

    def calls(self):
        log = self.folder / "calls.jsonl"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def make(self, name):
        path = self.folder / "bin" / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(TOOL.format(python=REAL_PYTHON, here=str(self.folder)))
        path.chmod(path.stat().st_mode | stat.S_IXUSR)
        return str(path)


REAL_PYTHON = sys.executable


@pytest.fixture
def tools(tmp_path, monkeypatch):
    folder = tmp_path / "tools"
    folder.mkdir()
    made = Tools(folder)
    monkeypatch.setattr(sys, "executable", made.make("python"))
    made.make("uv")
    return made


@pytest.fixture
def root(tmp_path, monkeypatch):
    for kind in ("CONFIG", "DATA", "STATE", "CACHE"):
        monkeypatch.setenv(f"XDG_{kind}_HOME", str(tmp_path / "xdg" / kind.lower()))
    root = tmp_path / "repo"
    (root / "proj").mkdir(parents=True)
    (root / "proj" / "__init__.py").write_text("")
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "pyproject.toml").write_text(PYPROJECT)
    (root / "naavik-project.yaml").write_text(PROJECT)
    monkeypatch.chdir(root)
    return root


def update(*args) -> int:
    return naavik_cli(["update-requirements", *args])


def made(root) -> Path:
    return root / "requirements" / "missions.txt"


def pins(root):
    return [pin.text for pin in parse_requirements(made(root).read_text(), "r").pins]


def without_uv(tools, **answers):
    (tools.folder / "bin" / "uv").unlink()
    os.environ["PATH"] = os.pathsep.join(
        folder for folder in os.environ["PATH"].split(os.pathsep) if not (Path(folder) / "uv").exists())
    tools.answer(**{"pip": "26.1", "report": REPORT, **answers})


REPORT = [
    {"metadata": {"name": "Alpha", "version": "1.0"}, "is_direct": False},
    {"metadata": {"name": "naavik", "version": "0.5.0"}, "is_direct": True, "download_info": {
        "url": "https://example.org/naavik.git", "vcs_info": {"vcs": "git", "commit_id": SHA}}},
    {"metadata": {"name": "gamma", "version": "2"}, "is_direct": True, "download_info": {
        "url": "https://example.org/gamma.whl", "archive_info": {"hashes": {"sha256": "0" * 64}}}},
]


@pytest.fixture(autouse=True)
def kept_path(monkeypatch):
    monkeypatch.setenv("PATH", os.environ["PATH"])


# Making it --------------------------------------------------------------------------------


def test_the_file_is_made_and_named_in_the_project_file(root, tools, capsys):
    assert update("--yes") == 0
    assert pins(root) == ["alpha==1.0", FRAMEWORK]
    project = (root / "naavik-project.yaml").read_text()
    assert project.startswith("# mine\n")
    assert parse_project(yaml.safe_load(project), "p").mission_file_keys["python_packages"] == {
        "requirements_file": "requirements/missions.txt", "python_version": RUNNING}
    (call,) = tools.calls()
    assert call["tool"] == "uv" and sorted(call["asked"]) == ["alpha>=1", FRAMEWORK]
    before = made(root).read_text()
    capsys.readouterr()
    assert update() == 0 and "is up to date" in capsys.readouterr().out
    assert made(root).read_text() == before


def test_without_consent_nothing_is_written(root, tools, capsys):
    assert update("--dry-run") == 0 and "+alpha==1.0" in capsys.readouterr().out
    assert update() == 1 and "--yes writes it" in capsys.readouterr().out
    assert not made(root).exists() and (root / "naavik-project.yaml").read_text() == PROJECT


@pytest.mark.parametrize("answer, written", [("y", True), ("n", False), (None, False)])
def test_at_a_terminal_it_is_asked(root, tools, monkeypatch, answer, written):
    terminal(monkeypatch, answer)
    assert update() == (0 if written else 1)
    assert made(root).exists() is written


def terminal(monkeypatch, *answers):
    given = iter(answers)

    def ask(question):
        answer = next(given)
        if answer is None:
            raise EOFError
        return answer
    monkeypatch.setattr("sys.stdin.isatty", lambda: True, raising=False)
    monkeypatch.setattr("builtins.input", ask)


def test_the_pins_are_kept_unless_upgraded_and_the_options_are_remembered(root, tools):
    assert update("--yes", "--extra", "all", "--extra-index-url", "https://example.org/simple") == 0
    assert "--extra-index-url https://example.org/simple" in made(root).read_text()
    assert update("--yes") == 0 and update("--yes", "--upgrade") == 0
    _, kept, upgraded = tools.calls()
    assert kept["kept"] == ["alpha==1.0"] and upgraded["kept"] == []
    for call in (kept, upgraded):
        assert "beta" in call["asked"] and "https://example.org/simple" in call["args"]


def test_the_first_time_the_installed_versions_are_preferred_and_differences_told(root, tools, capsys):
    tools.answer(pins=["alpha==1.0", "packaging==1.0", FRAMEWORK])
    assert update("--yes") == 0
    (call,) = tools.calls()
    assert any(line.startswith("packaging==") for line in call["kept"])
    assert not any(line.startswith("naavik==") for line in call["kept"])
    assert "another version than is installed here: packaging" in capsys.readouterr().out


def test_a_file_changed_by_hand_in_its_header_is_made_again(root, tools):
    assert update("--yes") == 0
    good = made(root).read_text()
    made(root).write_text("\n".join([good.splitlines()[0], "# inputs: {}", "alpha==1.0"]) + "\n")
    assert update("--yes") == 0 and made(root).read_text() == good


def test_a_file_written_by_hand_is_never_changed(root, tools, capsys):
    made(root).parent.mkdir()
    made(root).write_text("alpha==0.1\n")
    assert update("--yes") == 2 and "left as it is" in capsys.readouterr().err
    assert made(root).read_text() == "alpha==0.1\n" and tools.calls() == []


# The tools --------------------------------------------------------------------------------


def test_pip_resolves_where_uv_is_not_installed(root, tools, capsys):
    without_uv(tools)
    assert update("--yes") == 0
    assert pins(root) == ["alpha==1.0", f"gamma @ https://example.org/gamma.whl#sha256={'0' * 64}", FRAMEWORK]
    (call,) = tools.calls()
    assert call["tool"] == "pip" and {"--dry-run", "--ignore-installed"} <= set(call["args"])
    output = capsys.readouterr()
    assert "with pip" in output.out + output.err


def test_pip_chooses_again_where_versions_cannot_all_be_kept(root, tools, capsys):
    without_uv(tools, conflict=True)
    assert update("--yes") == 0 and "cannot all be kept" in capsys.readouterr().out
    assert [bool(call["kept"]) for call in tools.calls()] == [True, False]


@pytest.mark.parametrize("version, reason", [(None, "no pip"), ("21.0", "older than 22.2")])
def test_without_a_tool_it_says_what_is_missing(root, tools, capsys, version, reason):
    without_uv(tools, pip=version)
    assert update("--yes") == 2
    error = capsys.readouterr().err
    assert "pip install uv" in error and reason in error and not made(root).exists()


def test_pip_does_not_resolve_for_another_python_or_machine(root, tools, capsys, monkeypatch):
    without_uv(tools)
    (root / "naavik-project.yaml").write_text(PROJECT + "python_packages: {python_version: '3.1'}\n")
    assert update("--yes") == 2 and "not 3.1" in capsys.readouterr().err
    (root / "naavik-project.yaml").write_text(PROJECT)
    monkeypatch.setattr("platform.machine", lambda: "arm64")
    assert update("--yes") == 2 and "not Linux x86_64" in capsys.readouterr().err


@pytest.mark.parametrize("uv", [True, False])
def test_a_tool_that_finds_no_solution_is_not_followed_by_the_other(root, tools, capsys, uv):
    if uv:
        tools.answer(fails=True, pip="26.1")
    else:
        without_uv(tools, fails=True)
    assert update("--yes") == 2 and "no solution" in capsys.readouterr().err
    assert {call["tool"] for call in tools.calls()} == {"uv" if uv else "pip"}


def test_a_local_package_is_refused(root, tools, capsys):
    without_uv(tools, report=[{"metadata": {"name": "x", "version": "1"}, "is_direct": True,
                               "download_info": {"url": "file:///x", "dir_info": {}}}])
    assert update("--yes") == 2 and "could not install" in capsys.readouterr().err


# What it is made from ---------------------------------------------------------------------


@pytest.mark.parametrize("text, reason", [
    (None, "there is no pyproject.toml"), ("[project", "cannot be read"), ("[tool.x]\n", "no [project] table"),
    ('[project]\nname="p"\ndynamic=["dependencies"]\n', "dynamic"),
    ('[project]\nname="p"\ndependencies=["a b"]\n', "not a valid requirement"),
    ('[project]\nname="p"\nrequires-python=">=99"\n', "requires Python"),
    ('[project]\nname="p"\nrequires-python="x"\n', "not a valid specifier"),
])
def test_what_cannot_be_read_is_refused(root, tools, capsys, text, reason):
    (root / "pyproject.toml").unlink() if text is None else (root / "pyproject.toml").write_text(text)
    assert update("--yes") == 2 and reason in capsys.readouterr().err


def test_an_unknown_extra_and_an_unquoted_version_are_refused(root, tools, capsys):
    assert update("--yes", "--extra", "nothing") == 2 and "no extra 'nothing'" in capsys.readouterr().err
    (root / "naavik-project.yaml").write_text(PROJECT + "python_packages: {python_version: 3.12}\n")
    assert update("--yes") == 2 and "quoted" in capsys.readouterr().err


def test_credentials_are_never_written(root, tools, capsys):
    secret = "https://me:secret@example.org/simple"
    assert update("--yes", "--extra-index-url", secret) == 2
    tools.answer(pins=["alpha==1.0", f"beta @ git+https://token@example.org/b.git@{SHA}", FRAMEWORK])
    assert update("--yes") == 2
    assert "holds a name or password" in capsys.readouterr().err and not made(root).exists()


@pytest.mark.parametrize("name", ["../out.txt", "/etc/out.txt"])
def test_a_file_outside_the_repository_is_refused(root, tools, name):
    (root / "naavik-project.yaml").write_text(PROJECT + f"python_packages: {{requirements_file: {name}}}\n")
    assert update("--yes") == 2 and tools.calls() == []


@pytest.mark.parametrize("answer", [["alpha>=1", FRAMEWORK], ["alpha==1.0"]])
def test_what_a_launch_would_refuse_is_not_written(root, tools, answer):
    tools.answer(pins=answer)
    assert update("--yes") == 2 and not made(root).exists()


# naavik itself ----------------------------------------------------------------------------


def installed(tmp_path, monkeypatch, origin):
    """The naavik running, as installed from `origin`."""
    site = tmp_path / "site"
    info = site / "naavik-0.5.0.dist-info"
    info.mkdir(parents=True)
    (info / "METADATA").write_text("Metadata-Version: 2.1\nName: naavik\nVersion: 0.5.0\n")
    if origin is not None:
        (info / "direct_url.json").write_text(origin if isinstance(origin, str) else json.dumps(origin))
    (site / "naavik").symlink_to(Path(naavik.__file__).resolve().parent)
    monkeypatch.syspath_prepend(str(site))


GIT = {"url": "ssh://git@example.org/naavik.git", "vcs_info": {"vcs": "git", "commit_id": SHA}}


@pytest.mark.parametrize("dependencies, asked", [
    (["naavik[vision]>=0.4", "naavik[bridge]"], f"naavik[bridge,vision] @ git+ssh://git@example.org/naavik.git@{SHA}"),
    ([], f"naavik @ git+ssh://git@example.org/naavik.git@{SHA}"),
])
def test_a_range_becomes_the_naavik_running(root, tools, tmp_path, monkeypatch, capsys, dependencies, asked):
    installed(tmp_path, monkeypatch, GIT)
    (root / "pyproject.toml").write_text(f"[project]\nname='p'\ndependencies={json.dumps(dependencies)}\n")
    tools.answer(pins=[f"naavik @ git+ssh://git@example.org/naavik.git@{SHA}"])
    assert update("--yes") == 0
    assert tools.calls()[0]["asked"] == [asked] and "SSH access" in capsys.readouterr().out


def test_a_subdirectory_is_kept(root, tools, tmp_path, monkeypatch):
    installed(tmp_path, monkeypatch, {**GIT, "subdirectory": "py"})
    (root / "pyproject.toml").write_text("[project]\nname='p'\n")
    update("--yes")
    assert tools.calls()[0]["asked"][0].endswith(f"@{SHA}#subdirectory=py")


@pytest.mark.parametrize("origin", [None, "{", {"url": "file:///x", "dir_info": {"editable": True}},
                                    {**GIT, "url": "file:///x"}])
def test_a_naavik_no_host_could_install_is_refused(root, tools, tmp_path, monkeypatch, capsys, origin):
    installed(tmp_path, monkeypatch, origin)
    (root / "pyproject.toml").write_text("[project]\nname='p'\ndependencies=['naavik']\n")
    assert update("--yes") == 2 and "not installed from a Git address" in capsys.readouterr().err
    assert tools.calls() == []                      # the name is never looked up


def test_a_range_the_running_one_is_outside_of_and_two_addresses_are_refused(root, tools, tmp_path, monkeypatch,
                                                                           capsys):
    installed(tmp_path, monkeypatch, GIT)
    (root / "pyproject.toml").write_text("[project]\nname='p'\ndependencies=['naavik>=9']\n")
    assert update("--yes") == 2 and "running is 0.5.0" in capsys.readouterr().err
    (root / "pyproject.toml").write_text(
        f"[project]\nname='p'\ndependencies=['{FRAMEWORK}', '{FRAMEWORK.replace('a' * 40, 'b' * 40)}']\n")
    assert update("--yes") == 2 and "more than one address" in capsys.readouterr().err


def test_in_naaviks_own_repository_it_is_left_out(root, tools, capsys):
    (root / "naavik-project.yaml").write_text("code: {framework_from: this_repository, python_paths: ['.']}\n")
    (root / "pyproject.toml").write_text("[project]\nname='naavik'\ndependencies=['alpha']\n")
    tools.answer(pins=["alpha==1.0"])
    assert update("--yes") == 0 and pins(root) == ["alpha==1.0"]
    tools.answer(pins=["alpha==1.0", FRAMEWORK])
    assert update("--yes") == 2 and "a dependency needs naavik" in capsys.readouterr().err


# init -------------------------------------------------------------------------------------


def init(monkeypatch) -> int:
    monkeypatch.setattr(initializing, "installed_version", lambda: "0.5.0")
    return naavik_cli(["init"])


def test_init_makes_it_for_a_new_project(root, tools, monkeypatch, capsys):
    (root / "naavik-project.yaml").unlink()
    assert init(monkeypatch) == 0 and made(root).exists()
    assert "requirements/missions.txt" in (root / "naavik-project.yaml").read_text()
    assert "python_version" in (root / "naavik-project.yaml").read_text()


def test_init_leaves_a_file_written_by_hand(root, tools, monkeypatch, capsys):
    made(root).parent.mkdir()
    made(root).write_text("by-hand==1\n")
    assert init(monkeypatch) == 0
    assert made(root).read_text() == "by-hand==1\n" and tools.calls() == []


def test_init_leaves_an_existing_project_file_and_says_what_to_add(root, tools, monkeypatch, capsys):
    assert init(monkeypatch) == 0
    assert (root / "naavik-project.yaml").read_text() == PROJECT and made(root).exists()
    assert "+  requirements_file: requirements/missions.txt" in capsys.readouterr().out


@pytest.mark.parametrize("why", ["no pyproject", "fails", "no tool"])
def test_init_goes_on_where_it_cannot_be_made(root, tools, monkeypatch, capsys, why):
    if why == "no pyproject":
        (root / "pyproject.toml").unlink()
    elif why == "fails":
        tools.answer(fails=True)
    else:
        without_uv(tools, pip=None)
    assert init(monkeypatch) == 0
    assert "later: naavik update-requirements" in capsys.readouterr().out and not made(root).exists()


def test_init_says_an_existing_one_is_out_of_date_and_leaves_it(root, tools, monkeypatch, capsys):
    assert update("--yes") == 0
    before = made(root).read_text()
    (root / "pyproject.toml").write_text(PYPROJECT.replace("alpha>=1", "alpha>=2"))
    assert init(monkeypatch) == 0 and "is out of date" in capsys.readouterr().out
    assert made(root).read_text() == before


# Compiling --------------------------------------------------------------------------------


def git(root, *args):
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *args], cwd=root, check=True,
                   capture_output=True)


@pytest.fixture
def committed(tmp_path, tools, monkeypatch):
    """A repository whose mission file uses a made requirements file."""
    data = manifest(environment={"requirements": "requirements/missions.txt", "python": RUNNING})
    root = make_repo(tmp_path, manifest=data, requirements=None, pyproject=PYPROJECT,
                     extra_files={"naavik-project.yaml": PROJECT})
    monkeypatch.chdir(root)
    tools.answer(pins=["alpha==1.0", FRAMEWORK])
    assert update("--yes") == 0
    git(root, "add", "-A"), git(root, "commit", "-qm", "made")
    return root


def site():
    host = profile()
    host["profiles"]["cluster"]["env"]["site_python_identity"]["version"] = f"{RUNNING}.1"
    return host


def change(root, pyproject):
    (root / "pyproject.toml").write_text(pyproject)
    git(root, "commit", "-qam", "change")


def test_a_made_file_compiles_and_an_unrelated_change_keeps_it(committed):
    key = compile_repo(committed, profile_data=site()).plan.environment["key"]
    change(committed, PYPROJECT + "[tool.x]\ny = 1\n")
    assert compile_repo(committed, profile_data=site()).plan.environment["key"] == key


def test_out_of_date_is_refused_where_the_environment_is_built(committed):
    change(committed, PYPROJECT.replace("alpha>=1", "alpha>=2"))
    with pytest.raises(PlanError, match="dependencies in pyproject.toml changed; run: naavik update-requirements"):
        compile_repo(committed, profile_data=site())
    existing = profile(env={"existing": "/env"})
    assert any("out of date" in note for note in compile_repo(committed, profile_data=existing).plan.notes)


def test_another_python_version_is_out_of_date(committed):
    text = (committed / "batch.yaml").read_text().replace(f"python: '{RUNNING}'", "python: '3.1'")
    (committed / "batch.yaml").write_text(text)
    git(committed, "commit", "-qam", "python")
    with pytest.raises(PlanError, match="it is for Python"):
        compile_repo(committed, profile_data=site())


def test_a_changed_header_is_out_of_date(committed):
    (committed / "requirements/missions.txt").write_text(
        "\n".join([(committed / "requirements/missions.txt").read_text().splitlines()[0], FRAMEWORK]) + "\n")
    git(committed, "commit", "-qam", "header")
    with pytest.raises(PlanError, match="header cannot be read"):
        compile_repo(committed, profile_data=site())


def test_a_file_written_by_hand_is_never_out_of_date(committed):
    (committed / "requirements/missions.txt").write_text(f"alpha==1.0\n{FRAMEWORK}\n")
    git(committed, "commit", "-qam", "by hand")
    change(committed, PYPROJECT.replace("alpha>=1", "alpha>=2"))
    compile_repo(committed, profile_data=site())


# Launching --------------------------------------------------------------------------------


@pytest.fixture
def session(committed, tmp_path):
    (committed / "s.yaml").write_text(yaml.safe_dump(TRAINING_CONFIG["sessions"][0]))
    git(committed, "add", "-A"), git(committed, "commit", "-qm", "session")
    change(committed, PYPROJECT.replace("alpha>=1", "alpha>=2"))
    return committed / "s.yaml"


@pytest.fixture
def launch(tmp_path, session):
    hosts = tmp_path / "hosts.yaml"
    host = {"connection": "local", "scheduler": {"builtin": {"gpus": []}},
            "missions_directory": str(tmp_path / "m"), "datasets_directory": str(tmp_path / "d")}
    hosts.write_text(yaml.safe_dump({"default_host": "builds", "hosts": {
        "builds": {**host, "python_environment": {"venv": {"directory": str(tmp_path / "e"), "base_python": "uv"}}},
        "existing": {**host, "python_environment": {"existing": {"path": str(tmp_path / "none")}}}}}))

    def run(*args):
        return naavik_cli(["launch", "--session", str(session), "--hosts-file", str(hosts), *args])
    return run


def stale(root):
    return "alpha==1.0" in made(root).read_text()


def test_at_a_terminal_a_commit_launch_makes_it_and_waits_for_the_commit(committed, launch, tools, monkeypatch, capsys):
    tools.answer(pins=["alpha==2.0", FRAMEWORK])
    terminal(monkeypatch, "y", "y")
    assert launch() == 1 and "commit what was written, then launch again" in capsys.readouterr().out
    assert not stale(committed)


@pytest.mark.parametrize("answers", [("n",), ("y", "n")])
def test_declined_the_launch_is_refused_with_the_reason(committed, launch, tools, monkeypatch, capsys, answers):
    tools.answer(pins=["alpha==2.0", FRAMEWORK])
    terminal(monkeypatch, *answers, *["n"] * 5)
    assert launch() == 2 and "run: naavik update-requirements" in capsys.readouterr().err
    assert stale(committed)


def test_a_working_tree_launch_goes_on_with_what_was_made(committed, launch, tools, monkeypatch, capsys):
    tools.answer(pins=["alpha==2.0", FRAMEWORK])
    terminal(monkeypatch, "y", "y", *["n"] * 5)
    launch("--code-from", "working_tree")
    out = capsys.readouterr()
    assert not stale(committed) and "out of date at" not in out.err and "launch again" not in out.out


@pytest.mark.parametrize("args", [("--yes",), ()])
def test_a_script_is_never_asked(committed, launch, tools, monkeypatch, capsys, args):
    calls = len(tools.calls())
    if args:
        terminal(monkeypatch)                        # asking would fail
    assert launch(*args) == 2 and "run: naavik update-requirements" in capsys.readouterr().err
    assert stale(committed) and len(tools.calls()) == calls


def test_a_host_with_an_existing_environment_is_not_asked_for_it(committed, launch, tools, monkeypatch):
    calls = len(tools.calls())
    terminal(monkeypatch, *["n"] * 5)
    launch("--host", "existing")
    assert stale(committed) and len(tools.calls()) == calls


def test_a_commit_that_is_not_head_is_not_offered(committed, launch, tools, monkeypatch, capsys):
    text = (committed / "naavik-project.yaml").read_text()
    (committed / "naavik-project.yaml").write_text(text + "code_to_run: {commit: {ref: master}}\n")
    git(committed, "branch", "-M", "master"), git(committed, "commit", "-qam", "ref")
    calls = len(tools.calls())
    terminal(monkeypatch, *["n"] * 5)
    assert launch() == 2 and len(tools.calls()) == calls
    assert "Make it" not in capsys.readouterr().out


def test_a_mission_file_is_offered_it_too(committed, launch, tools, tmp_path, monkeypatch, capsys):
    (committed / "m.yaml").write_text(yaml.safe_dump({
        "format_version": 1, "name": "m", "project_file": "naavik-project.yaml", "base": {"config_file": "s.yaml"},
        "jobs": {"j": {"per_experiment": {"gpus": 0}, "recipes": [{"name": "r"}]}}}))
    git(committed, "add", "-A"), git(committed, "commit", "-qm", "mission")
    tools.answer(pins=["alpha==2.0", FRAMEWORK])
    terminal(monkeypatch, "y", "y")
    assert naavik_cli(["launch", str(committed / "m.yaml"), "--hosts-file", str(tmp_path / "hosts.yaml")]) == 1
    assert "launch again" in capsys.readouterr().out and not stale(committed)


def test_a_missing_file_names_the_command(committed, launch, tools, capsys):
    git(committed, "rm", "-q", "requirements/missions.txt"), git(committed, "commit", "-qm", "gone")
    assert launch() == 2 and "`naavik update-requirements` makes it" in capsys.readouterr().err


# The naavik running changes ---------------------------------------------------------------


def stale_framework(root, tools, tmp_path, monkeypatch, pyproject="[project]\nname='p'\ndependencies=['naavik']\n"):
    installed(tmp_path, monkeypatch, GIT)
    (root / "pyproject.toml").write_text(pyproject)
    tools.answer(pins=[f"naavik @ git+{GIT['url']}@{SHA}"])
    assert update("--yes") == 0
    other = json.dumps({**GIT, "vcs_info": {"vcs": "git", "commit_id": "c" * 40}})
    (tmp_path / "site" / "naavik-0.5.0.dist-info" / "direct_url.json").write_text(other)
    tools.answer(pins=[f"naavik @ git+{GIT['url']}@{'c' * 40}"])


def test_a_naavik_installed_since_is_out_of_date_and_pinned_by_an_update(root, tools, tmp_path, monkeypatch):
    stale_framework(root, tools, tmp_path, monkeypatch)
    assert "another naavik than the one running (cccccccccccc)" in needs_update(root)
    assert update("--yes") == 0 and "c" * 40 in made(root).read_text() and SHA not in made(root).read_text()
    assert needs_update(root) is None


def test_an_address_in_pyproject_is_not_called_out_of_date(root, tools, tmp_path, monkeypatch):
    stale_framework(root, tools, tmp_path, monkeypatch,
                    f"[project]\nname='p'\ndependencies=['naavik @ git+{GIT['url']}@{SHA}']\n")
    assert needs_update(root) is None


@pytest.mark.parametrize("change", ["hand", "broken", "not git"])
def test_where_nothing_can_be_compared_it_is_not_called_out_of_date(root, tools, tmp_path, monkeypatch, change):
    stale_framework(root, tools, tmp_path, monkeypatch)
    text = made(root).read_text()
    if change == "hand":
        made(root).write_text("\n".join(text.splitlines()[2:]) + "\n")
    elif change == "broken":
        made(root).write_text(text + "x>=1\n")
    else:
        (tmp_path / "site" / "naavik-0.5.0.dist-info" / "direct_url.json").unlink()
    assert needs_update(root) is None
