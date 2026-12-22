/** A trail (`trail.ts`) as a line: its pages in order, the one showing in
 * bold, those after it dimmed. Pages that do not fit fold into a "…" menu
 * each stretch of them; the one showing, the one before it and the first are
 * the last to fold. It only draws: where a page is gone to is its caller's.
 * Each is a link, so with Cmd or Ctrl held it opens in a tab of its own. */

import { Anchor, Box, Group, Menu, Text, UnstyledButton } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { IconChevronRight } from "@tabler/icons-react";
import { Fragment } from "react";

import { opensHere } from "./links";
import "./TrailLine.css";

export interface TrailPage {
  href: string;
  /** What it is called, short. */
  name: string;
  /** The same in full, on hover. */
  title: string;
}

/** The most a name takes, and about what a letter, a page's arrow and the menu take, in pixels. */
const NAME = 220;
const LETTER = 7;
const ARROW = 24;
const MENU = 24;

/** Which of the pages `names` are shown in `width` pixels, the one showing at `at` (0 wide: not measured, all). */
export function shownIn(names: string[], at: number, width: number): boolean[] {
  const size = (index: number) => Math.min(NAME, names[index]!.length * LETTER) + ARROW;
  if (width === 0 || names.reduce((sum, _, index) => sum + size(index), 0) <= width) return names.map(() => true);
  const shown = names.map(() => false);
  let left = width - 2 * (MENU + ARROW);
  // The one showing always; then the one before it, the first, and the others by how near they are, before first.
  const order = [at, at - 1, 0, ...names.map((_, index) => index).sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b)];
  for (const index of order) {
    if (index < 0 || shown[index]) continue;
    if (size(index) > left && index !== at) break;
    shown[index] = true;
    left -= size(index);
  }
  return shown;
}

/** `scrolled`: the page under it is scrolled down (a shadow along its edge says so). */
export function TrailLine({ pages, at, scrolled = false, onGo }: { pages: TrailPage[]; at: number; scrolled?: boolean; onGo: (href: string) => void }) {
  const { ref, width } = useElementSize();
  const shown = shownIn(pages.map((page) => page.name), at, width);
  // The pages shown, and each stretch of those folded.
  const parts: (TrailPage & { index: number } | { folded: TrailPage[]; index: number })[] = [];
  pages.forEach((page, index) => {
    const last = parts.at(-1);
    if (shown[index]) parts.push({ ...page, index });
    else if (last && "folded" in last) last.folded.push(page);
    else parts.push({ folded: [page], index });
  });
  return (
    <Box component="nav" aria-label="Trail" px="md" py={4} className="trail-line" data-scrolled={scrolled || undefined}>
      <Group ref={ref} gap={4} wrap="nowrap" style={{ overflow: "hidden" }}>
        {parts.map((part, place) => (
          <Fragment key={part.index}>
            {place > 0 && <IconChevronRight size={12} aria-hidden style={{ flexShrink: 0, opacity: 0.6 }} />}
            {"folded" in part
              ? (
                <Menu position="bottom-start">
                  <Menu.Target>
                    <UnstyledButton aria-label={`${part.folded.length} more page${part.folded.length === 1 ? "" : "s"}`}><Text size="xs" px={4}>…</Text></UnstyledButton>
                  </Menu.Target>
                  <Menu.Dropdown>
                    {part.folded.map((page) => (
                      <Menu.Item key={page.href} component="a" href={page.href} title={page.title} {...opensHere(() => onGo(page.href))}>{page.name}</Menu.Item>
                    ))}
                  </Menu.Dropdown>
                </Menu>
              )
              : part.index === at
                ? <Text size="xs" fw={700} truncate maw={NAME} title={part.title} aria-current="page">{part.name}</Text>
                : (
                  <Anchor href={part.href} size="xs" c="dimmed" truncate maw={NAME} title={part.title} data-later={part.index > at || undefined}
                    style={part.index > at ? { opacity: 0.55 } : undefined} {...opensHere(() => onGo(part.href))}>
                    {part.name}
                  </Anchor>
                )}
          </Fragment>
        ))}
      </Group>
    </Box>
  );
}
