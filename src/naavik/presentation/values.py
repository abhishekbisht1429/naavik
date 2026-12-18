"""Recorded tensors, tables and pictures, as what a chart of them shows.

`data_recorder` writes a tensor as `.npy` and a table as CSV, one file per
recorded iteration. `recorded_value` reads one and gives it as a view draws
it: a line, a grid of cells, a histogram, an image, or rows of a table,
within a budget (a long line keeps its extremes, a large grid is pooled, a
long table is cut, a crowd of points is thinned, each said in the notes).
A tensor of points (N × 2 or N × 3) or a table of two or three columns of
numbers is drawn as a scatter, its points coloured by a column, or by
another quantity recorded with it (one value per point: class labels). `compared_values` gives one
quantity of two sessions side by side, with their difference. A picture is
given as it was recorded: nothing of it is computed.

A tensor of any rank is drawn as a line or grid of a slice: the view draws
the trailing axes, and the leading ones are fixed at an index each (`at`).
"""

from __future__ import annotations

import base64
import math
import os
from dataclasses import replace

import numpy as np

from naavik.data_files import Picture
from naavik.presentation.computing import operators
from naavik.presentation.decoding import counted as counted_of, numbers
from naavik.presentation.presentations import (VIEWS, Budget, ComparedTable, Difference, PresentationError,
                                               RecordedSession, RecordedValue, ValueCells, ValueHistogram,
                                               ValueImage, ValueLine, ValuePicture, ValueScatter, ValuesCompared,
                                               ValueTable)
from naavik.presentation.reading import read_data_file, recorded_scalars
from naavik.presentation.series import Series
from naavik.quantities import QuantityDeclaration

#: The bins of a histogram unless asked otherwise.
DEFAULT_BINS = 30


def views_of(kind: str, shape) -> tuple[str, ...]:
    """What a tensor, table or picture of `shape` can be drawn as."""
    if kind == "picture":
        return ("picture",)
    if kind == "table":
        return tuple(view for view in VIEWS if view in {"line", "histogram", "table"} | ({"scatter"} if shape[1] >= 2 else set()))
    rank = len(shape)
    can = {"histogram"} | ({"line"} if rank >= 1 else set()) | ({"heatmap"} if rank >= 2 else set()) \
        | ({"image"} if _image_shape(shape) else set()) | ({"table"} if rank <= 2 else set()) \
        | ({"scatter"} if rank == 2 and shape[1] in (2, 3) else set())
    return tuple(view for view in VIEWS if view in can)


def suggested_view(kind: str, shape, configured: str | None) -> str:
    """The view it opens as: the one its config suggests when that can draw
    it, else one chosen from its shape."""
    possible = views_of(kind, shape)
    if configured in possible:
        return configured
    if kind == "picture":
        return "picture"
    if kind == "table" or len(shape) == 0:
        return "table"
    if len(shape) == 1:
        return "line"
    return "image" if len(shape) == 3 and "image" in possible else "heatmap"


