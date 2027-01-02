"""Uniform configuration parsing for components that opt in.

A component sets ``config_schema`` to a dataclass (in its class, or with
``@configuration_schema``); its fields validate the
*shape* of the configuration -- which keys are required, which are accepted,
and what they are coerced to -- while ``__post_init__`` validates *meaning*,
such as a head count dividing an embedding width.

Each given value is checked against its field's annotation before
``__post_init__`` runs (`annotation_problem`), by the same rules the
exported JSON Schema states (`naavik.components.json_schema`): the
annotation is the one declaration of a key's type. The built-ins are held to
it; a component of a project whose value does not match its own annotation
is warned about (FutureWarning), not refused, since those annotations were
never checked before.
"""

import enum
import os
import types
import typing
import warnings
from collections.abc import Iterator, Mapping, Sequence, Set
from dataclasses import MISSING, dataclass, fields, is_dataclass
from typing import Any, ClassVar, Literal, Union, get_args, get_origin

from naavik.components.json_schema import Deprecated, SchemaMarker


@dataclass(frozen=True)
class NoOptions:
    """The `config_schema` of a component that has no options: any key given
    to it is refused, as a misspelling would otherwise be ignored. Keys of a
    checkpoint written before it had a schema are dropped on restore."""

    unknown_keys_dropped_on_restore: ClassVar[bool] = True


def _plain(value: Any) -> Any:
    """Return `value` with OmegaConf containers converted to dict/list.

    Keys are kept as they are. Turning them into strings here would make a
    mistyped key (a YAML `1:` where a name was meant) look valid to every
    schema, and fail only when the value is finally used.
    """
    if isinstance(value, Mapping):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
        return [_plain(item) for item in value]
    return value


def _coerce(value: Any, annotation: Any) -> Any:
    """Coerce a sequence to a tuple when the field is annotated as one
    (through `Annotated[...]`, whose markers do not change the type)."""
    if not isinstance(value, list):
        return value
    if isinstance(annotation, str):
        # `from __future__ import annotations` leaves the annotation a string.
        text = annotation.strip()
        for wrapper in ("typing.Annotated[", "Annotated["):
            if text.startswith(wrapper):
                text = text[len(wrapper):].lstrip()
        return tuple(value) if text.startswith("tuple") else value
    if get_origin(annotation) is typing.Annotated:
        annotation = get_args(annotation)[0]
    if annotation is tuple or get_origin(annotation) is tuple:
        return tuple(value)
    return value


def _accepted_keys(schema: type) -> list[str]:
    return [field.name for field in fields(schema)]


def _check_no_reserved_fields(component_class: type, schema: type) -> None:
    """Refuse a schema field named like a component's wiring key: the session
    takes that key out of the entry as wiring, so the field could never be
    given, and would quietly keep its default."""
    # Imported here: `config` is the session-configuration module, which this
    # module otherwise has no need of.
    from naavik.components.config import (
        DEPENDENCY_BINDINGS_KEY,
        LEGACY_DEPENDENCY_BINDINGS_KEY,
    )

    reserved = {DEPENDENCY_BINDINGS_KEY, LEGACY_DEPENDENCY_BINDINGS_KEY}
    clashing = sorted(reserved & set(_accepted_keys(schema)))
    if clashing:
        raise TypeError(
            f"{_name(component_class)} config_schema declares "
            f"{', '.join(repr(name) for name in clashing)}, which is reserved: "
            "in a component's entry it holds the component's own wiring "
            f"('{DEPENDENCY_BINDINGS_KEY}', formerly "
            f"'{LEGACY_DEPENDENCY_BINDINGS_KEY}') and never reaches the "
            "component. Rename the field."
        )


