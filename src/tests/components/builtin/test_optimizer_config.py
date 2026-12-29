"""The optimizer's `config_schema`: the session check reads its config
without building anything, and the optimizer's, its parameter groups', and
its schedule's kwargs are checked against the torch class each builds."""

from __future__ import annotations

import copy

import pytest

from tests.hpc.test_end_to_end import session
from naavik.components.builtin.optimization import OptimizerResource
from naavik.components.config_schema import parse_component_config
from naavik.session import check_session_config

PACKAGE = "tests.integration.integration_training_components"


@pytest.fixture(autouse=True)
def components():
    """Registered again for each test (the suite resets registrations)."""
    import importlib
    import sys

    if PACKAGE in sys.modules:
        importlib.reload(sys.modules[PACKAGE])
    else:
        importlib.import_module(PACKAGE)


def session_with(**optimizer):
    data = copy.deepcopy(session())
    data["session_config"]["components_package"] = PACKAGE
    data["optimizer"] = {"optimizer": {"name": "AdamW", "kwargs": {"lr": 0.1}}, **optimizer}
    return data


def problems(**optimizer):
    return check_session_config(session_with(**optimizer)).problems


def test_a_sound_optimizer_config_passes_the_check():
    assert problems(param_groups=[{"match": ["*bias"], "kwargs": {"weight_decay": 0.0}}],
                    lr_scheduler={"stages": [{"name": "CosineAnnealingLR",
                                              "kwargs": {"T_max": "$max_iterations"}}]}) == []


@pytest.mark.parametrize("optimizer, message", [
    ({"optimizer": {"name": "AdamW", "kwargs": {"lrr": 0.1}}},
     "optimizer.optimizer.kwargs: AdamW takes no 'lrr' (it takes: lr, betas, eps"),
    ({"param_groups": [{"match": ["*bias"], "kwargs": {"weight_decy": 0.0}}]},
     "optimizer.param_groups[0].kwargs: AdamW takes no 'weight_decy'"),
    ({"lr_scheduler": {"stages": [{"name": "LinearLR", "kwargs": {"start_factor": 0.1}},
                                  {"name": "CosineAnnealingLR", "kwargs": {"tmax": 10}}],
                       "milestones": [5]}},
     "optimizer.lr_scheduler.stages[1].kwargs: CosineAnnealingLR takes no 'tmax' (it takes: T_max, eta_min, last_epoch)"),
    ({"optimizer": {"name": "NoSuchOptimizer"}}, "Unknown optimizer class: NoSuchOptimizer"),
    ({"precision": "fp8"}, "optimizer.precision must be one of"),
    ({"accumulate_steps": 0}, "optimizer.accumulate_steps must be a positive integer"),
    ({"momentum": 0.9}, "unknown keys ['momentum']"),
])
def test_the_check_finds_what_building_would_refuse(optimizer, message):
    if "optimizer" in optimizer:
        found = check_session_config({**session_with(), "optimizer": optimizer}).problems
    else:
        found = problems(**optimizer)
    assert len(found) == 1 and found[0].startswith("optimizer: Invalid optimizer config: ")
    assert message in found[0]


@pytest.mark.parametrize("stage, message", [
    ({"name": "CosineAnnealingLR"},
     "optimizer.lr_scheduler.stages[0].kwargs: CosineAnnealingLR needs 'T_max', which has no default"),
    ({"name": "StepLR", "kwargs": {"gamma": 0.5}}, "StepLR needs 'step_size', which has no default"),
    ({"name": "CyclicLR", "kwargs": {}}, "CyclicLR needs 'base_lr', 'max_lr', which have no default"),
])
def test_a_schedule_stage_without_an_argument_its_class_needs_is_found_by_the_check(stage, message):
    (found,) = problems(lr_scheduler={"stages": [stage]})
    assert found.startswith("optimizer: Invalid optimizer config: ") and message in found


def test_a_parameter_group_gives_only_the_options_it_changes():
    class NeedsRate:
        def __init__(self, params, lr, momentum=0.0):
            pass

    from naavik.components.builtin.optimization import _check_kwargs

    _check_kwargs(NeedsRate, {"momentum": 0.9}, "optimizer.param_groups[0].kwargs", "params", complete=False)
    with pytest.raises(ValueError, match=r"optimizer.optimizer.kwargs: NeedsRate needs 'lr', which has no default"):
        _check_kwargs(NeedsRate, {"momentum": 0.9}, "optimizer.optimizer.kwargs", "params")


def test_building_says_the_same():
    with pytest.raises(ValueError) as built:
        OptimizerResource({"optimizer": {"name": "AdamW", "kwargs": {"lrr": 0.1}}})
    (checked,) = problems(optimizer={"name": "AdamW", "kwargs": {"lrr": 0.1}})
    assert checked == f"optimizer: {built.value}"


def test_legacy_keys_keep_their_message():
    with pytest.raises(ValueError, match="Legacy optimizer fields are no longer supported: learning_rate"):
        OptimizerResource({"optimizer": {"name": "SGD"}, "learning_rate": 0.1})


