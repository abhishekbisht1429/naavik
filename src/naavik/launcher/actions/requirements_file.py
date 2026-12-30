"""`naavik update-requirements`: the pinned requirements files environments
are built from, made from `pyproject.toml`: the project's default one, and one
for each torch build its hosts need (`config.torch_builds`).

The dependencies are resolved by uv where it is installed, else by the
running Python's pip (for this Python and Linux x86_64 only). Nothing is
installed. The project itself is never given to them, and naavik is never
looked up by name on an index (the name may be another project's): it is the
one `pyproject.toml` gives the address of, else the one running, at the
commit it was installed from.

A file without the header of a made one (`config.generated_requirements`)
was written by hand and is never changed."""

from __future__ import annotations

import importlib.metadata
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name
from packaging.version import InvalidVersion, Version

import naavik
from naavik.distribution import DESCRIBED, NAMES, GitOrigin, distribution_of, framework_pins, git_origin
from naavik.launcher.actions.reporting import Reporter
from naavik.launcher.actions.settings import SettingsPlan, _check_project, _planned, _read_project
from naavik.launcher.config.generated_requirements import (
    COMMAND,
    PYPROJECT,
    Header,
    declared_dependencies,
    dependencies_hash,
    out_of_date,
    read_header,
)
from naavik.launcher.config.python_rules import parse_requires_python
from naavik.launcher.config.requirements import RequirementsError, parse_requirements
from naavik.launcher.config.schema import PROJECT_FILE
from naavik.launcher.config.torch_builds import (
    TORCH_BUILDS,
    build_of_indexes,
    file_of_build,
    index_url,
    name_problem,
    other_indexes,
    pins_problem,
    versions_for,
)
from naavik.launcher.errors import HpcError

DEFAULT_FILE = "requirements/missions.txt"
_OLDEST_PIP = Version("22.2")      # the first with `install --dry-run --report`


@dataclass(frozen=True)
class RequirementsUpdate:
    """The change of the requirements files, before it is made."""

    #: The project's default file (unless written by hand), then one per torch build.
    files: tuple[SettingsPlan, ...]
    #: The project file's, when its `python_packages` does not name them all yet.
    project: SettingsPlan | None
    notes: tuple[str, ...]

    @property
    def plans(self) -> tuple[SettingsPlan, ...]:
        """What would be written."""
        plans = (*self.files, self.project)
        return tuple(plan for plan in plans if plan is not None and plan.before != plan.after)


def _packages(raw: Mapping) -> Mapping:
    packages = raw.get("python_packages")
    return packages if isinstance(packages, Mapping) else {}


def _inside(root: Path, name: str) -> Path:
    path = Path(os.path.realpath(root / name))
    if Path(os.path.realpath(root)) not in path.parents:
        raise HpcError(f"python_packages.requirements_file '{name}' is outside the repository")
    return path


def _bytes(path: Path) -> bytes | None:
    return path.read_bytes() if path.is_file() else None


def _named_builds(packages: Mapping) -> dict[str, str]:
    """Torch build -> its requirements file, as the project file names them."""
    builds = packages.get(TORCH_BUILDS, {})
    if not isinstance(builds, Mapping) or any(name_problem(build) or not isinstance(name, str)
                                              for build, name in builds.items()):
        raise HpcError(f"{PROJECT_FILE}: python_packages.{TORCH_BUILDS} must be a mapping of torch builds to "
                       "requirements files, such as {cu126: requirements/missions-cu126.txt}")
    return dict(builds)


def needs_update(root: Path, torch_build: str | None = None) -> str | None:
    """Why the requirements file of the project at `root`, as it is on disk,
    has to be made or made again; None when it has not. `torch_build`: the
    file of the hosts that name this one."""
    _, _, _, raw = _read_project(root)
    packages = _packages(raw)
    name = packages.get("requirements_file") if torch_build is None else _named_builds(packages).get(torch_build)
    if name is None:
        return (f"{PROJECT_FILE} names no python_packages.requirements_file" if torch_build is None else
                f"{PROJECT_FILE} names no requirements file for the torch build {torch_build}")
    data = _bytes(_inside(root, name))
    if data is None:
        return f"{name} does not exist"
    pyproject = _bytes(Path(root) / PYPROJECT)
    reason = out_of_date(data.decode(), pyproject, packages.get("python_version"))
    if reason is None:
        reason = _another_framework(data.decode(), pyproject)
    return None if reason is None else f"{name} is out of date: {reason}"


