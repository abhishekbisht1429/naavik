from __future__ import annotations

import os
import warnings
from collections.abc import Collection, Iterable, Mapping
from contextlib import ExitStack
from copy import deepcopy
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated, Any, ClassVar, override

import torch
from torch import nn

from naavik.components import (
    ExtendableComponent,
    HookTier,
    LifecycleHook,
    Stateful,
)
from naavik import events
from naavik.components import hook, rank_zero_only, requires_resource
from naavik.components.base import ComponentDependencyError
from naavik.components.config_schema import (
    parse_component_config,
    positive_every,
)
from naavik.session.checkpoint_format import (
    is_checkpoint_directory,
    read_checkpoint,
    read_component_state,
    read_manifest,
    read_session_record,
    write_checkpoint,
)
from naavik.session.components import (
    ComponentNotFoundError,
    SessionComponents,
)
from naavik.session.imports import (
    instance_named_in_manifest,
    stored_bindings,
)
from naavik.session.state import (
    configuration_from_state,
    rng_preserved,
    rng_restore_suppressed,
)
from naavik.util import import_all_modules, timestamp_str
from naavik.components.json_schema import Description, Minimum

if TYPE_CHECKING:
    from naavik.session import Session


@dataclass(frozen=True)
class CheckpointerConfig:
    """The `checkpointer` config (`checkpoint_every` comes from the training
    session's defaults when the entry leaves it out)."""

    checkpoint_every: Annotated[int, Minimum(1), Description(
        "Save a checkpoint on every iteration divisible by this (and on the final iteration).")]
    checkpoints_dir: Annotated[str | None, Description(
        "Directory the checkpoints are written to. Default: checkpoints under the session directory "
        "(checkpoints_<suffix> for a second instance).")] = None
    checkpoint_first: Annotated[bool, Description("Also save on the first iteration.")] = False
    #: Restoring a checkpoint from before this schema: keys the checkpointer
    #: never read are dropped with a warning, so the checkpoint still resumes.
    unknown_keys_dropped_on_restore: ClassVar[bool] = True

    def __post_init__(self) -> None:
        positive_every(self.checkpoint_every, "checkpointer.checkpoint_every")
        if self.checkpoints_dir is not None and (
                not isinstance(self.checkpoints_dir, str) or not self.checkpoints_dir):
            raise ValueError("checkpointer.checkpoints_dir must be a directory path; "
                             f"got {self.checkpoints_dir!r}")
        if not isinstance(self.checkpoint_first, bool):
            raise TypeError("checkpointer.checkpoint_first must be a boolean; "
                            f"got {self.checkpoint_first!r}")


@events.event_type("checkpoint.saved")
@dataclass(frozen=True)
class CheckpointSaved:
    """The `checkpointer` saved the session (`Checkpointer.load_checkpoint(path)`
    reads it back)."""

    path: str
    #: The session's iteration when it was saved.
    iteration: int