def check_schema(component_class: type, schema: Any) -> None:
    """Refuse (``TypeError``) a ``config_schema`` no configuration of
    `component_class` could be parsed into: one that is not a dataclass,
    that has a field the component would never be given, or that does not
    extend the schema of a parent component, whose code reads its own fields
    from the same ``self.cfg``. Refuse too a `Deprecated` marker that could
    not do its work (`_check_deprecated_keys`)."""
    if not isinstance(schema, type) or not is_dataclass(schema):
        raise TypeError(
            f"{_name(component_class)} config_schema must be a dataclass; "
            f"got {schema!r}"
        )
    _check_no_reserved_fields(component_class, schema)
    _check_deprecated_keys(component_class, schema)
    from naavik.components.base import hidden_settings_problem

    hidden = hidden_settings_problem(component_class)
    if hidden is not None:
        raise TypeError(f"{_name(component_class)}: {hidden}")
    for base in component_class.__mro__[1:]:
        if "config_schema" not in vars(base):
            continue
        inherited = vars(base)["config_schema"]
        if inherited is None:
            break                          # turned off there, or `Component` itself
        if is_dataclass(inherited) and fields(inherited) and not issubclass(schema, inherited):
            raise TypeError(
                f"{_name(component_class)}: its configuration schema "
                f"{schema.__name__} must extend {inherited.__name__}, the schema "
                f"of its parent {base.__name__}: "
                f"class {schema.__name__}({inherited.__name__})"
            )


def _message(error: BaseException) -> str:
    """An error as a problem's text (its type, when it says nothing)."""
    return f"{type(error).__name__}: {error}" if not str(error) else str(error)


def component_config_problems(component_class: type, config: Mapping | None) -> tuple[str, ...]:
    """What is wrong with `config` for `component_class`, by its
    ``config_schema`` (`parse_component_config`); nothing for a component
    without one, which is handed its config as given -- unless its
    constructor takes none, so nothing would read it. A value left to the
    launch (`ask_at_launch`) is not known yet, so never wrong: the config is
    checked without it (`_check_what_is_given`), and whole once a launch
    gives it."""
    from naavik.components.base import undeclared_config_problem
    from naavik.session.ask_at_launch import asked_in

    if component_class.config_schema is None:
        problem = undeclared_config_problem(component_class, config)
        return () if problem is None else (problem,)
    try:
        if next(asked_in(config), None) is None:
            parse_component_config(component_class, config)
        else:
            _check_what_is_given(component_class, config)
    except (TypeError, ValueError) as error:
        return (_message(error),)
    return ()


def component_config_deprecations(component_class: type, config: Mapping | None) -> tuple[str, ...]:
    """What `config` writes for `component_class` that its ``config_schema``
    marks `Deprecated`, inside a mapping or list too, each as `log_every is
    deprecated: use call_every`; nothing for a key left out, or a component
    without a schema. Such a config is not wrong for it
    (`component_config_problems`). A config that is wrong is told what can be
    told of it."""
    schema = component_class.config_schema
    if schema is None or not isinstance(config, Mapping):
        return ()
    try:
        hints = typing.get_type_hints(schema, include_extras=True)
    except Exception:       # parsing says so, or never checks it (`_check_types`)
        return ()
    return tuple(f"{path} is deprecated: {marker.text}"
                 for key, value in _plain(config).items() if key in hints
                 for path, marker in _deprecated_in(value, hints[key], str(key)))


def parse_component_config(
        component_class: type,
        config: Mapping | None,
) -> Any:
    """Return `config` parsed into the component's ``config_schema``.

    Raises ``TypeError`` or ``ValueError`` -- whichever the underlying failure
    is -- wrapped in the ``Invalid <name> config: ...`` shape the framework
    uses elsewhere.
    """
    schema, arguments = _arguments(component_class, config)
    try:
        parsed = schema(**arguments)
    except (TypeError, ValueError) as error:
        raise type(error)(
            f"Invalid {_name(component_class)} config: {error}"
        ) from error
    # After `__post_init__`, so a value both refuse keeps its own message;
    # one only the annotation refuses is refused here.
    _check_types(component_class, schema, arguments)
    return parsed


class SettingNotKnown(Exception):
    """A setting that cannot be read yet was used: `setting` says which, and
    `at_launch` whether a launch gives it (nothing is wrong then)."""

    def __init__(self, setting: "UnreadSetting"):
        why = "is asked at launch" if setting.at_launch else "is missing, or cannot be read"
        super().__init__(f"{setting.place}, which {why}")
        self.at_launch = setting.at_launch


