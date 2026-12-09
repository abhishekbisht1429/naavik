"""An rsync too old for naavik's copies (macOS's own: rsync 2.6.9, or
openrsync) is refused before any slow work, naming the option it lacks."""

from __future__ import annotations

import sys

import pytest
import yaml

from tests.hpc.batch_repo import PROFILE, make_repo
from naavik.cli import main as naavik_cli
from naavik.launcher.actions.hosts import require_tools

# An rsync that refuses the options named in REFUSED, in its own words, as
# its option parser does: at the first one it meets.
RSYNC = r'''
import sys
for arg in sys.argv[1:]:
    if arg.split("=")[0] in REFUSED:
        sys.stderr.write(SAYS.format(arg) + "\n")
        sys.exit(1)
print("rsync  version 3.4.1  protocol version 32")
'''


def _on_path(tmp_path, monkeypatch, rsync_body: str) -> None:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in (("rsync", rsync_body), ("ssh", "import sys\nsys.exit(255)\n")):
        (bin_dir / name).write_text(f"#!{sys.executable}\n{body}")
        (bin_dir / name).chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_dir))


def _rsync(refused: tuple[str, ...], says: str = "") -> str:
    return f"REFUSED = {refused!r}\nSAYS = {says!r}\n{RSYNC}"


@pytest.mark.parametrize("refused, says, named", [
    (("--protect-args", "--info"), "rsync: {}: unknown option", "--protect-args"),           # rsync 2.6.9
    (("--info",), "rsync: {}: unknown option", "--info=progress2"),                           # rsync 3.0
    (("--info",), "rsync: unrecognized option `{}'", "--info=progress2"),                     # openrsync
])
def test_submit_refuses_an_rsync_without_an_option_its_copies_use(tmp_path, monkeypatch, capsys,
                                                                  refused, says, named):
    root = make_repo(tmp_path)
    targets = tmp_path / "targets.yaml"
    targets.write_text(yaml.safe_dump(PROFILE))
    _on_path(tmp_path, monkeypatch, _rsync(refused, says))
    assert naavik_cli(["submit", str(root / "batch.yaml"), "--targets", str(targets)]) == 2
    err = capsys.readouterr().err
    assert f"does not take {named}" in err and "rsync 3.1 or newer" in err
    assert str(tmp_path / "bin" / "rsync") in err


@pytest.mark.parametrize("body", [
    _rsync(()),                                              # takes every option
    "import sys\nsys.exit('a failure naming no option')\n",  # says nothing of options: its copies will
])
def test_an_rsync_that_does_not_name_an_option_it_refuses_is_taken(tmp_path, monkeypatch, body):
    _on_path(tmp_path, monkeypatch, body)
    require_tools("ssh", "rsync")
