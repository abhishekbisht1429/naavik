"""Path placeholders (`${path:NAME}`) of session configs in the launcher."""

from __future__ import annotations

import pytest

from naavik.launcher.__main__ import main


@pytest.mark.parametrize("text, options", [
    ("data: {root: '${path:imagenet}/train'}\n", []),
    ("data: {root: /x}\n", ["--override", "data.root=${path:imagenet}/train"]),
])
def test_naavik_run_says_a_host_gives_the_paths(tmp_path, capsys, monkeypatch, text, options):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "train.yaml").write_text(text)
    assert main(["run", "train.yaml", *options]) != 0
    said = capsys.readouterr().err
    assert "${path:imagenet} (data.root)" in said
    assert "launch it on a host that defines imagenet: naavik launch --session train.yaml" in said
