import collections
import contextlib
import signal
import threading
import time
from collections.abc import Mapping, Sequence
from copy import deepcopy

from naavik.components.builtin import Checkpointer
from naavik.config_files import ConfigSource, write_config_sources
from naavik.components.config import (
    component_entry,
    find_component_entry,
    with_component_entry,
)
from naavik.engine.config import Configurator
from naavik.engine.session_events import SessionEventWriters, mission_attempt, worker_event_data
from naavik.engine.supervision import (
    join_or_terminate,
    monitor_processes,
    process_ready_waitables,
)
from naavik.engine.topology import (
    HostedRendezvous,
    host_rendezvous,
    resolve_launch_topology,
)
from naavik.engine.worker import SessionProcessWrapper
from naavik.engine.worker import (
    _STOP_SYNC_GRACE_PERIOD,
    _STOP_SYNC_POLL_INTERVAL,
)
from naavik.session import (
    TRAINING_SESSION_TYPE,
    Session,
    TrainingSession,
    normalize_session_type,
    session_class_for_type,
)
from naavik.runs.recorder import RunRecorder
from naavik.runs.registry import LaunchWorker
from naavik.util import context_entry, context_exit, requires_context


class TrainingEngine:
    def __init__(self, configurator: Configurator):
        self._configurator = configurator
        self._timeout_on_interrupt = configurator.process_timeout_on_join
        self._stop_sync_grace_period = getattr(
            configurator,
            "stop_sync_grace_period",
            _STOP_SYNC_GRACE_PERIOD,
        )
        self._stop_sync_poll_interval = getattr(
            configurator,
            "stop_sync_poll_interval",
            _STOP_SYNC_POLL_INTERVAL,
        )
        self._session_process_wrappers: list[SessionProcessWrapper] = []
        # One per multi-process launch, held until its workers have joined.
        self._rendezvous: list[HostedRendezvous] = []
        # The run registry's record of this launch (see naavik.runs),
        # and the sessions it records: (session, config sources).
        self._recorder = RunRecorder()
        self._recorded_sessions: list[tuple] = []
        # Each session's event writer (naavik.events), and the sessions it
        # covers: (session, its rank wrappers).
        self._session_event_writers = SessionEventWriters()
        self._logged_sessions: list[tuple] = []

    @property
    def session_dirs(self) -> list[str]:
        """The directory of each session registered so far (built from a
        config, or restored from a checkpoint)."""
        return [str(session.session_config.session_dir)
                for session, _ in self._recorded_sessions]

    @property
    def run_id(self) -> str | None:
        """This launch's id in the run registry (None when not recorded)."""
        return self._recorder.run_id

    @property
    def _topology_overrides(self):
        return getattr(self._configurator, "topology_overrides", None)

    def _wrapper_kwargs(self, topology) -> dict:
        kwargs = {
            "heartbeat_timeout": self._configurator.heartbeat_timeout,
            "stop_sync_grace_period": self._stop_sync_grace_period,
            "stop_sync_poll_interval": self._stop_sync_poll_interval,
        }
        # A single-process session has no topology to convey.
        if topology is not None:
            kwargs["launch_topology"] = topology
        return kwargs

    def load_session(
            self,
            checkpoint_path: str,
            session_update_params: dict | None = None,
    ):
        session = Checkpointer.load_checkpoint(checkpoint_path)

        if session_update_params is not None:
            if not isinstance(session, TrainingSession):
                raise TypeError(
                    "Session extension updates require a TrainingSession"
                )
            if "overrides" in session_update_params:
                session.apply_extension_overrides(
                    session_update_params["overrides"]
                )
            elif "max_iterations" in session_update_params:
                session.apply_extension_overrides((
                    "session_config.max_iterations="
                    f"{session_update_params['max_iterations']}",
                ))
            else:
                raise ValueError(
                    "Unsupported session extension update parameters"
                )

        # The checkpoint's own topology describes the machine that wrote it,
        # so this launch decides how many processes to run and where they
        # meet, not the stored configuration.
        topology = resolve_launch_topology(
            session._components.get_resource("ddp").config
            if session._components.has_resource("ddp")
            else None,
            overrides=self._topology_overrides,
            from_checkpoint=True,
        )
        world_size = 1 if topology is None else topology.world_size
        self._check_rank_component_plan(session, world_size)
        hosted = None
        if topology is not None:
            hosted = host_rendezvous(topology)
            topology = hosted.topology

        try:
            wrappers = [
                SessionProcessWrapper(
                    session=session,
                    rank=rank,
                    **self._wrapper_kwargs(topology),
                )
                for rank in range(world_size)
            ]
        except BaseException:
            if hosted is not None:
                hosted.close()
            raise
        if hosted is not None:
            self._rendezvous.append(hosted)
        self._session_process_wrappers = wrappers
        self._recorded_sessions.append((session, None))
        self._logged_sessions.append((session, wrappers))

    @staticmethod
    def _check_rank_component_plan(session, world_size: int) -> None:
        """Settle what the secondary ranks will build, before any of them run.

        The workers resolve this for themselves, but by then rank 0 is on its
        way into `init_process_group`: a name that does not resolve would
        abort one worker while the others wait out the join timeout. Doing it
        here turns that into a launch-time error, and surfaces the
        rank-zero-only warnings and errors where they can still be acted on.
        """
        if not session._components.has_resource("ddp"):
            return
        ddp_resource = session._components.get_resource("ddp")

        if world_size <= 1:
            # There is no rank to prune for, so no plan to settle. The names
            # are still resolved: a typo here is dormant until the same
            # configuration is run on more than one rank, and it should not
            # take that launch to find it. The collective diagnostics stay
            # off, because with one rank there is nobody left waiting.
            for names, source in (
                    (ddp_resource.rank_zero_components,
                     "ddp.rank_zero_components"),
                    (ddp_resource.parallel_components,
                     "ddp.parallel_components"),
            ):
                session.validate_component_names(names, source=source)
            if not ddp_resource.declares_parallel_components:
                # Likewise a rank-zero-only prerequisite of a component that
                # runs on every rank: harmless on one rank, an error on two.
                session._components.check_rank_zero_dependants(
                    rank_zero_components=ddp_resource.rank_zero_components,
                )
            return

        session.rank_parallel_names(
            parallel_components=(
                ddp_resource.parallel_components
                if ddp_resource.declares_parallel_components
                else None
            ),
            rank_zero_components=ddp_resource.rank_zero_components,
        )

    def register_session(
            self,
            config: dict,
            *,
            session_type: str = TRAINING_SESSION_TYPE,
            session_kwargs: Mapping | None = None,
            config_sources: Sequence[ConfigSource] | None = None,
    ) -> None:
        """`config_sources`, when given, are written to the run directory
        as `config_sources.yaml`: the files the config was built from."""
        if not isinstance(config, collections.abc.Mapping):
            raise TypeError(
                f"config must be a mapping, got {type(config).__name__}"
            )
        if session_kwargs is None:
            session_kwargs = {}
        if not isinstance(session_kwargs, Mapping):
            raise TypeError("session_kwargs must be a mapping")

        normalized_type = normalize_session_type(session_type)
        session_class = session_class_for_type(normalized_type)

        # `ddp` may be listed at the top level or under `resources`; an
        # empty value lists it with no settings.
        ddp_config = component_entry(config, "ddp")
        if ddp_config is None and find_component_entry(config, "ddp"):
            ddp_config = {}
        if ddp_config is not None and not isinstance(ddp_config, Mapping):
            raise ValueError("DDP configuration must contain ddp.world_size")

        topology = resolve_launch_topology(
            ddp_config,
            overrides=self._topology_overrides,
            from_checkpoint=False,
        )
        world_size = 1 if topology is None else topology.world_size
        hosted = None
        if topology is not None:
            hosted = host_rendezvous(topology)
            topology = hosted.topology
            # Keep the parent's session agreeing with the workers when the
            # launch resolved a different topology than the file states.
            config = with_component_entry(config, "ddp", {
                **dict(ddp_config or {}),
                **topology.config_overlay(),
            })

        try:
            sessions = [
                session_class(
                    deepcopy(dict(config)),
                    **deepcopy(dict(session_kwargs)),
                )
                for _ in range(world_size)
            ]
            for session in sessions:
                session.check_role_bindings()
            self._check_rank_component_plan(sessions[0], world_size)

            wrappers = [
                SessionProcessWrapper(
                    session=session,
                    rank=rank,
                    **self._wrapper_kwargs(topology),
                )
                for rank, session in enumerate(sessions)
            ]
        except BaseException:
            if hosted is not None:
                hosted.close()
            raise
        if hosted is not None:
            self._rendezvous.append(hosted)
        self._session_process_wrappers.extend(wrappers)
        self._recorded_sessions.append((sessions[0], config_sources))
        self._logged_sessions.append((sessions[0], wrappers))
        if config_sources:
            write_config_sources(sessions[0].session_config.session_dir, config_sources)

    @staticmethod
    def _split_session_definition(
            definition: Mapping,
    ) -> tuple[dict, str, dict]:
        if not isinstance(definition, Mapping):
            raise TypeError("Each sessions entry must be a mapping")

        session_type = normalize_session_type(
            definition.get("session_type", TRAINING_SESSION_TYPE),
        )
        session_kwargs = definition.get("session_kwargs", {})
        if not isinstance(session_kwargs, Mapping):
            raise TypeError("'session_kwargs' must be a mapping")

        config = {
            key: deepcopy(value)
            for key, value in definition.items()
            if key not in {"session_type", "session_kwargs"}
        }
        return config, session_type, deepcopy(dict(session_kwargs))

    @requires_context
    def start_session(self) -> None:
        started: list[SessionProcessWrapper] = []

        try:
            for wrapper in self._session_process_wrappers:
                wrapper.start()
                started.append(wrapper)
        except BaseException:
            for wrapper in started:
                wrapper.request_stop()
            self._join_or_terminate(started, timeout=self._timeout_on_interrupt)
            raise

    def request_stop_all(self) -> None:
        self._session_event_writers.stopping("requested")
        for wrapper in self._session_process_wrappers:
            if wrapper.started:
                wrapper.request_stop()

    def _join_or_terminate(
            self,
            wrappers: list[SessionProcessWrapper] | None = None,
            timeout: float = 5.0,
    ) -> None:
        # A worker that was never started has nothing to join, and trying
        # would raise over whatever error brought us here.
        selected = [
            wrapper
            for wrapper in (
                self._session_process_wrappers if wrappers is None else wrappers
            )
            if wrapper.started
        ]
        join_or_terminate(selected, timeout, on_worker_events=self._worker_events)

    def _stop_survivors(self, grace: float = 2.0) -> None:
        """Terminate every started worker still alive, then kill what is left
        after `grace` seconds; further interrupts wait until it is done."""
        survivors = [wrapper for wrapper in self._session_process_wrappers
                     if wrapper.started and wrapper.process.is_alive()]
        if not survivors:
            return
        with _interrupts_deferred():
            print(f"Interrupted while stopping: terminating {len(survivors)} worker "
                  "process(es) now.", flush=True)
            for wrapper in survivors:
                wrapper.process.terminate()
            deadline = time.monotonic() + grace
            for wrapper in survivors:
                wrapper.process.join(timeout=max(0.0, deadline - time.monotonic()))
            for wrapper in survivors:
                if wrapper.process.is_alive():
                    print(f"Killing rank={wrapper.rank}, pid={wrapper.process.pid}.",
                          flush=True)
                    wrapper.process.kill()
                    wrapper.process.join(timeout=grace)

    def _close_resources(self) -> None:
        for wrapper in self._session_process_wrappers:
            process = wrapper.process
            if wrapper.started and not process.is_alive():
                process.close()
        # Only after every worker has joined: a worker still in its process
        # group may yet need the store.
        self._release_rendezvous()

    def _release_rendezvous(self) -> None:
        for hosted in self._rendezvous:
            hosted.close()
        self._rendezvous = []

    @context_entry
    def __enter__(self):
        # Recorded before anything is built, so a launch that fails while
        # building has a record too.
        self._recorder = RunRecorder.start(self._configurator)
        try:
            self._register_configured_sessions()
        except BaseException as error:
            # `__exit__` never runs when entry fails, so undo it here: ports
            # held for sessions registered before the failure would
            # otherwise stay bound.
            self._release_rendezvous()
            self._session_process_wrappers = []
            self._recorder.finished(_run_status(error), _describe(error))
            raise
        self._recorder.sessions(self._recorded_sessions)
        self._session_event_writers.open(self._logged_sessions, run_id=self._recorder.run_id,
                                attempt=mission_attempt())
        return self

    def _register_configured_sessions(self) -> None:
        if self._configurator.mode == "new":
            sources = self._configured_sources()
            # Declared data that asks for a download, once and under a
            # lease, before any session is built (`naavik.data`).
            from naavik.data.direct import ensure_downloads

            ensure_downloads([self._split_session_definition(definition)[:2]
                              for definition in self._configurator.session_configs])
            for index, definition in enumerate(self._configurator.session_configs):
                config, session_type, session_kwargs = (
                    self._split_session_definition(definition)
                )
                self.register_session(
                    config,
                    session_type=session_type,
                    session_kwargs=session_kwargs,
                    config_sources=None if sources is None else sources[index],
                )
        elif self._configurator.mode == "extend":
            overrides = getattr(
                self._configurator,
                "extension_overrides",
                None,
            )
            if overrides:
                update_params = {"overrides": overrides}
            elif hasattr(self._configurator, "extension_overrides"):
                # Only launch-topology overrides were given, and those are
                # applied when the workers are built, not by extending the
                # session configuration.
                update_params = None
            else:
                update_params = {
                    "max_iterations": self._configurator.new_max_iters,
                }
            self.load_session(
                checkpoint_path=self._configurator.checkpoint_path,
                session_update_params=update_params,
            )
        elif self._configurator.mode == "resume":
            self.load_session(self._configurator.checkpoint_path)
        else:
            raise RuntimeError("Invalid operation!")

    def _configured_sources(self):
        """The configurator's per-session config files, when it knows them
        (a configurator of your own need not)."""
        try:
            return getattr(self._configurator, "config_sources", None)
        except KeyError:
            return None

    def _process_ready_waitables(self, waitables, ready_waitables):
        return process_ready_waitables(waitables, ready_waitables,
                                       on_worker_events=self._worker_events)

    def _worker_events(self, wrapper, message) -> None:
        """A worker's events: its device into the launch's events, the rest into
        its session's events (the engine writes both)."""
        for data in worker_event_data(message):
            if isinstance(data, LaunchWorker):
                self._recorder.worker(data)
            else:
                self._session_event_writers.forward(wrapper, data)

    def _monitor_processes(self) -> bool:
        return monitor_processes(
            self._session_process_wrappers,
            process_ready=self._process_ready_waitables,
            request_stop_all=self.request_stop_all,
            shutdown=self._join_or_terminate,
            process_timeout_on_join=(
                self._configurator.process_timeout_on_join
            ),
            on_progress=self._session_event_writers.progress,
            on_stopping=self._session_event_writers.stopping,
            on_worker_events=self._worker_events,
        )

    def _join_started_processes(self) -> None:
        for wrapper in self._session_process_wrappers:
            if wrapper.started:
                wrapper.join()

    @context_exit
    def __exit__(self, exc_type, exc_val, exc_tb):
        error = exc_val
        interrupted = False
        try:
            if exc_type is not None:
                self.request_stop_all()
                self._join_or_terminate(
                    self._session_process_wrappers,
                    timeout=self._timeout_on_interrupt,
                )
            elif getattr(self._configurator, "debug", False):
                self._join_started_processes()
            else:
                # True when an interrupt stopped the workers early: the
                # launch ends normally, but did not run to its end.
                interrupted = bool(self._monitor_processes())
        except BaseException as raised:
            error = raised
            # A second Ctrl-C (or any error) while the workers were being
            # stopped: stop them now, never leave them running.
            self._stop_survivors()
            raise
        finally:
            self._close_resources()
            status = "interrupted" if interrupted and error is None else _run_status(error)
            self._recorder.finished(status, _describe(error),
                                    workers=self._session_process_wrappers)
            self._session_event_writers.finished(status, _describe(error),
                                        workers=self._session_process_wrappers)
        return False


@contextlib.contextmanager
def _interrupts_deferred():
    """Ignore SIGINT while the block runs (main thread only): stopping the
    workers must not itself be interrupted, and an interrupt then has
    nothing left to stop."""
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    previous = signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        yield
    finally:
        signal.signal(signal.SIGINT, previous)


def _run_status(error: BaseException | None) -> str:
    """How a launch ended, for its run record."""
    if error is None:
        return "ok"
    return "interrupted" if isinstance(error, KeyboardInterrupt) else "failed"


def _describe(error: BaseException | None) -> str | None:
    return None if error is None else f"{type(error).__name__}: {error}"
