"""Experiments' configs compared by what they mean
(`naavik.comparison.config_comparison`): component by component whatever
the layout, defaults filled in (a value set to its default is no
difference), numbers as numbers, a component one has and another lacks;
what varies and what is shared, each value with its origin."""

from __future__ import annotations

from naavik import comparison
from naavik.comparison import Origin
from tests.comparison.launches import launched, recipe, session

LR = ("optimizer", ("optimizer", "kwargs", "lr"))


def configs(launch, *names):
    return comparison.effective_configs([launch.experiment(name) for name in names], receipts_dir=launch.receipts)


def facts(found):
    return {(fact.component, fact.path): fact for fact in (*found.varying, *found.shared)}


def no_defaults(config, implementation):
    return None


def test_what_varies_and_what_is_shared_each_value_with_its_origin(tmp_path):
    launch = launched(tmp_path)

    found = comparison.config_comparison(configs(launch, *(f"probes/frozen/{n:03d}" for n in range(4))),
                                         defaults=no_defaults)

    assert len(found.experiments) == 4 and found.problems == ()
    assert [(fact.component, fact.path) for fact in found.varying] == [(None, ("session_config", "rng_seed")), LR]
    lr = facts(found)[LR]
    assert [value.value for value in lr.values] == [0.001, 0.001, 0.0001, 0.0001]
    assert {value.origin for value in lr.values} == {Origin("vary", "batch.yaml", "jobs.probes.recipes[frozen].vary[0]")}
    assert lr.address == "optimizer: optimizer.kwargs.lr"
    split = facts(found)[("flowers102", ("split",))]
    assert not split.varying and split.values[0].origin == Origin("include", "configs/data.yaml")
    assert [component.name for component in found.components] == ["fine_tuned_model", "flowers102", "optimizer"]


def test_a_setting_left_out_is_its_default_and_one_set_to_its_default_is_no_difference(tmp_path):
    launch = launched(tmp_path, recipe("explicit", overrides=[
        {"component": "optimizer", "path": "precision", "value": "fp32"}], vary=[]), recipe("left-out", overrides=[], vary=[]))

    def defaults(config, implementation):
        return {"optimizer": {"precision": "fp32", "accumulate_steps": 1}}.get(implementation)

    found = comparison.config_comparison(configs(launch, "probes/explicit/000", "probes/left-out/000"),
                                         defaults=defaults)

    precision = facts(found)[("optimizer", ("precision",))]
    assert not precision.varying
    assert [(value.value, value.default, value.origin.kind) for value in precision.values] == [
        ("fp32", False, "override"), ("fp32", True, "default")]
    assert facts(found)[(None, ("session_config", "device"))].values[0].default
    assert found.varying == ()


def test_numbers_compare_as_numbers_and_true_is_not_one(tmp_path):
    def setting(name, lr, frozen_eval):
        return recipe(name, vary=[], overrides=[{"component": "optimizer", "path": "optimizer.kwargs.lr", "value": lr},
                                                {"component": "fine_tuned_model", "path": "frozen_eval", "value": frozen_eval}])

    launch = launched(tmp_path, setting("int", 1, True), setting("float", 1.0, 1))

    found = comparison.config_comparison(configs(launch, "probes/int/000", "probes/float/000"), defaults=no_defaults)

    assert [(fact.component, fact.path) for fact in found.varying] == [("fine_tuned_model", ("frozen_eval",))]


def test_a_component_one_has_and_another_lacks_is_absent_there(tmp_path):
    launch = launched(tmp_path, recipe("with", vary=[], overrides=[]),
                      recipe("without", vary=[], overrides=[{"component": "fine_tuned_model", "remove": True}]))

    found = comparison.config_comparison(configs(launch, "probes/with/000", "probes/without/000"), defaults=no_defaults)

    (model,) = [component for component in found.components if component.name == "fine_tuned_model"]
    assert model.present == (True, False)
    frozen = facts(found)[("fine_tuned_model", ("frozen",))]
    assert frozen.varying and [value.present for value in frozen.values] == [True, False]


def test_two_layouts_of_one_session_compare_equal(tmp_path):
    grouped = launched(tmp_path, recipe(vary=[]), folder="grouped")
    flat = launched(tmp_path, recipe(vary=[]), folder="flat", config=session(flat=True))

    found = comparison.config_comparison(
        [*configs(grouped, "probes/frozen/000"), *configs(flat, "probes/frozen/000")], defaults=no_defaults)

    assert found.varying == ()
    assert facts(found)[LR].values[0].value == 0.001


def test_defaults_come_from_the_catalog_of_the_code_as_it_is_now(tmp_path):
    launch = launched(tmp_path, recipe(vary=[]), config=session(components_package="naavik.components.builtin"))

    found = comparison.config_comparison(configs(launch, "probes/frozen/000"))

    assert found.defaults_filled and found.problems == ()
    precision = facts(found)[("optimizer", ("precision",))]
    assert precision.values[0].default and precision.values[0].origin.kind == "default"


def test_a_catalog_that_cannot_be_read_fills_in_nothing_and_says_why(tmp_path):
    launch = launched(tmp_path, recipe(vary=[]))

    found = comparison.config_comparison(configs(launch, "probes/frozen/000"))

    assert ("optimizer", ("precision",)) not in facts(found)
    (problem,) = found.problems
    assert "catalog cannot be read" in problem


def test_an_experiment_whose_session_is_not_known_is_left_out(tmp_path):
    import json

    launch = launched(tmp_path)
    receipt = launch.receipts / f"{launch.launch}.json"
    earlier = json.loads(receipt.read_text())
    del earlier["experiment_sessions"]
    receipt.write_text(json.dumps(earlier))

    found = comparison.config_comparison(configs(launch, "probes/frozen/000"), defaults=no_defaults)

    assert found.experiments == () and "left out" in found.problems[0]
