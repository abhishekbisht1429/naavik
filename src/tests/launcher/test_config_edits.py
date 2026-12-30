"""An edit is a base session file plus overrides: `resolve` makes the
session, says where each value comes from and how the base wrote it, and
reports a conflict when the base changed; `overrides_between` turns an
edited session back into the fewest overrides."""

from __future__ import annotations

import copy
import re

import pytest
import yaml

from naavik.config_files import load_session
from naavik.launcher.config.edits import (
    Origin,
    ScalarText,
    overrides_between,
    resolve,
    scalar_text,
    scalar_texts,
    scalar_value,
    start_edit,
)
from naavik.launcher.errors import ProblemKind

BASE = """\
includes: [model.yaml]
session_config:
  max_iterations: 10
  sessions_dir: ./runs
optimizer:
  optimizer: {name: AdamW, kwargs: {lr: 3e-4}}
  param_groups:
    - {match: backbone.*, kwargs: {lr: 1.0e-5}}
    - {match: [head.*, "*.bias"], kwargs: {lr: 1e-3}}
hooks:
  checkpointer: {checkpoint_every: 100}
"""
MODEL = """\
model: {depth: 12, width: 384}
session_config: {rng_seed: 0}
"""


@pytest.fixture
def base(tmp_path):
    (tmp_path / "model.yaml").write_text(MODEL)
    (tmp_path / "base.yaml").write_text(BASE)
    return tmp_path / "base.yaml"


def resolved(base, *overrides):
    return resolve(start_edit(base, overrides=overrides))


def param_groups_key(component, path):
    return "match" if (component, path) == ("optimizer", ("param_groups",)) else None


# resolve -------------------------------------------------------------------------------------


def test_without_overrides_the_edit_is_its_base_and_names_each_values_file(base, tmp_path):
    result = resolved(base)
    assert result.session == load_session(base).session and result.problems == ()
    model = str((tmp_path / "model.yaml").resolve())
    assert result.origins[("model", "depth")] == Origin("base", file=model)
    assert result.origins[("session_config", "rng_seed")] == Origin("base", file=model)
    assert result.origins[("session_config", "max_iterations")].file == str(base.resolve())
    assert result.origins[("hooks", "checkpointer", "checkpoint_every")].file == str(base.resolve())


def test_a_file_overriding_its_include_is_the_origin(tmp_path):
    (tmp_path / "model.yaml").write_text(MODEL)
    (tmp_path / "base.yaml").write_text("includes: [model.yaml]\nmodel: {depth: 6}\n")
    result = resolved(tmp_path / "base.yaml")
    assert result.session["model"] == {"depth": 6, "width": 384}
    assert result.origins[("model", "depth")].file == str((tmp_path / "base.yaml").resolve())
    assert result.origins[("model", "width")].file == str((tmp_path / "model.yaml").resolve())


def test_the_base_scalars_keep_their_text(base):
    texts = resolved(base).texts
    assert texts[("optimizer", "optimizer", "kwargs", "lr")] == ScalarText("3e-4", "float")
    assert texts[("optimizer", "param_groups", 0, "kwargs", "lr")] == ScalarText("1.0e-5", "float")
    assert texts[("optimizer", "param_groups", 1, "match", 1)] == ScalarText("*.bias", "str")
    assert texts[("model", "depth")] == ScalarText("12", "int")


def test_overrides_set_add_and_remove_and_say_so(base):
    result = resolved(
        base,
        {"component": "optimizer", "path": "optimizer.kwargs.lr", "value": 1e-4},
        {"component": "checkpointer", "path": "checkpoint_first", "value": True},
        {"component": "optimizer", "path": "param_groups[match=backbone.*].kwargs", "value": {"lr": 0.0}},
        {"path": "session_config.rng_seed", "remove": True},
        {"component": "model", "remove": True},
    )
    assert result.problems == ()
    session = result.session
    assert session["optimizer"]["optimizer"]["kwargs"]["lr"] == 1e-4
    assert session["hooks"]["checkpointer"] == {"checkpoint_every": 100, "checkpoint_first": True}
    assert session["optimizer"]["param_groups"][0]["kwargs"] == {"lr": 0.0}
    assert "rng_seed" not in session["session_config"] and "model" not in session
    origins = result.origins
    assert origins[("optimizer", "optimizer", "kwargs", "lr")] == Origin("override", override=0)
    assert origins[("hooks", "checkpointer", "checkpoint_first")] == Origin("override", override=1)
    assert origins[("optimizer", "param_groups", 0, "kwargs", "lr")] == Origin("override", override=2)
    assert not any(path[0] == "model" for path in origins)
    assert ("session_config", "rng_seed") not in origins
    assert ("optimizer", "optimizer", "kwargs", "lr") not in result.texts


