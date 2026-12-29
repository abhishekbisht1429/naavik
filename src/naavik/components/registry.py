import warnings
from collections import ChainMap
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, replace

from naavik.components.base import (
    _HOOK_TIER,
    COMPONENT_CATEGORIES,
    Component,
    Hook,
    HookTier,
    Resource,
    Step,
    constructor_takes_config,
    give_settings,
)
from naavik.components.config import reserved_config_names
from naavik.components.dependencies import (
    DependencyDeclaration,
    dependency_decorator,
    local_dependencies,
)
from naavik.components.edges import takes_part_in_iterations
from naavik.components.execution_graph import ExecutionGraph
from naavik.components.graph import (
    execution_graph_of,
    topological_sort_components,
)
from naavik.components.naming import (
    parse_instance_name,
    validate_component_name,
)
from naavik.components.optional import load_optional_component
from naavik.util import ConfigDeprecationWarning


_COMPONENT_TYPES = COMPONENT_CATEGORIES
_ROLE_DECORATOR_NAMES = {category: category.category_name for category in COMPONENT_CATEGORIES}
#: "Resource, Hook, or Step", for messages.
_CATEGORY_NAMES = ", ".join(category.__name__ for category in COMPONENT_CATEGORIES[:-1]) + \
    f", or {COMPONENT_CATEGORIES[-1].__name__}"
TRAINING_SESSION_TYPE = "training"
ANALYSIS_SESSION_TYPE = "analysis"
_SHARED_COMPONENT_REGISTRY: dict[str, type[Component]] = {}
_SESSION_COMPONENT_REGISTRIES: dict[str, dict[str, type[Component]]] = {}
_COMPONENT_REGISTRY = _SHARED_COMPONENT_REGISTRY
_ANALYSIS_COMPONENT_REGISTRY = _SESSION_COMPONENT_REGISTRIES.setdefault(
    ANALYSIS_SESSION_TYPE,
    {},
)


@dataclass(frozen=True)
class RoleDeclaration:
    """Describe an abstract component role with no required implementation."""

    name: str
    category: type[Component]
    description: str | None = None
    deprecated: str | None = None
    """Why the declaration is deprecated and what replaces it. Reading it
    from `role_registry()` warns with this text."""


_SHARED_ROLE_REGISTRY: dict[str, RoleDeclaration] = {}
_SESSION_ROLE_REGISTRIES: dict[str, dict[str, RoleDeclaration]] = {}


def _normalize_component_session_type(session_type: str | None) -> str | None:
    if session_type is None:
        return None
    if not isinstance(session_type, str):
        raise TypeError("session_type must be a string or None")
    normalized = session_type.strip()
    if not normalized:
        raise ValueError("session_type must not be empty")
    return normalized


def _registration_registry(
        session_type: str | None,
) -> dict[str, type[Component]]:
    normalized = _normalize_component_session_type(session_type)
    if normalized is None:
        return _SHARED_COMPONENT_REGISTRY
    return _SESSION_COMPONENT_REGISTRIES.setdefault(normalized, {})


class _LookupRegistry(Mapping):
    """The components registered for a session type, looked up by name: a
    name it does not have that is an optional built-in's imports that
    built-in's package and is looked up again
    (`optional.load_optional_component`), so naming it is enough. Listing
    it gives only what is registered; registering never goes through it."""

    def __init__(self, registered: Mapping[str, type[Component]]) -> None:
        self._registered = registered

    def __getitem__(self, name: str) -> type[Component]:
        try:
            return self._registered[name]
        except KeyError:
            if not load_optional_component(name):
                raise
        return self._registered[name]

    def __contains__(self, name) -> bool:
        try:
            self[name]
        except KeyError:
            return False
        return True

    def __iter__(self):
        return iter(self._registered)

    def __len__(self) -> int:
        return len(self._registered)

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self._registered!r})"


def component_registry(
        session_type: str | None = None,
) -> Mapping[str, type[Component]]:
    """The components registered for `session_type` (None: the shared
    ones), by name; an optional built-in is registered when first looked up."""
    normalized = _normalize_component_session_type(session_type)
    if normalized is None:
        return _LookupRegistry(_SHARED_COMPONENT_REGISTRY)
    scoped = _SESSION_COMPONENT_REGISTRIES.setdefault(normalized, {})
    return _LookupRegistry(ChainMap(scoped, _SHARED_COMPONENT_REGISTRY))


def _registration_role_registry(
        session_type: str | None,
) -> dict[str, RoleDeclaration]:
    normalized = _normalize_component_session_type(session_type)
    if normalized is None:
        return _SHARED_ROLE_REGISTRY
    return _SESSION_ROLE_REGISTRIES.setdefault(normalized, {})


def declared_roles(
        session_type: str | None = None,
) -> Mapping[str, RoleDeclaration]:
    """The roles a session type sees, read without deprecation warnings:
    what the framework itself consults. User code reads `role_registry`."""
    normalized = _normalize_component_session_type(session_type)
    if normalized is None:
        return _SHARED_ROLE_REGISTRY
    scoped = _SESSION_ROLE_REGISTRIES.setdefault(normalized, {})
    return ChainMap(scoped, _SHARED_ROLE_REGISTRY)