@dataclass(frozen=True)
class _File:
    """A requirements file as it is on disk."""

    name: str
    path: Path
    data: bytes | None
    #: Of a made one (blank when it was changed by hand: it is made again whole).
    header: Header | None

    @property
    def text(self) -> str:
        return "" if self.data is None else self.data.decode()

    @property
    def by_hand(self) -> bool:
        return self.data is not None and self.header is None


def _read_file(root: Path, name: str) -> _File:
    path = _inside(root, name)
    data = _bytes(path)
    try:
        header = None if data is None else read_header(data.decode())
    except RequirementsError:
        header = Header("", (), (), "", "")
    return _File(name, path, data, header)


def plan_requirements(root: Path, report: Reporter, *, upgrade: bool = False,
                      extras: tuple[str, ...] | None = None,
                      extra_index_urls: tuple[str, ...] | None = None,
                      torch_builds: tuple[str, ...] = ()) -> RequirementsUpdate:
    """Resolve the project's dependencies: into its default requirements
    file, and into one for each torch build the project names, and each of
    `torch_builds`. `extras`, `extra_index_urls`: None keeps those the
    default file was made with. Without `upgrade` the pins it has (the first
    time: the versions installed here) are kept where they can be; a
    build's file has the default one's versions where its index has them."""
    for build in torch_builds:
        if problem := name_problem(build):
            raise HpcError(f"--torch-build {problem}")
    path, text, sha256, raw = _read_project(root)
    packages = _packages(raw)
    default_name = packages.get("requirements_file") or DEFAULT_FILE
    named = _named_builds(packages)
    default = _read_file(root, default_name)
    builds = {build: _read_file(root, named.get(build) or file_of_build(default_name, build))
              for build in dict.fromkeys((*named, *torch_builds))}
    for file in (*(builds[build] for build in torch_builds), *(() if builds else (default,))):
        if file.by_hand:
            raise HpcError(f"{file.name} was not made by `{COMMAND}`, so it is left as it is "
                           "(to have it made, move it away first)")
    notes = [f"{file.name} was not made by `{COMMAND}`, so it is left as it is"
             for file in (default, *builds.values()) if file.by_hand]
    pyproject = _bytes(Path(root) / PYPROJECT)
    python_version = packages.get("python_version") or _running_version(pyproject)
    if not isinstance(python_version, str):
        raise HpcError(f"{PROJECT_FILE}: python_packages.python_version must be a quoted string")
    header = next((file.header for file in (default, *builds.values()) if file.header is not None), None)
    extras = extras if extras is not None else header.extras if header else ()
    urls = extra_index_urls if extra_index_urls is not None else header.extra_index_urls if header else ()
    if default.by_hand:                              # those of a build's file: its own index is not the others'
        urls = other_indexes(urls)
    for url in urls:
        _refuse_credentials(url)
    framework_from = (raw.get("code") or {}).get("framework_from", "installed")
    try:
        dependencies = declared_dependencies(pyproject, extras)
        wanted = _with_framework(dependencies, notes) if framework_from == "installed" else dependencies
    except RequirementsError as error:
        raise HpcError(str(error)) from None

    def made(file: _File, build: str | None, urls: tuple[str, ...], preferred: dict[str, str]) -> SettingsPlan:
        resolver, pins = _resolve(wanted, python_version, urls, build, preferred, report, notes)
        head = Header(python_version, tuple(extras), tuple(urls), resolver, dependencies_hash(dependencies))
        after = "\n".join([*head.lines(), *(f"--extra-index-url {url}" for url in urls), *sorted(pins)]) + "\n"
        _check(after, file.name, framework_from, build, torch_expected=file is not default)
        return SettingsPlan(str(file.path), None if file.data is None else _sha256(file.data), file.text, after)

    plans, default_text = [], default.text
    if not default.by_hand:
        preferred = {} if upgrade else _pinned(default.text) if default.data is not None else _installed()
        plans.append(made(default, build_of_indexes(urls), tuple(urls), preferred))
        default_text = plans[0].after
        notes += _differences(default_text)
    for build, file in builds.items():
        if file.by_hand:
            continue
        own = {} if upgrade else _pinned(file.text)
        plans.append(made(file, build, (index_url(build), *other_indexes(urls)),
                          {**own, **versions_for(_pinned(default_text), build)}))
        notes += _torch_chosen(plans[-1].after, file.name, build, default_text)
    missing = [(("python_packages", key), value, False)
               for key, value in (("requirements_file", default_name), ("python_version", python_version))
               if key not in packages]
    missing += [(("python_packages", TORCH_BUILDS, build), file.name, False)
                for build, file in builds.items() if build not in named]
    project = _planned(path, text, sha256, raw, missing, _check_project) if missing else None
    return RequirementsUpdate(tuple(plans), project, tuple(notes))