def test_the_framework_owns_the_sessions_dir_of_a_mission_but_not_of_a_direct_run(base):
    edit = start_edit(base)
    assert resolve(edit).origins[("session_config", "sessions_dir")] == Origin("framework")
    assert resolve(edit, owned=()).origins[("session_config", "sessions_dir")].kind == "base"


@pytest.mark.parametrize(("override", "message"), [
    ({"component": "optimizer", "path": "param_groups[match=decoder.*].kwargs.lr", "value": 1},
     r"overrides\[0\]: optimizer: .*has no item with match = 'decoder.\*'"),
    ({"path": "session_config.max_iterations.x", "value": 1}, "is 10, not a mapping"),
    ({"component": "missing_component", "path": "x", "value": 1}, "is not listed"),
    ({"path": "session_config.nothing_here", "remove": True}, "has no 'nothing_here' to remove"),
    ({"path": "session_config.note", "value": "${oops}"}, "interpolation"),
])
def test_an_override_that_cannot_apply_is_a_problem(base, override, message):
    result = resolved(base, override)
    assert len(result.problems) == 1 and not result.conflict
    assert result.problems[0].kind is ProblemKind.INVALID_VALUE
    assert re.search(message, result.problems[0].message), result.problems[0].message


def test_an_override_names_its_place_in_the_edit(base):
    result = resolved(base, {"path": "session_config.max_iterations", "value": 5},
                      {"path": "session_config.max_iterations.x", "value": 1})
    assert result.problems[0].location.as_json() == {"file": None, "path": ["overrides", 1]}


def test_two_overrides_of_one_address_are_a_problem(base):
    result = resolved(base, {"path": "session_config.max_iterations", "value": 5},
                      {"path": "session_config.max_iterations", "value": 6})
    assert "addressed twice" in result.problems[0].message


@pytest.mark.parametrize("change", ["base", "include", "new include", "dropped include"])
def test_a_changed_base_is_a_conflict(base, tmp_path, change):
    edit = start_edit(base, overrides=[{"path": "session_config.max_iterations", "value": 5}])
    if change == "base":
        base.write_text(BASE.replace("max_iterations: 10", "max_iterations: 20"))
    elif change == "include":
        (tmp_path / "model.yaml").write_text(MODEL.replace("depth: 12", "depth: 6"))
    elif change == "new include":
        (tmp_path / "data.yaml").write_text("data_manager: {batch_size: 8}\n")
        base.write_text(BASE.replace("[model.yaml]", "[model.yaml, data.yaml]"))
    else:
        base.write_text(BASE.replace("includes: [model.yaml]\n", ""))
    result = resolve(edit)
    assert result.conflict
    named = {"base": "base.yaml has changed", "include": "model.yaml has changed",
             "new include": "data.yaml is now included",
             "dropped include": "model.yaml is no longer included"}[change]
    messages = [problem.message for problem in result.problems if problem.kind is ProblemKind.CONFLICT]
    assert any(named in message and "since the edit started" in message for message in messages), messages
    assert result.session["session_config"]["max_iterations"] == 5     # still resolved, now


# scalars as text -----------------------------------------------------------------------------


@pytest.mark.parametrize(("value", "text"), [
    (None, ScalarText("null", "null")), (True, ScalarText("true", "bool")),
    (3, ScalarText("3", "int")), (0.0003, ScalarText("0.0003", "float")),
    ("3e-4", ScalarText("3e-4", "str")), ("true", ScalarText("true", "str")),
])
def test_a_scalar_round_trips_through_its_text(value, text):
    assert scalar_text(value) == text
    assert scalar_value(text) == value and type(scalar_value(text)) is type(value)