class UnreadSetting:
    """What stands for a setting that cannot be read yet, in a configuration
    read as far as it can be (`readable_config`): any use of it raises
    `SettingNotKnown`, so nothing is worked out from a value nobody gave."""

    def __init__(self, place: str, *, at_launch: bool = False):
        self.__dict__.update(place=place, at_launch=at_launch)

    def __repr__(self) -> str:
        return f"<{self.place}: not known yet>"

    def __getattr__(self, name: str):
        if name.startswith("__") and name.endswith("__"):
            raise AttributeError(name)      # what Python itself looks for (copying it, say)
        raise SettingNotKnown(self)

    def _used(self, *args, **kwargs):
        raise SettingNotKnown(self)

    __bool__ = __str__ = __format__ = __hash__ = __eq__ = __ne__ = __lt__ = __le__ = __gt__ = __ge__ = _used
    __len__ = __iter__ = __contains__ = __getitem__ = __call__ = __int__ = __float__ = __index__ = _used
    __add__ = __radd__ = __sub__ = __rsub__ = __mul__ = __rmul__ = __truediv__ = __rtruediv__ = _used
    __mod__ = __rmod__ = __floordiv__ = __rfloordiv__ = __neg__ = _used


def readable_config(component_class: type, config: Any) -> tuple[Any, tuple[UnreadSetting, ...]]:
    """`config` as far as it can be read into the component's
    ``config_schema``, and the settings that cannot be: one asked at launch
    (or what is, inside a mapping or list), missing, or refused. Each of
    those is an `UnreadSetting`; a key the schema does not have is left out.
    `config` that is no mapping at all leaves every setting unread. None
    for a component without a schema.

    Only for what must be told before the whole is known (the keys a planned
    step reads): the schema's own checks (`__post_init__`) run when they can,
    and decide nothing."""
    from naavik.session.ask_at_launch import is_asked, place_text

    schema = component_class.config_schema
    if schema is None:
        return None, ()
    check_schema(component_class, schema)
    values = {} if config is None else _plain(config) if isinstance(config, Mapping) else None
    unread: list[UnreadSetting] = []

    def not_read(place: str, at_launch: bool) -> UnreadSetting:
        unread.append(UnreadSetting(place, at_launch=at_launch))
        return unread[-1]

    def marked(value: Any, at: tuple) -> Any:
        if is_asked(value):
            return not_read(place_text(at), True)
        if isinstance(value, dict):
            return {key: marked(item, (*at, key)) for key, item in value.items()}
        if isinstance(value, list):
            return [marked(item, (*at, index)) for index, item in enumerate(value)]
        return value

    def setting(field: Any) -> Any:
        if values is None:
            return not_read(field.name, is_asked(config))
        if field.name not in values:
            if field.default is not MISSING:
                return field.default
            return not_read(field.name, False) if field.default_factory is MISSING else field.default_factory()
        value = _coerce(values[field.name], field.type)
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")     # what a project's is only warned about, it is built with
                _check_types(component_class, schema, {field.name: value}, but_asked=True)
        except (TypeError, ValueError):
            return not_read(field.name, False)
        return _coerce(marked(values[field.name], (field.name,)), field.type)

    def made() -> Any:
        unread.clear()
        settings = schema.__new__(schema)
        for field in fields(schema):
            if field.init:
                object.__setattr__(settings, field.name, setting(field))
        return settings

    settings = made()
    if hasattr(schema, "__post_init__"):
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                settings.__post_init__()
        except Exception:       # it needs what is not known, or refuses what is
            settings = made()   # as written: nothing half done by it
    return settings, tuple(unread)


def _check_what_is_given(component_class: type, config: Mapping | None) -> None:
    """As `parse_component_config` of a config that leaves values to its
    launch: its keys, and each value against its field's annotation, inside
    a mapping or list too, all but those asked. What the schema says of the values together
    (`__post_init__`) needs them all, so waits for the launch."""
    from naavik.session.ask_at_launch import is_asked

    if is_asked(config):
        return
    _check_types(component_class, *_arguments(component_class, config), but_asked=True)


