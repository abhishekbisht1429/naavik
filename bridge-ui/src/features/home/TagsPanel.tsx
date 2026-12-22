/** Home's Tags panel, opened from the Tags button among its graph's controls (`TagsMenu`): a row per tag (how many it is on, its description) that lights what the tag selects, in a colour
 * of its own (`lightTag`), or turns it off; hovering over a row shows only what that tag selects. Each tag renamed,
 * described, given another colour or deleted from its menu; a new tag made by name; each change undone and redone. */

import { ActionIcon, Box, Button, ColorSwatch, Group, Menu, Popover, Stack, Text, TextInput, Tooltip, UnstyledButton, VisuallyHidden } from "@mantine/core";
import { IconArrowBackUp, IconArrowForwardUp, IconDots, IconTags } from "@tabler/icons-react";
import { useState } from "react";

import { lightTag, type LitTag, type Tag, useTagList, useTagsChange } from "./tags";

export interface TagsPanelProps {
  /** The tags lit, in the order lit, each in its glow's colour. */
  lit: readonly LitTag[];
  onLit: (lit: LitTag[]) => void;
  /** The tag whose row the pointer is over (null: none): only what it selects is shown lit. */
  onIsolate: (name: string | null) => void;
}

/** The Tags button among the graph's controls, the lit tags' colours on it, opening the Tags panel below it (kept open
 * while the graph is looked at, as View is). */
export function TagsMenu({ lit, onLit, onIsolate }: TagsPanelProps) {
  return (
    <Popover position="bottom-end" width={280} shadow="md" hideDetached={false} onClose={() => onIsolate(null)}>
      <Popover.Target>
        <Button size="xs" variant="default" leftSection={<IconTags size={14} />}
          rightSection={lit.length > 0 ? (
            <Group gap={3} aria-hidden>
              {lit.map((each) => <Box key={each.name} component="span" w={7} h={7} style={{ borderRadius: 4, background: each.colour }} />)}
            </Group>
          ) : undefined}>
          Tags{lit.length > 0 && <>{" "}<VisuallyHidden component="span">({lit.length} lit)</VisuallyHidden></>}
        </Button>
      </Popover.Target>
      <Popover.Dropdown p={0}>
        <TagsPanel lit={lit} onLit={onLit} onIsolate={onIsolate} />
      </Popover.Dropdown>
    </Popover>
  );
}

export function TagsPanel({ lit, onLit, onIsolate }: TagsPanelProps) {
  const list = useTagList();
  const made = useTagsChange("/api/v1/tags");
  const undo = useTagsChange("/api/v1/tags/undo");
  const redo = useTagsChange("/api/v1/tags/redo");
  const [name, setName] = useState("");
  const tags = list.data?.items ?? [];
  const palette = list.data?.palette ?? [];
  const steps = list.data?.steps;
  const colours = palette.map((each) => each.colour);
  const litAs = new Map(lit.map((each) => [each.name, each.colour]));
  const full = lit.length >= colours.length;
  const make = () => {
    const given = name.trim();
    if (given) void made.run({ name: given }).then(() => setName(""));
  };
  const failed = made.error ?? undo.error ?? redo.error;
  return (
    <Stack gap="xs" p="xs">
      <Group justify="space-between" gap={4}>
        <Text size="xs" c="dimmed">{lit.length > 0 ? `${lit.length} of ${colours.length} lit` : `Light up to ${colours.length}`}</Text>
        <Group gap={2}>
          {lit.length > 0 && <Button size="compact-xs" variant="subtle" onClick={() => onLit([])}>None</Button>}
          <Tooltip label={steps?.undo ? `Undo: ${steps.undo}` : "Nothing to undo"}>
            <ActionIcon size="sm" variant="subtle" aria-label="Undo" disabled={!steps?.undo} onClick={() => void undo.run(undefined)}>
              <IconArrowBackUp size={14} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={steps?.redo ? `Redo: ${steps.redo}` : "Nothing to redo"}>
            <ActionIcon size="sm" variant="subtle" aria-label="Redo" disabled={!steps?.redo} onClick={() => void redo.run(undefined)}>
              <IconArrowForwardUp size={14} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>
      {list.data && tags.length === 0 && (
        <Text size="sm" c="dimmed">No tags yet: put one on a file, a launch or an experiment from its side panel, or make one here.</Text>
      )}
      {full && <Text size="xs" c="dimmed">{colours.length} tags are lit: turn one off to light another.</Text>}
      <Stack gap={2} role="list" aria-label="Tags" onMouseLeave={() => onIsolate(null)}>
        {tags.map((tag) => (
          <TagRow key={tag.name} tag={tag} litAs={litAs.get(tag.name) ?? null} palette={palette} onIsolate={onIsolate}
            onToggle={() => {
              const next = litAs.has(tag.name) ? lit.filter((each) => each.name !== tag.name) : lightTag(lit, tag, colours);
              if (next) onLit(next);
            }}
            onRenamed={(to) => onLit(lit.map((each) => (each.name === tag.name ? { ...each, name: to } : each)))}
            disabled={full && !litAs.has(tag.name)} />
        ))}
      </Stack>
      <TextInput size="xs" placeholder="New tag…" aria-label="A new tag's name" value={name} onChange={(event) => setName(event.currentTarget.value)}
        onKeyDown={(event) => event.key === "Enter" && make()} />
      {failed && <Text size="xs" c="red">{failed.message}</Text>}
    </Stack>
  );
}

