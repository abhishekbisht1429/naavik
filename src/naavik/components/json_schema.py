"""JSON Schema (2020-12) of a dataclass, read from its annotations.

`json_schema(SomeConfig)` describes the mapping a component's
`config_schema` (or an event type's data) accepts: one property per field,
typed from the field's annotation, with its default and the class's
docstring. Nothing is stored: the schema is built from the class each time.

Annotations understood: `bool`, `int`, `float`, `str`, `None`, `Any`,
`X | Y` / `Optional`, `Literal[...]`, an `Enum`, `list` / `Sequence` /
`tuple` / `set` (`tuple[X, ...]` or fixed `tuple[X, Y]`), `dict` /
`Mapping`, `os.PathLike` (a string), a `TypedDict`, a nested dataclass, and `Annotated[T, ...]`
(its `SchemaMarker` metadata adds keywords -- a bound, `Description` text, `Deprecated`;
other metadata is ignored).
A bare `Any` is exported as an untyped value (`x-naavik-untyped`). Any
other annotation is refused with the field it is on: never guessed.
"""

from __future__ import annotations

import collections.abc
import copy
import dataclasses
import enum
import functools
import inspect
import json
import os
import types
import typing
from collections.abc import Iterable, Mapping, Sequence, Set
from typing import Any, Literal, Union, get_args, get_origin

JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema"

#: A value the annotation leaves open (`Any`): exported as accepting anything.
UNTYPED_KEYWORD = "x-naavik-untyped"


def schema_defaults(schema: Mapping | None) -> dict[str, Any]:
    """The settings a schema (`json_schema` of a component's `config_schema`) gives a default, with it."""
    properties = (schema or {}).get("properties") if isinstance(schema, Mapping) else None
    if not isinstance(properties, Mapping):
        return {}
    return {key: item["default"] for key, item in properties.items() if isinstance(item, Mapping) and "default" in item}


class SchemaMarker:
    """`Annotated[T, marker]` metadata: keywords it adds to `T`'s schema, and
    the same rule checked when a config is parsed, so what a schema says and
    what the parser accepts are one declaration."""

    def keywords(self) -> dict[str, Any]:
        raise NotImplementedError

    def problem(self, value: Any) -> str | None:
        """Why `value` breaks the rule (after its type was checked), or None."""
        raise NotImplementedError


class _Bound(SchemaMarker):
    keyword = ""
    phrase = ""

    def __init__(self, bound: float) -> None:
        if isinstance(bound, bool) or not isinstance(bound, (int, float)):
            raise TypeError(f"{type(self).__name__} takes a number; got {bound!r}")
        self.bound = bound

    def keywords(self) -> dict[str, Any]:
        return {self.keyword: self.bound}

    def problem(self, value: Any) -> str | None:
        return None if self._holds(value) else f"must be {self.phrase} {self.bound}"

    def _holds(self, value) -> bool:
        raise NotImplementedError

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.bound!r})"


class Minimum(_Bound):
    """`Annotated[int, Minimum(1)]`: at least the bound."""

    keyword, phrase = "minimum", "at least"

    def _holds(self, value) -> bool:
        return value >= self.bound


class ExclusiveMinimum(_Bound):
    """`Annotated[float, ExclusiveMinimum(0)]`: more than the bound."""

    keyword, phrase = "exclusiveMinimum", "more than"

    def _holds(self, value) -> bool:
        return value > self.bound


class Maximum(_Bound):
    """`Annotated[float, Maximum(1)]`: at most the bound."""

    keyword, phrase = "maximum", "at most"

    def _holds(self, value) -> bool:
        return value <= self.bound


class Description(SchemaMarker):
    """`Annotated[float, Description("Learning rate.")]`: what the field
    means, exported as the standard `description` keyword for an editor to
    show beside it. It only describes: a value is never refused for it."""

    def __init__(self, text: str) -> None:
        if not isinstance(text, str) or not text.strip():
            raise TypeError(f"Description takes non-empty text; got {text!r}")
        self.text = text.strip()

    def keywords(self) -> dict[str, Any]:
        return {"description": self.text}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return f"Description({self.text!r})"


