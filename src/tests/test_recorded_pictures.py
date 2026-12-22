"""Pictures a session draws: recorded by `data_recorder.pictures` as PNG files, each said by its event, and
presented as they were recorded."""

from __future__ import annotations

import base64
import io
import itertools

import numpy as np
import pytest
from matplotlib.figure import Figure
from PIL import Image

from naavik import presentation
from naavik.components import Step, step, writes
from naavik.data_files import DataDescription, NpyFormat, Picture, PngFormat, data_file_format
from naavik.presentation import PresentationError, RecordedSession, RecordedValue
from tests.test_utils import build_session


def figure(level: float = 1.0) -> Figure:
    made = Figure(figsize=(3, 2), dpi=50)
    made.subplots().plot([0, 1], [0, level])
    return made


def encoded(colour=(255, 0, 0), form="PNG") -> bytes:
    content = io.BytesIO()
    Image.new("RGB", (8, 6), colour).save(content, format=form)
    return content.getvalue()


def pixels(png: bytes) -> np.ndarray:
    return np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))


def written(value) -> tuple[bytes, DataDescription]:
    file = io.BytesIO()
    description = PngFormat().write(value, file)
    return file.getvalue(), description


# -- the format ---------------------------------------------------------------------------------------


def test_a_figure_is_written_at_its_own_size_and_reads_back_from_its_bytes_and_its_file(tmp_path):
    content, description = written(figure())
    assert description == DataDescription(shape=(100, 150))                  # height, width
    (tmp_path / "1.png").write_bytes(content)
    for read in (PngFormat().read(content), PngFormat().read(tmp_path / "1.png"), PngFormat().read(str(tmp_path / "1.png"))):
        assert read == Picture(150, 100, content)
    assert isinstance(data_file_format("png", "picture"), PngFormat)


def test_a_png_is_kept_as_it_is_and_an_image_or_a_jpeg_written_as_one():
    png = encoded()
    assert written(png) == (png, DataDescription(shape=(6, 8)))
    image, _ = written(Image.new("L", (8, 6), 40))
    assert pixels(image).shape == (6, 8, 3) and (pixels(image) == 40).all()
    jpeg = encoded(form="JPEG")
    content, description = written(jpeg)
    assert description == DataDescription(shape=(6, 8)) and np.array_equal(pixels(content), pixels(jpeg))


def test_what_is_not_a_picture_is_not_taken_or_read():
    for other in (b"text", "a.png", np.zeros((2, 2)), [1], None):
        assert not PngFormat().accepts(other)
    for broken in (b"", b"text", encoded()[:40], encoded()[:-12]):
        with pytest.raises(ValueError, match="not a whole PNG"):
            PngFormat().read(broken)
    with pytest.raises(ValueError, match="JPEG picture cannot be read"):
        written(encoded(form="JPEG")[:30])
    with pytest.raises(ValueError, match="cannot be written as PNG.*convert it first"):
        written(Image.new("CMYK", (2, 2)))
    assert not NpyFormat().accepts(encoded())


# -- recorded and presented ---------------------------------------------------------------------------


#: Each recording's step is registered under a name of its own.
_STEPS = itertools.count()


def recording(tmp_path, make, iterations=1, name="plots/fit", **section) -> RecordedSession:
    """A session that ran `iterations`, recording what `make(iteration)` gives as the picture `name`."""
    drawing = f"drawing_step_{next(_STEPS)}"

    @step(drawing)
    @writes("drawn")
    class DrawingStep(Step):
        def run(self, session):
            return make(session.iteration)

    session = build_session(tmp_path, {drawing: {}, "data_recorder": {
        "pictures": {"call_every": 1, "values": {name: "drawn"}, **section}}})
    with session:
        for _ in range(iterations):
            next(session)
    return RecordedSession("run", str(session.session_config.session_dir))


def test_a_session_records_a_picture_an_iteration_and_each_is_presented_as_recorded(tmp_path):
    colours = {1: (255, 0, 0), 2: (0, 255, 0)}
    session = recording(tmp_path, lambda iteration: encoded(colours[iteration]), iterations=2)
    (quantity,) = [each for each in presentation.quantities([session]) if each.kind == "picture"]
    assert (quantity.name, quantity.recordings, quantity.shape, quantity.views) == ("plots/fit", 2, (6, 8), ("picture",))

    latest = presentation.recorded_value(session, "plots/fit")
    assert (latest.kind, latest.view, latest.iteration, latest.iterations) == ("picture", "picture", 2, (1, 2))
    assert (latest.picture.width, latest.picture.height) == (8, 6)
    assert base64.b64decode(latest.picture.png) == encoded(colours[2])
    earlier = presentation.recorded_value(session, "plots/fit", iteration=1)
    assert base64.b64decode(earlier.picture.png) == encoded(colours[1])
    assert RecordedValue.from_json(earlier.as_json()) == earlier

    with pytest.raises(PresentationError, match="plots/fit is a picture: it is shown as it was recorded, not as 'heatmap'"):
        presentation.recorded_value(session, "plots/fit", view="heatmap")


def test_a_dict_of_figures_is_a_picture_per_entry(tmp_path):
    session = recording(tmp_path, lambda _: {"layer_0": figure(), "layer_1": figure(2)}, name="attention")
    assert [each.name for each in presentation.quantities([session]) if each.kind == "picture"] == [
        "attention/layer_0", "attention/layer_1"]


def test_two_sessions_pictures_are_given_side_by_side(tmp_path):
    (tmp_path / "a").mkdir(), (tmp_path / "b").mkdir()
    a = recording(tmp_path / "a", lambda _: encoded((1, 2, 3)))
    b = recording(tmp_path / "b", lambda _: encoded((4, 5, 6)))
    compared = presentation.compared_values(a, b, "plots/fit")
    assert [base64.b64decode(each.picture.png) for each in (compared.a, compared.b)] == [encoded((1, 2, 3)), encoded((4, 5, 6))]
    assert compared.difference is None and compared.summary is None


@pytest.mark.parametrize("value, why", [
    (0.5, r"pictures value 'plots/fit' .* is a float: pictures records matplotlib figures, .*; record numbers under scalars"),
    ({}, "is an empty dict: it holds no picture to write"),
    (b"text", "is a bytes: pictures records"),
])
def test_a_value_that_is_no_picture_is_refused_by_name(tmp_path, value, why):
    with pytest.raises((TypeError, ValueError), match=why):
        recording(tmp_path, lambda _: value)


@pytest.mark.parametrize("section, why", [
    ({"values": {}}, "data_recorder.pictures records nothing: give values"),
    ({"values": {"a": {"key": "drawn", "view": "image"}}}, r"pictures.values.a is \{key\}, key required"),
    ({"values": {"a": 3}}, r"pictures.values.a must be a key or \{key\}"),
])
def test_a_pictures_section_that_is_wrong_says_where(tmp_path, section, why):
    with pytest.raises(ValueError, match=why):
        recording(tmp_path, lambda _: encoded(), **section)
