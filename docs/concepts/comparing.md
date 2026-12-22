# Comparing experiments

[← Docs](../README.md) · [Project README](../../README.md)

You can compare any experiments: from one launch or several, made from one
mission file or from different ones. A comparison starts from **what each
experiment ran**, and it looks at the meaning of each setting, not just at
paths in a file. It names where each value comes from, so you can see why
two experiments differ.

## What an experiment ran

When a launch is made, its receipt records each experiment's resolved
session: the session with its includes merged and the mission's overrides,
sweep values and checkpoints written in. This session is what the
experiment ran, and it is kept as it was, whatever changes in the files
afterwards. `naavik.comparison.effective_config("experiment:<launch
ID>/<group>/<recipe>/<number>")` gives that session, and **where each value
comes from**:

| Origin | The value comes from |
|---|---|
| `vary` | the recipe's sweep (`jobs.G.recipes[R].vary[i]` in the mission file) |
| `checkpoint` | the recipe's `from_mission`: the path of the checkpoint it starts from |
| `override` | the recipe's `overrides[i]` |
| `session` | the experiment's session file |
| `include` | a file the session file includes |
| `launch` | was filled in when it was launched: a host's named paths (`${path:NAME}`), dataset roots, checkpoint references |

naavik does not record origins when it compiles a launch. They are worked
out afterwards, by **attribution**. The mission file and the session file
(with its includes) are read from git at the commit the launch ran. Each
value is then given to the last layer that wrote its place: the sweep,
then the checkpoint, then the overrides, else the file that sets it (when
the value is still the file's), else the launch.

Two limits:

- **Launches made before receipts recorded sessions** have no session to
  compare. The comparison says so.
- **When the repository or the commit is gone,** the session is still
  known, but where its values come from is not. The comparison says why.
