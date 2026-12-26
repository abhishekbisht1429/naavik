/** What a column's heading offers when it is clicked (or Enter on it): a list under the heading, over the drawing.
 * The heading is drawn in the tree's `<svg>`; the list hangs from a point of the box that holds the drawing (which
 * is `position: relative`), where the heading is now. */

import { Menu } from "@mantine/core";
import type { ReactNode } from "react";

/** Where `element` (a heading in the drawing) is in `holder`, for its list to hang under it. */
export function under(holder: HTMLElement | null, element: Element | null): { left: number; top: number } {
  if (!holder || !element) return { left: 0, top: 0 };
  const [frame, box] = [holder.getBoundingClientRect(), element.getBoundingClientRect()];
  return { left: box.left - frame.left, top: box.bottom - frame.top };
}

export function HeadingMenu({ at, label, onClose, children }: {
  /** Where it hangs from in the drawing's holder (null: closed). */
  at: { left: number; top: number } | null;
  /** What heads the list: the column's name. */
  label: string;
  onClose: () => void;
  /** Its `Menu.Item`s. */
  children: ReactNode;
}) {
  return (
    <Menu opened={at !== null} onChange={(opened) => { if (!opened) onClose(); }} position="bottom-start" withinPortal>
      <Menu.Target>
        <div aria-hidden="true" style={{ position: "absolute", left: at?.left ?? 0, top: at?.top ?? 0, width: 1, height: 1, pointerEvents: "none" }} />
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{label}</Menu.Label>
        {children}
      </Menu.Dropdown>
    </Menu>
  );
}