def recorded_value(session: RecordedSession, quantity: str, *, iteration: int | None = None, view: str | None = None,
                   at=(), bins: int = DEFAULT_BINS, over: tuple[float, float] | None = None,
                   across: str | None = None, columns=None, colour_by: str | None = None,
                   budget: Budget = Budget()) -> RecordedValue:
    """The tensor, table or picture `quantity` that `session` recorded at `iteration`
    (None: its latest), as `view` draws it (None: the suggested one).

    `at`: the index of each leading axis a tensor's view does not draw.
    `bins`: a histogram's. `over`: the range a grid's colours, an image's
    grey levels or a histogram's bins span (None: the values' own). For a
    table drawn as lines, `across` is the column on x (None: the row number)
    and `columns` the ones drawn; as a histogram, `columns` names the one
    counted; as a scatter, `columns` names the two or three coordinates
    (None: its first two columns of numbers). `colour_by`, as a scatter: a
    table's column, or another quantity the session recorded at the same
    iteration with one value per point (None: no colour)."""
    saved, files, declared = _saved(session, quantity)
    iteration = max(files) if iteration is None else iteration
    if iteration not in files:
        raise PresentationError(f"{session.session_id} did not record {quantity} at iteration {iteration} "
                                f"(it did at: {', '.join(map(str, sorted(files)))})")
    value, said = _drawn_as(saved, read_data_file(session, saved, files[iteration]))
    if saved.kind == "picture":
        if view not in (None, "picture") or colour_by is not None:
            raise PresentationError(f"{quantity} is a picture: it is shown as it was recorded, not as "
                                    f"{view or 'a scatter'!r}")
        return _picture(quantity, iteration, tuple(sorted(files)), value)
    shape = tuple(value.shape) if saved.kind != "table" else (len(value[1]), len(value[0]))
    possible = views_of(saved.kind, shape)
    view = suggested_view(saved.kind, shape, saved.view) if view is None else view
    if view not in possible:
        raise PresentationError(f"{quantity} cannot be drawn as {view!r} (it can as: {', '.join(possible)})")
    shown = RecordedValue(
        quantity=quantity, kind=saved.kind, iteration=iteration, iterations=tuple(sorted(files)), shape=shape,
        dtype=value.dtype.name if saved.kind != "table" else None,
        columns=None if saved.kind != "table" else tuple(value[0]), view=view, views=possible, at=())
    if colour_by is not None and view != "scatter":
        raise PresentationError(f"only a scatter is coloured by another value; {quantity} is drawn as {view!r}")
    if saved.kind != "table":
        drawn = _tensor(shown, value, at, _bins(bins), over, budget, declared)
        if colour_by is not None:
            drawn = _coloured(drawn, colour_by, _quantity_colours(session, colour_by, iteration, value.shape[0]), budget)
        return replace(drawn, notes=said + drawn.notes)
    drawn = _table(shown, value, _bins(bins), across, columns, budget)
    if colour_by is not None:
        drawn = _coloured(drawn, colour_by, _column_colours(value, colour_by, quantity), budget)
    return drawn


def compared_values(a: RecordedSession, b: RecordedSession, quantity: str, *, iteration: int | None = None,
                    view: str | None = None, at=(), bins: int = DEFAULT_BINS, budget: Budget = Budget()
                    ) -> ValuesCompared:
    """`quantity` of sessions A and B at an iteration both recorded it
    (None: the latest such). Two tensors are drawn as `view` on one scale,
    with A − B when their shapes are equal; two tables are matched row by
    row; two pictures are given side by side."""
    (saved_a, files_a, declared_a), (saved_b, files_b, declared_b) = _saved(a, quantity), _saved(b, quantity)
    # Their axes are named as both declare them; as they declare them differently, by index.
    declared = declared_a if declared_a == declared_b else None
    if saved_a.kind != saved_b.kind:
        raise PresentationError(f"A's {quantity} is a {saved_a.kind} and B's a {saved_b.kind}: they are not compared")
    shared = tuple(sorted(set(files_a) & set(files_b)))
    if not shared:
        raise PresentationError(f"they recorded {quantity} at no iteration in common")
    iteration = shared[-1] if iteration is None else iteration
    if iteration not in shared:
        raise PresentationError(f"they did not both record {quantity} at iteration {iteration} "
                                f"(both did at: {', '.join(map(str, shared))})")
    (value_a, _), (value_b, _) = (_drawn_as(saved_a, read_data_file(a, saved_a, files_a[iteration])),
                                  _drawn_as(saved_b, read_data_file(b, saved_b, files_b[iteration])))
    if saved_a.kind == "picture":
        return ValuesCompared(quantity, iteration, shared, _picture(quantity, iteration, shared, value_a),
                              _picture(quantity, iteration, shared, value_b), None, None, None,
                              ("two pictures, side by side: no difference is drawn",))
    if saved_a.kind == "table":
        return ValuesCompared(quantity, iteration, shared, None, None, None, None,
                              _joined(value_a, value_b, budget), ())
    views = tuple(each for each in views_of("tensor", value_a.shape) if each != "table")
    if view is None:
        view = suggested_view("tensor", value_a.shape, saved_a.view)
        view = "histogram" if view == "table" else view
    if view not in views:
        raise PresentationError(f"{quantity} cannot be compared as {view!r} (it can as: {', '.join(views)})")

    def drawn(session_id: str, value: np.ndarray, as_view: str, scale) -> RecordedValue:
        shown = RecordedValue(quantity=quantity, kind="tensor", iteration=iteration, iterations=shared,
                              shape=tuple(value.shape), dtype=value.dtype.name, columns=None, view=as_view,
                              views=views, at=())
        return _tensor(shown, value, at, _bins(bins), scale, budget, declared)

    scale = operators().finite_range(np.concatenate([np.asarray(value_a, np.float64).ravel(),
                                                     np.asarray(value_b, np.float64).ravel()]))
    shown_a, shown_b = drawn(a.session_id, value_a, view, scale), drawn(b.session_id, value_b, view, scale)
    if view == "scatter":                           # two crowds of points, drawn together: no difference
        return ValuesCompared(quantity, iteration, shared, shown_a, shown_b, None, None, None, ())
    if value_a.shape != value_b.shape:
        return ValuesCompared(quantity, iteration, shared, shown_a, shown_b, None, None, None,
                              ("their shapes differ: no difference is drawn",))
    apart = operators().difference(value_a, value_b)
    summary = Difference(**operators().difference_size(apart))
    reach = summary.greatest or 1.0
    # The difference of two images is drawn as a grid: its sign matters. Its colours are centred on 0.
    difference = drawn("A − B", apart, "heatmap" if view == "image" else view,
                       None if view == "histogram" else (-reach, reach))
    return ValuesCompared(quantity, iteration, shared, shown_a, shown_b, difference, summary, None, ())