def test_a_scalars_text_is_read_as_a_session_file_reads_it():
    assert scalar_value(ScalarText("3e-4", "float")) == pytest.approx(3e-4)
    assert scalar_value(ScalarText("1_000", "int")) == 1000


@pytest.mark.parametrize(("text", "message"), [
    (ScalarText("yes", "int"), "reads as bool, not int"),
    (ScalarText("[1, 2]", "int"), "reads as list, not int"),
    (ScalarText("{a: ", "int"), "is not a YAML scalar"),
])
def test_a_text_that_does_not_read_as_its_tag_is_refused(text, message):
    with pytest.raises(ValueError, match=message):
        scalar_value(text)


def test_a_tag_is_one_of_the_scalar_tags_and_a_container_has_no_text():
    with pytest.raises(ValueError, match="tag must be one of"):
        ScalarText("1", "number")
    with pytest.raises(TypeError, match="is not a scalar"):
        scalar_text([1])


def test_the_texts_tags_are_the_types_a_session_file_loads_as(base):
    session = load_session(base).session
    for path, text in scalar_texts(base.read_bytes()).items():
        value = session
        for key in path:
            value = value[key]
        assert type(scalar_value(text)) is type(value), path


def test_the_earlier_sessions_form_is_read_as_its_entry():
    texts = scalar_texts(b"sessions:\n  - session_config: {max_iterations: 3}\n")
    assert texts == {("session_config", "max_iterations"): ScalarText("3", "int")}
    assert scalar_texts(b"") == {}


# overrides_between ---------------------------------------------------------------------------


def edited_by(session, change):
    edited = copy.deepcopy(session)
    change(edited)
    return edited


CHANGES = {
    "a scalar": lambda s: s["optimizer"]["optimizer"]["kwargs"].update(lr=1e-4),
    "a new key": lambda s: s["session_config"].update(note="probe"),
    "a removed key": lambda s: s["session_config"].pop("rng_seed"),
    "a grouped component's value": lambda s: s["hooks"]["checkpointer"].update(checkpoint_every=5),
    "a new component": lambda s: s.update(timer={"call_every": 10}),
    "a removed grouped component": lambda s: s["hooks"].pop("checkpointer"),
    "a removed component": lambda s: s.pop("model"),
    "a keyed item's value": lambda s: s["optimizer"]["param_groups"][1]["kwargs"].update(lr=0.1),
    "a removed keyed item": lambda s: s["optimizer"]["param_groups"].pop(0),
    "reordered keyed items": lambda s: s["optimizer"]["param_groups"].reverse(),
    "an added keyed item": lambda s: s["optimizer"]["param_groups"].append({"match": "x.*"}),
    "a component's value replaced by another type": lambda s: s["model"].update(depth=[1, 2]),
    "a null entry": lambda s: s.update(model=None),
}


@pytest.mark.parametrize("change", CHANGES, ids=list(CHANGES))
def test_overrides_between_round_trip_through_resolve(base, change):
    session = load_session(base).session
    edited = edited_by(session, CHANGES[change])
    overrides = overrides_between(session, edited, item_key=param_groups_key)
    result = resolve(start_edit(base, overrides=overrides), owned=())
    assert result.problems == ()
    assert result.session == edited


def test_unchanged_sessions_need_no_overrides(base):
    session = load_session(base).session
    assert overrides_between(session, copy.deepcopy(session)) == []


def test_a_keyed_item_is_addressed_by_its_key(base):
    session = load_session(base).session
    edited = edited_by(session, CHANGES["a keyed item's value"])
    assert overrides_between(session, edited, item_key=param_groups_key) == [{
        "component": "optimizer",
        "path": ["param_groups", {"match": ["head.*", "*.bias"]}, "kwargs", "lr"], "value": 0.1}]
    removed = edited_by(session, CHANGES["a removed keyed item"])
    assert overrides_between(session, removed, item_key=param_groups_key) == [{
        "component": "optimizer", "path": ["param_groups", {"match": "backbone.*"}], "remove": True}]


