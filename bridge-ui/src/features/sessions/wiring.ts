/** The session canvas's wiring: what fills each dependency a component
 * declares (its pins), the session's roles, and each wiring gesture as
 * the overrides of the edit it makes.
 *
 * A dependency is filled, first match wins, by the consumer's own
 * `dependency_bindings` entry (wired here), by the session's
 * `role_bindings` entry of its name (not for a local dependency), or by a
 * component of its name (automatically); otherwise nothing fills it and
 * the session refuses to build. A dependency accepts any component of its
 * category (resource, hook, step), as the framework checks a binding.
 *
 * A role object stands for a declared role, or a name bound in
 * `role_bindings`, that the session needs or binds: one per role, drawn as
 * its filler (or unfilled), its card opening what may fill it (`RoleDialog`). */

import type { Catalog, CatalogComponent } from "../configs/catalog";
import { addressOf, type ConfigNode, nodeAt, type Override, type Path, type SessionComponent } from "../configs/session";

export type Category = "resource" | "hook" | "step";

/** A catalog kind's category (a stateful resource is a resource). */
export function categoryOf(kind: string | undefined): Category | undefined {
  if (kind === "resource" || kind === "stateful_resource") return "resource";
  if (kind === "hook" || kind === "step") return kind;
  return undefined;
}

/** How a pin is filled: wired here, by a role (bound, or a declared role
 * filled by name), automatically by a component of its name, or not. */
export type PinState = "wired" | "role" | "auto" | "unfilled";

export interface Pin {
  /** The dependency's name (a role's, or a component's). */
  name: string;
  category: Category;
  local: boolean;
  /** Its name is a declared role's, not a component's. */
  asksRole?: boolean;
  description: string | null;
  state: PinState;
  /** The instance that fills it (null: none). */
  filler: string | null;
  /** The role it goes through (a declared role, or a bound name). */
  role?: string;
  unavailable?: boolean;
  /** The imports (their entries) one of which is to bring what fills it, from a checkpoint not read here: whether
   * it does is known once it is. */
  expectedFrom?: string[];
}

export interface RoleObject {
  name: string;
  category: Category;
  description: string | null;
  /** The instance that fills it (null: none). */
  filler: string | null;
  /** Bound in `role_bindings` (else filled by a component of its name, or not). */
  bound: boolean;
  /** Whether a component of the session relies on it. */
  used: boolean;
}

export interface Wiring {
  /** Each component's pins, by instance. */
  pins: Map<string, Pin[]>;
  roles: RoleObject[];
  /** The role each filler is (by instance). */
  roleOf: Map<string, string>;
  /** Each instance's category: the session's, and those drawn (framework defaults). */
  categories: Map<string, Category>;
}

function text(node: ConfigNode | undefined): string | null {
  return node?.kind === "scalar" && node.tag === "str" ? node.text : null;
}

function keysOf(node: ConfigNode | undefined): string[] {
  return node?.kind === "mapping" ? node.entries.map((entry) => entry.key) : [];
}

/** What fills a dependency its component does not bind itself: what the role
 * of its name is bound to (not for a local one), else the instance of its
 * name; null: nothing known here. */
export function automaticFiller(dependency: { name: string; local: boolean }, bound: string | null | undefined, instances: { has(name: string): boolean }): string | null {
  if (!dependency.local && bound) return bound;
  return instances.has(dependency.name) ? dependency.name : null;
}

/** The wiring of `session` (as the edit makes it), whose components are
 * `components`; `present`: every other instance drawn (a framework default
 * filling a dependency by its name) with its category. */
export function wiringOf(components: SessionComponent[], session: ConfigNode, catalog: Catalog,
  present: Map<string, Category> = new Map(), recordedRoles: ReadonlyMap<string, string> = new Map()): Wiring {
  const categories = new Map(present);
  for (const item of components) {
    const category = categoryOf(catalog.components.get(item.component)?.kind);
    if (category) categories.set(item.instance, category);
  }
  const declared = new Map(catalog.roles.map((role) => [role.name, role]));
  const bound = new Map(keysOf(nodeAt(session, ["role_bindings"])).map((name) => [name, text(nodeAt(session, ["role_bindings", name]))]));
  for (const [role, target] of recordedRoles) if (!bound.has(role)) bound.set(role, target);
  const pins = new Map<string, Pin[]>();
  const needed = new Map<string, Category>();
  for (const item of components) {
    const dependencies = catalog.components.get(item.component)?.dependencies ?? [];
    pins.set(item.instance, dependencies.flatMap((dependency): Pin[] => {
      const category = categoryOf(dependency.kind);
      if (!category) return [];
      const base = { name: dependency.name, category, local: dependency.local, asksRole: dependency.role, description: dependency.description ?? null };
      const wired = text(nodeAt(session, [...item.path, "dependency_bindings", dependency.name]));
      if (wired) return [{ ...base, state: "wired", filler: wired }];
      const isRole = !dependency.local && (declared.has(dependency.name) || bound.has(dependency.name));
      if (isRole) needed.set(dependency.name, category);
      const role = isRole ? dependency.name : undefined;
      const filler = automaticFiller(dependency, bound.get(dependency.name), categories);
      return [{ ...base, state: filler === null ? "unfilled" : role ? "role" : "auto", filler, role }];
    }));
  }
  const names = [...new Set([...needed.keys(), ...bound.keys()])].sort();
  const roles = names.flatMap((name): RoleObject[] => {
    const category = needed.get(name) ?? categoryOf(declared.get(name)?.kind) ?? categories.get(bound.get(name) ?? "");
    if (!category) return [];
    const filler = bound.get(name) ?? (categories.has(name) ? name : null);
    return [{ name, category, description: declared.get(name)?.description ?? null, filler, bound: bound.has(name), used: needed.has(name) }];
  });
  const roleOf = new Map(roles.flatMap((role) => (role.filler ? [[role.filler, role.name] as const] : [])));
  return { pins, roles, roleOf, categories };
}

