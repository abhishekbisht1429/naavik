"""The summary operators on torch: summaries are a tensor per part of
`layout.PARTS`, on the device given (a session's own, to reduce what it
computes where it is).

Everything is 64-bit: the moments are exact sums about a reference only
there. A device without 64-bit reals (Apple's `mps`) is refused when the
operators are made, not when a statistic comes out wrong.
"""

from __future__ import annotations

import math

from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np
import torch

from naavik.summaries.layout import NO_ITERATION, PARTS
from naavik.summaries.operators import SummaryOperators

_KIND = dict(PARTS)
_STAMP_PARTS = ("iteration", "attempt", "position", "value", "wall_time")


class TorchOperators(SummaryOperators):
    name = "torch"

    def __init__(self, device: str | torch.device = "cpu") -> None:
        self.device = torch.device(device)
        if self.device.type == "mps":
            raise ValueError("summaries are computed in 64-bit numbers, which the mps device does not have; "
                             "compute them on the cpu device")

    # -- arrays in, tensors of the right kind ------------------------------------------------

    def _real(self, values) -> torch.Tensor:
        if isinstance(values, torch.Tensor):
            return values.to(device=self.device, dtype=torch.float64)
        return torch.as_tensor(np.asarray(values, dtype=np.float64), device=self.device)

    def _whole(self, values) -> torch.Tensor:
        if isinstance(values, torch.Tensor):
            return values.to(device=self.device, dtype=torch.int64)
        return torch.as_tensor(np.asarray(values, dtype=np.int64), device=self.device)

    def _stamped(self, iteration, value, attempt, position, wall_time, weight):
        value, iteration = self._real(value), self._whole(iteration)
        size = len(value)
        columns = {
            "iteration": iteration, "value": value,
            "attempt": torch.ones(size, dtype=torch.int64, device=self.device) if attempt is None else self._whole(attempt),
            "position": torch.zeros(size, dtype=torch.int64, device=self.device) if position is None else self._whole(position),
            "wall_time": (torch.full((size,), torch.nan, dtype=torch.float64, device=self.device)
                          if wall_time is None else self._real(wall_time)),
        }
        finite = torch.isfinite(value)
        if weight is None:
            counted, weight = finite, finite.to(torch.float64)
        else:
            weight = self._real(weight)
            counted = finite & torch.isfinite(weight) & (weight > 0)
            weight = torch.where(counted, weight, torch.zeros_like(weight))
        return columns, finite, counted, weight

    def _nothing(self, size: int) -> dict[str, torch.Tensor]:
        """`size` summaries of nothing."""
        made = {name: torch.zeros(size, dtype=torch.int64 if kind == "int" else torch.float64, device=self.device)
                for name, kind in PARTS}
        made["low"] += torch.inf
        made["high"] -= torch.inf
        made["low_iteration"] += NO_ITERATION
        made["high_iteration"] += NO_ITERATION
        for name in ("first_value", "last_value", "first_wall_time", "last_wall_time"):
            made[name] += torch.nan
        return made

    # -- making ------------------------------------------------------------------------------

    def of_values(self, iteration, value, *, attempt=None, position=None, wall_time=None, weight=None):
        columns, finite, counted, weight = self._stamped(iteration, value, attempt, position, wall_time, weight)
        value, iteration = columns["value"], columns["iteration"]
        zero = torch.zeros_like(value)
        none = torch.full_like(iteration, NO_ITERATION)
        made = {
            "count": counted.to(torch.int64), "weight": weight,
            "reference": torch.where(counted, value, zero), "total": zero.clone(), "squares": zero.clone(),
            "nonfinite": (~finite).to(torch.int64), "missing_weight": (finite & ~counted).to(torch.int64),
            "low": torch.where(finite, value, torch.full_like(value, torch.inf)),
            "low_iteration": torch.where(finite, iteration, none),
            "high": torch.where(finite, value, torch.full_like(value, -torch.inf)),
            "high_iteration": torch.where(finite, iteration, none),
        }
        for end in ("first", "last"):
            for part in _STAMP_PARTS:
                made[f"{end}_{part}"] = columns[part].clone()
        return made

    def of_runs(self, iteration, value, starts, *, attempt=None, position=None, wall_time=None, weight=None,
                reference=0.0):
        single = self.of_values(iteration, value, attempt=attempt, position=position, wall_time=wall_time, weight=weight)
        cut = self._whole(starts)
        if len(cut) == 0:
            return self._nothing(0)
        lengths = torch.diff(cut, append=torch.tensor([self.size(single)], dtype=torch.int64, device=self.device))
        run = torch.repeat_interleave(torch.arange(len(cut), device=self.device), lengths)
        return self.about(self.merged(single, run, len(cut)), reference)

    def reference_for(self, values) -> float | None:
        values = self._real(values)
        finite = values[torch.isfinite(values)]
        return float(finite[0]) if len(finite) else None

    def of_parts(self, parts: Mapping[str, Any]):
        missing = [name for name, _ in PARTS if name not in parts]
        if missing:
            raise ValueError(f"a summary has every part of its layout; missing: {', '.join(missing)}")
        made = {name: self._whole(parts[name]) if kind == "int" else self._real(parts[name]) for name, kind in PARTS}
        sizes = {len(column) for column in made.values()}
        if len(sizes) > 1:
            raise ValueError(f"a summary's parts are of one length; got {sorted(sizes)}")
        return made

    # -- structure ---------------------------------------------------------------------------

    def check(self, summaries: Any) -> None:
        if not (isinstance(summaries, dict) and all(isinstance(summaries.get(name), torch.Tensor) for name, _ in PARTS)):
            raise TypeError(f"summaries are a tensor per part of the layout; got {type(summaries).__name__}")

    def size(self, summaries) -> int:
        return len(summaries["count"])

    def taken(self, summaries, entries):
        entries = entries if isinstance(entries, torch.Tensor) else torch.as_tensor(np.asarray(entries), device=self.device)
        return {name: part[entries] for name, part in summaries.items()}

    def joined(self, several: Sequence[Any]):
        several = list(several)
        return self._nothing(0) if not several else {name: torch.cat([each[name] for each in several]) for name, _ in PARTS}

    def merged(self, summaries, group, groups: int):
        group = self._whole(group)
        merged = self._nothing(groups)
        # A summary of nothing merges as nothing: it has no first or last.
        of_something = (summaries["count"] + summaries["nonfinite"] + summaries["missing_weight"]) > 0
        if not bool(of_something.all()):
            summaries, group = {name: part[of_something] for name, part in summaries.items()}, group[of_something]
        entries = len(group)
        if entries == 0:
            return merged
        weight = summaries["weight"]

        # Moments, about the reference of the group's first entry that counts a value.
        holds = torch.nonzero(summaries["count"] > 0).reshape(-1)
        first_holding = torch.full((groups,), entries, dtype=torch.int64, device=self.device)
        first_holding = first_holding.scatter_reduce(0, group[holds], holds, "amin")
        found = first_holding < entries
        reference = torch.zeros(groups, dtype=torch.float64, device=self.device)
        reference[found] = summaries["reference"][first_holding[found]]
        moved = summaries["reference"] - reference[group]

        def added(values: torch.Tensor) -> torch.Tensor:
            return torch.zeros(groups, dtype=values.dtype, device=self.device).index_add_(0, group, values)

        merged["count"], merged["weight"], merged["reference"] = added(summaries["count"]), added(weight), reference
        merged["total"] = added(summaries["total"] + weight * moved)
        merged["squares"] = added(summaries["squares"] + 2 * moved * summaries["total"] + weight * moved * moved)
        merged["nonfinite"], merged["missing_weight"] = added(summaries["nonfinite"]), added(summaries["missing_weight"])
        named = torch.zeros(groups, dtype=torch.bool, device=self.device)
        named[group] = True
        which = torch.nonzero(named).reshape(-1)

        def chosen(keys: tuple, last: bool) -> torch.Tensor:
            """The entry of each named group that is first (or last) by `keys`, the last key counting most."""
            order = torch.arange(entries, device=self.device)
            for key in keys + (group,):                          # stable sorts, the least significant key first
                order = order[torch.sort(key[order], stable=True).indices]
            edge = torch.searchsorted(group[order], which, right=last)
            return order[edge - 1 if last else edge]

        lowest = chosen((summaries["low_iteration"], summaries["low"]), last=False)
        merged["low"][which], merged["low_iteration"][which] = summaries["low"][lowest], summaries["low_iteration"][lowest]
        highest = chosen((summaries["high_iteration"], -summaries["high"]), last=False)
        merged["high"][which], merged["high_iteration"][which] = summaries["high"][highest], summaries["high_iteration"][highest]
        for end, last in (("first", False), ("last", True)):
            value = summaries[f"{end}_value"]
            # Equal stamps: the larger value, NaN < −inf < numbers < +inf.
            rank = torch.where(torch.isnan(value), 0, torch.where(torch.isneginf(value), 1, torch.where(torch.isposinf(value), 3, 2)))
            number = torch.where(rank == 2, value, torch.zeros_like(value))
            tie = (number, rank) if last else (-number, -rank)
            pick = chosen(tie + (summaries[f"{end}_position"], summaries[f"{end}_attempt"],
                                 summaries[f"{end}_iteration"]), last=last)
            for part in _STAMP_PARTS:
                merged[f"{end}_{part}"][which] = summaries[f"{end}_{part}"][pick]
        return merged

    def about(self, summaries, reference):
        reference = torch.broadcast_to(self._real(reference), summaries["reference"].shape)
        moved = torch.where(summaries["count"] > 0, summaries["reference"] - reference,
                            torch.zeros_like(summaries["reference"]))
        rebased = dict(summaries)
        rebased["squares"] = summaries["squares"] + 2 * moved * summaries["total"] + summaries["weight"] * moved * moved
        rebased["total"] = summaries["total"] + summaries["weight"] * moved
        rebased["reference"] = reference.clone()
        return rebased

    # -- reading -----------------------------------------------------------------------------

    def parts(self, summaries) -> Mapping[str, np.ndarray]:
        return {name: summaries[name].detach().cpu().numpy() for name, _ in PARTS}

    def mean(self, summaries) -> np.ndarray:
        weight = summaries["weight"]
        mean = torch.where(weight > 0, summaries["reference"] + summaries["total"] / weight,
                           torch.full_like(weight, torch.nan))
        return mean.cpu().numpy()

    def total(self, summaries) -> np.ndarray:
        weight = summaries["weight"]
        total = torch.where(weight > 0, summaries["reference"] * weight + summaries["total"],
                            torch.full_like(weight, torch.nan))
        return total.cpu().numpy()

    def sample_deviation(self, summaries) -> np.ndarray:
        count, weight = summaries["count"].to(torch.float64), summaries["weight"]
        freedom = torch.where(weight == count, count - 1, weight * (count - 1) / count)
        spread = torch.clamp(summaries["squares"] - summaries["total"] ** 2 / weight, min=0.0) / freedom
        return torch.where(count > 1, torch.sqrt(spread), torch.full_like(weight, torch.nan)).cpu().numpy()

    # -- the values of one tensor, whole -------------------------------------------------------

    def finite_range(self, values) -> tuple[float, float] | None:
        values = self._real(values)
        finite = values[torch.isfinite(values)]
        return (float(finite.min()), float(finite.max())) if finite.numel() else None

    def block_means(self, grid, block: int) -> np.ndarray:
        grid = self._real(grid)
        rows, columns = grid.shape
        finite = torch.isfinite(grid)
        of_row = torch.arange(rows, device=self.device) // block
        of_column = torch.arange(columns, device=self.device) // block

        def pooled(values: torch.Tensor) -> torch.Tensor:
            by_row = torch.zeros(int(of_row[-1]) + 1, columns, dtype=torch.float64, device=self.device).index_add_(0, of_row, values)
            return torch.zeros(by_row.shape[0], int(of_column[-1]) + 1, dtype=torch.float64,
                               device=self.device).index_add_(1, of_column, by_row)

        return (pooled(torch.where(finite, grid, torch.zeros_like(grid))) / pooled(finite.to(torch.float64))).cpu().numpy()

    def histogram(self, values, bins: int, low: float, high: float) -> tuple[np.ndarray, np.ndarray, int]:
        values = self._real(values).reshape(-1)
        inside = values[torch.isfinite(values) & (values >= low) & (values <= high)]
        outside = int(values.numel() - inside.numel())
        if high == low:
            return np.array([low - 0.5, high + 0.5]), np.array([inside.numel()], np.int64), outside
        counts = torch.histc(inside, bins=bins, min=low, max=high)
        return np.linspace(low, high, bins + 1), counts.to(torch.int64).cpu().numpy(), outside

    def pixel_levels(self, values, low: float, high: float) -> np.ndarray:
        values = self._real(values)
        level = torch.where(torch.isfinite(values), (values - low) / ((high - low) or 1.0) * 255.0, torch.zeros_like(values))
        return torch.clamp(torch.round(level), 0, 255).to(torch.uint8).cpu().numpy()

    def difference(self, a, b) -> np.ndarray:
        return (self._real(a) - self._real(b)).cpu().numpy()

    def distance(self, a, b) -> float:
        apart = self._real(a) - self._real(b)
        finite = apart[torch.isfinite(apart)]
        return float(torch.sqrt(torch.sum(finite * finite))) if finite.numel() else float("nan")

    def distances(self, a, b) -> np.ndarray:
        apart = self._real(a) - self._real(b)
        apart = apart.reshape(apart.shape[0], math.prod(apart.shape[1:]))
        finite = torch.isfinite(apart)
        squares = torch.where(finite, apart, torch.zeros_like(apart)) ** 2
        found = torch.sqrt(squares.sum(dim=1))
        return torch.where(finite.any(dim=1), found, torch.full_like(found, float("nan"))).cpu().numpy()

    def relative_distances(self, a, b) -> np.ndarray:
        b = self._real(b)
        apart = self._real(a) - b
        apart, b = (each.reshape(each.shape[0], math.prod(each.shape[1:])) for each in (apart, b))
        finite = torch.isfinite(apart)
        zero = torch.zeros_like(apart)
        distance = torch.sqrt((torch.where(finite, apart, zero) ** 2).sum(dim=1))
        size = torch.sqrt((torch.where(finite, b, zero) ** 2).sum(dim=1))
        found = distance / torch.where(size > 0, size, torch.ones_like(size))
        return torch.where(finite.any(dim=1) & (size > 0), found, torch.full_like(found, float("nan"))).cpu().numpy()

    def difference_size(self, apart) -> Mapping[str, float]:
        apart = self._real(apart)
        finite = torch.abs(apart[torch.isfinite(apart)])
        return {"elements": int(apart.numel()), "differing": int(torch.count_nonzero(finite)),
                "nonfinite": int(apart.numel() - finite.numel()),
                "greatest": float(finite.max()) if finite.numel() else 0.0,
                "mean": float(finite.mean()) if finite.numel() else 0.0}


__all__ = ["TorchOperators"]
