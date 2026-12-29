"""`python -m naavik.launcher.evaluate INPUT OUTPUT`: check a
batch's task configs with the batch's own code.

Run by `validate`, `render`, and `launch` in a separate process whose
`PYTHONPATH` is the batch's exported tree (`launcher/ports/source_tree.py`),
so the code checked is the code that will run. INPUT is JSON `{"tasks":
[{"name", "config"}], "import_root"}` (a task's config file: `{"sessions":
[...]}`; `import_root`, the repository whose checkpoints a session's
imports are read from, as the session canvas reads them);
OUTPUT receives `{"framework": {...}, "tasks": {name: {"problems": [...],
"notes": [...], "requirements": [...], "distributions": [...], "defaults":
[...]}}}`, a
requirement being the data a planned component declares (`naavik.data`):
`{"session", "component", "class", "requirement", "path", "location"}`; a
distribution, an optional Python distribution one needs
(`Component.optional_distributions`): `{"session", "component", "name",
"extra"}`; `defaults`, per session (null for one with problems), what this
code fills in where the session says nothing: `{"session_config": {setting:
default}, "components": {implementation: {setting: default}}}`, which a
launch's receipt keeps so that what ran can be compared later whatever the
code has become. Output goes to
a file: what the project's imports print cannot corrupt it.
"""

from __future__ import annotations

import json
import sys


def evaluate(tasks: list[dict], import_root: str | None = None) -> dict:
    from pathlib import Path

    from naavik.runs.facts import framework_facts
    from naavik.session import check_session_config

    results = {}
    for task in tasks:
        problems, notes, requirements, distributions, defaults = [], [], [], [], []
        sessions = (task.get("config") or {}).get("sessions") or []
        for index, session in enumerate(sessions):
            where = f"session {index}: " if len(sessions) > 1 else ""
            check = check_session_config(session, import_root=Path(import_root) if import_root else None)
            problems += [where + problem for problem in check.problems]
            notes += [where + note for note in check.notes]
            defaults.append(None if check.problems else _defaults(check.components, session))
            if check.problems:
                continue
            found, data_problems = _requirements(check.components, index)
            requirements += found
            problems += [where + problem for problem in data_problems]
            distributions += [{"session": index, "component": planned.name, "name": needed.name,
                               "extra": needed.extra}
                              for planned in check.components
                              for needed in planned.component_class.optional_distributions]
        results[task["name"]] = {"problems": problems, "notes": notes,
                                 "requirements": requirements, "distributions": distributions,
                                 "defaults": defaults}
    return {"framework": framework_facts(), "tasks": results}


def _defaults(components, session) -> dict:
    """What this code fills in where `session` says nothing: `session_config`'s
    own defaults, and each planned component's, by its implementation's name
    (as the catalog gives them: `schema_defaults` of its entry's schema). Only
    what JSON can say is kept."""
    from naavik.components.catalog import component_entry
    from naavik.components.json_schema import schema_defaults
    from naavik.components.naming import implementation_of
    from naavik.launcher.framework import session_type_of
    from naavik.session.config import describe_session_config

    try:
        session_type = session_type_of(session)
    except (TypeError, ValueError):
        session_type = None
    found = {}
    for planned in components:
        implementation = implementation_of(planned.name)
        if implementation in found or session_type is None:
            continue
        try:
            found[implementation] = _plain(schema_defaults(component_entry(implementation, session_type).config_schema))
        except (KeyError, ValueError):
            continue
    return {"session_config": _plain(dict(describe_session_config().optional)), "components": found}


def _plain(defaults: dict) -> dict:
    """`defaults` without those JSON cannot say as they are."""
    kept = {}
    for key, value in defaults.items():
        try:
            if json.loads(json.dumps(value)) == value:
                kept[key] = value
        except (TypeError, ValueError):
            continue
    return kept


def _requirements(components, session: int) -> tuple[list[dict], list[str]]:
    """The data each planned component declares."""
    from naavik.data import DataError, requirements_of

    found, problems = [], []
    for planned in components:
        cls = planned.component_class
        try:
            located = requirements_of(cls, planned.config)
        except (DataError, TypeError, ValueError) as error:
            problems.append(f"{planned.name}: its data requirements: {error}")
            continue
        for item in located:
            found.append({"session": session, "component": planned.name,
                          "class": f"{cls.__module__}.{cls.__qualname__}",
                          "requirement": item.requirement.as_json(),
                          "path": item.path, "location": item.location})
    return found, problems


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 2:
        print("usage: python -m naavik.launcher.evaluate INPUT OUTPUT", file=sys.stderr)
        return 2
    with open(argv[0]) as handle:
        given = json.load(handle)
    result = evaluate(given["tasks"], given.get("import_root"))
    with open(argv[1], "w") as handle:
        json.dump(result, handle)
    return 0


if __name__ == "__main__":
    sys.exit(main())
