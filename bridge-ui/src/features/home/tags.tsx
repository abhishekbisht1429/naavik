/** The checkout's tags on Home (`/tags`): each dot's tags (a hexagon round it, in their colours), the tags' pills
 * that light what a tag selects (`/tags/members`) and dim the rest, and a dot's tags in its side panel, added and
 * taken off there. The tags are read once and shared; a change reads them again. */

import { Autocomplete, Badge, CloseButton, Group, Stack, Text } from "@mantine/core";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { get, useBridge, useDomain, useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import { type Graph, type GraphNode, Pills } from "../../ui/graphs";
import { experimentData } from "./homeGraphStyle";
import { launchNodeId } from "./pages";

export type Tag = Model<"TagView">;

const LIST = "/api/v1/tags";
const MEMBERS = "/api/v1/tags/members";
/** What a tag may be put on: a file, a launch, an experiment of the graph. */
const TAGGABLE = new Set(["file", "launch", "experiment"]);

/** Every tag of the checkout, in the order made (none while they are read). */
export function useTags(): Tag[] {
  const listed = useDomain(LIST, {}, { staleTime: 30_000 });
  return listed.data?.items ?? NO_TAGS;
}
const NO_TAGS: Tag[] = [];

/** Each node's tags, by its id, in the tags' order. */
export function tagsByNode(tags: Tag[]): Map<string, Tag[]> {
  const found = new Map<string, Tag[]>();
  for (const tag of tags) for (const node of tag.members) found.set(node, [...(found.get(node) ?? []), tag]);
  return found;
}

/** What the tags `names` light together: what each selects (`/tags/members`), and the launch of each experiment
 * among them (where it is); null while none is named. While a tag just named is read, what was lit stays (none at
 * first), so the graph does not light up all over in between. */
export function useSpotlight(graph: Graph, names: string[]): string[] | null {
  const { client } = useBridge();
  const selections = useQueries({
    queries: names.map((name) => ({ queryKey: [MEMBERS, { params: { query: { name } } }],
      queryFn: () => get(client, MEMBERS, { params: { query: { name } } }) })),
  });
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const ready = selections.every((selection) => selection.data);
  const nodes = ready ? selections.flatMap((selection) => selection.data!.items.map((item) => item.node)) : null;
  const key = nodes?.join("\n") ?? null;
  const last = useRef<string[] | null>(null);
  const spotlight = useMemo(() => {
    if (names.length === 0) return null;
    if (key === null) return last.current;
    const lit = new Set(key === "" ? [] : key.split("\n"));
    for (const id of [...lit]) {
      const node = byId.get(id);
      const experiment = node ? experimentData(node) : null;
      if (experiment) lit.add(launchNodeId(experiment.launch));
    }
    return [...lit];
  }, [key, byId, names.length]);
  last.current = spotlight;
  return spotlight;
}

/** Put a tag on nodes or take it off; the tags and what each selects are read again after. */
export function useTagChange() {
  const queries = useQueryClient();
  const change = useDomainChange(MEMBERS);
  return {
    ...change,
    tag: (name: string, nodes: string[], present: boolean) =>
      change.mutateAsync({ name, nodes, present }).then((answer) => {
        void queries.invalidateQueries({ predicate: (query) => query.queryKey[0] === LIST || query.queryKey[0] === MEMBERS });
        return answer;
      }),
  };
}

/** A pill per tag (its colour, how many it is on): a click lights what it selects and dims the rest; nothing when
 * the checkout has no tags. */
export function TagPills({ tags, lit, onChange }: { tags: Tag[]; lit: string[]; onChange: (lit: string[]) => void }) {
  if (tags.length === 0) return null;
  return (
    <Pills label="Tags" small onToggle={(name) => onChange(lit.includes(name) ? lit.filter((each) => each !== name) : [...lit, name])}
      pills={tags.map((tag) => ({ name: tag.name, colour: tag.colour, count: tag.members.length, on: lit.includes(tag.name),
        faded: lit.length > 0 && !lit.includes(tag.name),
        hint: lit.includes(tag.name) ? `Stop lighting ${tag.name}` : `Light what ${tag.name} selects, dim the rest` }))} />
  );
}

/** A node's tags in its side panel, each taken off by its button, and one more put on by name (an existing tag, or a
 * new one, made); nothing for what cannot be tagged. */
export function NodeTags({ node, tags }: { node: GraphNode; tags: Tag[] }) {
  const change = useTagChange();
  const [name, setName] = useState("");
  if (!TAGGABLE.has(node.data?.type ?? "") && !TAGGABLE.has(node.id.split(":")[0]!)) return null;
  const own = tags.filter((tag) => tag.members.includes(node.id));
  const add = () => {
    const given = name.trim();
    if (given) void change.tag(given, [node.id], true).then(() => setName(""));
  };
  return (
    <Stack gap={4} aria-label={`Tags of ${node.label}`}>
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">Tags</Text>
      <Group gap={4}>
        {own.map((tag) => (
          <Badge key={tag.name} variant="outline" color="gray" tt="none" size="sm"
            leftSection={<span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 4, background: tag.colour }} />}
            rightSection={<CloseButton size="xs" aria-label={`Take ${tag.name} off`} onClick={() => void change.tag(tag.name, [node.id], false)} />}>
            {tag.name}
          </Badge>
        ))}
        <Autocomplete size="xs" w={140} placeholder="+ Tag…" aria-label={`A tag for ${node.label}`} value={name}
          data={tags.filter((tag) => !own.includes(tag)).map((tag) => tag.name)} onChange={setName}
          onKeyDown={(event) => event.key === "Enter" && add()} onOptionSubmit={(value) => void change.tag(value, [node.id], true).then(() => setName(""))} />
      </Group>
      {change.error && <Text size="xs" c="red">{change.error.message}</Text>}
    </Stack>
  );
}