#: Why a key is deprecated and what replaces it.
DEPRECATION_KEYWORD = "x-naavik-deprecation"


class Deprecated(SchemaMarker):
    """`Annotated[int | None, Deprecated("use call_every")]`: the key still
    works, and is on its way out. A config that writes it is told so, with
    this text (`component_config_deprecations`), and never refused for it.
    Exported as the standard `deprecated` keyword, the text as
    `x-naavik-deprecation`: an editor offers the key only where it is already
    written. It marks a key, so it goes outermost, on one with a default;
    anywhere else is refused (`check_schema`)."""

    def __init__(self, text: str) -> None:
        if not isinstance(text, str) or not text.strip():
            raise TypeError(f"Deprecated takes non-empty text saying what to do instead; got {text!r}")
        self.text = text.strip()

    def keywords(self) -> dict[str, Any]:
        return {"deprecated": True, DEPRECATION_KEYWORD: self.text}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return f"Deprecated({self.text!r})"


#: Says a string names code the framework imports (a dotted path, or a
#: name it looks up): an editor offers code completion rather than free text.
CODE_KEYWORD = "x-naavik-code"


class ChoosesCode(SchemaMarker):
    """`Annotated[str, ChoosesCode()]`: the string names code to import
    (`compute.function`, a dataset's `transform`). Exported as
    `x-naavik-code: true`; whether the code exists is checked where it is
    imported, which names the key. `suggestions` (called when the schema is
    exported: the names there are now) are exported as `examples`, which an
    editor suggests as one types; any other name is still taken."""

    def __init__(self, suggestions: typing.Callable[[], Iterable[str]] | None = None) -> None:
        self.suggestions = suggestions

    def keywords(self) -> dict[str, Any]:
        if self.suggestions is None:
            return {CODE_KEYWORD: True}
        return {CODE_KEYWORD: True, "examples": list(dict.fromkeys(self.suggestions()))}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return "ChoosesCode()" if self.suggestions is None else f"ChoosesCode({self.suggestions.__name__})"


#: Says a string is a checkpoint: a checkpoint directory's path, or a
#: reference to a launch's checkpoint (`launch:<id>/<experiment>@<iteration>`,
#: resolved where the run starts): an editor offers to choose one.
CHECKPOINT_KEYWORD = "x-naavik-checkpoint"


class ChoosesCheckpoint(SchemaMarker):
    """`Annotated[str, ChoosesCheckpoint()]`: the string is a checkpoint, a
    path or a reference to a launch's checkpoint
    (`naavik.session.checkpoint_references`). Exported as
    `x-naavik-checkpoint: true`, so every editor that draws the field offers
    to choose a checkpoint from the launches; whether it exists is checked
    where it is read."""

    def keywords(self) -> dict[str, Any]:
        return {CHECKPOINT_KEYWORD: True}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return "ChoosesCheckpoint()"


class ChoosesClass(SchemaMarker):
    """`Annotated[str, ChoosesClass(names)]`: the string names one of these
    classes (an optimizer in `torch.optim`, say), the set the code that
    resolves the name accepts. Exported as `enum`, so an editor offers
    exactly them; a name outside them is refused where the class is
    resolved, which names the key and the classes there are."""

    def __init__(self, names) -> None:
        names = tuple(names)
        if not names or not all(isinstance(name, str) and name for name in names):
            raise TypeError(f"ChoosesClass takes the class names; got {names!r}")
        self.names = names

    def keywords(self) -> dict[str, Any]:
        return {"enum": list(self.names)}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return f"ChoosesClass({self.names!r})"


#: Of a mapping of a class's constructor arguments: each class's arguments,
#: and the sibling key that names the class.
CLASS_ARGUMENTS_KEYWORD = "x-naavik-class-arguments"