def test_a_list_without_a_key_is_replaced_whole(base):
    session = load_session(base).session
    edited = edited_by(session, CHANGES["a keyed item's value"])
    (override,) = overrides_between(session, edited)
    assert override["path"] == ["param_groups"] and override["value"] == edited["optimizer"]["param_groups"]


def test_a_reordered_or_grown_keyed_list_is_replaced_whole(base):
    session = load_session(base).session
    for change in ("reordered keyed items", "an added keyed item"):
        (override,) = overrides_between(session, edited_by(session, CHANGES[change]),
                                        item_key=param_groups_key)
        assert override["path"] == ["param_groups"]


def test_items_sharing_a_key_value_are_replaced_whole(base):
    session = load_session(base).session
    session["optimizer"]["param_groups"][1]["match"] = "backbone.*"
    edited = edited_by(session, lambda s: s["optimizer"]["param_groups"][1]["kwargs"].update(lr=0.5))
    (override,) = overrides_between(session, edited, item_key=param_groups_key)
    assert override["path"] == ["param_groups"]


@pytest.mark.parametrize("key", [3, "a[b]", ""])
def test_a_key_an_address_cannot_name_is_refused(base, key):
    session = load_session(base).session
    edited = edited_by(session, lambda s: s["session_config"].update({key: 1}))
    with pytest.raises(ValueError, match="cannot be addressed by an override"):
        overrides_between(session, edited)


def test_an_edits_overrides_are_kept_as_a_recipe_would_write_them(base, tmp_path):
    session = load_session(base).session
    edited = edited_by(session, CHANGES["a keyed item's value"])
    overrides = overrides_between(session, edited, item_key=param_groups_key)
    written = tmp_path / "overrides.yaml"
    written.write_text(yaml.safe_dump(overrides))
    edit = start_edit(base).with_overrides(yaml.safe_load(written.read_text()))
    assert resolve(edit).session == edited


def test_an_override_adding_new_keys_or_removing_inside_an_item_is_traced(base):
    result = resolved(base,
                      {"path": "session_config.notes.first", "value": "a"},
                      {"component": "optimizer", "path": "param_groups.1.kwargs.lr", "remove": True})
    assert result.problems == ()
    assert result.origins[("session_config", "notes", "first")] == Origin("override", override=0)
    assert result.session["optimizer"]["param_groups"][1]["kwargs"] == {}
    assert ("optimizer", "param_groups", 1, "kwargs", "lr") not in result.origins


def test_a_component_written_as_a_plain_value_has_nothing_to_remove(tmp_path):
    (tmp_path / "base.yaml").write_text("session_config: {}\ntimer: 5\n")
    result = resolved(tmp_path / "base.yaml", {"component": "timer", "path": "call_every", "remove": True})
    assert "the timer entry has no keys to remove" in result.problems[0].message


def test_a_base_in_the_earlier_sessions_form_is_edited_as_its_entry(tmp_path):
    (tmp_path / "base.yaml").write_text("sessions:\n  - session_config: {max_iterations: 3}\n")
    result = resolved(tmp_path / "base.yaml", {"path": "session_config.max_iterations", "value": 4})
    assert result.session == {"session_config": {"max_iterations": 4}}
    assert result.origins[("session_config", "max_iterations")] == Origin("override", override=0)


def test_an_unchanged_null_entry_needs_no_override():
    session = {"session_config": {}, "timer": None}
    assert overrides_between(session, copy.deepcopy(session)) == []


def test_the_edit_model_speaks_json():
    assert ScalarText("3e-4", "float").as_json() == {"text": "3e-4", "tag": "float"}
    assert Origin("override", override=2).as_json() == {"kind": "override", "file": None, "override": 2}


# save_session_file ---------------------------------------------------------------------------

import hashlib  # noqa: E402

from naavik.launcher.config.edits import save_session_file  # noqa: E402
from naavik.launcher.errors import PlanError  # noqa: E402

