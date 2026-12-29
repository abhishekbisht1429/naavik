from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import TYPE_CHECKING, Annotated, Any, ClassVar

from torch import nn

from naavik.components import (
    ANALYSIS_SESSION_TYPE,
    Resource,
    requires_resource,
    resource,
)
from naavik.components.importing import import_module_class, module_class_names
from naavik.util import requires_context
from naavik.components.json_schema import ChoosesCode, Description

if TYPE_CHECKING:
    from naavik.session import Session


@dataclass(frozen=True)
class LayerCapture:
    """One forward-hook observation of a single tracked layer.

    ``module`` is a live reference to the layer that ran (not a copy), so its
    parameters, e.g. ``capture.module.weight``, can be read alongside the
    captured tensors.
    """

    layer_name: str
    module_type: str
    input_args: tuple[Any, ...]
    input_kwargs: dict[str, Any]
    output: Any
    module: nn.Module


def _resolve_module_type(dotted_path: str) -> type[nn.Module]:
    if not isinstance(dotted_path, str) or "." not in dotted_path:
        raise ValueError(
            "layer_inspector.module_types entries must be fully-qualified "
            f"dotted paths (e.g. 'torch.nn.MultiheadAttention'); got "
            f"{dotted_path!r}"
        )
    return import_module_class(
        dotted_path,
        "layer_inspector.module_types entry",
        example="torch.nn.MultiheadAttention",
    )


def module_type_suggestions() -> list[str]:
    """What an editor suggests for `module_types`: torch.nn's module classes
    by dotted path; any other module class's path is still taken."""
    return [f"torch.nn.{name}" for name in module_class_names()]


@dataclass(frozen=True)
class LayerInspectorConfig:
    """The `layer_inspector` config: layers chosen by name (regular
    expressions) and/or module type (dotted class paths, imported here)."""

    name_patterns: Annotated[list[str] | None, Description(
        "Regular expressions matched (re.search) against the layer names of model.named_modules(); a layer "
        "matching any is inspected.")] = None
    module_types: Annotated[list[Annotated[str, ChoosesCode(module_type_suggestions)]] | None, Description(
        "Dotted paths of module classes (torch.nn.MultiheadAttention); a layer of any of these types is "
        "inspected.")] = None
    always_call: Annotated[bool, Description(
        "Passed to register_forward_hook: run the hook even when the forward raises.")] = False
    unknown_keys_dropped_on_restore: ClassVar[bool] = True

    def __post_init__(self) -> None:
        name_patterns = self.name_patterns or []
        module_type_paths = self.module_types or []
        if not isinstance(name_patterns, list) or not all(
                isinstance(pattern, str) for pattern in name_patterns
        ):
            raise TypeError(
                "layer_inspector.name_patterns must be a list of strings"
            )
        if not isinstance(module_type_paths, list) or not all(
                isinstance(path, str) for path in module_type_paths
        ):
            raise TypeError(
                "layer_inspector.module_types must be a list of strings"
            )
        if not name_patterns and not module_type_paths:
            raise ValueError(
                "layer_inspector requires at least one of 'name_patterns' "
                "or 'module_types' to select layers"
            )
        try:
            compiled = tuple(re.compile(pattern) for pattern in name_patterns)
        except re.error as error:
            raise ValueError(
                "layer_inspector.name_patterns contains an invalid regex: "
                f"{error}"
            ) from error
        if not isinstance(self.always_call, bool):
            raise TypeError(
                f"layer_inspector.always_call must be a boolean; got {self.always_call!r}"
            )
        # Not fields: what the inspector keeps.
        object.__setattr__(self, "compiled_patterns", compiled)
        object.__setattr__(self, "resolved_types", tuple(
            _resolve_module_type(path) for path in module_type_paths))