/** `roles`, each also used as the session's execution graph uses it: a
 * dependency of its name that its consumer does not wire itself (the
 * framework fills it from the session's binding, a local one too), which
 * the session's own entries alone may not tell (a dependency the catalog
 * does not know, or a local one). */
export function rolesUsedIn(roles: RoleObject[], graph: {
  edges: readonly { kind: string; source: string; asked: string }[];
  consumer_bindings: readonly { consumer: string; role: string }[];
}): RoleObject[] {
  const ownWiring = new Set(graph.consumer_bindings.map((item) => `${item.consumer}\u0000${item.role}`));
  const used = new Set(graph.edges.filter((edge) => edge.kind === "requires" && !ownWiring.has(`${edge.source}\u0000${edge.asked}`))
    .map((edge) => edge.asked));
  return roles.map((role) => role.used || !used.has(role.name) ? role : { ...role, used: true });
}

/** What a wiring gesture does: overrides of the edit, and addresses whose
 * change the edit undoes (what the base has comes back). */
export interface Changes {
  overrides: Override[];
  resets: string[];
}

const none = (): Changes => ({ overrides: [], resets: [] });

function setText(path: Path, value: string): Changes {
  return { overrides: [{ path: addressOf(path), value: { text: value, tag: "str" } }], resets: [] };
}

/** `path` back to what the base has: removed when the base sets it, else the edit's change undone. */
function cleared(base: ConfigNode, path: Path): Changes {
  return nodeAt(base, path) ? { overrides: [{ path: addressOf(path), remove: true }], resets: [] } : { overrides: [], resets: [addressOf(path)] };
}

function merged(...all: Changes[]): Changes {
  return { overrides: all.flatMap((item) => item.overrides), resets: all.flatMap((item) => item.resets) };
}

/** Whether the instance `filler` may fill the pin `pin` (its category). */
export function fits(wiring: Wiring, filler: string, pin: Pick<Pin, "category">): boolean {
  return wiring.categories.get(filler) === pin.category;
}

/** `consumer`'s pin `pin` wired to the instance `filler` (this consumer only). */
export function wire(consumer: SessionComponent, pin: string, filler: string): Changes {
  return setText([...consumer.path, "dependency_bindings", pin], filler);
}

/** `consumer`'s own wiring of `pin` taken away: it is filled as the session says again. */
export function unwire(base: ConfigNode, consumer: SessionComponent, pin: string): Changes {
  return cleared(base, [...consumer.path, "dependency_bindings", pin]);
}

/** The role `role` filled by the instance `filler` for the whole session (null: unbound). */
export function bindRole(base: ConfigNode, role: string, filler: string | null): Changes {
  return filler === null ? cleared(base, ["role_bindings", role]) : setText(["role_bindings", role], filler);
}

/** The component `removed` taken out of the session, and every wire into
 * it: the bindings (its consumers' own, and the roles) that name it. */
export function removal(base: ConfigNode, session: ConfigNode, components: SessionComponent[], removed: SessionComponent): Changes {
  return merged(cleared(base, removed.path),
    unwiredFrom(base, session, components.filter((item) => item !== removed), new Set([removed.instance])));
}

/** Every wire into `instances` taken away: the bindings (of `components`, and the roles) that name one. */
export function unwiredFrom(base: ConfigNode, session: ConfigNode, components: SessionComponent[], instances: ReadonlySet<string>): Changes {
  const names = (path: Path) => instances.has(text(nodeAt(session, path)) ?? "");
  const into = components.flatMap((item) => keysOf(nodeAt(session, [...item.path, "dependency_bindings"]))
    .map((name) => [...item.path, "dependency_bindings", name]));
  const roles = keysOf(nodeAt(session, ["role_bindings"])).map((name) => ["role_bindings", name]);
  return merged(...[...into, ...roles].filter(names).map((path) => cleared(base, path)));
}

/** What a new component is added as: its instance name and the override
 * that adds its (empty) entry. */
export function insertion(component: CatalogComponent, components: SessionComponent[], session: ConfigNode,
  place: (component: CatalogComponent, instance: string, session: ConfigNode) => Path,
  freeName: (component: string, components: SessionComponent[]) => string): { instance: string; changes: Changes } {
  const instance = freeName(component.name, components);
  return { instance, changes: { overrides: [{ path: addressOf(place(component, instance, session)), value_yaml: "{}" }], resets: [] } };
}

/** What fills a pin, in words. */
export function describePin(pin: Pin): string {
  if (pin.unavailable) return `wired to ${pin.filler}, which its import could not bring in here`;
  if (pin.expectedFrom) return `wired to ${pin.filler}, expected from ${pin.expectedFrom.join(" or ")}: not checked until its checkpoint is read`;
  switch (pin.state) {
    case "wired":
      return `wired here to ${pin.filler}`;
    case "role":
      return `filled by the role ${pin.role} (${pin.filler})`;
    case "auto":
      return `filled automatically by ${pin.filler}`;
    default:
      return pin.role ? `nothing fills the role ${pin.role}` : "nothing fills it";
  }
}

export { cleared, none as noChanges, merged as mergedChanges };