COMMENTED = """\
# The probe's base session.
includes: [model.yaml]
session_config:
  max_iterations: 10   # short
  sessions_dir: ./runs
optimizer:
  optimizer: {name: AdamW, kwargs: {lr: 3e-4}}  # paper's value
  param_groups:
    - {match: backbone.*, kwargs: {lr: 1.0e-5}}
hooks:
  checkpointer: {checkpoint_every: 100}
"""


@pytest.fixture
def commented(tmp_path):
    (tmp_path / "model.yaml").write_text(MODEL + "layers: [1, 2, 3]\n")
    (tmp_path / "base.yaml").write_text(COMMENTED)
    return tmp_path / "base.yaml"


def saved(base, target, *overrides, **options):
    edit = start_edit(base, overrides=overrides)
    source = save_session_file(edit, target, **options)
    assert load_session(target).session == resolve(edit, owned=()).session
    return source, target.read_text()


def test_a_saved_file_keeps_the_bases_comments_and_text(commented, tmp_path):
    source, text = saved(commented, tmp_path / "probe.yaml",
                         {"path": "session_config.max_iterations", "value": 20})
    assert "# The probe's base session." in text and "# paper's value" in text
    assert "max_iterations: 20   # short" in text
    assert "lr: 3e-4" in text and "lr: 1.0e-5" in text
    assert source.sha256 == hashlib.sha256((tmp_path / "probe.yaml").read_bytes()).hexdigest()


def test_a_grouped_components_change_stays_in_its_group(commented, tmp_path):
    _, text = saved(commented, tmp_path / "probe.yaml",
                    {"component": "checkpointer", "path": "checkpoint_every", "value": 5})
    assert yaml.safe_load(text)["hooks"]["checkpointer"] == {"checkpoint_every": 5}
    assert "checkpointer" not in yaml.safe_load(text)


def test_a_change_to_an_included_component_is_refused_and_leaves_the_include(commented, tmp_path):
    model = (tmp_path / "model.yaml").read_text()
    with pytest.raises(PlanError, match="model comes from .*model.yaml") as caught:
        save_session_file(start_edit(commented, overrides=[
            {"component": "model", "path": "depth", "value": 6}, {"path": "layers", "value": [4, 5]}]),
            tmp_path / "probe.yaml")
    assert len(caught.value.located) == 2
    assert not (tmp_path / "probe.yaml").exists() and (tmp_path / "model.yaml").read_text() == model


def test_a_keyed_item_and_a_new_component_are_written(commented, tmp_path):
    _, text = saved(commented, tmp_path / "probe.yaml",
                    {"component": "optimizer", "path": "param_groups[match=backbone.*].kwargs.lr",
                     "value": 0.5},
                    {"path": "timer", "value": {"call_every": 10}},
                    {"path": "session_config.max_iterations", "remove": True})
    written = yaml.safe_load(text)
    assert written["optimizer"]["param_groups"] == [{"match": "backbone.*", "kwargs": {"lr": 0.5}}]
    assert written["timer"] == {"call_every": 10} and "max_iterations" not in written["session_config"]


def test_removing_what_an_include_sets_is_refused_and_nothing_is_written(commented, tmp_path):
    target = tmp_path / "probe.yaml"
    with pytest.raises(PlanError, match="model comes from .*model.yaml"):
        save_session_file(start_edit(commented, overrides=[
            {"component": "model", "path": "depth", "remove": True}]), target)
    assert not target.exists()


def test_the_includes_point_at_the_same_files_from_another_folder(commented, tmp_path):
    (tmp_path / "probes").mkdir()
    _, text = saved(commented, tmp_path / "probes" / "probe.yaml")
    assert yaml.safe_load(text)["includes"] == ["../model.yaml"]