def role_named_by(
        dependency: DependencyDeclaration,
        roles: Mapping[str, RoleDeclaration],
) -> RoleDeclaration | None:
    """The role of `roles` whose name `dependency` asks for, said so
    (`role=True`) or not; None for a local dependency, a role of another
    category and one deprecated."""
    role = roles.get(dependency.name)
    if role is None or dependency.local or role.deprecated or role.category is not dependency.category:
        return None
    return role


class RoleRegistry(Mapping):
    """The roles a session type sees, read-only and live.

    Reading a deprecated declaration (`registry[name]`, `get`, `values`,
    `items`) warns with its `deprecated` text; asking whether a name is
    declared, iterating the names and `len` do not.
    """

    def __init__(self, roles: Mapping[str, RoleDeclaration]) -> None:
        self._roles = roles

    def __getitem__(self, name: str) -> RoleDeclaration:
        declaration = self._roles[name]
        if declaration.deprecated:
            warnings.warn(declaration.deprecated, ConfigDeprecationWarning, stacklevel=2)
        return declaration

    def get(self, name, default=None):
        if name not in self._roles:
            return default
        declaration = self._roles[name]
        if declaration.deprecated:
            warnings.warn(declaration.deprecated, ConfigDeprecationWarning, stacklevel=2)
        return declaration

    def __contains__(self, name) -> bool:
        return name in self._roles

    def __iter__(self):
        return iter(self._roles)

    def __len__(self) -> int:
        return len(self._roles)

    def __repr__(self) -> str:
        return f"RoleRegistry({dict(self._roles)!r})"


def role_registry(
        session_type: str | None = None,
) -> RoleRegistry:
    """The roles a session type sees: its own and the shared ones."""
    return RoleRegistry(declared_roles(session_type))


def _component_type(component: Component | type[Component]) -> type[Component]:
    component_class = component if isinstance(component, type) else type(component)
    matching_types = [
        component_type
        for component_type in _COMPONENT_TYPES
        if issubclass(component_class, component_type)
    ]
    if len(matching_types) != 1:
        categories = ", ".join(
            component_type.__name__ for component_type in matching_types
        ) or "none"
        raise TypeError(
            f"{component_class.__name__} must inherit exactly one component "
            f"category ({_CATEGORY_NAMES}); found {categories}"
        )
    return matching_types[0]


#: Where a class keeps the deprecations of the names it is registered under
#: (its own: a subclass registered elsewhere is not deprecated with it).
_DEPRECATED_NAMES = "_deprecated_registered_names"


def registration_deprecation(component_class: type, name: str) -> str | None:
    """What replaces `name`, when `component_class` is registered under it
    as deprecated (`@hook(name, deprecated=...)`); None otherwise."""
    return component_class.__dict__.get(_DEPRECATED_NAMES, {}).get(name)


_SCHEMA_DECORATED = "_configuration_schema_decorated"
"""Set by `configuration_schema` on the class it decorates, to tell its
``config_schema`` from one written in the class body."""


def configuration_deprecations(component_class: type, *, config_given: bool) -> tuple[str, ...]:
    """What replaces the deprecated ways `component_class` declares its
    configuration: ``config_schema`` in a class body, and a constructor that
    takes the configuration naavik gives it (`config_given`; one given other
    arguments by the code that built it is not concerned). Each message names
    the class to change, which may be a parent."""
    messages = []
    for base in component_class.__mro__:
        if "config_schema" not in vars(base):
            continue
        schema = vars(base)["config_schema"]
        if schema is None:
            break
        if not vars(base).get(_SCHEMA_DECORATED):
            messages.append(
                f"{base.__qualname__} sets config_schema in its body, which is deprecated: "
                f"write @configuration_schema({getattr(schema, '__name__', schema)}) above the class"
            )
    if config_given and constructor_takes_config(component_class):
        owner = next(base for base in component_class.__mro__ if "__init__" in vars(base))
        # `Component` and `ModuleResource` take it for the classes above.
        if owner.__module__.partition(".")[0] != "naavik":
            declare = (
                "" if component_class.config_schema is not None
                else "declare it with @configuration_schema(MyConfig), "
            )
            messages.append(
                f"{owner.__qualname__}'s constructor takes its configuration, which is deprecated: "
                f"{declare}write __init__(self) and read it from self.cfg"
            )
    return tuple(messages)


def _check_deprecated(deprecated) -> None:
    if deprecated is not None and (not isinstance(deprecated, str) or not deprecated.strip()):
        raise TypeError(
            "deprecated must be a non-empty string saying what replaces the "
            f"component, or None; got {deprecated!r}"
        )


