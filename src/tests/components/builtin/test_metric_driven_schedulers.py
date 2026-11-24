"""A metric-driven schedule (ReduceLROnPlateau) needs `metric_key`, and no
other schedule takes one: both mistakes are configuration errors, not a
failure at the first step or a metric silently taken as an epoch."""

from __future__ import annotations

import pytest

from naavik.components.builtin import OptimizerResource

SGD = {"name": "SGD", "kwargs": {"lr": 0.1}}


def build(lr_scheduler):
    return OptimizerResource({"optimizer": SGD, "lr_scheduler": lr_scheduler})


def test_reduce_on_plateau_without_metric_key_is_refused():
    with pytest.raises(ValueError, match="ReduceLROnPlateau steps on a metric"):
        build({"stages": [{"name": "ReduceLROnPlateau"}]})


def test_metric_key_on_a_step_counting_schedule_is_refused():
    with pytest.raises(ValueError, match="StepLR does not step on a metric"):
        build({"stages": [{"name": "StepLR", "kwargs": {"step_size": 1}}], "metric_key": "val_loss"})


def test_reduce_on_plateau_in_a_staged_schedule_is_refused():
    with pytest.raises(ValueError, match="must be the only stage"):
        build({"stages": [{"name": "LinearLR"}, {"name": "ReduceLROnPlateau"}],
               "milestones": [5]})


def test_reduce_on_plateau_with_its_metric_is_accepted():
    resource = build({"stages": [{"name": "ReduceLROnPlateau"}], "metric_key": "val_loss"})
    assert resource.metric_key == "val_loss"


def test_a_step_counting_schedule_without_a_metric_is_accepted():
    assert build({"stages": [{"name": "StepLR", "kwargs": {"step_size": 1}}]}).metric_key is None
