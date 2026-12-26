/** What a mission's configurations are made of, as one tree (what the ring's hub, "shared", opens): a group per
 * component (the session's own entries first), its settings nested by their path; each the value every
 * configuration has and where it comes from, or, where they differ, marked as varying with its values in short.
 * Pure: worked out from the overview's answer (`components`, `shared`, `within`, `facts`). */

import { plural } from "../../missions/describe";
import {
  configurationNames, fileShort, originText, type Overview, type OverviewFact, type OverviewValue, shortText, startNames,
  valueNames,
} from "./overview";

type SharedFact = Overview["shared"][number];
type Asked = Pick<Overview, "components" | "shared" | "within" | "facts" | "starts" | "configurations" | "launches">;

/** A setting every configuration that has it has the same. */
export interface SameSetting {
  varies: false;
  /** Its value in short, and whole. */
  value: string;
  whole: string;
  /** Nobody wrote it: the code's default. */
  default: boolean;
  /** Where it comes from, in a word or two (`default`, `session file`, `included file optim.yaml`). */
  origin: string;
  /** The same in full: the file and the place in it (null: not known). */
  where: string | null;
}

/** A setting the configurations differ in. */
export interface VaryingSetting {
  varies: true;
  /** Its distinct values in short, the first few, and how many more there are. */
  values: string[];
  more: number;
  /** Every distinct value whole, each with the configurations that have it, a line each. */
  whole: string;
  /** What makes it vary, in a few words. */
  why: string;
}

export type Setting = SameSetting | VaryingSetting;

/** A node of a component's settings: a mapping with what is under it, or a setting. A mapping with one entry is
 * written with it (`optimizer.kwargs`, `kwargs.lr`): a narrow panel has no room for a level per key. */
export type SettingNode =
  | { key: string; name: string; children: SettingNode[] }
  | { key: string; name: string; address: string; setting: Setting };

export interface ComponentGroup {
  key: string;
  /** The component instance's name (null: the session's own entries). */
  component: string | null;
  /** Of the training an analysis mission read, not of its own sessions. */
  source: boolean;
  name: string;
  /** The registered component it is, where that is not its name (an answer that lists no components: known only of
   * a component not every configuration has). */
  implementation: string | null;
  /** Not every configuration has it: those that do, by name (none named: which is not known); null: every one has. */
  only: string[] | null;
  nodes: SettingNode[];
  settings: number;
  varying: number;
  /** Open when the panel is first shown. */
  open: boolean;
}

export interface SharedTree {
  groups: ComponentGroup[];
  /** Settings every configuration has the same; those they differ in; those of components not every one has. */
  shared: number;
  varying: number;
  some: number;
  settings: number;
  components: number;
  /** The session files, as the overview names them. */
  files: string[];
  /** Too long to read at a glance: its components start folded, and it is worth a filter. */
  long: boolean;
}

/** More settings than this: a long tree. */
export const LONG = 24;
/** A varying setting's values shown; the rest are counted (`+2`). */
const VALUES_SHOWN = 3;
const VALUE_ROOM = 16;
/** A varying setting's value names at most this many of its configurations on hover. */
const NAMED = 8;

export const SESSION_SETTINGS = "session settings";

interface Leaf { path: readonly string[]; address: string; setting: Setting }

interface Gathered {
  component: string | null;
  source: boolean;
  leaves: Leaf[];
  implementation: string | null;
  only: string[] | null;
  /** Which configurations have it (none: every one, or not known). */
  has: boolean[] | null;
  /** Among the overview's components: what it is and which configurations have it are said there. */
  listed: boolean;
}

/** What a component is, beside its name: nothing where it is the same word. */
const implementationOf = (name: string | null, registered: unknown) => (typeof registered === "string" && registered !== name ? registered : null);

function whereOf(value: Pick<OverviewValue, "default" | "origin">, sessionFiles: ReadonlySet<string>): Pick<SameSetting, "origin" | "where"> {
  const origin = value.origin;
  const where = origin ? [origin.file, origin.at].filter(Boolean).join(": ") || null : null;
  if (value.default) return { origin: "default", where };
  // The session files are named once, over the tree: a row names a file only when it is another (an include).
  const file = origin?.file && !sessionFiles.has(origin.file) ? ` ${fileShort(origin.file)}` : "";
  return { origin: `${originText(origin)}${file}`, where };
}

