import enum
import inspect
import warnings
import weakref
from abc import ABC, abstractmethod
from collections.abc import Callable, Mapping
from functools import wraps
from typing import TYPE_CHECKING, Any, ClassVar

from naavik.components.naming import parse_instance_name
from naavik.util import CaptureInitMeta, context_entry, context_exit

if TYPE_CHECKING:
    from naavik.components.optional import OptionalDistribution
    from naavik.session.base import Session


_DEPENDENCIES_KEYWORD = "__training_framework_dependencies__"
"""Private keyword carrying prerequisites into a component's construction."""

_SESSION_BOUND_ATTR = "_session_bound"
"""Instance ``__dict__`` key holding what a session gave the component."""

_CONSTRUCTOR_PREREQUISITES_ATTR = "_constructor_prerequisites"
"""Instance ``__dict__`` key naming the prerequisites its constructor
consulted."""


class _SessionBound:
    """What one session gives one component: the prerequisites it was handed
    (None: given none), the record of those it has asked for, and -- while
    its constructor runs -- every prerequisite the constructor consulted.

    It lives in the component's `__dict__`, so it lives and dies with the
    component like any attribute. It belongs to that one object and that
    session, though:

    - it pickles and deep-copies as an empty, ownerless holder (its own
      `__reduce__`), so whatever protocol pickles or copies the component,
      no prerequisite travels, and nothing has to strip it;
    - it keeps a weak reference to its owner and is only used by that
      object, so a shallow copy -- which shares the `__dict__` entry -- has
      no session either. A reference rather than an id: a copy can later sit
      at the address of an original that has been collected.

    Registering the component elsewhere replaces the whole holder, so no
    record outlives the prerequisites it describes.
    """

    __slots__ = ("owner", "dependencies", "linked", "constructing", "consulted", "context_keys")

    def __init__(
            self,
            owner: Any = None,
            dependencies: dict[str, Any] | None = None,
    ):
        self.owner = None if owner is None else weakref.ref(owner)
        self.dependencies = dependencies
        self.linked: dict[str, Any] = {}
        self.constructing = False
        self.consulted: dict[str, None] = {}
        #: What its class said its context keys are (`edges.context_mapping`):
        #: side -> (the settings that was worked out from, the keys).
        self.context_keys: dict[str, tuple[list, dict[str, str]]] = {}

    def belongs_to(self, component: Any) -> bool:
        return self.owner is not None and self.owner() is component

    def consult(self, name: str | None = None) -> dict[str, Any] | None:
        """The prerequisites, as the component itself looks at them: for
        `name`, or all of them. A look taken while its constructor runs is
        recorded whatever it finds -- what the constructor did depends on
        it."""
        if self.constructing:
            names = (name,) if name is not None else tuple(
                self.dependencies or (),
            )
            self.consulted.update(dict.fromkeys(names))
        return self.dependencies

    def __reduce__(self):
        return (_SessionBound, ())


def _owned_holder(component: Any) -> _SessionBound | None:
    """`component`'s own holder: None when it has none, or when the one in
    its `__dict__` belongs to another object (it is a shallow copy)."""
    bound = getattr(component, "__dict__", {}).get(_SESSION_BOUND_ATTR)
    return bound if bound is not None and bound.belongs_to(component) else None


def _bind(component: Any, bound: _SessionBound) -> _SessionBound:
    # Through __dict__, which bypasses nn.Module.__setattr__ (so a
    # prerequisite module is not registered as a submodule of its consumer)
    # and needs no nn.Module.__init__ to have run first.
    component.__dict__[_SESSION_BOUND_ATTR] = bound
    return bound


def _session_bound(component: Any) -> _SessionBound:
    """The holder of what `component`'s session gave it, created empty on
    first use."""
    bound = _owned_holder(component)
    return _bind(component, _SessionBound(component)) if bound is None else bound


def _give_prerequisites(
        component: Any, dependencies: Mapping[str, Any],
) -> _SessionBound:
    """Hand `component` its prerequisites, replacing whatever an earlier
    session gave it -- the prerequisites and the record alike."""
    return _bind(component, _SessionBound(component, dict(dependencies)))


def _given_prerequisites(component: Any) -> dict[str, Any] | None:
    """The live prerequisites `component` was handed, or None if it was
    handed none (or is a class). The session's view: records nothing."""
    bound = _owned_holder(component)
    return None if bound is None else bound.dependencies


