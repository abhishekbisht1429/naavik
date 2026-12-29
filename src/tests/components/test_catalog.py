"""The component catalog (`naavik.components.catalog`) and the JSON Schema
exporter (`naavik.components.json_schema`): what components are and
accept, read from the code at the moment it is asked."""

from __future__ import annotations

import ast
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any, Literal, NotRequired, TypedDict

import pytest

import naavik
from naavik.components import LifecycleHook, Step, hook, reads, requires_resource, step, writes
from naavik.components.catalog import (
    EVENT_TYPE_MODULES,
    ComponentEntry,
    SESSION_TYPES,
    component_catalog,
    component_entry,
    event_catalog,
    optional_component_catalog,
    role_catalog,
)
from naavik.components.json_schema import (
    UNTYPED_KEYWORD,
    SchemaExportError,
    SchemaMarker,
    json_schema,
)
from naavik.components.__main__ import main as components_cli
from naavik.cli import main as naavik_cli


# The exporter -----------------------------------------------------------------------------


class Minimum(SchemaMarker):
    def __init__(self, value):
        self.value = value

    def keywords(self):
        return {"minimum": self.value}


class Spec(TypedDict):
    """A nested spec."""

    name: str
    kwargs: NotRequired[dict[str, Any]]


@dataclass
class Inner:
    depth: int = 1


@dataclass
class Example:
    """An example config.

    With a second paragraph."""

    every: Annotated[int, Minimum(1)]
    rate: float = 0.5
    label: str | None = None
    mode: Literal["fast", "slow"] = "fast"
    names: list[str] = field(default_factory=list)
    pair: tuple[int, str] = (1, "a")
    sizes: tuple[int, ...] = ()
    options: dict[str, float] = field(default_factory=dict)
    spec: Spec | None = None
    inner: Inner = field(default_factory=Inner)
    anything: Any = None
    flag: bool = False


def test_a_dataclass_exports_each_field_with_its_type_and_default():
    schema = json_schema(Example, title="example")
    properties = schema["properties"]

    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert schema["title"] == "example"
    assert schema["description"].startswith("An example config.")
    assert schema["type"] == "object" and schema["additionalProperties"] is False
    assert schema["required"] == ["every"]
    assert properties["every"] == {"type": "integer", "minimum": 1}
    assert properties["rate"] == {"type": "number", "default": 0.5}
    assert properties["label"] == {"type": ["string", "null"], "default": None}
    assert properties["mode"] == {"enum": ["fast", "slow"], "default": "fast"}
    assert properties["names"] == {"type": "array", "items": {"type": "string"}, "default": []}
    assert properties["pair"]["prefixItems"] == [{"type": "integer"}, {"type": "string"}]
    assert properties["pair"]["default"] == [1, "a"]
    assert properties["sizes"] == {"type": "array", "items": {"type": "integer"}, "default": []}
    assert properties["options"] == {"type": "object", "additionalProperties": {"type": "number"},
                                     "default": {}}
    assert properties["inner"]["properties"] == {"depth": {"type": "integer", "default": 1}}
    assert properties["anything"] == {UNTYPED_KEYWORD: True, "default": None}
    assert properties["flag"] == {"type": "boolean", "default": False}


def test_a_typed_dict_exports_its_keys_and_which_are_required():
    [spec, null] = json_schema(Example)["properties"]["spec"]["anyOf"]

    assert null == {"type": "null"}
    assert spec["description"] == "A nested spec."
    assert spec["required"] == ["name"]
    assert spec["additionalProperties"] is False
    assert spec["properties"] == {
        "name": {"type": "string"},
        "kwargs": {"type": "object", "additionalProperties": {UNTYPED_KEYWORD: True}},
    }


def test_an_annotation_it_cannot_describe_is_refused_with_the_field_named():
    @dataclass
    class Odd:
        handler: object = None

    with pytest.raises(SchemaExportError, match=r"Odd\.handler"):
        json_schema(Odd)


# The catalog ------------------------------------------------------------------------------


def test_every_registered_component_of_each_session_type_has_a_json_entry():
    for session_type in SESSION_TYPES:
        entries = component_catalog(session_type)
        assert entries and [entry.name for entry in entries] == sorted(entry.name for entry in entries)
        for entry in entries:
            exported = json.loads(json.dumps(entry.as_json()))
            assert exported["name"] == entry.name
            assert session_type in exported["session_types"]
            assert exported["config_schema"]["type"] == "object"


