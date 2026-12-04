"""A components process: `python -m naavik.component_services --package
PACKAGE`, run in the repository. Reads one question per line (JSON) on its
standard input and writes each answer as one line (JSON) on what was its
standard output; until its input ends. What the project's code prints goes
to its standard error, so it cannot corrupt an answer. `PACKAGE` names the
components package its questions import (shown, e.g. by `ps`; the questions
import it themselves)."""

from __future__ import annotations

import argparse
import json
import os
import sys

from naavik.component_services.questions import answer


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m naavik.component_services")
    parser.add_argument("--package", default="", help="the components package its questions import")
    parser.parse_args(argv)
    replies = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())     # what the project prints: standard error
    for line in sys.stdin:
        if line.strip():
            replies.write(json.dumps(answer(json.loads(line))) + "\n")
            replies.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
