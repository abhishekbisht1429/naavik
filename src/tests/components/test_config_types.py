"""A component's config is checked against its `config_schema` annotations:
the one declaration the catalog's JSON Schema is also read from, so the two
never disagree. The built-ins are refused on a value their annotation does
not admit; a project's component is warned about, since its annotations
were never checked before."""

from __future__ import annotations

import warnings
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any, Literal

import pytest

from naavik.components import Step, step
from naavik.components.builtin import Compute, EMAUpdate, TrainedModel
from naavik.components.builtin.self_supervised.schedules import Schedule
from naavik.components.catalog import component_entry
from naavik.components.json_schema import ChoosesClass, ChoosesCode, ClassArguments, Minimum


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

    rules = {key: value for key, value in properties["accumulate_steps"].items() if key != "description"}
    assert rules == {"type": "integer", "minimum": 1, "default": 1}
    assert properties["precision"]["enum"] == ["fp32", "bf16", "fp16"]
    with pytest.raises(ValueError, match="accumulate_steps"):
        from naavik.components.builtin import OptimizerResource

        OptimizerResource({"optimizer": {"name": "SGD", "kwargs": {"lr": 0.1}},
                           "accumulate_steps": 0})


# Every kind of annotation the checker reads, through `parse_component_config` --------------

import enum
import os
from collections.abc import Callable
from dataclasses import field
from typing import Any, NotRequired, Required, TypedDict

from naavik.components import parse_component_config
from naavik.components.json_schema import (
    ChoosesCode,
    ExclusiveMinimum,
    Maximum,
    SchemaExportError,
    json_schema,
)


class Colour(enum.Enum):
    RED = "red"
    BLUE = "blue"


class Inner(TypedDict):
    size: int
    label: NotRequired[str]


class Loose(TypedDict, total=False):
    p: float
    kind: Required[str]


@dataclass(frozen=True)
class Ready:
    value: int


@dataclass
class EveryKindConfig:
    anything: Any = None
    count: int = 0
    rate: float = 0.0
    flag: bool = False
    text: str = ""
    maybe: int | None = None
    mode: Literal[1, "two"] = 1
    colour: Colour = Colour.RED
    path: os.PathLike | None = None
    spec: Inner | None = None
    loose: Loose | None = None
    ready: Ready | None = None
    table: dict[str, int] | None = None
    names: list[str] | None = None
    pair: tuple[int, str] | None = None
    many: tuple[int, ...] | None = None
    tags: set[str] | None = None
    positive: Annotated[float, ExclusiveMinimum(0)] = 1.0
    fraction: Annotated[float, Minimum(0), Maximum(1)] = 0.5
    labelled: Annotated[int, "a note, not a rule"] = 0
    code: Annotated[str, ChoosesCode()] = "math.sqrt"
    raw: dict | None = None
    level: Annotated[int, Minimum(1)] | Literal["auto"] | None = None
    either: Annotated[int | str, "a note"] | None = None
    nothing: None = None
    derived: int = field(default=0, init=False)


@dataclass
class WithCallbackConfig:
    callback: Callable[[int], int] | None = None


class EveryKind(Step):
    config_schema = EveryKindConfig

    def run(self, session):
        return {}


class WithCallback(Step):
    config_schema = WithCallbackConfig

    def run(self, session):
        return {}


ACCEPTED = [
    {"anything": object()}, {"count": 3}, {"rate": 2}, {"rate": 0.5}, {"flag": True},
    {"text": "x"}, {"maybe": None}, {"maybe": 4}, {"mode": 1}, {"mode": "two"},
    {"colour": "blue"}, {"colour": Colour.BLUE}, {"path": "a/b"}, {"path": Path("a")},
    {"spec": {"size": 1}}, {"spec": {"size": 1, "label": "s"}}, {"loose": {"kind": "k"}}, {"raw": {"a": object()}}, {"level": "auto"},
    {"level": 2}, {"either": "x"}, {"nothing": None},
    {"ready": Ready(1)}, {"table": {"a": 1}}, {"names": ["a"]}, {"names": ("a",)},
    {"pair": [1, "b"]}, {"many": []}, {"many": [1, 2, 3]}, {"tags": {"a"}},
    {"positive": 0.1}, {"fraction": 0}, {"fraction": 1}, {"labelled": 5},
    {"code": "my.module.function"},
]

