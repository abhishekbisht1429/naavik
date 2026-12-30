"""A recipe may set a value inside an import its session has. One left behind
for an import since taken out of the session is refused, naming the entry: it
would otherwise bring the import back in every experiment, with that value
alone. A recipe still adds an import by giving it whole."""

from __future__ import annotations

import pytest

from naavik.launcher.compile.compiler import recipe_sessions
from naavik.launcher.errors import Item, PlanError
from tests.launcher.test_checkpoint_references import compile_with, fine_tuning_config, mission, reference
from tests.launcher.test_from_mission import SOURCE, checkpoint

LEFT = {"path": "import_components.old_net.checkpoint"}


def imports_of(compiled):
    return [task.config["sessions"][0]["import_components"] for task in compiled.plan.tasks]


@pytest.mark.parametrize("recipe, place", [
    ({"overrides": [{**LEFT, "value": reference()}]}, "overrides"),
    ({"overrides": [{"path": ["import_components", "old_net", "checkpoint"], "value": reference()}]}, "overrides"),
    ({"vary": [{**LEFT, "values": [reference(which=1000), reference()]}]}, "vary"),
])
def test_a_value_of_an_import_the_session_does_not_have_is_refused_at_its_entry(tmp_path, recipe, place):
    with pytest.raises(PlanError, match="does not import 'old_net' .it imports backbone.") as refused:
        compile_with(tmp_path, mission(**recipe))
    [problem] = [each for each in refused.value.located if "old_net" in each.message]
    assert f"recipes[ft].{place}[0]: import_components.old_net.checkpoint" in problem.message
    assert problem.location.path[-2:] == (place, Item(0))


def test_a_chosen_checkpoint_for_an_import_the_session_does_not_have_is_refused(tmp_path):
    recipe = mission(from_mission={"id": SOURCE, "experiments": ["short/base/000"], "checkpoint": "latest", "into": LEFT})
    with pytest.raises(PlanError, match=r"from_mission\.into.*does not import 'old_net'"):
        compile_with(tmp_path, recipe)


@pytest.mark.parametrize("taken_out", ["import_components.backbone", "import_components"])
@pytest.mark.parametrize("varied", [False, True])
def test_a_value_of_an_import_the_recipe_removes_is_refused(tmp_path, taken_out, varied):
    removed, place = {"path": taken_out, "remove": True}, "import_components.backbone.checkpoint"
    recipe = (mission(overrides=[removed], vary=[{"path": place, "values": [reference()]}]) if varied
              else mission(overrides=[removed, {"path": place, "value": reference()}]))
    with pytest.raises(PlanError, match=r"does not import 'backbone' .it has no imports."):
        compile_with(tmp_path, recipe)


def test_a_value_of_an_import_left_out_when_the_recipe_sets_every_import_is_refused(tmp_path):
    recipe = mission(overrides=[{"path": "import_components", "value": {"new_net": {"checkpoint": reference()}}},
                                {"path": "import_components.backbone.checkpoint", "value": reference()}])
    with pytest.raises(PlanError, match=r"does not import 'backbone' .it imports new_net."):
        compile_with(tmp_path, recipe)


def test_a_recipe_adds_an_import_by_giving_it_whole_and_may_then_set_and_vary_its_values(tmp_path):
    first, last = reference(which=1000), reference()
    compiled = compile_with(tmp_path, mission(
        overrides=[{"path": "import_components.new_net", "value": {"checkpoint": last}},
                   {"path": "import_components.new_net.instance_name", "value": "teacher"}],
        vary=[{"path": "import_components.new_net.checkpoint", "values": [first, last]}]))
    kept = {"checkpoint": checkpoint("short/base/000", 2000).path}
    assert imports_of(compiled) == [
        {"backbone": kept, "new_net": {"checkpoint": checkpoint("short/base/000", at).path, "instance_name": "teacher"}}
        for at in (1000, 2000)]


def test_what_is_checked_before_a_launch_does_not_bring_a_removed_import_back():
    [base] = fine_tuning_config()["sessions"]
    for overrides, vary in (([{**LEFT, "value": "runs/x"}], []), ([], [{**LEFT, "values": ["runs/x"]}])):
        assert [each["import_components"] for each in recipe_sessions(base, overrides, vary)] == [base["import_components"]]