@rank_zero_only
@requires_resource("event_emitter")
@hook("checkpointer", tier=HookTier.OUTERMOST)    # saves after every other hook
class Checkpointer(LifecycleHook, Stateful, ExtendableComponent):
    """Saves complete session checkpoints every `checkpoint_every`
    iterations and records each as a `checkpoint.saved` event."""

    config_schema = CheckpointerConfig

    def __init__(self, config: dict):
        settings = parse_component_config(type(self), config)
        self._config = config
        self._checkpoints_dir = None
        self.call_every = settings.checkpoint_every

    @override
    def pre_session(self, session: Session) -> Any:
        if "checkpoints_dir" in self._config:
            self._checkpoints_dir = self._config["checkpoints_dir"]
        else:
            # Two checkpointers writing timestamped files into one directory
            # would interleave their runs, so an instance that has siblings
            # gets its own. The sole checkpointer keeps the plain name.
            directory = "checkpoints"
            if self.instance_suffix is not None:
                directory = f"checkpoints_{self.instance_suffix}"
            self._checkpoints_dir = os.path.join(
                session.session_config.session_dir,
                directory,
            )
        os.makedirs(self._checkpoints_dir, exist_ok=True)

    @override
    def post_session(self, session):
        pass

    @override
    def pre_iteration_callback(self, session: Session) -> None:
        pass

    @override
    def post_iteration_callback(self, session: Session) -> None:
        if (
                session.iteration == 1
                and session.session_config.max_iterations > 1
                and not self._config.get("checkpoint_first", False)
        ):
            return

        print("Creating checkpoint...")
        path = self.save_checkpoint(
            session,
            os.path.join(self._checkpoints_dir, timestamp_str()),
        )
        # In a session the emitter is always there (it is required); a
        # checkpointer built directly or unpickled on its own has no session,
        # so no session's events to record into, and saves all the same.
        if self.has_dependency("event_emitter"):
            self.get_dependency("event_emitter").emit(
                CheckpointSaved(os.fspath(path), session.iteration))

    @override
    def get_state(self) -> Any:
        return {"config": self._config}

    @override
    def set_state(self, state: Any) -> None:
        self._config = state["config"]
        self.call_every = self._config["checkpoint_every"]

    @override
    def apply_extension_config(
            self,
            config: Mapping,
            changed_paths: frozenset[tuple[str, ...]],
    ) -> None:
        allowed = {("checkpoint_every",), ("checkpoint_first",)}
        unsupported = changed_paths - allowed
        if unsupported:
            names = ", ".join(".".join(path) for path in sorted(unsupported))
            raise ValueError(
                "Checkpointer session extension does not allow changes to: "
                + names
            )
        settings = parse_component_config(type(self), config)
        self._config = deepcopy(dict(config))
        self.call_every = settings.checkpoint_every

    @staticmethod
    def save_checkpoint(session: Session, path) -> str:
        """Write `session` as a checkpoint directory at `path`.

        The directory holds a `manifest.json` describing the session and its
        components, the session's own state, and one file per component, all
        plain data (see `naavik.session.checkpoint_format`). It
        is written under a temporary name and renamed into place when
        complete. Raises, naming the component and the value, when a state
        holds something other than plain data. Returns the path.
        """
        return write_checkpoint(session.get_state(), path)

    @classmethod
    def load_checkpoint(
            cls,
            path,
            map_location="cpu",
            restore_rng: bool = True,
            *,
            on_mismatch: str | Collection[str] = "raise",
    ) -> Session:
        """Load a checkpointed session.

        `path` is a checkpoint directory, as the checkpointer writes. A single
        file is a checkpoint from before 0.5.0: it is still read, for this
        release only, by unpickling the whole session.

        `restore_rng=False` loads it without adopting its RNG, for a caller
        that wants what the session holds rather than the run it came from.
        The caller's RNG is then left exactly as it was: whatever rebuilding
        the components draws is undone, so the caller's seed still decides
        what comes next.

        `on_mismatch` decides what happens to a component whose saved state
        this version of it cannot take (see `Component.state_version`):
        "raise" refuses the checkpoint, listing every such component;
        "reinit" keeps them as freshly built and warns; a collection of
        instance names does that for those only.
        """
        from naavik.session import Session as FrameworkSession

        state = (
            read_checkpoint(path, map_location=map_location)
            if is_checkpoint_directory(path)
            else None
        )
        with ExitStack() as stack:
            if not restore_rng:
                stack.enter_context(rng_restore_suppressed())
                stack.enter_context(rng_preserved())
            if state is not None:
                return FrameworkSession.from_state(
                    state,
                    on_mismatch=on_mismatch,
                )
            if on_mismatch != "raise":
                raise ValueError(
                    "on_mismatch applies to checkpoint directories only; "
                    f"{os.fspath(path)} is a single-file checkpoint"
                )
            return cls._load_legacy_checkpoint(path, map_location)

    @staticmethod
    def _load_legacy_checkpoint(path, map_location):
        warnings.warn(
            f"{os.fspath(path)} is a single-file checkpoint, written before "
            "0.5.0. It is read by unpickling the whole session, which the "
            "next release no longer does. Convert it once with "
            "Checkpointer.save_checkpoint(Checkpointer.load_checkpoint(path), "
            "new_path).",
            FutureWarning,
            stacklevel=4,
        )
        return torch.load(
            path,
            map_location=map_location,
            weights_only=False,
        )

    @staticmethod
    def read_manifest(path) -> dict[str, Any]:
        """Return what a checkpoint directory holds, without loading it.

        The session type, iteration, configuration, and for every component
        its implementation, kind, `state_version`, the instances it was
        wired to and the file holding its state. Reads `manifest.json` only,
        so it needs none of the checkpointed classes.
        """
        return read_manifest(path)

    @classmethod
    def load_component_state(cls, path, name: str, *, map_location="cpu"):
        """Return one component's saved state -- its weights, for a model --
        without building anything.

        Reads that component's file only and imports none of the
        checkpointed classes, so it works when the component, or anything
        else in the checkpoint, no longer loads. `name` is an instance name,
        a name the checkpoint's `role_bindings` bind, or a name one of
        its components asked for as a dependency; a role only a component
        package declares needs `load_component`.
        """
        if is_checkpoint_directory(path):
            instance = instance_named_in_manifest(read_manifest(path), name)
            return read_component_state(
                path, instance, map_location=map_location,
            )
        source = cls.load_checkpoint(
            path, map_location=map_location, restore_rng=False,
        )
        components = source._components
        component = components.components.get(
            components.resolve_dependency(name),
        )
        if component is None:
            raise ComponentNotFoundError(
                f"Checkpoint {os.fspath(path)} has no component '{name}'"
            )
        return component.get_state() if isinstance(component, Stateful) else None

    @classmethod
    def load_component(
            cls,
            path,
            name: str,
            *,
            with_dependencies: bool = True,
            map_location="cpu",
            session_type: str | None = None,
            device: torch.device | str | None = None,
    ):
        """Return one resource out of a checkpoint.

        For a component that needs something a *different* run produced --
        the trained model an analysis session inspects, say. `name` is resolved
        through the checkpoint's own bindings, so a role such as `model` finds
        whatever that run bound it to; the loading session's wiring says
        nothing about another run. The checkpoint's RNG is not adopted, and
        the caller's is left exactly as it was.

        Only that resource and what it was wired to are rebuilt, as that run
        wired them; nothing else in the checkpoint is read, so another
        component that no longer loads does not stand in the way.
        `with_dependencies=False` refuses a resource that was wired to
        others -- it could not be built without them -- and points at
        `load_component_state`, which returns its saved state alone.

        `session_type`, when given, is the kind of session the checkpoint must
        hold. `device`, when given, is where every rebuilt `nn.Module` -- the
        resource and each it was wired to -- is moved. Moving only the
        returned one would leave behind a part it reaches without holding it
        as a submodule. `map_location` only says where the saved tensors are
        read to; they are copied into modules built on CPU. Raises `KeyError` when the checkpoint has no such resource, and
        `ComponentDependencyError` when several instances answer and nothing
        in the checkpoint decides between them.
        """
        if not is_checkpoint_directory(path):
            return cls._load_legacy_component(
                path, name, with_dependencies, map_location, session_type,
                device,
            )

        record = read_session_record(path, map_location=map_location)
        _check_session_type(record.get("session_type"), session_type)
        _, session_settings, _ = configuration_from_state(record)
        import_all_modules(session_settings["components_package"])
        bindings = stored_bindings(record)
        components = SessionComponents(
            role_bindings=bindings.roles,
            dependency_bindings=bindings.dependencies,
            session_type=record["session_type"],
        )
        component_records = record["components"]
        instance = components.resolve_dependency(
            name, active=component_records,
        )
        if component_records.get(instance, {}).get("component_type") != "Resource":
            resources = sorted(
                other for other, info in component_records.items()
                if info.get("component_type") == "Resource"
            )
            raise ComponentNotFoundError(
                f"{name} not found in resources! The checkpoint holds the "
                f"resources {resources}."
            )

        needed = _wired_closure(component_records, instance)
        if not with_dependencies and needed != {instance}:
            raise ValueError(
                f"Checkpoint component '{instance}' was wired to "
                f"{sorted(needed - {instance})}, and cannot be built without "
                "them. Load it with with_dependencies=True, or read its saved "
                "state alone with Checkpointer.load_component_state()."
            )
        state = read_checkpoint(
            path, map_location=map_location, components=needed,
        )
        with rng_preserved():
            components.set_state(state["components_state"], partial=True)
        _move_modules(
            (components.components[name] for name in needed), device,
        )
        return components.components[instance]

    @classmethod
    def _load_legacy_component(
            cls, path, name, with_dependencies, map_location, session_type,
            device,
    ):
        from naavik.session import Session as FrameworkSession

        source = cls.load_checkpoint(
            path,
            map_location=map_location,
            restore_rng=False,
        )
        if not isinstance(source, FrameworkSession):
            raise TypeError("Checkpoint must contain a framework Session")
        _check_session_type(source.session_type, session_type)
        resource = source._components.get_resource(name)
        if not with_dependencies and resource._dependencies:
            raise ValueError(
                f"Checkpoint component '{resource.name}' was wired to "
                f"{sorted(dependency.name for dependency in resource._dependencies.values())}, "
                "and cannot be built without them. Load it with "
                "with_dependencies=True, or read its saved state alone with "
                "Checkpointer.load_component_state()."
            )
        _move_modules(_dependency_tree(resource), device)
        return resource


def _dependency_tree(component) -> list:
    """`component` and every component it was given, transitively."""
    seen: dict[int, Any] = {}
    pending = [component]
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen[id(current)] = current
        pending.extend(getattr(current, "_dependencies", {}).values())
    return list(seen.values())


def _move_modules(components: Iterable, device) -> None:
    """Move every `nn.Module` among `components` to `device`, if given."""
    if device is None:
        return
    for component in components:
        if isinstance(component, nn.Module):
            component.to(device)


def _check_session_type(stored: str | None, expected: str | None) -> None:
    if expected is not None and stored != expected:
        article = "an" if expected[:1] in "aeiou" else "a"
        raise ValueError(
            f"Checkpoint must contain {article} {expected} session, "
            f"but holds a '{stored}' one"
        )


def _wired_closure(records: Mapping[str, Mapping], root: str) -> set[str]:
    """`root` and every instance it was wired to, transitively."""
    needed: set[str] = set()
    pending = [root]
    while pending:
        name = pending.pop()
        if name in needed:
            continue
        needed.add(name)
        dependencies = records.get(name, {}).get("dependencies") or {}
        pending.extend(
            target for target in dependencies.values() if target in records
        )
    return needed


