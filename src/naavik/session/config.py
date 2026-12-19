from collections.abc import Mapping
from dataclasses import dataclass
from enum import Enum, auto
from typing import Any
import warnings

import torch


TRAINING_SESSION_TYPE = "training"
ANALYSIS_SESSION_TYPE = "analysis"

#: The ways a configuration can say how long a session runs. Exactly one is
#: given; the session resolves it to `SessionConfig.max_iterations`.
RUN_LENGTH_FIELDS = ("max_iterations", "epochs")

_REQUIRED_SESSION_CONFIG_FIELDS = frozenset({
    "rng_seed",
    "sessions_dir",
    "components_package",
})
_OPTIONAL_SESSION_CONFIG_DEFAULTS = {
    "device": "cpu",
    "show_execution_graph": True,
}
_SESSION_CONFIG_FIELDS = (
    _REQUIRED_SESSION_CONFIG_FIELDS
    | _OPTIONAL_SESSION_CONFIG_DEFAULTS.keys()
    | set(RUN_LENGTH_FIELDS)
)


@dataclass(frozen=True)
class SessionConfigDescription:
    """What a `session_config` holds, as `normalize_session_config` reads
    it: the fields it must give (`required`), those it may give with the
    default used otherwise (`optional`), and the fields of which it gives
    exactly one (`run_length`, how long the session runs)."""

    required: tuple[str, ...]
    optional: dict[str, Any]
    run_length: tuple[str, ...]


def describe_session_config() -> SessionConfigDescription:
    """What a `session_config` holds (`SessionConfigDescription`), for a
    client building one."""
    return SessionConfigDescription(tuple(sorted(_REQUIRED_SESSION_CONFIG_FIELDS)),
                                    dict(_OPTIONAL_SESSION_CONFIG_DEFAULTS), RUN_LENGTH_FIELDS)


@dataclass(frozen=True)
class SessionConfig:
    rng_seed: int
    session_dir: str
    #: How many iterations the session runs, whichever way its length was
    #: configured. Everything that needs the length of the run reads this.
    max_iterations: int
    #: The epochs `max_iterations` was resolved from, when the configuration
    #: gave the length in epochs; None when it gave `max_iterations`.
    epochs: int | None = None


class SessionPhase(Enum):
    # PAUSED and INTERRUPTED are never set (a stop is recorded in the run
    # record); kept because the enum is exported. Remove with the next
    # deprecation pass.
    NEW = auto()
    READY = auto()
    RUNNING = auto()
    PAUSED = auto()
    FINISHED = auto()
    INTERRUPTED = auto()


def normalize_session_type(session_type: str) -> str:
    if not isinstance(session_type, str):
        raise TypeError("session_type must be a string")
    normalized = session_type.strip()
    if not normalized:
        raise ValueError("session_type must not be empty")
    return normalized


@dataclass(frozen=True)
class SessionConfigProblem:
    """Why a `session_config` would be refused: its message, the fields it
    is about (none: the mapping itself), and the error building raises."""

    message: str
    fields: tuple[str, ...] = ()
    error_type: type[Exception] = ValueError


def session_config_problems(config: Any) -> list[SessionConfigProblem]:
    """Every reason building a session would refuse `config` as its
    `session_config` (none: it is accepted), in the order
    `normalize_session_config` meets them: a field missing or unknown, then
    each given field's value."""
    if not isinstance(config, Mapping):
        return [SessionConfigProblem("'session_config' must be a mapping", (), TypeError)]
    problems = []
    missing = sorted(_REQUIRED_SESSION_CONFIG_FIELDS - config.keys())
    if missing:
        problems.append(SessionConfigProblem(
            "Missing required session_config fields: " + ", ".join(missing), tuple(missing)))
    unknown = sorted(config.keys() - _SESSION_CONFIG_FIELDS)
    if unknown:
        problems.append(SessionConfigProblem(
            "Unknown session_config fields: " + ", ".join(unknown), tuple(unknown)))

    given = {**_OPTIONAL_SESSION_CONFIG_DEFAULTS, **config}
    if "rng_seed" in given:
        rng_seed = given["rng_seed"]
        if not isinstance(rng_seed, int) or isinstance(rng_seed, bool):
            problems.append(SessionConfigProblem(
                "session_config.rng_seed must be an integer", ("rng_seed",), TypeError))
    try:
        field = run_length_field(given)
    except ValueError as error:
        problems.append(SessionConfigProblem(
            str(error), tuple(name for name in RUN_LENGTH_FIELDS if name in given) or RUN_LENGTH_FIELDS))
    else:
        length = given[field]
        if not isinstance(length, int) or isinstance(length, bool) or length < 0:
            problems.append(SessionConfigProblem(
                f"session_config.{field} must be a non-negative integer", (field,)))
    for name in ("sessions_dir", "components_package", "device"):
        if name in given and (not isinstance(given[name], str) or not given[name]):
            problems.append(SessionConfigProblem(f"session_config.{name} must be a non-empty string", (name,)))
    if not isinstance(given["show_execution_graph"], bool):
        problems.append(SessionConfigProblem(
            "session_config.show_execution_graph must be a boolean", ("show_execution_graph",), TypeError))
    return problems


