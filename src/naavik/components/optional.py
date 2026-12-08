"""Built-in components that register only when their package is imported.

Their packages need optional dependencies, so they are not imported with the
other built-ins. Looking one up by name imports its package
(`load_optional_component`, called by `registry.component_registry` on a
name it does not have), so naming it in a session is enough, in every
process that builds or checks the session. When the dependency is missing,
the name stays unregistered and the diagnostics say which extra to install.
Kept free of imports so the table is read without the dependency; a test
checks it against what each package registers.
"""

import importlib
import importlib.util
from typing import NamedTuple


class OptionalPackage(NamedTuple):
    #: The module whose import registers its components.
    module: str
    #: naavik's extra that installs what it needs (`naavik[<extra>]`).
    extra: str


VISION_DATASETS = OptionalPackage(
    module="naavik.components.builtin.datasets",
    extra="vision",
)

class OptionalDistribution(NamedTuple):
    """A Python distribution naavik does not install with itself, which a
    component needs to run: the component declares it
    (`Component.optional_distributions`), so `validate` refuses a mission
    whose built environment would not have it."""

    #: Its name, as a requirements file pins it.
    name: str
    #: naavik's extra that brings it (`naavik[<extra>]`).
    extra: str


TENSORBOARD = OptionalDistribution(name="tensorboard", extra="tensorboard")

#: Said when TensorBoard files cannot be written or read: the `tensorboard`
#: resource, `tensorboard_summaries` and reading such files in reports need it.
TENSORBOARD_MISSING = "tensorboard is not installed (pip install 'naavik[tensorboard]')"


def tensorboard_installed() -> bool:
    """Whether the optional `tensorboard` package is installed here."""
    return importlib.util.find_spec("tensorboard") is not None


#: Component name -> the package that registers it.
OPTIONAL_COMPONENTS: dict[str, OptionalPackage] = {
    name: VISION_DATASETS
    for name in (
        "cifar10",
        "flowers102",
        "imagenet",
        "inaturalist",
        "normalize_images",
        "stanford_cars",
    )
}


class OptionalComponentDescription(NamedTuple):
    """What the catalog says of an optional built-in before its package can
    be imported: as `catalog.ComponentEntry` has it (a test checks)."""

    #: The component's kind: resource, hook or step.
    kind: str
    #: Its group in a session config (`session.components.component_group`).
    group: str
    summary: str


#: Component name -> what it is, for listing it without importing it.
OPTIONAL_COMPONENT_DESCRIPTIONS: dict[str, OptionalComponentDescription] = {
    "cifar10": OptionalComponentDescription(
        "resource", "resources", "CIFAR-10: 32x32 images of 10 classes (50k train, 10k test)."),
    "flowers102": OptionalComponentDescription(
        "resource", "resources",
        "Oxford Flowers-102: 102 flower classes (1020 train, 1020 val, 6149 test). Reading it needs scipy."),
    "imagenet": OptionalComponentDescription(
        "resource", "resources", "ImageNet as extracted class folders: `root/<split>/<wnid>/<image>`."),
    "inaturalist": OptionalComponentDescription(
        "resource", "resources", "iNaturalist, labelled by species (torchvision's ``full`` category)."),
    "normalize_images": OptionalComponentDescription(
        "step", "steps", "Turn a batch of ``uint8`` images into normalized ``float32`` ones."),
    "stanford_cars": OptionalComponentDescription(
        "resource", "resources",
        "Stanford Cars: 196 car models (8144 train, 8041 test). Reading it needs scipy; torchvision can no "
        "longer download it, so place the files under `root` by hand."),
}

TORCHVISION = OptionalDistribution(name="torchvision", extra="vision")
SCIPY = OptionalDistribution(name="scipy", extra="vision")

#: Module -> why importing it failed (the ImportError's text), for each
#: optional package that could not be loaded in this process.
_LOAD_FAILURES: dict[str, str] = {}


def load_optional_component(name: str) -> bool:
    """Import the package that registers the optional built-in `name`, if it
    is one (`OPTIONAL_COMPONENTS`): whether the package is imported. False
    for any other name, and for a package whose dependency is missing (why:
    `optional_load_failure`). Importing an imported package does nothing,
    so a name its package does not register stays unregistered."""
    package = OPTIONAL_COMPONENTS.get(name) if isinstance(name, str) else None
    if package is None:
        return False
    try:
        importlib.import_module(package.module)
    except ImportError as error:
        _LOAD_FAILURES[package.module] = str(error)
        return False
    _LOAD_FAILURES.pop(package.module, None)
    return True


def optional_load_failure(name: str) -> str | None:
    """Why the package of the optional built-in `name` could not be imported
    in this process (its ImportError), or None: not optional, not tried, or
    imported."""
    package = OPTIONAL_COMPONENTS.get(name)
    return None if package is None else _LOAD_FAILURES.get(package.module)

