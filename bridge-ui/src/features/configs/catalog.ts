/** The catalog of the repository's code, for the session an editor has
 * open: its components (each with its config schema) and its roles; and
 * what its `session_config` may hold, as a schema. */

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
}

const TYPES = { str: "string", int: "integer", float: "number", bool: "boolean", null: "null" } as const;

/** `described` (`/session-config`) as the schema of a session_config whose
 * fields are `written`: its optional fields with their defaults; the fields
 * saying how long it runs, integers, while none of them is written (it
 * gives exactly one). A required field is not offered: none has a default,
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

/** The catalog for `session` (its `components_package` and `session_type`). */
export function useCatalog(session: ConfigNode) {
  const written = stringAt(session, ["session_type"]);
  // Another session type is the compiler's to refuse: the catalog is read for the default one.
  const sessionType: "training" | "analysis" | undefined =
    written === "training" || written === "analysis" ? written : undefined;
  const init = {
    params: {
      query: {
        components_package: stringAt(session, ["session_config", "components_package"]) ?? null,
        ...(sessionType ? { session_type: sessionType } : {}),
      },
    },
  };
  const components = useDomain("/api/v1/catalog/components", init, { staleTime: 60_000 });
  const roles = useDomain("/api/v1/catalog/roles", init, { staleTime: 60_000 });
  const described = useDomain("/api/v1/session-config", {}, { staleTime: Infinity });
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
    };
  }, [components.data, roles.data, described.data, optional.data, otherType.data, other]);
  return { catalog, error: components.error ?? roles.error };
}
