"""What a summary keeps, defined once: every implementation of the operators
holds these parts, by these names, and a summary written to a file or sent
to a reader is these parts.

- `count`: how many values it counts: the finite ones that have a weight;
- `weight`: the sum of their weights (equal to `count` when every value
  weighs 1, which is so unless a quantity declares a weight);
- `reference`, `total`, `squares`: their moments about `reference`: the
  weighted sum of (value − reference) and of its square. Taken about a
  reference so a large mean loses no precision; two summaries are brought to
  one reference before they are added;
- `nonfinite`: how many values were NaN or infinite (left out of the rest);
- `missing_weight`: how many finite values had no weight where one was
  declared (left out of the moments, never given weight 1);
- `low`, `high`: the lowest and the highest finite value, each with the
  earliest iteration it was reached at (`NO_ITERATION` without one);
- `first_*`, `last_*`: the first and the last value by stamp -- iteration,
  then attempt (a resume is a later attempt), then position in the session's
  event store -- with its value and wall time.
"""

from __future__ import annotations

#: Every part of a summary, in order, and whether it holds whole numbers
#: ("int": 64-bit) or real ones ("float": 64-bit).
PARTS: tuple[tuple[str, str], ...] = (
    ("count", "int"), ("weight", "float"),
    ("reference", "float"), ("total", "float"), ("squares", "float"),
    ("nonfinite", "int"), ("missing_weight", "int"),
    ("low", "float"), ("low_iteration", "int"),
    ("high", "float"), ("high_iteration", "int"),
    ("first_iteration", "int"), ("first_attempt", "int"), ("first_position", "int"),
    ("first_value", "float"), ("first_wall_time", "float"),
    ("last_iteration", "int"), ("last_attempt", "int"), ("last_position", "int"),
    ("last_value", "float"), ("last_wall_time", "float"),
)

#: `low_iteration` / `high_iteration` of a summary without a finite value.
NO_ITERATION = 2 ** 63 - 1

__all__ = ["NO_ITERATION", "PARTS"]
