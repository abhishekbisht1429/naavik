"""The repository's config files as documents.

- `loading`: reading a session file and the fragments it includes (merged,
  each value's source recorded); the names below are re-exported from it,
  as `naavik.config_files` has always offered them.
- `writing`: changing a YAML file the way a person would (comments and text
  kept), never over a file changed since it was read.
- `address`: one value of a session config, named as mission files name it.
- `edits`: a session config edited as a base file plus overrides.
- `interpolation`: what `${...}` may mean in a config: path placeholders,
  and the refusal of everything else.
- `errors`: what reading a config file raises.

`loading`, `interpolation` and `errors` import nothing of naavik outside
them. `writing`, `address` and `edits`
are imported by their own names (`from naavik.config_files import edits`):
they use the launcher's located problems (`launcher.errors`), and `address`
and `edits` the component layout (through `launcher.framework`), which
importing this package must not pull in.
"""

from naavik.config_files.errors import ConfigFileError
from naavik.config_files.interpolation import (
    PathPlaceholder,
    UnfilledPathError,
    check_no_interpolation,
    fill_paths,
    path_placeholders,
    unescape,
)
from naavik.config_files.loading import (
    INCLUDE_COMPONENTS_KEY,
    INCLUDE_FILE_KEY,
    INCLUDES_KEY,
    SESSION_CONFIG_KEY,
    SESSIONS_KEY,
    SOURCES_FILE,
    ConfigReader,
    ConfigSource,
    LoadedConfig,
    LoadedSession,
    LocalFiles,
    RepositoryFiles,
    SessionsListWarning,
    SharedSettings,
    load_config,
    load_session,
    read_yaml,
    shared_settings_problem,
    sources_document,
    write_config_sources,
)

__all__ = [
    "INCLUDE_COMPONENTS_KEY",
    "INCLUDE_FILE_KEY",
    "INCLUDES_KEY",
    "SESSION_CONFIG_KEY",
    "SESSIONS_KEY",
    "SOURCES_FILE",
    "ConfigFileError",
    "ConfigReader",
    "ConfigSource",
    "LoadedConfig",
    "LoadedSession",
    "LocalFiles",
    "RepositoryFiles",
    "PathPlaceholder",
    "SessionsListWarning",
    "SharedSettings",
    "UnfilledPathError",
    "check_no_interpolation",
    "fill_paths",
    "load_config",
    "load_session",
    "path_placeholders",
    "read_yaml",
    "shared_settings_problem",
    "sources_document",
    "unescape",
    "write_config_sources",
]