# -- reading ---------------------------------------------------------------------------------


def _saved(session: RecordedSession, quantity: str):
    """(what the session's events say of the quantity's files, its file by iteration, what the session
    declares of it: None if nothing)."""
    with recorded_scalars(session.session_dir, store=session.store, host=session.host) as recorded:
        saved = recorded.saved.get(quantity)
        if saved is None:
            raise PresentationError(f"{session.session_id} recorded no tensor or table named {quantity} "
                                    f"(it recorded: {', '.join(sorted(recorded.saved)) or 'none'})")
        return saved, dict(saved.files), recorded.declared.get(quantity)


def _bins(bins: int) -> int:
    if isinstance(bins, bool) or not isinstance(bins, int) or bins < 1:
        raise PresentationError(f"a histogram's bins is an integer of at least 1; got {bins!r}")
    return bins


def _drawn_as(saved, value):
    """(what is drawn of a file's value, what is said of it): a tensor, a
    table or a picture as it is; a summary as the mean of each of its entries, a tensor of
    the value's shape beside its samples."""
    if saved.kind != "summary":
        return value, ()
    shape = next(iter(value.values())).shape
    summaries = operators().of_parts({name: part.reshape(-1) for name, part in value.items()})
    counted, _ = counted_of(summaries)
    return (np.asarray(operators().mean(summaries)).reshape(shape),
            (f"a summary: the mean of each entry over its samples ({counted} values counted)",))


def _picture(quantity: str, iteration: int, iterations: tuple[int, ...], picture: Picture) -> RecordedValue:
    return RecordedValue(
        quantity=quantity, kind="picture", iteration=iteration, iterations=iterations,
        shape=(picture.height, picture.width), dtype=None, columns=None, view="picture", views=("picture",), at=(),
        picture=ValuePicture(picture.width, picture.height, base64.b64encode(picture.png).decode("ascii")))


# -- tensors ---------------------------------------------------------------------------------


def _image_shape(shape) -> tuple[int, int, int] | None:
    """(channels, height, width) of an image: HW, or CHW with 1, 3 or 4 channels."""
    if len(shape) == 2:
        return 1, shape[0], shape[1]
    return tuple(shape) if len(shape) == 3 and shape[0] in (1, 3, 4) else None


def _tensor(shown: RecordedValue, array: np.ndarray, at, bins: int, over, budget: Budget,
            declared: QuantityDeclaration | None = None) -> RecordedValue:
    rank = array.ndim
    drawn = {"line": min(1, rank), "heatmap": min(2, rank)}.get(shown.view, rank)
    at = tuple(min(max(int(at[axis]) if axis < len(at) else 0, 0), array.shape[axis] - 1) for axis in range(rank - drawn))
    shown = replace(shown, at=at)
    if shown.view == "line":
        line, notes = _line(shown.quantity, np.asarray(array[at], np.float64), budget)
        return replace(shown, lines=(line,), notes=notes)
    if shown.view == "heatmap":
        cells, notes = _cells(np.asarray(array[at], np.float64), over, budget, _grid_axes(declared, array.shape))
        return replace(shown, cells=cells, notes=notes)
    if shown.view == "histogram":
        return replace(shown, histogram=histogram_of(np.asarray(array, np.float64).ravel(), bins, over))
    if shown.view == "image":
        return replace(shown, image=_image(array, over))
    if shown.view == "scatter":
        named = _grid_axes(declared, array.shape).get("column_labels") or ("x", "y", "z")[:array.shape[1]]
        return _scattered(shown, [np.asarray(array[:, axis], np.float64) for axis in range(array.shape[1])], named, budget)
    rows = array.shape[0] if rank >= 1 else 1
    grid = np.asarray(array, np.float64).reshape(rows, -1)[:budget.rows]
    return replace(shown, table=ValueTable(
        tuple(str(column) for column in range(grid.shape[1])) if rank == 2 else ("value",),
        tuple(numbers(row) for row in grid), rows),
        notes=(f"the first {budget.rows} of {rows} rows",) if rows > budget.rows else ())