def test_an_existing_file_is_replaced_only_as_it_was_read(commented, tmp_path):
    target = tmp_path / "probe.yaml"
    target.write_text("session_config: {}\n")
    edit = start_edit(commented)
    with pytest.raises(PlanError, match="already exists; saving never overwrites"):
        save_session_file(edit, target)
    with pytest.raises(PlanError, match="has changed since it was read") as caught:
        save_session_file(edit, target, expected_sha256="0" * 64)
    assert caught.value.located[0].kind is ProblemKind.CONFLICT
    current = hashlib.sha256(target.read_bytes()).hexdigest()
    save_session_file(edit, target, expected_sha256=current)
    assert load_session(target).session == load_session(commented).session
    with pytest.raises(PlanError, match="no longer exists"):
        save_session_file(edit, tmp_path / "gone.yaml", expected_sha256=current)


def test_an_edit_that_does_not_apply_or_whose_base_changed_is_not_saved(commented, tmp_path):
    with pytest.raises(PlanError, match="not a mapping"):
        save_session_file(start_edit(commented, overrides=[
            {"path": "session_config.max_iterations.x", "value": 1}]), tmp_path / "a.yaml")
    edit = start_edit(commented)
    commented.write_text(COMMENTED.replace("max_iterations: 10", "max_iterations: 11"))
    with pytest.raises(PlanError, match="since the edit started"):
        save_session_file(edit, tmp_path / "b.yaml")
    assert not (tmp_path / "a.yaml").exists() and not (tmp_path / "b.yaml").exists()


@pytest.mark.parametrize("value", ["yes", "1e3", "", " padded ", "null", "3e-4", "a: b"])
def test_a_string_is_written_so_it_reads_back_as_that_string(commented, tmp_path, value):
    _, text = saved(commented, tmp_path / "probe.yaml", {"path": "session_config.note", "value": value})
    assert load_session(tmp_path / "probe.yaml").session["session_config"]["note"] == value


def test_a_base_in_the_earlier_form_is_saved_in_the_current_one(tmp_path):
    (tmp_path / "base.yaml").write_text("sessions:\n  # the one session\n  - session_config: {max_iterations: 3}\n")
    _, text = saved(tmp_path / "base.yaml", tmp_path / "probe.yaml",
                    {"path": "session_config.max_iterations", "value": 4})
    assert yaml.safe_load(text) == {"session_config": {"max_iterations": 4}}


def test_an_empty_base_saves_its_overrides(tmp_path):
    (tmp_path / "base.yaml").write_text("")
    _, text = saved(tmp_path / "base.yaml", tmp_path / "probe.yaml",
                    {"path": "session_config", "value": {"max_iterations": 2}})
    assert yaml.safe_load(text) == {"session_config": {"max_iterations": 2}}


def test_a_saved_file_drops_a_component_and_rewrites_a_grown_list(commented, tmp_path):
    _, text = saved(commented, tmp_path / "probe.yaml",
                    {"component": "checkpointer", "remove": True},
                    {"component": "optimizer", "path": "param_groups",
                     "value": [{"match": "backbone.*"}, {"match": "head.*"}]})
    written = yaml.safe_load(text)
    assert written["hooks"] == {} and len(written["optimizer"]["param_groups"]) == 2


def test_a_string_that_is_not_yaml_is_written_quoted(commented, tmp_path):
    saved(commented, tmp_path / "probe.yaml", {"path": "session_config.note", "value": "{unclosed"})
    assert load_session(tmp_path / "probe.yaml").session["session_config"]["note"] == "{unclosed"


def test_a_grouped_entry_turned_into_a_plain_value_round_trips(base):
    session = load_session(base).session
    edited = edited_by(session, lambda s: s["hooks"].update(checkpointer=None))
    overrides = overrides_between(session, edited)
    assert overrides == [{"path": ["hooks", "checkpointer"], "value": None}]
    assert resolve(start_edit(base, overrides=overrides), owned=()).session == edited


# the session files of a repository -----------------------------------------------------------


