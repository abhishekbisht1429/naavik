"""A component's config is checked against its `config_schema` annotations:
the one declaration the catalog's JSON Schema is also read from, so the two
never disagree. The built-ins are refused on a value their annotation does
not admit; a project's component is warned about, since its annotations
were never checked before."""

from __future__ import annotations

import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

import pytest

from naavik.components import Step, step
from naavik.components.builtin import Compute, EMAUpdate, TrainedModel
from naavik.components.builtin.self_supervised.schedules import Schedule
from naavik.components.catalog import component_entry
from naavik.components.json_schema import Minimum


def test_a_builtin_refuses_a_value_only_its_annotation_rules_out():
    # `outputs` picks result fields by name or index; a float is neither.
    with pytest.raises(ValueError, match=r"Invalid compute config: outputs"):
        Compute({"function": "relu", "args": ["x"], "outputs": {"y": 1.5}})


def test_a_builtin_still_accepts_what_it_accepted_before():
    Compute({"function": "relu", "args": ["x"], "outputs": {"y": 0}})
    Compute({"function": "relu", "args": [["x", "z"]], "outputs": ["a", "b"]})


def test_ready_made_python_objects_stay_accepted(tmp_path):
    EMAUpdate({"momentum": Schedule(0.9, 1.0, "cosine")})
    checkpoint = tmp_path / "model.pt"
    checkpoint.write_bytes(b"")
    TrainedModel({"model_checkpoint_path": Path(checkpoint)})      # a path, not only text


def test_a_projects_component_is_warned_about_not_refused():
    @dataclass
    class ProbeConfig:
        every: Annotated[int, Minimum(1)] = 1
        mode: Literal["a", "b"] = "a"

    @step("types_probe")
    class Probe(Step):
        config_schema = ProbeConfig

        def run(self, session):
            return {}

    with pytest.warns(FutureWarning, match=r"Invalid .*: every must be at least 1; got 0"):
        Probe({"every": 0})
    with pytest.warns(FutureWarning, match=r"mode must be one of \['a', 'b'\]"):
        Probe({"mode": "c"})
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        Probe({"every": 3, "mode": "b"})


def test_the_schema_states_the_rules_the_parser_enforces():
    properties = component_entry("optimizer").config_schema["properties"]

    assert properties["accumulate_steps"] == {"type": "integer", "minimum": 1, "default": 1}
    assert properties["precision"]["enum"] == ["fp32", "bf16", "fp16"]
    with pytest.raises(ValueError, match="accumulate_steps"):
        from naavik.components.builtin import OptimizerResource

        OptimizerResource({"optimizer": {"name": "SGD", "kwargs": {"lr": 0.1}},
                           "accumulate_steps": 0})