/** A tag's row: a button lighting it (its swatch filled in its glow's colour while lit), and its menu. */
function TagRow({ tag, litAs, palette, disabled, onToggle, onIsolate, onRenamed }: { tag: Tag; litAs: string | null;
  palette: { name: string; colour: string }[]; disabled: boolean; onToggle: () => void; onIsolate: (name: string | null) => void;
  onRenamed: (to: string) => void }) {
  const edit = useTagsChange("/api/v1/tags/edit");
  const deleted = useTagsChange("/api/v1/tags/delete");
  const [editing, setEditing] = useState<"name" | "description" | null>(null);
  const [text, setText] = useState("");
  const begin = (field: "name" | "description") => {
    setEditing(field);
    setText(field === "name" ? tag.name : tag.description);
  };
  const save = () => {
    const given = text.trim();
    if (editing === "name" && (given === "" || given === tag.name)) setEditing(null);
    else if (editing === "name") void edit.run({ name: tag.name, rename_to: given }).then(() => { onRenamed(given); setEditing(null); });
    else void edit.run({ name: tag.name, description: given }).then(() => setEditing(null));
  };
  const on = litAs !== null;
  const failed = edit.error ?? deleted.error;
  return (
    <Stack gap={0} role="listitem" aria-label={tag.name} onMouseEnter={() => onIsolate(tag.name)}>
      <Group gap={4} wrap="nowrap">
        {editing ? (
          <TextInput size="xs" style={{ flex: 1 }} autoFocus value={text} aria-label={editing === "name" ? `Rename ${tag.name}` : `Describe ${tag.name}`}
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") save();
              if (event.key === "Escape") { event.preventDefault(); setEditing(null); }
            }} />
        ) : (
          <UnstyledButton style={{ flex: 1, minWidth: 0, opacity: disabled ? 0.5 : 1 }} aria-label={tag.name} aria-pressed={on} disabled={disabled}
            onClick={onToggle}
            title={on ? `Stop lighting ${tag.name}` : disabled ? "Turn a lit tag off first" : `Light what ${tag.name} selects, dim the rest`}>
            <Group gap={6} wrap="nowrap">
              <ColorSwatch size={10} color={litAs ?? tag.colour} withShadow={false}
                style={on ? { boxShadow: `0 0 6px 2px ${litAs}` } : { background: "transparent", border: `1.5px solid ${tag.colour}` }} />
              <Text size="sm" fw={on ? 600 : 400} truncate>{tag.name}</Text>
              <Text size="xs" c="dimmed">{tag.members.length}</Text>
            </Group>
          </UnstyledButton>
        )}
        {/* In the panel, not a portal: a choice in it is not a press outside the panel, which would close it. */}
        <Menu position="bottom-end" withinPortal={false}>
          <Menu.Target>
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label={`More for ${tag.name}`}><IconDots size={14} /></ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={() => begin("name")}>Rename</Menu.Item>
            <Menu.Item onClick={() => begin("description")}>Describe</Menu.Item>
            <Menu.Label>Colour</Menu.Label>
            {palette.map((each) => (
              <Menu.Item key={each.name} leftSection={<ColorSwatch size={10} color={each.colour} withShadow={false} />}
                disabled={each.colour === tag.colour} onClick={() => void edit.run({ name: tag.name, colour: each.name })}>
                {each.name}
              </Menu.Item>
            ))}
            <Menu.Divider />
            <Menu.Item color="red" onClick={() => void deleted.run({ name: tag.name })}>Delete</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
      {tag.description && !editing && <Text size="xs" c="dimmed" pl={16} truncate title={tag.description}>{tag.description}</Text>}
      {failed && <Text size="xs" c="red">{failed.message}</Text>}
    </Stack>
  );
}
