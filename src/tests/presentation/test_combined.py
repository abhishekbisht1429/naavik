"""One analysis's quantity combined over its batches (`presentation.combined_value`): by a reducing strategy one
value of the quantity's own shape; by `concat` every value kept (numbers in order, a tensor's batches joined along
its sample axis, a table's rows appended); by nothing when nothing says a strategy."""

import numpy as np
import pytest

from naavik import events, presentation
from naavik.data_files import SessionDataSaved
from naavik.presentation import CombineNotChosen, PresentationError, Selection
from naavik.presentation import analyses
from naavik.quantities import CombineChoice
from naavik.session.session_events import SESSION_EVENTS_FILE
from tests.presentation.test_analyses import FILE, analysis

#: Three batches of 2, 2 and 1 samples: a score per sample and head.
SCORES = [np.array([[1.0, 10.0], [3.0, 30.0]]), np.array([[5.0, 50.0], [7.0, 70.0]]), np.array([[9.0, 90.0]])]
#: A count per pair of classes, a batch each.
COUNTS = [np.array([[1.0, 0.0], [2.0, 3.0]]), np.array([[4.0, 1.0], [0.0, 2.0]])]
DECLARED = {"scores": {"axes": ["sample", "head"], "sample_axis": "sample", "labels": {"head": ["cls", "sep"]}},
            "counts": {"axes": ["truth", "said"], "combine": "sum"}, "norm": {"family": "layer"}}


def table(root, index, name, texts) -> None:
    """A table the analysis `index` of `root` recorded, a batch each of `texts` (CSV)."""
    session_dir = root / "tasks" / "eval" / "probe" / f"{index:03d}" / "sessions" / "session_20261201_120000"
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        for iteration, text in enumerate(texts, start=1):
            path = f"data/{name}/{iteration}.csv"
            (session_dir / path).parent.mkdir(parents=True, exist_ok=True)
            (session_dir / path).write_text(text, encoding="utf-8")
            header = text.splitlines()[0].split(",")
            writer.emit(SessionDataSaved(name=name, iteration=iteration, path=path, kind="table",
                                         shape=(len(text.splitlines()) - 1, len(header)), columns=tuple(header)))


@pytest.fixture
def probed(tmp_path):
    """One analysis of one checkpoint: `loss` a number per batch, `norm` a family, `scores` a tensor with a sample
    axis, `counts` a tensor summed, `worst` a table; only `counts` says how it is combined."""
    analysis(tmp_path, 0, lr=0.1, seed=1, checkpoint=10, combine=None, declared=DECLARED,
             values=[{"loss": 1.0, "norm/fc1": 1.0, "norm/fc2": 2.0}, {"loss": 3.0, "norm/fc1": 3.0, "norm/fc2": 4.0},
                     {"loss": 8.0, "norm/fc1": 5.0, "norm/fc2": 6.0}],
             tensors={"scores": SCORES, "counts": COUNTS})
    table(tmp_path, 0, "worst", ["image,iou\na,0.1\nb,0.2\n", "image,iou\nc,0.3\n"])
    return Selection(directories=(str(tmp_path),))


def chosen(**by_quantity) -> dict:
    return {(FILE, quantity): choice for quantity, choice in by_quantity.items()}


def test_a_reducing_strategy_gives_one_value_of_the_quantitys_own_shape(probed):
    summed = presentation.combined_value(probed, "counts")                               # as its session declares
    assert (summed.combine, summed.batches, summed.kind, summed.shape, summed.view) == ("sum", 2, "tensor", (2, 2), "heatmap")
    assert (summed.cells.values, summed.cells.row_axis, summed.cells.column_axis) == ((5.0, 1.0, 2.0, 5.0), "truth", "said")
    assert (summed.iteration, summed.iterations) == (2, (1, 2))
    # A tensor's samples and its batches together are what is combined: its sample axis is left out.
    highest = presentation.combined_value(probed, "scores", combines=chosen(scores=CombineChoice("max")), view="table")
    assert (highest.shape, highest.batches, highest.table.rows) == ((2,), 3, ((9.0,), (90.0,)))
    mean = presentation.combined_value(probed, "scores", combines=chosen(scores=CombineChoice("mean")), view="line")
    assert mean.lines[0].y == (5.0, 50.0)                                                # over the five samples
    last = presentation.combined_value(probed, "norm", combines=chosen(norm=CombineChoice("last")), view="table")
    assert (last.shape, last.table.rows) == ((2,), ((5.0,), (6.0,)))
    one = presentation.combined_value(probed, "loss", combines=chosen(loss=CombineChoice("sum")))
    assert (one.shape, one.view, one.table.rows) == ((), "table", ((12.0,),))
    assert presentation.RecordedValue.from_json(summed.as_json()) == summed


