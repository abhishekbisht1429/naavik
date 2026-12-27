"""A new session file is checked before it is written (`plan_new_session`):
each problem on the field it is about, the components package asked of the
project's code, and nothing written while any is left (`new_session_file`)."""

import subprocess
from pathlib import Path

import pytest

from naavik.config_files.new_files import new_session_file, plan_new_session
from naavik.launcher.errors import PlanError

SETTINGS = {"rng_seed": 0, "sessions_dir": "runs", "components_package": "project.components",
            "max_iterations": 10}


@pytest.fixture
def root(tmp_path) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    return tmp_path


def _no_such_package(session_type, package):
    return None if package == "project.components" else f"cannot import the components package {package}"


def test_a_valid_new_session_can_be_written_where_it_goes(root):
    plan = plan_new_session(root, "vit/small", SETTINGS, check_package=_no_such_package)

    assert plan.saveable
    assert (plan.field_problems, plan.problems) == ({}, ())
    assert plan.path == root / "campaigns/scratch/sessions/vit/small.yaml"
    assert not plan.path.exists()


def test_a_components_package_the_project_cannot_import_is_refused_on_its_field(root):
    settings = {**SETTINGS, "components_package": "nowhere.components"}

    plan = plan_new_session(root, "small", settings, check_package=_no_such_package)

    assert not plan.saveable
    assert plan.field_problems == {
        "session_config.components_package": ("cannot import the components package nowhere.components",)}
    with pytest.raises(PlanError) as refused:
        new_session_file(root, "small", settings, check_package=_no_such_package)
    [problem] = refused.value.located
    assert problem.location.path == ("session_config", "components_package")
    assert not (root / "campaigns").exists()


def test_each_field_says_its_own_problem(root):
    (root / "campaigns/scratch/sessions").mkdir(parents=True)
    (root / "campaigns/scratch/campaign.yaml").write_text("description: scratch\n")
    (root / "campaigns/scratch/sessions/taken.yaml").write_text("x: 1\n")
    settings = {"rng_seed": "zero", "sessions_dir": "", "components_package": "project.components",
                "max_iterations": -1}

    plan = plan_new_session(root, "taken", settings, session_type="nonsense", check_package=_no_such_package)

    assert set(plan.field_problems) == {"name", "session_type", "session_config.rng_seed",
                                        "session_config.sessions_dir", "session_config.max_iterations"}
    assert "already exists" in plan.field_problems["name"][0]
    assert "not registered" in plan.field_problems["session_type"][0]
    assert plan.field_problems["session_config.rng_seed"] == ("session_config.rng_seed must be an integer",)


def test_a_name_leaving_the_folder_and_a_missing_campaign_are_said_on_their_fields(root):
    assert "name" in plan_new_session(root, "../out", SETTINGS).field_problems
    assert "name" in plan_new_session(root, "", SETTINGS).field_problems
    plan = plan_new_session(root, "small", SETTINGS, campaign="nowhere")
    assert list(plan.field_problems) == ["campaign"] and plan.path is None


def test_the_package_is_asked_only_once_the_rest_is_valid(root):
    asked = []

    def check(session_type, package):
        asked.append((session_type, package))

    plan_new_session(root, "small", {**SETTINGS, "max_iterations": "ten"}, check_package=check)
    assert asked == []
    plan_new_session(root, "small", SETTINGS, session_type="analysis", check_package=check)
    assert asked == [("analysis", "project.components")]


def test_a_length_given_twice_or_an_unknown_field_is_said(root):
    plan = plan_new_session(root, "small", {**SETTINGS, "epochs": 2, "colour": "red"})

    assert "session_config.colour" in plan.field_problems
    assert "exactly one of max_iterations, epochs" in plan.field_problems["session_config.epochs"][0]
    assert plan.field_problems["session_config.max_iterations"] == plan.field_problems["session_config.epochs"]


def _package(root, folder):
    (root / folder).mkdir(parents=True)
    (root / folder / "__init__.py").write_text("")
    (root / folder / "losses.py").write_text("")


@pytest.mark.parametrize("written, named", [
    ("src/my_project/components", "my_project.components"),
    ("src/my_project/components/", "my_project.components"),
    ("src/my_project/components/losses.py", "my_project.components.losses"),
    ("src/my_project/components/__init__.py", "my_project.components"),
    ("my_project.components", "my_project.components"),
])
def test_a_components_package_written_as_a_path_is_written_as_its_dotted_name(root, written, named):
    (root / "naavik-project.yaml").write_text("code:\n  python_paths: [src]\n")
    _package(root, "src/my_project/components")
    asked = []

    def check(session_type, package):
        asked.append(package)

    settings = {**SETTINGS, "components_package": written}
    plan = plan_new_session(root, "small", settings, check_package=check)

    assert plan.saveable and asked == [named]
    assert plan.session_config["components_package"] == named
    saved = new_session_file(root, "small", settings, check_package=check)
    assert f"components_package: {named}\n" in Path(saved.path).read_text()


def test_without_python_paths_a_path_is_named_from_the_repository_root(root):
    _package(root, "tools/components")

    plan = plan_new_session(root, "small", {**SETTINGS, "components_package": "tools/components"})

    assert plan.session_config["components_package"] == "tools.components"


@pytest.mark.parametrize("written, said", [
    ("src/missing", "neither a dotted module name nor a folder or .py file"),
    ("src/", "is not a module inside the repository (code.python_paths: src)"),
    ("src/my-project", "is a folder without __init__.py"),
    ("src/my-project/losses.py", "is not importable as a module"),
])
def test_a_path_that_names_no_module_is_refused_on_its_field(root, written, said):
    (root / "naavik-project.yaml").write_text("code:\n  python_paths: [src]\n")
    (root / "src/my-project").mkdir(parents=True)
    (root / "src/my-project/losses.py").write_text("")

    plan = plan_new_session(root, "small", {**SETTINGS, "components_package": written},
                            check_package=_no_such_package)

    [message] = plan.field_problems["session_config.components_package"]
    assert said in message


def test_a_new_analysis_session_takes_no_run_length(root):
    settings = {name: value for name, value in SETTINGS.items() if name != "max_iterations"}

    plan = plan_new_session(root, "probe", settings, session_type="analysis", check_package=_no_such_package)
    assert plan.saveable, (plan.field_problems, plan.problems)
    # A training session still gives exactly one.
    assert "session_config.max_iterations" in plan_new_session(root, "probe", settings).field_problems

    # One given all the same is not written: its session would not use it.
    written = new_session_file(root, "probe", SETTINGS, session_type="analysis", check_package=_no_such_package)
    assert "max_iterations" not in (root / written.path).read_text()