def _line(name: str, values: np.ndarray, budget: Budget) -> tuple[ValueLine, tuple[str, ...]]:
    """A line of the values by their index; longer than the budget, in
    buckets each keeping its first, lowest, highest and last value."""
    count = len(values)
    if count <= budget.points:
        return ValueLine(name, tuple(float(index) for index in range(count)), numbers(values)), ()
    width = 2
    while math.ceil(count / width) > budget.points // 4:
        width *= 2
    series = Series()
    order = np.arange(1, count + 1)
    series.record(order, np.ones(count, np.int64), order, values, np.zeros(count))
    _, summaries = series.buckets(width)
    buckets = operators().parts(summaries)
    kept = np.unique(np.concatenate([buckets["first_iteration"], buckets["last_iteration"],
                                     buckets["low_iteration"][buckets["count"] > 0],
                                     buckets["high_iteration"][buckets["count"] > 0]])) - 1
    return (ValueLine(name, tuple(float(index) for index in kept), numbers(values[kept])),
            (f"{count} values shown as {len(kept)}: the first, lowest, highest and last of every {width}",))


def _grid_axes(declared: QuantityDeclaration | None, shape) -> dict:
    """What a grid of the last two axes of a tensor of `shape` is told of them: the names and labels the
    recorder declared, when it declared as many axes as the tensor has and labels one per index."""
    if declared is None or declared.axes is None or len(declared.axes) != len(shape) or len(shape) < 2:
        return {}
    (row_axis, rows), (column_axis, columns) = zip(declared.axes[-2:], shape[-2:])
    labels = lambda axis, count: declared.labels.get(axis) if len(declared.labels.get(axis, ())) == count else None  # noqa: E731
    return dict(row_axis=row_axis, column_axis=column_axis, row_labels=labels(row_axis, rows),
                column_labels=labels(column_axis, columns))


def _cells(grid: np.ndarray, over, budget: Budget, axes: dict | None = None) -> tuple[ValueCells, tuple[str, ...]]:
    """A grid's cells, its axes named and labelled as `axes` says; with more than the budget's, pooled:
    each cell shown is the mean of the finite values of a block (and its labels are left out)."""
    rows, columns = grid.shape
    axes = dict(axes or {})
    notes: tuple[str, ...] = ()
    if rows * columns > budget.cells:
        block = math.ceil(math.sqrt(rows * columns / budget.cells))
        grid = operators().block_means(grid, block)
        notes = (f"{rows} × {columns} cells shown as {grid.shape[0]} × {grid.shape[1]}: each the mean of a block "
                 f"of up to {block} × {block}",)
        axes.update(row_labels=None, column_labels=None)
    low, high = over or operators().finite_range(grid) or (0.0, 1.0)
    return ValueCells(grid.shape[0], grid.shape[1], numbers(grid), float(low), float(high), **axes), notes


def histogram_of(values: np.ndarray, bins: int, over=None) -> ValueHistogram:
    """`values` counted in `bins` equal bins over `over` (by default from
    their least to their greatest finite value); a value not finite, or
    outside, is left out and counted."""
    span = over or operators().finite_range(values)
    if span is None:
        return ValueHistogram((), (), int(values.size))
    edges, counts, outside = operators().histogram(values, bins, float(span[0]), float(span[1]))
    return ValueHistogram(tuple(float(edge) for edge in edges), tuple(int(count) for count in counts), outside)


def _image(array: np.ndarray, over) -> ValueImage:
    """An image's pixels: `uint8` as it is, any other type scaled from its
    least to its greatest finite value; a value not finite is drawn black."""
    channels, height, width = _image_shape(array.shape)
    planes = np.asarray(array, np.float64).reshape(channels, height, width)
    low, high = over or ((0.0, 255.0) if array.dtype == np.uint8 else operators().finite_range(planes) or (0.0, 1.0))
    level = operators().pixel_levels(planes, low, high)
    rgba = np.full((height, width, 4), 255, np.uint8)
    for channel in range(3):
        rgba[..., channel] = level[0 if channels == 1 else channel]
    if channels == 4:
        rgba[..., 3] = level[3]
    return ValueImage(width, height, base64.b64encode(rgba.tobytes()).decode("ascii"), float(low), float(high))


