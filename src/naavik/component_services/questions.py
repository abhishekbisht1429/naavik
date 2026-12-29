"""The questions a components process answers, about the components a
package registers and the sessions built from them:

- `catalog`: every component, role and event type of a session type
  (`naavik.components.catalog`);
- `execution_graph`: the execution graph a session config would build
  (`naavik.session.plan_execution_graph`);
- `check_sessions`: what each of some sessions' checks says
  (`naavik.session.check_session_config`);
- `importable_components`: what an import may take from a checkpoint
  (`naavik.session.imports.importable_components`);
- `check_component`: what a component says of its configuration values.

A question is JSON: `{"question", ...its arguments}`; its answer
(`answer`) is `{"answer": ...}`, `{"error": message}` when the components
package cannot be imported, or `{"refused": message}` when the question's
own function refuses its arguments.

Each question imports the components package it names (a session's
`session_config.components_package`), so it is asked of the process for
that package (`parts`): a question about sessions naming several is asked
in parts, one per package, and their answers joined (`joined`).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence


def _not_imported(components_package: str | None) -> dict | None:
    """`components_package` imported (none given: nothing is); the answer
    saying why it cannot be, else None."""
    if components_package:
        from naavik.util import import_all_modules

        try:
            import_all_modules(components_package)
        except ImportError as error:
            return {"error": f"cannot import the components package {components_package}: {error}"}
    return None


def _catalog(session_type: str, components_package: str | None) -> dict:
    from naavik.components.catalog import component_catalog, event_catalog, role_catalog

    if refused := _not_imported(components_package):
        return refused
    return {"answer": {
        "components": [entry.as_json() for entry in component_catalog(session_type)],
        "roles": [entry.as_json() for entry in role_catalog(session_type)],
        "events": [entry.as_json() for entry in event_catalog()],
    }}


def _execution_graph(config: Mapping, session_type: str | None,
                     keep_invalid_components: bool = False,
                     preview_imports: bool = False,
                     launch_checkpoints: Mapping[str, Mapping[str, str]] | None = None) -> dict:
    from pathlib import Path

    from naavik.session import plan_execution_graph as plan
    from naavik.session.components import ImportsNotPlanned

    try:
        graph = plan(config, session_type, keep_invalid_components=keep_invalid_components,
                     import_root=Path.cwd() if preview_imports else None, launch_checkpoints=launch_checkpoints)
    except ImportError as error:
        return {"error": f"cannot import the session's components package: {error}"}
    except ImportsNotPlanned as reason:
        return {"refused": f"not planned: {reason}"}
    except Exception as error:      # what building would raise
        return {"refused": str(error)}
    return {"answer": graph.as_json()}


def _check_sessions(sessions: Mapping[str, Mapping]) -> dict:
    from naavik.session import check_session_config

    return {"answer": {name: list(check_session_config(config).problems)
                       for name, config in sessions.items()}}


def _importable_components(checkpoint: str, launch_checkpoints: Mapping[str, Mapping[str, str]] | None,
                           session_type: str, components_package: str | None) -> dict:
    from dataclasses import asdict
    from pathlib import Path

    from naavik.components.registry import component_registry
    from naavik.session.checkpoint_previews import CheckpointAtLaunch, previewed_checkpoint
    from naavik.session.imports import checkpoint_manifest, importable_components

    if refused := _not_imported(components_package):
        return refused
    found: dict = {"components": [], "problem": None, "at_launch": None}
    try:
        manifest = checkpoint_manifest(previewed_checkpoint(checkpoint, Path.cwd(), launch_checkpoints),
                                       "import_components")
        found["components"] = [asdict(item) for item in importable_components(manifest, component_registry(session_type))]
    except CheckpointAtLaunch as reason:
        found["at_launch"] = str(reason)
    except (KeyError, OSError, ValueError) as error:        # not here, or not a checkpoint an import reads
        found["problem"] = str(error)
    return {"answer": found}


def _check_component(component: str, values: Mapping, session_type: str,
                     components_package: str | None) -> dict:
    from naavik.components.config_schema import component_config_problems
    from naavik.components.registry import component_registry

    if refused := _not_imported(components_package):
        return refused
    registry = component_registry(session_type)
    if component not in registry:
        return {"answer": [f"no component {component!r} is registered for {session_type} sessions"]}
    return {"answer": list(component_config_problems(registry[component], values))}


def _optional_catalog(session_type: str) -> dict:
    """The optional built-ins (`catalog.optional_component_catalog`): naavik's
    own, the same for every project, so asked of a process of its own (their
    packages are not imported into a project's components process)."""
    from naavik.components.catalog import optional_component_catalog

    return {"answer": [entry.as_json() for entry in optional_component_catalog(session_type)]}


_QUESTIONS = {"catalog": _catalog, "execution_graph": _execution_graph,
              "check_sessions": _check_sessions, "check_component": _check_component,
              "importable_components": _importable_components,
              "optional_catalog": _optional_catalog}


def answer(request: Mapping) -> dict:
    """The answer to `request` (a question and its arguments), with what
    this process has imported."""
    arguments = {key: value for key, value in request.items() if key != "question"}
    return _QUESTIONS[request["question"]](**arguments)


def _package_of(config) -> str | None:
    """The components package a session config names; None when it names
    none that could be imported (the question then refuses it, importing
    nothing)."""
    settings = config.get("session_config") if isinstance(config, Mapping) else None
    package = settings.get("components_package") if isinstance(settings, Mapping) else None
    return package if isinstance(package, str) and package else None


def parts(request: Mapping) -> list[tuple[str | None, dict]]:
    """`request` as (components package, the question asked of its process),
    one per package it imports, in the order its sessions are given."""
    question = request["question"]
    if question == "check_sessions":
        grouped: dict[str | None, dict] = {}
        for name, config in request["sessions"].items():
            grouped.setdefault(_package_of(config), {})[name] = config
        return [(package, {**request, "sessions": sessions}) for package, sessions in grouped.items()]
    if question == "execution_graph":
        return [(_package_of(request["config"]), dict(request))]
    return [(request.get("components_package") or None, dict(request))]


def joined(request: Mapping, answers: Sequence[dict]) -> dict:
    """The answer to `request` from the answers to its `parts`: the first
    that is not an answer (an error, a refusal), else the parts' answers
    together (the sessions in the order they were given)."""
    for given in answers:
        if "answer" not in given:
            return given
    if len(answers) == 1:
        return answers[0]
    found = {name: problems for given in answers for name, problems in given["answer"].items()}
    return {"answer": {name: found[name] for name in request["sessions"]}}
