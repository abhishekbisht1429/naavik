from __future__ import annotations

import os
import subprocess
import sys
import time
from collections.abc import Mapping
from copy import deepcopy
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, override

import torch

try:
    from torch.utils.tensorboard import SummaryWriter
except ImportError:                 # optional: naavik[tensorboard]; the resource is refused without it
    SummaryWriter = None

from naavik.components import (
    ExtendableComponent,
    LifecycleHook,
    Resource,
    hook,
    rank_zero_only,
    requires_resource,
    resource,
)
from naavik import events
from naavik.util import format_execution_time
from naavik.components.config_schema import (
    drop_unread_keys,
    parse_component_config,
    positive_every,
)
from naavik.components.json_schema import Description, Minimum
from naavik.components.optional import TENSORBOARD, TENSORBOARD_MISSING, tensorboard_installed

if TYPE_CHECKING:
    from naavik.session import Session, TrainingSession


def reported(session: Session, attribute: str) -> Any:
    """The first non-None `attribute` any hook or resource exposes.

    Duck-typed so the value is found whatever the component is called or
    bound as -- `current_lrs`, `grad_norm`, `last_loss` and
    `completed_steps` come from the optimizer resource, and a hook may
    expose them too.
    """
    for listing in ("get_all_hooks", "get_all_resources"):
        get_all = getattr(session, listing, None)
        if get_all is None:
            continue
        for component in get_all():
            value = getattr(component, attribute, None)
            if value is not None:
                return value
    return None


def open_log_file(path: str, session: Session, owner: str):
    """`path` opened for a hook's printed lines: appended to when the session resumes
    a checkpoint (it continues the run it came from), started clean when
    fresh; its directory is created."""
    mode = "a" if session.iteration > 0 else "w"
    try:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        return open(path, mode)
    except OSError as error:
        raise OSError(f"{owner} cannot open log_file {path!r} for writing: {error}") from error


@dataclass(frozen=True)
class LoggerConfig:
    """The `logger` config (`log_every` comes from the session's defaults
    when the entry leaves it out)."""

    log_every: Annotated[int, Minimum(1), Description(
        "Iterations between two printed lines (deprecated component: use metrics_recorder.call_every).")]
    log_file: Annotated[str | None, Description(
        "File the lines are written to (appended to when a run resumes); stdout when left out.")] = None
    #: Restoring a checkpoint from before this schema: keys the logger never
    #: read are dropped with a warning, so the checkpoint still resumes.
    unknown_keys_dropped_on_restore: ClassVar[bool] = True

    def __post_init__(self) -> None:
        positive_every(self.log_every, "logger.log_every")
        if self.log_file is not None and (not isinstance(self.log_file, str) or not self.log_file):
            raise ValueError(f"logger.log_file must be a file path; got {self.log_file!r}")


@dataclass(frozen=True)
class TimerConfig:
    """The `timer` config."""

    call_every: Annotated[int, Minimum(1), Description(
        "Iterations between two reports of the iteration's and the elapsed duration.")]
    unknown_keys_dropped_on_restore: ClassVar[bool] = True

    def __post_init__(self) -> None:
        positive_every(self.call_every, "timer.call_every")


def _port_problem(port) -> bool:
    return (isinstance(port, bool)
            or not (isinstance(port, int) or (isinstance(port, str) and port.isdigit()))
            or not 0 < int(port) < 65536)


