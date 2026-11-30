"""New config files, where the project says (`naavik-project.yaml`'s
`layout`, `launcher.config.schema.Layout`)."""

from __future__ import annotations

import os
from collections.abc import Callable, Mapping
from pathlib import Path

from naavik.config_files.loading import ConfigSource

from naavik.launcher.config.schema import Layout


def project_layout(root: str | os.PathLike) -> Layout:
    """The layout of the project whose repository holds `root`: its project
    file's `layout`, the documented defaults without one (or without a
    project file). Raises what reading the project file raises."""
    import yaml

    from naavik.launcher.config.schema import PROJECT_FILE, parse_project
    from naavik.launcher.ports.repository import GitRepository

    project_file = Path(GitRepository(root).root) / PROJECT_FILE
    if not project_file.is_file():
        return Layout()
    return parse_project(yaml.safe_load(project_file.read_text(encoding="utf-8")), PROJECT_FILE).layout


def new_session_file(root: str | os.PathLike, name: str, session_config: Mapping, *,
                     session_type: str | None = None,
                     may_write: Callable[[str], None] | None = None) -> ConfigSource:
    """Write a new session file in the project's `layout.sessions` folder:
    `<name>.yaml` (`name` may hold folders, `vit/base`), holding the
    `session_type` (unless training) and `session_config`. Refused
    (PlanError), writing nothing, for a name leaving the folder,
    an unregistered session type, a `session_config` the session would
    refuse (`normalize_session_config`), or an existing file.
    `may_write(file)` raises for a file the caller may not write (asked
    before writing). Returns the file written, with its content's hash."""
    from naavik.config_files import writing
    from naavik.launcher.errors import PlanError, Problem
    from naavik.launcher.ports.repository import GitRepository
    from naavik.session.config import TRAINING_SESSION_TYPE, normalize_session_config, normalize_session_type
    from naavik.session.registry import registered_session_types

    parts = name.removesuffix(".yaml").split("/") if isinstance(name, str) else []
    if not parts or any(part in ("", ".", "..") for part in parts) or name.startswith("/"):
        raise PlanError([Problem(f"a new session's name is a file name inside the sessions folder, "
                                 f"with '/' between folders (such as 'vit/base'); got {name!r}")])
    kind = normalize_session_type(session_type or TRAINING_SESSION_TYPE)
    if kind not in registered_session_types():
        raise PlanError([Problem(f"session_type {kind!r} is not registered; registered: "
                                 f"{', '.join(registered_session_types())}")])
    try:
        normalize_session_config(session_config)        # what building would refuse
    except (TypeError, ValueError) as error:
        raise PlanError([Problem(f"session_config: {error}")]) from None
    repository = Path(GitRepository(root).root)
    target = repository / project_layout(repository).sessions / Path(*parts[:-1], f"{parts[-1]}.yaml")
    if target.exists():
        raise PlanError([Problem(f"{target} already exists; a new session never replaces a file")])
    content = ({} if kind == TRAINING_SESSION_TYPE else {"session_type": kind}) | {
        "session_config": dict(session_config)}
    if may_write is not None:
        may_write(str(target))
    target.parent.mkdir(parents=True, exist_ok=True)
    return ConfigSource(str(target), writing.replace_file(str(target), writing.mapping_text(content), None),
                        None)
