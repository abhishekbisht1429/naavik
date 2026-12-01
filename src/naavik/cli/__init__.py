"""`naavik` (also `navik`, `python -m naavik.cli`): one command
for launching experiments and reading their results.

Subcommands are those of the launcher (`launch`, `validate`, `status`,
`batches`, `resume`, `fetch`, ...), `summarize` (run summaries,
`naavik.reporting`), `runs` (the run registry,
`naavik.runs`), `campaigns` (a repository's campaigns,
`naavik.config_files.campaign_commands`), `components` (the component catalog,
`naavik.components.catalog`), and `bridge` (the control room's server,
`naavik.bridge`). The earlier entry points keep working:
`python -m naavik.hpc ...` and
`python -m naavik.reporting summarize ...`.
"""

from __future__ import annotations

import sys

PROG = "naavik"

#: Subcommands served by another program than the launcher: module, and
#: whether that program's own commands follow the subcommand (`naavik runs
#: list` -> `list`) or the subcommand is one of them (`summarize`).
_OTHER_PROGRAMS = {
    "summarize": ("naavik.reporting.__main__", False),
    "runs": ("naavik.runs.__main__", True),
    "campaigns": ("naavik.config_files.campaign_commands", True),
    "components": ("naavik.components.__main__", True),
    "bridge": ("naavik.bridge.__main__", True),
}


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] in _OTHER_PROGRAMS:
        import importlib

        module, own_commands = _OTHER_PROGRAMS[argv[0]]
        program = importlib.import_module(module)
        if own_commands:
            return program.main(argv[1:], prog=f"{PROG} {argv[0]}")
        return program.main(argv, prog=PROG)
    from naavik.launcher.__main__ import main as launcher_main

    return launcher_main(argv, prog=PROG)