_CONFIG_INJECTED_ATTR = "_config_injected"
"""Instance ``__dict__`` key set on a component whose configuration was
given to it by naavik rather than to its constructor."""

_GIVEN_CONFIG_ATTR = "_given_config"
"""Instance ``__dict__`` key holding the configuration a component was built
with, as it was given, once it has been parsed into ``self.cfg``."""


def _takes_config(init: Callable) -> bool:
    parameters = list(inspect.signature(init).parameters.values())[1:]
    return any(
        parameter.kind is not inspect.Parameter.KEYWORD_ONLY or parameter.name == "config"
        for parameter in parameters
    )


def constructor_takes_config(component_class: type) -> bool:
    """Whether the constructor could be handed a configuration: it has a
    positional parameter (whatever its name), or takes `config` by keyword.
    One that could not has its configuration parsed into ``self.cfg`` before
    it runs (`_run_constructor`)."""
    return _takes_config(component_class.__init__)


def _split_config(init: Callable, args: tuple, kwargs: Mapping[str, Any]) -> tuple[Any, dict[str, Any]]:
    """The configuration among the arguments given for `init`, which takes
    none, and its own options: those by keyword, and any positional ones
    after the configuration, which fill its keyword-only parameters in order
    (a constructor that took the configuration first took them so)."""
    options = dict(kwargs)
    if not args:
        return options.pop("config"), options
    names = list(inspect.signature(init).parameters)[1:]
    if len(args) - 1 > len(names) or {"config", *names[:len(args) - 1]} & set(options):
        raise TypeError(f"{init.__qualname__}() was given too many arguments")
    options.update(zip(names, args[1:]))
    return args[0], options


def _accepting_config(init: Callable) -> Callable:
    """`init`, a constructor that takes no configuration, also accepting one
    from a subclass's constructor that does (``super().__init__(config)``):
    it is parsed into ``self.cfg`` before `init` runs."""
    @wraps(init)
    def accepting(self, *args, **kwargs):
        if args or "config" in kwargs:
            config, kwargs = _split_config(init, args, kwargs)
            self._take_config(config)
        return init(self, **kwargs)

    return accepting


def _run_constructor(component: Any, args: tuple, kwargs: Mapping[str, Any]) -> None:
    """Run ``__init__`` with the arguments the component was built with.

    A configuration given to a component whose constructor takes none is
    parsed into ``self.cfg`` first, so the constructor can read it. It is
    recorded as the first constructor argument all the same: checkpoints,
    pickles and extensions find every component's configuration there.
    """
    given = bool(args) or "config" in kwargs
    if not given or constructor_takes_config(type(component)):
        type(component).__init__(component, *args, **kwargs)
        return
    config, options = _split_config(type(component).__init__, args, kwargs)
    problem = undeclared_config_problem(type(component), config)
    if problem is not None:
        raise TypeError(problem)
    try:
        component._take_config(config)
    except (TypeError, ValueError) as error:
        if config is not None:
            raise
        # None stands for no configuration: only right where none is needed.
        name = type(component)._component_name()
        raise TypeError(f"{name} config must be a mapping; got None ({error})") from error
    # Through __dict__: no nn.Module.__init__ has run yet.
    state = component.__dict__
    state[_CONFIG_INJECTED_ATTR] = True
    state["_init_args"] = {"args": (config,), "kwargs": options}
    state["_capture_init_args_active"] = True        # keeps `_init_args` as recorded here
    try:
        type(component).__init__(component, **options)
    finally:
        del state["_capture_init_args_active"]


def undeclared_config_problem(component_class: type, config: Any) -> str | None:
    """What is wrong with giving `config` to a component with neither a
    configuration schema nor a constructor that takes one: nothing would read
    it. None when it is empty, or the component can read it."""
    if not config or component_class.config_schema is not None or constructor_takes_config(component_class):
        return None
    name = getattr(component_class, "name", component_class.__name__)
    return (
        f"Invalid {name} config: {component_class.__name__} takes no "
        "configuration. Declare what it accepts with @configuration_schema(MyConfig)"
    )