def _sha256(data: bytes) -> str:
    import hashlib

    return hashlib.sha256(data).hexdigest()


def _running_version(pyproject: bytes | None) -> str:
    """The running Python's X.Y, if `requires-python` allows it."""
    import tomllib

    try:
        project = tomllib.loads((pyproject or b"").decode()).get("project", {})
        wanted, problem = parse_requires_python(project.get("requires-python"))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError, AttributeError):
        wanted, problem = None, None                 # reading the dependencies says so
    running = platform.python_version()
    if problem:
        raise HpcError(problem)
    if wanted is not None and not wanted.contains(running, prereleases=True):
        raise HpcError(f"{PYPROJECT} requires Python {wanted}, and this is {running}: set "
                       f"python_packages.python_version in {PROJECT_FILE}")
    return f"{sys.version_info.major}.{sys.version_info.minor}"


# naavik itself ---------------------------------------------------------------------------


def _is_framework(requirement: Requirement) -> bool:
    return canonicalize_name(requirement.name) in NAMES


def _with_framework(dependencies: tuple[str, ...], notes: list[str]) -> tuple[str, ...]:
    """`dependencies` with naavik as one address: those that only give a range
    are dropped (an index must not be asked for the name)."""
    parsed = [Requirement(text) for text in dependencies]
    mine = [item for item in parsed if _is_framework(item)]
    others = tuple(text for text, item in zip(dependencies, parsed) if not _is_framework(item))
    addressed = [item for item in mine if item.url is not None]
    extras = sorted({extra for item in mine for extra in item.extras})
    if addressed:
        if len({item.url for item in addressed}) > 1:
            raise HpcError(f"{PYPROJECT} gives more than one address of naavik")
        item = addressed[0]
        return (*others, _address(item.name, extras, item.url))
    name, version, url = _running_framework()
    for item in mine:
        if not item.specifier.contains(version, prereleases=True):
            raise HpcError(f"{PYPROJECT} requires {item}, and the naavik running is {version}")
    if url.startswith("git+ssh:"):
        notes.append(f"naavik is pinned at {url}: every host that builds needs SSH access to it (else give an "
                     f"address it can read in {PYPROJECT})")
    return (*others, _address(name, extras, url))


def _another_framework(text: str, pyproject: bytes | None) -> str | None:
    """Why a made file's naavik is not the one running, where making it again
    would pin that one (`pyproject.toml` gives no address of naavik)."""
    running = _running_origin()
    try:
        header = read_header(text)
        if header is None or running is None:
            return None
        mine = [item for item in map(Requirement, declared_dependencies(pyproject, header.extras))
                if _is_framework(item)]
        pins = framework_pins(parse_requirements(text, ""))
    except RequirementsError:
        return None                                  # compiling says what is wrong with it
    if any(item.url is not None for item in mine) or len(pins) != 1 or running.commit in (pins[0].url or ""):
        return None
    return f"it pins another naavik than the one running ({running.commit[:12]})"


def _running_distribution():
    return distribution_of(Path(naavik.__file__).resolve().parent)


def _running_origin() -> GitOrigin | None:
    """The Git address a host could install the naavik running from."""
    distribution = _running_distribution()
    origin = git_origin(distribution) if distribution is not None else None
    return None if origin is None or urlsplit(origin.url).scheme in ("", "file") else origin


def _address(name: str, extras: list[str], url: str) -> str:
    return f"{name}{'[' + ','.join(extras) + ']' if extras else ''} @ {url}"


