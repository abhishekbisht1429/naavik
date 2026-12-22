# Comparing experiments

[← Docs](../README.md) · [Project README](../../README.md)

You can compare any experiments: from one launch or several, made from one
mission file or from different ones. A comparison starts from **what each
experiment ran**, and it looks at the meaning of each setting, not just at
paths in a file. It names where each value comes from, so you can see why
two experiments differ.

## Configs compared by what they mean

`naavik.comparison.config_comparison(configs)` compares the sessions the
experiments ran. It compares the settings, not the files' text:

- **Component by component.** A component is matched by its instance name
  (`optimizer`, `logger#train`), wherever the session lists it: at the top
  level or under a group. So two layouts of one session compare equal. A
  component one experiment has and another lacks shows as absent there.
  Its settings are compared only among the experiments that have it. A
  component replaced by another therefore shows as one absent and the
  other present, never as their settings compared one by one.
- **Defaults filled in.** A setting a session leaves out is compared as its
  default. So a value set to its default is no difference. The defaults of
  `session_config` are naavik's own. A component's defaults come from its
  repository's catalog **as the code is now**, not as it was when the
  launch ran. When the catalog cannot be read, nothing is filled in and the
  comparison says why.
- **Numbers as numbers.** `1e-3` equals `0.001`, and `1` equals `1.0`, but
  `true` is not `1`. Lists are compared whole.
- **Ignored:** what differs between experiments by construction, namely
  each experiment's own folder (`session_config.sessions_dir`) and the
  rendezvous address and port a launch picks for `ddp`.

The answer lists every component and which experiments have it. It also
lists every setting (each a *fact*, addressed as mission files address
it, such as `optimizer: optimizer.kwargs.lr`), split into those that
**vary** and those all the experiments **share**. Each experiment's value
comes with its origin. A setting filled in from its default has the origin
`default`.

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
| `default` | was left out, and its default is filled in when compared |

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