class _Settings:
    """``self.cfg`` of a component with a configuration schema: its parsed
    settings. naavik sets them (in the instance ``__dict__``, as ``_cfg``),
    and replacing them loses what was configured, so that is refused. A
    constructor that takes the configuration could always use the name for
    itself, so there it is only warned about, and keeps its own value --
    unless a built-in parent, which reads its settings here, would read that.
    In a subclass that turns the schema off (``config_schema = None``) it is
    an ordinary attribute."""

    name = "cfg"

    def __get__(self, component: Any, owner: type | None = None) -> Any:
        if component is None:
            return self
        state = component.__dict__
        if self.name in state:
            return state[self.name]
        if type(component).config_schema is not None and "_cfg" in state:
            return state["_cfg"]
        raise AttributeError(f"{type(component).__name__!r} object has no attribute {self.name!r}")

    def __set__(self, component: Any, value: Any) -> None:
        state = component.__dict__
        schema = type(component).config_schema
        if schema is None:
            state[self.name] = value
            return
        if "_cfg" in state and value is state["_cfg"]:
            return
        message = (
            f"{type(component).__name__} has a configuration schema, so naavik "
            f"sets self.{self.name}. Store your own value under another name"
        )
        if state.get(_CONFIG_INJECTED_ATTR):
            raise TypeError(message)
        if isinstance(value, schema):
            slot = "_cfg"                       # adjusted settings: every reader's
        else:
            slot = self.name
            parent = built_in_with_settings(type(component))
            if slot == "cfg" and parent is not None:
                raise TypeError(f"{message}: its parent {parent.__name__} reads its settings there")
        warnings.warn(
            f"{message}: this will be refused in a future release",
            FutureWarning, stacklevel=2,
        )
        state[slot] = value

    def __delete__(self, component: Any) -> None:
        component.__dict__.pop(self.name, None)


class _FormerSettings(_Settings):
    """``self._cfg``, the earlier name of ``self.cfg``: still read, with a
    warning."""

    name = "_cfg"

    def __get__(self, component: Any, owner: type | None = None) -> Any:
        value = super().__get__(component, owner)
        if component is not None and type(component).config_schema is not None:
            warnings.warn(
                f"self._cfg is deprecated: {type(component).__name__}'s settings are self.cfg",
                FutureWarning, stacklevel=2,
            )
        return value


def built_in_with_settings(component_class: type) -> type | None:
    """The built-in component `component_class` is a subclass of, when it
    has a configuration schema, whose own code reads ``self.cfg``."""
    return next((
        base for base in component_class.__mro__[1:]
        if base.__module__.startswith("naavik.") and vars(base).get("config_schema") is not None
    ), None)


def give_settings(component_class: type) -> None:
    """Give a class with a configuration schema ``self.cfg`` (and its earlier
    name), unless it has an attribute of that name, inherited or its own."""
    if component_class.config_schema is None:
        return
    for settings in (_Settings, _FormerSettings):
        if not hasattr(component_class, settings.name):
            setattr(component_class, settings.name, settings())


def hidden_settings_problem(component_class: type) -> str | None:
    """Why the code of a built-in parent could not read its settings: a
    subclass defines a ``cfg`` of its own (a method, a property). None when
    it can."""
    parent = built_in_with_settings(component_class)
    if parent is None or isinstance(inspect.getattr_static(component_class, "cfg", None), _Settings):
        return None
    owner = next(base for base in component_class.__mro__ if "cfg" in vars(base))
    return (
        f"{owner.__name__} defines its own cfg, which hides the settings its "
        f"parent {parent.__name__} reads there. Give it another name"
    )


