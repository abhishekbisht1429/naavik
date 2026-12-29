/** The checkout's tags on Home (`/tags`): the tags lit, each in a colour of its own (at most as many as there are tag
 * colours), lighting what each selects (`/tags/members`) with a glow in its colour and dimming the rest (lit from the
 * Tags window, `TagsPanel`), and a dot's tags in its side panel, added and taken off there. The tags are read once
 * and shared; a change reads them again. */

import { Autocomplete, Badge, CloseButton, Group, Stack, Text } from "@mantine/core";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { get, useBridge, useDomain, useDomainChange } from "../../api/hooks";
import type { Model } from "../../api/models";
import type { Graph, GraphNode } from "../../ui/graphs";
import { experimentData } from "./homeGraphStyle";
import { launchNodeId } from "./pages";

export type Tag = Model<"TagView">;

const LIST = "/api/v1/tags";
const MEMBERS = "/api/v1/tags/members";
/** What a tag may be put on: a file, a launch, an experiment of the graph. */
const TAGGABLE = new Set(["file", "launch", "experiment"]);

/** The checkout's tags (`/tags`): every tag in the order made, what undo and redo would do, the tag colours. */
export function useTagList() {
  return useDomain(LIST, {}, { staleTime: 30_000 });
}

/** Every tag of the checkout, in the order made (none while they are read). */
export function useTags(): Tag[] {
  return useTagList().data?.items ?? NO_TAGS;
}
const NO_TAGS: Tag[] = [];

/** The colours a tag may have, the glows of the tags lit, in the order new tags take them (none while read). */
export function useTagPalette(): string[] {
  const palette = useTagList().data?.palette;
  return useMemo(() => palette?.map((each) => each.colour) ?? [], [palette]);
}

/** A tag lit, in the colour of its glow, taken when it was lit and kept while it is. */
export interface LitTag {
  name: string;
  colour: string;
}

/** `lit` with `tag` lit too, last: in its own colour when no lit tag has it, else in the first of `palette` none has,
 * so turning one off never recolours another; null when every colour is taken. */
export function lightTag(lit: readonly LitTag[], tag: Pick<Tag, "name" | "colour">, palette: readonly string[]): LitTag[] | null {
  if (lit.some((each) => each.name === tag.name)) return [...lit];
  const taken = new Set(lit.map((each) => each.colour));
  const colour = palette.includes(tag.colour) && !taken.has(tag.colour) ? tag.colour : palette.find((each) => !taken.has(each));
  return colour === undefined ? null : [...lit, { name: tag.name, colour }];
}

/** Each node's tags, by its id, in the tags' order. */
export function tagsByNode(tags: Tag[]): Map<string, Tag[]> {
  const found = new Map<string, Tag[]>();
  for (const tag of tags) for (const node of tag.members) found.set(node, [...(found.get(node) ?? []), tag]);
  return found;
}

/** What the tags `lit` light together (`GraphReading.spotlight`): what each selects (`/tags/members`), with the
 * colours of the lit tags it is in, in the order lit, and the launch of each experiment among them (where it is), with
 * none of its own; null while none is lit. While a tag just lit is read, what was lit stays (none at first), so the
 * graph does not light up all over in between. */
export function useSpotlight(graph: Graph, lit: readonly LitTag[]): ReadonlyMap<string, readonly string[]> | null {
  const { client } = useBridge();
  const selections = useQueries({
    queries: lit.map(({ name }) => ({ queryKey: [MEMBERS, { params: { query: { name } } }],
      queryFn: () => get(client, MEMBERS, { params: { query: { name } } }) })),
  });
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const ready = selections.every((selection) => selection.data);
  const key = ready ? JSON.stringify(lit.map((tag, at) => [tag.colour, selections[at]!.data!.items.map((item) => item.node)])) : null;
  const last = useRef<ReadonlyMap<string, readonly string[]> | null>(null);
  const spotlight = useMemo(() => {
    if (lit.length === 0) return null;
    if (key === null) return last.current;
    const glows = new Map<string, string[]>();
    for (const [colour, nodes] of JSON.parse(key) as [string, string[]][]) {
      for (const id of nodes) glows.set(id, [...(glows.get(id) ?? []), colour]);
    }
    for (const id of [...glows.keys()]) {
      const node = byId.get(id);
      const experiment = node ? experimentData(node) : null;
      const launch = experiment ? launchNodeId(experiment.launch) : null;
      if (launch !== null && !glows.has(launch)) glows.set(launch, []);
    }
    return glows;
  }, [key, byId, lit.length]);
  last.current = spotlight;
  return spotlight;
}

/** The tags' routes that change them, each answering the tags after it. */
type TagChangePath = "/api/v1/tags" | "/api/v1/tags/members" | "/api/v1/tags/edit" | "/api/v1/tags/delete" | "/api/v1/tags/undo"
  | "/api/v1/tags/redo";

/** A change to the tags by `path`; the tags and what each selects are read again after it. */
export function useTagsChange<P extends TagChangePath>(path: P) {
  const queries = useQueryClient();
  const change = useDomainChange(path);
  return {
    ...change,
    run: (...given: Parameters<typeof change.mutateAsync>) => change.mutateAsync(...given).then((answer) => {
      void queries.invalidateQueries({ predicate: (query) => query.queryKey[0] === LIST || query.queryKey[0] === MEMBERS });
      return answer;
    }),
  };
}

/** Put a tag on nodes or take it off (made when there is none). */
export function useTagChange() {
  const change = useTagsChange(MEMBERS);
  return { ...change, tag: (name: string, nodes: string[], present: boolean) => change.run({ name, nodes, present }) };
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
