/** The catalog of the repository's code, for the session an editor has
 * open: its components (each with its config schema) and its roles; what
 * its `session_config` may hold, and an `import_components` entry, as
 * schemas. */

import { useMemo } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { type ConfigNode, nodeAt, type Path, scalarOf, type Schema } from "./session";

export type CatalogComponent = Model<"Component">;
export type Role = Model<"Role">;
export type OptionalComponent = Model<"OptionalComponent">;

export interface Catalog {
  /** By registered name. */
  components: Map<string, CatalogComponent>;
  roles: Role[];
  schemaOf: (component: string) => Schema | undefined;
  /** The fields a `session_config` whose keys are `written` may hold (`sessionConfigSchema`; undefined: not
   * known yet). Asked with the keys of the session drawn, an edit's included: the fields saying how long it
   * runs are offered while that session has none of them. */
  sessionConfigOf: (written: Set<string>) => Schema | undefined;
  /** The optional built-ins the repository's environment cannot import (their extra is not installed); those
   * it can are in `components`, as naming one registers it. */
  unavailable?: OptionalComponent[];
  /** The project's components registered only for the other session type: told, as they are not offered. */
  elsewhere?: { sessionType: string; names: string[] } | null;
  /** One `import_components` entry (`/session-imports`; its checkpoint a checkpoint field); undefined: not known yet. */
  importEntry?: Schema;
  /** An entry under `import_components.from`, which lists the components it imports. */
  importFromEntry?: Schema;
}

/** The session's mapping of what it imports from other runs' checkpoints. */
export const IMPORT_COMPONENTS = "import_components";
/** Its key whose entries each list the components they import (any other key is the one component it imports). */
export const IMPORT_FROM = "from";

/** The served schema of the import at `entry` (`importEntryPath`). */
export const servedImportEntry = (catalog: Pick<Catalog, "importEntry" | "importFromEntry">, entry: Path): Schema | undefined =>
  entry[1] === IMPORT_FROM ? catalog.importFromEntry : catalog.importEntry;

/** The entry of `import_components` whose field `path` is in (`[import_components, name]`, or with its position
 * when the name has a list of entries); null when `path` is not inside one. */
export function importEntryPath(session: ConfigNode, path: Path): Path | null {
  if (path[0] !== IMPORT_COMPONENTS || path.length < 3) return null;
  const entry = nodeAt(session, path.slice(0, 2))?.kind === "list" ? path.slice(0, 3) : path.slice(0, 2);
  return path.length > entry.length && typeof entry[entry.length - 1] === (entry.length === 3 ? "number" : "string") ? entry : null;
}

/** The schema of one `import_components` entry, as `served` (`Catalog.importEntry`), or its fields while that is
 * not known; for an entry written the old way (`legacy`: an import label with `resource`, `role` or `suffix`),
 * with those fields instead of `instance_name`. */
export function importEntrySchema(served: Schema | undefined, legacy: boolean): Schema {
  const string: Schema = { type: "string" };
  const { checkpoint, instance_name: instanceName, overwritten_dependencies: overwritten, ...others } =
    (served?.properties ?? {}) as Record<string, Schema | undefined>;
  return {
    type: "object",
    required: (served?.required as string[] | undefined) ?? ["checkpoint"],
    properties: {
      checkpoint: checkpoint ?? string,
      ...(legacy ? { resource: string, role: string, suffix: string } : { instance_name: instanceName ?? string }),
      overwritten_dependencies: overwritten ?? { type: "object", additionalProperties: string },
      ...others,
    },
  };
}

const TYPES = { str: "string", int: "integer", float: "number", bool: "boolean", null: "null" } as const;

/** `described` (`/session-config`) as the schema of a session_config whose
 * fields are `written`: its optional fields with their defaults; the fields
 * saying how long it runs, integers, while none of them is written (it
 * gives exactly one; a type that takes no length, an analysis, names none).
 * A required field is not offered: none has a default,
 * and a missing one is the session's check to name. */
