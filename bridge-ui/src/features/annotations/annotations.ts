/** Annotations as the bridge keeps them (`/annotations`): a star, tags and
 * a note on a mission, one of its experiments, or a run. One listing of
 * them all is read once and shared by every page; a change refreshes it. */

import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { useDomain, useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";

export type Annotated = Model<"AnnotationsView">;
export type Target = { mission: string; experiment?: string } | { run: string };

const LIST = "/api/v1/annotations";

/** A target as one key, the same for the target the bridge sends back. */
export function targetKey(target: Target | Model<"AnnotationTarget-Output">): string {
  const { mission = null, experiment = null, run = null } = target as Record<string, string | null | undefined>;
  return JSON.stringify([mission ?? null, experiment ?? null, run ?? null]);
}

/** Every annotated target, by `targetKey`. */
export function useAnnotations(): Map<string, Annotated> {
  const listed = useDomain(LIST, {}, { staleTime: 30_000 });
  return useMemo(() => new Map((listed.data?.items ?? []).map((item) => [targetKey(item.target), item])), [listed.data]);
}

/** What `target` has (nothing yet: not starred, no tag, no note). */
export function annotationsOf(all: Map<string, Annotated>, target: Target): Annotated {
  return all.get(targetKey(target)) ?? { target: { mission: null, experiment: null, run: null, ...target }, starred: false, tags: [], note: null, changed: null };
}

/** Change one annotation; every listing of them is read again after. */
export function useAnnotate() {
  const queries = useQueryClient();
  const change = useDomainChange(LIST);
  return {
    ...change,
    annotate: (target: Target, kind: "star" | "tag" | "note", value: string | null, present: boolean) =>
      change.mutateAsync({ target, kind, value, present }).then((answer) => {
        void queries.invalidateQueries({ predicate: (query) => query.queryKey[0] === LIST });
        return answer;
      }),
  };
}