def _running_framework() -> tuple[str, str, str]:
    """(name, version, pinned address) of the naavik running, from how it
    was installed."""
    origin = _running_origin()
    if origin is None:
        raise HpcError(f"the naavik running was not installed from a Git address, so a host could not install the "
                       f"same one: give its address in {PYPROJECT} (naavik @ git+https://...@<commit>), or install "
                       "it here from a pushed commit")
    distribution = _running_distribution()
    subdirectory = f"#subdirectory={origin.subdirectory}" if origin.subdirectory else ""
    return distribution.metadata["Name"], distribution.version, f"git+{origin.url}@{origin.commit}{subdirectory}"


# Resolving -------------------------------------------------------------------------------


def _installed() -> dict[str, str]:
    """The versions installed here that an index has (by name)."""
    return {canonicalize_name(item.metadata["Name"]): item.version
            for item in importlib.metadata.distributions()
            if item.metadata["Name"] and item.read_text("direct_url.json") is None and _is_version(item.version)}


def _is_version(text: str) -> bool:
    try:
        Version(text)
    except (InvalidVersion, TypeError):
        return False
    return True


def _pinned(text: str) -> dict[str, str]:
    try:
        return {pin.name: pin.version for pin in parse_requirements(text, "").pins if pin.version is not None}
    except RequirementsError:
        return {}


def _resolve(wanted, python_version, urls, build, preferred, report, notes) -> tuple[str, list[str]]:
    """(the tool, the pinned lines), with torch of `build` (None: the default one)."""
    preferred = {name: version for name, version in preferred.items() if name not in NAMES}
    if build is not None:
        preferred = versions_for(preferred, build)
    what = "the dependencies" if build is None else f"the dependencies with the torch build {build}"
    uv = _uv()
    if uv is not None:
        report.progress(f"resolving {what} with uv")
        return "uv", _with_uv(uv, wanted, python_version, urls, build, preferred)
    reason = _why_not_pip(python_version)
    if reason is not None:
        raise HpcError(f"the dependencies cannot be resolved here: uv is not installed (pip install uv), and "
                       f"{reason}")
    report.progress(f"resolving {what} with pip, as uv is not installed (it may download large packages "
                    "to read what they need; nothing is installed)")
    return "pip", _with_pip(wanted, urls, preferred, notes)


def _uv() -> str | None:
    beside = Path(sys.executable).parent / "uv"
    return str(beside) if os.access(beside, os.X_OK) else shutil.which("uv")


def _run(command: list[str], folder: str) -> subprocess.CompletedProcess:
    return subprocess.run(command, cwd=folder, capture_output=True, text=True, check=False)


def _failed(tool: str, result: subprocess.CompletedProcess) -> HpcError:
    return HpcError(f"{tool} could not resolve the dependencies of {PYPROJECT}:\n{result.stderr.strip()[-2000:]}")


def _write(folder: str, name: str, lines) -> str:
    path = os.path.join(folder, name)
    Path(path).write_text("".join(f"{line}\n" for line in lines))
    return path


def _indexes(urls) -> list[str]:
    return [item for url in urls for item in ("--extra-index-url", url)]


def _with_uv(uv, wanted, python_version, urls, build, preferred) -> list[str]:
    with tempfile.TemporaryDirectory() as folder:
        asked = _write(folder, "asked.in", wanted)
        # The pins an output file holds are kept where they can be.
        pins = _write(folder, "pins.txt", (f"{name}=={version}" for name, version in preferred.items()))
        result = _run([uv, "pip", "compile", asked, "--output-file", pins, "--python", sys.executable,
                       "--python-version", python_version, "--python-platform", "linux", "--no-header",
                       "--no-annotate", "--quiet", *_indexes(urls),
                       *(["--index-strategy", "unsafe-best-match"] if urls else []),
                       # torch from its build's index only: the newest one may be on another.
                       *(["--torch-backend", build] if build is not None else [])], folder)
        if result.returncode != 0:
            raise _failed("uv", result)
        return [line for line in Path(pins).read_text().splitlines() if line.strip() and not line.startswith("#")]


def _why_not_pip(python_version: str) -> str | None:
    running = platform.python_version()
    if python_version not in (running, f"{sys.version_info.major}.{sys.version_info.minor}"):
        return f"pip resolves only for the Python running ({running}), not {python_version}"
    if sys.platform != "linux" or platform.machine() != "x86_64":
        return "pip resolves only for this machine, which is not Linux x86_64"
    result = _run([sys.executable, "-m", "pip", "--version"], tempfile.gettempdir())
    found = result.stdout.split()[1:2]
    if result.returncode != 0 or not found or not _is_version(found[0]):
        return "this Python has no pip"
    return f"pip {found[0]} is older than {_OLDEST_PIP}" if Version(found[0]) < _OLDEST_PIP else None