def test_concat_keeps_every_value_numbers_in_order_a_tensor_along_its_sample_axis_a_tables_rows_appended(probed):
    numbers = presentation.combined_value(probed, "loss", combines=chosen(loss=CombineChoice("concat")))
    assert (numbers.combine, numbers.batches, numbers.shape, numbers.view, numbers.lines[0].y) == (
        "concat", 3, (3,), "line", (1.0, 3.0, 8.0))
    counted = presentation.combined_value(probed, "loss", combines=chosen(loss=CombineChoice("concat")), view="histogram", bins=2)
    assert counted.histogram.counts == (2, 1)
    family = presentation.combined_value(probed, "norm", combines=chosen(norm=CombineChoice("concat")), view="table")
    assert (family.shape, family.table.rows) == ((3, 2), ((1.0, 2.0), (3.0, 4.0), (5.0, 6.0)))
    joined = presentation.combined_value(probed, "scores", combines=chosen(scores=CombineChoice("concat")), view="table")
    assert (joined.shape, joined.batches) == ((5, 2), 3)                                 # 2 + 2 + 1 samples
    assert joined.table.rows == ((1.0, 10.0), (3.0, 30.0), (5.0, 50.0), (7.0, 70.0), (9.0, 90.0))
    drawn = presentation.combined_value(probed, "scores", combines=chosen(scores=CombineChoice("concat")), view="heatmap")
    assert (drawn.cells.row_axis, drawn.cells.column_axis, drawn.cells.column_labels) == ("sample", "head", ("cls", "sep"))
    rows = presentation.combined_value(probed, "worst", combines=chosen(worst=CombineChoice("concat")))
    assert (rows.kind, rows.shape, rows.columns, rows.view) == ("table", (3, 2), ("image", "iou"), "table")
    assert rows.table.rows == (("a", "0.1"), ("b", "0.2"), ("c", "0.3"))
    # The sample axis chosen where results are shown, in place of none declared: the classes said, joined.
    along = presentation.combined_value(probed, "counts", combines=chosen(counts=CombineChoice("concat", sample_axis="truth")),
                                        view="table")
    assert (along.shape, along.table.rows) == ((4, 2), ((1.0, 0.0), (2.0, 3.0), (4.0, 1.0), (0.0, 2.0)))


def test_the_quantities_say_what_each_can_be_combined_by_and_what_a_choice_is_made_for(probed):
    by_name = {each.name: each for each in presentation.analysis_quantities(probed).quantities}
    assert {name: (each.kind, each.combine, each.batches) for name, each in by_name.items()} == {
        "loss": ("scalar", None, 3), "norm": ("family", None, 3), "scores": ("tensor", None, 3),
        "counts": ("tensor", "sum", 2), "worst": ("table", None, 2)}
    assert by_name["worst"].combines == ("concat",) and by_name["scores"].sample_axis == "sample"
    assert {each.session_file for each in by_name.values()} == {FILE}
    # A table has no value per analysis: it is no measure of a chart.
    assert "worst" not in [each.name for each in presentation.chart_fields(presentation.analysis_quantities(probed)).fields]


def test_what_cannot_be_combined_is_refused_saying_why(probed, tmp_path, monkeypatch):
    with pytest.raises(CombineNotChosen, match="loss has no combine") as refused:
        presentation.combined_value(probed, "loss")
    assert refused.value.strategies == ("mean", "sum", "min", "max", "last", "concat")
    with pytest.raises(CombineNotChosen) as refused:
        presentation.combined_value(probed, "worst")
    assert refused.value.strategies == ("concat",)
    for quantity, choice, why in (
            ("worst", CombineChoice("mean"), "worst is a table: its batches' rows are appended"),
            ("counts", CombineChoice("concat"), r"counts has no sample axis.*choose it \(its axes: truth, said\)"),
            ("counts", CombineChoice("concat", sample_axis="image"), "counts has the axes truth, said; its samples cannot be along 'image'"),
            ("loss", CombineChoice("mean", sample_axis="image"), "loss is a number at each batch: it has no axis to hold samples"),
            ("missing", CombineChoice("mean"), "recorded nothing named missing")):
        with pytest.raises(PresentationError, match=why):
            presentation.combined_value(probed, quantity, combines=chosen(**{quantity: choice}))
    with pytest.raises(PresentationError, match="cannot be drawn as 'image'"):
        presentation.combined_value(probed, "loss", combines=chosen(loss=CombineChoice("concat")), view="image")
    # Too many values to keep whole: refused with what to do, never sampled.
    monkeypatch.setattr(analyses, "MOST_VALUES_OF_A_FILE", 8)
    monkeypatch.setattr("naavik.presentation.combined.MOST_VALUES_OF_A_FILE", 8)
    with pytest.raises(PresentationError, match="scores over 3 batches holds more than 8 values.*a reducing strategy.*summaries"):
        presentation.combined_value(probed, "scores", combines=chosen(scores=CombineChoice("concat")))
    analysis(tmp_path, 1, lr=0.1, seed=2, checkpoint=10, values=[{"loss": 1.0}])
    with pytest.raises(PresentationError, match="combined over the batches of one analysis; 2 are selected"):
        presentation.combined_value(probed, "loss")
