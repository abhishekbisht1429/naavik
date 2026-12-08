import importlib
import os
import pickle
import pkgutil
import sys
import time
import warnings
from functools import wraps
from abc import ABCMeta

try:
    # `@deprecated("what replaces it")` on a function, method, property
    # getter or class: calling or instantiating it warns (DeprecationWarning
    # unless `category=` says otherwise), and editors and type checkers
    # mark its uses. The standard one (PEP 702), not a copy of it.
    from warnings import deprecated                     # Python 3.13+
except ImportError:                                     # Python 3.12
    from typing_extensions import deprecated


class ConfigDeprecationWarning(DeprecationWarning):
    """Something a configuration uses (a session or mission file, an
    `--override`, a command-line argument) is deprecated.

    Python hides DeprecationWarning outside `__main__`, so a deprecated key
    in a config file would never be shown to someone running `naavik`; this
    subclass is shown by default (`show_config_deprecations`). Deprecations
    of the Python API stay plain DeprecationWarning."""


def show_config_deprecations() -> None:
    """Show each ConfigDeprecationWarning once per location, unless the
    warning filters were set on the command line (`-W`, `PYTHONWARNINGS`):
    then those decide, so `-W error` or `-W ignore` still win."""
    if not sys.warnoptions:
        warnings.filterwarnings("default", category=ConfigDeprecationWarning)


def _is_serializable(self, obj):
    try:
        pickle.dumps(obj)
        return True
    except Exception:
        return False

def timestamp_str():
    """Local time as `YYYYmmdd_HHMMSS_<nanoseconds>`, from one clock read (two
    reads could straddle a second and give a time that never was)."""
    now = time.time_ns()
    seconds, nanoseconds = divmod(now, 1_000_000_000)
    return f"{time.strftime('%Y%m%d_%H%M%S', time.localtime(seconds))}_{nanoseconds:09d}"

def context_entry(func):
    if getattr(func, "_context_entry_wrapper", None) is func:
        return func

    @wraps(func)
    def wrapper(self, *args, **kwargs):
        outermost_call = not getattr(
            self,
            "_context_entry_in_progress",
            False,
        )
        if outermost_call:
            self._context_entry_in_progress = True

        try:
            result = func(self, *args, **kwargs)
            if outermost_call:
                self._active = True
            return result
        finally:
            if outermost_call:
                del self._context_entry_in_progress

    wrapper._context_entry_wrapper = wrapper
    return wrapper

def context_exit(func):
    if getattr(func, "_context_exit_wrapper", None) is func:
        return func

    @wraps(func)
    def wrapper(self, *args, **kwargs):
        outermost_call = not getattr(
            self,
            "_context_exit_in_progress",
            False,
        )
        if outermost_call:
            self._context_exit_in_progress = True

        try:
            return func(self, *args, **kwargs)
        finally:
            if outermost_call:
                self._active = False
                del self._context_exit_in_progress

    wrapper._context_exit_wrapper = wrapper
    return wrapper

def requires_context(func):
    @wraps(func)
    def wrapper(self, *args, **kwargs):
        if not hasattr(self, "_active") or not self._active:
            raise RuntimeError(f"This instance of {self.__class__.__name__} is not initialized yet!")
        return func(self, *args, **kwargs)
    return wrapper


def call_outside_context(func):
    @wraps(func)
    def wrapper(self, *args, **kwargs):
        if getattr(self, "_active", False):
            raise RuntimeError(
                f"This instance of {self.__class__.__name__} "
                "is already initialized!"
            )
        return func(self, *args, **kwargs)
    return wrapper


class CaptureInitMeta(ABCMeta):
    def __new__(mcls, name, bases, namespace):
        cls = super().__new__(mcls, name, bases, namespace)

        init = cls.__init__

        # Avoid wrapping twice if a parent already wrapped it.
        if getattr(init, "_captures_init_args", False):
            return cls

        @wraps(init)
        def wrapped_init(self, *args, **kwargs):
            outermost_call = not getattr(
                self,
                "_capture_init_args_active",
                False,
            )
            if outermost_call:
                self._init_args = {
                    "args": args,
                    "kwargs": kwargs,
                }
                self._capture_init_args_active = True

            try:
                return init(self, *args, **kwargs)
            finally:
                if outermost_call:
                    del self._capture_init_args_active

        wrapped_init._captures_init_args = True
        cls.__init__ = wrapped_init
        return cls


def import_all_modules(package_name: str) -> None:
    """Import `package_name` and every module below it (subfolders that are
    packages, depth first), except the framework's optional packages
    (`naavik.components.optional`): those are imported when a session names
    one of their components, or when named here themselves."""
    from naavik.components.optional import OPTIONAL_COMPONENTS

    package = importlib.import_module(package_name)
    if not hasattr(package, "__path__"):
        return
    optional = {found.module for found in OPTIONAL_COMPONENTS.values()} - {package.__name__}
    _import_below(package, optional)


class SkippedModulesWarning(UserWarning):
    """A folder below a walked package holds Python files but is no package
    (no `__init__.py`), so `import_all_modules` imports none of them."""


def _import_below(package, skipped: set[str]) -> None:
    for module_info in pkgutil.iter_modules(package.__path__, prefix=package.__name__ + "."):
        if module_info.name in skipped:
            continue
        module = importlib.import_module(module_info.name)
        if module_info.ispkg:
            _import_below(module, skipped)
    for folder in _folders_not_packages(package.__path__):
        warnings.warn(f"{folder} holds Python files but no __init__.py, so walking {package.__name__} imports "
                      f"none of them (nor registers their components); add an __init__.py to import them",
                      SkippedModulesWarning, stacklevel=2)


def _folders_not_packages(paths) -> list[str]:
    """The folders directly in `paths` that hold a `.py` file (at any depth)
    but no `__init__.py`."""
    found = []
    for path in paths:
        try:
            entries = sorted(os.scandir(path), key=lambda entry: entry.name)
        except OSError:
            continue
        for entry in entries:
            if (entry.is_dir() and entry.name.isidentifier() and not entry.name.startswith(("_", "."))
                    and not os.path.exists(os.path.join(entry.path, "__init__.py"))
                    and any(file.endswith(".py") for _, _, files in os.walk(entry.path) for file in files)):
                found.append(entry.path)
    return found


def format_execution_time(nanos: int) -> str:
    if nanos < 1_000:
        return f"{nanos} ns"
    elif nanos < 1_000_000:
        return f"{nanos / 1_000:.2f} µs"
    elif nanos < 1_000_000_000:
        return f"{nanos / 1_000_000:.2f} ms"
    else:
        seconds = nanos / 1_000_000_000
        m, s = divmod(seconds, 60)
        h, m = divmod(m, 60)
        if h > 0:
            return f"{int(h)}h {int(m)}m {s:.2f}s"
        return f"{int(m)}m {s:.2f}s"