@dataclass(frozen=True)
class TensorboardConfig:
    """The `tensorboard` config: the writer always; with `serve` (default),
    also a TensorBoard server on `host`:`port`, which it then needs."""

    serve: Annotated[bool, Description(
        "Start a TensorBoard server next to the writer; false only creates the writer (view the events with"
        " a TensorBoard you start).")] = True
    host: Annotated[str | None, Description(
        "Host the TensorBoard server listens on; only with serve.")] = None
    port: Annotated[int | str | None, Description(
        "Port the TensorBoard server listens on; only with serve. A second instance needs a port of its "
        "own.")] = None
    logdir: Annotated[str | None, Description(
        "Directory the TensorBoard server reads; only with serve. Default: the session directory.")] = None
    unknown_keys_dropped_on_restore: ClassVar[bool] = True

    #: Keys that only configure the server.
    SERVER_KEYS: ClassVar[tuple[str, ...]] = ("host", "port", "logdir")

    def __post_init__(self) -> None:
        if not isinstance(self.serve, bool):
            raise ValueError(f"serve must be a boolean; got {self.serve!r}")
        given = [key for key in self.SERVER_KEYS if getattr(self, key) is not None]
        if not self.serve:
            if given:
                raise ValueError(
                    "tensorboard starts no server with serve: false, so "
                    f"{', '.join(given)} would have no effect; remove "
                    f"{'it' if len(given) == 1 else 'them'}"
                )
            return
        missing = [key for key in ("host", "port") if getattr(self, key) is None]
        if missing:
            raise ValueError(
                f"tensorboard serves on host:port, so it needs {' and '.join(missing)} "
                "(or serve: false to write events only)"
            )
        if not isinstance(self.host, str) or not self.host:
            raise ValueError(f"tensorboard.host must be a host name or address; got {self.host!r}")
        if _port_problem(self.port):
            raise ValueError(f"tensorboard.port must be a port number (1-65535); got {self.port!r}")
        if self.logdir is not None and (not isinstance(self.logdir, str) or not self.logdir):
            raise ValueError(f"tensorboard.logdir must be a directory path; got {self.logdir!r}")


#: What `logger` (training and analysis) says when a session builds it.
LOGGER_DEPRECATION = (
    "logger is deprecated; use metrics_recorder (call_every instead of "
    "log_every, the same log_file): it prints the same line after each "
    "recorded iteration and records the values as session.metrics events"
)


@rank_zero_only
@hook("logger", deprecated=LOGGER_DEPRECATION)
class Logger(LifecycleHook, ExtendableComponent):
    """Deprecated: `metrics_recorder` replaces it (`LOGGER_DEPRECATION`)."""

    config_schema = LoggerConfig

    def __init__(self, config: dict):
        settings = parse_component_config(type(self), config)
        self._config = config
        self.call_every = settings.log_every
        # The configured path (None: stdout), and the stream written to,
        # which is stdout whenever no file is open.
        self._log_path = settings.log_file
        self._log_file = sys.stdout

    def pre_session(self, session: Session) -> Any:
        if self._log_path is None:
            return
        self._log_file = open_log_file(self._log_path, session, "Logger")

    def post_session(self, session) -> None:
        log_file, self._log_file = self._log_file, sys.stdout
        if log_file is not sys.stdout:
            log_file.close()

    def print(self, *args, **kwargs):
        print(*args, **kwargs, file=self._log_file)

    def pre_iteration_callback(self, session: Session) -> None:
        line = (
            f"Iteration {session.iteration}/"
            f"{session.session_config.max_iterations}"
        )
        lrs = self._reported(session, "current_lrs")
        if lrs is not None:
            line += " | lr: " + ", ".join(f"{lr:.3e}" for lr in lrs)
        grad_norm = self._reported(session, "grad_norm")
        if grad_norm is not None:
            line += f" | grad_norm: {grad_norm:.3e}"
        loss = self._reported(session, "last_loss")
        if loss is not None:
            line += f" | loss: {loss:.4e}"
        self.print(line)

    @staticmethod
    def _reported(session: Session, attribute: str) -> Any:
        return reported(session, attribute)

    def post_iteration_callback(self, session: Session) -> None:
        pass

    def __getstate__(self) -> Any:
        return {"config": self._config}

    def __setstate__(self, state: Any) -> None:
        # An unpickled session (a single-file checkpoint) may hold keys the
        # logger once ignored.
        self.__init__(drop_unread_keys(type(self), "logger", state["config"]))

    def apply_extension_config(
            self,
            config: Mapping,
            changed_paths: frozenset[tuple[str, ...]],
    ) -> None:
        unsupported = changed_paths - {("log_every",)}
        if unsupported:
            names = ", ".join(".".join(path) for path in sorted(unsupported))
            raise ValueError(
                "Logger session extension does not allow changes to: " + names
            )
        settings = parse_component_config(type(self), config)
        self._config = deepcopy(dict(config))
        self.call_every = settings.log_every