class ComponentMeta(CaptureInitMeta):
    """Apply component lifecycle behavior to class-local overrides."""

    def __call__(cls, *args, **kwargs):
        """Construct a component, handing it its prerequisites first.

        The session passes them under a private keyword. They are written into
        the instance after ``__new__`` and before ``__init__`` -- so a
        constructor can use them -- and otherwise construction is what
        ``type.__call__`` does: ``__new__`` receives the arguments, and
        ``__init__`` runs only when ``__new__`` returned an instance of the
        class. A metaclass that overrides ``__call__`` and defers to ``super()``
        passes the keyword through untouched. ``__init__`` never sees it, so
        the captured constructor arguments stay plain configuration.

        A configuration is given the same way, before ``__init__``, to a
        component whose constructor takes none (`_run_constructor`).
        """
        dependencies = kwargs.pop(_DEPENDENCIES_KEYWORD, None)
        instance = cls.__new__(cls, *args, **kwargs)
        if not isinstance(instance, cls):
            return instance
        if dependencies is None:
            _run_constructor(instance, args, kwargs)
        else:
            bound = _give_prerequisites(instance, dependencies)
            bound.constructing = True
            try:
                _run_constructor(instance, args, kwargs)
            finally:
                bound.constructing = False
            # What the constructor looked at, it depends on: a fact about
            # how the instance was built, so it outlives any session.
            if bound.consulted:
                instance.__dict__[_CONSTRUCTOR_PREREQUISITES_ATTR] = tuple(
                    bound.consulted,
                )
        from naavik.components.iteration_keys import key_method_deprecations

        for deprecation in key_method_deprecations(cls):
            warnings.warn(deprecation, FutureWarning, stacklevel=2)
        return instance

    def __new__(mcls, name, bases, namespace):
        init = namespace.get("__init__")
        if inspect.isfunction(init) and not _takes_config(init):
            namespace = {**namespace, "__init__": _accepting_config(init)}
        cls = super().__new__(mcls, name, bases, namespace)

        if getattr(cls, "_context_managed_lifecycle", False):
            lifecycle_wrappers = {
                "setup": context_entry,
                "pre_session": context_entry,
                "teardown": context_exit,
                "post_session": context_exit,
            }
            for method_name, wrapper in lifecycle_wrappers.items():
                if method_name in namespace:
                    setattr(cls, method_name, wrapper(namespace[method_name]))

        give_settings(cls)
        if bases != (ABC,) and ("reads" in namespace or "writes" in namespace):
            from naavik.components.iteration_keys import warn_of_ignored_members

            warn_of_ignored_members(cls, stacklevel=2)
        return cls


class ComponentDependencyError(RuntimeError):
    """A component could not be wired to its prerequisite components."""