REFUSED = [
    ({"count": True}, "count must be an integer; got True"),
    ({"count": 1.5}, "count must be an integer"),
    ({"rate": "1"}, "rate must be a number"),
    ({"flag": 1}, "flag must be true or false"),
    ({"text": 3}, "text must be a string"),
    ({"maybe": "4"}, "maybe must be an integer or null"),
    ({"mode": True}, r"mode must be one of \[1, 'two'\]"),
    ({"mode": 2}, "mode must be one of"),
    ({"colour": "green"}, r"colour must be one of \['red', 'blue'\]"),
    ({"path": 3}, "path must be PathLike or null"),
    ({"spec": [1]}, "spec must be"),
    ({"spec": {"size": 1, "extra": 2}}, r"spec has unknown keys \['extra'\]"),
    ({"spec": {"label": "s"}}, r"spec is missing the keys \['size'\]"),
    ({"spec": {"size": "1"}}, "spec.size must be an integer"),
    ({"loose": {"kind": "k", "p": "x"}}, "loose.p must be a number"),
    ({"loose": {}}, r"loose is missing the keys \['kind'\]"),
    ({"level": 0}, "level must be at least 1; got 0"),
    ({"level": "manual"}, "level must be an integer or 'auto' or null; got 'manual'"),
    ({"either": 1.5}, "either must be an integer or a string or null"),
    ({"fraction": "half"}, "fraction must be a number; got 'half'"),
    ({"nothing": 0}, "nothing must be null"),
    ({"ready": {"value": 1}}, "ready must be"),
    ({"table": [1]}, "table must be a mapping or null"),
    ({"table": {1: 1}}, "table keys must be strings"),
    ({"table": {"a": "1"}}, "table.a must be an integer"),
    ({"names": "a"}, "names must be a list or null"),
    ({"names": ["a", 1]}, r"names\[1\] must be a string"),
    ({"pair": [1]}, "pair must have 2 items"),
    ({"pair": [1, 2]}, r"pair\[1\] must be a string"),
    ({"many": [1, "x"]}, r"many\[1\] must be an integer"),
    ({"positive": 0}, "positive must be more than 0; got 0"),
    ({"fraction": 1.5}, "fraction must be at most 1; got 1.5"),
    ({"fraction": -1}, "fraction must be at least 0"),
]


@pytest.mark.parametrize("config", ACCEPTED, ids=lambda config: next(iter(config)))
def test_every_kind_of_annotation_accepts_what_it_admits(config):
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        parse_component_config(EveryKind, config)


@pytest.mark.parametrize(("config", "message"), REFUSED,
                         ids=[f"{next(iter(c))}-{i}" for i, (c, _) in enumerate(REFUSED)])
def test_every_kind_of_annotation_names_what_it_refuses(config, message):
    with pytest.warns(FutureWarning, match=rf"Invalid EveryKind config: {message}"):
        parse_component_config(EveryKind, config)


def test_an_annotation_the_checker_cannot_read_leaves_a_projects_value_alone():
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        parse_component_config(WithCallback, {"callback": "not even callable"})


def test_a_projects_unresolvable_annotations_are_not_checked():
    @dataclass
    class Unresolvable:
        value: NameNobodyDefined = None  # noqa: F821  (an annotation only)

    class Odd(Step):
        config_schema = Unresolvable

        def run(self, session):
            return {}

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        assert parse_component_config(Odd, {"value": 3}).value == 3


def test_markers_export_the_rules_they_enforce():
    properties = json_schema(EveryKindConfig)["properties"]

    assert properties["positive"] == {"type": "number", "exclusiveMinimum": 0, "default": 1.0}
    assert properties["fraction"]["minimum"] == 0 and properties["fraction"]["maximum"] == 1
    assert properties["code"] == {"type": "string", "x-naavik-code": True, "default": "math.sqrt"}
    assert "x-naavik-code" not in properties["text"]


def test_a_code_choice_suggests_the_names_it_is_given_once_each():
    @dataclass
    class Calls:
        function: Annotated[str, ChoosesCode(lambda: ["relu", "Linear", "relu"])] = "relu"

    assert json_schema(Calls)["properties"]["function"] == {
        "type": "string", "x-naavik-code": True, "examples": ["relu", "Linear"], "default": "relu"}


def test_code_choosing_builtin_keys_say_so():
    assert component_entry("compute").config_schema["properties"]["function"]["x-naavik-code"]
    module_types = component_entry("layer_inspector", "analysis").config_schema["properties"]["module_types"]
    assert module_types["anyOf"][0]["items"]["x-naavik-code"]


def test_the_image_datasets_config_is_typed(image_datasets):
    datasets = image_datasets
    good = {"root": "data", "split": "train", "transform": "views", "mean": "imagenet",
            "std": "imagenet",
            "views": [{"size": 224, "scale": [0.4, 1.0], "color_jitter": {"hue": 0.1}}]}
    parse_component_config(datasets.CIFAR10, good)
    parse_component_config(datasets.CIFAR10, {**good, "transform": "my.transforms.augment",
                                              "views": None, "mean": None, "std": None})
    parse_component_config(datasets.CIFAR10, {**good, "mean": [0.5, 0.5, 0.5],
                                              "std": [0.2, 0.2, 0.2]})
    with pytest.raises(ValueError, match=r"views\[0\].color_jitter.hue must be"):
        parse_component_config(datasets.CIFAR10, {
            **good, "views": [{"size": 224, "scale": [0.4, 1.0], "color_jitter": {"hue": 0.9}}]})
    schema = component_entry("cifar10").config_schema["properties"]["transform"]
    assert {"type": "string", "x-naavik-code": True} in schema["anyOf"]


