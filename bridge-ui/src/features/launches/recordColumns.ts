/** What the runs' records say of each (its code, environment and devices) as columns of a tree of them: the same for a
 * mission's configurations and for a launch's runs. */

/** Something more told of each run (what its records say: its environment, its devices), as a level of its own. */
export interface RunColumn {
  level: string;
  name: string;
  /** Each run's value, by its experiment. */
  of: ReadonlyMap<string, unknown>;
}

/** What a level of the runs' records is called: `record:<group>/<name>`. */
export const RECORD_LEVEL = "record:";
/** The records' groups that tell runs apart (what each cost is no column of a tree). */
const RECORD_GROUPS: readonly string[] = ["code", "where", "environment", "devices"];
/** What a mission's tree already says of each run by its launch (its own `commit` and `host`). */
const SAID_BY_LAUNCH: readonly string[] = ["commit", "host"];

/** The runs' records (`/comparisons/records`) as levels: what they say of the code, the environment and the devices
 * that two runs differ in, but what is `said` of them already. */
export function recordColumns(records: { experiments: readonly string[]; facts: readonly { group: string; name: string; values: readonly unknown[]; differs: boolean }[] },
  said: readonly string[] = SAID_BY_LAUNCH): RunColumn[] {
  return records.facts.filter((fact) => fact.differs && RECORD_GROUPS.includes(fact.group) && !said.includes(fact.name))
    .map((fact) => ({
      level: `${RECORD_LEVEL}${fact.group}/${fact.name}`, name: fact.name,
      of: new Map(records.experiments.map((experiment, at) => [experiment, fact.values[at] ?? null])),
    }));
}