class ClassArguments(SchemaMarker):
    """`Annotated[dict[str, Any], ClassArguments(classes, named_by="name",
    given=("params",))]`: the mapping holds the constructor arguments of the
    class its sibling key `named_by` names among `classes`. Exported as
    `x-naavik-class-arguments: {named_by, classes: {name: arguments}}`, each
    class's arguments a mapping read from its signature: an argument's type
    as a config can write it (a union's members it cannot write, a tensor
    say, left out; untyped when none is left), its default, required when it
    has none; `given` (what the code passes itself) left out. An editor shows
    the named class's arguments as fields; whether they fit is checked where
    the class is built."""

    def __init__(self, classes: Mapping[str, type], *, named_by: str, given: Iterable[str] = ()) -> None:
        if not classes or not isinstance(named_by, str) or not named_by:
            raise TypeError(f"ClassArguments takes the classes and the key naming one; got {classes!r}, {named_by!r}")
        self.classes = dict(classes)
        self.named_by = named_by
        self.given = frozenset(given)

    def keywords(self) -> dict[str, Any]:
        return {CLASS_ARGUMENTS_KEYWORD: {
            "named_by": self.named_by,
            "classes": {name: copy.deepcopy(_arguments_schema(owner, self.given))
                        for name, owner in self.classes.items()}}}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return f"ClassArguments({list(self.classes)!r}, named_by={self.named_by!r})"


@functools.cache
def _arguments_schema(owner: type, given: frozenset[str]) -> dict[str, Any]:
    """The keyword arguments `owner` is built with, as a mapping's schema
    (`ClassArguments`): those `given` left out, as are positional-only and
    `*args` ones; any other key refused unless it takes `**kwargs`."""
    properties: dict[str, Any] = {}
    required = []
    takes_any = False
    for parameter in _constructor_parameters(owner):
        if parameter.kind is parameter.VAR_KEYWORD:
            takes_any = True
            continue
        if parameter.kind in (parameter.VAR_POSITIONAL, parameter.POSITIONAL_ONLY) or parameter.name in given:
            continue
        exported = _writable_schema(parameter.annotation)
        if parameter.default is parameter.empty:
            required.append(parameter.name)
        else:
            default = _plain_json(parameter.default)
            try:
                json.dumps(default, allow_nan=False)
            except (TypeError, ValueError):
                pass                # not JSON (a callable, an object): the schema says nothing of it
            else:
                exported = {**exported, "default": default}
        properties[parameter.name] = exported
    arguments: dict[str, Any] = {"type": "object", "properties": properties}
    if required:
        arguments["required"] = required
    if not takes_any:
        arguments["additionalProperties"] = False
    return arguments


def _constructor_parameters(owner: type) -> list[inspect.Parameter]:
    """`owner.__init__`'s parameters but `self`, their annotations resolved;
    one that names what its module only imports for type checkers is
    resolved with `typing` and `collections.abc` names, else left
    unannotated."""
    try:
        return list(inspect.signature(owner.__init__, eval_str=True).parameters.values())[1:]
    except (TypeError, ValueError):     # no introspectable signature
        return []
    except NameError:
        pass
    module = inspect.getmodule(owner.__init__)
    namespace = {**vars(typing), **vars(collections.abc), **(vars(module) if module else {})}
    parameters = []
    for parameter in list(inspect.signature(owner.__init__).parameters.values())[1:]:
        annotation = parameter.annotation
        if isinstance(annotation, str):
            try:
                annotation = eval(annotation, namespace)    # noqa: S307 (as typing.get_type_hints does)
            except Exception:
                annotation = parameter.empty
        parameters.append(parameter.replace(annotation=annotation))
    return parameters


def _writable_schema(annotation: Any) -> dict[str, Any]:
    """The schema of the values of `annotation` a config can write: untyped
    when it has none, or none of it can be written."""
    if annotation is inspect.Parameter.empty:
        return {UNTYPED_KEYWORD: True}
    try:
        return _annotation_schema(_writable(annotation), path="")
    except SchemaExportError:
        return {UNTYPED_KEYWORD: True}


def _writable(annotation: Any) -> Any:
    """`annotation` without the members of its unions a config cannot write
    (`float | Tensor` is `float`), and an iterable a list, all the way down."""
    origin = get_origin(annotation)
    arguments = get_args(annotation)
    if origin in (Union, types.UnionType):
        kept = [option for option in (_writable(argument) for argument in arguments) if _exports(option)]
        return Union[tuple(kept)] if kept else annotation
    if origin in (collections.abc.Iterable, collections.abc.Sequence) and arguments:
        return list[_writable(arguments[0])]
    if origin in (tuple, list) and arguments:
        return origin[tuple(argument if argument is Ellipsis else _writable(argument) for argument in arguments)]
    return annotation


