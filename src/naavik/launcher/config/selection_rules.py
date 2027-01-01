"""Which of a recipe's `vary` combinations run: its `selection_rules`.

    selection_rules:
      select_only_with:                # keep what matches at least one rule
        - {optimizer:optimizer.kwargs.lr: 0.001}
      skip_combinations_with:          # then drop what matches any rule
        - {optimizer:optimizer.kwargs.lr: 0.001, data_manager:batch_size: 512}

A rule maps settings of `vary` (written as `--override` writes them,
`component:path` or `path`) to one value each. It matches a combination that
has every one of them, by type too (`equal_by_type`); a setting it leaves out
may have any value.

`combinations` is the one function that says which combinations there are and
which run: compiling, the check before a launch and the control room ask it.
`read_selection_rules` reads the rules and refuses those that cannot mean
what they say.
"""

from __future__ import annotations

import itertools
import json
import math
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from naavik.config_files.address import Address, parse_address, setting_entry, setting_text
from naavik.config_files.values import equal_by_type
from naavik.launcher.errors import Location, Problem, ProblemKind, Problems

SELECT_ONLY_WITH = "select_only_with"
SKIP_COMBINATIONS_WITH = "skip_combinations_with"
#: The lists of `selection_rules`, in the order they apply.
RULE_LISTS = (SELECT_ONLY_WITH, SKIP_COMBINATIONS_WITH)

#: A row of `vary`, read: the setting and its values.
Row = tuple[Address, Sequence[Any]]


@dataclass(frozen=True)
class SelectionRule:
    """One rule: the value each setting it names has."""

    values: tuple[tuple[Address, Any], ...]

    def matches(self, combination: Mapping[Address, Any]) -> bool:
        """Whether `combination` (setting -> value) has every value named."""
        return all(setting in combination and equal_by_type(combination[setting], value)
                   for setting, value in self.values)

    def may_match_with(self, other: SelectionRule) -> bool:
        """Whether some combination may match both: they name no setting with different values."""
        theirs = dict(other.values)
        return all(setting not in theirs or equal_by_type(theirs[setting], value) for setting, value in self.values)


@dataclass(frozen=True)
class SelectionRules:
    """A recipe's `selection_rules`, read. `select_only_with` of None: not given, so every combination is
    selected (given empty, none is)."""

    select_only_with: tuple[SelectionRule, ...] | None = None
    skip_combinations_with: tuple[SelectionRule, ...] = ()

    @property
    def rules(self) -> tuple[SelectionRule, ...]:
        return (*(self.select_only_with or ()), *self.skip_combinations_with)


#: A recipe without `selection_rules`: every combination runs.
EVERY_COMBINATION = SelectionRules()


@dataclass(frozen=True)
class RuleAt:
    """A rule by its place: the list it is in (`RULE_LISTS`) and its position there."""

    list: str
    index: int


@dataclass(frozen=True)
class Combination:
    """One combination of a recipe's `vary` values (one per row, in the rows' order), whether an experiment runs
    it, and every rule it matches: why."""

    values: tuple
    runs: bool
    rules: tuple[RuleAt, ...]


def combinations(rows: Sequence[Row], rules: SelectionRules = EVERY_COMBINATION) -> Iterator[Combination]:
    """Every combination of `rows`, one at a time in the order experiments
    are numbered (the last row fastest; the one of no value when nothing
    varies), as `rules` decide it."""
    settings = [setting for setting, _ in rows]
    for values in itertools.product(*(values for _, values in rows)):
        named = dict(zip(settings, values))
        selected = [RuleAt(SELECT_ONLY_WITH, index) for index, rule in enumerate(rules.select_only_with or ())
                    if rule.matches(named)]
        skipped = [RuleAt(SKIP_COMBINATIONS_WITH, index) for index, rule in enumerate(rules.skip_combinations_with)
                   if rule.matches(named)]
        yield Combination(values, not skipped and (rules.select_only_with is None or bool(selected)),
                          (*selected, *skipped))


def count_running(rows: Sequence[Row], rules: SelectionRules = EVERY_COMBINATION) -> int:
    """How many of the combinations of `rows` run. Only the settings the
    rules name are combined: each other one multiplies the count."""
    named = {setting for rule in rules.rules for setting, _ in rule.values}
    decided = [row for row in rows if row[0] in named]
    return sum(each.runs for each in combinations(decided, rules)) * math.prod(
        len(values) for setting, values in rows if setting not in named)