def _arguments(component_class: type, config: Mapping | None) -> tuple[type, dict[str, Any]]:
    """The component's ``config_schema`` and what it is made with: `config`,
    its keys checked (none unknown, none required left out), each value
    coerced to its field."""
    schema = component_class.config_schema
    check_schema(component_class, schema)

    if config is None:
        config = {}
    if not isinstance(config, Mapping):
        raise TypeError(f"{_name(component_class)} config must be a mapping")

    values = _plain(config)
    accepted = _accepted_keys(schema)

    # A schema may refuse keys with its own message before the generic
    # unknown-key one (for example, keys of a format it no longer reads).
    check_keys = getattr(schema, "check_keys", None)
    if check_keys is not None:
        try:
            check_keys(values)
        except (TypeError, ValueError) as error:
            raise type(error)(f"Invalid {_name(component_class)} config: {error}") from error

    unknown = sorted(set(values) - set(accepted), key=str)
    if unknown:
        raise ValueError(
            f"Invalid {_name(component_class)} config: unknown keys "
            f"{unknown}. Accepted keys: {accepted}"
        )

    missing = [
        field.name
        for field in fields(schema)
        if field.name not in values
        and field.default is MISSING
        and field.default_factory is MISSING  # type: ignore[misc]
    ]
    if missing:
        raise ValueError(
            f"Invalid {_name(component_class)} config: missing required keys "
            f"{sorted(missing)}"
        )

    annotations = {field.name: field.type for field in fields(schema)}
    return schema, {
        key: _coerce(value, annotations[key])
        for key, value in values.items()
    }


def _enforces_types(component_class: type) -> bool:
    """The framework's own components are refused on a value their
    annotation does not admit; a project's are warned about."""
    return component_class.__module__.split(".", 1)[0] in ("naavik", "training_framework")


def _check_types(component_class: type, schema: type, arguments: Mapping, *, but_asked: bool = False) -> None:
    """Each of `arguments` against its field's annotation (`but_asked`: as
    `annotation_problem`)."""
    enforced = _enforces_types(component_class)
    try:
        hints = typing.get_type_hints(schema, include_extras=True)
    except Exception as error:     # an annotation that cannot be resolved
        if enforced:
            raise TypeError(f"{_name(component_class)} config_schema annotations cannot be "
                            f"resolved: {error}") from error
        return                     # a project's: never checked before, not now
    for key, value in arguments.items():
        try:
            problem = annotation_problem(value, hints[key], key, but_asked=but_asked)
        except TypeError:
            if enforced:
                raise          # a built-in's annotation the checker must read
            continue           # a project's (`Callable`, its own class): never checked
        if problem is None:
            continue
        message = f"Invalid {_name(component_class)} config: {problem}"
        if enforced:
            # ValueError, as the components' own config checks raise for a
            # value of the wrong kind (`positive_every`, `_key`, `_pair`).
            raise ValueError(message)
        warnings.warn(f"{message}. This will be refused in a future release: correct "
                      "the value, or the annotation in the component's config_schema",
                      FutureWarning, stacklevel=4)