class ShippedConfigs:
    """Components the framework ships: their annotations must be readable."""

    @dataclass
    class Callback:
        callback: Callable[[int], int] | None = None

    @dataclass
    class Unresolvable:
        value: NameNobodyDefined = None  # noqa: F821


def _shipped(schema):
    class Shipped(Step):
        config_schema = schema

        def run(self, session):
            return {}

    Shipped.__module__ = "naavik.components.builtin.shipped"
    return Shipped


def test_a_shipped_components_annotations_must_be_checkable():
    with pytest.raises(TypeError, match="callback: cannot check a value"):
        parse_component_config(_shipped(ShippedConfigs.Callback), {"callback": print})
    with pytest.raises(TypeError, match="annotations cannot be resolved"):
        parse_component_config(_shipped(ShippedConfigs.Unresolvable), {"value": 1})


def test_the_exporter_refuses_what_it_cannot_describe():
    with pytest.raises(SchemaExportError, match="is not a dataclass"):
        json_schema(int)
    with pytest.raises(SchemaExportError, match="cannot resolve its annotations"):
        json_schema(ShippedConfigs.Unresolvable)
    with pytest.raises(SchemaExportError, match="callback: cannot describe"):
        json_schema(ShippedConfigs.Callback)

    @dataclass
    class IntKeys:
        table: dict[int, str]

    with pytest.raises(SchemaExportError, match="keys must be str"):
        json_schema(IntKeys)
    with pytest.raises(TypeError, match="Minimum takes a number"):
        Minimum("1")


def test_the_exporter_describes_every_kind_of_annotation():
    properties = json_schema(EveryKindConfig)["properties"]

    assert properties["anything"]["x-naavik-untyped"] is True
    assert properties["nothing"] == {"type": "null", "default": None}
    assert "derived" not in properties
    assert properties["loose"]["anyOf"][0]["required"] == ["kind"]
    assert {"enum": ["auto"]} in properties["level"]["anyOf"]


def test_a_union_with_an_untyped_option_is_untyped():
    @dataclass
    class Partly:
        value: Any | int = 0

    assert json_schema(Partly)["properties"]["value"] == {"x-naavik-untyped": True, "default": 0}


def test_a_class_choice_offers_the_names_it_takes():
    @dataclass
    class Picks:
        name: Annotated[str, ChoosesClass(["Adam", "SGD"])] = "Adam"

    assert json_schema(Picks)["properties"]["name"] == {"type": "string", "enum": ["Adam", "SGD"], "default": "Adam"}
    with pytest.raises(TypeError, match="ChoosesClass takes the class names"):
        ChoosesClass([])


class Plain:
    """A class whose arguments are exported: `params` is given, `lr` may be what no config writes.
    `Callable` is not imported here, on purpose: as in torch's modules, the annotation names what the
    module only imports for type checkers, so it is resolved with `typing`'s names."""

    def __init__(self, params, lr: float | bytes = 0.1, mode: Literal["a", "b"] = "a",
                 decay: Callable | None = None, *, scale: tuple[float, float] = (1.0, 2.0), warmup: int) -> None:
        pass


class Open:
    def __init__(self, *args, **kwargs) -> None:
        pass


def test_class_arguments_are_read_from_each_classs_signature():
    @dataclass
    class Builds:
        name: str = "plain"
        kwargs: Annotated[dict[str, Any], ClassArguments(
            {"plain": Plain, "open": Open}, named_by="name", given=("params",))] = field(default_factory=dict)

    exported = json_schema(Builds)["properties"]["kwargs"]["x-naavik-class-arguments"]
    assert exported["named_by"] == "name"
    assert exported["classes"]["plain"] == {
        "type": "object", "additionalProperties": False, "required": ["warmup"], "properties": {
            "lr": {"type": "number", "default": 0.1},           # bytes: no config writes it
            "mode": {"enum": ["a", "b"], "default": "a"},
            "decay": {"type": "null", "default": None},         # a callable: only none is written
            "scale": {"type": "array", "minItems": 2, "maxItems": 2,
                      "prefixItems": [{"type": "number"}, {"type": "number"}], "default": [1.0, 2.0]},
            "warmup": {"type": "integer"},
        }}
    # **kwargs: any key is taken.
    assert exported["classes"]["open"] == {"type": "object", "properties": {}}
    with pytest.raises(TypeError, match="ClassArguments takes the classes and the key naming one"):
        ClassArguments({}, named_by="name")


def test_an_item_key_names_the_items_of_a_list():
    from naavik.components.json_schema import ItemKey

    param_groups = component_entry("optimizer").config_schema["properties"]["param_groups"]
    assert param_groups["anyOf"][0]["x-naavik-item-key"] == "match"
    with pytest.raises(TypeError, match="ItemKey takes a key name"):
        ItemKey("")
