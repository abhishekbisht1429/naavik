"""Building naavik: setuptools as `pyproject.toml` configures it, and the
control room's UI when asked.

`NAAVIK_BUILD_UI=1 pip install .` builds the UI (`bridge-ui/`: `npm ci`, `npm
run build`, which needs Node.js 22 or later) into `naavik/bridge/web/static/`
before the package is built, so the package serves it; it is not built
again when it is already there. Without the variable nothing needs Node:
the package is built without the UI, and `naavik bridge` says how to build
it.
"""

import os
import shutil
import subprocess
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py

ROOT = Path(__file__).resolve().parent
UI_SOURCE = ROOT / "bridge-ui"
UI_BUILT = ROOT / "src" / "naavik" / "bridge" / "web" / "static"
VARIABLE = "NAAVIK_BUILD_UI"


def asked_to_build_ui() -> bool:
    value = os.environ.get(VARIABLE, "")
    if value not in ("", "0", "1"):
        raise SystemExit(f"{VARIABLE} is 1 (build the control room's UI) or 0; got {value!r}")
    return value == "1"


def build_ui() -> None:
    npm = shutil.which("npm")
    if npm is None:
        raise SystemExit(f"{VARIABLE}=1: building the control room's UI needs Node.js 22 or "
                         "later (npm is not on PATH); install it, or build without the variable")
    if not (UI_SOURCE / "package.json").is_file():
        raise SystemExit(f"{VARIABLE}=1: the UI's source is not here ({UI_SOURCE}); build from "
                         "a clone of the repository")
    for command in (["ci", "--no-fund", "--no-audit"], ["run", "build"]):
        subprocess.run([npm, *command], cwd=UI_SOURCE, check=True)


class BuildPyWithUI(build_py):
    """`build_py`, after building the UI when asked and not yet built."""

    def run(self) -> None:
        if asked_to_build_ui() and not (UI_BUILT / "index.html").is_file():
            build_ui()
        super().run()


setup(cmdclass={"build_py": BuildPyWithUI})