/** A component's entry among the facts (no path) that says which configurations have the component. */
const saysPresence = (fact: OverviewFact) => !!fact.component && !fact.path.length && fact.values.some((value) => !value.present);

/** `overview`'s settings as the tree. */
export function sharedTree(overview: Asked): SharedTree {
  const text = valueNames(overview);
  const names = configurationNames(overview);
  const sessionFiles = new Set(overview.starts.map((start) => start.session_file));
  const gathered = new Map<string, Gathered>();
  const groupOf = (component: string | null, source: boolean) => {
    const key = `${source ? "source" : "own"}:${component ?? ""}`;
    if (!gathered.has(key)) gathered.set(key, { component, source, leaves: [], implementation: null, only: null, has: null, listed: false });
    return gathered.get(key)!;
  };
  // The session's own entries first, whatever is met first; then every component the overview lists, in its order,
  // with what it is and which configurations have it (one every configuration has says nothing).
  groupOf(null, false);
  for (const item of overview.components) {
    const lacked = item.present.some((there) => !there);
    Object.assign(groupOf(item.name, false), {
      listed: true, implementation: implementationOf(item.name, item.component),
      has: lacked ? item.present : null, only: lacked ? names.filter((_, index) => item.present[index]) : null,
    });
  }

  const same = (fact: SharedFact): Setting => {
    const whole = text(fact.value, fact.present);
    return { varies: false, value: shortText(whole), whole, default: fact.default, ...whereOf(fact, sessionFiles) };
  };
  for (const fact of overview.shared) groupOf(fact.component, fact.source).leaves.push({ path: fact.path, address: fact.address, setting: same(fact) });

  // A component the overview does not list (an answer with no list): which configurations have it is said by its
  // own entry among the facts, read before its settings are.
  for (const fact of overview.facts.filter(saysPresence)) {
    const group = groupOf(fact.component, fact.source);
    if (group.listed) continue;
    group.has = fact.values.map((value) => value.present);
    group.only = names.filter((_, index) => group.has![index]);
    group.implementation = implementationOf(group.component, fact.values.find((value) => value.present)?.value);
  }
  overview.facts.forEach((fact, index) => {
    if (saysPresence(fact)) return;
    const group = groupOf(fact.component, fact.source);
    // Where its component is not, it has no value to differ by.
    const there = fact.values.flatMap((value, at) => (group.has && !group.has[at] ? [] : [{ value, name: names[at]! }]));
    // Told apart by the values themselves, not as written short (0.12341 and 0.12344 differ).
    const distinct = new Map<string, { said: string; configurations: string[] }>();
    for (const { value, name } of there) {
      const key = value.present ? JSON.stringify(value.value) ?? "null" : "";
      if (!distinct.has(key)) distinct.set(key, { said: text(value.value, value.present), configurations: [] });
      distinct.get(key)!.configurations.push(name);
    }
    const values = [...distinct.values()];
    const whose = (configurations: string[]) => `${configurations.slice(0, NAMED).join(", ")}${configurations.length > NAMED ? ` +${configurations.length - NAMED}` : ""}`;
    const written = overview.starts[0]?.written[index];
    group.leaves.push({ path: fact.path, address: fact.address, setting: {
      varies: true,
      values: values.slice(0, VALUES_SHOWN).map((value) => shortText(value.said, VALUE_ROOM)),
      more: Math.max(0, values.length - VALUES_SHOWN),
      whole: values.map((value) => `${value.said}: ${whose(value.configurations)}`).join("\n"),
      why: !fact.common ? "session files differ"
        : written ? `recipes change it from ${shortText(text(written.value, written.present), VALUE_ROOM)}` : "recipes change it",
    } });
  });

  for (const fact of overview.within) {
    const group = groupOf(fact.component, fact.source);
    if (!group.listed) group.only ??= [];
    // Its own entry, where another names it: what it is.
    if (!fact.path.length) { if (!group.listed) group.implementation ??= implementationOf(group.component, fact.value); }
    else group.leaves.push({ path: fact.path, address: fact.address, setting: same(fact) });
  }

  const some = [...gathered.values()].filter((group) => group.only).reduce((count, group) => count + group.leaves.filter((leaf) => !leaf.setting.varies).length, 0);
  // A component with no setting of its own is still one of them; the session's own entries only where there are some.
  const made = [...gathered.entries()].filter(([, group]) => group.component !== null || group.leaves.length > 0);
  const settings = made.reduce((count, [, group]) => count + group.leaves.length, 0);
  const long = settings > LONG;
  const groups = made.map(([key, group]): ComponentGroup => {
    const varying = group.leaves.filter((leaf) => leaf.setting.varies).length;
    return {
      key, component: group.component, source: group.source,
      name: `${group.source ? "source " : ""}${group.component ?? SESSION_SETTINGS}`,
      implementation: group.implementation, only: group.only, nodes: nested(group.leaves),
      settings: group.leaves.length, varying, open: !long || varying > 0,
    };
  });
  const varying = groups.reduce((count, group) => count + group.varying, 0);
  return {
    groups, shared: settings - varying - some, varying, some, settings,
    components: overview.components.length || groups.filter((group) => group.component !== null).length,
    files: startNames(overview), long,
  };
}