def annotation_problem(value: Any, annotation: Any, path: str, *, but_asked: bool = False) -> str | None:
    """Why `value` is not what `annotation` admits (naming `path`), or None.
    The same rules `json_schema` exports: `int` excludes `bool`, `float`
    takes an `int`, a sequence is a list or tuple, a mapping's keys are
    strings, a TypedDict has its required keys and no others. `but_asked`:
    nothing is said of a value left to the launch (`ask_at_launch`), here or
    inside `value`; the rest is checked."""
    from naavik.session.ask_at_launch import asked_in, is_asked

    if annotation is Any or (but_asked and is_asked(value)):
        return None
    origin, arguments = get_origin(annotation), get_args(annotation)
    if origin is typing.Annotated:
        problem = annotation_problem(value, arguments[0], path, but_asked=but_asked)
        if problem is not None:
            return problem
        if but_asked and next(asked_in(value), None) is not None:
            return None     # a rule of the whole value, which is not known yet
        for marker in arguments[1:]:
            if isinstance(marker, SchemaMarker):
                broken = marker.problem(value)
                if broken is not None:
                    return f"{path} {broken}; got {value!r}"
        return None
    if origin in (Union, types.UnionType):
        problems = [annotation_problem(value, option, path, but_asked=but_asked) for option in arguments]
        if any(problem is None for problem in problems):
            return None
        # The one option of the value's kind says why it fails (`spec has
        # unknown keys`, `views must be at least 1`), not "must be X or null".
        near = [problem for option, problem in zip(arguments, problems)
                if _of_kind(value, option)]
        if len(near) == 1:
            return near[0]
        return f"{path} must be {_phrase(annotation)}; got {value!r}"
    if origin is Literal:
        if any(type(value) is type(option) and value == option for option in arguments):
            return None
        return f"{path} must be one of {list(arguments)}; got {value!r}"
    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        if isinstance(value, annotation) or value in {member.value for member in annotation}:
            return None
        return f"{path} must be one of {[member.value for member in annotation]}; got {value!r}"
    if annotation is os.PathLike:
        if isinstance(value, (str, os.PathLike)):
            return None
        return f"{path} must be a path; got {value!r}"
    scalar = _SCALAR_CHECKS.get(annotation)
    if scalar is not None:
        return None if scalar(value) else f"{path} must be {_phrase(annotation)}; got {value!r}"
    if _is_typed_dict(annotation):
        return _typed_dict_problem(value, annotation, path, but_asked=but_asked)
    if isinstance(annotation, type) and is_dataclass(annotation):
        # An object the Python API passes ready-made (a `Schedule`).
        if isinstance(value, annotation):
            return None
        return f"{path} must be a {annotation.__name__}; got {value!r}"
    container = origin if origin is not None else annotation
    if isinstance(container, type) and issubclass(container, Mapping):
        if not isinstance(value, Mapping):
            return f"{path} must be a mapping; got {value!r}"
        if len(arguments) == 2:
            for key, item in value.items():
                if arguments[0] is str and not isinstance(key, str):
                    return f"{path} keys must be strings; got {key!r}"
                problem = annotation_problem(item, arguments[1], f"{path}.{key}", but_asked=but_asked)
                if problem is not None:
                    return problem
        return None
    if isinstance(container, type) and issubclass(container, (Sequence, Set)) and not issubclass(
            container, (str, bytes)):
        if not isinstance(value, (list, tuple, set, frozenset)):
            return f"{path} must be a list; got {value!r}"
        if container is tuple and arguments and arguments[-1] is not Ellipsis:
            if len(value) != len(arguments):
                return f"{path} must have {len(arguments)} items; got {value!r}"
            items = list(zip(value, arguments))
        else:
            items = [(item, arguments[0]) for item in value] if arguments else []
            # (a set from the Python API: still an array in JSON)
        for index, (item, item_annotation) in enumerate(items):
            problem = annotation_problem(item, item_annotation, f"{path}[{index}]", but_asked=but_asked)
            if problem is not None:
                return problem
        return None
    raise TypeError(f"{path}: cannot check a value against the annotation {annotation!r}")


def _of_kind(value: Any, annotation: Any) -> bool:
    """Whether `value` is the kind of value `annotation` describes (a
    mapping, a list, a number...), whatever is inside it or its bounds."""
    origin, arguments = get_origin(annotation), get_args(annotation)
    if origin is typing.Annotated:
        return _of_kind(value, arguments[0])
    if origin in (Union, types.UnionType):
        return any(_of_kind(value, option) for option in arguments)
    if annotation is Any or origin is Literal or (
            isinstance(annotation, type) and issubclass(annotation, enum.Enum)):
        return False        # a choice: right or wrong, nothing nearer to say
    scalar = _SCALAR_CHECKS.get(annotation)
    if scalar is not None:
        return scalar(value)
    if annotation is os.PathLike:
        return isinstance(value, (str, os.PathLike))
    if isinstance(annotation, type) and is_dataclass(annotation):
        return isinstance(value, annotation)
    container = origin if origin is not None else annotation
    if _is_typed_dict(annotation) or (isinstance(container, type) and issubclass(container, Mapping)):
        return isinstance(value, Mapping)
    if isinstance(container, type) and issubclass(container, (Sequence, Set)):
        return isinstance(value, (list, tuple, set, frozenset))
    return False


_SCALAR_CHECKS = {
    bool: lambda value: isinstance(value, bool),
    int: lambda value: isinstance(value, int) and not isinstance(value, bool),
    float: lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    str: lambda value: isinstance(value, str),
    type(None): lambda value: value is None,
    None: lambda value: value is None,
}