def _component(
        name: str,
        *,
        expected_type=None,
        overwrite=False,
        session_type: str | None = None,
        deprecated: str | None = None,
):
    validate_component_name(name)
    _check_deprecated(deprecated)
    # Refused where it is declared: configured, a reserved name would be read
    # as a framework entry, far from the component it was meant to be.
    reserved = reserved_config_names(session_type)
    if name in reserved:
        raise ValueError(
            f"Cannot register a component named '{name}': it is a reserved "
            f"configuration key. Reserved: {', '.join(sorted(reserved))}."
        )
    registry = _registration_registry(session_type)

    def wrapper(cls):
        if not isinstance(cls, type) or not issubclass(cls, Component):
            expected_name = (
                expected_type.__name__ if expected_type is not None else "Component"
            )
            raise TypeError(
                f"{getattr(cls, '__name__', type(cls).__name__)} must be "
                f"subclass of {expected_name}"
            )
        if expected_type is not None and not issubclass(cls, expected_type):
            raise TypeError(
                f"{cls.__name__} must be subclass of {expected_type.__name__}"
            )

        registered_type = _component_type(cls)
        declared_role = declared_roles(session_type).get(name)
        if declared_role is not None and declared_role.category is not registered_type:
            raise ValueError(
                f"Cannot register {registered_type.__name__} '{name}'; "
                f"'{name}' is declared as a {declared_role.category.__name__} "
                "role"
            )
        if name in registry:
            existing_type = _component_type(registry[name])
            if not overwrite:
                scope = session_type or "shared"
                raise ValueError(
                    f"Component with name '{name}' already registered in "
                    f"'{scope}' scope"
                )
            if existing_type is not registered_type:
                raise ValueError(
                    f"Cannot overwrite {existing_type.__name__} '{name}' with "
                    f"{registered_type.__name__} '{cls.__name__}'"
                )

        registry[name] = cls
        cls.name = name
        cls.id = f"{registered_type.__name__}.{name}"
        names = dict(cls.__dict__.get(_DEPRECATED_NAMES, {}))
        if deprecated:
            names[name] = deprecated
        else:
            names.pop(name, None)          # registered again, not deprecated
        setattr(cls, _DEPRECATED_NAMES, names)
        return cls

    return wrapper


def hook(
        name: str,
        overwrite=False,
        *,
        session_type: str | None = None,
        deprecated: str | None = None,
        tier: HookTier = HookTier.DEFAULT,
):
    """Register a Hook under `name`. `deprecated` says what replaces it:
    a session building it then warns with that text (a FutureWarning, which
    Python shows: configs are written by users). `tier` is where it runs
    around the steps (`HookTier`; `OUTERMOST` is the framework's own)."""
    if not isinstance(tier, HookTier):
        raise TypeError(f"tier must be a HookTier; got {tier!r}")
    register = _component(
        name,
        expected_type=Hook,
        overwrite=overwrite,
        session_type=session_type,
        deprecated=deprecated,
    )

    def wrapper(cls):
        if tier is HookTier.OUTERMOST and not _is_framework_class(cls):
            raise ValueError(
                f"Hook '{name}' ({cls.__module__}.{cls.__qualname__}) cannot "
                "be registered in HookTier.OUTERMOST: that tier is the "
                "framework's own, so that what it holds (the checkpointer) "
                "runs after every other hook. Leave tier at its default."
            )
        registered = cls.__dict__.get(_HOOK_TIER)
        if registered is not None and registered is not tier:
            raise ValueError(
                f"Hook '{name}' ({cls.__qualname__}) is already registered in "
                f"HookTier.{registered.name}; a class runs in one tier, so it "
                f"cannot also be registered in HookTier.{tier.name}"
            )
        cls = register(cls)
        setattr(cls, _HOOK_TIER, tier)
        return cls

    return wrapper


def _is_framework_class(cls: type) -> bool:
    module = cls.__module__
    return module == "naavik" or module.startswith("naavik.")


def resource(
        name: str,
        overwrite=False,
        *,
        session_type: str | None = None,
        deprecated: str | None = None,
):
    """Register a Resource under `name`. `deprecated` says what replaces it:
    a session building it then warns with that text (a FutureWarning, which
    Python shows: configs are written by users)."""
    return _component(
        name,
        expected_type=Resource,
        overwrite=overwrite,
        session_type=session_type,
        deprecated=deprecated,
    )


def step(
        name: str,
        overwrite=False,
        *,
        session_type: str | None = None,
        deprecated: str | None = None,
):
    """Register a Step under `name`. `deprecated` says what replaces it:
    a session building it then warns with that text (a FutureWarning, which
    Python shows: configs are written by users)."""
    return _component(
        name,
        expected_type=Step,
        overwrite=overwrite,
        session_type=session_type,
        deprecated=deprecated,
    )