def test_a_component_is_described_from_its_registration_as_it_is_now():
    @requires_resource("event_emitter")
    @reads("logits")
    @writes("loss")
    @step("catalog_probe")
    class Probe(Step):
        """Compute a loss.

        More detail."""

        @dataclass
        class Config:
            scale: float = 1.0

        config_schema = Config

        def run(self, session, logits):
            return {"loss": logits}

    entry = component_entry("catalog_probe")
    assert (entry.kind, entry.summary, entry.reads, entry.writes) == (
        "step", "Compute a loss.", ("logits",), ("loss",))
    assert [(d.name, d.kind) for d in entry.dependencies] == [("event_emitter", "resource")]
    assert entry.config_schema["properties"] == {"scale": {"type": "number", "default": 1.0}}
    assert entry.implementation.endswith("Probe")

    @step("catalog_probe", overwrite=True)
    class Replaced(Step):
        """Replaced."""

        def run(self, session):
            return {}

    assert component_entry("catalog_probe").summary == "Replaced."      # never a stored copy


def test_a_component_without_a_config_schema_is_exported_as_untyped():
    @hook("catalog_untyped_probe")
    class Untyped(LifecycleHook):
        call_every = 1

    schema = component_entry("catalog_untyped_probe").config_schema
    assert schema["type"] == "object" and schema[UNTYPED_KEYWORD] is True


def test_an_unknown_component_or_session_type_is_refused_by_name():
    with pytest.raises(KeyError, match="no component 'no_such_component'"):
        component_entry("no_such_component")
    with pytest.raises(ValueError, match="unknown session type 'neither'"):
        component_catalog("neither")


def test_each_declared_role_is_listed_with_its_kind():
    for session_type in SESSION_TYPES:
        roles = role_catalog(session_type)
        assert roles
        assert all(role.kind in {"resource", "stateful_resource", "hook", "step"} for role in roles)


# Event types ------------------------------------------------------------------------------


def test_every_framework_event_type_is_in_the_event_catalog():
    names = {entry.name for entry in event_catalog()}

    assert {"writer.opened", "session.metrics", "checkpoint.saved", "mission.submitted",
            "launch.started", "operation.progress", "output.text"} <= names
    for entry in event_catalog():
        json.dumps(entry.as_json())
        assert entry.data_schema["title"] == entry.name


def test_every_module_defining_event_types_is_imported_by_the_event_catalog():
    root = Path(naavik.__file__).parent
    defining = set()
    for path in root.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            if isinstance(node, ast.ClassDef) and any(_is_event_type(d) for d in node.decorator_list):
                defining.add(".".join(path.relative_to(root.parent).with_suffix("").parts))
    assert defining == set(EVENT_TYPE_MODULES)


def _is_event_type(decorator) -> bool:
    """`@event_type(...)` or `@events.event_type(...)`."""
    function = decorator.func if isinstance(decorator, ast.Call) else decorator
    return getattr(function, "attr", getattr(function, "id", None)) == "event_type"


# CLI --------------------------------------------------------------------------------------


def test_the_cli_lists_components_and_prints_one_entry_as_json(capsys):
    assert naavik_cli(["components", "list"]) == 0
    listed = capsys.readouterr().out
    assert "data_recorder" in listed and "checkpointer" in listed

    assert components_cli(["schema", "data_recorder"]) == 0
    entry = json.loads(capsys.readouterr().out)
    assert entry["name"] == "data_recorder"
    assert "scalars" in entry["config_schema"]["properties"]

    assert components_cli(["list", "--session-type", "analysis", "--json"]) == 0
    assert {"trained_model", "data_recorder"} <= {e["name"] for e in json.loads(
        capsys.readouterr().out)}


def test_the_cli_refuses_an_unknown_component_or_package(capsys):
    assert components_cli(["schema", "no_such_component"]) == 2
    assert "no component 'no_such_component'" in capsys.readouterr().err
    assert components_cli(["list", "--components-package", "no_such_package_here"]) == 2
    assert "cannot import --components-package" in capsys.readouterr().err


# The built-ins' schemas are honest ----------------------------------------------------------

import re

import jsonschema
import yaml

from naavik.components.config import parse_session_config
from naavik.components.naming import implementation_of