def _phrase(annotation: Any) -> str:
    """How an error names what `annotation` admits."""
    names = {bool: "true or false", int: "an integer", float: "a number", str: "a string",
             type(None): "null", None: "null"}
    if annotation in names:
        return names[annotation]
    origin, arguments = get_origin(annotation), get_args(annotation)
    if origin in (Union, types.UnionType):
        return " or ".join(_phrase(option) for option in arguments)
    if origin is typing.Annotated:
        return _phrase(arguments[0])
    if origin is Literal:
        return " or ".join(repr(option) for option in arguments)
    container = origin if origin is not None else annotation
    if isinstance(container, type) and issubclass(container, Mapping):
        return "a mapping"
    if isinstance(container, type) and issubclass(container, (Sequence, Set)):
        return "a list"
    return getattr(annotation, "__name__", repr(annotation))


def _is_typed_dict(annotation: Any) -> bool:
    return isinstance(annotation, type) and issubclass(annotation, dict) and hasattr(
        annotation, "__required_keys__")


def _typed_dict_keys(annotation: type) -> tuple[dict[str, Any], set[str]]:
    """A TypedDict's keys with their annotations, and those it requires."""
    hints = typing.get_type_hints(annotation, include_extras=True)
    total = getattr(annotation, "__total__", True)
    required = set()
    for key, hint in hints.items():
        origin = get_origin(hint)
        if origin in (typing.Required, typing.NotRequired):
            hints[key] = get_args(hint)[0]
            if origin is typing.Required:
                required.add(key)
        elif total:
            required.add(key)
    return hints, required


def _typed_dict_problem(value: Any, annotation: type, path: str, *, but_asked: bool) -> str | None:
    if not isinstance(value, Mapping):
        return f"{path} must be a mapping; got {value!r}"
    hints, required = _typed_dict_keys(annotation)
    unknown = sorted(str(key) for key in set(value) - set(hints))
    if unknown:
        return f"{path} has unknown keys {unknown}; accepted keys: {sorted(hints)}"
    absent = sorted(required - set(value))
    if absent:
        return f"{path} is missing the keys {absent}"
    for key, item in value.items():
        problem = annotation_problem(item, hints[key], f"{path}.{key}", but_asked=but_asked)
        if problem is not None:
            return problem
    return None


def _deprecated_in(value: Any, annotation: Any, path: str) -> Iterator[tuple[str, Deprecated]]:
    """The deprecated keys written at `path` and inside `value`, each with
    its marker. A value that may be of several kinds is read as the one it
    is; one that is none of them says nothing."""
    origin, arguments = get_origin(annotation), get_args(annotation)
    if origin is typing.Annotated:
        yield from ((path, marker) for marker in arguments[1:] if isinstance(marker, Deprecated))
        yield from _deprecated_in(value, arguments[0], path)
    elif origin in (Union, types.UnionType):
        option = next((option for option in arguments if _admits(option, value, path)), None)
        if option is not None:
            yield from _deprecated_in(value, option, path)
    elif _is_typed_dict(annotation):
        if isinstance(value, Mapping):
            hints, _ = _resolved_keys(annotation)
            for key, item in value.items():
                if key in hints:
                    yield from _deprecated_in(item, hints[key], f"{path}.{key}")
    elif isinstance(value, Mapping):
        if _is_container(origin, Mapping) and len(arguments) == 2:
            for key, item in value.items():
                yield from _deprecated_in(item, arguments[1], f"{path}.{key}")
    elif isinstance(value, (list, tuple)) and _is_container(origin, (Sequence, Set)) and arguments:
        fixed = origin is tuple and arguments[-1] is not Ellipsis
        for index, item in enumerate(value[:len(arguments)] if fixed else value):
            yield from _deprecated_in(item, arguments[index if fixed else 0], f"{path}[{index}]")


def _admits(annotation: Any, value: Any, path: str) -> bool:
    try:
        return annotation_problem(value, annotation, path, but_asked=True) is None
    except (TypeError, NameError):       # an annotation the checker cannot read
        return False


def _resolved_keys(annotation: type) -> tuple[dict[str, Any], set[str]]:
    """`_typed_dict_keys`, none where its annotations cannot be resolved
    (yet: a class declared further down): a marker says nothing there."""
    try:
        return _typed_dict_keys(annotation)
    except (TypeError, NameError):
        return {}, set()


