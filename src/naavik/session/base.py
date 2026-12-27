import os
import random
import warnings
from abc import abstractmethod
from collections.abc import Iterable, Mapping
from copy import deepcopy
from dataclasses import asdict
from datetime import datetime
from typing import Any, cast, override

import numpy as np
import torch

from naavik.components import (
    Hook,
    Resource,
    Stateful,
    Step,
    describe_execution_graph,
)
from naavik.components.execution_graph import ExecutionGraph
from naavik.session.imports import IMPORTS_STATE_KEY, stored_bindings
from naavik.session.components import (
    SessionComponents,
    read_session_config,
)
from naavik.session.config import (
    SessionConfig,
    SessionPhase,
    RUN_LENGTH_FIELDS,
    normalize_session_config,
    unused_run_length,
    unused_run_length_note,
    normalize_session_type,
    resolve_device,
)
from naavik.components.naming import implementation_of
from naavik.session.session_events import SessionEvents, session_event_store
from naavik.session.io import write_session_config
from naavik.session.registry import session_class_for_type
from naavik.session.run_length import resolve_session_config
from naavik.session.state import (
    CHECKPOINT_VERSION,
    capture_rng_state,
    configuration_from_state,
    restore_rng_state,
    rng_restore_enabled,
)
from naavik.session.runtime import (
    clear_iteration_state,
    report_worker_exception,
    run_iteration,
    send_heartbeat as send_worker_heartbeat,
    setup_resources,
    setup_session_hooks,
    teardown_resources,
    teardown_session_hooks,
)
from naavik.util import (
    CaptureInitMeta,
    context_entry,
    context_exit,
    import_all_modules,
    requires_context,
    timestamp_str,
)