def role(
        name: str,
        category: type[Component],
        *,
        description: str | None = None,
        session_type: str | None = None,
        overwrite: bool = False,
        deprecated: str | None = None,
) -> RoleDeclaration:
    """Declare `name` as an abstract role expecting a `category` implementation.

    Records that some component depends on `name` as a Resource, Hook, or
    Step without registering a concrete implementation. Application code
    satisfies the role with @resource/@hook/@step under the same name, or
    under a different name bound via `role_bindings`. Declaring a role
    is required by @requires_resource/@requires_hook/@requires_step with
    `role=True`; without it they accept any name, and a session warns about
    one that is a declared role.

    Declaring the same role again (the same category, and as deprecated) is
    no error: the first declaration stays, given the later one's
    description if it has none.

    `deprecated` marks a declaration kept only for compatibility: its text
    says what replaces it, and is the warning a read of the declaration from
    `role_registry()`, or an overwrite of it, gives.
    """
    validate_component_name(name, kind="Role name")
    if category not in _COMPONENT_TYPES:
        raise TypeError(
            f"role() category must be {_CATEGORY_NAMES}; got "
            f"{getattr(category, '__name__', category)!r}"
        )

    if deprecated is not None and (
            not isinstance(deprecated, str) or not deprecated.strip()
    ):
        raise TypeError(
            "role() deprecated must be a non-empty string saying what "
            f"replaces the role, or None; got {deprecated!r}"
        )

    registry = _registration_role_registry(session_type)
    previous = registry.get(name)
    if previous is not None and not overwrite and (
            (previous.category, previous.deprecated) == (category, deprecated)
    ):
        registry[name] = replace(previous, description=previous.description or description)
        return registry[name]
    if name in registry and not overwrite:
        scope = session_type or "shared"
        raise ValueError(f"Role '{name}' already declared in '{scope}' scope")
    if name in registry and registry[name].deprecated:
        warnings.warn(registry[name].deprecated, DeprecationWarning, stacklevel=2)

    registered_class = component_registry(session_type).get(name)
    if registered_class is not None:
        registered_type = _component_type(registered_class)
        if registered_type is not category:
            raise ValueError(
                f"Cannot declare role '{name}' as {category.__name__}; "
                f"'{name}' is already registered as a {registered_type.__name__}"
            )

    declaration = RoleDeclaration(name, category, description, deprecated)
    registry[name] = declaration
    return declaration


@dataclass(frozen=True)
class ScopeFinding:
    """A session-wide binding of a name that some components take as a local
    dependency: deprecated, since such a dependency is wired in the
    consumer's own entry. The binding still applies to them."""

    role: str
    target: str
    consumers: tuple[str, ...]
    """The held components that declare `role` local and do not wire it
    themselves, so the session-wide binding is what reaches them."""


