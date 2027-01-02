"""Mission files compared as plans (`plans_compared`): what each would launch, said line by line.

A mission file is a plan: jobs, each with its resources and its recipes, each
recipe a session file with what it overrides and varies. Two plans compare
by what they say, matched by name: a job by its name, a recipe by its name,
an override or a varied setting by the setting it names; an empty list or
mapping says nothing. Each line is one
thing a plan says (`jobs.probes.time`, `jobs.probes.recipes.lr.vary.optimizer:
optimizer.kwargs.lr`), with each side's value of it (absent: the plan does
not say it) and who agrees, as the sides' settings say it
(`sides.Difference.groups`).

A side's plan is the mission file it picks, as written now; else, of a side
that is one launch, the mission file as that launch ran it (its receipt), so
two launches of a file edited in between show the edit. A side with neither
has no plan, which is said.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Mapping, Sequence

from naavik.sorted_json import sorted_json

if TYPE_CHECKING:
    from naavik.comparison.sides import Sides

#: What a plan does not say, among a line's values.
ABSENT = object()


@dataclass(frozen=True)
class PlanLine:
    """One thing the plans say: where (`path`: the keys down to it, a named item of a list by its name), each
    side's value of it (`ABSENT`: its plan does not say it; a side with no plan too), and the sides with a plan
    in groups that agree (one group: every plan says the same)."""

    path: tuple[str, ...]
    values: tuple[Any, ...]
    groups: tuple[tuple[int, ...], ...]

    @property
    def differs(self) -> bool:
        return len(self.groups) > 1


@dataclass(frozen=True)
class PlansCompared:
    """`plans_compared`'s answer: every line any plan says, in the order first met; what each side's plan was
    read from (`file:<path>`, `launch:<id>`; None: it has none, `no_plan` saying why)."""

    lines: tuple[PlanLine, ...]
    read_from: tuple[str | None, ...]
    #: Why each side has no plan (None: it has one).
    no_plan: tuple[str | None, ...] = ()


def _named(item: Any) -> tuple[str, tuple[str, ...]] | None:
    """What an item of a list is matched by, and the keys that say it: its `name`, or the setting it names
    (`component: path`)."""
    if not isinstance(item, Mapping):
        return None
    if isinstance(item.get("name"), str):
        return item["name"], ("name",)
    if isinstance(item.get("path"), str):
        component = item.get("component")
        return (f"{component}: {item['path']}" if isinstance(component, str) else item["path"]), ("path", "component")
    return None


def said(plan: Any, path: tuple[str, ...] = ()) -> dict[tuple[str, ...], Any]:
    """Everything `plan` says, by where: a mapping's keys, a list of named items by their names (a recipe, an
    override, a varied setting), anything else whole; an empty mapping or list says nothing."""
    if isinstance(plan, Mapping) and plan:
        found: dict[tuple[str, ...], Any] = {}
        for key, value in plan.items():
            found.update(said(value, (*path, str(key))))
        return found
    if isinstance(plan, list) and plan and all(_named(item) is not None for item in plan):
        found = {}
        for item in plan:
            name, keys = _named(item)
            found.update(said({key: value for key, value in item.items() if key not in keys}, (*path, name)))
        return found
    return {} if isinstance(plan, (Mapping, list)) and not plan else {path: plan}


def plans_compared(plans: Sequence[Mapping | None], read_from: Sequence[str | None] = (),
                   no_plan: Sequence[str | None] = ()) -> PlansCompared:
    """`plans` (each side's mission file, parsed; None: the side has none) line by line (see the module)."""
    from naavik.comparison.sides import _agreeing

    each = [None if plan is None else said(plan) for plan in plans]
    lines = []
    for path in dict.fromkeys(path for mine in each if mine is not None for path in mine):
        values = tuple(ABSENT if mine is None or path not in mine else mine[path] for mine in each)
        held = [None if mine is None else sorted_json(mine.get(path, "\0absent"), default=repr)
                for mine in each]
        lines.append(PlanLine(path, values, _agreeing(held)))
    return PlansCompared(tuple(lines), tuple(read_from) or (None,) * len(plans),
                         tuple(no_plan) or tuple(None if plan is not None else "no plan" for plan in plans))


def source_text(source: str, *, root: str | os.PathLike, receipts_dir: str | os.PathLike | None = None
                ) -> tuple[str | None, str | None]:
    """The text `source` stands for and, when it has none, why: `file:<path>`, the config file as written now in
    the checkout at `root`; `launch:<id>`, the mission file as that launch ran it (the one it generated, for a
    session file launched by itself)."""
    from naavik.launcher.actions.receipts import load_receipt
    from naavik.launcher.errors import HpcError
    from naavik.launcher.services.mission_file_versions import launched_file

    kind, _, name = source.partition(":")
    if kind == "file":
        base = Path(root).resolve()
        file = (base / name).resolve()
        if base != file and base not in file.parents:
            return None, f"{name} is not in the repository"
        try:
            return file.read_text(), None
        except (OSError, UnicodeDecodeError) as error:
            return None, f"{name} cannot be read ({error})"
    if kind == "launch":
        try:
            _, receipt = load_receipt(name, Path(receipts_dir) if receipts_dir else None)
            content = launched_file(receipt)
        except (HpcError, OSError) as error:
            return None, str(error)
        made = content.generated_mission_file if content.generated_from else content.text
        return made, None if made is not None else content.problem or "its receipt keeps no mission file"
    return None, f"{source} is neither a file (file:<path>) nor a launch (launch:<id>)"


@dataclass(frozen=True)
class TextDifference:
    """How the text of `right` differs from that of `left` (each a `source_text` source): their unified
    difference, left to right ("" when they are the same or either cannot be read, `problems` saying which)."""

    left: str
    right: str
    same: bool
    difference: str
    problems: tuple[str, ...] = ()


def text_difference(left: str, right: str, *, root: str | os.PathLike,
                    receipts_dir: str | os.PathLike | None = None) -> TextDifference:
    """The texts of two sources, compared line by line."""
    import difflib

    texts, problems = [], []
    for source in (left, right):
        found, why = source_text(source, root=root, receipts_dir=receipts_dir)
        texts.append(found)
        if found is None:
            problems.append(f"{source}: {why}")
    if problems:
        return TextDifference(left, right, False, "", tuple(problems))
    lines = difflib.unified_diff(texts[0].splitlines(keepends=True), texts[1].splitlines(keepends=True),
                                 fromfile=left, tofile=right)
    return TextDifference(left, right, texts[0] == texts[1], "".join(lines))


def plans_of(found: "Sides", *, root: str | os.PathLike, receipts_dir: str | os.PathLike | None = None
             ) -> PlansCompared:
    """`plans_compared` of the sides of `found`: each side's plan read as the module says."""
    import yaml

    from naavik.comparison.picks import LAUNCH, MISSION_FILE

    plans: list[Mapping | None] = []
    sources: list[str | None] = []
    lacking: list[str | None] = []
    for side in found.sides:
        source, text, why = None, None, "it picks no mission file and is not one launch"
        if len(side.picks) == 1 and side.picks[0].kind in (MISSION_FILE, LAUNCH):
            source = side.picks[0].target
            text, why = source_text(source, root=root, receipts_dir=receipts_dir)
        plan = None
        if text is not None:
            try:
                plan = yaml.safe_load(text)
                why = "its mission file is not a mapping"
            except yaml.YAMLError as error:
                why = f"its mission file does not parse ({error})"
        if not isinstance(plan, Mapping):
            plan, source = None, None
        plans.append(plan)
        sources.append(source)
        lacking.append(None if plan is not None else f"no plan to compare ({why})")
    return plans_compared(plans, sources, lacking)