def normalize_session_config(config: Mapping[str, Any]) -> dict[str, Any]:
    """`config` (a `session_config`) with the defaults of the fields it
    leaves out; raises the first of its `session_config_problems`."""
    problems = session_config_problems(config)
    if problems:
        raise problems[0].error_type(problems[0].message)
    normalized = dict(config)
    for name, default in _OPTIONAL_SESSION_CONFIG_DEFAULTS.items():
        normalized.setdefault(name, default)
    return normalized


#: The device types `session_config.device` may name.
SUPPORTED_DEVICE_TYPES = ("cpu", "cuda")


def device_spelling_problem(spec: str) -> str | None:
    """Why `spec` is not a device a session can name on any machine, or None.

    Depends on nothing about this machine, so a config can be checked before
    it reaches the machine that runs it; `device_problem` adds what does.
    """
    try:
        device = torch.device(spec)
    except (RuntimeError, ValueError):
        return (
            f"session_config.device {spec!r} is not a device; give one of "
            "cpu, cuda or cuda:N"
        )
    if device.type not in SUPPORTED_DEVICE_TYPES:
        return (
            f"session_config.device {spec!r} is a {device.type} device; "
            f"sessions run on {' or '.join(SUPPORTED_DEVICE_TYPES)}"
        )
    return None


def device_problem(spec: str) -> str | None:
    """Why `spec` cannot be this session's device here, or None when it can.

    `spec` is a `session_config.device` string: `cpu`, `cuda`, or `cuda:N`,
    where N counts the devices `CUDA_VISIBLE_DEVICES` leaves visible.
    """
    spelling_problem = device_spelling_problem(spec)
    if spelling_problem is not None:
        return spelling_problem
    device = torch.device(spec)
    if device.type != "cuda":
        return None
    if not torch.cuda.is_available():
        return (
            f"session_config.device is {spec!r}, but CUDA is not available "
            "to this process"
        )
    count = torch.cuda.device_count()
    if device.index is not None and device.index >= count:
        return (
            f"session_config.device is {spec!r}, but only {count} CUDA "
            "device(s) are visible to this process. N in cuda:N counts the "
            "devices CUDA_VISIBLE_DEVICES leaves visible, from 0."
        )
    return None


def resolve_device(spec: str, *, strict: bool) -> torch.device:
    """The device `session_config.device` asks for.

    `strict` -- a session built from a configuration -- raises when it
    cannot be used here. Otherwise -- a session restored from a checkpoint,
    whose stored device may name a GPU this machine lacks -- a device that is
    not a usable CUDA one falls back to CPU with a warning, as checkpoints
    have always loaded; an out-of-range `cuda:N` is kept, as it always was.
    """
    problem = device_problem(spec)
    if problem is None:
        return torch.device(spec)
    if strict:
        raise ValueError(problem)
    try:
        device = torch.device(spec)
    except (RuntimeError, ValueError):
        device = None
    if (
            device is not None
            and device.type == "cuda"
            and torch.cuda.is_available()
    ):
        # Only the ordinal is out of range; a worker pins it and says so.
        return device
    warnings.warn(f"{problem}; running on cpu instead", stacklevel=3)
    return torch.device("cpu")


def run_length_field(settings: Mapping[str, Any]) -> str:
    """The one field of `RUN_LENGTH_FIELDS` that `settings` gives."""
    given = [field for field in RUN_LENGTH_FIELDS if field in settings]
    if len(given) != 1:
        raise ValueError(
            "session_config must give exactly one of "
            + ", ".join(RUN_LENGTH_FIELDS)
            + (f"; it gives {', '.join(given)}" if given else "")
        )
    return given[0]


def replace_run_length(
        settings: Mapping[str, Any],
        field: str,
        value: Any,
) -> dict[str, Any]:
    """`settings` with the run length given as `field`, and only as it."""
    if field not in RUN_LENGTH_FIELDS:
        raise ValueError(
            f"{field!r} is not one of {', '.join(RUN_LENGTH_FIELDS)}"
        )
    replaced = {
        name: setting for name, setting in settings.items()
        if name not in RUN_LENGTH_FIELDS
    }
    replaced[field] = value
    return replaced
