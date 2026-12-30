/** The session's `import_components` entries as the canvas changes them: one added, taken out, or named by the
 * component it imports. What an import brings in is called as the framework calls it (`naavik.session.imports`). */

import { type CatalogComponent, IMPORT_COMPONENTS } from "../configs/catalog";
import { IMPORTED_SUFFIX, suffixProblem } from "../configs/InstanceName";
import { addressOf, type ConfigNode, nodeAt, plainOf, type SessionComponent } from "../configs/session";
import type { ImportPreview } from "./canvas";
import { bindRole, type Changes, cleared, mergedChanges, unwiredFrom, type Wiring } from "./wiring";

/** An import to add: `component`, its instance name in the source run, from `checkpoint`; `suffix`: what this
 * session's instances of it are called (none: `imported`). */
export interface NewImport {
  component: string;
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

/** No suffix when the plain import's name is free, else the first free number. */
export function freeImportSuffix(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(importedName(name, ""))) return "";
  let number = 2;
  while (taken.has(importedName(name, String(number)))) number += 1;
  return String(number);
}

/** `added` written: its entry, or, when the session imports that component already, one more in its list. */
export function importInsertion(session: ConfigNode, added: NewImport): { instance: string; changes: Changes } {
  const entry = { checkpoint: added.checkpoint, ...(added.suffix ? { instance_name: added.suffix } : {}) };
  return { instance: importedName(added.component, added.suffix), changes: written(session, added.component, entry) };
}

function written(session: ConfigNode, name: string, entry: Record<string, unknown>): Changes {
  const path = [IMPORT_COMPONENTS, name];
  const there = nodeAt(session, path);
  const value = !there ? entry : there.kind === "list" ? [...there.items.map(plainOf), entry] : [plainOf(there), entry];
  return { overrides: [{ path: addressOf(path), value_yaml: JSON.stringify(value) }], resets: [] };
}

/** The imports `previews` taken out together (several may be of one list), and every wire into the `instances` they
 * bring in. */
export function importRemoval(base: ConfigNode, session: ConfigNode, components: SessionComponent[], previews: ImportPreview[],
  instances: Iterable<string>): Changes {
  const entries = [...new Set(previews.map((preview) => preview.path[1]!))].map((name) => {
    const path = [IMPORT_COMPONENTS, name];
    const there = nodeAt(session, path);
    const gone = new Set(previews.filter((preview) => preview.path[1] === name).map((preview) => preview.path[2]));
    const left = there?.kind === "list" ? there.items.filter((_, at) => !gone.has(at)).map(plainOf) : [];
    return left.length > 0 ? { overrides: [{ path: addressOf(path), value_yaml: JSON.stringify(left) }], resets: [] } : cleared(base, path);
  });
  return mergedChanges(...entries, unwiredFrom(base, session, components, new Set(instances)));
}

/** The labelled import `preview` keyed by `component`, what it imports, instead: its suffix and its role said as a
 * keyed one says them (`instance_name`, `role_bindings`). */
export function importNamed(base: ConfigNode, session: ConfigNode, preview: ImportPreview, component: string): { instance: string; changes: Changes } {
  const path = preview.path;
  const { resource: _resource, role, suffix, ...kept } = plainOf(nodeAt(session, path)!) as Record<string, unknown>;
  const name = typeof suffix === "string" ? suffix : typeof kept.instance_name === "string" ? kept.instance_name : "";
  const instance = importedName(component, name);
  return { instance, changes: mergedChanges(
    cleared(base, path),
    written(session, component, { ...kept, ...(name ? { instance_name: name } : {}) }),
    ...(typeof role === "string" ? [bindRole(base, role, instance)] : []),
  ) };
}

/** Whether `preview` is an import under a label: what it brings in is not told by its key, nor yet by its checkpoint. */
export const isLabelled = (preview: ImportPreview) => preview.path.length === 2 && !preview.instance;

/** The pins `wiring` fills with an import that is not drawn (`undrawn`), to be drawn as wires to its card. */
export function importWiresOf(wiring: Pick<Wiring, "pins">, undrawn: ImportPreview[]): { consumer: string; pin: string; instance: string }[] {
  const known = new Set(undrawn.flatMap((preview) => preview.instance ?? []));
  return [...wiring.pins].flatMap(([consumer, pins]) => pins.flatMap((pin) =>
    (pin.filler && known.has(pin.filler) ? [{ consumer, pin: pin.name, instance: pin.filler }] : [])));
}

/** Whether an import may name `component`: a resource that is not its run's alone. */
export const importable = (component: CatalogComponent) => !component.deprecated && !component.singleton
  && (component.kind === "resource" || component.kind === "stateful_resource");