def test_a_class_taking_any_keyword_is_not_checked_by_name():
    from naavik.components.builtin.optimization import _check_kwargs

    class Flexible:
        def __init__(self, params, **options):
            pass

    _check_kwargs(Flexible, {"anything": 1}, "optimizer.optimizer.kwargs", "params")


def test_the_settings_are_what_the_resource_keeps():
    config = {"optimizer": {"name": "SGD", "kwargs": {"lr": 0.5, "momentum": 0.9}},
              "accumulate_steps": 2, "precision": "bf16"}
    settings = parse_component_config(OptimizerResource, config).settings
    assert settings == OptimizerResource(config)._settings
    assert (settings.accumulate_steps, settings.precision) == (2, "bf16")
    assert settings.optimizer_spec == {"name": "SGD", "kwargs": {"lr": 0.5, "momentum": 0.9}}


# The classes a config may name ---------------------------------------------------------------------


def offered():
    """The optimizer and schedule classes the optimizer's schema offers."""
    from naavik.components.catalog import component_entry

    properties = component_entry("optimizer").config_schema["properties"]
    stage = properties["lr_scheduler"]["anyOf"][0]["properties"]["stages"]["items"]
    return properties["optimizer"]["properties"]["name"]["enum"], stage["properties"]["name"]["enum"]


def test_the_schema_offers_the_optimizers_and_schedules_a_config_can_use():
    optimizers, schedules = offered()
    assert {"SGD", "Adam", "AdamW"} <= set(optimizers)
    assert {"CosineAnnealingLR", "LinearLR", "ReduceLROnPlateau"} <= set(schedules)
    # Not offered: the base classes, an optimizer whose step needs a closure, the schedules a config cannot build.
    assert not {"Optimizer", "LBFGS"} & set(optimizers)
    assert not {"LRScheduler", "SequentialLR", "ChainedScheduler", "LambdaLR", "MultiplicativeLR"} & set(schedules)


def test_every_offered_class_is_one_the_check_takes():
    optimizers, schedules = offered()
    for name in optimizers:
        assert check_session_config({**session_with(), "optimizer": {"optimizer": {"name": name}}}).problems == [], name
    for name in schedules:
        found = problems(lr_scheduler={"stages": [{"name": name}]})
        assert not any("Unknown scheduler class" in problem or "cannot be used in a config" in problem
                       for problem in found), (name, found)


@pytest.mark.parametrize("optimizer, message", [
    ({"optimizer": {"name": "Adamm"}}, "Unknown optimizer class: Adamm (the optimizer classes are "),
    ({"optimizer": {"name": "LBFGS"}},
     "The optimizer class LBFGS cannot be used in a config: its step needs a closure re-evaluating the loss"),
    ({"lr_scheduler": {"stages": [{"name": "LambdaLR", "kwargs": {"lr_lambda": "linear"}}]}},
     "The scheduler class LambdaLR cannot be used in a config: its lr_lambda is a Python function"),
    ({"lr_scheduler": {"stages": [{"name": "SequentialLR"}]}},
     "The scheduler class SequentialLR cannot be used in a config: the stages and their milestones make one"),
])
def test_a_class_the_schema_does_not_offer_is_refused_saying_why(optimizer, message):
    if "optimizer" in optimizer:
        found = check_session_config({**session_with(), "optimizer": optimizer}).problems
    else:
        found = problems(**optimizer)
    assert len(found) == 1 and message in found[0], found
    if "Unknown" in message:
        assert "AdamW" in found[0]


def arguments():
    """Each offered optimizer's and schedule's arguments, as the schema gives them."""
    from naavik.components.catalog import component_entry

    properties = component_entry("optimizer").config_schema["properties"]
    stage = properties["lr_scheduler"]["anyOf"][0]["properties"]["stages"]["items"]
    optimizer = properties["optimizer"]["properties"]["kwargs"]["x-naavik-class-arguments"]
    schedule = stage["properties"]["kwargs"]["x-naavik-class-arguments"]
    assert optimizer["named_by"] == schedule["named_by"] == "name"
    return optimizer["classes"], schedule["classes"]


def test_each_offered_class_has_its_arguments_as_fields_with_their_defaults():
    optimizers, schedules = arguments()
    offered_optimizers, offered_schedules = offered()
    assert list(optimizers) == offered_optimizers and list(schedules) == offered_schedules
    adamw = optimizers["AdamW"]
    assert adamw["properties"]["lr"] == {"type": "number", "default": 0.001}
    assert adamw["properties"]["betas"]["default"] == [0.9, 0.999]
    assert "params" not in adamw["properties"] and adamw["additionalProperties"] is False
    assert "optimizer" not in schedules["StepLR"]["properties"]
    assert schedules["MultiStepLR"]["properties"]["milestones"] == {"type": "array", "items": {"type": "integer"}}


def test_the_arguments_a_schedule_requires_are_those_the_check_asks_for():
    _, schedules = arguments()
    for name, schedule in schedules.items():
        found = " ".join(problems(lr_scheduler={"stages": [{"name": name}]}))
        for required in schedule.get("required", []):
            assert f"'{required}'" in found, (name, required, found)
        if not schedule.get("required"):
            assert "which has no default" not in found and "which have no default" not in found, (name, found)