# -- tables ----------------------------------------------------------------------------------


def _number(cell: str) -> float | None:
    """A cell as a number (`nan`, `inf`, `-inf` as Python writes them; an
    empty one is not a number recorded: NaN); None when it is not one."""
    cell = cell.strip()
    if cell == "":
        return math.nan
    try:
        return float(cell)
    except ValueError:
        return None


def _column(table, name: str) -> list[float] | None:
    """A column's cells as numbers; None when any cell is not one (a column of names)."""
    header, rows = table
    index = header.index(name)
    numbers = [_number(row[index]) for row in rows]
    return None if any(number is None for number in numbers) else numbers


def _table(shown: RecordedValue, table, bins: int, across: str | None, columns, budget: Budget) -> RecordedValue:
    header, rows = table
    if shown.view == "table":
        return replace(shown, table=ValueTable(tuple(header), tuple(tuple(row) for row in rows[:budget.rows]), len(rows)),
                       notes=(f"the first {budget.rows} of {len(rows)} rows",) if len(rows) > budget.rows else ())
    for name in ([across] if across is not None else []) + list(columns or ()):
        if name not in header:
            raise PresentationError(f"{shown.quantity} has no column {name!r} (it has: {', '.join(header)})")
    numeric = [name for name in header if _column(table, name) is not None]
    wanted = list(columns) if columns else [name for name in numeric if name != across][:1] or numeric[:1]
    if not wanted or any(name not in numeric for name in wanted + ([across] if across is not None else [])):
        raise PresentationError(f"{shown.quantity}: no column of numbers to draw"
                                + (f" among {', '.join(wanted)}" if wanted else ""))
    if shown.view == "histogram":
        return replace(shown, histogram=histogram_of(np.array(_column(table, wanted[0]), np.float64), bins, None))
    if shown.view == "scatter":
        named = list(columns) if columns else numeric[:2]
        if len(named) not in (2, 3) or any(name not in numeric for name in named):
            raise PresentationError(f"{shown.quantity}: a scatter takes two or three columns of numbers"
                                    + (f"; got {', '.join(named)}" if columns else f" (its columns of numbers: {', '.join(numeric) or 'none'})"))
        return _scattered(shown, [np.asarray(_column(table, name), np.float64) for name in named], named, budget)
    x = list(range(len(rows))) if across is None else _column(table, across)
    notes = (f"the first {budget.points} of {len(rows)} rows",) if len(rows) > budget.points else ()
    return replace(shown, notes=notes, lines=tuple(
        ValueLine(name, tuple(float(value) for value in x[:budget.points]), numbers(_column(table, name)[:budget.points]))
        for name in wanted))


# -- scatters --------------------------------------------------------------------------------