@requires_resource("trained_model")
@resource("layer_inspector", session_type=ANALYSIS_SESSION_TYPE)
class LayerInspector(Resource):
    """Automate discovery and forward-pass capture of selected model layers.

    Matches layers of `trained_model.model` by name pattern and/or module
    type, registers a forward hook on each match, and exposes the current
    iteration's captured input/output as `captures`. Interpreting those
    captures (heatmaps, statistics, or anything else) is left entirely to
    the user's own analysis `Step`.
    """


    config_schema = LayerInspectorConfig

    def __init__(self, config: Mapping) -> None:
        if not isinstance(config, Mapping):
            raise TypeError("layer_inspector config must be a mapping")
        super().__init__(config)
        self._name_patterns = list(self._cfg.compiled_patterns)
        self._module_types = self._cfg.resolved_types
        self._always_call = self._cfg.always_call

        self._matched_layer_names: tuple[str, ...] = ()
        self._layers: dict[str, nn.Module] = {}
        self._handles: dict[str, Any] = {}
        self._session: Any = None
        self._captures: dict[str, list[LayerCapture]] = {}
        self._captures_generation: int | None = None

    @property
    def matched_layer_names(self) -> tuple[str, ...]:
        """The full set of layer names selected during `setup`."""
        return self._matched_layer_names

    @property
    def layers(self) -> Mapping[str, nn.Module]:
        """Read-only mapping of each selected layer name to its live module.

        Use it to inspect a layer's parameters directly, e.g.
        ``inspector.layers[name].weight`` or ``named_parameters()``; no
        forward pass is needed. Populated by `setup` in `matched_layer_names`
        order and emptied by `teardown`. The modules are the trained model's
        own, so avoid modifying them in place.
        """
        return MappingProxyType(self._layers)

    @property
    @requires_context
    def captures(self) -> dict[str, list[LayerCapture]]:
        """Captures observed so far this iteration, keyed by layer name.

        Sparse: only layers that actually ran a forward pass this iteration
        have an entry. Cleared automatically at every iteration boundary.
        """
        generation = self._session._iteration_generation
        if generation != self._captures_generation:
            self._captures = {}
            self._captures_generation = generation
        return self._captures

    def last_capture(self, layer_name: str) -> LayerCapture | None:
        """The most recent capture of `layer_name` this iteration, if any.

        Convenience for the common one-forward-pass-per-iteration case; use
        `captures[layer_name]` when a layer may run several times. Returns
        None if the layer did not run this iteration, and raises KeyError if
        `layer_name` is not one of `matched_layer_names`.
        """
        captures = self.captures
        if layer_name not in self._layers:
            raise KeyError(
                f"'{layer_name}' is not a layer selected by layer_inspector; "
                f"selected layers: {list(self._matched_layer_names)}"
            )
        layer_captures = captures.get(layer_name)
        return layer_captures[-1] if layer_captures else None

    def _selects(self, name: str, module: nn.Module) -> bool:
        if self._module_types and isinstance(module, self._module_types):
            return True
        return any(pattern.search(name) for pattern in self._name_patterns)

    def setup(self, session: "Session") -> None:
        model = self.get_dependency("trained_model").model
        matched = {
            name: module
            for name, module in model.named_modules()
            if self._selects(name, module)
        }
        if not matched:
            raise ValueError(
                "layer_inspector matched no layers in the trained model; "
                f"name_patterns={[p.pattern for p in self._name_patterns]}, "
                "module_types="
                f"{[t.__qualname__ for t in self._module_types]}"
            )

        self._session = session
        try:
            for name, module in matched.items():
                self._handles[name] = module.register_forward_hook(
                    self._make_hook(name),
                    with_kwargs=True,
                    always_call=self._always_call,
                )
        except Exception:
            self._release_partial_setup()
            raise

        self._matched_layer_names = tuple(matched.keys())
        self._layers = matched

    def _make_hook(self, layer_name: str):
        def hook(module: nn.Module, args, kwargs, output):
            capture = LayerCapture(
                layer_name=layer_name,
                module_type=type(module).__qualname__,
                input_args=args,
                input_kwargs=dict(kwargs),
                output=output,
                module=module,
            )
            self.captures.setdefault(layer_name, []).append(capture)

        return hook

    def rollback_setup(self, session: "Session") -> None:
        self._release_partial_setup()

    def teardown(self, session: "Session") -> None:
        self._release_partial_setup()

    def _release_partial_setup(self) -> None:
        for handle in self._handles.values():
            handle.remove()
        self._handles = {}
        self._matched_layer_names = ()
        self._layers = {}
        self._session = None
        self._captures = {}
        self._captures_generation = None