export function sessionConfigSchema(described: Model<"SessionConfigDescriptionView">, written: Set<string>): Schema {
  const properties: Record<string, Schema> = {};
  for (const [key, value] of Object.entries(described.optional)) {
    const scalar = scalarOf(value);
    properties[key] = scalar ? { type: TYPES[scalar.tag], default: value } : { default: value };
  }
  if (!described.run_length.some((key) => written.has(key)))
    for (const key of described.run_length) properties[key] = { type: "integer", description: "how long it runs: give exactly one of " + described.run_length.join(", ") };
  return { type: "object", properties };
}

/** The keys of the mapping at `path` in `session` (none: not a mapping there). */
export function keysAt(session: ConfigNode, path: Path): Set<string> {
  const node = nodeAt(session, path);
  return new Set(node?.kind === "mapping" ? node.entries.map((entry) => entry.key) : []);
}

function stringAt(session: ConfigNode, path: Path): string | undefined {
  const node = nodeAt(session, path);
  return node?.kind === "scalar" && node.tag === "str" ? node.text : undefined;
}

/** Whose components are asked for: a session's package and type. */
export interface CatalogQuery {
  components_package: string | null;
  session_type?: "training" | "analysis";
}

/** What `session` (its `components_package` and `session_type`) asks the catalog with. */
export function catalogQuery(session: ConfigNode): CatalogQuery {
  const written = stringAt(session, ["session_type"]);
  return {
    components_package: stringAt(session, ["session_config", "components_package"]) ?? null,
    // Another session type is the compiler's to refuse: the catalog is read for the default one.
    ...(written === "training" || written === "analysis" ? { session_type: written } : {}),
  };
}

/** The catalog for `session` (`catalogQuery`). */
export function useCatalog(session: ConfigNode) {
  const init = { params: { query: catalogQuery(session) } };
  const sessionType = init.params.query.session_type;
  const components = useDomain("/api/v1/catalog/components", init, { staleTime: 60_000 });
  const roles = useDomain("/api/v1/catalog/roles", init, { staleTime: 60_000 });
  // Of a session of its type: an analysis takes no run length, so none is offered for one.
  const described = useDomain("/api/v1/session-config", sessionType ? { params: { query: { session_type: sessionType } } } : {},
    { staleTime: Infinity });
  // naavik's own: the same while the bridge runs.
  const imports = useDomain("/api/v1/session-imports", {}, { staleTime: Infinity });
  const kind = sessionType ?? "training";
  const other = kind === "training" ? "analysis" : "training";
  // naavik's own: the same while the bridge runs.
  const optional = useDomain("/api/v1/catalog/optional-components", { params: { query: { session_type: kind } } },
    { staleTime: Infinity });
  const otherType = useDomain("/api/v1/catalog/components",
    { params: { query: { ...init.params.query, session_type: other } } }, { staleTime: 60_000 });
  const catalog = useMemo<Catalog>(() => {
    const byName = new Map((components.data ?? []).map((component) => [component.name, component]));
    for (const item of optional.data ?? []) if (item.entry && !byName.has(item.name)) byName.set(item.name, item.entry);
    const elsewhere = (otherType.data ?? []).filter((component) => component.origin === "project" && !byName.has(component.name))
      .map((component) => component.name);
    return {
      components: byName,
      roles: roles.data ?? [],
      schemaOf: (component) => byName.get(component)?.config_schema as Schema | undefined,
      sessionConfigOf: (written) => described.data ? sessionConfigSchema(described.data, written) : undefined,
      unavailable: (optional.data ?? []).filter((item) => item.unavailable !== null),
      elsewhere: elsewhere.length ? { sessionType: other, names: elsewhere } : null,
      importEntry: imports.data?.entry as Schema | undefined,
      importFromEntry: imports.data?.from_entry as Schema | undefined,
    };
  }, [components.data, roles.data, described.data, optional.data, otherType.data, other, imports.data]);
  return { catalog, error: components.error ?? roles.error };
}