@rank_zero_only
@resource("tensorboard")
class Tensorboard(Resource):
    """Exposes a TensorBoard `SummaryWriter`; starts a TensorBoard server
    unless `serve: false`."""

    config_schema = TensorboardConfig
    optional_distributions = (TENSORBOARD,)

    def __init__(self, config: dict):
        parse_component_config(type(self), config)
        if not tensorboard_installed():
            raise ImportError(f"the tensorboard resource writes TensorBoard files, and {TENSORBOARD_MISSING}")
        self._config = config
        self._tb_process: subprocess.Popen | None = None
        self._tb_summary_writer = None

    @property
    def summary_writer(self):
        return self._tb_summary_writer

    def setup(self, session: Session):
        serve = self._config.get("serve", True)
        if serve:
            logdir = self._config.get(
                "logdir",
                session.session_config.session_dir,
            )
            tensorboard_args = [
                "tensorboard",
                "--logdir", logdir,
                "--host", self._config["host"],
                "--port", str(self._config["port"]),
            ]
            print("Tensorboard Arguments: ", " ".join(tensorboard_args))
            self._tb_process = subprocess.Popen(tensorboard_args)
        # Named per instance, so two writers do not merge their scalars into
        # one event directory. The port cannot be shared and is not defaulted:
        # a second serving instance must be given one of its own.
        writer_dir = f"{type(self).__name__}_tensorboard"
        if self.instance_suffix is not None:
            writer_dir = f"{writer_dir}_{self.instance_suffix}"
        self._tb_summary_writer = SummaryWriter(
            log_dir=os.path.join(
                session.session_config.session_dir,
                writer_dir,
            )
        )
        if serve:
            time.sleep(3)
            if self._tb_process.poll() is not None:
                print("Failed to start tensorboard process...")
                raise RuntimeError("Failed to start tensorboard process...")

    def teardown(self, session):
        print("releasing resources...")
        self._release_partial_setup()
        print("resources released...")

    def rollback_setup(self, session: Session) -> None:
        self._release_partial_setup()

    def _release_partial_setup(self) -> None:
        try:
            if self._tb_summary_writer is not None:
                self._tb_summary_writer.close()
        finally:
            self._tb_summary_writer = None

            process = self._tb_process
            self._tb_process = None
            if process is not None and process.poll() is None:
                _stop_process(process)


#: How long a TensorBoard server is given to exit after SIGTERM before it is
#: killed.
TENSORBOARD_STOP_TIMEOUT = 5.0


def _stop_process(process) -> None:
    """Terminate `process` and reap it (no zombie is left), killing it if it
    does not exit within `TENSORBOARD_STOP_TIMEOUT`."""
    process.terminate()
    try:
        process.wait(timeout=TENSORBOARD_STOP_TIMEOUT)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


# -- tensorboard_summaries ------------------------------------------------------


