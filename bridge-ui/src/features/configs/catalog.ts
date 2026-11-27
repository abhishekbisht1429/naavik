/** The catalog of the repository's code, for the session an editor has
 * open: its components (each with its config schema) and its roles. */

import { useMemo } from "react";

import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { type ConfigNode, nodeAt, type Path, type Schema } from "./session";

export type CatalogComponent = Model<"Component">;
export type Role = Model<"Role">;

export interface Catalog {
  /** By registered name. */
  components: Map<string, CatalogComponent>;
  roles: Role[];
  schemaOf: (component: string) => Schema | undefined;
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
  const catalog = useMemo<Catalog>(() => {
    const byName = new Map((components.data ?? []).map((component) => [component.name, component]));
    return {
      components: byName,
      roles: roles.data ?? [],
      schemaOf: (component) => byName.get(component)?.config_schema as Schema | undefined,
    };
  }, [components.data, roles.data]);
  return { catalog, error: components.error ?? roles.error };
}
