"""An edit started and resolved together (`edits.start_resolved_edit`):
what starting it and resolving it one after the other give, from one load
of the file and its includes."""

from __future__ import annotations

import threading

from naavik.config_files import LocalFiles, edits

SETTINGS = ("session_config: {rng_seed: 0, sessions_dir: runs, max_iterations: 2, device: cpu, "
            "components_package: naavik.components.builtin}\n")


class CountingFiles(LocalFiles):
    """This machine's files, counting the reads of each."""

    def __init__(self):
        self.reads: dict[str, int] = {}
        self._counting = threading.Lock()

    def read(self, path):
        with self._counting:
            self.reads[path] = self.reads.get(path, 0) + 1
        return super().read(path)


def session_with_includes(tmp_path):
    (tmp_path / "shared").mkdir()
    (tmp_path / "shared" / "hooks.yaml").write_text("checkpointer: {checkpoint_every: 10}\n"
                                                     "data_recorder: {scalars: {call_every: 3}}\n")
    (tmp_path / "shared" / "timer.yaml").write_text("timer: {call_every: 4}\n")
    file = tmp_path / "session.yaml"
    file.write_text("includes:\n  - shared/timer.yaml\n  - {file: shared/hooks.yaml, components: [data_recorder]}\n"
                    "# the seed\n" + SETTINGS)
    return file


def test_it_is_what_starting_then_resolving_the_edit_gives(tmp_path):
    file = session_with_includes(tmp_path)
    started = edits.start_edit(file)

    edit, resolved = edits.start_resolved_edit(file)

    assert edit == started
    assert resolved == edits.resolve(started)
    assert {item.instance for item in resolved.components} == {"timer", "data_recorder"}
    assert not resolved.problems


def test_each_file_is_read_fewer_times_than_starting_then_resolving(tmp_path):
    file = session_with_includes(tmp_path)
    apart, together = CountingFiles(), CountingFiles()
    edits.resolve(edits.start_edit(file, reader=apart), reader=apart)

    edits.start_resolved_edit(file, reader=together)

    assert set(together.reads) == set(apart.reads)
    assert all(together.reads[path] < apart.reads[path] for path in apart.reads)


def test_a_file_that_does_not_load_is_refused_as_starting_it_is(tmp_path):
    import pytest

    from naavik.config_files import ConfigFileError

    file = tmp_path / "session.yaml"
    file.write_text("includes: [missing.yaml]\n" + SETTINGS)

    with pytest.raises(ConfigFileError) as apart:
        edits.start_edit(file)
    with pytest.raises(ConfigFileError) as together:
        edits.start_resolved_edit(file)
    assert str(together.value) == str(apart.value)