def _is_container(origin: Any, of: Any) -> bool:
    return isinstance(origin, type) and issubclass(origin, of)


def _check_deprecated_keys(component_class: type, schema: type) -> None:
    """Refuse (``TypeError``) a `Deprecated` marker that could not do its
    work, in `schema` or a mapping inside it: on a key every config must
    give (nobody could stop writing it), or on a part of a key's value (an
    alternative, a list's items), where nobody would be told."""
    seen: set[type] = set()

    def refuse(where: str, why: str) -> None:
        raise TypeError(f"{_name(component_class)} config_schema: {where} {why}")

    def check_key(annotation: Any, required: bool, where: str) -> None:
        if get_origin(annotation) is typing.Annotated:
            inner, *markers = get_args(annotation)
            if required and any(isinstance(marker, Deprecated) for marker in markers):
                refuse(where, "is marked Deprecated, and every config must give it: make it optional")
            annotation = inner
        check_value(annotation, where)

    def check_value(annotation: Any, where: str) -> None:
        if get_origin(annotation) is typing.Annotated and any(
                isinstance(marker, Deprecated) for marker in get_args(annotation)[1:]):
            refuse(where, "has Deprecated on a part of its value, where it does nothing: put it outermost "
                          "(Annotated[int | None, Deprecated(...)])")
        if _is_typed_dict(annotation):
            if annotation not in seen:
                seen.add(annotation)
                hints, required = _resolved_keys(annotation)
                for key, hint in hints.items():
                    check_key(hint, key in required, f"{where}.{key}")
        elif get_origin(annotation) is not Literal:
            for part in get_args(annotation):
                check_value(part, where)

    try:
        hints = typing.get_type_hints(schema, include_extras=True)
    except Exception:       # not resolvable (yet: a class declared further down), so not checked
        return
    for field in fields(schema):
        check_key(hints[field.name], field.default is MISSING and field.default_factory is MISSING, field.name)


def _name(component_class: type) -> str:
    return getattr(component_class, "name", component_class.__name__)


def field_names(schema: type) -> tuple[str, ...]:
    """Return the configuration keys a schema accepts."""
    return tuple(_accepted_keys(schema))


def has_all_defaults(schema: type | None) -> bool:
    """Return whether every field of `schema` has a default.

    Such a component is fully configured by an empty mapping, so the session
    may build it without a top-level entry.
    """
    return schema is not None and is_dataclass(schema) and not fields_without_default(schema)


def fields_without_default(schema: type | None) -> tuple[str, ...]:
    """The names of the fields of the dataclass `schema` that have no
    default, in declared order: what a config of it must give. Empty for
    anything else (no schema, or not a dataclass)."""
    if schema is None or not is_dataclass(schema):
        return ()
    return tuple(
        field.name for field in fields(schema)
        if field.default is MISSING
        and field.default_factory is MISSING  # type: ignore[misc]
    )


def drop_unread_keys(component_class: type, name: str, config: Any) -> Any:
    """`config` for rebuilding `name` from a checkpoint (or an unpickled
    session). A component whose `config_schema` sets
    `unknown_keys_dropped_on_restore` once ignored keys it now refuses; a
    checkpoint written then still has them, so they are dropped, with a
    warning naming them (they never changed anything). Anything else is
    returned as it is."""
    import warnings

    schema = getattr(component_class, "config_schema", None)
    if (not getattr(schema, "unknown_keys_dropped_on_restore", False)
            or not isinstance(config, Mapping)):
        return config
    accepted = set(field_names(schema))
    unread = sorted((key for key in config if key not in accepted), key=str)
    if not unread:
        return config
    warnings.warn(
        f"{name}: the checkpoint's config has {', '.join(map(str, unread))}, which "
        f"{name} never read; dropped (a new config with them is refused)",
        stacklevel=3,
    )
    return {key: value for key, value in config.items() if key in accepted}


def positive_every(value: Any, key: str) -> None:
    """Refuse an interval that is not a positive integer: hooks run when
    the iteration is a multiple of it."""
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{key} must be a positive integer; got {value!r}")