def test_the_session_files_of_a_repository_are_those_with_a_session_at_their_top(tmp_path):
    import subprocess

    from naavik.launcher.config.edits import is_session_file, session_files

    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "model.yaml").write_text(MODEL)
    (tmp_path / "base.yaml").write_text(BASE)
    (tmp_path / "earlier.yml").write_text("sessions:\n  - session_config: {max_iterations: 1}\n")
    (tmp_path / "missing.yaml").write_text("includes: [nowhere.yaml]\n")
    (tmp_path / "mission.yaml").write_text("groups: {}\n")
    (tmp_path / "not-yaml.yaml").write_text("key: [unclosed\n")
    (tmp_path / "list.yaml").write_text("- 1\n")
    (tmp_path / ".gitignore").write_text("ignored.yaml\n")
    (tmp_path / "ignored.yaml").write_text(MODEL)

    found = {item.path: item.problem for item in session_files(tmp_path)}
    assert set(found) == {"model.yaml", "base.yaml", "earlier.yml", "missing.yaml"}
    assert found["base.yaml"] is None and found["earlier.yml"] is None
    assert "nowhere.yaml" in found["missing.yaml"]
    assert not is_session_file(tmp_path / "mission.yaml")
    assert not is_session_file(tmp_path / "not-yaml.yaml")
    assert not is_session_file(tmp_path / "does-not-exist.yaml")


# -- an edit as an editor writes it ---------------------------------------------------------


def test_an_override_as_written_reads_into_the_edits_entry(base):
    from naavik.launcher.config.edits import OverrideText, override_entries

    entries = override_entries([
        OverrideText("session_config.max_iterations", scalar=ScalarText("5", "int")),
        OverrideText("model", value_yaml="{depth: 2}"),
        OverrideText("hooks.checkpointer", remove=True),
        OverrideText("kwargs.lr", component="optimizer", scalar=ScalarText("0.1", "float")),
    ])
    session = resolve(start_edit(base, overrides=entries)).session
    assert session["session_config"]["max_iterations"] == 5 and session["model"] == {"depth": 2}
    assert "checkpointer" not in session["hooks"]
    assert session["optimizer"]["kwargs"] == {"lr": 0.1}


@pytest.mark.parametrize("override", [
    {"path": "a"},
    {"path": "a", "remove": True, "value_yaml": "1"},
])
def test_an_override_with_not_exactly_one_value_is_unreadable(override):
    from naavik.launcher.config.edits import OverrideText, UnreadableEdit

    with pytest.raises(UnreadableEdit, match="exactly one"):
        OverrideText(**override)


def test_a_value_that_does_not_read_is_refused_where_it_goes_in_the_session():
    from naavik.launcher.config.edits import OverrideText, UnreadableEdit, override_entries

    with pytest.raises(UnreadableEdit) as refused:
        override_entries([OverrideText("a", value_yaml="1"),
                          OverrideText("optimizer.lr", scalar=ScalarText("fast", "float"))])
    (problem,) = refused.value.problems
    assert str(refused.value).startswith("overrides[1]: ") and "not float" in problem.message
    assert problem.kind is ProblemKind.INVALID_VALUE and problem.location.path == ("optimizer", "lr")
    with pytest.raises(UnreadableEdit) as refused:
        override_entries([OverrideText("lr", component="optimizer", value_yaml="[unclosed")])
    assert refused.value.problems[0].location is None


def test_a_value_that_does_not_read_is_reported_by_resolve_and_the_others_still_apply(base):
    from naavik.config_files.edits import OverrideText, override_entries_keeping_unreadable, resolve_or_refuse

    overrides = override_entries_keeping_unreadable([
        OverrideText("optimizer.lr", scalar=ScalarText("", "float")),
        OverrideText("session_config.rng_seed", scalar=ScalarText("7", "int"))])
    edit = start_edit(base, overrides=overrides)
    result = resolve(edit)
    (problem,) = result.problems
    assert problem.message.startswith("overrides[0]: ") and problem.location.path == ("optimizer", "lr")
    assert result.session["session_config"]["rng_seed"] == 7
    assert result.origins[("session_config", "rng_seed")].override == 1
    with pytest.raises(PlanError):
        resolve_or_refuse(edit)