class RoleBindings:
    """Bind session-scoped component roles to registered implementations.

    Two forms share the mapping, told apart by the value:

    * ``role: implementation`` binds a role for the whole session: the
      top-level ``role_bindings`` entry of a session configuration.
    * ``consumer: {role: target}`` binds a role for one consumer only: the
      ``dependency_bindings`` entry inside that consumer's own
      configuration (or, deprecated, a nested entry of a top-level
      ``component_bindings``). It
      is how a session says which instance a component was wired to when
      more than one instance of a component exists. The configuration is
      read before anything is constructed (`parse_session_config`), which
      lifts it out of the consumer's entry, so the constructor never sees it.

    A target may name an instance (``model#b``); a role name may not, since a
    role is what a component class declares and a class cannot know which
    instance it will be given.
    """

    def __init__(
            self,
            bindings: "Mapping[str, str | Mapping[str, str]] | None" = None,
            *,
            dependency_bindings: "Mapping[str, Mapping[str, str]] | None" = None,
            session_type: str | None = None,
    ):
        """`bindings` holds session-wide bindings; `dependency_bindings`
        holds each consumer's own wiring (consumer -> role -> target).

        The two are kept apart because they are keyed differently -- by role
        and by consumer -- so a role and a consumer of the same name are two
        entries, never one overwriting the other. `bindings` may still hold
        the deprecated merged form, where a consumer's wiring is a nested
        mapping; it is split here, once.
        """
        if bindings is None:
            bindings = {}
        if not isinstance(bindings, Mapping):
            raise TypeError(
                "'role_bindings' must be a mapping of strings to strings"
            )
        if dependency_bindings is None:
            dependency_bindings = {}
        if not isinstance(dependency_bindings, Mapping):
            raise TypeError(
                "dependency bindings must map a consumer to a mapping of its "
                "roles to targets"
            )

        normalized = _normalize_component_session_type(session_type)
        self._session_type = normalized
        self._registry = component_registry(normalized)
        self._roles = declared_roles(normalized)
        self._bindings: dict[str, str] = {}
        self._instance_bindings: dict[str, dict[str, str]] = {}
        for key, value in dict(bindings).items():
            if isinstance(value, Mapping):
                self._instance_bindings[key] = dict(value)
            else:
                self._bindings[key] = value
        for consumer, wiring in dict(dependency_bindings).items():
            if not isinstance(wiring, Mapping):
                raise TypeError(
                    f"The dependency bindings of '{consumer}' must be a "
                    "mapping of its roles to targets"
                )
            if consumer in self._instance_bindings:
                raise ValueError(
                    f"'{consumer}' is wired twice: in the deprecated merged "
                    "bindings and in its own dependency bindings"
                )
            self._instance_bindings[consumer] = dict(wiring)
        self._validate()
        self._validate_instance_bindings()

    def _target_implementation(self, target: str, *, role_name: str) -> str:
        """Return the registered component name a binding target names.

        A target may carry an instance suffix, in which case the component it
        is an instance of is what has to be registered.
        """
        try:
            implementation, _ = parse_instance_name(target)
        except (TypeError, ValueError) as error:
            raise ValueError(
                f"Component binding '{role_name}' -> '{target}': {error}"
            ) from error

        if implementation not in self._registry:
            # Imported lazily: diagnostics imports this module.
            from naavik.components.diagnostics import (
                explain_missing_component,
                with_explanation,
            )

            raise ValueError(with_explanation(
                f"Component binding target '{target}' is not "
                "a registered component",
                explain_missing_component(
                    implementation,
                    implementation,
                    session_type=self._session_type,
                ),
            ))
        return implementation

    def _validate_instance_bindings(self) -> None:
        reserved_names = reserved_config_names(self._session_type)
        reserved = ", ".join(sorted(reserved_names))
        for consumer, wiring in self._instance_bindings.items():
            if not isinstance(consumer, str) or not consumer:
                raise ValueError("Component binding names must not be empty")
            if consumer in reserved_names:
                raise ValueError(f"{reserved} are reserved component names")
            # The consumer names an instance, so its component must exist even
            # though which instances are active is not known here.
            self._target_implementation(consumer, role_name=consumer)

            for role_name, target in wiring.items():
                if not isinstance(role_name, str) or not isinstance(target, str):
                    raise TypeError(
                        "'role_bindings' must be a mapping of strings "
                        "to strings"
                    )
                if not role_name or not target:
                    raise ValueError(
                        "Component binding names must not be empty"
                    )
                validate_component_name(
                    role_name,
                    kind=f"Component binding role name for '{consumer}'",
                )
                if role_name in reserved_names or target in reserved_names:
                    raise ValueError(
                        f"{reserved} are reserved component names"
                    )
                self._target_implementation(
                    target,
                    role_name=f"{consumer}.{role_name}",
                )

    def _validate(self) -> None:
        targets = {}
        reserved_names = reserved_config_names(self._session_type)
        reserved = ", ".join(sorted(reserved_names))
        for role_name, implementation_name in self._bindings.items():
            if (
                    not isinstance(role_name, str)
                    or not isinstance(implementation_name, str)
            ):
                raise TypeError(
                    "'role_bindings' must be a mapping of strings to strings"
                )
            if not role_name or not implementation_name:
                raise ValueError("Component binding names must not be empty")
            validate_component_name(
                role_name,
                kind="Component binding role name",
            )
            if (
                    role_name in reserved_names
                    or implementation_name in reserved_names
            ):
                raise ValueError(f"{reserved} are reserved component names")
            if role_name == implementation_name:
                raise ValueError(
                    f"Component binding '{role_name}' must refer to a "
                    "different component"
                )
            if implementation_name in self._bindings:
                raise ValueError(
                    "Component binding chains and cycles are not supported: "
                    f"'{role_name}' resolves to bound role "
                    f"'{implementation_name}'"
                )
            if implementation_name in targets:
                raise ValueError(
                    f"Component roles '{targets[implementation_name]}' and "
                    f"'{role_name}' cannot both bind to "
                    f"'{implementation_name}'"
                )

            implementation = self._target_implementation(
                implementation_name,
                role_name=role_name,
            )
            implementation_type = _component_type(
                self._registry[implementation]
            )
            if (
                    role_name in self._registry
                    and _component_type(self._registry[role_name])
                    is not implementation_type
            ):
                raise ValueError(
                    f"Component binding '{role_name}' -> "
                    f"'{implementation_name}' changes the component category"
                )
            declared_role = self._roles.get(role_name)
            if (
                    declared_role is not None
                    and declared_role.category is not implementation_type
            ):
                raise ValueError(
                    f"Component binding '{role_name}' -> "
                    f"'{implementation_name}' binds {implementation_type.__name__} "
                    f"'{implementation_name}' to role '{role_name}' declared as "
                    f"{declared_role.category.__name__}"
                )

            targets[implementation_name] = role_name

    def validate_config(self, config: Mapping) -> None:
        for role_name, implementation_name in self._bindings.items():
            if role_name in config:
                raise ValueError(
                    f"Component role '{role_name}' is bound to "
                    f"'{implementation_name}'. Configure the implementation "
                    f"name '{implementation_name}' at the top level, not the "
                    f"role name '{role_name}'."
                )

    def scope_findings(
            self,
            consumers: Mapping[str, Component | type[Component]],
    ) -> list[ScopeFinding]:
        """The session-wide bindings that reach a local dependency of one of
        `consumers` (instance name -> component), one finding per binding.

        Nothing is warned or changed: a session decides what to do with them.
        """
        locals_of = {
            name: local_dependencies(component)
            for name, component in consumers.items()
        }
        findings = []
        for role_name, target in self._bindings.items():
            reached = tuple(sorted(
                name for name, local in locals_of.items()
                if role_name in local
                and role_name not in self._instance_bindings.get(name, {})
            ))
            if reached:
                findings.append(ScopeFinding(role_name, target, reached))
        return findings

    def resolve(self, name: str, *, consumer: str | None = None) -> str:
        """Return the name `name` is bound to, for `consumer` if it has wiring.

        A consumer's own wiring wins over the session-wide binding, so one
        component can be pointed at a particular instance without changing
        what every other component sees.
        """
        if consumer is not None:
            wiring = self._instance_bindings.get(consumer)
            if wiring is not None and name in wiring:
                return wiring[name]
        return self._bindings.get(name, name)

    def is_bound(self, name: str, *, consumer: str | None = None) -> bool:
        if consumer is not None:
            wiring = self._instance_bindings.get(consumer)
            if wiring is not None and name in wiring:
                return True
        return name in self._bindings

    def is_alias(self, name: str) -> bool:
        warnings.warn(
            "RoleBindings.is_alias() is deprecated; use is_bound()",
            DeprecationWarning,
            stacklevel=2,
        )
        return self.is_bound(name)

    @property
    def bindings(self) -> dict[str, str]:
        return dict(self._bindings)

    @property
    def instance_bindings(self) -> dict[str, dict[str, str]]:
        """Return the per-consumer wiring, by consumer instance name."""
        return {
            consumer: dict(wiring)
            for consumer, wiring in self._instance_bindings.items()
        }

    @property
    def session_type(self) -> str | None:
        return self._session_type

    def __bool__(self) -> bool:
        # Per-consumer wiring is wiring too: a session wired only that way
        # still has bindings to show.
        return bool(self._bindings) or bool(self._instance_bindings)

    def __setstate__(self, state) -> None:
        legacy_bindings = state.pop("_aliases", None)
        if "_bindings" not in state and legacy_bindings is not None:
            state["_bindings"] = legacy_bindings
        # Pickled before per-consumer wiring existed.
        state.setdefault("_instance_bindings", {})
        self.__dict__.update(state)


