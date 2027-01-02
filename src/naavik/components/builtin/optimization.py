"""Optimization as a resource and the steps that drive it.

The `optimizer` resource owns the torch optimizer, its learning-rate
schedule and, for fp16, the gradient scaler: it builds them in `setup`,
checkpoints their state, and keeps the precision and accumulation settings.
Per-iteration work is done by steps, ordered by the steps they require:

    <loss step> -> backward -> freeze_gradients -> clip_gradients -> optimizer_step

`forward_context` is the one hook: autocast and DDP's `no_sync` have to be
entered before the forward pass, which a step cannot guarantee to precede.
Configuring `optimizer` activates `optimizer_step`, which brings in the rest
of the chain; `backward` reads `iteration_context["loss"]` (its `loss_key`)
as its `loss` argument, so it runs after whichever step declares writing it.
"""

from __future__ import annotations

import inspect
import math
from abc import abstractmethod
from bisect import bisect_right
from collections.abc import Iterable, Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated, Any, Literal, NotRequired, TypedDict, override

import torch
from torch import empty, nn, optim

from naavik.components import (
    ExtendableComponent,
    LifecycleHook,
    StatefulResource,
    Step,
    activates,
    configuration_schema,
    hook,
    requires_hook,
    requires_resource,
    requires_step,
    resource,
    step,
)
from naavik.components.config import DEPENDENCY_BINDINGS_KEY
from naavik.components.config_schema import NoOptions
from naavik.components.builtin.parameter_patterns import (
    ParameterPatterns,
    check_patterns_match,
    matches_any,
    parameter_patterns,
)
from naavik.components.json_schema import ChoosesClass, ClassArguments, Description, ItemKey, Minimum

if TYPE_CHECKING:
    from naavik.session import Session


_LEGACY_CONFIG_KEYS = frozenset({
    "learning_rate",
    "weight_decay",
    "warmup_iters",
})
_SPEC_KEYS = frozenset({"name", "kwargs"})
_SCHEDULER_KEYS = frozenset({"stages", "milestones", "metric_key"})
_PARAM_GROUP_KEYS = frozenset({"match", "kwargs"})
_RUNTIME_PLACEHOLDERS = frozenset({
    "$max_iterations",
    "$stage_iterations",
})
_PRECISIONS: dict[str, torch.dtype | None] = {
    "fp32": None,
    "bf16": torch.bfloat16,
    "fp16": torch.float16,
}
#: `optimizer.precision`: the names `_PRECISIONS` knows.
Precision = Literal[tuple(_PRECISIONS)]


def _classes(namespace, base: type) -> dict[str, type]:
    """The public classes of `namespace` that extend `base` (not `base`
    itself), by name: what the installed torch has, whatever its version."""
    found = {name: candidate for name, candidate in vars(namespace).items()
             if isinstance(candidate, type) and issubclass(candidate, base) and candidate is not base
             and not name.startswith("_")}
    return dict(sorted(found.items(), key=lambda item: item[0].casefold()))


def _step_needs_an_argument(optimizer_class: type) -> bool:
    """Whether the optimizer's `step` needs an argument (LBFGS's: a closure
    re-evaluating the loss), which the optimizer resource never gives."""
    try:
        parameters = list(inspect.signature(optimizer_class.step).parameters.values())[1:]
    except (TypeError, ValueError):     # no introspectable signature
        return False
    return any(parameter.default is parameter.empty and parameter.kind not in
               (parameter.VAR_POSITIONAL, parameter.VAR_KEYWORD) for parameter in parameters)


_OPTIMIZERS = _classes(optim, optim.Optimizer)
#: The optimizers of `torch.optim` a config cannot use: why each.
_OPTIMIZERS_NOT_FROM_CONFIG = {
    name: "its step needs a closure re-evaluating the loss, which the optimizer resource's step does not give"
    for name, candidate in _OPTIMIZERS.items() if _step_needs_an_argument(candidate)}
#: The schedules of `torch.optim.lr_scheduler` a config cannot build: why each.
_SCHEDULES_NOT_FROM_CONFIG = {
    "SequentialLR": "the stages and their milestones make one",
    "ChainedScheduler": "it chains schedules built in code",
    "LambdaLR": "its lr_lambda is a Python function",
    "MultiplicativeLR": "its lr_lambda is a Python function",
}
#: `optimizer.optimizer.name`: the optimizers of `torch.optim` a config uses, by name.
OPTIMIZER_CLASSES = {name: candidate for name, candidate in _OPTIMIZERS.items()
                     if name not in _OPTIMIZERS_NOT_FROM_CONFIG}
#: A schedule stage's `name`: the schedules of `torch.optim.lr_scheduler` a config builds, by name.
SCHEDULE_CLASSES = {name: candidate
                    for name, candidate in _classes(optim.lr_scheduler, optim.lr_scheduler.LRScheduler).items()
                    if name not in _SCHEDULES_NOT_FROM_CONFIG}


class OptimizerSpec(TypedDict):
    """`optimizer.optimizer`: an optimizer of `torch.optim` by its name, and
    the keyword arguments it is built with."""

    name: Annotated[str, ChoosesClass(OPTIMIZER_CLASSES), Description(
        "The optimizer, by its class name in torch.optim.")]
    kwargs: NotRequired[Annotated[dict[str, Any], ClassArguments(
        OPTIMIZER_CLASSES, named_by="name", given=("params",)), Description(
        "Its constructor arguments (not params, which the optimizer resource gives).")]]


class ScheduleStageSpec(TypedDict):
    """A stage of `optimizer.lr_scheduler`: a schedule of
    `torch.optim.lr_scheduler` by its name, and the keyword arguments it is
    built with."""

    name: Annotated[str, ChoosesClass(SCHEDULE_CLASSES), Description(
        "The schedule, by its class name in torch.optim.lr_scheduler.")]
    kwargs: NotRequired[Annotated[dict[str, Any], ClassArguments(
        SCHEDULE_CLASSES, named_by="name", given=("optimizer",)), Description(
        "Its constructor arguments (not optimizer, which the optimizer resource gives); they may use "
        "$max_iterations and $stage_iterations.")]]


class SchedulerSpec(TypedDict):
    """`optimizer.lr_scheduler`: one schedule per stage, the stages switching
    at `milestones` (one between each pair); `metric_key` names the
    iteration_context value a metric-driven schedule (`ReduceLROnPlateau`)
    steps on. Kwargs may use `$max_iterations` and `$stage_iterations`."""

    stages: Annotated[list[ScheduleStageSpec], Description(
        "The schedules, one per stage, each a {name, kwargs} of torch.optim.lr_scheduler; kwargs may use "
        "$max_iterations and $stage_iterations.")]
    milestones: NotRequired[Annotated[list[int], Description(
        "One boundary between each pair of stages: positive, strictly increasing optimizer-step counts.")]]
    metric_key: NotRequired[Annotated[str | None, Description(
        "The iteration_context key a metric-driven schedule (ReduceLROnPlateau, then the only stage) steps "
        "on; refused for any other schedule.")]]


class ParamGroupSpec(TypedDict):
    """One parameter group: the parameters whose names `match` (glob
    patterns), with the optimizer options `kwargs` sets for them."""

    match: Annotated[ParameterPatterns, Description(
        "Glob patterns of parameter names; a parameter belongs to the first group that matches it.")]
    kwargs: NotRequired[Annotated[dict[str, Any], Description(
        "Optimizer options for these parameters, on top of the optimizer's own.")]]

def _unknown_keys(config: Mapping, allowed: frozenset[str]) -> list[str]:
    return sorted(str(key) for key in set(config) - allowed)


