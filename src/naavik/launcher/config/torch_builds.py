"""Torch builds: the same torch version compiled for different GPUs.

PyTorch publishes each release several times, one build per CUDA version
(`cu126`, `cu130`, ...) and one for the CPU (`cpu`), each on an index of its
own; the build is the version's local part (`2.13.0+cu126`). A build only runs
on the GPUs it has kernels for, so which one is installed is the host's to say
(`python_environment`'s `torch_build`), and the project has a pinned
requirements file for each (`python_packages.torch_builds`)."""

from __future__ import annotations

import posixpath
import re
from collections.abc import Iterable, Mapping

from packaging.version import Version

from naavik.launcher.config.requirements import Requirements

#: The host's setting, and the project's.
TORCH_BUILD, TORCH_BUILDS = "torch_build", "torch_builds"
#: The packages PyTorch publishes once per build, with the build in their version.
PACKAGES = ("torch", "torchvision", "torchaudio")
#: What the names of the CUDA libraries torch installs start with.
_LIBRARIES = ("nvidia-", "cuda-")
_INDEX = "https://download.pytorch.org/whl/"
_NAME = re.compile(r"\A[a-z][a-z0-9]*(?:\.[a-z0-9]+)*\Z")


def name_problem(build: object) -> str | None:
    """Why `build` is not the name of a torch build; None when it is one."""
    if isinstance(build, str) and _NAME.match(build):
        return None
    return f"must be the name of a torch build, such as cu126 (the part after '+' in torch 2.13.0+cu126); got {build!r}"


def index_url(build: str) -> str:
    """PyTorch's package index of `build`."""
    return _INDEX + build


def build_of_indexes(urls: Iterable[str]) -> str | None:
    """The build whose index is among `urls`; None: none of them is one."""
    for url in urls:
        build = url.rstrip("/").removeprefix(_INDEX)
        if build != url.rstrip("/") and name_problem(build) is None:
            return build
    return None


def other_indexes(urls: Iterable[str]) -> tuple[str, ...]:
    """`urls` without the indexes of torch builds."""
    return tuple(url for url in urls if build_of_indexes([url]) is None)


def file_of_build(default: str, build: str) -> str:
    """What a build's requirements file is called beside the project's
    `default` one: `requirements/missions-cu126.txt`."""
    stem, suffix = posixpath.splitext(default)
    return f"{stem}-{build}{suffix}"


def versions_for(versions: Mapping[str, str], build: str) -> dict[str, str]:
    """`versions` (by package) as a file of `build` would have them: torch's
    packages of that build, and without the CUDA libraries another build
    brought (each names its own)."""
    if "torch" in versions and build_of(versions["torch"]) == build:
        return dict(versions)
    return {name: f"{Version(version).public}+{build}" if name in PACKAGES else version
            for name, version in versions.items() if not name.startswith(_LIBRARIES)}


def build_of(version: str) -> str | None:
    """The build a torch version names; None: it names none (`2.13.0`: the index's default one)."""
    return Version(version).local


def pins_problem(requirements: Requirements, build: str) -> str | None:
    """Why `requirements` do not install the torch build `build`; None when
    they do. A torch pinned by its address is taken as it is: only its
    author knows what was compiled into it."""
    if not requirements.pins_named("torch"):
        return "it does not pin torch"
    for name in PACKAGES:
        for pin in requirements.pins_named(name):
            if pin.version is not None and build_of(pin.version) != build:
                return f"it pins {name} {pin.version}, which is not the build {build} ({name}==...+{build})"
    return None