_REPOSITORY = Path(naavik.__file__).resolve().parents[2]
_YAML_BLOCK = re.compile(r"```yaml\n(?P<body>.*?)```", re.S)


def _builtin_entries():
    for session_type in SESSION_TYPES:
        for entry in component_catalog(session_type):
            if entry.implementation.startswith("naavik."):
                yield session_type, entry


def test_no_builtin_config_key_is_left_untyped(image_datasets):
    untyped = sorted(
        f"{entry.name}.{key}"
        for _, entry in _builtin_entries()
        for key, schema in entry.config_schema.get("properties", {}).items()
        if UNTYPED_KEYWORD in schema
    )
    assert untyped == []


def test_every_builtin_default_is_valid_by_its_own_schema(image_datasets):
    for _, entry in _builtin_entries():
        for key, schema in entry.config_schema.get("properties", {}).items():
            if "default" in schema:
                rule = {k: v for k, v in schema.items() if k != "default"}
                jsonschema.validate(schema["default"], rule,
                                    cls=jsonschema.Draft202012Validator)


def _documented_sessions():
    pages = [_REPOSITORY / "README.md", *sorted((_REPOSITORY / "docs").rglob("*.md"))]
    for page in pages:
        for match in _YAML_BLOCK.finditer(page.read_text(encoding="utf-8")):
            try:
                config = yaml.safe_load(match["body"])
            except yaml.YAMLError:
                continue                 # a fragment, not a file
            # A session file; one with `includes` is only whole once loaded.
            if isinstance(config, dict) and "session_config" in config and "includes" not in config:
                yield page.relative_to(_REPOSITORY), config


def test_every_documented_component_entry_is_valid_by_the_catalog():
    checked = 0
    for page, config in _documented_sessions():
        session_type = (config.get("session_config") or {}).get("session_type", "training")
        view = parse_session_config(config, session_type=session_type)
        for name, entry in view.components.items():
            try:
                schema = component_entry(implementation_of(name), session_type).config_schema
            except KeyError:
                continue                 # the reader's own component in the example
            jsonschema.validate(entry.config, schema, cls=jsonschema.Draft202012Validator)
            checked += 1
    assert checked > 20                  # the examples were found and read


def test_every_builtin_says_what_it_does(image_datasets):
    assert sorted({entry.name for _, entry in _builtin_entries() if not entry.summary}) == []


def test_each_component_says_the_group_a_session_lists_it_under():
    from naavik.components import Hook, Resource, StatefulResource
    from naavik.session.components import component_group

    class AResource(Resource): ...
    class AStatefulResource(StatefulResource): ...
    class AHook(Hook): ...
    class AStep(Step): ...

    assert [component_group(cls) for cls in (AResource, AStatefulResource, AHook, AStep)] == \
        ["resources", "resources", "hooks", "steps"]
    entries = {entry.kind: entry.group for entry in component_catalog()}
    assert entries == {"resource": "resources", "stateful_resource": "resources",
                       "hook": "hooks", "step": "steps"}
    assert component_entry("data_recorder").as_json()["group"] == "hooks"


def test_each_component_category_declares_its_name_and_group_once():
    from naavik.components.base import COMPONENT_CATEGORIES
    from naavik.components.config import reserved_config_names
    from naavik.session.components import component_group

    for category in COMPONENT_CATEGORIES:
        class Member(category): ...
        assert component_group(Member) == category.category_group
        assert category.category_group in reserved_config_names()
    kinds = {entry.kind for entry in component_catalog()}
    assert kinds - {"stateful_resource"} <= {category.category_name for category in COMPONENT_CATEGORIES}


def test_a_component_says_whether_the_framework_or_the_project_provides_it():
    @step("catalog_origin_probe")
    class Probe(Step):
        def run(self, session):
            return {}

    assert component_entry("checkpointer").origin == "framework"
    assert component_entry("catalog_origin_probe").origin == "project"
    assert component_entry("checkpointer").as_json()["origin"] == "framework"


# What a field means, and where a component's code is ---------------------------------------


from naavik.components.json_schema import Description, Minimum as AtLeast  # noqa: E402


class Keyed(TypedDict):
    key: Annotated[str, Description("Names the item.")]
    extra: NotRequired[Annotated[int, Description("Only when asked for.")]]


@dataclass
class NestedDescribed:
    depth: Annotated[int, Description("How deep.")] = 1


