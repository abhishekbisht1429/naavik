"""The launcher's kinds of config file, for the repository's graph
(`naavik.config_files.graph`): mission files and the project file, and the
paths each names.

The paths are read from the file as written, after its earlier names are
read as the current ones (`names.mission_file_from_earlier`,
`project_file_from_earlier`), not by `parse_mission_file`: that validates
the whole file and stops at its problems, and the graph must still show
what a file with problems names. Where a path is written is said in the
current names, or not at all for a file that uses earlier ones.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from naavik.config_files.campaigns import CAMPAIGN_FILES
from naavik.config_files.graph import (
    INSTALLS,
    MISSION,
    PROJECT,
    RUNS,
    USES_PROJECT,
    ConfigFileKind,
    NamedFile,
)
from naavik.launcher.config.names import mission_file_from_earlier, project_file_from_earlier
from naavik.launcher.config.schema import PROJECT_FILE
from naavik.launcher.config.torch_builds import TORCH_BUILDS


def is_mission_mapping(top: Any) -> bool:
    """Whether a file's YAML `top` is a mission file's: it lists `jobs`
    (earlier: `groups`)."""
    return isinstance(top, Mapping) and isinstance(top.get("jobs", top.get("groups")), Mapping)


class _Paths:
    """The paths one file names, each where it is written."""

    def __init__(self, renamed: bool) -> None:
        self.renamed = renamed
        self.found: list[NamedFile] = []

    def add(self, relation, value: Any, *at: str | int) -> None:
        if isinstance(value, str) and value:
            self.found.append(NamedFile(relation, value, None if self.renamed else at))

    def requirements(self, top: Mapping) -> None:
        packages = top.get("python_packages")
        if isinstance(packages, Mapping):
            self.add(INSTALLS, packages.get("requirements_file"), "python_packages", "requirements_file")
            builds = packages.get(TORCH_BUILDS)
            for build, file in (builds.items() if isinstance(builds, Mapping) else ()):
                self.add(INSTALLS, file, "python_packages", TORCH_BUILDS, str(build))


class _MissionFiles:
    name = MISSION

    def recognizes(self, path: str, top: Any) -> bool:
        return path != PROJECT_FILE and is_mission_mapping(top)

    def references(self, path: str, top: Any) -> list[NamedFile]:
        mission, renamed, _ = mission_file_from_earlier(top, path)
        paths = _Paths(bool(renamed))
        base = mission.get("base")
        if isinstance(base, Mapping):
            paths.add(RUNS, base.get("config_file"), "base", "config_file")
        jobs = mission.get("jobs")
        for job_name, job in (jobs.items() if isinstance(jobs, Mapping) else ()):
            recipes = job.get("recipes") if isinstance(job, Mapping) else None
            for index, recipe in enumerate(recipes if isinstance(recipes, list) else ()):
                if not isinstance(recipe, Mapping):
                    continue
                at = ("jobs", str(job_name), "recipes", index)
                paths.add(RUNS, recipe.get("config_file"), *at, "config_file")
                configs = recipe.get("config_files")
                for position, config in enumerate(configs if isinstance(configs, list) else ()):
                    paths.add(RUNS, config, *at, "config_files", position)
        paths.add(USES_PROJECT, mission.get("project_file"), "project_file")
        paths.requirements(mission)
        return paths.found

    def declared_name(self, path: str, top: Any) -> str | None:
        """Its `name` (None: it gives none as text; loading it says what is wrong)."""
        mission, _, _ = mission_file_from_earlier(top, path)
        name = mission.get("name") if isinstance(mission, Mapping) else None
        return name if isinstance(name, str) and name else None


class _ProjectFile:
    name = PROJECT

    def recognizes(self, path: str, top: Any) -> bool:
        return path == PROJECT_FILE

    def references(self, path: str, top: Any) -> list[NamedFile]:
        project, renamed, _ = project_file_from_earlier(top, path)
        paths = _Paths(bool(renamed))
        if isinstance(project, Mapping):
            paths.requirements(project)
        return paths.found

    def declared_name(self, path: str, top: Any) -> str | None:
        return None


MISSION_FILES: ConfigFileKind = _MissionFiles()
PROJECT_FILES: ConfigFileKind = _ProjectFile()
#: The kinds of a repository's config files besides sessions and fragments.
REPOSITORY_KINDS: tuple[ConfigFileKind, ...] = (MISSION_FILES, PROJECT_FILES, CAMPAIGN_FILES)
