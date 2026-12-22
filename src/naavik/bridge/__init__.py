"""The control room's bridge: a local web server over naavik's domain
functions (`naavik bridge`). An adapter only: it parses a request, calls a
domain function and returns a typed model; no domain logic lives here.

Needs `pip install naavik[bridge]`. Bound to 127.0.0.1 with a per-start
token; see `naavik.bridge.api.auth`.
"""
