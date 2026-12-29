from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, replace
from enum import Enum


def _listed(headline: str, problems: list[str]) -> str:
    """The headline with its problems listed under it (a terminal's text);
    a lone problem that is the headline is said once."""
    if not problems or problems == [headline]:
        return headline
    return f"{headline}:\n" + "\n".join(f"- {problem}" for problem in problems)


class HpcError(Exception):
    """An HPC batch operation could not proceed.

    `headline` says what could not be done; `problems` (texts) and `located`
    (each a `Problem`, with its kind and location) say why, when the reasons
    are known. Its text, as a terminal shows it, is the headline with the
    problems listed under it; an API shows the headline and the problems
    apart. Every refusal carries its reasons this way, never as "see above".
    """

    def __init__(self, message: str = "", problems: Iterable[str | Problem] = ()):
        self.headline = message
        self.located = [_as_problem(problem) for problem in problems]
        self.problems = [problem.message for problem in self.located]
        super().__init__(_listed(message, self.problems))


class SessionFileTooLarge(HpcError):
    """A session file larger than what is read at once (fetch it instead)."""


class NotFound(HpcError, LookupError):
    """What was asked for does not exist: no mission (receipt), run, or
    experiment by that name. A client tells it from other failures by its
    type, never by its message."""


class RegistryOff(NotFound):
    """There is no run registry on this machine: it is turned off."""


class Ambiguous(HpcError, LookupError):
    """What was asked for names more than one thing (a run id's prefix
    shared by several runs); a longer name picks one."""


class PlanChanged(HpcError):
    """What a prepared action would do changed before it ran (the mission
    changed meanwhile: another resume, a cancel, a job that ended); it did
    nothing, and preparing it again shows what it would do now."""


class ProblemKind(str, Enum):
    """What kind of problem, for a client to act on (offer the nearest key,
    add a missing one, mark a value). Clients branch on the kind, never on
    the message text. The set only grows: a kind is never renamed."""

    UNKNOWN_KEY = "unknown_key"
    MISSING_KEY = "missing_key"
    INVALID_VALUE = "invalid_value"
    UNKNOWN_COMPONENT = "unknown_component"
    MISSING_REFERENCE = "missing_reference"
    CONFLICT = "conflict"
    #: Blocks only launching what was checked (a mission file not committed,
    #: a repository with uncommitted changes); what it makes is still known.
    LAUNCH_ONLY = "launch_only"
    #: How it is launched does not fit what it runs: a job's resources (its
    #: GPUs against a session's device and ddp, its CPUs, its walltime, what
    #: the scheduler allows) or how many experiments a job holds. Mended where
    #: the launch is set (a mission file's job), not in the session; a check of
    #: only what a session runs (an analysis of checkpoints) leaves it out.
    LAUNCH_SETTING = "launch_setting"
    OTHER = "other"


@dataclass(frozen=True)
class Item:
    """A position in a YAML list, shown by `name` when it has one (a recipe
    is written `recipes[baseline]`, its index kept for the editor)."""

    index: int
    name: str | None = None

    def __post_init__(self) -> None:
        if isinstance(self.index, bool) or not isinstance(self.index, int) or self.index < 0:
            raise ValueError(f"Item.index must be a non-negative integer; got {self.index!r}")


@dataclass(frozen=True)
class Location:
    """Where a value is: `file` (None: the file being compiled) and the keys
    and list positions leading to it inside that file. `str()` is the text
    messages have always used: `file.key.key[0]`."""

    file: str | None = None
    path: tuple[str | Item, ...] = ()
    #: Whether `str()` starts with the file; the compiler's messages leave
    #: the mission file out.
    file_in_text: bool = True
    #: Between the file and the first key in `str()` (a hosts file writes
    #: `hosts.yaml:hosts.gpu`).
    file_separator: str = "."

    def __post_init__(self) -> None:
        for segment in self.path:
            if not isinstance(segment, (str, Item)):
                raise TypeError(f"Location path segments are keys or Items; got {segment!r}")

    def __truediv__(self, segment: str | Item) -> Location:
        return replace(self, path=(*self.path, segment))

    def at(self, index: int, name: str | None = None) -> Location:
        return self / Item(index, name)

    def __str__(self) -> str:
        text = self.file if self.file is not None and self.file_in_text else ""
        for segment in self.path:
            if isinstance(segment, Item):
                text += f"[{segment.index if segment.name is None else segment.name}]"
            elif not text:
                text = segment
            elif text == self.file and self.file_in_text:
                text += f"{self.file_separator}{segment}"
            else:
                text += f".{segment}"
        return text

    def as_json(self) -> dict:
        return {"file": self.file,
                "path": [segment.index if isinstance(segment, Item) else segment
                         for segment in self.path]}


@dataclass(frozen=True)
class Problem:
    """One problem: its message (the text the CLI prints), its kind, and
    where it is, when that is known."""

    message: str
    kind: ProblemKind = ProblemKind.OTHER
    location: Location | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.message, str) or not self.message:
            raise ValueError("Problem.message must be a non-empty string")
        if not isinstance(self.kind, ProblemKind):
            raise TypeError(f"Problem.kind must be a ProblemKind; got {self.kind!r}")
        if self.location is not None and not isinstance(self.location, Location):
            raise TypeError(f"Problem.location must be a Location; got {self.location!r}")

    def __str__(self) -> str:
        return self.message

    def as_json(self) -> dict:
        return {"message": self.message, "kind": self.kind.value,
                "location": None if self.location is None else self.location.as_json()}


def _as_problem(problem: str | Problem) -> Problem:
    return problem if isinstance(problem, Problem) else Problem(problem)


class PlanError(HpcError):
    """A manifest, profile, or training config cannot be compiled.

    Carries every problem found, so one `validate` run reports them all:
    `problems` as text, `located` with each one's kind and location.
    """

    def __init__(self, problems: list[str | Problem]):
        located = [_as_problem(problem) for problem in problems]
        headline = located[0].message if len(located) == 1 else f"{len(located)} problems"
        super().__init__(headline, located)


class Problems:
    """Collects problems found while compiling; raises them together."""

    def __init__(self) -> None:
        self._items: list[Problem] = []

    def add(self, problem: str | Problem, *, kind: ProblemKind = ProblemKind.OTHER,
            at: Location | None = None) -> None:
        """Add a message (with its `kind` and location `at`, when known), or
        a `Problem` carried over from another check as it is."""
        if isinstance(problem, Problem):
            if kind is not ProblemKind.OTHER or at is not None:
                raise TypeError("Problems.add: a Problem already has its kind and location")
            self._items.append(problem)
        else:
            self._items.append(Problem(problem, kind, at))

    @property
    def located(self) -> list[Problem]:
        return list(self._items)

    def __bool__(self) -> bool:
        return bool(self._items)

    def __len__(self) -> int:
        return len(self._items)

    def __iter__(self):
        return iter(self._items)

    def __str__(self) -> str:
        return "; ".join(problem.message for problem in self._items)

    def raise_if_any(self) -> None:
        if self._items:
            raise PlanError(self._items)
