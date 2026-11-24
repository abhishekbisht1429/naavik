"""What the launcher's commands do, callable without printing or prompting.

The command line and the bridge are the two clients: an action reports what
it is doing to a `Reporter`, asks for a decision through a callback (or is
split into `prepare_*`, which changes nothing, and the call that applies
what was prepared), and returns its result as data. Internal: not part of
naavik's public API.
"""
