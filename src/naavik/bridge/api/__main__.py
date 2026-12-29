"""`python -m naavik.bridge.api openapi`: print the API's OpenAPI
description (`openapi_document`), from which the UI's client is generated:

    python -m naavik.bridge.api openapi > bridge-ui/openapi.json
"""

from __future__ import annotations

import argparse
import json
import sys


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m naavik.bridge.api",
                                     description="The bridge API's contract.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("openapi", help="print the OpenAPI description (JSON)")
    parser.parse_args(argv)
    from naavik.bridge.api import openapi_document

    json.dump(openapi_document(), sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
