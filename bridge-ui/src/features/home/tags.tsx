/** The checkout's tags on Home (`/tags`): the tags lit, each in a colour of its own (at most as many as there are tag
 * colours), lighting what each selects (`/tags/members`) with a glow in its colour and dimming the rest, and a dot's
 * tags in its side panel, added and taken off there. The tags are read once and shared; a change reads them again. */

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
  return useDomain(LIST, {}, { staleTime: 30_000 }).data?.items ?? NO_TAGS;
}
const NO_TAGS: Tag[] = [];

/** The colours a tag may have, the glows of the tags lit, in the order new tags take them (none while read). */
export function useTagPalette(): string[] {
  const palette = useDomain(LIST, {}, { staleTime: 30_000 }).data?.palette;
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

/** A pill per tag (how many it is on; lit: in its glow's colour): a click lights what it selects, in a colour of its
 * own (`lightTag`), and dims the rest; nothing when the checkout has no tags. */
export function TagPills({ tags, lit, palette, onChange }: { tags: Tag[]; lit: readonly LitTag[]; palette: readonly string[];
  onChange: (lit: LitTag[]) => void }) {
  if (tags.length === 0) return null;
  const litAs = new Map(lit.map((each) => [each.name, each.colour]));
  const full = lit.length >= palette.length;
  const toggle = (name: string) => {
    const tag = tags.find((each) => each.name === name);
    const next = litAs.has(name) ? lit.filter((each) => each.name !== name) : tag ? lightTag(lit, tag, palette) : null;
    if (next) onChange(next);
  };
  return (
    <Pills label="Tags" small onToggle={toggle}
      pills={tags.map((tag) => ({ name: tag.name, colour: litAs.get(tag.name) ?? tag.colour, count: tag.members.length,
        on: litAs.has(tag.name), faded: lit.length > 0 && !litAs.has(tag.name),
        hint: litAs.has(tag.name) ? `Stop lighting ${tag.name}` : full ? `${palette.length} tags are lit: turn one off to light ${tag.name}`
          : `Light what ${tag.name} selects, dim the rest` }))} />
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
