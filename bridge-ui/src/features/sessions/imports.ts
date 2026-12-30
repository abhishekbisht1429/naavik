/** The session's `import_components` entries as the canvas changes them: one added, taken out, or named by the
 * component it imports. What an import brings in is called as the framework calls it (`naavik.session.imports`). */

import { type CatalogComponent, IMPORT_COMPONENTS, IMPORT_FROM } from "../configs/catalog";
import { IMPORTED_SUFFIX, suffixProblem } from "../configs/InstanceName";
import { addressOf, type ConfigNode, nodeAt, plainOf, type SessionComponent } from "../configs/session";
import type { Model } from "../../api/models";
import { type ImportPreview, type ImportWire, namedBy, undrawnIds } from "./canvas";
import { bindRole, type Changes, cleared, mergedChanges, type Pin, unwiredFrom, type Wiring } from "./wiring";

/** An import to add: `components`, by their instance names in the source run, from `checkpoint`; `suffix`: what this
 * session's instances of them are called (none: `imported`). */
export interface NewImport {
  components: string[];
  checkpoint: string;
  suffix: string;
}

/** The registered component `name`, an instance's name, is of. */
export const componentNamed = (name: string) => name.split("#")[0]!;

/** `held`, what a checkpoint holds, each by the name an import names it by: its component's, when it is the only one of
 * it (whatever suffix the source run gave it, which another checkpoint need not have), else its own there. */
export function namedToImport<Held extends { name: string }>(held: Held[]): Held[] {
  const alone = (name: string) => held.filter((item) => componentNamed(item.name) === componentNamed(name)).length === 1;
  return held.map((item) => (alone(item.name) ? { ...item, name: componentNamed(item.name) } : item));
}

/** What the session calls the source's `name`, imported under `suffix`: `net` -> `net#teacher`, `net#a` -> `net#teacher_a`. */
export function importedName(name: string, suffix: string): string {
  const [component, own] = name.split("#") as [string, string?];
  return `${component}#${suffix || IMPORTED_SUFFIX}${own === undefined ? "" : `_${own}`}`;
}

/** Why `suffix` cannot name an import of `name`, `taken` being the session's instances; null: it can. */
export function importSuffixProblem(name: string, suffix: string, taken: ReadonlySet<string>): string | null {
  return (suffix ? suffixProblem(suffix) : null)
    ?? (taken.has(importedName(name, suffix)) ? "the session has a component by this name" : null);
}

/** The suffix `names` can all be imported under: none when their plain imports' names are free, else the first free number. */
export function freeImportSuffix(names: string[], taken: ReadonlySet<string>): string {
  const free = (suffix: string) => names.every((name) => !taken.has(importedName(name, suffix)));
  if (free("")) return "";
  let number = 2;
  while (!free(String(number))) number += 1;
  return String(number);
}

/** `added` written: an entry under `from`, or, when the session has one there already, one more in its list. */
export function importInsertion(session: ConfigNode, added: NewImport): { instances: string[]; changes: Changes } {
  const entry = { checkpoint: added.checkpoint, component_names: added.components, ...(added.suffix ? { instance_name: added.suffix } : {}) };
  return { instances: added.components.map((name) => importedName(name, added.suffix)), changes: written(session, entry) };
}

function written(session: ConfigNode, entry: Record<string, unknown>): Changes {
  const path = [IMPORT_COMPONENTS, IMPORT_FROM];
  const there = nodeAt(session, path);
  const value = !there ? entry : there.kind === "list" ? [...there.items.map(plainOf), entry] : [plainOf(there), entry];
  return { overrides: [{ path: addressOf(path), value_yaml: JSON.stringify(value) }], resets: [] };
}

/** The value of the import `preview` once `gone` are taken out of the session: without those of the components it lists;
 * null: nothing of it is left. */
function leftOf(entry: ConfigNode, preview: ImportPreview, gone: ReadonlySet<string>): unknown {
  const value = plainOf(entry) as Record<string, unknown> | null;
  const listed = value?.component_names;
  if (!Array.isArray(listed)) return null;
  const known = namedBy(preview);
  const suffix = typeof value!.instance_name === "string" ? value!.instance_name : "";
  const left = listed.filter((name, at) => !gone.has(known.length === listed.length ? known[at]! : importedName(String(name), suffix)));
  return left.length === 0 || known.length === 0 ? null : { ...value, component_names: left };
}

/** The imports `previews` taken out together (several may be of one list), and every wire into the `instances` that go
 * with them (`goneWith`). An import that lists its components keeps those that are not among them. */
export function importRemoval(base: ConfigNode, session: ConfigNode, components: SessionComponent[], previews: ImportPreview[],
  instances: Iterable<string>): Changes {
  const gone = new Set(instances);
  const entries = [...new Set(previews.map((preview) => preview.path[1]!))].map((name) => {
    const path = [IMPORT_COMPONENTS, name];
    const there = nodeAt(session, path);
    const touched = new Map(previews.filter((preview) => preview.path[1] === name).map((preview) => [preview.path[2], preview]));
    const after = (entry: ConfigNode, at?: number) => {
      const preview = touched.get(at);
      return preview ? leftOf(entry, preview, gone) : plainOf(entry);
    };
    const left = there?.kind === "list" ? there.items.map(after).filter((entry) => entry !== null) : there ? after(there) : null;
    return left === null || (Array.isArray(left) && left.length === 0) ? cleared(base, path)
      : { overrides: [{ path: addressOf(path), value_yaml: JSON.stringify(left) }], resets: [] };
  });
  return mergedChanges(...entries, unwiredFrom(base, session, components, gone));
}

