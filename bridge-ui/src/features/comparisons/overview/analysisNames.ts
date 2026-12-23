/** How the overview names what analyses of its checkpoints recorded, in short, and in full for a tooltip.
 *
 * An analysis entry (a quantity recorded with one combination of its analysis's own settings) is named by the
 * settings the core says name it (`named`: those varied within a version) and by its version (`v2`) when its mission
 * ran several (other code, grown config: `versions`); an analysis mission by its file, a generated one by its draft's
 * name (`<draft>-<this mission>-<stamp>.yaml`: `<draft>`). */

import { missionNameOf } from "../../launches/launchIds";
import { shortestNames } from "../../../ui/format";
import { ABSENT, fileShort, type Overview, stampText } from "./overview";
import { plural } from "../../missions/describe";

type Entry = Overview["analysis_entries"][number];
type AnalysisMission = Overview["analyses"][number];

/** A generated analysis file's stamp, before its extension. */
const STAMP = /-(\d{8})T(\d{4})\d{2}Z(\.ya?ml)$/;

const valueOf = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/** What tells `names` apart: each without the words all of them begin with (all of each, when that leaves one
 * without any); a part in brackets (`(Dec 21 06:01)`) is one word. */
export function namesApart(names: readonly string[]): string[] {
  const words = names.map((name) => name.match(/\([^)]*\)|\S+/g) ?? [name]);
  let shared = 0;
  while (words.every((each) => each.length > shared + 1 && each[shared] === words[0]![shared])) shared += 1;
  return words.map((each) => each.slice(shared).join(" "));
}

/** Each analysis mission's name, by file: its file's, a generated one's its draft's (without the mission it
 * analysed, `trained`, and its stamp); two alike told apart by their day (`(Dec 21)`), and its time when that is
 * one too. */
export function analysisMissionNames(overview: Overview): Map<string | null, string> {
  const trained = new Set(overview.launches.map((launch) => missionNameOf(launch.launch)));
  const named = overview.analyses.map((mission) => {
    const file = fileShort(mission.file ?? "an analysis mission");
    const stamp = STAMP.exec(file);
    if (!stamp) return { file: mission.file, name: file, day: null as string | null, time: "" };
    let draft = file.slice(0, stamp.index);
    for (const name of trained) if (draft.endsWith(`-${name}`) && draft.length > name.length + 1) draft = draft.slice(0, -name.length - 1);
    return { file: mission.file, name: draft, day: stamp[1]!, time: stamp[2]! };
  });
  return new Map(named.map(({ file, name, day, time }) => {
    const alike = named.filter((other) => other.name === name);
    const sameDay = alike.filter((other) => other.day === day).length > 1;
    return [file, alike.length > 1 && day ? `${name} (${stampText(day, sameDay ? time : undefined)})` : name];
  }));
}

/** The analysis mission of `entry` (its file's). */
function missionOf(overview: Overview, entry: Pick<Entry, "file">): AnalysisMission | undefined {
  return overview.analyses.find((mission) => mission.file === entry.file);
}

/** `entry`'s name among its mission's entries, its quantity aside: `depth 12 · v2`; nothing to tell it apart:
 * `as written`. */
export function entryName(overview: Overview, entry: Entry): string {
  const mine = overview.analysis_entries.filter((each) => each.file === entry.file);
  const short = shortestNames([...new Set(mine.flatMap((each) => Object.keys(each.named)))]);
  const named = Object.entries(entry.named).map(([name, value]) => `${short.get(name) ?? name} ${valueOf(value)}`).join(", ");
  const versioned = entry.version !== null && (missionOf(overview, entry)?.versions.length ?? 0) > 1 ? `v${entry.version + 1}` : "";
  return [named, versioned].filter(Boolean).join(" · ") || "as written";
}

/** `entry` in short, with its mission's name: `probes.yaml · depth 1` (nothing to tell it apart: the name alone). */
export function entryShort(overview: Overview, entry: Entry): string {
  const mission = analysisMissionNames(overview).get(entry.file) ?? fileShort(entry.file ?? "an analysis");
  const name = entryName(overview, entry);
  return name === "as written" ? mission : `${mission} · ${name}`;
}

/** What version `index` of `mission` is, in a line: its code, and what differs from the version before. */
export function versionText(mission: AnalysisMission, index: number): string {
  const version = mission.versions[index];
  if (!version) return "";
  const code = version.settings.code;
  const differs = version.differs.filter((name) => name !== "code");
  const short = shortestNames(differs);
  const listed = differs.slice(0, 6).map((name) => short.get(name) ?? name).join(", ");
  return [`v${index + 1}`, code !== undefined && code !== ABSENT ? `code ${valueOf(code)}` : null,
    index > 0 && differs.length ? `${plural(differs.length, "setting")} unlike v${index}: ${listed}${differs.length > 6 ? ", …" : ""}` : null,
  ].filter(Boolean).join(" · ");
}

/** `entry` in full, for a tooltip: its mission's file, its quantity, its version, every setting. */
export function entryTitle(overview: Overview, entry: Entry): string {
  const mission = missionOf(overview, entry);
  const version = entry.version !== null && mission && mission.versions.length > 1 ? versionText(mission, entry.version) : null;
  const settings = Object.entries(entry.settings).filter(([, value]) => value !== ABSENT)
    .map(([name, value]) => `${name}: ${valueOf(value)}`);
  return [entry.file ?? "an analysis mission", entry.quantity, version, ...settings].filter(Boolean).join("\n");
}