class Component(ABC, metaclass=ComponentMeta):
    """Common base for every executable naavik component."""

    name: str
    id: str
    _context_managed_lifecycle = False

    config_schema: ClassVar[type | None] = None
    """Optional dataclass describing this component's configuration; declared
    with :func:`configuration_schema`."""

    singleton: ClassVar[bool] = False
    """Whether a session may hold only one instance of this component.

    Set by :func:`singleton`. Most components may be configured more than
    once; this marks the ones where a second instance would be meaningless or
    harmful because they own something process-wide.
    """

    rank_zero_only: ClassVar[bool] = False
    """Whether a distributed session builds this component on rank 0 only.

    Set by :func:`rank_zero_only`. Components run on every rank by default:
    leaving one out of a rank is what deadlocks a collective, while running
    a rank-zero-only component everywhere merely duplicates its work.
    """

    optional_distributions: ClassVar[tuple["OptionalDistribution", ...]] = ()
    """Python distributions it needs that naavik does not install with itself
    (`naavik.components.optional`); `validate` checks the environment a
    mission builds has them."""

    declared_reads: ClassVar[tuple[str, ...]] = ()
    """`iteration_context` keys this component reads; set by `@reads`."""

    declared_writes: ClassVar[tuple[str, ...]] = ()
    """`iteration_context` keys this component writes; set by `@writes`."""

    state_version: ClassVar[int] = 1
    """The version of what this component checkpoints.

    Recorded with every checkpoint. Raise it when `get_state()` or the
    constructor arguments change shape, and implement `migrate_state` (and
    `migrate_init_args`, if the constructor changed) so checkpoints written
    by an earlier version still restore.
    """

    @classmethod
    def migrate_state(cls, from_version: int, state: Any) -> Any:
        """Return `state`, written at `from_version`, in the current shape.

        Called before `set_state` when a checkpoint was written by an older
        `state_version`. The default has no migration to offer.
        """
        raise ValueError(
            f"{cls._component_name()} was checkpointed at state_version "
            f"{from_version}, and is now at {cls.state_version} with no "
            "migrate_state to bring the old state forward"
        )

    @classmethod
    def migrate_init_args(cls, from_version: int, init_args: dict) -> dict:
        """Return constructor arguments recorded at `from_version`, updated.

        `init_args` is `{"args": tuple, "kwargs": dict}`. Called before the
        component is rebuilt from an older checkpoint; the default keeps
        them, for a version change that touched only the state.
        """
        return init_args

    @classmethod
    def check_instances(cls, configs: Mapping[str, Any]) -> None:
        """Refuse instances of this component that cannot work side by side.

        `configs` maps each instance a session will hold -- two or more --
        to its config as given. Called before anything is built, so
        `naavik validate` reports it too. Each config's own problems are
        reported where its instance is built: an override passes over a
        config it cannot read. Raise ValueError naming the instances
        involved; the default accepts any.
        """

    def __init__(self, config: Mapping | None = None) -> None:
        """Parse the configuration, when the constructor was given it."""
        self._take_config(config)

    def _take_config(self, config: Mapping | None) -> Mapping | None:
        """The configuration of a component being constructed, parsed into
        ``self.cfg``: `config`, or the one it was already given -- by
        naavik, or by a subclass's constructor to one that takes none."""
        # Through __dict__: no nn.Module.__init__ may have run yet.
        state = self.__dict__
        if config is None and _GIVEN_CONFIG_ATTR in state:
            return state[_GIVEN_CONFIG_ATTR]
        if state.get(_CONFIG_INJECTED_ATTR):
            raise TypeError(
                f"{type(self).__name__} was given its configuration by naavik, "
                "which reads it into self.cfg: call super().__init__() without one"
            )
        self._parse_config_schema(config)
        self._warn_of_deprecated_keys(config)
        state[_GIVEN_CONFIG_ATTR] = config
        return config

    def _warn_of_deprecated_keys(self, config: Mapping | None) -> None:
        """Say which keys of `config` its schema marks `Deprecated`. Only a
        component being constructed says it: planning one parses its config
        too, and reports them its own way."""
        from naavik.components.config_schema import component_config_deprecations

        for deprecation in component_config_deprecations(type(self), config):
            warnings.warn(f"{self._component_name()}.{deprecation}", FutureWarning, stacklevel=2)

    @classmethod
    def reads(cls, cfg: Any) -> Mapping[str, str]:
        """The `iteration_context` values this component reads, as parameter
        name -> context key: by default, what `@reads` declares.

        Each is passed to `run` (a step) or `post_iteration_callback` (a
        hook) as the keyword argument of that name. A step runs after the
        step that writes each key. Define it, as a class method, when a key
        depends on the configuration: the parameter name stays fixed while
        the key it is filled from changes.

        `cfg` is the parsed configuration, as `self.cfg` is (None without a
        `config_schema`). One that depends on a prerequisite's takes
        `dependency_cfgs` too: the name asked for each -> its `cfg`. The
        answer is worked out before the component is built, and holds for
        the whole run.
        """
        return {key: key for key in cls.declared_reads}

    @classmethod
    def writes(cls, cfg: Any) -> Mapping[str, str]:
        """The `iteration_context` values this component writes, as output
        name -> context key, in the order a tuple result lists them: by
        default, what `@writes` declares. Given what `reads` is.

        A step returns them from `run`; a hook from its pre-iteration
        callback, so they are there before any step runs. One output is the
        return value itself; several are a tuple in this order or a mapping
        by output name.
        """
        return {key: key for key in cls.declared_writes}

    def context_reads(self) -> dict[str, str]:
        """Deprecated. Define `reads` (or declare `@reads`) instead of
        overriding it; the session's execution graph says what a component
        reads (`session.describe_execution_graph()`)."""
        return self._former_context_keys("reads")

    def context_writes(self) -> dict[str, str]:
        """Deprecated, as `context_reads` is: define `writes`."""
        return self._former_context_keys("writes")

    def _former_context_keys(self, side: str) -> dict[str, str]:
        from naavik.components.iteration_keys import from_settings

        warnings.warn(
            f"context_{side}() is deprecated: define {side}(cls, cfg) to say what a component {side}; "
            "session.describe_execution_graph() says it of a session's",
            FutureWarning, stacklevel=3,
        )
        return dict(from_settings(self, side, _given_prerequisites(self) or {}))

    @classmethod
    def _component_name(cls) -> str:
        return getattr(cls, "name", cls.__name__)

    @property
    def instance_suffix(self) -> str | None:
        """Return the suffix telling this instance from its siblings.

        None when the component is the only instance of itself, which is the
        usual case. A component that writes somewhere named after itself --
        a directory, a file, a run name -- uses this to keep two instances
        from landing on top of each other, while leaving the single-instance
        name exactly as it was.
        """
        name = getattr(self, "name", None)
        if not isinstance(name, str):
            return None
        try:
            _, suffix = parse_instance_name(name)
        except (TypeError, ValueError):
            return None
        return suffix

    def _stamp_identity(self, instance_name: str) -> None:
        """Give this instance its own name and id.

        Registration writes `name` and `id` onto the *class*, so every
        instance of a component would otherwise report the same pair. The
        session names the instance instead, which is what lets a name identify
        one component rather than one component class.

        Assigned through `__dict__` so that an `nn.Module` subclass needs no
        `nn.Module.__init__` to have run first.
        """
        self.__dict__["name"] = instance_name
        self.__dict__["id"] = (
            f"{self._component_category_name()}.{instance_name}"
        )

    @property
    def implementation_name(self) -> str:
        """Return the registered name of the class implementing this component.

        Distinct from ``name``, which the session overwrites per instance:
        several instances of one component share an implementation name and
        have different names.
        """
        return type(self)._component_name()

    def _parse_config_schema(self, config: Mapping | None) -> None:
        """Populate ``self.cfg`` when the class declares a ``config_schema``."""
        if type(self).config_schema is None:
            return
        # Imported lazily: config_schema imports base for the error type.
        from naavik.components.config_schema import (
            parse_component_config,
        )
        # Past `_Settings`, whose checks are for the component's own code.
        self.__dict__["_cfg"] = parse_component_config(type(self), config)

    def _read_config_as_far(self, config: Any) -> None:
        """Note what of `config` can be read, for a planned component whose
        configuration cannot all be: what says its context keys is given it
        (`iteration_keys.settings_of`); ``self.cfg`` stays unset."""
        from naavik.components.config_schema import readable_config

        if type(self).config_schema is None:
            return
        self.__dict__["_readable_cfg"], self.__dict__["_unread_settings"] = readable_config(type(self), config)

    @property
    def _linked_components(self) -> dict[str, "Resource"]:
        """Return the prerequisites handed to this component, by asked name."""
        return _session_bound(self).linked

    @property
    def _dependencies(self) -> dict[str, "Resource"]:
        """Return the prerequisites the session injected, by declared name.

        Given by ``SessionComponents._construct`` *before* ``__init__`` runs,
        so a constructor may use them, or on registration.
        """
        injected = _session_bound(self).consult()
        return {} if injected is None else injected

    def get_dependency(self, name: str) -> "Resource":
        """Return a prerequisite resource declared with ``@requires_resource``.

        Valid at any point in a component's life. Prerequisites are resolved
        for *this* consumer -- honouring its own ``role_bindings`` wiring
        -- and injected before ``__init__`` runs, so construction, ``setup``
        and a running step all see the same instance.

        What is handed out is recorded, so the framework knows this component
        was wired to another one wherever the caller puts the reference --
        an attribute, a container module, or nowhere at all.
        """
        injected = _session_bound(self).consult(name)
        if injected is None:
            raise ComponentDependencyError(
                f"{self._component_name()} requested resource '{name}' but "
                "was given no dependencies. A component that declares "
                "dependencies must be activated by the session -- through "
                "configuration or Session.activate_component() -- rather than "
                "constructed directly."
            )
        if name not in injected and name in getattr(
                type(self), "required_resources", (),
        ):
            raise ComponentDependencyError(
                f"{self._component_name()} requested resource '{name}', which "
                "it declares but which is no longer in its session: it was "
                "removed and nothing has been registered in its place."
            )
        if name not in injected:
            declared = ", ".join(sorted(injected)) or "nothing"
            raise ComponentDependencyError(
                f"{self._component_name()} requested resource '{name}' but "
                f"does not declare it. Add @requires_resource('{name}') so it "
                f"is constructed first. Declared: {declared}."
            )
        component = injected[name]
        self._linked_components[name] = component
        return component

    @property
    def linked_components(self) -> dict[str, str]:
        """Return the asked name -> instance name map of prerequisites.

        The *instance* is recorded, not merely the class implementing it, so
        that rewiring a consumer between two instances of one component is
        visible to the checkpoint guard rather than silently restoring one
        instance's state into another.
        """
        return {
            name: getattr(component, "name", type(component).__name__)
            for name, component in self._linked_components.items()
        }

    def has_dependency(self, name: str) -> bool:
        """Return whether a declared prerequisite was injected."""
        injected = _session_bound(self).consult(name)
        return injected is not None and name in injected

    @classmethod
    @abstractmethod
    def _component_category_name(cls) -> str:
        """Return the top-level lifecycle category implemented by the class."""
        raise NotImplementedError


