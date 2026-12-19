"""`optimizer_step` and `forward_context` have no options: a key given to
either is refused, where it used to be silently ignored."""

from __future__ import annotations

import pytest

from naavik.components.builtin import ForwardContext, OptimizerStep


@pytest.mark.parametrize("component", [OptimizerStep, ForwardContext])
def test_a_key_given_to_an_optionless_component_is_refused(component):
    with pytest.raises(Exception, match="step_evry"):
        component({"step_evry": 2})


@pytest.mark.parametrize("component", [OptimizerStep, ForwardContext])
@pytest.mark.parametrize("config", [None, {}])
def test_an_optionless_component_builds_without_options(component, config):
    component(config)
