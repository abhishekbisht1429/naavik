/** A strip of tabs, as the control room's page tabs draw them: each its title, the one shown underlined in the
 * highlight colour; closed by its ×, or the middle button; right-click opens what `menu` gives for it.
 * `actions` go after the last tab (a "+", say). It only draws: what the tabs are and what selecting,
 * closing or anything else does is its caller's. `SlideIn` shows a tab's content sliding in from the
 * side of the tab chosen. */

import { ActionIcon, Box, Group, Menu, Text, UnstyledButton } from "@mantine/core";
import { type MouseEvent as ReactMouseEvent, type ReactNode, useRef, useState } from "react";

import "./TabStrip.css";

export interface StripTab {
  id: string;
  /** Its name: the tab's text, and what its × and actions are named by. */
  title: string;
  /** Said after the title (a mark of unsaved changes, say). */
  mark?: ReactNode;
  /** Drawn in place of the title (an input renaming it, say). */
  editor?: ReactNode;
  /** Small actions between the title and the × (a duplicate icon, say). */
  extra?: ReactNode;
  /** Whether its × is shown (when the strip closes tabs at all). */
  closable?: boolean;
}

export function TabStrip({ tabs, active, label, onSelect, onClose, onTitleDoubleClick, menu, actions, maxTitleWidth = 240 }: {
  tabs: StripTab[];
  /** The tab shown. */
  active: string;
  /** The strip's accessible name. */
  label: string;
  onSelect: (id: string) => void;
  /** Closes a tab: its × and the middle button. Left out: tabs are not closed here. */
  onClose?: (id: string) => void;
  onTitleDoubleClick?: (id: string) => void;
  /** A tab's right-click menu: its items. */
  menu?: (id: string) => ReactNode;
  actions?: ReactNode;
  maxTitleWidth?: number;
}) {
  const [menuOf, setMenuOf] = useState<string | null>(null);
  const onAux = (tab: StripTab) => (event: ReactMouseEvent) => {
    if (event.button !== 1 || !onClose || tab.closable === false) return;
    event.preventDefault();
    onClose(tab.id);
  };
  return (
    <Group role="tablist" aria-label={label} gap={0} wrap="nowrap" className="tab-strip">
      {tabs.map((tab) => {
        const selected = tab.id === active;
        const drawn = (
          <Group gap={2} wrap="nowrap" pl="sm" pr={4} py={4} className="tab-strip-tab" data-selected={selected || undefined}
            onAuxClick={onAux(tab)}
            onContextMenu={menu ? (event) => { event.preventDefault(); setMenuOf(tab.id); } : undefined}>
            {tab.editor ?? (
              <UnstyledButton role="tab" aria-selected={selected} onClick={() => onSelect(tab.id)}
                onDoubleClick={onTitleDoubleClick ? () => onTitleDoubleClick(tab.id) : undefined}>
                <Text size="sm" truncate maw={maxTitleWidth} fw={selected ? 600 : 400}>{tab.title}</Text>
              </UnstyledButton>
            )}
            {tab.mark}
            {tab.extra}
            {onClose && tab.closable !== false && (
              <ActionIcon size="xs" variant="subtle" color="gray" aria-label={`Close ${tab.title}`} onClick={() => onClose(tab.id)}>×</ActionIcon>
            )}
          </Group>
        );
        if (!menu) return <Box key={tab.id} style={{ flexShrink: 0 }}>{drawn}</Box>;
        return (
          // Opened by a right click only: a plain click, which selects the tab, must not.
          <Menu key={tab.id} opened={menuOf === tab.id} onChange={(open) => !open && setMenuOf(null)} position="bottom-start">
            <Menu.Target>{drawn}</Menu.Target>
            <Menu.Dropdown>{menu(tab.id)}</Menu.Dropdown>
          </Menu>
        );
      })}
      {actions && <Group gap={4} wrap="nowrap" px={6} className="tab-strip-actions">{actions}</Group>}
    </Group>
  );
}

/** Which way a newly chosen tab's content comes in: from the right when it is after the one shown before,
 * from the left when before it; none the first time. */
export function useSlideFrom(order: string[], shown: string): "left" | "right" | null {
  const last = useRef<{ shown: string; from: "left" | "right" | null }>({ shown, from: null });
  if (last.current.shown !== shown) {
    const before = order.indexOf(last.current.shown);
    last.current = { shown, from: before < 0 ? null : order.indexOf(shown) > before ? "right" : "left" };
  }
  return last.current.from;
}

/** A tab's content, sliding in from `from` as it is shown (none where reduced motion is asked). Keyed by
 * the tab by its caller, so each tab chosen slides in anew. */
export function SlideIn({ from, children }: { from: "left" | "right" | null; children: ReactNode }) {
  return <div className="tab-slide-in" data-from={from ?? undefined}>{children}</div>;
}
