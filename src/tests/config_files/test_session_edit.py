"""Editing a session without its files: each change placed in the file it
belongs to, whom it reaches, every affected session checked, and all the
files written or none. New session files where the project says."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from naavik.config_files import writing
from naavik.config_files.new_files import new_session_file, project_layout
from naavik.config_files.session_edit import (
    SHARED,
    THIS_SESSION,
    SessionChange,
    plan_session_edit,
    save_session_edit,
    start_session_edit,
)
from naavik.launcher.config.schema import Layout
from naavik.launcher.errors import PlanError
from naavik.session.registry import registered_session_types

SETTINGS = {"rng_seed": 0, "sessions_dir": "runs", "max_iterations": 2, "device": "cpu",
            "components_package": "naavik.components.builtin"}


def _repository(tmp_path: Path, files: dict[str, str]) -> Path:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    return tmp_path


def _session(*includes: str, own: str = "") -> str:
    settings = ", ".join(f"{key}: {value}" for key, value in SETTINGS.items())
    return f"includes: [{', '.join(includes)}]\nsession_config: {{{settings}}}\n{own}"


@pytest.fixture
def shared(tmp_path):
    """Two sessions including one fragment, and a mission running one."""
    return _repository(tmp_path, {
        "common/checkpoints.yaml": "# kept\ncheckpointer:\n  checkpoint_every: 10  # often\n",
        "a.yaml": _session("common/checkpoints.yaml"),
        "b.yaml": _session("common/checkpoints.yaml"),
        "alone.yaml": _session(own="checkpointer: {checkpoint_every: 5}\n")[len("includes: []\n"):],
    })


def _change(value, scope=THIS_SESSION, path="checkpointer.checkpoint_every"):
    return SessionChange({"path": path, "value": value}, scope)


def test_a_change_for_this_session_goes_to_its_own_file(shared):
    edit = start_session_edit(shared / "alone.yaml").with_changes([_change(20)])

    plan = plan_session_edit(edit, root=shared)

    (placed,) = plan.placed
    assert placed.file == str(shared / "alone.yaml") and placed.shared_with == ()
    assert list(plan.would_write) == [str(shared / "alone.yaml")]
    assert plan.saveable and plan.checks == {str(shared / "alone.yaml"): ()}


def test_a_shared_change_goes_where_the_value_is_set_and_says_whom_it_reaches(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([_change(20, SHARED)])

    plan = plan_session_edit(edit, root=shared)

    fragment = str(shared / "common/checkpoints.yaml")
    assert plan.placed[0].file == fragment and plan.placed[0].shared_with == (str(shared / "b.yaml"),)
    assert plan.placed[0].index == 0
    assert plan.would_write[fragment].decode() == "# kept\ncheckpointer:\n  checkpoint_every: 20  # often\n"
    assert list(plan.checks) == [str(shared / "a.yaml"), str(shared / "b.yaml")]


def test_saving_writes_every_file_of_the_plan(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        _change(20, SHARED), _change(3, path="session_config.max_iterations")])

    written = save_session_edit(edit, root=shared)

    assert [source.path for source in written] == [str(shared / "common/checkpoints.yaml"), str(shared / "a.yaml")]
    assert "checkpoint_every: 20  # often" in (shared / "common/checkpoints.yaml").read_text()
    assert "max_iterations: 3" in (shared / "a.yaml").read_text()
    assert "max_iterations: 2" in (shared / "b.yaml").read_text()


def test_a_value_only_this_session_sets_is_changed_there_either_way(shared):
    edit = start_session_edit(shared / "alone.yaml").with_changes([_change(8, SHARED)])

    plan = plan_session_edit(edit, root=shared)

    assert plan.placed[0].file == str(shared / "alone.yaml") and plan.placed[0].shared_with == ()


def test_a_new_value_shared_goes_to_the_sessions_own_file(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        _change(4, SHARED, path="session_config.log_every")])

    plan = plan_session_edit(edit, root=shared, check=False)

    assert plan.placed[0].file == str(shared / "a.yaml") and plan.checks == {}


def test_removing_an_included_value_for_this_session_only_is_refused(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        SessionChange({"path": "checkpointer.checkpoint_every", "remove": True})])

    plan = plan_session_edit(edit, root=shared)

    (problem,) = plan.problems
    assert "common/checkpoints.yaml" in problem.message and "'shared'" in problem.message
    assert not plan.saveable and plan.would_write == {}


def test_removing_an_included_component_for_everyone_goes_to_its_fragment(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        SessionChange({"component": "checkpointer", "remove": True}, SHARED)])

    plan = plan_session_edit(edit, root=shared, check=False)

    assert plan.placed[0].file == str(shared / "common/checkpoints.yaml")
    assert "checkpointer" not in plan.would_write[str(shared / "common/checkpoints.yaml")].decode()


def test_a_shared_change_of_a_value_several_files_set_is_refused(tmp_path):
    root = _repository(tmp_path, {
        "common/checkpoints.yaml": "checkpointer: {checkpoint_every: 10}\n",
        "a.yaml": _session("common/checkpoints.yaml", own="checkpointer: {keep_last: 2}\n"),
    })
    edit = start_session_edit(root / "a.yaml").with_changes([
        SessionChange({"path": "checkpointer", "value": {"checkpoint_every": 1}}, SHARED)])

    (problem,) = plan_session_edit(edit, root=root).problems

    assert "several files" in problem.message


def test_a_change_that_cannot_be_read_is_refused(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        _change(1, scope="everywhere"), SessionChange({"value": 1})])

    problems = plan_session_edit(edit, root=shared).problems

    assert [problem.message.split(":")[0] for problem in problems][:1] == ["changes[0]"]
    assert "everywhere" in problems[0].message and len(problems) == 2


def test_a_change_the_session_refuses_is_refused(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        SessionChange({"path": "session_config.max_iterations", "value": "${x}"})])

    assert plan_session_edit(edit, root=shared).problems


def test_a_shared_change_this_session_hides_with_its_own_is_refused(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        _change(1), SessionChange({"path": "checkpointer", "value": {"checkpoint_every": 2}}, SHARED)])

    (problem,) = plan_session_edit(edit, root=shared).problems

    assert "checkpointer comes from" in problem.message


def test_a_change_that_breaks_another_session_is_checked_there_and_not_saved(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        SessionChange({"path": "checkpointer.checkpoint_every", "remove": True}, SHARED)])

    plan = plan_session_edit(edit, root=shared)

    assert all(plan.checks[str(shared / name)] for name in ("a.yaml", "b.yaml"))
    with pytest.raises(PlanError, match="checkpoint_every"):
        save_session_edit(edit, root=shared)
    assert "checkpoint_every: 10" in (shared / "common/checkpoints.yaml").read_text()


def test_work_in_progress_is_saved_when_asked_whatever_the_checks_say(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        SessionChange({"path": "checkpointer.checkpoint_every", "remove": True}, SHARED)])

    plan = plan_session_edit(edit, root=shared)
    save_session_edit(edit, root=shared, allow_invalid_sessions=True)

    assert plan.writable and not plan.saveable
    assert "checkpoint_every" not in (shared / "common/checkpoints.yaml").read_text()


def test_an_affected_session_that_no_longer_loads_is_reported(tmp_path):
    root = _repository(tmp_path, {
        "common/checkpoints.yaml": "checkpointer: {checkpoint_every: 10}\n",
        "a.yaml": _session("common/checkpoints.yaml"),
        "b.yaml": _session("common/checkpoints.yaml", "missing.yaml"),
    })
    edit = start_session_edit(root / "a.yaml").with_changes([_change(3, SHARED)])

    checks = plan_session_edit(edit, root=root).checks

    assert checks[str(root / "a.yaml")] == () and "missing.yaml" in checks[str(root / "b.yaml")][0]


def test_a_file_the_caller_may_not_write_stops_the_save_before_anything_is_written(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([
        _change(20, SHARED), _change(3, path="session_config.max_iterations")])

    def may_write(file):
        if file.endswith("checkpoints.yaml"):
            raise PermissionError(file)

    with pytest.raises(PermissionError):
        save_session_edit(edit, root=shared, may_write=may_write)
    assert "max_iterations: 2" in (shared / "a.yaml").read_text()


def test_an_edit_of_files_changed_since_it_started_is_refused(shared):
    edit = start_session_edit(shared / "a.yaml").with_changes([_change(20, SHARED)])
    (shared / "common/checkpoints.yaml").write_text("checkpointer: {checkpoint_every: 30}\n")

    plan = plan_session_edit(edit, root=shared)

    assert plan.problems and plan.problems[0].kind.name == "CONFLICT" and plan.placed == ()
    with pytest.raises(PlanError):
        save_session_edit(edit, root=shared)
    assert "30" in (shared / "common/checkpoints.yaml").read_text()


def test_files_are_written_all_or_none(tmp_path):
    first, second = tmp_path / "first.yaml", tmp_path / "second.yaml"
    first.write_text("a: 1\n")
    second.write_text("b: 1\n")
    import hashlib
    sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()  # noqa: E731

    with pytest.raises(PlanError):
        writing.replace_files({str(first): (b"a: 2\n", sha(first)), str(second): (b"b: 2\n", "0" * 64)})

    assert first.read_text() == "a: 1\n" and sorted(tmp_path.iterdir()) == [first, second]
    with pytest.raises(FileNotFoundError):     # the second cannot be written at all
        writing.replace_files({str(first): (b"a: 2\n", sha(first)), str(tmp_path / "gone/c.yaml"): (b"c\n", None)})
    assert first.read_text() == "a: 1\n" and sorted(tmp_path.iterdir()) == [first, second]

    written = writing.replace_files({str(first): (b"a: 2\n", sha(first)), str(second): (b"b: 2\n", sha(second))})
    assert first.read_text() == "a: 2\n" and second.read_text() == "b: 2\n"
    assert written[str(first)] == sha(first)


def test_new_sessions_go_where_the_project_layout_says(tmp_path):
    root = _repository(tmp_path, {})
    assert project_layout(root) == Layout("configs", "missions")
    (root / "naavik-project.yaml").write_text("layout: {campaigns: experiments/campaigns}\n")

    written = new_session_file(root, "vit/v1.2", SETTINGS, session_type="analysis")

    assert written.path == str(root / "experiments/campaigns/scratch/sessions/vit/v1.2.yaml")
    assert Path(written.path).read_text().startswith("session_type: analysis\nsession_config:\n")
    import hashlib
    assert written.sha256 == hashlib.sha256(Path(written.path).read_bytes()).hexdigest()
    assert "session_type" not in Path(new_session_file(root, "plain", SETTINGS).path).read_text()


def test_a_new_session_the_caller_may_not_write_is_not_written(tmp_path):
    root = _repository(tmp_path, {})

    def may_write(file):
        raise PermissionError(file)

    with pytest.raises(PermissionError):
        new_session_file(root, "kept_out", SETTINGS, may_write=may_write)
    assert not (root / "campaigns").exists()


@pytest.mark.parametrize("name, settings, session_type, error", [
    ("../outside", SETTINGS, None, "inside the sessions folder"),
    ("/absolute", SETTINGS, None, "inside the sessions folder"),
    ("partial", {"rng_seed": 0}, None, "Missing required"),
    ("typed", SETTINGS, "nonexistent", "not registered"),
])
def test_a_new_session_the_framework_would_refuse_is_not_written(tmp_path, name, settings, session_type, error):
    root = _repository(tmp_path, {})

    with pytest.raises(PlanError, match=error):
        new_session_file(root, name, settings, session_type=session_type)

    assert not (root / "configs").exists()


def test_a_new_session_never_replaces_a_file(tmp_path):
    root = _repository(tmp_path, {"campaigns/scratch/campaign.yaml": "",
                                  "campaigns/scratch/sessions/taken.yaml": "kept: true\n"})

    with pytest.raises(PlanError, match="already exists"):
        new_session_file(root, "taken", SETTINGS)

    assert (root / "campaigns/scratch/sessions/taken.yaml").read_text() == "kept: true\n"


@pytest.mark.parametrize("layout", ["{sessions: /abs}", "{missions: ../up}", "{sessions: .git/hooks}",
                                    "{sessions: 3}", "{other: x}", "[x]"])
def test_a_layout_outside_the_repository_is_refused(tmp_path, layout):
    root = _repository(tmp_path, {"naavik-project.yaml": f"layout: {layout}\n"})

    with pytest.raises(PlanError, match="layout"):
        project_layout(root)


def test_the_registered_session_types_are_listed():
    assert {"training", "analysis"} <= set(registered_session_types())