def vary_rows(vary: Any) -> tuple[list[Row], bool]:
    """The rows of a recipe's `vary` (as its mission file holds it) that can
    be read, and whether all can: what is wrong with one is said where the
    recipe is read or compiled."""
    if not isinstance(vary, Sequence) or isinstance(vary, str):
        return [], not vary
    rows = []
    for entry in vary:
        setting, _ = parse_address(entry, "vary")
        values = entry.get("values") if isinstance(entry, Mapping) else None
        if setting is not None and isinstance(values, list) and values:
            rows.append((setting, tuple(values)))
    return rows, len(rows) == len(vary)


def read_selection_rules(raw: Any, vary: Any, where: str | Location, problems: Problems) -> SelectionRules:
    """`raw` (a recipe's `selection_rules`) read for its `vary`, each problem said at its rule: an unknown key, an empty list or
    rule, a setting `vary` does not have, a value its row does not have, a
    skip rule that drops nothing, rules that leave nothing to run. Returns
    what could be read, a rule with a problem matching nothing. The rules are
    not held against `vary` while a row of it cannot be read: that is said
    first, by what reads the rows."""
    at = where if isinstance(where, Location) else Location(file=where)
    before = len(problems)

    def refuse(place: Location, message: str, kind: ProblemKind = ProblemKind.INVALID_VALUE) -> None:
        problems.add(f"{place}{message}", kind=kind, at=place if at is where else None)

    if not isinstance(raw, Mapping) or not raw:
        refuse(at, f" must be a mapping with {SELECT_ONLY_WITH}, {SKIP_COMBINATIONS_WITH} or both; leave it out to "
                   "run every combination")
        return EVERY_COMBINATION
    for key in raw:
        if key not in RULE_LISTS:
            refuse(at / str(key), f": unknown field (allowed: {', '.join(RULE_LISTS)})", ProblemKind.UNKNOWN_KEY)
    rows, all_read = vary_rows(vary)

    def read(name: str) -> tuple[SelectionRule, ...] | None:
        if name not in raw:
            return None
        given = raw[name]
        if not isinstance(given, list) or not given:
            refuse(at / name, " must be a non-empty list of rules; leave it out for none")
            return ()
        return tuple(_read_rule(rule, rows if all_read else None, (at / name).at(index), refuse)
                     for index, rule in enumerate(given))

    rules = SelectionRules(read(SELECT_ONLY_WITH), read(SKIP_COMBINATIONS_WITH) or ())
    if not all_read or len(problems) != before:
        return rules
    for index, skip in enumerate(rules.skip_combinations_with):
        # Every combination is there, so two rules that may match together do.
        if rules.select_only_with is not None and not any(map(skip.may_match_with, rules.select_only_with)):
            refuse((at / SKIP_COMBINATIONS_WITH).at(index), f" drops nothing: {SELECT_ONLY_WITH} keeps no combination "
                                                            "it matches; remove it")
    if len(problems) == before and count_running(rows, rules) == 0:
        refuse(at, " leaves no combination to run")
    return rules


@dataclass(frozen=True)
class VaryCombinations:
    """A recipe's combinations as its rules decide them, for a person to choose among (`vary_combinations`)."""

    #: Each setting varied, as a rule writes it (`component:path`), in the rows' order; a row that cannot be
    #: read (no setting or no value yet) is left out.
    settings: tuple[str, ...]
    total: int
    running: int
    #: The first of them, in the order experiments are numbered.
    combinations: tuple[Combination, ...]
    #: What is wrong with the rules, each at its rule (`selection_rules`, the list, the position).
    problems: tuple[Problem, ...]


def vary_combinations(vary: Any, selection_rules: Any = None, *, most: int) -> VaryCombinations:
    """The combinations of a recipe's `vary` and which run, by its
    `selection_rules` (both as the mission file holds them; None: no rules),
    the first `most` of them listed. Rules with a problem are not refused
    here: each is said, and one that cannot be read matches nothing."""
    problems = Problems()
    rules = EVERY_COMBINATION if selection_rules is None else read_selection_rules(
        selection_rules, vary, Location(path=("selection_rules",)), problems)
    rows, _ = vary_rows(vary)
    return VaryCombinations(
        settings=tuple(setting_text(setting) for setting, _ in rows), total=math.prod(len(values) for _, values in rows),
        running=count_running(rows, rules), combinations=tuple(itertools.islice(combinations(rows, rules), most)),
        problems=tuple(problems.located))