class ExtendableComponent(ABC):
    """Opt a component into safe configuration changes during extension."""

    @abstractmethod
    def apply_extension_config(
            self,
            config: Mapping,
            changed_paths: frozenset[tuple[str, ...]],
    ) -> None:
        """Validate and apply an effective config to a restored component."""
        raise NotImplementedError


class Stateful(ABC):
    _PICKLE_VERSION_KEY = "__training_framework_pickle_version__"
    _PICKLE_VERSION = 1

    @abstractmethod
    def get_state(self) -> Any:
        raise NotImplementedError

    @abstractmethod
    def set_state(self, state: Any) -> None:
        raise NotImplementedError

    @classmethod
    def rename_instances(cls, state: Any, names: Mapping[str, str]) -> Any:
        """Return `state` with the component instance names it holds renamed.

        `names` maps an instance name of the session the state was saved in
        to this session's name for the same component. It is used when
        components are imported from another run under other names, or wired
        to this session's own components. The state has already been brought
        to the current `state_version` by `migrate_state`, so only the
        current format needs handling. The default holds no instance names
        and returns the state unchanged; a component whose state names
        instances overrides it.
        """
        return state

    def __getstate__(self) -> Any:
        if not isinstance(self, Component):
            return self.get_state()
        self._refuse_rebuild_without_prerequisites()

        envelope = {
            self._PICKLE_VERSION_KEY: self._PICKLE_VERSION,
            "init_args": self._init_args,
            "state": self.get_state(),
        }
        # Reconstruction runs __init__, which does not name the instance, so
        # a suffixed instance would come back under its class's name and, for
        # a component that names its output after itself, write on top of its
        # sibling. Optional: an envelope without it is simply unnamed, so the
        # pickle version does not change.
        instance_name = self.__dict__.get("name")
        if instance_name is not None:
            envelope["instance_name"] = instance_name
        return envelope

    def _refuse_rebuild_without_prerequisites(self) -> None:
        """Refuse a pickle or copy this component could not be rebuilt from.

        The envelope is rebuilt by running the constructor outside any
        session, where no prerequisites exist. A constructor that consulted
        one -- took it, or only checked for it -- would fail there at
        `loads`, or silently take another branch. Refused here, where the
        mistake is.
        """
        asked = self.__dict__.get(_CONSTRUCTOR_PREREQUISITES_ATTR)
        if asked:
            name = self.__dict__.get("name", type(self).__name__)
            raise TypeError(
                f"{name} cannot be pickled or copied on its own: its "
                f"constructor consults the dependencies {list(asked)} "
                "(get_dependency or has_dependency in __init__), and a pickle "
                "or copy is rebuilt by running the constructor outside any "
                "session, where there are none. Consult them in setup instead, or save it with "
                "Checkpointer.save_checkpoint and read it back "
                "with Checkpointer.load_component, which rebuild it with its "
                "dependencies."
            )

    def __setstate__(self, state: Any) -> None:
        if (
                isinstance(state, Mapping)
                and state.get(self._PICKLE_VERSION_KEY)
                == self._PICKLE_VERSION
        ):
            init_args = state["init_args"]
            _run_constructor(self, tuple(init_args["args"]), init_args["kwargs"])
            instance_name = state.get("instance_name")
            if instance_name is not None:
                self._stamp_identity(instance_name)
            self.set_state(state["state"])
            return

        # Pickles created before the reconstruction envelope contained only
        # the component state. Preserve that best-effort restoration path.
        self.set_state(state)