def _thinned(count: int, budget: Budget) -> np.ndarray:
    """The indices of the points shown of `count`: every one, or past the budget, evenly spread."""
    shown = budget.scatter_points
    if count <= shown:
        return np.arange(count)
    # Whole indices, evenly from the first to the last (an index, never a value, is computed here).
    return np.unique(np.asarray([index * (count - 1) // max(1, shown - 1) for index in range(shown)], np.int64))


def _scattered(shown: RecordedValue, coordinates: list[np.ndarray], named, budget: Budget) -> RecordedValue:
    """Points of two or three coordinates (`named` so), thinned to the budget."""
    count = len(coordinates[0])
    kept = _thinned(count, budget)
    third = len(coordinates) == 3
    notes = (f"{count} points shown as {len(kept)}, spread evenly",) if len(kept) < count else ()
    return replace(shown, notes=notes, scatter=ValueScatter(
        x_axis=named[0], y_axis=named[1], z_axis=named[2] if third else None,
        x=numbers(coordinates[0][kept]), y=numbers(coordinates[1][kept]),
        z=numbers(coordinates[2][kept]) if third else None, recorded=count))


#: A colouring of whole numbers with at most this many distinct values names classes; more is a scale.
MOST_CLASSES = 20


def _colours(values: list) -> dict:
    """Each point's colour: names, or whole numbers with few distinct values, as labels; else numbers."""
    as_numbers = [_number(value) if isinstance(value, str) else float(value) for value in values]
    if any(number is None for number in as_numbers):
        return {"labels": tuple(str(value) for value in values)}
    finite = [number for number in as_numbers if math.isfinite(number)]
    if finite and all(number.is_integer() for number in finite) and len(set(finite)) <= MOST_CLASSES:
        return {"labels": tuple(str(int(number)) if math.isfinite(number) else "not finite" for number in as_numbers)}
    return {"shades": numbers(np.asarray(as_numbers, np.float64))}


def _quantity_colours(session: RecordedSession, colour_by: str, iteration: int, count: int) -> dict:
    """The colours of `count` points from another quantity the session recorded at `iteration`."""
    saved, files, _ = _saved(session, colour_by)
    if iteration not in files:
        raise PresentationError(f"{session.session_id} did not record {colour_by} at iteration {iteration}, "
                                "so the points cannot be coloured by it")
    if saved.kind == "picture":
        raise PresentationError(f"{colour_by} is a picture: it holds no value per point to colour by")
    value, _ = _drawn_as(saved, read_data_file(session, saved, files[iteration]))
    if saved.kind == "table" or value.ndim != 1 or len(value) != count:
        shape = (len(value[1]), len(value[0])) if saved.kind == "table" else tuple(value.shape)
        raise PresentationError(f"{colour_by} does not hold one value per point ({count}), so the points cannot be "
                                f"coloured by it (its shape: {shape})")
    return _colours(list(np.asarray(value).tolist()))


def _column_colours(table, colour_by: str, quantity: str) -> dict:
    header, rows = table
    if colour_by not in header:
        raise PresentationError(f"{quantity} has no column {colour_by!r} to colour by (it has: {', '.join(header)})")
    index = header.index(colour_by)
    return _colours([row[index] for row in rows])


def _coloured(drawn: RecordedValue, colour_by: str, colours: dict, budget: Budget) -> RecordedValue:
    """The scatter with each point shown given its colour."""
    kept = _thinned(drawn.scatter.recorded, budget)
    labels = colours.get("labels")
    shades = colours.get("shades")
    labels = None if labels is None else tuple(labels[index] for index in kept)
    return replace(drawn, scatter=replace(
        drawn.scatter, colour_by=colour_by, labels=labels, label_order=tuple(dict.fromkeys(labels or ())),
        shades=None if shades is None else tuple(shades[index] for index in kept)))


def _joined(a, b, budget: Budget) -> ComparedTable:
    """A and B row by row: by a key column when both have one (a column of
    unique names in each), else by row number; the columns both have."""
    (header_a, rows_a), (header_b, rows_b) = a, b

    def names_uniquely(table, name: str) -> bool:
        header, rows = table
        cells = [row[header.index(name)] for row in rows]
        return _column(table, name) is None and len(set(cells)) == len(cells)

    key = next((name for name in header_a if name in header_b and names_uniquely(a, name) and names_uniquely(b, name)), None)
    shared = [name for name in header_a if name != key and name in header_b]
    numeric = {name: _column(a, name) is not None and _column(b, name) is not None for name in shared}

    def keyed(header, rows) -> dict[str, list[str]]:
        return {str(index) if key is None else row[header.index(key)]: row for index, row in enumerate(rows)}

    by_a, by_b = keyed(header_a, rows_a), keyed(header_b, rows_b)
    keys = list(by_a) + [each for each in by_b if each not in by_a]
    shown = keys[:budget.rows]
    cells = {side: [tuple(None if each not in by else by[each][header.index(name)] for name in shared) for each in shown]
             for side, by, header in (("a", by_a, header_a), ("b", by_b, header_b))}

    def column(side: str, index: int) -> list[float]:
        """A column of the rows shown as numbers: NaN where a row has no cell."""
        return [math.nan if row[index] is None else _number(row[index]) for row in cells[side]]

    # A − B of every column of numbers, cell by cell; nothing where either side has no number.
    apart = [numbers(operators().difference(column("a", index), column("b", index))) if numeric[name]
             else (None,) * len(shown) for index, name in enumerate(shared)]
    joined = [(each, cells["a"][row], cells["b"][row], tuple(of_column[row] for of_column in apart))
              for row, each in enumerate(shown)]
    return ComparedTable(key, tuple((name, numeric[name]) for name in shared), tuple(joined), len(keys),
                         tuple(name for name in header_a if name != key and name not in header_b),
                         tuple(name for name in header_b if name != key and name not in header_a))


__all__ = ["DEFAULT_BINS", "compared_values", "recorded_value", "suggested_view", "views_of"]