@dataclass
class TensorboardSummariesConfig:
    """What is written, by kind of summary.

    `scalars` maps a TensorBoard tag to the iteration_context key whose
    value is written under it. `optimizer` adds the optimizer's learning
    rates (one tag per group), gradient norm, loss and completed steps.
    """

    call_every: Annotated[int, Minimum(1), Description(
        "Write on the first iteration, every call_every-th, and the last.")] = 1
    scalars: Annotated[dict[str, str], Description(
        "What to write as scalars, as {TensorBoard tag: iteration_context key}; a mapping value writes one "
        "tag per entry, <tag>/<name>.")] = field(default_factory=dict)
    optimizer: Annotated[bool, Description(
        "Also write the optimizer's learning rate per group, gradient norm, last loss and completed steps.")] = False

    def __post_init__(self):
        if (
                isinstance(self.call_every, bool)
                or not isinstance(self.call_every, int)
                or self.call_every <= 0
        ):
            raise ValueError(
                f"call_every must be a positive integer; got {self.call_every!r}"
            )
        if not isinstance(self.scalars, Mapping):
            raise ValueError(
                "scalars must be a mapping of TensorBoard tag to "
                f"iteration_context key; got {self.scalars!r}"
            )
        for tag, key in self.scalars.items():
            for name, value in (("tag", tag), ("key", key)):
                if not isinstance(value, str) or not value:
                    raise ValueError(
                        f"scalars maps non-empty tags to non-empty keys; got "
                        f"{name} {value!r}"
                    )
        self.scalars = dict(self.scalars)
        if not isinstance(self.optimizer, bool):
            raise ValueError(
                f"optimizer must be true or false; got {self.optimizer!r}"
            )
        if not self.scalars and not self.optimizer:
            raise ValueError(
                "tensorboard_summaries writes nothing: give scalars, or set "
                "optimizer: true"
            )


def _scalars(tag: str, value: Any, what: str = "tensorboard_summaries scalar"
             ) -> list[tuple[str, float]]:
    """`value` as (tag, number) pairs: a number or one-element tensor under
    `tag`, a mapping as one tag per entry (`tag/name`). `what` names the
    value in errors."""
    if isinstance(value, Mapping):
        pairs = []
        for name, item in value.items():
            pairs.extend(_scalars(f"{tag}/{name}", item, what))
        return pairs
    if isinstance(value, torch.Tensor):
        if value.numel() != 1:
            raise TypeError(
                f"{what} {tag!r} is a tensor of shape "
                f"{tuple(value.shape)}; a scalar needs one element"
            )
        return [(tag, float(value.detach()))]
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return [(tag, float(value))]
    raise TypeError(
        f"{what} {tag!r} is a {type(value).__name__}, "
        "not a number, a one-element tensor or a mapping of them"
    )


@rank_zero_only
@requires_resource("tensorboard")
@hook("tensorboard_summaries")
class TensorboardSummaries(LifecycleHook):
    """Write summaries of the run to the `tensorboard` resource's writer.

    Every `call_every` iterations, after the iteration's steps, each value
    `scalars` names is written at `session.iteration`. The values are read
    from the iteration context like any step's inputs, so a key no step
    writes is an error when the session is built. With `optimizer: true`,
    the optimizer's learning rates, gradient norm, loss and completed steps
    are written too (`optimizer/...`). Written on rank 0 only.
    """

    config_schema = TensorboardSummariesConfig

    def __init__(self, config: Mapping | None = None) -> None:
        super().__init__(config)
        self.call_every = self._cfg.call_every

    @override
    def context_reads(self) -> dict[str, str]:
        # Keys need not be identifiers, so values arrive by key.
        return {key: key for key in dict.fromkeys(self._cfg.scalars.values())}

    def pre_session(self, session: Session) -> None:
        pass

    def post_session(self, session: Session) -> None:
        writer = self.get_dependency("tensorboard").summary_writer
        if writer is not None:
            writer.flush()

    def pre_iteration_callback(self, session: Session) -> None:
        return None

    def post_iteration_callback(self, session: Session, /, *args: Any, **reads: Any) -> None:
        writer = self.get_dependency("tensorboard").summary_writer
        if writer is None:
            raise RuntimeError(
                "tensorboard_summaries has no writer: the tensorboard resource "
                "is not set up"
            )
        step = session.iteration
        for tag, key in self._cfg.scalars.items():
            for name, value in _scalars(tag, reads[key]):
                writer.add_scalar(name, value, step)
        if self._cfg.optimizer:
            for name, value in self._optimizer_scalars(session):
                writer.add_scalar(name, value, step)

    @staticmethod
    def _optimizer_scalars(session: Session) -> list[tuple[str, float]]:
        values = []
        lrs = reported(session, "current_lrs")
        for index, lr in enumerate(lrs or ()):
            values.append((f"optimizer/lr/group_{index}", float(lr)))
        for attribute in ("grad_norm", "last_loss", "completed_steps"):
            value = reported(session, attribute)
            if value is not None:
                values.append((f"optimizer/{attribute}", float(value)))
        return values


