/** Choosing one of many tags (a session's recorded quantities): grouped by their first part (`optimizer/` over
 * `lr`, `momentum`), each name whole (wrapping, never cut), the whole tag on hover; with a search over them when
 * there are many. */

import { TextInput } from "@mantine/core";
import { useState } from "react";

/** Over this many, a search is offered. */
const SEARCHED_OVER = 9;

export interface TagGroup {
  /** What its tags begin with (`optimizer/`); "" for the tags that share no first part with another. */
  prefix: string;
  tags: { tag: string; shown: string }[];
}

/** `tags` grouped by their first part (`a/b` under `a/`) where two or more share it, the rest first and whole;
 * in the order given within each group, groups by their first tag. */
export function tagGroups(tags: readonly string[]): TagGroup[] {
  const first = (tag: string) => (tag.includes("/") ? `${tag.slice(0, tag.indexOf("/"))}/` : "");
  const counts = new Map<string, number>();
  for (const tag of tags) counts.set(first(tag), (counts.get(first(tag)) ?? 0) + 1);
  const groups = new Map<string, TagGroup>([["", { prefix: "", tags: [] }]]);
  for (const tag of tags) {
    const prefix = first(tag) && (counts.get(first(tag)) ?? 0) > 1 ? first(tag) : "";
    if (!groups.has(prefix)) groups.set(prefix, { prefix, tags: [] });
    groups.get(prefix)!.tags.push({ tag, shown: prefix ? tag.slice(prefix.length) : tag });
  }
  return [...groups.values()].filter((group) => group.tags.length > 0);
}

export function TagChooser({ tags, chosen, onChoose, label }: {
  tags: readonly string[]; chosen: string | null; onChoose: (tag: string) => void; label: string;
}) {
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const shown = wanted ? tags.filter((tag) => tag.toLowerCase().includes(wanted)) : tags;
  return (
    <div className="mo-tag-chooser">
      {tags.length > SEARCHED_OVER && (
        <TextInput size="xs" placeholder={`Search its ${tags.length} metrics`} aria-label={`Search ${label}`} value={search}
          onChange={(event) => setSearch(event.currentTarget.value)} mb={4} />
      )}
      {tagGroups(shown).map((group) => (
        <div key={group.prefix} className="mo-tag-group" role="group" aria-label={group.prefix || label}>
          {group.prefix && <div className="mo-tag-prefix">{group.prefix}</div>}
          <div className="mo-choices">
            {group.tags.map(({ tag, shown: name }) => (
              <button key={tag} type="button" className="mo-choice" aria-pressed={tag === chosen} title={tag}
                aria-label={tag} onClick={() => onChoose(tag)}>
                {tag === chosen ? "✓ " : ""}{name}
              </button>
            ))}
          </div>
        </div>
      ))}
      {shown.length === 0 && <span className="mo-dim" style={{ fontSize: 12 }}>no metric has “{search}” in its name</span>}
    </div>
  );
}