@dataclass
class Described:
    every: Annotated[int, AtLeast(1), Description("  Iterations between two runs.  ")]
    nested: Annotated[NestedDescribed, Description("Settings of the nested part.")] = field(
        default_factory=NestedDescribed)
    keyed: Annotated[Keyed | None, Description("A keyed spec.")] = None


class DescribedOwner(Step):
    config_schema = Described

    def run(self, session):
        return {}


def test_a_fields_description_is_exported_wherever_the_field_is():
    properties = json_schema(Described)["properties"]
    assert properties["every"] == {"type": "integer", "minimum": 1, "description": "Iterations between two runs."}
    assert properties["nested"]["description"] == "Settings of the nested part."
    assert properties["nested"]["properties"]["depth"]["description"] == "How deep."
    assert properties["keyed"]["description"] == "A keyed spec."
    keyed = properties["keyed"]["anyOf"][0]["properties"]
    assert keyed["key"]["description"] == "Names the item."
    assert keyed["extra"]["description"] == "Only when asked for."


def test_a_description_only_describes_and_must_say_something():
    from naavik.components import parse_component_config

    assert parse_component_config(DescribedOwner, {"every": 3}).every == 3
    # The bound still holds beside it (a project's component is warned, not refused).
    with pytest.warns(FutureWarning, match="at least 1"):
        parse_component_config(DescribedOwner, {"every": 0})
    for empty in ("", "   ", None):
        with pytest.raises(TypeError, match="non-empty text"):
            Description(empty)


def test_a_component_entry_says_which_file_defines_its_class():
    from naavik.components.builtin import computation

    entry = component_entry("compute")
    assert entry.source_file == str(Path(computation.__file__).resolve())
    assert ComponentEntry.from_json(json.loads(json.dumps(entry.as_json()))) == entry


def test_a_component_defined_at_run_time_has_no_source_file():
    namespace = {"__name__": "catalog_defined_at_run_time"}
    exec(
        "from naavik.components import Step, step\n"
        "@step('catalog_run_time_probe')\n"
        "class RunTime(Step):\n"
        "    def run(self, session):\n"
        "        return {}\n",
        namespace,
    )
    entry = component_entry("catalog_run_time_probe")
    assert entry.source_file is None
    assert entry.implementation == "catalog_defined_at_run_time.RunTime"


def _undescribed(schema, path):
    """The fields of `schema` (nested ones too) without a description."""
    found = []
    for name, field_schema in (schema.get("properties") or {}).items():
        if not field_schema.get("description"):
            found.append(f"{path}.{name}")
        nested = [field_schema, field_schema.get("items") or {}]
        for alternative in field_schema.get("anyOf") or []:
            nested += [alternative, alternative.get("items") or {}]
        for part in nested:
            if part.get("properties"):
                found += _undescribed(part, f"{path}.{name}")
    return found


@pytest.mark.parametrize("session_type", SESSION_TYPES)
def test_every_field_of_a_builtin_components_config_says_what_it_means(session_type):
    undescribed = [field_path for entry in component_catalog(session_type) if entry.origin == "framework"
                   for field_path in _undescribed(entry.config_schema, entry.name)]
    assert undescribed == []


@pytest.fixture
def optional_packages_not_imported(monkeypatch):
    """As a new process: no optional built-in's package imported yet, so
    reading the optional catalog imports, and so registers, each one (the
    registry is reset around every test, and a module imports once)."""
    import sys

    from naavik.components.optional import OPTIONAL_COMPONENTS

    packages = {package.module for package in OPTIONAL_COMPONENTS.values()}
    for module in [name for name in sys.modules
                   if any(name == package or name.startswith(package + ".") for package in packages)]:
        monkeypatch.delitem(sys.modules, module)


@pytest.mark.parametrize("session_type", SESSION_TYPES)
def test_every_field_of_an_optional_builtins_config_says_what_it_means(session_type,
                                                                     optional_packages_not_imported):
    """The optional built-ins are not registered until one is named, so
    `component_catalog` alone does not list them: each importable here is
    read from the optional catalog."""
    importable = [optional.entry for optional in optional_component_catalog(session_type)
                  if optional.entry is not None]
    if not importable:
        pytest.skip(f"no optional built-in of a {session_type} session can be imported here")
    undescribed = [field_path for entry in importable
                   for field_path in _undescribed(entry.config_schema, entry.name)]
    assert undescribed == []
