"""Data files (`naavik.data_files`): each format reads back what it wrote, a file's format is the
one its event names, and what was recorded before formats were named still reads."""

from __future__ import annotations

import dataclasses
import io

import numpy as np
import pytest
import torch

from naavik import events, presentation
from naavik.data_files import (DATA_FILE_FORMATS, CsvFormat, DataDescription, DataFileFormat, NpyFormat,
                               SessionDataSaved, Table, data_file_format)
from naavik.presentation import PresentationError, RecordedSession
from naavik.session.session_events import SESSION_EVENTS_FILE


def written(file_format: DataFileFormat, value) -> tuple[bytes, DataDescription]:
    file = io.BytesIO()
    description = file_format.write(value, file)
    return file.getvalue(), description


@pytest.mark.parametrize("value", [
    np.arange(24, dtype=np.int64).reshape(2, 3, 4),
    np.array([[0.5, float("nan")], [float("inf"), -1.0]], dtype=np.float32),
    np.array([True, False]),
    np.float64(2.5),                                            # no axes at all
])
def test_a_tensor_reads_back_as_it_was_written_from_its_bytes_and_from_its_file(tmp_path, value):
    content, description = written(NpyFormat(), value)
    assert description == DataDescription(shape=np.shape(value), dtype=np.asarray(value).dtype.name)
    (tmp_path / "value.npy").write_bytes(content)
    for read in (NpyFormat().read(content), NpyFormat().read(tmp_path / "value.npy"), NpyFormat().read(str(tmp_path / "value.npy"))):
        assert read.dtype == np.asarray(value).dtype and read.shape == np.shape(value)
        assert np.array_equal(read, value, equal_nan=np.asarray(value).dtype.kind == "f")


def test_a_torch_tensor_is_written_as_the_array_it_holds():
    tensor = torch.arange(6, dtype=torch.float32).reshape(2, 3)
    assert NpyFormat().accepts(tensor) and NpyFormat().accepts(tensor.numpy()) and not NpyFormat().accepts([1.0, 2.0])
    content, description = written(NpyFormat(), tensor)
    assert description == DataDescription(shape=(2, 3), dtype="float32")
    assert np.array_equal(NpyFormat().read(content), tensor.numpy())


def test_a_tensor_file_is_read_as_it_is_used_not_all_at_once(tmp_path):
    np.save(tmp_path / "large.npy", np.arange(1000.0).reshape(100, 10))
    opened = NpyFormat().read(tmp_path / "large.npy")
    assert isinstance(opened, np.memmap)                         # a slice reads only its part
    assert list(opened[7, :3]) == [70.0, 71.0, 72.0]


def test_a_table_reads_back_its_columns_and_its_rows_of_cells(tmp_path):
    table = {"name": ["a", "b, c"], "loss": [0.5, float("nan")], "kept": torch.tensor([1, 0])}
    assert CsvFormat().accepts(table) and not CsvFormat().accepts([1, 2])
    content, description = written(CsvFormat(), table)
    assert description == DataDescription(shape=(2, 3), columns=("name", "loss", "kept"))
    (tmp_path / "table.csv").write_bytes(content)
    for read in (CsvFormat().read(content), CsvFormat().read(tmp_path / "table.csv")):
        assert read == Table(("name", "loss", "kept"), (("a", "0.5", "1"), ("b, c", "nan", "0")))
    assert CsvFormat().read(b"") == Table((), ())


def test_a_file_that_is_not_of_its_format_is_refused_saying_why(tmp_path):
    with pytest.raises((ValueError, OSError)):
        NpyFormat().read(b"not a tensor")
    with pytest.raises(OSError):
        NpyFormat().read(tmp_path / "missing.npy")
    with pytest.raises(ValueError, match="row 2 has 1 cells, the header 2"):
        CsvFormat().read(b"a,b\n1,2\n3\n")
    with pytest.raises(ValueError, match="equal lengths"):
        written(CsvFormat(), {"a": [1, 2], "b": [1]})


def test_a_format_is_found_by_the_name_its_event_says_and_by_kind_for_events_that_said_none():
    assert [(item.name, item.kind, item.extension) for item in DATA_FILE_FORMATS] == [
        ("npy", "tensor", "npy"), ("csv", "table", "csv"), ("summary", "summary", "npz"),
        ("png", "picture", "png")]
    assert isinstance(data_file_format("npy", "tensor"), NpyFormat) and isinstance(data_file_format("csv", "table"), CsvFormat)
    # Recorded before formats were named: what a file of that kind was written in then.
    assert isinstance(data_file_format(None, "tensor"), NpyFormat) and isinstance(data_file_format(None, "table"), CsvFormat)
    with pytest.raises(ValueError, match="'parquet' is not a data file format; formats: npy, csv, summary, png"):
        data_file_format("parquet", "table")
    with pytest.raises(ValueError, match="'csv' holds a table, not a tensor"):
        data_file_format("csv", "tensor")
    with pytest.raises(ValueError, match="no data file format holds a sound"):
        data_file_format(None, "sound")