class HookTier(enum.IntEnum):
    """Where a hook runs around the steps. Tiers wrap one another, outermost
    first: an outer tier's `pre_session` and `pre_iteration_callback` run
    before an inner tier's, and its `post_iteration_callback` and
    `post_session` after. Inside a tier, hooks keep their dependency order.

    A hook is in `DEFAULT` unless its registration says otherwise
    (`@hook(name, tier=...)`).
    """

    #: The framework's own hooks that must see everything the others did:
    #: the checkpointer saves only once every other hook is done with the
    #: iteration. Reserved for hooks of the `naavik` package.
    OUTERMOST = 0
    #: Every other hook.
    DEFAULT = 1


#: Where a hook class keeps the tier it was registered with (its own: a
#: subclass registered elsewhere is in `DEFAULT` unless it says otherwise).
_HOOK_TIER = "_registered_hook_tier"


class Hook(Component, ABC):
    """Base category for session and iteration hooks."""

    #: Its name where components are declared (`@hook`) and described.
    category_name: ClassVar[str] = "hook"
    #: The group that may list components of it in a session.
    category_group: ClassVar[str] = "hooks"
    _context_managed_lifecycle = True

    @classmethod
    def hook_tier(cls) -> HookTier:
        """The tier this hook runs in (see `HookTier`)."""
        return cls.__dict__.get(_HOOK_TIER, HookTier.DEFAULT)

    @classmethod
    def _component_category_name(cls) -> str:
        return "Hook"


