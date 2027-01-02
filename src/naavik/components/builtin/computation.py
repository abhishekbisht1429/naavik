"""Generic steps: read a batch, call a model, call a function.

Every training paradigm is made of these few operations wired differently --
one forward pass or a student and a teacher, one loss or several combined.
So these steps are used as many times as needed, through instances
(`forward#teacher`, `compute#kl`), and each declares the `iteration_context`
keys it reads and writes from its configuration. Those declarations are
what orders them: a step runs after the step that writes what it reads.
"""

from __future__ import annotations

import contextlib
import copy
import inspect
from collections.abc import Mapping, MutableMapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Annotated, Any, override

import torch
from torch import nn

from naavik import functions as builtin_functions
from naavik.components import (
    ANALYSIS_SESSION_TYPE,
    TRAINING_SESSION_TYPE,
    Step,
    configuration_schema,
    requires_resource,
    step,
)
from naavik.components.importing import import_object, module_class_names
from naavik.components.json_schema import ChoosesCode, Description

if TYPE_CHECKING:
    from naavik.session import Session


def _key(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(
            f"{path} must be a non-empty iteration_context key; got {value!r}"
        )
    return value


def _parameter_names(mapping: Any, path: str) -> dict:
    """A mapping keyed by keyword-argument names, checked as such.

    Parameter names are passed as `**kwargs`, so a key that is not a
    non-empty string would only fail when the call runs -- inside a worker,
    mid-run -- instead of when the configuration is read.
    """
    if not isinstance(mapping, Mapping):
        raise ValueError(f"{path} must be a mapping; got {mapping!r}")
    for parameter in mapping:
        if not isinstance(parameter, str) or not parameter:
            raise ValueError(
                f"{path} parameter names must be non-empty strings; got "
                f"{parameter!r}"
            )
    return dict(mapping)


def _is_sequence(value: Any) -> bool:
    return isinstance(value, Sequence) and not isinstance(value, (str, bytes))


def _unique(keys: Sequence[str], path: str) -> tuple[str, ...]:
    repeated = sorted({key for key in keys if list(keys).count(key) > 1})
    if repeated:
        raise ValueError(f"{path} names {repeated} more than once")
    return tuple(keys)


def _returned(values: dict[str, Any]) -> Any:
    """`values` as a step returns them: one output is the value itself,
    several a mapping by output name."""
    if len(values) == 1:
        return next(iter(values.values()))
    return values


def _to_device(value: Any, device: torch.device, non_blocking: bool) -> Any:
    """Move every tensor in a batch to `device`, leaving the rest alone.

    A value with its own `to` moves itself: `PackedSequence` keeps
    `batch_sizes` on the CPU, which rebuilding it field by field would not.
    A mapping keeps its type; one that cannot be rebuilt with new values is
    refused rather than turned into a plain dict.
    """
    if isinstance(value, torch.Tensor):
        return value.to(device, non_blocking=non_blocking)
    if callable(getattr(value, "to", None)):
        try:
            return value.to(device, non_blocking=non_blocking)
        except TypeError as error:
            raise TypeError(
                f"load_batch moves a {type(value).__name__} with its own to(), "
                "which must accept (device, non_blocking=...): "
                f"{error}"
            ) from error
    if isinstance(value, Mapping):
        moved = {
            key: _to_device(item, device, non_blocking)
            for key, item in value.items()
        }
        if type(value) is dict:
            return moved
        if not isinstance(value, MutableMapping):
            raise TypeError(
                f"load_batch cannot move a {type(value).__name__} batch: it is "
                "a read-only mapping, so it cannot be rebuilt with the moved "
                "values. Give it a to(device, non_blocking=...) method, or "
                "collate into a dict."
            )
        rebuilt = copy.copy(value)
        for key, item in moved.items():
            rebuilt[key] = item
        return rebuilt
    if isinstance(value, tuple) and hasattr(value, "_fields"):
        return type(value)(*(
            _to_device(item, device, non_blocking) for item in value
        ))
    if isinstance(value, (list, tuple)):
        return type(value)(
            _to_device(item, device, non_blocking) for item in value
        )
    return value


# -- load_batch -----------------------------------------------------------------


@dataclass
class LoadBatchConfig:
    """`key` stores the whole batch under one key (default `batch`);
    `fields` names its parts instead. Setting both is refused: one of them
    would be ignored."""

    key: Annotated[str | None, Description(
        "Context key the whole batch is stored under (default batch). Not allowed together with fields.")] = None
    fields: Annotated[list[str] | dict[str, str | int] | None, Description(
        "Names the parts of the batch instead of storing it whole: a list of keys for a tuple batch, or "
        "{context key: batch field} for a dict batch.")] = None
    non_blocking: Annotated[bool, Description(
        "Passed to .to() when the batch is moved to the session's device.")] = False

    def __post_init__(self):
        if self.fields is None:
            self.key = _key("batch" if self.key is None else self.key, "key")
        elif self.key is not None:
            raise ValueError(
                "key names the whole batch and fields name its parts; set "
                f"one of them, not both (key={self.key!r}, "
                f"fields={self.fields!r})"
            )
        if self.fields is None:
            pass
        elif isinstance(self.fields, Mapping):
            if not self.fields:
                raise ValueError("fields must not be empty")
            self.fields = {
                _key(key, "fields"): batch_key
                for key, batch_key in self.fields.items()
            }
        elif _is_sequence(self.fields):
            if not self.fields:
                raise ValueError("fields must not be empty")
            self.fields = _unique(
                [_key(key, "fields") for key in self.fields], "fields",
            )
        else:
            raise ValueError(
                "fields must be a list of keys (for a tuple batch) or a "
                "mapping of key to batch field (for a dict batch); got "
                f"{self.fields!r}"
            )
        if not isinstance(self.non_blocking, bool):
            raise ValueError(
                f"non_blocking must be a boolean; got {self.non_blocking!r}"
            )


# data_manager exists per session type, so this is registered per type too.
@requires_resource("data_manager")
@step("load_batch", session_type=TRAINING_SESSION_TYPE)
@step("load_batch", session_type=ANALYSIS_SESSION_TYPE)
@configuration_schema(LoadBatchConfig)
class LoadBatch(Step):
    """Take the next batch, move it to the device, and name its parts.

    With `fields` a list, a tuple or list batch is unpacked into one key per
    element; with `fields` a mapping, a dict batch is picked apart by field.
    Otherwise the whole batch is stored under `key`.
    """

    @override
    @classmethod
    def writes(cls, cfg: LoadBatchConfig) -> dict[str, str]:
        fields = cfg.fields
        keys = (cfg.key,) if fields is None else tuple(fields)
        return {key: key for key in keys}

    @override
    def run(self, session: Session, /, *args: Any, **reads: Any) -> Any:
        batch = _to_device(
            next(self.get_dependency("data_manager").data_iter),
            session.device,
            self.cfg.non_blocking,
        )
        fields = self.cfg.fields
        if fields is None:
            return batch
        if isinstance(fields, Mapping):
            if not isinstance(batch, Mapping):
                raise TypeError(
                    f"{self.name}.fields picks fields of a dict batch, but "
                    f"the batch is a {type(batch).__name__}"
                )
            values = {}
            for key, batch_key in fields.items():
                try:
                    values[key] = batch[batch_key]
                except KeyError as error:
                    raise KeyError(
                        f"{self.name}: the batch has no field {batch_key!r}; "
                        f"it has {sorted(map(str, batch))}"
                    ) from error
            return _returned(values)
        if not isinstance(batch, (list, tuple)) or len(batch) != len(fields):
            size = len(batch) if isinstance(batch, (list, tuple)) else None
            if isinstance(batch, Mapping):
                hint = (
                    " A dict batch is picked apart with a mapping of key to "
                    "field, e.g. fields: {inputs: <field>}."
                )
            elif size is None:
                hint = (
                    " fields unpacks a tuple or list batch; to store this "
                    f"batch whole, set key: {fields[0]} instead."
                )
            else:
                hint = ""
            raise ValueError(
                f"{self.name}.fields names {len(fields)} parts, but the "
                f"batch is a {type(batch).__name__}"
                + (f" of {size}" if size is not None else "")
                + "." + hint
            )
        return _returned(dict(zip(fields, batch)))


# -- calling a model or a function --------------------------------------------------


@dataclass(kw_only=True)
class CallConfig:
    """How a call takes its inputs from, and puts its result into, the
    iteration context."""

    outputs: Annotated[str | list[str] | dict[str, str | int], Description(
        "Where the result goes: one context key, a list of keys to unpack a tuple, or {context key: result "
        "field} to pick fields of a dict or object.")]
    args: Annotated[list[str | list[str]], Description(
        "Positional arguments, each a context key. A nested list passes one list of values: [[view_a, "
        "view_b]] calls f([view_a, view_b]).")] = ()
    kwargs: Annotated[dict[str, str], Description(
        "Keyword arguments read from the context, as {parameter: context key}.")] = field(default_factory=dict)
    constants: Annotated[dict[str, Any], Description(
        "Keyword arguments taken literally from this configuration, as {parameter: value}.")] = field(default_factory=dict)
    no_grad: Annotated[bool, Description("Run the call under torch.no_grad().")] = False

    def __post_init__(self):
        if not _is_sequence(self.args):
            raise ValueError(
                f"args must be a list of keys (or lists of keys); got {self.args!r}"
            )
        self.args = tuple(
            tuple(_key(key, f"args[{index}]") for key in arg)
            if _is_sequence(arg)
            else _key(arg, f"args[{index}]")
            for index, arg in enumerate(self.args)
        )
        self.kwargs = {
            parameter: _key(key, f"kwargs.{parameter}")
            for parameter, key in _parameter_names(self.kwargs, "kwargs").items()
        }
        self.constants = _parameter_names(self.constants, "constants")
        both = sorted(set(self.kwargs) & set(self.constants))
        if both:
            raise ValueError(
                f"parameters {both} are given both by kwargs and constants"
            )
        if isinstance(self.outputs, str):
            self.outputs = _key(self.outputs, "outputs")
        elif isinstance(self.outputs, Mapping):
            if not self.outputs:
                raise ValueError("outputs must not be empty")
            self.outputs = {
                _key(key, "outputs"): result_field
                for key, result_field in self.outputs.items()
            }
        elif _is_sequence(self.outputs) and self.outputs:
            self.outputs = _unique(
                [_key(key, "outputs") for key in self.outputs], "outputs",
            )
        else:
            raise ValueError(
                "outputs must be a key, a list of keys (to unpack a tuple "
                "result) or a mapping of key to result field; got "
                f"{self.outputs!r}"
            )
        if not isinstance(self.no_grad, bool):
            raise ValueError(f"no_grad must be a boolean; got {self.no_grad!r}")


class _CallStep(Step):
    """Calls something on keys of the iteration context and stores the
    result under other keys; its reads and writes come from that config."""

    # Keys need not be identifiers, so reads arrive by key through **inputs;
    # `self` and `session` are positional-only in `run`, so any key -- even
    # one named `session` -- is free to be one of them.
    @override
    @classmethod
    def reads(cls, cfg: CallConfig) -> dict[str, str]:
        keys: list[str] = []
        for arg in cfg.args:
            keys.extend([arg] if isinstance(arg, str) else arg)
        keys.extend(cfg.kwargs.values())
        return {key: key for key in dict.fromkeys(keys)}

    @override
    @classmethod
    def writes(cls, cfg: CallConfig) -> dict[str, str]:
        outputs = cfg.outputs
        keys = (outputs,) if isinstance(outputs, str) else tuple(outputs)
        return {key: key for key in keys}

    def _call(self, target, inputs: Mapping[str, Any]) -> Any:
        args = [
            inputs[arg] if isinstance(arg, str) else [inputs[key] for key in arg]
            for arg in self.cfg.args
        ]
        kwargs = {
            parameter: inputs[key]
            for parameter, key in self.cfg.kwargs.items()
        }
        kwargs.update(self.cfg.constants)
        grad_mode = torch.no_grad() if self.cfg.no_grad else contextlib.nullcontext()
        with grad_mode:
            result = target(*args, **kwargs)
        return self._outputs(result)

    def _outputs(self, result) -> Any:
        """The call's result as this step returns it, picked or unpacked
        into the configured `outputs`."""
        outputs = self.cfg.outputs
        if isinstance(outputs, str):
            return result
        values = {}
        if isinstance(outputs, Mapping):
            for key, result_field in outputs.items():
                if isinstance(result, Mapping):
                    if result_field not in result:
                        raise KeyError(
                            f"{self.name}.outputs picks {result_field!r}, which "
                            f"the result does not have; it has "
                            f"{sorted(map(str, result))}"
                        )
                    values[key] = result[result_field]
                else:
                    values[key] = self._attribute(result, result_field)
            return _returned(values)
        if not isinstance(result, (list, tuple)) or len(result) != len(outputs):
            raise ValueError(
                f"{self.name}.outputs unpacks {len(outputs)} values, but "
                f"the call returned a {type(result).__name__}"
                + (
                    f" of {len(result)}"
                    if isinstance(result, (list, tuple)) else ""
                )
            )
        return _returned(dict(zip(outputs, result)))

    def _attribute(self, result, result_field) -> Any:
        """`result_field` of `result`, read once: it may be a property."""
        missing = KeyError(
            f"{self.name}.outputs picks {result_field!r}, which a "
            f"{type(result).__name__} result does not have"
        )
        if not isinstance(result_field, str):
            raise missing
        try:
            return getattr(result, result_field)
        except AttributeError as error:
            raise missing from error


def _shares_parameters(module: nn.Module, other: nn.Module) -> bool:
    theirs = {id(parameter) for parameter in other.parameters()}
    return any(id(parameter) in theirs for parameter in module.parameters())


def _bound_method(model, method: str, step_name: str):
    target = getattr(model, method, None)
    if not callable(target):
        raise AttributeError(
            f"{step_name}.method is {method!r}, which "
            f"{type(model).__name__} does not have"
        )
    return target


# -- forward ------------------------------------------------------------------------


@dataclass(kw_only=True)
class ForwardConfig(CallConfig):
    method: Annotated[str | None, Description(
        "Call this method of the model instead of the model itself (encode, forward_features).")] = None

    def __post_init__(self):
        super().__post_init__()
        if self.method is not None and (
                not isinstance(self.method, str) or not self.method
        ):
            raise ValueError(f"method must be a method name; got {self.method!r}")


@requires_resource("ddp")
@requires_resource("model", role=True)
@step("forward", session_type=TRAINING_SESSION_TYPE)
@configuration_schema(ForwardConfig)
class Forward(_CallStep):
    """Call a model on keys of the iteration context.

    The model is the `model` resource, or another one for this instance
    through its bindings
    (`forward#teacher: {dependency_bindings: {model: teacher}}`). The model DDP
    wraps is always called through the wrapper, so gradients are
    synchronised; `method` calls one of its methods directly instead, which
    bypasses DDP and suits paths without gradients.
    """

    @override
    def run(self, session: Session, /, *args: Any, **inputs: Any) -> Any:
        return self._call(self._target(), inputs)

    def _target(self):
        # Checked on every call, against what this instance holds now: a
        # step can be pickled and registered elsewhere, bound to other
        # models, so a result kept from an earlier call could be stale.
        model = self.get_dependency("model")
        wrapped = self.get_dependency("ddp").wrapped_model
        self._check_route(model, getattr(wrapped, "module", None))
        if self.cfg.method is not None:
            return _bound_method(model, self.cfg.method, self.name)
        if getattr(wrapped, "module", None) is model:
            return wrapped
        if not callable(model):
            raise TypeError(f"{self.name}: {type(model).__name__} is not callable")
        return model

    def _check_route(self, model, wrapped_module) -> None:
        """Refuse a call that would run the parameters DDP wraps outside the
        wrapper with gradients on.

        DDP averages a gradient across ranks only for a forward pass it ran.
        Called directly -- by `method`, or through a module bound here that
        shares parameters with the wrapped one -- those gradients stay local
        to each rank, so every rank trains its own copy, and nothing fails.
        Refused on any world size: a configuration valid on one rank has to
        be valid on eight. A bound object that is not a module but reaches
        into the wrapped model itself cannot be seen here.
        """
        if self.cfg.no_grad or wrapped_module is None:
            return
        method = self.cfg.method
        if model is wrapped_module:
            if method is None:
                return
            called = f"{type(model).__name__}.{method}"
        elif isinstance(model, nn.Module) and _shares_parameters(
                model, wrapped_module,
        ):
            called = type(model).__name__ + (f".{method}" if method else "")
        else:
            return
        raise RuntimeError(
            f"{self.name} calls {called} directly, not through the DDP "
            "wrapper, with gradients on: DDP would not average those "
            "gradients across ranks, so each rank would train its own copy. "
            "Call it through the wrapper (drop `method`, or bind the model "
            "DDP wraps), or set no_grad: true for a path without gradients."
        )


@dataclass(kw_only=True)
class AnalysisForwardConfig(ForwardConfig):
    no_grad: Annotated[bool, Description(
        "Run the call under torch.no_grad(); on by default when analysing a trained model.")] = True


@requires_resource("trained_model")
@step("forward", session_type=ANALYSIS_SESSION_TYPE)
@configuration_schema(AnalysisForwardConfig)
class AnalysisForward(_CallStep):
    """Call the trained model on keys of the iteration context.

    Without gradients unless `no_grad: false` asks for them (e.g. for
    gradient-based attributions).
    """

    @override
    def run(self, session: Session, /, *args: Any, **inputs: Any) -> Any:
        model = self.get_dependency("trained_model").model
        target = (
            model
            if self.cfg.method is None
            else _bound_method(model, self.cfg.method, self.name)
        )
        return self._call(target, inputs)


# -- compute ------------------------------------------------------------------------


_FUNCTION_NAMESPACES = (
    ("naavik.functions", builtin_functions),
    ("torch.nn", nn),
    ("torch.nn.functional", nn.functional),
    ("torch", torch),
)


#: The modules a function of torch.nn.functional is suggested from: its own,
#: and the torch ops it holds (not the typing and dispatch helpers it imports).
_FUNCTIONAL_MODULES = frozenset({"torch.nn.functional", "torch", "torch._C._nn"})


def function_suggestions() -> list[str]:
    """What an editor suggests for `compute.function`: the names it finds
    without a dotted path in naavik.functions, torch.nn (its module classes)
    and torch.nn.functional, searched in that order. torch's own thousands
    are left out: they, and any dotted path, are still taken."""
    functional = sorted((name for name, found in vars(nn.functional).items()
                         if not name.startswith("_") and callable(found) and not isinstance(found, type)
                         and getattr(found, "__module__", None) in _FUNCTIONAL_MODULES), key=str.casefold)
    return list(dict.fromkeys([*builtin_functions.__all__, *module_class_names(), *functional]))


def _find_function(name: Any):
    """What `compute.function` names, looked up only: a module of a dotted
    path is imported, nothing is constructed or called."""
    if not isinstance(name, str) or not name:
        raise ValueError(f"function must be a name or dotted path; got {name!r}")
    if "." in name:
        try:
            return import_object(
                name, "compute.function", example="torch.nn.functional.mse_loss",
            )
        except ImportError as error:
            raise ValueError(
                f"compute.function {name!r} cannot be imported: {error}"
            ) from error
    for _, namespace in _FUNCTION_NAMESPACES:
        found = getattr(namespace, name, None)
        if found is not None:
            return found
    searched = ", ".join(label for label, _ in _FUNCTION_NAMESPACES)
    raise ValueError(
        f"compute.function {name!r} is not in {searched}; give a "
        "dotted path to your own function or class"
    )


def _constructed(found: Any, init: Mapping[str, Any] | None) -> bool:
    """Whether the step constructs `found` once and calls the instance.

    A module (a loss, a small network) is; so is any class given `init`,
    even an empty one. Any other class -- `int`, a result type -- is called
    directly, like a function. `init` absent (None) and `init: {}`
    therefore mean different things."""
    return isinstance(found, type) and (
        issubclass(found, nn.Module) or init is not None
    )


def _defines_call(cls: type) -> bool:
    return any("__call__" in vars(klass) for klass in cls.__mro__)


def _signature(target: Any, *, drop_self: bool = False) -> inspect.Signature | None:
    """`target`'s signature, or None when Python cannot tell it (a builtin
    such as `torch.add`): what calling it takes is then checked only when
    the step runs."""
    try:
        signature = inspect.signature(target)
    except (TypeError, ValueError):
        return None
    if drop_self:
        signature = signature.replace(parameters=list(signature.parameters.values())[1:])
    return signature


def _called_signature(found: Any, init: Mapping[str, Any] | None) -> inspect.Signature | None:
    """The signature of what the step calls: a module's `forward`, a
    constructed instance's `__call__`, or `found` itself."""
    if _constructed(found, init):
        method = "forward" if issubclass(found, nn.Module) else "__call__"
        return _signature(getattr(found, method), drop_self=True)
    return _signature(found)


def _check_compute_call(config: ComputeConfig, found: Any) -> None:
    """What the configuration asks of `found` that it definitely cannot do,
    by its signatures; found without constructing or calling anything."""
    name = config.function
    constructed = _constructed(found, config.init)
    if config.init is not None and not isinstance(found, type):
        raise ValueError(f"compute.init is for a class, but {name!r} is not one")
    module = isinstance(found, nn.Module) or (isinstance(found, type) and issubclass(found, nn.Module))
    if config.training is not None and not module:
        raise ValueError(
            f"compute.training sets the mode of an nn.Module, but {name!r} is "
            "not an nn.Module, so it would do nothing. A function taking "
            "`training` gets it through constants: {training: ...}."
        )
    if constructed:
        signature = _signature(found)
        if signature is not None:
            try:
                signature.bind(**(config.init or {}))
            except TypeError as error:
                raise ValueError(f"compute.init does not fit {name!r}: {error}") from error
        if not issubclass(found, nn.Module) and not _defines_call(found):
            raise TypeError(f"compute.function {name!r} is constructed, but its instances are not callable")
    elif not callable(found):
        raise TypeError(f"compute.function {name!r} is not callable")
    signature = _called_signature(found, config.init)
    if signature is None:
        return
    parameters = signature.parameters
    takes_any_keyword = any(item.kind is inspect.Parameter.VAR_KEYWORD for item in parameters.values())
    by_keyword = (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
    for field_name, names in (("kwargs", config.kwargs), ("constants", config.constants)):
        for parameter in names:
            if not takes_any_keyword and (parameter not in parameters or parameters[parameter].kind not in by_keyword):
                raise ValueError(
                    f"{field_name}.{parameter}: compute.function {name!r} has no keyword parameter {parameter!r}"
                )
    keywords = {**config.kwargs, **config.constants}
    try:
        signature.bind(*([None] * len(config.args)), **dict.fromkeys(keywords))
    except TypeError as error:
        raise ValueError(
            f"compute.function {name!r} cannot be called with what args, kwargs and constants give "
            f"({len(config.args)} positional; keywords {sorted(keywords)}): {error}"
        ) from error


def _built_function(found: Any, name: str, init: Mapping[str, Any] | None):
    """What the step calls: `found`, or the instance constructed from it."""
    if not _constructed(found, init):
        return found
    try:
        return found(**(init or {}))
    except TypeError as error:
        raise ValueError(f"compute.init does not fit {name!r}: {error}") from error


@dataclass(kw_only=True)
class ComputeConfig(CallConfig):
    function: Annotated[str, ChoosesCode(function_suggestions), Description(
        "What to call: a name looked up in naavik.functions, torch.nn, torch.nn.functional, then torch, or "
        "a dotted path to your own function or class.")]
    init: Annotated[dict[str, Any] | None, Description(
        "Constructor arguments for a class: present (even {}) means construct it once and call the instance"
        " on every run.")] = None
    training: Annotated[bool | None, Description(
        "Train or eval mode of an nn.Module built here (Dropout, BatchNorm). Default: eval in an analysis "
        "session, train otherwise.")] = None

    def __post_init__(self):
        super().__post_init__()
        if self.init is not None:
            self.init = _parameter_names(self.init, "init")
        if self.training is not None and not isinstance(self.training, bool):
            raise ValueError(
                f"training must be a boolean; got {self.training!r}"
            )
        # Settled while the config is read (planning, checks, the editor),
        # not first when the step is built or called.
        _check_compute_call(self, _find_function(self.function))


@step("compute")
@configuration_schema(ComputeConfig)
class Compute(_CallStep):
    """Call a function, or an instance of a class, on context keys.

    `function` is a name from `naavik.functions`, `torch.nn`,
    `torch.nn.functional` or `torch` (searched in that order), or a dotted
    path. An `nn.Module` class, or any class given `init` (even `{}`), is
    constructed once and the instance is called (a module is moved to the
    session's device); any other class is called directly, like a function.

    A module runs in eval mode in an analysis session and in train mode
    otherwise, unless `training` says which. That default depends on the
    session, so it is settled when the step runs there: an instance can be
    pickled or registered into another type of session.

    Meant for stateless callables. The instance persists across iterations
    but is not checkpointed, and a module's parameters are not trained: keep
    learnable weights in the model or a `ModuleResource`, and other state in
    a `StatefulStep`.
    """

    def __init__(self) -> None:
        super().__init__()
        self._function = _built_function(
            _find_function(self.cfg.function), self.cfg.function, self.cfg.init,
        )
        self._device = None

    @override
    def run(self, session: Session, /, *args: Any, **inputs: Any) -> Any:
        if isinstance(self._function, nn.Module):
            if self._device != session.device:
                self._function.to(session.device)
                self._device = session.device
            training = self.cfg.training
            if training is None:
                training = session.session_type != ANALYSIS_SESSION_TYPE
            if self._function.training != training:
                self._function.train(training)
        return self._call(self._function, inputs)


__all__ = [
    "AnalysisForward",
    "Compute",
    "Forward",
    "LoadBatch",
]