interface Trie { leaves: Leaf[]; below: Map<string, Trie> }

/** `leaves` nested by their paths, in the order met; a mapping with one entry joined with it. */
function nested(leaves: readonly Leaf[]): SettingNode[] {
  const root: Trie = { leaves: [], below: new Map() };
  for (const leaf of leaves) {
    let at = root;
    for (const key of leaf.path.slice(0, -1)) {
      if (!at.below.has(key)) at.below.set(key, { leaves: [], below: new Map() });
      at = at.below.get(key)!;
    }
    at.leaves.push(leaf);
  }
  const nodes = (trie: Trie): SettingNode[] => [
    // A component's entry that is itself a value (no path): its `entry`.
    ...trie.leaves.map((leaf): SettingNode => ({ key: `value:${leaf.address}`, name: leaf.path[leaf.path.length - 1] ?? "entry", address: leaf.address, setting: leaf.setting })),
    ...[...trie.below].map(([name, below]): SettingNode => joined({ key: `mapping:${name}`, name, children: nodes(below) })),
  ];
  return nodes(root);
}

function joined(node: SettingNode): SettingNode {
  if (!("children" in node) || node.children.length !== 1) return node;
  const only = node.children[0]!;
  return { ...only, key: node.key, name: `${node.name}.${only.name}` };
}

/** How many settings are under `nodes`. */
export function settingCount(nodes: readonly SettingNode[]): number {
  return nodes.reduce((count, node) => count + ("children" in node ? settingCount(node.children) : 1), 0);
}

/** `nodes` with only the settings that have `wanted` (in lower case) in their address, value or origin, and the
 * mappings that still hold one. */
export function matching(nodes: readonly SettingNode[], wanted: string): SettingNode[] {
  if (!wanted) return [...nodes];
  return nodes.flatMap((node): SettingNode[] => {
    if ("children" in node) {
      const children = matching(node.children, wanted);
      return children.length ? [{ ...node, children }] : [];
    }
    const { setting } = node;
    const said = setting.varies ? `varies ${setting.whole} ${setting.why}` : `${setting.whole} ${setting.origin}`;
    return `${node.address} ${said}`.toLowerCase().includes(wanted) ? [node] : [];
  });
}

/** The head's counts: `73 shared · 4 vary · 9 components`. */
export function countsText(tree: Pick<SharedTree, "shared" | "varying" | "some" | "components" | "groups">): string {
  const partial = tree.groups.filter((group) => group.component !== null && group.only).length;
  return [
    `${tree.shared} shared`,
    ...(tree.varying ? [`${tree.varying} ${tree.varying === 1 ? "varies" : "vary"}`] : []),
    ...(tree.some ? [`${tree.some} not in all`] : []),
    `${plural(tree.components, "component")}${partial ? ` (${partial} not in all)` : ""}`,
  ].join(" · ");
}