@events.event_type("session.metrics")
@dataclass(frozen=True)
class SessionMetrics:
    """A recorded iteration's values (`metrics_recorder`): the optimizer's
    (None: no optimizer reports one) and the configured `values`."""
    iteration: int
    max_iterations: int | None = None
    lrs: tuple | None = None
    grad_norm: float | None = None
    loss: float | None = None
    #: The optimizer's completed steps (None: not reported; events written before it was recorded).
    completed_steps: int | None = None
    #: Each configured value (mappings flattened to `name/key`).
    values: dict = field(default_factory=dict)


@dataclass(frozen=True)
class MetricsRecorderConfig:
    """The `metrics_recorder` config.

    `values` maps a name to the iteration_context key whose value is
    recorded under it (a number, a one-element tensor, or a mapping of
    them). `optimizer` records the optimizer's learning rates, gradient
    norm and loss when one reports them.
    """

    call_every: Annotated[int, Minimum(1), Description(
        "Record on the first iteration, every call_every-th, and the last.")] = 10
    values: Annotated[dict[str, str], Description(
        "What to record, as {name: iteration_context key}; each value is a number, a one-element tensor, or"
        " a mapping of them.")] = field(default_factory=dict)
    optimizer: Annotated[bool, Description(
        "Also record the optimizer's learning rates, gradient norm and loss, when it reports them.")] = True
    log_file: Annotated[str | None, Description(
        "File the printed lines are written to (appended to when a run resumes); stdout when left out.")] = None

    def __post_init__(self) -> None:
        positive_every(self.call_every, "metrics_recorder.call_every")
        if not isinstance(self.values, Mapping):
            raise ValueError("metrics_recorder.values must be a mapping of name to "
                             f"iteration_context key; got {self.values!r}")
        for name, key in self.values.items():
            for kind, text in (("name", name), ("key", key)):
                if not isinstance(text, str) or not text:
                    raise ValueError("metrics_recorder.values maps non-empty names to "
                                     f"non-empty keys; got {kind} {text!r}")
        object.__setattr__(self, "values", dict(self.values))
        if not isinstance(self.optimizer, bool):
            raise ValueError(f"metrics_recorder.optimizer must be true or false; "
                             f"got {self.optimizer!r}")
        if self.log_file is not None and (not isinstance(self.log_file, str) or not self.log_file):
            raise ValueError(f"metrics_recorder.log_file must be a file path; got {self.log_file!r}")


def metrics_line(prefix: str, metrics: SessionMetrics) -> str:
    """`prefix i/max | lr: ... | grad_norm: ... | loss: ... | name: value`,
    leaving out what was not recorded (the Logger's line, plus `values`)."""
    line = f"{prefix} {metrics.iteration}/{metrics.max_iterations}"
    if metrics.lrs is not None:
        line += " | lr: " + ", ".join(f"{lr:.3e}" for lr in metrics.lrs)
    if metrics.grad_norm is not None:
        line += f" | grad_norm: {metrics.grad_norm:.3e}"
    if metrics.loss is not None:
        line += f" | loss: {metrics.loss:.4e}"
    for name, value in metrics.values.items():
        line += f" | {name}: {value:.4e}"
    return line


def _number(value: Any) -> float | None:
    return None if value is None else float(value)