ComponentBindings = RoleBindings
"""The former name of `RoleBindings`. Kept here without a warning so that
anything pickled under it loads; the public name warns
(`naavik.components`)."""


class ComponentAliases(RoleBindings):
    """Deprecated compatibility name for RoleBindings."""

    def __init__(
            self,
            aliases: Mapping[str, str] | None = None,
            *,
            session_type: str | None = None,
    ):
        warnings.warn(
            "ComponentAliases is deprecated; use RoleBindings",
            DeprecationWarning,
            stacklevel=2,
        )
        super().__init__(aliases, session_type=session_type)


def _coalesce_role_bindings(
        role_bindings,
        component_bindings,
        aliases,
        *,
        stacklevel: int = 3,
):
    """Return whichever of the keyword's current and deprecated names was
    given, refusing more than one."""
    given = {
        name: value
        for name, value in (
            ("role_bindings", role_bindings),
            ("component_bindings", component_bindings),
            ("aliases", aliases),
        )
        if value is not None
    }
    if len(given) > 1:
        first, second = list(given)[:2]
        raise ValueError(
            f"Provide either '{first}' or '{second}', not both; "
            "'component_bindings' and 'aliases' are deprecated names for "
            "'role_bindings'"
        )
    if "aliases" in given:
        warnings.warn(
            "'aliases' is deprecated (as is 'component_bindings'); use "
            "'role_bindings'",
            DeprecationWarning,
            stacklevel=stacklevel,
        )
    elif "component_bindings" in given:
        warnings.warn(
            "'component_bindings' is deprecated; use 'role_bindings'",
            DeprecationWarning,
            stacklevel=stacklevel,
        )
    return next(iter(given.values()), None)


def _binding_resolver(
        role_bindings: RoleBindings | Mapping[str, str] | None,
        *,
        session_type: str | None = None,
) -> RoleBindings:
    if isinstance(role_bindings, RoleBindings):
        if role_bindings.session_type != session_type:
            raise ValueError(
                "RoleBindings uses session_type "
                f"'{role_bindings.session_type}', "
                f"not '{session_type}'"
            )
        return role_bindings
    return RoleBindings(
        role_bindings,
        session_type=session_type,
    )


def requires_step(
        step_name: str,
        *,
        local: bool = False,
        role: bool = False,
        description: str | None = None,
):
    """Declare that a step requires the step `step_name`.

    `local=True` makes it one of this component's own parts, wired only in
    its own `dependency_bindings` entry; `role=True` says the name is a
    declared role's; `description` says what it is for, shown when nothing
    implements it (see `requires_resource`).
    """
    return dependency_decorator(
        Step, step_name, local=local, role=role, description=description,
    )


def requires_hook(
        hook_name: str,
        *,
        local: bool = False,
        role: bool = False,
        description: str | None = None,
):
    """Declare that a step requires the hook `hook_name`.

    `local`, `role` and `description` are as for `requires_resource`.
    """
    return dependency_decorator(
        Hook, hook_name, local=local, role=role, description=description,
    )


def wraps(hook_name: str):
    validate_component_name(hook_name, kind="Wrapped Hook name")

    def wrapper(cls):
        if not issubclass(cls, Hook):
            raise TypeError(
                f"@wraps can only be applied to Hook subclasses. "
                f"'{cls.__name__}' is not a Hook."
            )
        if "wrapped_hooks" not in cls.__dict__:
            cls.wrapped_hooks = list(getattr(cls, "wrapped_hooks", ()))
        if hook_name in cls.wrapped_hooks:
            raise ValueError(
                f"Hook '{cls.__name__}' already wraps '{hook_name}'"
            )
        cls.wrapped_hooks.append(hook_name)
        return cls
    return wrapper


