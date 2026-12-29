/** The catalog of the project's components outside a session: the
 * components package a session would name (`session_config.components_package`),
 * remembered in this browser; without one, only the framework's components. */

import { useState } from "react";

import { useDomain } from "../../api/hooks";
import type { CatalogComponent } from "../configs/catalog";

const KEY = "naavik.components-package.v1";

export function useComponentsPackage(): [string, (value: string) => void] {
  const [value, setValue] = useState(() => localStorage.getItem(KEY) ?? "");
  return [value, (next: string) => {
    localStorage.setItem(KEY, next);
    setValue(next);
  }];
}

/** Every registered component (of `sessionType`), the project's package imported first. */
export function useProjectCatalog(componentsPackage: string, sessionType: "training" | "analysis" = "training") {
  const components = useDomain("/api/v1/catalog/components", {
    params: { query: { components_package: componentsPackage.trim() || null, session_type: sessionType } },
  }, { staleTime: 60_000 });
  const byName = new Map<string, CatalogComponent>((components.data ?? []).map((component) => [component.name, component]));
  return { components: byName, error: components.error, loading: components.isLoading };
}