def _supports_extension_path(path: tuple[str, ...]) -> bool:
    if path[:2] == ("optimizer", "kwargs") and len(path) >= 3:
        return True
    return bool(path) and path[0] == "lr_scheduler"


def _rebase_scheduler_lrs(
        state: Mapping,
        new_lr: float,
        keep: frozenset[int] = frozenset(),
) -> None:
    """Rescale a serialized scheduler state so its current lr becomes
    ``new_lr``, preserving the schedule's relative progress.

    Used when an extension changes the optimizer's ``lr`` while the
    lr_scheduler configuration is unchanged. Overwriting ``base_lrs`` with
    ``new_lr`` directly would ignore whatever multiplier the schedule is
    currently applying (mid-warmup, a decay factor other than 1, ...), so
    each base lr is instead scaled by the ratio between ``new_lr`` and the
    lr the schedule last computed (``_last_lr``). ``_last_lr`` itself is set
    to ``new_lr`` so the override is visible immediately.

    For a SequentialLR, only the currently active stage (per ``_milestones``
    and ``last_epoch``) is rebased this way. A stage that has not started
    yet carries no meaningful "current lr" of its own to preserve — its
    ``_last_lr`` is a leftover from when every stage was independently
    constructed, not a value it ever actually ran at — so it is left alone
    and uses its own originally configured base once it activates.

    Groups whose index is in ``keep`` -- those whose ``param_groups`` entry
    sets its own ``lr`` -- do not follow the global lr, so their entries
    are left as they are and their schedule carries on unchanged.

    A no-op for scheduler kinds with no ``base_lrs`` (e.g.
    ReduceLROnPlateau, which reads the optimizer's current lr directly).
    """
    schedulers = state.get("_schedulers")
    if schedulers:
        milestones = state.get("_milestones", [])
        last_epoch = state.get("last_epoch", 0)
        active_index = bisect_right(milestones, last_epoch)
        _rebase_scheduler_lrs(schedulers[active_index], new_lr, keep)
        return
    if "base_lrs" not in state:
        return
    base_lrs = state["base_lrs"]
    last_lr = state.get("_last_lr", base_lrs)
    state["base_lrs"] = [
        base if index in keep
        else base * (new_lr / current) if current else new_lr
        for index, (base, current) in enumerate(zip(base_lrs, last_lr))
    ]
    state["_last_lr"] = [
        current if index in keep else new_lr
        for index, current in enumerate(last_lr)
    ]


def _require_mapping(value: Any, path: str) -> Mapping:
    if not isinstance(value, Mapping):
        raise TypeError(f"{path} must be a mapping")
    return value


def _normalize_spec(value: Any, path: str) -> dict[str, Any]:
    config = _require_mapping(value, path)
    unknown = _unknown_keys(config, _SPEC_KEYS)
    if unknown:
        raise ValueError(f"Unknown {path} fields: {', '.join(unknown)}")
    name = config.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"{path}.name must be a non-empty string")
    kwargs = _require_mapping(config.get("kwargs", {}), f"{path}.kwargs")
    return {"name": name.strip(), "kwargs": deepcopy(dict(kwargs))}


def _resolve_class(classes: Mapping[str, type], name: str, kind: str, *,
                   not_from_config: Mapping[str, str] | None = None) -> type:
    """The class `name` names among `classes` (`OPTIMIZER_CLASSES`,
    `SCHEDULE_CLASSES`: what the schema offers); one a config cannot build
    is refused saying why (`not_from_config`), any other naming the classes
    there are."""
    found = classes.get(name)
    if found is not None:
        return found
    if not_from_config and name in not_from_config:
        raise ValueError(f"The {kind} class {name} cannot be used in a config: {not_from_config[name]}")
    raise ValueError(f"Unknown {kind} class: {name} (the {kind} classes are {', '.join(classes)})")