def _with_pip(wanted, urls, preferred, notes) -> list[str]:
    with tempfile.TemporaryDirectory() as folder:
        asked = _write(folder, "asked.txt", wanted)
        kept = _write(folder, "kept.txt", (f"{name}=={version}" for name, version in preferred.items()))
        made = os.path.join(folder, "report.json")
        command = [sys.executable, "-m", "pip", "install", "--dry-run", "--ignore-installed", "--no-input",
                   "--disable-pip-version-check", "--quiet", "--report", made, "-r", asked, *_indexes(urls)]
        result = _run([*command, "-c", kept], folder) if preferred else _run(command, folder)
        if result.returncode != 0 and preferred:
            # pip takes versions to keep as rules, not as preferences.
            result = _run(command, folder)
            if result.returncode == 0:
                notes.append("the versions installed or pinned so far cannot all be kept; pip chose without them")
        if result.returncode != 0:
            raise _failed("pip", result)
        return [_reported(item) for item in json.loads(Path(made).read_text())["install"]]


def _reported(item: dict) -> str:
    """The pin of a package in pip's report."""
    name, version = item["metadata"]["name"], item["metadata"]["version"]
    if not item.get("is_direct"):
        return f"{name}=={version}"
    origin = item["download_info"]
    subdirectory = f"#subdirectory={origin['subdirectory']}" if origin.get("subdirectory") else ""
    if "vcs_info" in origin:
        info = origin["vcs_info"]
        return f"{name} @ {info['vcs']}+{origin['url']}@{info['commit_id']}{subdirectory}"
    sha256 = ((origin.get("archive_info") or {}).get("hashes") or {}).get("sha256")
    if sha256 is None:
        raise HpcError(f"{name} comes from {origin.get('url')}, which a host could not install")
    return f"{name} @ {origin['url']}#sha256={sha256}"


# Checking --------------------------------------------------------------------------------


def _refuse_credentials(url: str) -> None:
    parts = urlsplit(url.removeprefix("git+"))
    if parts.password or (parts.username and parts.scheme in ("http", "https")):
        raise HpcError(f"the address of {parts.hostname} holds a name or password, which would be written to the "
                       "requirements file: leave it out")


def _check(text: str, name: str, framework_from: str, build: str | None, *, torch_expected: bool) -> None:
    """Refuse what a launch would. `torch_expected`: not only a project that
    happens to list the index of `build`."""
    try:
        requirements = parse_requirements(text, name)
    except RequirementsError as error:
        raise HpcError(f"the resolved requirements cannot be used:\n{error}") from None
    for pin in requirements.pins:
        if pin.url is not None:
            _refuse_credentials(pin.url)
    pins = framework_pins(requirements)
    if framework_from == "installed" and len(pins) != 1:
        raise HpcError(f"the resolved requirements must hold {DESCRIBED} exactly once")
    if framework_from != "installed" and pins:
        raise HpcError(f"code.framework_from is {framework_from}, but a dependency needs {pins[0].name}")
    if (build is not None and (torch_expected or requirements.pins_named("torch"))
            and (problem := pins_problem(requirements, build))):
        raise HpcError(f"{name} would not install the torch build {build}: {problem}. Either {index_url(build)} has "
                       f"no torch that {PYPROJECT} allows, or pip preferred a newer one from another index "
                       "(uv does not: pip install uv)")


def _differences(text: str) -> list[str]:
    """What is pinned at another version than is installed here, as a note."""
    here = _installed()
    differ = [f"{name} {here[name]} -> {version}" for name, version in _pinned(text).items()
              if name in here and Version(here[name]) != Version(version)]
    return [f"pinned at another version than is installed here: {', '.join(differ)}"] if differ else []


def _torch_chosen(text: str, name: str, build: str, default_text: str) -> list[str]:
    """Which torch a build's file has, where its index does not have the default file's version."""
    torch, default = _pinned(text).get("torch"), _pinned(default_text).get("torch")
    if torch is None or default is None or Version(torch).public == Version(default).public:
        return []
    return [f"{name} pins torch {torch}, and the project's default file torch {default}: the hosts "
            f"of the build {build} run another version"]
