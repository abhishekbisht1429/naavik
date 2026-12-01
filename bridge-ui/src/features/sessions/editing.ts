/** The session canvas's edit mode as overrides of the edit: a connection
 * drawn from one component to another is the first's dependency binding
 * (`dependency_bindings`), a role slot dropped on a component is the
 * session's role binding (`role_bindings`), each offered only where the
 * catalog says it fits (as the fields editor's wiring offers them), and
 * refused with why otherwise. */

import type { Catalog } from "../configs/catalog";
import { addressOf, type ConfigNode, nodeAt, type Override, type Path, type SessionComponent } from "../configs/session";

/** What an edit-mode action does: an override of the edit, putting back
 * what the base has (`reset`, its address), or why it is refused. */
export type EditAction = { override: Override } | { reset: string } | { refused: string };

/** A role, what it is bound to in the session (null: its default). */
export interface RoleSlot {
  name: string;
  kind: string;
  bound: string | null;
}

function instance(components: SessionComponent[], name: string): SessionComponent | undefined {
  return components.find((component) => component.instance === name);
}

function binding(path: Path, value: string): EditAction {
  return { override: { path: addressOf(path), value: { text: value, tag: "str" } } };
}

/** A connection drawn from `source` to `target` (instances): the
 * dependency of one that the other's component is, the source's first. */
export function connectionOf(components: SessionComponent[], catalog: Catalog, source: string, target: string): EditAction {
  const [from, to] = [instance(components, source), instance(components, target)];
  if (!from || !to) return { refused: "only components written in the session are wired" };
  for (const [needs, needed] of [[from, to], [to, from]] as const) {
    const dependency = catalog.components.get(needs.component)?.dependencies.find((item) => item.name === needed.component);
    if (dependency) return binding([...needs.path, "dependency_bindings", dependency.name], needed.instance);
  }
  return { refused: `${source} (${from.component}) and ${target} (${to.component}) declare no dependency on each other` };
}

/** The session's roles, each with what it is bound to. */
export function roleSlots(session: ConfigNode, catalog: Catalog): RoleSlot[] {
  return catalog.roles.map((role) => {
    const node = nodeAt(session, ["role_bindings", role.name]);
    return { name: role.name, kind: role.kind, bound: node?.kind === "scalar" && node.tag === "str" ? node.text : null };
  });
}

/** `role` bound to the component of instance `target`, when it is of the role's kind. */
export function roleBindingOf(components: SessionComponent[], catalog: Catalog, role: RoleSlot, target: string): EditAction {
  const to = instance(components, target);
  if (!to) return { refused: "a role is bound to a component written in the session" };
  const kind = catalog.components.get(to.component)?.kind;
  if (kind !== role.kind) return { refused: `${role.name} is a ${role.kind}; ${target} (${to.component}) is ${kind ? `a ${kind}` : "not in the catalog"}` };
  return binding(["role_bindings", role.name], to.component);
}

/** `role` back to its default: removed when the base binds it, else the edit's binding undone. */
export function roleUnbound(base: ConfigNode, role: RoleSlot): EditAction {
  const path = ["role_bindings", role.name];
  return nodeAt(base, path) ? { override: { path: addressOf(path), remove: true } } : { reset: addressOf(path) };
}

/** A component's entry taken out of the session: removed when the base has it, else its addition undone. */
export function entryRemoved(base: ConfigNode, entry: Path): EditAction {
  return nodeAt(base, entry) ? { override: { path: addressOf(entry), remove: true } } : { reset: addressOf(entry) };
}