def _resolve_placeholders(
        value: Any,
        *,
        max_iterations: int,
        stage_iterations: int,
) -> Any:
    if isinstance(value, str):
        if value == "$max_iterations":
            return max_iterations
        if value == "$stage_iterations":
            return stage_iterations
        if value.startswith("$"):
            raise ValueError(
                f"Unknown scheduler runtime placeholder {value!r}; expected "
                f"one of {', '.join(sorted(_RUNTIME_PLACEHOLDERS))}"
            )
        return value
    if isinstance(value, Mapping):
        return {
            key: _resolve_placeholders(
                item,
                max_iterations=max_iterations,
                stage_iterations=stage_iterations,
            )
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [
            _resolve_placeholders(
                item,
                max_iterations=max_iterations,
                stage_iterations=stage_iterations,
            )
            for item in value
        ]
    if isinstance(value, tuple):
        return tuple(
            _resolve_placeholders(
                item,
                max_iterations=max_iterations,
                stage_iterations=stage_iterations,
            )
            for item in value
        )
    return deepcopy(value)



def _steps_in_optimizer_state(state: Mapping | None) -> int | None:
    """The optimizer steps a saved `torch.optim` state counted, or None if
    the optimizer keeps no per-parameter `step`.

    The largest count wins: a parameter frozen for the first steps
    (`freeze_gradients`) has a smaller one.
    """
    if not state:
        return None
    counts = [
        int(parameter_state["step"])
        for parameter_state in state.get("state", {}).values()
        if "step" in parameter_state
    ]
    return max(counts) if counts else None


def _unwrapped(wrapped_model: nn.Module) -> nn.Module:
    """The model DDP wraps, whose parameter names patterns are written for."""
    if isinstance(wrapped_model, nn.parallel.DistributedDataParallel):
        return wrapped_model.module
    return wrapped_model


def _check_kwargs(target: type, kwargs: Mapping, path: str, supplied: str, *,
                  complete: bool = True) -> None:
    """Refuse a key `target.__init__` does not take, and (`complete`: the
    kwargs it is built with, not options over them) an argument it needs
    without a default that `kwargs` does not give. `supplied` is the one
    the optimizer resource passes itself. A signature with `**kwargs` takes
    any name, so it is not checked by name; values are left to torch (a
    `$max_iterations` placeholder gives its argument)."""
    try:
        parameters = list(inspect.signature(target.__init__).parameters.values())[1:]
    except (TypeError, ValueError):     # no introspectable signature
        return
    named = [parameter for parameter in parameters
             if parameter.kind in (parameter.POSITIONAL_OR_KEYWORD, parameter.KEYWORD_ONLY)
             and parameter.name != supplied]
    taken = [parameter.name for parameter in named]
    if not any(parameter.kind is parameter.VAR_KEYWORD for parameter in parameters):
        unknown = sorted(str(key) for key in kwargs if key not in taken)
        if unknown:
            raise ValueError(
                f"{path}: {target.__name__} takes no {', '.join(repr(key) for key in unknown)} "
                f"(it takes: {', '.join(taken)})"
            )
    missing = [parameter.name for parameter in named
               if parameter.default is parameter.empty and parameter.name not in kwargs]
    if complete and missing:
        raise ValueError(
            f"{path}: {target.__name__} needs {', '.join(repr(name) for name in missing)}, "
            f"which {'has' if len(missing) == 1 else 'have'} no default"
        )


@dataclass(frozen=True)
class OptimizerConfig:
    """The `optimizer` config. The optimizer spec, the schedule's stages,
    and the parameter groups are read by the resource's own normalizers
    (nested specs stay hand-parsed); their kwargs are checked against the
    torch class each one builds."""

    optimizer: Annotated[OptimizerSpec, Description(
        "The optimizer: a class in torch.optim and its constructor arguments.")]
    lr_scheduler: Annotated[SchedulerSpec | None, Description(
        "The learning-rate schedule, in stages switching at milestones; none keeps the learning rate fixed.")] = None
    param_groups: Annotated[Annotated[list[ParamGroupSpec], ItemKey("match")] | None, Description(
        "Parameter groups with their own optimizer options, each {match, kwargs}; the parameters no group "
        "matches form a final default group.")] = None
    precision: Annotated[Precision, Description(
        "fp32, bf16 (autocast) or fp16 (autocast and a GradScaler; a step whose gradients overflow is "
        "skipped).")] = "fp32"
    accumulate_steps: Annotated[int, Minimum(1), Description(
        "Iterations per optimizer step: gradients of this many iterations are accumulated before each step.")] = 1

    @staticmethod
    def check_keys(values: Mapping) -> None:
        legacy = sorted(_LEGACY_CONFIG_KEYS & set(values))
        if legacy:
            raise ValueError(
                "Legacy optimizer fields are no longer supported: "
                f"{', '.join(legacy)}. Use optimizer.optimizer.name and "
                "optimizer.optimizer.kwargs; configure scheduling under "
                "optimizer.lr_scheduler."
            )

    def __post_init__(self) -> None:
        optimizer_spec = _normalize_spec(self.optimizer, "optimizer.optimizer")
        optimizer_class = _resolve_class(OPTIMIZER_CLASSES, optimizer_spec["name"], "optimizer",
                                         not_from_config=_OPTIMIZERS_NOT_FROM_CONFIG)
        if "params" in optimizer_spec["kwargs"]:
            raise ValueError(
                "optimizer.optimizer.kwargs must not contain 'params'; model "
                "parameters are supplied by the optimizer resource"
            )
        _check_kwargs(optimizer_class, optimizer_spec["kwargs"],
                      "optimizer.optimizer.kwargs", "params")
        if self.precision not in _PRECISIONS:
            raise ValueError(
                f"optimizer.precision must be one of {sorted(_PRECISIONS)}; "
                f"got {self.precision!r}"
            )
        accumulate_steps = self.accumulate_steps
        if (
                isinstance(accumulate_steps, bool)
                or not isinstance(accumulate_steps, int)
                or accumulate_steps <= 0
        ):
            raise ValueError(
                "optimizer.accumulate_steps must be a positive integer; got "
                f"{accumulate_steps!r}"
            )
        param_groups = OptimizerResource._normalize_param_groups(self.param_groups)
        for index, group in enumerate(param_groups):
            # A group's kwargs are the optimizer's own options, per group.
            _check_kwargs(optimizer_class, group["kwargs"],
                          f"optimizer.param_groups[{index}].kwargs", "params", complete=False)
        scheduler = OptimizerResource._normalize_scheduler(self.lr_scheduler)
        for index, stage in enumerate((scheduler or {}).get("stages", ())):
            _check_kwargs(
                _resolve_class(SCHEDULE_CLASSES, stage["name"], "scheduler",
                               not_from_config=_SCHEDULES_NOT_FROM_CONFIG),
                stage["kwargs"], f"optimizer.lr_scheduler.stages[{index}].kwargs", "optimizer")
        # Not a field: what the resource keeps (`OptimizerResource._settings`).
        object.__setattr__(self, "settings", _OptimizerSettings(
            optimizer_spec=optimizer_spec,
            scheduler_config=scheduler,
            param_groups=param_groups,
            precision=self.precision,
            accumulate_steps=accumulate_steps,
        ))


@dataclass(frozen=True)
class _OptimizerSettings:
    optimizer_spec: dict[str, Any]
    scheduler_config: dict[str, Any] | None
    param_groups: list[dict[str, Any]]
    precision: str
    accumulate_steps: int


def _is_metric_driven(scheduler_class: type) -> bool:
    """Whether a scheduler's `step` takes a metric (ReduceLROnPlateau and
    its subclasses) rather than counting steps."""
    return issubclass(scheduler_class, optim.lr_scheduler.ReduceLROnPlateau)


@activates("optimizer_step")
@requires_resource("ddp")
@resource("optimizer", session_type="training")
@configuration_schema(OptimizerConfig)
class OptimizerResource(StatefulResource, ExtendableComponent):
    """The optimizer, its schedule and gradient scaler, and how they step.

    Built in `setup` from the parameters of the DDP-wrapped model and dropped
    in `teardown`, keeping their state across both, as a checkpoint does.
    The steps of the optimization chain drive it through the methods below;
    `forward_context` opens each iteration with `begin_iteration`.
    """

    def __init__(self) -> None:
        super().__init__()
        self._settings: _OptimizerSettings = self.cfg.settings
        self._optimizer = None
        self._lr_scheduler = None
        self._grad_scaler = None
        self._module = None
        self._restored_state = None
        self._max_iterations = None
        # How many optimizer steps the schedule was built for; see step.
        self._schedule_steps = None
        # Optimizer steps actually taken (an fp16 step skipped for overflow
        # is not one), and whether this iteration took one; see step.
        self._completed_steps = 0
        self._stepped = False
        self._device_type = None
        # Per iteration; see begin_iteration.
        self._boundary = True
        self._autocast = None
        self._no_sync = None
        self._processed: set[int] = set()
        self._grad_norm: float | None = None
        # The loss backward last received, detached; read as a number only
        # when asked (see last_loss), so recording it costs no device sync.
        self._last_loss: torch.Tensor | None = None
        # The iteration begun, how many micro-batches its accumulation group
        # has and where it starts, and the last iteration whose backward
        # ran -- which tells a retried iteration from a fresh one.
        self._iteration: int | None = None
        self._group_size = 1
        self._group_start = 1
        self._first_iteration: int | None = None
        self._backward_iteration: int | None = None
        # The iteration whose update `step` last applied: running it again
        # (the runtime's retry after a later failure) would apply it twice.
        self._stepped_iteration: int | None = None

    # -- configuration ------------------------------------------------------

    @staticmethod
    def _normalize_config(config) -> _OptimizerSettings:
        """The settings of `config`, through the `config_schema` (so the
        session check, construction, and extensions read it alike)."""
        from naavik.components.config_schema import parse_component_config

        return parse_component_config(OptimizerResource, config).settings

    @staticmethod
    def _normalize_param_groups(value) -> list[dict[str, Any]]:
        if value is None:
            return []
        if isinstance(value, (str, bytes, Mapping)) or not isinstance(
                value, Sequence,
        ):
            raise TypeError(
                "optimizer.param_groups must be a list of {match, kwargs} "
                "mappings"
            )
        groups = []
        for index, entry in enumerate(value):
            path = f"optimizer.param_groups[{index}]"
            entry = _require_mapping(entry, path)
            unknown = _unknown_keys(entry, _PARAM_GROUP_KEYS)
            if unknown:
                raise ValueError(f"Unknown {path} fields: {', '.join(unknown)}")
            kwargs = _require_mapping(entry.get("kwargs", {}), f"{path}.kwargs")
            if "params" in kwargs:
                raise ValueError(
                    f"{path}.kwargs must not contain 'params'; the group's "
                    "parameters are the ones its patterns match"
                )
            groups.append({
                "match": parameter_patterns(entry.get("match"), f"{path}.match"),
                "kwargs": deepcopy(dict(kwargs)),
            })
        return groups

    @staticmethod
    def _normalize_scheduler(scheduler_value) -> dict[str, Any] | None:
        if scheduler_value is None:
            return None
        scheduler = _require_mapping(
            scheduler_value, "optimizer.lr_scheduler"
        )
        unknown = _unknown_keys(scheduler, _SCHEDULER_KEYS)
        if unknown:
            raise ValueError(
                "Unknown optimizer.lr_scheduler fields: "
                + ", ".join(unknown)
            )

        stages_value = scheduler.get("stages")
        if (
                not isinstance(stages_value, Sequence)
                or isinstance(stages_value, (str, bytes))
                or not stages_value
        ):
            raise ValueError(
                "optimizer.lr_scheduler.stages must be a non-empty list"
            )
        stages = []
        metric_driven = []
        for index, stage_value in enumerate(stages_value):
            stage = _normalize_spec(
                stage_value, f"optimizer.lr_scheduler.stages[{index}]"
            )
            scheduler_class = _resolve_class(SCHEDULE_CLASSES, stage["name"], "scheduler",
                                             not_from_config=_SCHEDULES_NOT_FROM_CONFIG)
            metric_driven.append(_is_metric_driven(scheduler_class))
            if "optimizer" in stage["kwargs"]:
                raise ValueError(
                    "Scheduler kwargs must not contain 'optimizer'; it is "
                    "supplied by the optimizer resource"
                )
            stages.append(stage)

        milestones_value = scheduler.get("milestones", [])
        if (
                not isinstance(milestones_value, Sequence)
                or isinstance(milestones_value, (str, bytes))
        ):
            raise TypeError(
                "optimizer.lr_scheduler.milestones must be a list of integers"
            )
        milestones = list(milestones_value)
        if len(milestones) != len(stages) - 1:
            raise ValueError(
                "optimizer.lr_scheduler.milestones must contain exactly one "
                "entry between each pair of stages"
            )
        if any(
                not isinstance(value, int) or isinstance(value, bool)
                for value in milestones
        ):
            raise TypeError(
                "optimizer.lr_scheduler.milestones must be a list of integers"
            )
        if any(value <= 0 for value in milestones) or any(
                left >= right
                for left, right in zip(milestones, milestones[1:])
        ):
            raise ValueError(
                "optimizer.lr_scheduler.milestones must be positive and "
                "strictly increasing"
            )

        metric_key = scheduler.get("metric_key")
        if metric_key is not None:
            if not isinstance(metric_key, str) or not metric_key.strip():
                raise ValueError(
                    "optimizer.lr_scheduler.metric_key must be a non-empty "
                    "string"
                )
            if len(stages) != 1:
                raise ValueError(
                    "optimizer.lr_scheduler.metric_key is supported only for "
                    "a single scheduler stage"
                )
            metric_key = metric_key.strip()
        # Checked here, not at the first step: a metric-driven schedule
        # stepped without its metric fails mid-run, and a metric handed to
        # any other schedule is taken as its `epoch` argument.
        if any(metric_driven) and (metric_key is None or len(stages) != 1):
            name = stages[metric_driven.index(True)]["name"]
            raise ValueError(
                f"optimizer.lr_scheduler: {name} steps on a metric, so it must "
                "be the only stage and lr_scheduler.metric_key must name the "
                "iteration_context value it reads"
            )
        if metric_key is not None and not metric_driven[0]:
            raise ValueError(
                f"optimizer.lr_scheduler.metric_key is given, but "
                f"{stages[0]['name']} does not step on a metric (it would take "
                "the metric as its epoch); metric_key is for ReduceLROnPlateau"
            )

        return {
            "stages": stages,
            "milestones": milestones,
            "metric_key": metric_key,
        }

    @property
    def precision(self) -> str:
        return self._settings.precision

    @property
    def accumulate_steps(self) -> int:
        return self._settings.accumulate_steps

    def optimizer_steps(self, max_iterations: int) -> int:
        """How many times the optimizer steps in `max_iterations` iterations.

        The schedule advances once per optimizer step, so this is what
        `$max_iterations` and the milestones are counted in.
        """
        return math.ceil(max_iterations / self._settings.accumulate_steps)

    def _optimizer_steps_left(self, completed_iterations: int) -> int:
        """How many times the optimizer steps after `completed_iterations`:
        on every k-th iteration and on the final one."""
        return (
            self.optimizer_steps(self._max_iterations)
            - completed_iterations // self._settings.accumulate_steps
        )

    # -- construction -------------------------------------------------------

    def _build_optimizer(self, wrapped_model: nn.Module) -> optim.Optimizer:
        spec = self._settings.optimizer_spec
        optimizer_class = _resolve_class(OPTIMIZER_CLASSES, spec["name"], "optimizer",
                                         not_from_config=_OPTIMIZERS_NOT_FROM_CONFIG)
        try:
            return optimizer_class(
                self._parameter_groups(wrapped_model),
                **deepcopy(spec["kwargs"]),
            )
        except TypeError as error:
            raise ValueError(
                f"Invalid kwargs for optimizer {spec['name']!r}: {error}"
            ) from error

    def _parameter_groups(self, wrapped_model: nn.Module):
        configured = self._settings.param_groups
        if not configured:
            # One group of every parameter, in model order: the layout an
            # optimizer state saved without param_groups has.
            return wrapped_model.parameters()

        named = list(self._module.named_parameters())
        names = [name for name, _ in named]
        claimed: set[str] = set()
        groups = []
        for index, group in enumerate(configured):
            check_patterns_match(
                group["match"], names, f"optimizer.param_groups[{index}].match",
            )
            params = []
            for name, parameter in named:
                if name not in claimed and matches_any(name, group["match"]):
                    claimed.add(name)
                    params.append(parameter)
            groups.append({"params": params, **deepcopy(group["kwargs"])})
        rest = [parameter for name, parameter in named if name not in claimed]
        # Always present, even when empty, so group indices -- and a saved
        # state's layout -- depend only on the configuration.
        groups.append({"params": rest})
        return groups

    def _prepare_scheduler(self, optimizer, total_steps):
        """Build the schedule over `total_steps` optimizer steps, which
        `$max_iterations` resolves to."""
        scheduler_config = self._settings.scheduler_config
        if scheduler_config is None:
            return None
        milestones = scheduler_config["milestones"]
        if total_steps <= 0:
            raise ValueError(
                "A configured lr_scheduler requires at least one optimizer "
                "step left in the run (session_config.max_iterations)"
            )
        if milestones and milestones[-1] >= total_steps:
            raise ValueError(
                "optimizer.lr_scheduler milestones must be less than the "
                "number of optimizer steps the schedule runs for "
                "(session_config.max_iterations divided by "
                "optimizer.accumulate_steps, counted from where the schedule "
                "started)"
            )

        boundaries = [0, *milestones, total_steps]
        schedulers = []
        for index, spec in enumerate(scheduler_config["stages"]):
            scheduler_class = _resolve_class(SCHEDULE_CLASSES, spec["name"], "scheduler",
                                             not_from_config=_SCHEDULES_NOT_FROM_CONFIG)
            kwargs = _resolve_placeholders(
                spec["kwargs"],
                max_iterations=total_steps,
                stage_iterations=boundaries[index + 1] - boundaries[index],
            )
            try:
                schedulers.append(scheduler_class(optimizer, **kwargs))
            except TypeError as error:
                raise ValueError(
                    f"Invalid kwargs for scheduler {spec['name']!r}: {error}"
                ) from error
        if len(schedulers) == 1:
            return schedulers[0]
        return optim.lr_scheduler.SequentialLR(
            optimizer, schedulers=schedulers, milestones=milestones
        )

    def _check_precision_supported(self) -> None:
        if (
                self._settings.precision == "bf16"
                and self._device_type == "cuda"
                and not torch.cuda.is_bf16_supported()
        ):
            raise ValueError(
                "optimizer.precision is bf16, but this CUDA device does not "
                "support bfloat16. Use fp16 or fp32."
            )

    # -- lifecycle ----------------------------------------------------------

    @override
    def setup(self, session: Session) -> None:
        # The first iteration this run computes (set by `begin_iteration`):
        # gradients from before it were never computed here.
        self._first_iteration = None
        wrapped_model = self.get_dependency("ddp").wrapped_model
        self._module = _unwrapped(wrapped_model)
        self._max_iterations = session.session_config.max_iterations
        self._device_type = session.device.type
        self._check_precision_supported()
        self._optimizer = self._build_optimizer(wrapped_model)
        if self._settings.precision == "fp16":
            self._grad_scaler = torch.amp.GradScaler(self._device_type)

        restored = self._restored_state
        scheduler_state = (
            restored.get("lr_scheduler_state") if restored is not None else None
        )
        if scheduler_state is None:
            # No prior scheduler state will be layered on afterward (first
            # run, or an extension replaced the scheduler): restore the
            # optimizer's lr first, so a freshly constructed scheduler's
            # own initial-step application (e.g. a LinearLR/ConstantLR
            # warmup factor) uses the correct base -- nothing will
            # overwrite it afterward.
            self._restore_optimizer_state(restored)
            # A schedule starting here -- at the start of the run, or at
            # the extension point for a replacement -- runs over the
            # optimizer steps still to come.
            self._schedule_steps = (
                self._optimizer_steps_left(session.iteration)
                if self._settings.scheduler_config is not None
                else None
            )
            self._lr_scheduler = self._prepare_scheduler(
                self._optimizer, self._schedule_steps
            )
            self._restore_scheduler_state(restored)
        else:
            # A schedule in progress keeps the length it was built for; a
            # longer run does not stretch it (see step). A checkpoint
            # written before that length was saved has none.
            self._schedule_steps = restored.get("schedule_steps")
            # An existing scheduler state is restored afterward via
            # load_state_dict, which only syncs the scheduler's own
            # counters (base_lrs, last_epoch, ...) and never touches
            # optimizer.param_groups. So the optimizer_state restore must
            # run last: it's what puts the correct current lr back after
            # the fresh scheduler's construction-time initial step
            # overwrote it with its own (stale, epoch-0) value.
            self._lr_scheduler = self._prepare_scheduler(
                self._optimizer,
                self._schedule_steps
                if self._schedule_steps is not None
                else self.optimizer_steps(self._max_iterations),
            )
            self._restore_optimizer_state(restored)
            self._restore_scheduler_state(restored)
        self._restore_scaler_state(restored)
        self._restore_completed_steps(restored, session.iteration)
        self._restored_state = None
        # Gradients from a previous session, or a partly accumulated group,
        # are never carried into a new one.
        self._optimizer.zero_grad()

    def _restore_optimizer_state(self, restored) -> None:
        if restored is None:
            return
        optimizer_state = restored.get("optimizer_state")
        if optimizer_state is None:
            return
        try:
            self._optimizer.load_state_dict(optimizer_state)
        except ValueError as error:
            raise ValueError(
                "The saved optimizer state does not match the optimizer's "
                "parameter groups; optimizer.param_groups (or the model) "
                f"changed since it was saved: {error}"
            ) from error

    def _restore_completed_steps(self, restored, iteration: int) -> None:
        """Take the count of steps taken from the saved state.

        A state saved before the count existed has none. The optimizer's own
        state then says it exactly when it keeps a per-parameter `step`
        (Adam, AdamW, RMSprop, ...): it rises only when `optimizer.step()`
        runs, which an fp16 overflow skips. Failing that, the run stepped at
        the end of every complete accumulation group, and once more at its
        final iteration when that ended a partial one -- a checkpoint may
        be written mid-group. A run extended after ending on a partial group
        no longer knows its old final iteration, and counts one step fewer.
        """
        if restored is None:
            self._completed_steps = 0
            return
        saved = restored.get("completed_steps")
        if saved is None:
            saved = _steps_in_optimizer_state(restored.get("optimizer_state"))
        if saved is None:
            accumulate_steps = self._settings.accumulate_steps
            saved = iteration // accumulate_steps
            if iteration % accumulate_steps and iteration >= self._max_iterations:
                saved += 1
        self._completed_steps = saved

    def _restore_scheduler_state(self, restored) -> None:
        if restored is None:
            return
        scheduler_state = restored.get("lr_scheduler_state")
        if scheduler_state is not None:
            if self._lr_scheduler is None:
                raise ValueError(
                    "Cannot restore lr_scheduler_state without a configured "
                    "lr_scheduler"
                )
            self._lr_scheduler.load_state_dict(scheduler_state)

    def _restore_scaler_state(self, restored) -> None:
        if restored is None or self._grad_scaler is None:
            return
        scaler_state = restored.get("grad_scaler_state")
        if scaler_state:
            self._grad_scaler.load_state_dict(scaler_state)

    @override
    def teardown(self, session: Session) -> None:
        self._restored_state = self.get_state()
        self._release()

    @override
    def rollback_setup(self, session: Session) -> None:
        self._release()

    def _release(self) -> None:
        self.close_contexts()
        self._optimizer = None
        self._lr_scheduler = None
        self._schedule_steps = None
        self._grad_scaler = None
        self._module = None

    # -- state --------------------------------------------------------------

    @override
    def get_state(self) -> Any:
        if self._optimizer is None:
            if self._restored_state is not None:
                return deepcopy(self._restored_state)
            return {
                "optimizer_state": None,
                "lr_scheduler_state": None,
                "schedule_steps": None,
                "grad_scaler_state": None,
                "completed_steps": None,
            }
        return {
            "optimizer_state": self._optimizer.state_dict(),
            "lr_scheduler_state": (
                self._lr_scheduler.state_dict()
                if self._lr_scheduler is not None
                else None
            ),
            "schedule_steps": self._schedule_steps,
            "grad_scaler_state": (
                self._grad_scaler.state_dict()
                if self._grad_scaler is not None
                else None
            ),
            "completed_steps": self._completed_steps,
        }

    @override
    def set_state(self, state: Any) -> None:
        self._restored_state = deepcopy(state)
        if self._optimizer is not None:
            # Everything already exists here (no fresh scheduler
            # construction involved), so restore order doesn't matter the
            # way it does in setup.
            restored = self._restored_state
            self._restore_optimizer_state(restored)
            self._restore_scheduler_state(restored)
            if restored.get("lr_scheduler_state") is not None:
                self._schedule_steps = restored.get("schedule_steps")
            self._restore_scaler_state(restored)
            if restored.get("completed_steps") is not None:
                self._completed_steps = restored["completed_steps"]
            self._restored_state = None

    # -- extension ----------------------------------------------------------

    @override
    def apply_extension_config(
            self,
            config: Mapping,
            changed_paths: frozenset[tuple[str, ...]],
    ) -> None:
        unsupported = {
            path for path in changed_paths if not _supports_extension_path(path)
        }
        if unsupported:
            names = ", ".join(".".join(path) for path in sorted(unsupported))
            raise ValueError(
                "Optimizer session extension does not allow changes to: "
                + names
            )

        settings = self._normalize_config(config)
        if (
                settings.optimizer_spec["name"]
                != self._settings.optimizer_spec["name"]
        ):
            raise ValueError(
                "Optimizer class cannot change during session extension"
            )
        if self._optimizer is not None:
            raise RuntimeError(
                "Optimizer configuration cannot change while the session "
                "is active"
            )

        optimizer_spec = settings.optimizer_spec
        optimizer_class = _resolve_class(OPTIMIZER_CLASSES, optimizer_spec["name"], "optimizer",
                                         not_from_config=_OPTIMIZERS_NOT_FROM_CONFIG)
        try:
            validation_optimizer = optimizer_class(
                [nn.Parameter(empty(1))],
                **deepcopy(optimizer_spec["kwargs"]),
            )
        except (TypeError, ValueError) as error:
            raise ValueError(
                f"Invalid kwargs for optimizer "
                f"{optimizer_spec['name']!r}: {error}"
            ) from error
        # The effective base lr for a clean scheduler restart below: reads
        # back whatever the optimizer actually resolved to, whether that
        # came from an explicit `lr` kwarg or the optimizer class's own
        # PyTorch default (e.g. AdamW's 0.001 when `lr` is omitted).
        effective_lr = validation_optimizer.param_groups[0].get("lr")

        changed_kwarg_keys = {
            path[2] for path in changed_paths
            if path[:2] == ("optimizer", "kwargs")
        }
        optimizer_kwargs = optimizer_spec["kwargs"]
        missing = sorted(changed_kwarg_keys - optimizer_kwargs.keys())
        if missing:
            raise ValueError(
                "Optimizer kwargs cannot be removed during session extension: "
                + ", ".join(missing)
            )

        scheduler_changed = (
            settings.scheduler_config != self._settings.scheduler_config
        )
        group_overrides = [
            group["kwargs"] for group in self._settings.param_groups
        ]

        def own_value(index: int, key: str, default):
            # A configured group that sets `key` itself keeps it: the
            # session-wide kwarg is only the default for the others.
            if index < len(group_overrides) and key in group_overrides[index]:
                return group_overrides[index][key]
            return default

        if self._restored_state is not None:
            optimizer_state = self._restored_state.get("optimizer_state")
            if optimizer_state is not None:
                for index, group in enumerate(
                        optimizer_state.get("param_groups", []),
                ):
                    for key in changed_kwarg_keys:
                        group[key] = deepcopy(
                            own_value(index, key, optimizer_kwargs[key])
                        )

            if scheduler_changed:
                # New schedule shape/class: old scheduler state is not
                # guaranteed compatible, so restart schedule progress from
                # the extension point, over the optimizer steps left.
                self._restored_state["lr_scheduler_state"] = None
                self._restored_state["schedule_steps"] = None
                if (
                        settings.scheduler_config is not None
                        and optimizer_state is not None
                        and effective_lr is not None
                ):
                    # A replacement (or newly added) scheduler must start
                    # its own clean schedule from the effective base lr,
                    # not wherever the old scheduler's progress (e.g. a
                    # cosine decay's midpoint) left the optimizer. This
                    # matters even when `lr` itself wasn't part of this
                    # extension -- including when it was never configured
                    # at all and the optimizer is using its own PyTorch
                    # default: leaving group['lr'] at the old scheduler's
                    # current value would corrupt LinearLR/ConstantLR-style
                    # schedulers, which scale *current* group['lr'] (not
                    # base_lrs/initial_lr) at construction time. Also sync
                    # `initial_lr`, the analogous stale value schedulers
                    # that key off base_lrs (e.g. CosineAnnealingWarmRestarts)
                    # would otherwise fall back to via LRScheduler.__init__'s
                    # setdefault.
                    for index, group in enumerate(
                            optimizer_state.get("param_groups", []),
                    ):
                        base_lr = own_value(index, "lr", effective_lr)
                        group["lr"] = deepcopy(base_lr)
                        if "initial_lr" in group:
                            group["initial_lr"] = deepcopy(base_lr)
            elif "lr" in changed_kwarg_keys:
                scheduler_state = self._restored_state.get("lr_scheduler_state")
                if scheduler_state is not None:
                    own_lr = frozenset(
                        index for index, overrides in enumerate(group_overrides)
                        if "lr" in overrides
                    )
                    _rebase_scheduler_lrs(
                        scheduler_state, optimizer_kwargs["lr"], keep=own_lr,
                    )

        self._parse_config_schema(config)
        self._settings = settings

    # -- the iteration, as the chain drives it ------------------------------

    def begin_iteration(self, iteration: int) -> None:
        """Open an iteration: decide whether it steps, and enter the forward
        contexts (DDP `no_sync` while accumulating, autocast for bf16/fp16).

        Anything a previous iteration left open -- one that raised before
        `backward` -- is closed first.
        """
        self.close_contexts()
        if self._stepped_iteration == iteration:
            raise RuntimeError(
                f"Iteration {iteration} failed after its optimizer step: its "
                "update was already applied to the model, the optimizer and "
                "the schedule, so running it again would apply it twice. "
                "Resume from the last checkpoint instead."
            )
        self._processed = set()
        self._stepped = False
        accumulate_steps = self._settings.accumulate_steps
        self._boundary = (
            accumulate_steps == 1
            or iteration % accumulate_steps == 0
            or iteration >= self._max_iterations
        )
        # The group this iteration belongs to. Only the first and the last
        # group of a run can be short; their losses are averaged over their
        # own size. The first is short when the run starts mid-group (resumed
        # or extended there): the group's earlier micro-batches ran in
        # another run, and their gradients are not here to be averaged.
        if self._first_iteration is None:
            self._first_iteration = iteration
        absolute_start = (iteration - 1) // accumulate_steps * accumulate_steps + 1
        self._group_start = max(absolute_start, self._first_iteration)
        group_end = min(
            absolute_start + accumulate_steps - 1, self._max_iterations,
        )
        self._group_size = max(1, group_end - self._group_start + 1)
        if self._backward_iteration == iteration:
            self._discard_failed_attempt(iteration)
        if iteration == self._group_start:
            # Every group starts from clean gradients, as every iteration
            # does without accumulation: whatever ran after the last step --
            # a later step, a hook, a failed attempt -- is not carried into
            # this one. Mid-group the sum being accumulated is kept.
            self._optimizer.zero_grad()
        self._iteration = iteration
        if not self._boundary:
            no_sync = getattr(
                self.get_dependency("ddp").wrapped_model, "no_sync", None,
            )
            if no_sync is not None:
                context = no_sync()
                context.__enter__()
                self._no_sync = context
        dtype = _PRECISIONS[self._settings.precision]
        if dtype is not None:
            context = torch.autocast(self._device_type, dtype=dtype)
            context.__enter__()
            self._autocast = context

    def _discard_failed_attempt(self, iteration: int) -> None:
        """Undo what a failed attempt at `iteration` left behind.

        The runtime rolls the counter back when an iteration raises, so the
        same iteration can be run again. If the failed attempt got past
        `backward`, its gradients are still there, and at a boundary fp16
        gradients were already unscaled. At the start of a group only that
        attempt contributed: `begin_iteration` clears them as it clears every
        group's, and the scaler gets fresh per-step bookkeeping here (rebuilt
        from its own state, keeping its scale). Mid-group they cannot be told
        apart from the micro-batches before it.
        """
        if iteration != self._group_start:
            raise RuntimeError(
                f"Iteration {iteration} failed after its backward pass, in "
                "the middle of a gradient accumulation group: its gradients "
                "cannot be separated from those of the group's earlier "
                "iterations, so it cannot be run again. Resume from the last "
                "checkpoint instead."
            )
        if self._grad_scaler is not None:
            fresh = torch.amp.GradScaler(self._device_type)
            fresh.load_state_dict(self._grad_scaler.state_dict())
            self._grad_scaler = fresh
        self._backward_iteration = None

    @property
    def is_boundary(self) -> bool:
        """Whether this iteration ends an accumulation group and steps."""
        return self._boundary

    @property
    def completed_steps(self) -> int:
        """Optimizer steps actually taken in the run so far. A step fp16
        skipped because its gradients overflowed is not counted, so a
        schedule over this count advances only when the weights changed."""
        return self._completed_steps

    @property
    def stepped(self) -> bool:
        """Whether this iteration's `optimizer_step` changed the weights:
        false before it runs, on an iteration inside an accumulation group,
        and when fp16 skipped the step."""
        return self._stepped

    def exit_autocast(self) -> None:
        context, self._autocast = self._autocast, None
        if context is not None:
            context.__exit__(None, None, None)

    def exit_no_sync(self) -> None:
        context, self._no_sync = self._no_sync, None
        if context is not None:
            context.__exit__(None, None, None)

    def close_contexts(self) -> None:
        self.exit_autocast()
        self.exit_no_sync()

    def backward(self, loss: torch.Tensor) -> None:
        """Backpropagate `loss`, scaled for accumulation and fp16.

        Runs outside autocast. At a boundary the fp16 gradients are unscaled
        right away, so every later step sees true gradients.
        """
        self.exit_autocast()
        self._last_loss = loss.detach()
        # A norm is measured only when this iteration steps; until then
        # there is none for it.
        self._grad_norm = None
        try:
            group_size = self._group_size
            scaled = loss / group_size if group_size > 1 else loss
            if self._grad_scaler is not None:
                scaled = self._grad_scaler.scale(scaled)
            self._backward_iteration = self._iteration
            scaled.backward()
        finally:
            self.exit_no_sync()
        if self._boundary and self._grad_scaler is not None:
            self._grad_scaler.unscale_(self._optimizer)

    def parameter_names(self) -> list[str]:
        """Every parameter name of the model, as patterns match them."""
        return [name for name, _ in self._module.named_parameters()]

    def named_gradients(self) -> list[tuple[str, nn.Parameter]]:
        """The model's parameters that have a gradient, by name."""
        return [
            (name, parameter)
            for name, parameter in self._module.named_parameters()
            if parameter.grad is not None
        ]

    def mark_processed(self, processor: Step) -> None:
        self._processed.add(id(processor))

    def check_processed(self, processors: Iterable[Step]) -> None:
        """Refuse to step before every one of `processors` has run.

        A processor ordered after `optimizer_step` -- a custom stage whose
        binding was forgotten -- would edit gradients the step has already
        applied. Caught here, before the first such step is taken.
        `processors` are the session's stages bound to this optimizer, taken
        from the session when the step runs, so a stage replaced or removed
        since is never waited for.
        """
        late = [
            getattr(processor, "name", type(processor).__name__)
            for processor in processors
            if id(processor) not in self._processed
        ]
        if late:
            raise RuntimeError(
                f"Gradient processors {late} had not run when optimizer_step "
                "was about to step. Put each in the chain by binding "
                "optimizer_step to it, e.g. optimizer_step: "
                f"{{{DEPENDENCY_BINDINGS_KEY}: {{clip_gradients: {late[0]}}}}}, "
                "and have it require the stage it follows."
            )

    @property
    def metric_key(self) -> str | None:
        """The iteration_context key a metric-driven schedule steps on."""
        scheduler_config = self._settings.scheduler_config
        if scheduler_config is None:
            return None
        return scheduler_config["metric_key"]

    def scheduler_metric(self, values: Mapping) -> Any:
        """The value a metric-driven schedule steps on, looked up in
        `values` by `metric_key`; None if no metric is configured."""
        metric_key = self.metric_key
        if metric_key is None:
            return None
        try:
            return values[metric_key]
        except KeyError as error:
            raise KeyError(
                f"Configured lr_scheduler metric {metric_key!r} is missing "
                f"from the values given; they have {sorted(map(str, values))}"
            ) from error

    def step(self, metric: Any = None) -> None:
        """Apply the gradients and advance the schedule.

        The gradients are left in place, so post-iteration hooks can read
        them; the next group clears them when it begins. Under fp16 the scaler skips a step whose gradients overflowed; the
        schedule then does not advance either, since no step was taken.
        """
        skipped = False
        # Even a step fp16 skips has changed the scaler, so the iteration is
        # never run again either way.
        self._stepped_iteration = self._iteration
        if self._grad_scaler is not None:
            scale = self._grad_scaler.get_scale()
            self._grad_scaler.step(self._optimizer)
            self._grad_scaler.update()
            # `update` lowers the scale only when it found non-finite
            # gradients, which is exactly when `step` skipped.
            skipped = self._grad_scaler.get_scale() < scale
        else:
            self._optimizer.step()
        if not skipped:
            self._completed_steps += 1
            self._stepped = True
        if self._lr_scheduler is not None and not skipped:
            if metric is not None:
                self._lr_scheduler.step(metric)
            elif (
                    self._schedule_steps is None
                    or self._lr_scheduler.last_epoch < self._schedule_steps
            ):
                # A schedule is defined over the steps it was built for.
                # Past them -- a run extended without replacing it -- the lr
                # holds at the schedule's final value: stepping on would
                # wrap a cosine back up to its base lr, and OneCycleLR
                # refuses outright.
                self._lr_scheduler.step()

    def record_grad_norm(self, norm: float) -> None:
        self._grad_norm = float(norm)

    @property
    def grad_norm(self) -> float | None:
        """The last gradient norm measured, before clipping; None if none."""
        return self._grad_norm

    @property
    def last_loss(self) -> float | None:
        """The loss `backward` last backpropagated, as given to it (before
        accumulation averaging and fp16 scaling); None before the first."""
        if self._last_loss is None:
            return None
        return float(self._last_loss)

    @property
    def current_lrs(self) -> list[float] | None:
        """Current learning rate of each param group; None when inactive."""
        if self._optimizer is None:
            return None
        return [group["lr"] for group in self._optimizer.param_groups]


@requires_resource("optimizer")
@hook("forward_context", session_type="training")
@configuration_schema(NoOptions)
class ForwardContext(LifecycleHook):
    """Open each iteration on the optimizer before the forward pass runs."""

    call_every = 1

    @override
    def pre_session(self, session: Session) -> None:
        pass

    @override
    def pre_iteration_callback(self, session: Session) -> None:
        self.get_dependency("optimizer").begin_iteration(session.iteration)

    @override
    def post_iteration_callback(self, session: Session) -> None:
        # `backward` has closed them already; this covers an iteration whose
        # loss was never backpropagated.
        self.get_dependency("optimizer").close_contexts()

    @override
    def post_session(self, session: Session) -> None:
        self.get_dependency("optimizer").close_contexts()


@dataclass
class BackwardConfig:
    loss_key: Annotated[str, Description(
        "The iteration_context key holding the scalar loss to backpropagate.")] = "loss"

    def __post_init__(self):
        if not isinstance(self.loss_key, str) or not self.loss_key:
            raise ValueError(
                f"loss_key must be a non-empty string; got {self.loss_key!r}"
            )


@requires_hook("forward_context")
@requires_resource("optimizer")
@step("backward", session_type="training")
@configuration_schema(BackwardConfig)
class Backward(Step):
    """Backpropagate the loss another step wrote under `loss_key`.

    It reads that key, so it runs after whichever step declares writing it.
    """

    @override
    @classmethod
    def reads(cls, cfg: BackwardConfig) -> dict[str, str]:
        return {"loss": cfg.loss_key}

    @override
    def run(self, session: Session, loss: Any) -> None:
        self.get_dependency("optimizer").backward(loss)


@requires_resource("optimizer")
class GradientProcessor(Step, ExtendableComponent):
    """A step that edits gradients between `backward` and `optimizer_step`.

    `process` runs only on iterations that step, after the gradients are
    complete and unscaled. A subclass requires the stage it follows and is
    put in the chain by binding `optimizer_step` to it; one that ends up
    after the step is refused before any step is taken.

    A subclass with a `config_schema` can be reconfigured by a session
    extension: it holds no state beyond its configuration.
    """

    @override
    def run(self, session: Session) -> None:
        optimizer = self.get_dependency("optimizer")
        if not optimizer.is_boundary:
            return
        self.process(session, optimizer.named_gradients())
        optimizer.mark_processed(self)

    @abstractmethod
    def process(
            self,
            session: Session,
            named_parameters: list[tuple[str, nn.Parameter]],
    ) -> None:
        """Edit `parameter.grad` in place for the given parameters."""
        raise NotImplementedError

    @override
    def apply_extension_config(
            self,
            config: Mapping,
            changed_paths: frozenset[tuple[str, ...]],
    ) -> None:
        if type(self).config_schema is None:
            raise ValueError(
                f"{self._component_name()} has no configuration to extend"
            )
        self._parse_config_schema(config)


@dataclass
class FreezeGradientsConfig:
    rules: Annotated[tuple, Description(
        "A list of {match, until_iteration}: gradients of parameters matching a glob pattern are dropped "
        "while iteration <= until_iteration.")] = ()

    def __post_init__(self):
        rules = []
        for index, rule in enumerate(self.rules):
            path = f"freeze_gradients.rules[{index}]"
            rule = _require_mapping(rule, path)
            unknown = _unknown_keys(rule, frozenset({"match", "until_iteration"}))
            if unknown:
                raise ValueError(f"Unknown {path} fields: {', '.join(unknown)}")
            until = rule.get("until_iteration")
            if isinstance(until, bool) or not isinstance(until, int) or until < 0:
                raise ValueError(
                    f"{path}.until_iteration must be a non-negative integer; "
                    f"got {until!r}"
                )
            rules.append({
                "match": parameter_patterns(rule.get("match"), f"{path}.match"),
                "until_iteration": until,
            })
        self.rules = tuple(rules)


def _check_cutoff_ends_a_group(until: int, accumulate_steps: int, max_iterations: int,
                               path: str) -> None:
    """Gradients are processed once per accumulation group, at its last
    iteration, so a cutoff inside a group would let the group's frozen
    micro-batches through (or freeze its unfrozen ones): refuse it."""
    if until == 0 or until >= max_iterations or until % accumulate_steps == 0:
        return
    below = until - until % accumulate_steps
    choices = (f"{below} or {below + accumulate_steps}" if below
               else f"{accumulate_steps} (or 0, never frozen)")
    raise ValueError(
        f"{path} is {until}, inside an accumulation group of "
        f"optimizer.accumulate_steps={accumulate_steps}: gradients are "
        f"processed once per group, so the cutoff must end one. Use {choices}."
    )


@requires_step("backward")
@step("freeze_gradients", session_type="training")
@configuration_schema(FreezeGradientsConfig)
class FreezeGradients(GradientProcessor):
    """Drop the gradients of matching parameters until an iteration.

    A parameter whose gradient is None is skipped by the optimizer entirely,
    weight decay and moment updates included. With no rules it does nothing.
    """

    def __init__(self) -> None:
        super().__init__()
        self._patterns_checked = False

    @override
    def apply_extension_config(self, config, changed_paths) -> None:
        super().apply_extension_config(config, changed_paths)
        self._patterns_checked = False

    @override
    def run(self, session: Session) -> None:
        if not self._patterns_checked and self.cfg.rules:
            optimizer = self.get_dependency("optimizer")
            names = optimizer.parameter_names()
            for index, rule in enumerate(self.cfg.rules):
                check_patterns_match(
                    rule["match"], names,
                    f"freeze_gradients.rules[{index}].match",
                )
                _check_cutoff_ends_a_group(
                    rule["until_iteration"], optimizer.accumulate_steps,
                    session.session_config.max_iterations,
                    f"freeze_gradients.rules[{index}].until_iteration",
                )
            self._patterns_checked = True
        super().run(session)

    @override
    def process(self, session, named_parameters) -> None:
        active = [
            rule["match"] for rule in self.cfg.rules
            if session.iteration <= rule["until_iteration"]
        ]
        if not active:
            return
        for name, parameter in named_parameters:
            if any(matches_any(name, patterns) for patterns in active):
                parameter.grad = None


@dataclass
class ClipGradientsConfig:
    max_norm: Annotated[float | None, Description(
        "Clip the gradients' total norm to this finite positive value; none does not clip.")] = None
    norm_type: Annotated[float, Description(
        "The norm's order; .inf for the largest absolute gradient.")] = 2.0
    track_norm: Annotated[bool, Description("Measure the gradient norm without clipping.")] = False

    def __post_init__(self):
        if self.max_norm is not None:
            if (
                    isinstance(self.max_norm, bool)
                    or not isinstance(self.max_norm, (int, float))
                    or not math.isfinite(self.max_norm)
                    or self.max_norm <= 0
            ):
                raise ValueError(
                    "max_norm must be a finite positive number or null; got "
                    f"{self.max_norm!r}"
                )
            self.max_norm = float(self.max_norm)
        if (
                isinstance(self.norm_type, bool)
                or not isinstance(self.norm_type, (int, float))
                or math.isnan(self.norm_type)
                or self.norm_type <= 0
        ):
            # inf is valid: the largest absolute gradient.
            raise ValueError(
                "norm_type must be a positive number (inf for the largest "
                f"absolute gradient); got {self.norm_type!r}"
            )
        self.norm_type = float(self.norm_type)
        if not isinstance(self.track_norm, bool):
            raise ValueError(
                f"track_norm must be a boolean; got {self.track_norm!r}"
            )


@requires_step("freeze_gradients")
@step("clip_gradients", session_type="training")
@configuration_schema(ClipGradientsConfig)
class ClipGradients(GradientProcessor):
    """Clip the total gradient norm, or only measure it.

    The norm before clipping is recorded on the optimizer as `grad_norm`.
    With neither `max_norm` nor `track_norm` it does nothing.
    """

    @override
    def process(self, session, named_parameters) -> None:
        cfg = self.cfg
        if cfg.max_norm is None and not cfg.track_norm:
            return
        parameters = [parameter for _, parameter in named_parameters]
        if cfg.max_norm is not None:
            norm = nn.utils.clip_grad_norm_(
                parameters, cfg.max_norm, norm_type=cfg.norm_type,
            )
        else:
            norm = nn.utils.get_total_norm(
                [parameter.grad for parameter in parameters],
                norm_type=cfg.norm_type,
            )
        self.get_dependency("optimizer").record_grad_norm(norm)


@requires_step("clip_gradients")
@requires_resource("optimizer")
@step("optimizer_step", session_type="training")
@configuration_schema(NoOptions)
class OptimizerStep(Step):
    """Step the optimizer and its schedule on iterations that end a group."""

    @override
    @classmethod
    def reads(cls, cfg: NoOptions, dependency_cfgs: Mapping[str, Any]) -> dict[str, str]:
        # A metric-driven schedule reads its metric here, so a session that
        # never writes it is rejected before it runs.
        scheduler = getattr(dependency_cfgs.get("optimizer"), "lr_scheduler", None)
        metric_key = None if scheduler is None else scheduler.get("metric_key")
        return {} if metric_key is None else {"metric": metric_key.strip()}

    @override
    def run(self, session: Session, metric: Any = None) -> None:
        optimizer = self.get_dependency("optimizer")
        if not optimizer.is_boundary:
            return
        optimizer.check_processed(
            processor for processor in session.get_all_steps()
            if isinstance(processor, GradientProcessor)
            and processor.has_dependency("optimizer")
            and processor.get_dependency("optimizer") is optimizer
        )
        optimizer.step(metric)


__all__ = [
    "Backward",
    "ClipGradients",
    "ForwardContext",
    "FreezeGradients",
    "GradientProcessor",
    "OptimizerResource",
    "OptimizerStep",
]