def _context_keys(attribute: str, decorator: str, keys: tuple):
    if not keys:
        raise TypeError(f"@{decorator} needs at least one iteration_context key")
    for key in keys:
        if not isinstance(key, str) or not key:
            raise ValueError(
                f"@{decorator} keys must be non-empty strings; got {key!r}"
            )

    def wrapper(cls):
        if not isinstance(cls, type) or not takes_part_in_iterations(cls):
            name = getattr(cls, "__name__", repr(cls))
            raise TypeError(
                f"@{decorator} can only be applied to Step or IterationHook "
                f"subclasses; '{name}' is neither. Only they run inside an "
                "iteration: a step in `run`, an iteration hook in its pre "
                "(writes) and post (reads) callbacks."
            )
        existing = tuple(getattr(cls, attribute, ()))
        repeated = sorted(set(existing) & set(keys))
        if repeated or len(set(keys)) != len(keys):
            raise ValueError(
                f"'{cls.__name__}' declares @{decorator} for "
                f"{repeated or sorted(keys)} more than once"
            )
        setattr(cls, attribute, existing + tuple(keys))
        return cls
    return wrapper


def reads(*keys: str):
    """Declare the `iteration_context` keys a step or hook reads.

    Each value is passed as the keyword argument of the key's name: to `run`
    for a step, to `post_iteration_callback` for a hook. The callback must
    take each one (or `**kwargs`), and nothing else without a default --
    checked when the session is built. A step reading a key runs after the
    step that writes it, and every key read must have exactly one writer.
    """
    return _context_keys("declared_reads", "reads", keys)


def writes(*keys: str):
    """Declare the `iteration_context` keys a step or hook writes.

    A step returns them from `run`, a hook from its pre-iteration callback:
    one key's value as is (never unpacked), several as a tuple in
    declaration order or a mapping by key. Returning is the only way to
    write a declared key. Each key has one writer per session.
    """
    return _context_keys("declared_writes", "writes", keys)


def activates(component_name: str):
    """Declare a companion: activating this component also activates `name`.

    A companion is neither a prerequisite nor an ordering constraint. It is
    not constructed first, not injected, and adds no edge to the execution
    order, so it may itself depend on the component that activates it. It
    exists for a component whose purpose is carried out by another one that
    nothing else would pull in -- a resource driven by a step, for instance,
    which a resource cannot require.
    """
    validate_component_name(component_name, kind="Activated component name")

    def wrapper(cls):
        if not isinstance(cls, type) or not issubclass(cls, (Step, Hook, Resource)):
            name = getattr(cls, "__name__", repr(cls))
            raise TypeError(
                "@activates can only be applied to Step, Hook, or Resource "
                f"subclasses. '{name}' is neither."
            )
        if "activated_components" not in cls.__dict__:
            cls.activated_components = list(
                getattr(cls, "activated_components", ())
            )
        if component_name in cls.activated_components:
            raise ValueError(
                f"'{cls.__name__}' already activates '{component_name}'"
            )
        cls.activated_components.append(component_name)
        return cls
    return wrapper


def configuration_schema(schema: type):
    """Declare the dataclass a component's configuration is parsed into.

    The same declaration as ``config_schema = schema`` in the class body::

        @resource("text_encoder")
        @configuration_schema(EncoderConfig)
        class TextEncoder(ModuleResource):
            ...

    The parsed configuration is ``self.cfg``. A subclass inherits the
    schema, and may be given one that extends it. Refused where the class is
    defined: a schema that is not a dataclass, has a field named like a
    component's wiring key or does not extend a parent component's, and a
    class whose body sets ``config_schema`` too.
    """
    # Imported here: `config_schema` is otherwise needed only to parse.
    from naavik.components.config_schema import check_schema

    if isinstance(schema, type) and issubclass(schema, Component):
        raise TypeError(
            "@configuration_schema takes the configuration's dataclass: "
            f"@configuration_schema(MyConfig) above class {schema.__name__}"
        )

    def decorate(cls):
        if not isinstance(cls, type) or not issubclass(cls, _COMPONENT_TYPES):
            name = getattr(cls, "__name__", repr(cls))
            raise TypeError(
                "@configuration_schema can only be applied to "
                f"{_CATEGORY_NAMES} subclasses. '{name}' is none of them."
            )
        if vars(cls).get("config_schema") is not None:
            raise TypeError(
                f"{cls.__name__} is given a configuration schema twice: "
                "keep either @configuration_schema or config_schema in the class"
            )
        check_schema(cls, schema)
        cls.config_schema = schema
        setattr(cls, _SCHEMA_DECORATED, True)
        give_settings(cls)
        return cls

    return decorate


def singleton(cls):
    """Mark a component a session may hold only one instance of.

    Applied directly to the class, without arguments::

        @singleton
        @resource("my_resource")
        class MyResource(Resource):
            ...

    Components may be configured more than once by default. This is for the
    ones where a second instance could not work -- typically because the
    component owns something there is only one of in the process.
    """
    if not isinstance(cls, type) or not issubclass(cls, (Step, Hook, Resource)):
        name = getattr(cls, "__name__", repr(cls))
        raise TypeError(
            "@singleton can only be applied to Step, Hook, or Resource "
            f"subclasses. '{name}' is neither."
        )
    cls.singleton = True
    return cls


