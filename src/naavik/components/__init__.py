"""Component base classes, registration decorators, and built-in components."""

from naavik.components.base import (
    Component,
    ComponentDependencyError,
    ExtendableComponent,
    Hook,
    HookTier,
    IterationHook,
    LifecycleHook,
    Resource,
    SessionHook,
    Stateful,
    StatefulIterationHook,
    StatefulLifecycleHook,
    StatefulLifeCycleHook,
    StatefulResource,
    StatefulSessionHook,
    StatefulStep,
    Step,
)
from naavik.components.config_schema import (
    component_config_deprecations,
    component_config_problems,
    parse_component_config,
)
from naavik.components.dependencies import (
    DependencyDeclaration,
    dependency_declaration,
    local_dependencies,
)
from naavik.components.epochs import EpochSource
from naavik.components.module import ModuleResource
from naavik.components.execution_graph import ExecutionGraph
from naavik.components.registry import (
    ANALYSIS_SESSION_TYPE,
    TRAINING_SESSION_TYPE,
    ComponentAliases,
    RoleBindings,
    RoleDeclaration,
    RoleRegistry,
    activates,
    component_registry,
    configuration_schema,
    describe_execution_graph,
    format_execution_graph,
    hook,
    rank_zero_only,
    reads,
    singleton,
    requires_hook,
    requires_resource,
    requires_step,
    resource,
    role,
    role_registry,
    step,
    topological_sort_of_components,
    wraps,
    writes,
)

__all__ = [
    "ANALYSIS_SESSION_TYPE",
    "TRAINING_SESSION_TYPE",
    "Component",
    "ComponentAliases",
    "ComponentDependencyError",
    "DependencyDeclaration",
    "EpochSource",
    "ExtendableComponent",
    "Hook",
    "HookTier",
    "IterationHook",
    "LifecycleHook",
    "ModuleResource",
    "component_config_deprecations",
    "component_config_problems",
    "parse_component_config",
    "Resource",
    "RoleBindings",
    "RoleDeclaration",
    "RoleRegistry",
    "SessionHook",
    "Stateful",
    "StatefulIterationHook",
    "StatefulLifecycleHook",
    "StatefulLifeCycleHook",
    "StatefulResource",
    "StatefulSessionHook",
    "StatefulStep",
    "Step",
    "activates",
    "component_registry",
    "configuration_schema",
    "dependency_declaration",
    "ExecutionGraph",
    "describe_execution_graph",
    "format_execution_graph",
    "hook",
    "local_dependencies",
    "rank_zero_only",
    "reads",
    "singleton",
    "requires_hook",
    "requires_resource",
    "requires_step",
    "resource",
    "role",
    "role_registry",
    "step",
    "topological_sort_of_components",
    "wraps",
    "writes",
]

from naavik.components import builtin as builtin


def __getattr__(name):
    if name == "ComponentBindings":
        import warnings

        warnings.warn(
            "ComponentBindings is deprecated; use RoleBindings",
            DeprecationWarning,
            stacklevel=2,
        )
        return RoleBindings
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