#: What a rule with a problem is read as: a setting no combination has.
_MATCHES_NOTHING = SelectionRule(((Address(None, ()), None),))


def _read_rule(raw: Any, rows: Sequence[Row] | None, place: Location, refuse) -> SelectionRule:
    """One rule, its settings and values held against `rows` (None: not now)."""
    if not isinstance(raw, Mapping) or not raw:
        refuse(place, " must name at least one setting and its value, such as {optimizer:optimizer.kwargs.lr: 0.01}")
        return _MATCHES_NOTHING
    values: dict[Address, Any] = {}
    wrong = False
    for text, value in raw.items():
        setting = _setting_named(text, rows or ())
        if setting is None:
            refuse(place, f": {text!r} is not a setting; write component:path or path, as --override does")
        elif setting in values:
            refuse(place, f": {text} is named twice")
        elif rows is not None and (problem := _problem_with(text, setting, value, rows)):
            refuse(place, f": {problem}")
        else:
            values[setting] = value
            continue
        wrong = True
    return _MATCHES_NOTHING if wrong else SelectionRule(tuple(values.items()))


def _setting_named(text: Any, rows: Sequence[Row]) -> Address | None:
    """The setting `text` names: the row written so (`setting_text`, which
    also writes what a dotted path cannot, a key with a dot), else the address it reads as."""
    if not isinstance(text, str):
        return None
    for setting, _ in rows:
        if setting_text(setting) == text:
            return setting
    entry = setting_entry(text)
    return None if entry is None else parse_address(entry, text)[0]


def _problem_with(text: str, setting: Address, value: Any, rows: Sequence[Row]) -> str | None:
    """Why the recipe never has `value` at `setting`, None when it does."""
    held = next((values for varied, values in rows if varied == setting), None)
    if held is None:
        varied = ", ".join(setting_text(each) for each, _ in rows)
        return f"{text} is not a setting this recipe varies ({f'it varies: {varied}' if varied else 'it varies none'})"
    if any(equal_by_type(value, each) for each in held):
        return None
    several = ("; a rule takes one value per setting: write a rule for each value"
               if isinstance(value, list) and not any(isinstance(each, list) for each in held) else "")
    return f"{text} is never {_shown(value)} (vary has: {', '.join(map(_shown, held))}){several}"


def _shown(value: Any) -> str:
    """A value with its type to be seen: `1`, `1.0`, `"1"`, `true`."""
    return json.dumps(value, default=str)


def with_rule_values_as_varied(mission: Mapping) -> dict:
    """The mission file's mapping `mission` with each value of a rule that is
    the number of its `vary` row written another way (`1` where the row has
    `1.0`) as the row has it. For a mission a browser edited, which has one
    kind of number: a rule's value and its row's go through it alike, and
    only one of them may be written anew."""
    def as_varied(text: Any, value: Any, rows: Sequence[Row]) -> Any:
        held = next((values for setting, values in rows if setting == _setting_named(text, rows)), ())
        if any(equal_by_type(value, each) for each in held):
            return value
        return next((each for each in held if _same_number(value, each)), value)

    def rules(raw: Any, rows: Sequence[Row]) -> Any:
        if not isinstance(raw, Mapping):
            return raw
        return {name: [{text: as_varied(text, value, rows) for text, value in rule.items()}
                       if isinstance(rule, Mapping) else rule for rule in listed]
                if isinstance(listed, list) else listed for name, listed in raw.items()}

    def recipe(raw: Any) -> Any:
        if not isinstance(raw, Mapping) or "selection_rules" not in raw:
            return raw
        return {**raw, "selection_rules": rules(raw["selection_rules"], vary_rows(raw.get("vary"))[0])}

    def job(raw: Any) -> Any:
        if not isinstance(raw, Mapping) or not isinstance(raw.get("recipes"), list):
            return raw
        return {**raw, "recipes": [recipe(each) for each in raw["recipes"]]}

    jobs = mission.get("jobs")
    return {**mission, **({"jobs": {name: job(raw) for name, raw in jobs.items()}} if isinstance(jobs, Mapping) else {})}


def _same_number(left: Any, right: Any) -> bool:
    """Equal numbers, whichever kind; lists of them too; never a boolean."""
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(_same_number(a, b) or equal_by_type(a, b) for a, b in zip(left, right))
    numbers = all(isinstance(each, (int, float)) and not isinstance(each, bool) for each in (left, right))
    return numbers and left == right