def rank_zero_only(cls):
    """Mark a component that a distributed session builds on rank 0 only.

    Applied directly to the class, without arguments::

        @rank_zero_only
        @hook("my_reporter")
        class MyReporter(LifecycleHook):
            ...

    Secondary ranks build every configured component except those marked
    this way, so this is the declaration for work that must happen once per
    run -- logging, checkpointing, reporting -- rather than once per rank.
    The mark is inherited, and a session can add to it with
    ``ddp.rank_zero_components``.
    """
    if not isinstance(cls, type) or not issubclass(cls, (Step, Hook, Resource)):
        name = getattr(cls, "__name__", repr(cls))
        raise TypeError(
            "@rank_zero_only can only be applied to Step, Hook, or Resource "
            f"subclasses. '{name}' is neither."
        )
    cls.rank_zero_only = True
    return cls


def requires_resource(
        resource_name: str,
        *,
        local: bool = False,
        role: bool = False,
        description: str | None = None,
):
    """Declare that a component requires the resource `resource_name`.

    By default the dependency is shared by the session: the top-level
    `role_bindings` may bind its name for every component that asks for it.
    `role=True` says the name is a role -- a slot the session decides what
    fills, like `model` -- and not a component's: it must be declared, with
    `role()`, for the session's type, or the session is refused.
    `local=True` makes it a part of this component alone -- what a
    composite is built from, say -- wired only in the component's own
    `dependency_bindings` entry; a top-level binding of it still applies,
    deprecated. `description` says what the dependency is for, and is what
    the error shows when nothing implements it.
    """
    return dependency_decorator(
        Resource, resource_name, local=local, role=role, description=description,
    )


def topological_sort_of_components(
        role_bindings: RoleBindings | Mapping[str, str] | None = None,
        *,
        components: Iterable | None = None,
        session_type: str | None = None,
        component_bindings: RoleBindings | Mapping[str, str] | None = None,
        aliases: RoleBindings | Mapping[str, str] | None = None,
        planned: bool = False,
        unfilled: Collection[tuple[str, str]] = frozenset(),
        unplaced_steps: dict[str, str] | None = None,
        missing_reads: dict[str, list[str]] | None = None,
) -> dict[str, int]:
    role_bindings = _coalesce_role_bindings(
        role_bindings,
        component_bindings,
        aliases,
    )
    normalized = _normalize_component_session_type(session_type)
    binding_resolver = _binding_resolver(
        role_bindings,
        session_type=normalized,
    )
    registry = component_registry(normalized)
    roles = declared_roles(normalized)
    return topological_sort_components(
        binding_resolver=binding_resolver,
        registry=registry,
        components=components,
        roles=roles,
        session_type=normalized,
        planned=planned,
        unfilled=unfilled,
        unplaced_steps=unplaced_steps,
        missing_reads=missing_reads,
    )


def describe_execution_graph(
        *,
        resources: Iterable[Resource],
        hooks: Iterable[Hook],
        steps: Iterable[Step],
        max_iterations: int,
        epochs: int | None = None,
        role_bindings: RoleBindings | Mapping[str, str] | None = None,
        session_type: str = TRAINING_SESSION_TYPE,
        component_bindings: RoleBindings | Mapping[str, str] | None = None,
        aliases: RoleBindings | Mapping[str, str] | None = None,
        imported: Mapping[str, str] | None = None,
        planned: bool = False,
        unfilled: Collection[tuple[str, str]] = frozenset(),
        unplaced_steps: dict[str, str] | None = None,
        missing_reads: dict[str, list[str]] | None = None,
) -> ExecutionGraph:
    """The session's execution graph as data (`ExecutionGraph`): its
    components in the order they run, sorted as the session sorts them.
    `planned`: the components are planned, not built
    (`PlannedComponent.unconstructed_instance`); `unfilled`: the (instance,
    dependency) pairs such a plan kept going past (`PlanningGaps.unfilled`);
    `unplaced_steps` given, a step nothing orders runs first, noted there.

    `imported` (instance -> the `import_components` entry that brought it
    in) is listed in its own section. `epochs`, when the run length was
    given in epochs, is shown next to the `max_iterations` it resolved to."""
    role_bindings = _coalesce_role_bindings(
        role_bindings,
        component_bindings,
        aliases,
    )
    normalized = _normalize_component_session_type(session_type)
    assert normalized is not None
    binding_resolver = _binding_resolver(
        role_bindings,
        session_type=normalized,
    )
    resources = list(resources)
    hooks = list(hooks)
    steps = list(steps)
    order = topological_sort_of_components(
        binding_resolver,
        components=resources + hooks + steps,
        session_type=normalized,
        planned=planned,
        unfilled=unfilled,
        unplaced_steps=unplaced_steps,
        missing_reads=missing_reads,
    )
    return execution_graph_of(
        resources=resources,
        hooks=hooks,
        steps=steps,
        max_iterations=max_iterations,
        epochs=epochs,
        binding_resolver=binding_resolver,
        session_type=normalized,
        order=order,
        imported=imported,
        planned=planned,
        unfilled=unfilled,
    )


def format_execution_graph(**arguments) -> str:
    """Return the session's component lifecycle as a readable execution
    graph: `describe_execution_graph(...)` (same arguments) as text."""
    return describe_execution_graph(**arguments).text()