def test_the_saved_data_event_names_its_format_and_survives_a_store(tmp_path):
    said = SessionDataSaved(name="attention/l3", iteration=7, path="data/attention/l3/7.npy", kind="tensor",
                            shape=(2, 3), dtype="float32", view="heatmap", format="npy")
    with events.EventWriter(events.FileStore(tmp_path / SESSION_EVENTS_FILE)) as writer:
        writer.emit(said)
    (stored,) = [event for event in events.FileStore(tmp_path / SESSION_EVENTS_FILE).read().events
                 if event.type == "session.data_saved"]
    assert SessionDataSaved(**stored.data) == said
    assert events.decode(stored) == said
    # An event stored before formats were named (and before tensors were called so) still reads.
    earlier = {key: value for key, value in dataclasses.asdict(said).items() if key != "format"} | {"kind": "array"}
    assert SessionDataSaved(**earlier) == dataclasses.replace(said, format=None)


def recorded(session_dir, value, **said) -> RecordedSession:
    path = "data/weights/1.npy"
    (session_dir / path).parent.mkdir(parents=True, exist_ok=True)
    np.save(session_dir / path, value)
    with events.EventWriter(events.FileStore(session_dir / SESSION_EVENTS_FILE)) as writer:
        writer.emit(SessionDataSaved(name="weights", iteration=1, path=path, kind="tensor", shape=np.shape(value),
                                     dtype=value.dtype.name, **said))
    return RecordedSession(session_dir.name, str(session_dir))


def test_a_recorded_file_is_presented_in_the_format_its_event_names(tmp_path):
    for folder, said in (("named", {"format": "npy"}), ("earlier", {})):
        (tmp_path / folder).mkdir()
        shown = presentation.recorded_value(recorded(tmp_path / folder, np.arange(4.0), **said), "weights")
        assert shown.lines[0].y == (0.0, 1.0, 2.0, 3.0)
    for folder, said, why in (("unknown", {"format": "parquet"}, "'parquet' is not a data file format; formats: npy, csv, summary"),
                              ("another", {"format": "csv"}, "'csv' holds a table, not a tensor")):
        (tmp_path / folder).mkdir()
        with pytest.raises(PresentationError, match=f"data/weights/1.npy cannot be read: the data file format {why}"
                           if folder == "another" else f"data/weights/1.npy cannot be read: {why}"):
            presentation.recorded_value(recorded(tmp_path / folder, np.arange(4.0), **said), "weights")


def test_a_summary_reads_back_its_parts_each_of_the_values_shape(tmp_path):
    from naavik.data_files import SummaryFormat
    from naavik.summaries import PARTS, summary_operators

    operators = summary_operators("numpy")
    # Six entries (a 2 x 3 value), each summarised over four samples.
    samples = np.arange(24, dtype=np.float64).reshape(4, 6)
    merged = operators.merged(operators.of_values(np.ones(24, np.int64), samples.reshape(-1)), np.tile(np.arange(6), 4), 6)
    parts = {name: part.reshape(2, 3) for name, part in operators.parts(merged).items()}
    assert SummaryFormat().accepts(parts) and not SummaryFormat().accepts({"count": parts["count"]})
    content, description = written(SummaryFormat(), parts)
    assert description == DataDescription(shape=(2, 3))
    (tmp_path / "value.npz").write_bytes(content)
    for read in (SummaryFormat().read(content), SummaryFormat().read(tmp_path / "value.npz")):
        assert list(read) == [name for name, _ in PARTS]
        assert all(np.array_equal(read[name], parts[name], equal_nan=True) and read[name].shape == (2, 3) for name in read)
    # As summaries again, they say what the samples do.
    again = operators.of_parts({name: part.reshape(-1) for name, part in SummaryFormat().read(content).items()})
    assert operators.mean(again).tolist() == samples.mean(axis=0).tolist()
    assert isinstance(data_file_format("summary", "summary"), SummaryFormat)
    with pytest.raises(ValueError, match="parts are of one shape"):
        written(SummaryFormat(), {**parts, "count": parts["count"].reshape(-1)})
    lacking = io.BytesIO()
    np.savez(lacking, count=parts["count"])
    with pytest.raises(ValueError, match="not a summary: it lacks weight, reference"):
        SummaryFormat().read(lacking.getvalue())
    with pytest.raises(ValueError, match="not a summary: one array"):
        SummaryFormat().read(written(NpyFormat(), np.zeros(3))[0])