def _exports(annotation: Any) -> bool:
    try:
        _annotation_schema(annotation, path="")
    except SchemaExportError:
        return False
    return True


#: The key that names each item of a list of mappings.
ITEM_KEY_KEYWORD = "x-naavik-item-key"


class ItemKey(SchemaMarker):
    """`Annotated[list[Spec], ItemKey("match")]`: each item is named by its
    `match`, so an override picks it as `param_groups[match=head.*]` and
    still finds it when the list is reordered. Exported as
    `x-naavik-item-key`; a selector that picks no item or several is
    refused where it is applied, naming the address."""

    def __init__(self, key: str) -> None:
        if not isinstance(key, str) or not key:
            raise TypeError(f"ItemKey takes a key name; got {key!r}")
        self.key = key

    def keywords(self) -> dict[str, Any]:
        return {ITEM_KEY_KEYWORD: self.key}

    def problem(self, value: Any) -> str | None:
        return None

    def __repr__(self) -> str:
        return f"ItemKey({self.key!r})"


class SchemaExportError(TypeError):
    """An annotation the exporter cannot describe; names the field."""


def json_schema(schema: type, *, title: str | None = None) -> dict[str, Any]:
    """The JSON Schema of the mapping dataclass `schema` accepts."""
    exported = _dataclass_schema(schema, path=schema.__qualname__)
    if title is not None:
        exported = {"title": title, **exported}
    return {"$schema": JSON_SCHEMA_DIALECT, **exported}


def _dataclass_schema(schema: type, *, path: str) -> dict[str, Any]:
    if not (isinstance(schema, type) and dataclasses.is_dataclass(schema)):
        raise SchemaExportError(f"{path}: {schema!r} is not a dataclass")
    hints = _hints(schema, path)
    properties: dict[str, Any] = {}
    required: list[str] = []
    for field in dataclasses.fields(schema):
        if not field.init:
            continue
        where = f"{path}.{field.name}"
        exported = _annotation_schema(hints[field.name], path=where)
        default = _default(field)
        if default is not dataclasses.MISSING:
            exported = {**exported, "default": default}
        elif field.default is dataclasses.MISSING and field.default_factory is dataclasses.MISSING:
            required.append(field.name)
        properties[field.name] = exported
    result: dict[str, Any] = {"type": "object", "properties": properties,
                              "additionalProperties": False}
    if required:
        result["required"] = required
    description = _description(schema)
    if description:
        result = {"description": description, **result}
    return result


def _hints(owner: type, path: str) -> dict[str, Any]:
    try:
        return typing.get_type_hints(owner, include_extras=True)
    except Exception as error:      # NameError, TypeError: an unresolvable annotation
        raise SchemaExportError(f"{path}: cannot resolve its annotations: {error}") from error


def _default(field: dataclasses.Field) -> Any:
    """The field's default as JSON, or MISSING when it has none or it is not
    JSON (a callable, an object): then the schema says nothing about it."""
    if field.default is not dataclasses.MISSING:
        value = field.default
    elif field.default_factory is not dataclasses.MISSING:
        value = field.default_factory()
    else:
        return dataclasses.MISSING
    value = _plain_json(value)
    try:
        json.dumps(value)
    except (TypeError, ValueError):
        return dataclasses.MISSING
    return value


def _plain_json(value: Any) -> Any:
    if isinstance(value, enum.Enum):
        return value.value
    if isinstance(value, Mapping):
        return {key: _plain_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, frozenset, set)):
        return [_plain_json(item) for item in value]
    return value


def _description(owner: type) -> str | None:
    doc = owner.__dict__.get("__doc__")
    if not doc or (dataclasses.is_dataclass(owner) and doc.startswith(owner.__name__ + "(")):
        return None             # the signature dataclasses writes when there is none
    return inspect.cleandoc(doc)


_SCALARS = {bool: "boolean", int: "integer", float: "number", str: "string", type(None): "null"}