class Session(Stateful, metaclass=CaptureInitMeta):
    _registered_session_type: str | None = None
    #: The `session_config` fields a session of this type takes its length
    #: by, of which its configuration gives exactly one. None: it takes no
    #: length and runs one pass (one epoch of its `data_manager`, or one
    #: iteration when it has none); one its configuration still gives is
    #: not used, and said so.
    run_length_fields: tuple[str, ...] = RUN_LENGTH_FIELDS

    def __init__(self, config: dict):
        registered_type = type(self)._registered_session_type
        if registered_type is None:
            raise TypeError(
                f"{type(self).__name__} is not registered with "
                "@register_session_type"
            )
        if not isinstance(config, Mapping):
            raise TypeError("config must be a mapping")
        if "session_config" not in config:
            raise ValueError("config must contain 'session_config'")
        # A value left to the launch (`ask_at_launch`) that no launch gave: nothing is built from it.
        from naavik.session.ask_at_launch import refuse_asked

        refuse_asked(config)

        self._session_type = registered_type
        self._config = deepcopy(dict(config))
        unused = unused_run_length(self._config["session_config"], self.run_length_fields)
        self._session_settings = normalize_session_config(
            self._config["session_config"], run_length=self.run_length_fields,
        )
        if unused:
            warnings.warn(unused_run_length_note(self._session_type, unused), FutureWarning, stacklevel=3)
        self._config["session_config"] = deepcopy(self._session_settings)

        session_dir = os.path.join(
            self._session_settings["sessions_dir"],
            f"session_{datetime.now().strftime('%Y%m%d_%H%M%S')}",
        )

        self._iteration = 0
        self._extension_config_history_pending = False

        rng_seed = self._session_settings["rng_seed"]
        torch.manual_seed(rng_seed)
        random.seed(rng_seed)
        torch.cuda.manual_seed(rng_seed)
        np.random.seed(rng_seed)

        self._session_context: dict[str, Any] = {}

        self._init_transient_infra(restored=False)
        # Read once: a legacy bindings key warns here, not again on registering.
        config_view = read_session_config(
            self._config,
            session_type=self._session_type,
            warn_legacy=True,
        )
        self._components = SessionComponents(
            role_bindings=config_view.role_bindings,
            dependency_bindings=config_view.dependency_bindings,
            session_type=self._session_type,
        )

        self._phase = SessionPhase.NEW
        self._components.register_from_config(
            self._config,
            default_configs=self.default_component_configs_for(config_view.components),
            view=config_view,
        )
        # Resolved once the components exist: a length given in epochs is
        # counted by the data manager, from its dataset and world size.
        self._session_config = resolve_session_config(
            self._session_settings,
            session_dir=session_dir,
            components=self._components,
            run_length=self.run_length_fields,
        )

    @classmethod
    @abstractmethod
    def _default_component_configs(cls) -> Mapping[str, Mapping]:
        raise NotImplementedError

    @classmethod
    def _replaced_defaults(cls) -> Mapping[str, str]:
        """Defaults that replace a deprecated component: the default's name
        -> the deprecated one's. A config still naming the deprecated
        component keeps it and does not get the replacement too."""
        return {}

    @classmethod
    def default_component_configs_for(cls, configured: Iterable[str]) -> dict[str, Mapping]:
        """The default components a config listing the components
        `configured` gets (in any layout: `SessionConfigView.components`);
        see `_replaced_defaults`."""
        listed = {implementation_of(name) for name in configured}
        replaced = cls._replaced_defaults()
        return {name: default for name, default in cls._default_component_configs().items()
                if name not in replaced or replaced[name] not in listed}

    def _get_session_type_state(self) -> dict[str, Any]:
        return {}

    def _restore_session_type_state(self, state: Mapping[str, Any]) -> None:
        pass

    def _restore_and_validate_session_type(
            self,
            state: Mapping[str, Any],
    ) -> None:
        if "session_type" not in state:
            raise ValueError(
                "Checkpoint does not contain the required 'session_type'"
            )
        stored_session_type = normalize_session_type(state["session_type"])
        expected_session_type = type(self)._registered_session_type
        if stored_session_type != expected_session_type:
            raise ValueError(
                f"{type(self).__name__} cannot restore "
                f"{stored_session_type} session-type state"
            )
        self._session_type = stored_session_type
        self._restore_session_type_state(state)

    def _init_transient_infra(self, *, restored: bool):
        self._device = self._check_and_get_device(strict=not restored)
        # The values steps and hooks hand each other this iteration. Not
        # public: every key is declared with @reads/@writes and passed as an
        # argument or returned, so the checks see every exchange.
        self._shared_state: dict[str, Any] = {}
        # Bumped whenever the per-iteration state is cleared, so a component
        # keeping its own per-iteration data knows when it went stale.
        self._iteration_generation = 0
        import_all_modules(self._session_settings["components_package"])

        self._successfully_setup_resource_names = set()
        self._successfully_setup_hook_names = set()

        self._dist_manager_err_conn = None
        self._worker_exception_reported = False
        self._progress_beacon = None
        # The rank's writer under the engine (its worker's, sent to the engine);
        # None when the session runs without the engine. Read by the
        # `event_emitter` resource only: emitting is declared through it.
        self._event_writer = None
        self._session_events = None        # `events`, opened when first used

        # A CUDA stream this process could not apply because it pinned no
        # device. The parent is such a process: it holds the stream so the
        # workers it spawns still get it.
        self._pending_cuda_rng_state = None

    @override
    def get_state(self):
        state = {
            "checkpoint_version": CHECKPOINT_VERSION,
            "session_type": self._session_type,
            "config": deepcopy(self._config),
            "session_config": asdict(self._session_config),
            "iteration": self._iteration,
            "components_state": self._components.get_state(),
            IMPORTS_STATE_KEY: self._components.imports_state(),
            "session_context": deepcopy(self._session_context),
            "init_args": self._init_args,
            "extension_config_history_pending": (
                self._extension_config_history_pending
            ),
        }
        state.update(self._get_session_type_state())
        state.update(capture_rng_state(self._pending_cuda_rng_state))
        return state

    @staticmethod
    def _configuration_from_state(state):
        return configuration_from_state(state)

    @override
    def set_state(self, state):
        self._apply_state(state)

    def _apply_state(self, state, *, on_mismatch="raise"):
        if "components_state" not in state:
            raise ValueError(
                "Checkpoint uses an unsupported component state schema; "
                "expected 'components_state'"
            )
        self._restore_and_validate_session_type(state)
        (
            self._config,
            self._session_settings,
            self._session_config,
        ) = self._configuration_from_state(state)
        self._iteration = state["iteration"]
        self._extension_config_history_pending = state.get(
            "extension_config_history_pending",
            False,
        )

        self._init_transient_infra(restored=True)
        bindings = stored_bindings(state)
        restored_components = SessionComponents(
            role_bindings=bindings.roles,
            dependency_bindings=bindings.dependencies,
            session_type=self._session_type,
            imports=state.get(IMPORTS_STATE_KEY),
        )
        restored_components.set_state(
            state["components_state"],
            on_mismatch=on_mismatch,
        )
        self._components = restored_components

        self._session_context = state["session_context"]
        if rng_restore_enabled():
            self._pending_cuda_rng_state = restore_rng_state(
                state,
                rng_seed=self._session_settings["rng_seed"],
            )

    def _prepare_for_state_restore(self, state) -> None:
        self._init_args = state["init_args"]
        self._restore_and_validate_session_type(state)
        (
            self._config,
            self._session_settings,
            self._session_config,
        ) = self._configuration_from_state(state)
        self._session_context = {}
        self._phase = SessionPhase.NEW
        import_all_modules(self._session_settings["components_package"])

    @override
    def __setstate__(self, state):
        self._prepare_for_state_restore(state)
        self.set_state(state)

    @classmethod
    def from_state(cls, session_state, *, on_mismatch="raise"):
        """Rebuild a session from `get_state()`'s result.

        `on_mismatch` is `SessionComponents.set_state`'s: what to do with a
        component whose saved state this version cannot take.
        """
        if "session_type" not in session_state:
            raise ValueError(
                "Checkpoint does not contain the required 'session_type'"
            )
        session_type = normalize_session_type(session_state["session_type"])
        target_cls = (
            session_class_for_type(session_type)
            if cls is Session
            else cls
        )
        if target_cls._registered_session_type != session_type:
            raise ValueError(
                f"{target_cls.__name__} cannot restore "
                f"{session_type} session-type state"
            )
        obj = target_cls.__new__(target_cls)
        obj._prepare_for_state_restore(session_state)
        obj._apply_state(session_state, on_mismatch=on_mismatch)
        return obj

    @property
    def full_config(self):
        config = deepcopy(self._config)
        config["session_type"] = self._session_type
        session_kwargs = deepcopy(self._init_args.get("kwargs", {}))
        session_kwargs.pop("config", None)
        if session_kwargs:
            config["session_kwargs"] = session_kwargs
        return config

    @property
    def session_type(self) -> str:
        return self._session_type

    @property
    def session_config(self) -> SessionConfig:
        return self._session_config

    @property
    def iteration(self):
        return self._iteration

    @property
    def device(self):
        return self._device

    @property
    def session_context(self):
        return self._session_context

    # --------------------------------------------------------------------

    @property
    def _sorted_hooks(self):
        return self._components.ordered_hooks

    @property
    def _hooks(self):
        return self._components.hooks

    @property
    def _resources(self):
        return self._components.resources

    @property
    def _steps(self):
        return self._components.steps

    @property
    def _sorted_resources(self):
        return self._components.ordered_resources

    @property
    def _sorted_steps(self):
        return self._components.ordered_steps

    @property
    def _stateful_hooks(self):
        return [
            component
            for component in self._sorted_hooks
            if isinstance(component, Stateful)
        ]

    @property
    def _iteration_hooks(self):
        return self._components.iteration_hooks

    @property
    def _session_hooks(self):
        return self._components.session_hooks

    @requires_context
    def _clear_iteration_state(self):
        clear_iteration_state(self)

    @property
    def component_aliases(self) -> dict[str, str]:
        warnings.warn(
            "Session.component_aliases is deprecated; use role_bindings",
            DeprecationWarning,
            stacklevel=2,
        )
        return self.role_bindings

    @property
    def component_bindings(self) -> dict[str, str]:
        warnings.warn(
            "Session.component_bindings is deprecated; use role_bindings",
            DeprecationWarning,
            stacklevel=2,
        )
        return self.role_bindings

    @property
    def role_bindings(self) -> dict[str, str]:
        """The session-wide role bindings (role -> implementation)."""
        return self._components.bindings

    @property
    def imported_components(self) -> dict[str, str]:
        """Each instance `import_components` brought in -> the import that
        brought it (`import_components.<key>`)."""
        return dict(self._components.imported)

    def resolved_component_edges(self) -> dict:
        """Each component's edges (`components.edges.Edge`), resolved as the
        session resolved them: what it requires, wraps and brings along, and
        the writer of each `iteration_context` key it reads. Component name
        -> its edges; an edge's `target` is None when nothing answers it."""
        return self._components.component_edges()

    def resolve_component_name(self, name: str) -> str:
        return self._components.resolve_name(name)

    def _component_dependency_closure(self, names) -> set[str]:
        return self._components.dependency_closure(names)

    def validate_component_names(self, names, *, source: str) -> set[str]:
        """Resolve configured component names against this session."""
        return self._components.validate_component_names(names, source=source)

    def rank_parallel_names(self, **kwargs) -> set[str]:
        """Return the components a secondary DDP rank builds.

        The engine calls this on the parent's session before it spawns
        anything, so a name that does not resolve is reported by the launch
        rather than by a worker the other ranks are already waiting for.
        """
        return self._components.rank_parallel_names(**kwargs)

    def activate_component(self, name: str, config=None) -> str:
        """Activate a registered component and its prerequisites.

        Only valid before the session is set up. This is the supported way to
        add a component that declares dependencies: it resolves bindings and
        constructs each component with its prerequisites visible, which
        registering a hand-built instance cannot do.
        """
        self._raise_if_not_new()
        return self._components.activate_component(name, config)

    def get_all_hooks(self):
        return list(self._components.hooks.values())

    def get_all_resources(self):
        return list(self._components.resources.values())

    def get_all_steps(self):
        return list(self._components.steps.values())

    def describe_execution_graph(self) -> ExecutionGraph:
        """The session's execution graph as data: its components in the
        order they run, and the calls of each phase of a run."""
        return describe_execution_graph(
            resources=self.get_all_resources(),
            hooks=self.get_all_hooks(),
            steps=self.get_all_steps(),
            max_iterations=self.session_config.max_iterations,
            epochs=self.session_config.epochs,
            role_bindings=self._components.role_bindings,
            session_type=self._session_type,
            imported=self._components.imported,
        )

    def execution_graph(self) -> str:
        """The session's execution graph as text (what it prints when it
        starts)."""
        return self.describe_execution_graph().text()

    def print_execution_graph(self, *, file=None) -> None:
        print(self.execution_graph(), file=file)

    def register_resource(self, component: Resource, overwrite=False):
        return self._components.register_resource(component, overwrite=overwrite)

    def register_hook(self, component: Hook, overwrite=False):
        return self._components.register_hook(component, overwrite=overwrite)

    def add_step(self, component: Step, overwrite=False):
        return self._components.add_step(component, overwrite=overwrite)

    def remove_step(self, step_name):
        self._components.remove_step(step_name)

    def unregister_hook(self, hook_name):
        self._components.unregister_hook(hook_name)

    def unregister_resource(self, resource_name):
        self._components.unregister_resource(resource_name)

    def _check_and_get_device(self, *, strict: bool):
        """The device `session_config.device` names; see `resolve_device`.

        `strict` for a session built from a configuration, which must say
        exactly where it runs; not for one restored from a checkpoint.
        """
        return resolve_device(
            self._session_settings.get("device", "cpu"),
            strict=strict,
        )

    def _raise_if_not_new(self):
        if self._phase is not SessionPhase.NEW:
            raise RuntimeError("Session should be in NEW phase!")

    def _raise_if_new(self):
        if self._phase is SessionPhase.NEW:
            raise RuntimeError('Use within "with"!')

    def _raise_if_finished(self):
        if self._phase is SessionPhase.FINISHED:
            raise RuntimeError('Attempting to run a finished session!')

    def set_device(self, device: torch.device):
        self._raise_if_not_new()
        self._device = device

    @requires_context
    def __iter__(self):
        return self

    @requires_context
    def __next__(self):
        self._raise_if_new()
        return run_iteration(self)

    def _setup_resources(self) -> None:
        setup_resources(self)

    def _setup_session_hooks(self) -> None:
        setup_session_hooks(self)

    def _teardown_resources(self, *, after_exception: bool = False) -> None:
        teardown_resources(self, after_exception=after_exception)

    def _teardown_session_hooks(self, *, after_exception: bool = False) -> None:
        teardown_session_hooks(self, after_exception=after_exception)

    def check_role_bindings(self) -> None:
        """Refuse a per-consumer binding for a component this session does
        not hold, and warn about a session-wide binding that reaches a local
        dependency. Runs once, on a session built from configuration;
        entering the session runs it, so call it only to check earlier."""
        self._components.check_role_bindings()

    @context_entry
    def __enter__(self):
        self._raise_if_finished()
        self.check_role_bindings()

        ddp_resource = (
            self._components.get_resource("ddp")
            if self._components.has_resource("ddp")
            else None
        )
        if self._session_settings.get("show_execution_graph", True):
            # print only for rank zero
            if ddp_resource is None or cast(Any, ddp_resource).rank == 0:
                self.print_execution_graph()
        self._successfully_setup_resource_names.clear()
        self._successfully_setup_hook_names.clear()

        try:
            self._setup_resources()
        except Exception:
            print("Failed to setup resources!")
            self._teardown_resources(after_exception=True)
            self._session_context.clear()
            raise

        try:
            self._setup_session_hooks()
        except Exception:
            print("Failed to setup session hooks!")
            self._teardown_session_hooks(after_exception=True)
            self._teardown_resources(after_exception=True)
            self._session_context.clear()
            raise

        # Dump config (only for rank 0)
        if ddp_resource is None or cast(Any, ddp_resource).rank == 0:
            write_session_config(
                self.session_config.session_dir,
                self.full_config,
            )
            if self._extension_config_history_pending:
                write_session_config(
                    self.session_config.session_dir,
                    self.full_config,
                    filename=f"config_extension_{timestamp_str()}.yaml",
                )
                self._extension_config_history_pending = False

        self._phase = SessionPhase.READY
        return self

    @context_exit
    def __exit__(self, exc_type, exc_val, exc_tb):
        try:
            report_worker_exception(self, exc_type, exc_val)
        finally:
            self._teardown_session_hooks()
            self._teardown_resources()
            self._session_context.clear()

        if self._phase is SessionPhase.READY:
            self._phase = SessionPhase.NEW
        elif self._phase is SessionPhase.RUNNING:
            self._phase = SessionPhase.PAUSED

        return False

    def set_dist_manager_err_conn(self, err_conn):
        self._dist_manager_err_conn = err_conn
        self._worker_exception_reported = False

    @property
    def worker_exception_reported(self) -> bool:
        return self._worker_exception_reported

    def set_progress_beacon(self, beacon):
        self._progress_beacon = beacon

    @property
    def events(self) -> SessionEvents:
        """Listening to this session's events (snapshot, read, subscribe):
        every rank's and the engine's. Emitting goes through the `events`
        resource, declared by the component that emits."""
        if self._session_events is None:
            self._session_events = SessionEvents(
                session_event_store(self._session_config.session_dir))
        return self._session_events

    def set_event_writer(self, writer):
        """The engine's writer for this rank (the `event_emitter` resource emits
        through it)."""
        self._event_writer = writer

    def send_heartbeat(self, stage):
        send_worker_heartbeat(self, stage)