/** What a session's graph says of its imports. */
interface ImportGraph {
  nodes: Awaiting;
  edges?: { kind: string; source: string; target: string }[];
  imported?: { instance: string; entry: string }[];
}

/** The instances that go when the nodes `ids`, of the imports `previews`, are taken out: those, and what only they
 * bring. What the components an import still names use, or may (its checkpoint is not read here), stays. */
export function goneWith(graph: ImportGraph | undefined, previews: ImportPreview[], ids: string[]): string[] {
  const chosen = new Set(ids);
  const whole = new Set<string>();
  const gone = new Set<string>();
  for (const preview of new Map(previews.map((item) => [item.entry, item])).values()) {
    const names = namedBy(preview);
    const kept = names.length > 1 ? names.filter((name) => !chosen.has(name)) : [];
    const brought = (graph?.imported ?? []).filter(({ entry }) => entry === preview.entry).map(({ instance }) => instance);
    if (kept.length === 0) whole.add(preview.entry);
    const stays = usedBy(graph, kept, new Set(brought));
    for (const name of [...undrawnIds(preview), ...brought]) if (!stays.has(name)) gone.add(name);
  }
  return [...new Set([...gone, ...broughtOnlyBy(graph?.nodes ?? [], whole)])];
}

/** `names` and what they use of `among`, as `graph` draws it. */
function usedBy(graph: ImportGraph | undefined, names: string[], among: ReadonlySet<string>): Set<string> {
  const found = new Set(names);
  for (const name of found) {
    for (const edge of graph?.edges ?? []) {
      if (edge.kind === "requires" && edge.source === name && among.has(edge.target)) found.add(edge.target);
    }
  }
  return found;
}

/** The labelled import `preview` naming `component`, what it imports, instead: its suffix and its role said as such an
 * import says them (`instance_name`, `role_bindings`). */
export function importNamed(base: ConfigNode, session: ConfigNode, preview: ImportPreview, component: string): { instance: string; changes: Changes } {
  const path = preview.path;
  const { resource: _resource, role, suffix, ...kept } = plainOf(nodeAt(session, path)!) as Record<string, unknown>;
  const name = typeof suffix === "string" ? suffix : typeof kept.instance_name === "string" ? kept.instance_name : "";
  const instance = importedName(component, name);
  return { instance, changes: mergedChanges(
    cleared(base, path),
    written(session, { ...kept, component_names: [component], ...(name ? { instance_name: name } : {}) }),
    ...(typeof role === "string" ? [bindRole(base, role, instance)] : []),
  ) };
}

/** Whether `preview` is an import under a label: what it brings in is not told by its key, nor yet by its checkpoint. */
export const isLabelled = (preview: ImportPreview) =>
  preview.path.length === 2 && preview.path[1] !== IMPORT_FROM && namedBy(preview).length === 0;

/** A graph's components, each with its dependencies on what imports not read here are to bring. */
type Awaiting = { name: string; awaited?: Model<"AwaitedDependencyView">[] }[];

/** `nodes`' dependencies on what an import in `undrawn` brings beside what it names, by consumer: which import it comes
 * from is not said by its name, as it is for the one an import names. */
export function expectedParts(nodes: Awaiting, undrawn: ImportPreview[]): Map<string, Model<"AwaitedDependencyView">[]> {
  const named = new Set(undrawn.flatMap(namedBy));
  return new Map(nodes.flatMap((node) => {
    const parts = (node.awaited ?? []).filter((item) => !named.has(item.target));
    return parts.length > 0 ? [[node.name, parts] as const] : [];
  }));
}

/** `pins` of a consumer whose dependencies in `parts` are expected from imports not read here. */
export const withExpected = (pins: Pin[], parts: Model<"AwaitedDependencyView">[]): Pin[] => pins.map((pin) => {
  const part = parts.find((item) => item.asked === pin.name && item.target === pin.filler);
  return part ? { ...pin, expectedFrom: part.imports } : pin;
});

/** The instances only the imports `entries` may bring, of those `nodes` wait for: gone with those imports. */
export const broughtOnlyBy = (nodes: Awaiting, entries: ReadonlySet<string>): string[] =>
  [...new Set(nodes.flatMap((node) => (node.awaited ?? [])
    .filter((item) => item.imports.every((entry) => entries.has(entry))).map((item) => item.target)))];

/** The pins `wiring` fills with an import that is not drawn (`undrawn`), to be drawn as wires to its card: with what it
 * names, or (`expected`) with what else it brings, when no other import may, nor another card of its. */
export function importWiresOf(wiring: Pick<Wiring, "pins">, undrawn: ImportPreview[]): ImportWire[] {
  const named = new Set(undrawn.flatMap(namedBy));
  const cards = new Map(undrawn.flatMap((preview) => {
    const [card, ...others] = undrawnIds(preview);
    return others.length === 0 ? [[preview.entry, card!] as const] : [];
  }));
  return [...wiring.pins].flatMap(([consumer, pins]) => pins.flatMap((pin): ImportWire[] => {
    if (pin.filler && named.has(pin.filler)) return [{ consumer, pin: pin.name, instance: pin.filler }];
    const card = pin.expectedFrom?.length === 1 ? cards.get(pin.expectedFrom[0]!) : undefined;
    return card ? [{ consumer, pin: pin.name, instance: card, expected: true }] : [];
  }));
}

/** Whether an import may name `component`: a resource that is not its run's alone. */
export const importable = (component: CatalogComponent) => !component.deprecated && !component.singleton
  && (component.kind === "resource" || component.kind === "stateful_resource");