@rank_zero_only
@requires_resource("event_emitter")
@hook("metrics_recorder")
class MetricsRecorder(LifecycleHook, ExtendableComponent):
    """Records the training's values every `call_every` iterations, after
    the iteration's steps: as a `session.metrics` event (through the
    `event_emitter`), and as a printed line to stdout or `log_file`.

    The values are the optimizer's (with `optimizer: true`, the default)
    and the iteration_context keys `values` names, read like any step's
    inputs, so a key no step writes is an error when the session is built.
    Rank 0 only. Extending a run may change `call_every`.
    """

    config_schema = MetricsRecorderConfig
    #: How the printed line starts.
    line_prefix = "Iteration"

    def __init__(self, config: Mapping | None = None) -> None:
        super().__init__(config)
        self.call_every = self._cfg.call_every
        self._log_file = sys.stdout

    @override
    def context_reads(self) -> dict[str, str]:
        # Keys need not be identifiers, so values arrive by key.
        return {key: key for key in dict.fromkeys(self._cfg.values.values())}

    def pre_session(self, session: Session) -> None:
        if self._cfg.log_file is not None:
            self._log_file = open_log_file(self._cfg.log_file, session, "metrics_recorder")

    def post_session(self, session: Session) -> None:
        log_file, self._log_file = self._log_file, sys.stdout
        if log_file is not sys.stdout:
            log_file.close()

    def pre_iteration_callback(self, session: Session) -> None:
        return None

    def post_iteration_callback(self, session: Session, /, *args: Any, **reads: Any) -> None:
        metrics = self.metrics(session, reads)
        print(metrics_line(self.line_prefix, metrics), file=self._log_file, flush=True)
        self.get_dependency("event_emitter").emit(metrics)

    def apply_extension_config(
            self,
            config: Mapping,
            changed_paths: frozenset[tuple[str, ...]],
    ) -> None:
        unsupported = changed_paths - {("call_every",)}
        if unsupported:
            names = ", ".join(".".join(path) for path in sorted(unsupported))
            raise ValueError("metrics_recorder session extension does not allow changes to: "
                             + names)
        self._parse_config_schema(config)
        self.call_every = self._cfg.call_every

    def metrics(self, session: Session, reads: Mapping[str, Any]) -> SessionMetrics:
        """This iteration's values, as recorded."""
        values: dict[str, float] = {}
        for name, key in self._cfg.values.items():
            values.update(_scalars(name, reads[key], "metrics_recorder value"))
        lrs = grad_norm = loss = completed_steps = None
        if self._cfg.optimizer:
            reported_lrs = reported(session, "current_lrs")
            lrs = None if reported_lrs is None else tuple(float(lr) for lr in reported_lrs)
            grad_norm = _number(reported(session, "grad_norm"))
            loss = _number(reported(session, "last_loss"))
            steps = reported(session, "completed_steps")
            completed_steps = None if steps is None else int(steps)
        return SessionMetrics(iteration=session.iteration,
                              max_iterations=session.session_config.max_iterations,
                              lrs=lrs, grad_norm=grad_norm, loss=loss, completed_steps=completed_steps,
                              values=values)


@rank_zero_only
@hook("timer", session_type="training")
class Timer(LifecycleHook):
    """Reports iteration and elapsed durations every `call_every`
    iterations."""

    config_schema = TimerConfig

    def __init__(self, config) -> None:
        self.call_every = parse_component_config(type(self), config).call_every
        self._session_start = None
        self._iter_start = None

    def pre_session(self, session: TrainingSession):
        self._session_start = time.time_ns()

    def post_session(self, session: Session):
        pass

    def pre_iteration_callback(self, session: Session) -> None:
        self._iter_start = time.time_ns()

    def post_iteration_callback(self, session: Session) -> None:
        iter_end = time.time_ns()
        iter_duration = iter_end - self._iter_start
        elapsed_time = iter_end - self._session_start
        print(
            f"Time taken for the iteration {session.iteration}: "
            f"{format_execution_time(iter_duration)}"
        )
        print(f"Elapsed time: {format_execution_time(elapsed_time)}")
        print()
