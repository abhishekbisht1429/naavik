"""`python -m naavik.component_services`, run in the repository:

- `--package PACKAGE`: a components process started by itself. Reads one
  question per line (JSON) on its standard input and writes each answer as
  one line (JSON) on what was its standard output, until its input ends.
  `PACKAGE` names the components package its questions import (shown, e.g.
  by `ps`; the questions import it themselves).
- `--base FD`: the base process (`base`): imports naavik once, then forks a
  components process for each request on the Unix socket `FD`.

What the project's code prints goes to standard error, so it cannot corrupt
an answer.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import IO


def serve(questions: IO[str], replies: IO[str]) -> None:
    """Answer each question (one JSON line) read from `questions` on
    `replies`, until `questions` ends."""
    from naavik.component_services.questions import answer

    for line in questions:
        if line.strip():
            replies.write(json.dumps(answer(json.loads(line))) + "\n")
            replies.flush()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m naavik.component_services")
    started = parser.add_mutually_exclusive_group(required=True)
    started.add_argument("--package", help="the components package its questions import")
    started.add_argument("--base", type=int, metavar="FD",
                         help="the Unix socket on which it is asked to fork components processes")
    args = parser.parse_args(argv)
    if args.base is not None:
        from naavik.component_services.base import serve_forks

        serve_forks(args.base)
        return 0
    replies = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())     # what the project prints: standard error
    serve(sys.stdin, replies)
    return 0


if __name__ == "__main__":
    sys.exit(main())