class SessionHook(Hook, ABC):
    @abstractmethod
    def pre_session(self, session: "Session") -> None:
        pass

    @abstractmethod
    def post_session(self, session: "Session") -> None:
        pass

    def rollback_pre_session(self, session: "Session") -> None:
        """Undo partial effects after :meth:`pre_session` fails.

        The default is intentionally a no-op so existing hooks remain
        backward compatible. Hooks that can create external effects before
        ``pre_session`` completes should override this method.
        """
        pass


class IterationHook(Hook, ABC):
    call_every: int

    @abstractmethod
    def pre_iteration_callback(self, session: "Session") -> Any:
        """Run before the iteration's steps; return what `@writes` declares
        (None when it declares nothing)."""
        pass

    @abstractmethod
    def post_iteration_callback(
        self, session: "Session", /, *args: Any, **reads: Any
    ) -> None:
        """Run after the iteration's steps, given what `@reads` declares as
        keyword arguments.

        Nothing is ever passed positionally; ``*args`` is here only so that
        an override taking its reads by name type-checks. What an override
        must take is set by `@reads` and checked when the session is built.
        """
        pass


class LifecycleHook(SessionHook, IterationHook, ABC):
    """Wrap callbacks around a training iteration."""


class Resource(Component, ABC):

    category_name: ClassVar[str] = "resource"
    category_group: ClassVar[str] = "resources"
    _context_managed_lifecycle = True

    @classmethod
    def _component_category_name(cls) -> str:
        return "Resource"

    @abstractmethod
    def setup(self, session: "Session") -> None:
        pass

    @abstractmethod
    def teardown(self, session: "Session") -> None:
        pass

    def rollback_setup(self, session: "Session") -> None:
        """Undo partial effects after :meth:`setup` fails.

        The default is intentionally a no-op so existing resources remain
        backward compatible. Resources that can create external effects
        before ``setup`` completes should override this method.
        """
        pass


class Step(Component, ABC):

    category_name: ClassVar[str] = "step"
    category_group: ClassVar[str] = "steps"

    @classmethod
    def _component_category_name(cls) -> str:
        return "Step"

    @abstractmethod
    def run(self, session: "Session", /, *args: Any, **reads: Any) -> Any:
        """Run once per iteration.

        What `@reads` declares arrives as keyword arguments, and what
        `@writes` declares is returned: one value as is, several as a tuple
        in declaration order or a mapping by name. A step declaring no
        writes returns None.

        Nothing is ever passed positionally; ``*args`` is here only so that
        an override taking its reads by name type-checks. What an override
        must take is set by `@reads` and checked when the session is built.
        """
        pass


class StatefulIterationHook(IterationHook, Stateful, ABC):
    pass


class StatefulSessionHook(SessionHook, Stateful, ABC):
    pass


class StatefulLifeCycleHook(LifecycleHook, Stateful, ABC):
    pass


StatefulLifecycleHook = StatefulLifeCycleHook


class StatefulStep(Step, Stateful, ABC):
    pass


class StatefulResource(Resource, Stateful, ABC):
    pass


#: The component categories, in order: the one list the registry (its
#: `_component_type`), the catalog, the session's groups and the config's
#: reserved names read. A new category is a class here, with its
#: `category_name` and `category_group`.
COMPONENT_CATEGORIES: tuple[type[Component], ...] = (Resource, Hook, Step)