def _annotation_schema(annotation: Any, *, path: str) -> dict[str, Any]:
    if annotation is Any:
        return {UNTYPED_KEYWORD: True}
    if annotation in _SCALARS:
        return {"type": _SCALARS[annotation]}
    if annotation is os.PathLike:
        return {"type": "string"}          # a path, written in a config as text
    if annotation is None:
        return {"type": "null"}
    origin = get_origin(annotation)
    arguments = get_args(annotation)
    if origin is typing.Annotated:
        exported = _annotation_schema(arguments[0], path=path)
        for metadata in arguments[1:]:
            if isinstance(metadata, SchemaMarker):
                exported = {**exported, **metadata.keywords()}
        return exported
    if origin is Literal:
        values = [_plain_json(value) for value in arguments]
        return {"enum": values}
    if origin in (Union, types.UnionType):
        return _union_schema(arguments, path=path)
    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        return {"enum": [member.value for member in annotation]}
    if _is_typed_dict(annotation):
        return _typed_dict_schema(annotation, path=path)
    if isinstance(annotation, type) and dataclasses.is_dataclass(annotation):
        return _dataclass_schema(annotation, path=path)
    container = origin if origin is not None else annotation
    if container is tuple and arguments and arguments[-1] is not Ellipsis:
        return {"type": "array", "minItems": len(arguments), "maxItems": len(arguments),
                "prefixItems": [_annotation_schema(item, path=f"{path}[{index}]")
                                for index, item in enumerate(arguments)]}
    if isinstance(container, type) and issubclass(container, Mapping):
        exported: dict[str, Any] = {"type": "object"}
        if len(arguments) == 2:
            if arguments[0] not in (str, Any):
                raise SchemaExportError(f"{path}: a mapping's keys must be str to be JSON "
                                        f"object keys; got {arguments[0]!r}")
            values = _annotation_schema(arguments[1], path=f"{path}[*]")
            exported["additionalProperties"] = values
        return exported
    if isinstance(container, type) and (
            issubclass(container, (Sequence, Set)) and not issubclass(container, (str, bytes))):
        exported = {"type": "array"}
        if arguments:
            exported["items"] = _annotation_schema(arguments[0], path=f"{path}[*]")
        return exported
    raise SchemaExportError(f"{path}: cannot describe the annotation {annotation!r} "
                            "as JSON Schema")


def _union_schema(arguments: tuple, *, path: str) -> dict[str, Any]:
    alternatives = [_annotation_schema(argument, path=path) for argument in arguments]
    if any(UNTYPED_KEYWORD in alternative for alternative in alternatives):
        return {UNTYPED_KEYWORD: True}
    if all(set(alternative) == {"type"} for alternative in alternatives):
        names = []
        for alternative in alternatives:
            if alternative["type"] not in names:
                names.append(alternative["type"])
        return {"type": names[0] if len(names) == 1 else names}
    return {"anyOf": alternatives}


def _is_typed_dict(annotation: Any) -> bool:
    return isinstance(annotation, type) and issubclass(annotation, dict) and hasattr(
        annotation, "__required_keys__")


def _typed_dict_schema(annotation: type, *, path: str) -> dict[str, Any]:
    """A TypedDict's keys. Which are required is read from the resolved
    annotations (`Required` / `NotRequired`, else the class's totality): with
    `from __future__ import annotations` Python cannot see them when it
    builds `__required_keys__`."""
    hints = _hints(annotation, f"{path} ({annotation.__qualname__})")
    total = getattr(annotation, "__total__", True)
    properties = {}
    required = []
    for key, value in hints.items():
        origin = get_origin(value)
        if origin in (typing.Required, typing.NotRequired):
            is_required = origin is typing.Required
            value = get_args(value)[0]
        else:
            is_required = total
        if is_required:
            required.append(key)
        properties[key] = _annotation_schema(value, path=f"{path}.{key}")
    exported: dict[str, Any] = {"type": "object", "properties": properties,
                                "additionalProperties": False}
    if required:
        exported["required"] = required
    description = _description(annotation)
    if description:
        exported = {"description": description, **exported}
    return exported