def test_a_session_written_as_text_is_the_overrides_from_its_base(base):
    from naavik.launcher.config.edits import OverrideText, overrides_from_text

    session = copy.deepcopy(resolved(base).session)
    session["session_config"]["max_iterations"] = 20
    session["hooks"]["checkpointer"]["checkpoint_every"] = 50
    del session["model"]
    text = yaml.safe_dump(session).replace("checkpoint_every: 50", "checkpoint_every: 0x32")
    found = overrides_from_text(start_edit(base), text)
    assert set(found) == {
        OverrideText("session_config.max_iterations", scalar=ScalarText("20", "int")),
        OverrideText("hooks.checkpointer.checkpoint_every", scalar=ScalarText("0x32", "int")),
        OverrideText("model", remove=True),
    }
    again = resolve(start_edit(base, overrides=override_entries_of(found))).session
    assert again == yaml.load(text, Loader=yaml.SafeLoader) | {"session_config": again["session_config"]}


def override_entries_of(found):
    from naavik.launcher.config.edits import override_entries

    return override_entries(found)


@pytest.mark.parametrize("text, message", [
    ("a: [unclosed", "not YAML"),
    ("- a list", "a mapping"),
])
def test_a_text_that_is_no_session_is_unreadable(base, text, message):
    from naavik.launcher.config.edits import UnreadableEdit, overrides_from_text

    with pytest.raises(UnreadableEdit, match=message):
        overrides_from_text(start_edit(base), text)


def test_an_edit_that_does_not_apply_is_refused_with_its_problems(base, tmp_path):
    from naavik.launcher.config.edits import overrides_from_text, resolve_or_refuse
    from naavik.launcher.errors import PlanError

    edit = start_edit(base)
    assert resolve_or_refuse(edit).session == resolve(edit).session
    (tmp_path / "model.yaml").write_text(MODEL + "# changed\n")
    for refused in (lambda: resolve_or_refuse(edit), lambda: overrides_from_text(edit, "a: 1\n")):
        with pytest.raises(PlanError) as error:
            refused()
        assert any(problem.kind is ProblemKind.CONFLICT for problem in error.value.located)


def test_a_session_lists_its_components_where_they_are(base):
    from naavik.launcher.config.edits import SessionComponent, session_components

    session = {**resolved(base).session, "logger#2": {}}
    assert resolve(start_edit(base)).components == session_components(resolved(base).session)
    listed = {component.instance: component for component in session_components(session)}
    assert listed["checkpointer"] == SessionComponent("checkpointer", "checkpointer",
                                                      ("hooks", "checkpointer"))
    assert listed["logger#2"] == SessionComponent("logger#2", "logger", ("logger#2",))
    assert session_components(["not", "a", "mapping"]) == []


def test_a_grouped_component_is_edited_added_and_removed_through_its_group(base):
    from naavik.launcher.config.edits import OverrideText, override_entries

    def edited(*overrides):
        return resolve(start_edit(base, overrides=override_entries(overrides))).session["hooks"]

    assert edited(OverrideText("hooks.checkpointer.checkpoint_every", scalar=ScalarText("7", "int"))) == \
        {"checkpointer": {"checkpoint_every": 7}}
    assert edited(OverrideText("hooks.checkpointer", value_yaml="{checkpoint_every: 3}")) == \
        {"checkpointer": {"checkpoint_every": 3}}
    assert edited(OverrideText("hooks.data_recorder#2", value_yaml="{}")) == \
        {"checkpointer": {"checkpoint_every": 100}, "data_recorder#2": {}}
    assert edited(OverrideText("hooks.checkpointer", remove=True)) == {}


def test_a_component_added_in_a_group_stays_there_through_text_and_save(base, tmp_path):
    from naavik.launcher.config.edits import override_entries, overrides_from_text, save_session_file

    session = copy.deepcopy(resolved(base).session)
    session["hooks"]["data_recorder#2"] = {"scalars": {"call_every": 5}}
    found = overrides_from_text(start_edit(base), yaml.safe_dump(session))
    assert [override.path for override in found] == ["hooks.data_recorder#2"]
    edit = start_edit(base, overrides=override_entries(found))
    assert resolve(edit).session == session
    written = save_session_file(edit, tmp_path / "saved.yaml")
    assert yaml.safe_load(open(written.path))["hooks"]["data_recorder#2"] == {"scalars": {"call_every": 5}}
