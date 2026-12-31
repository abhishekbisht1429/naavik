/** What a tree's column offers under its heading: the runs compared by it (a side per value of it), its place among
 * the columns, and to be taken out. The same on every tree with columns (a launch's runs, a mission's configurations). */

import { Menu } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { HeadingMenu, under } from "../../ui/tree/HeadingMenu";
import { comparisonOf } from "../comparisons/search";

export interface ColumnSide { name: string; targets: string[] }

export interface OpenColumn { level: string; left: number; top: number }

/** The column whose menu is open: opened under its heading in `holder` (null: none is). */
export function useColumnMenu(holder: () => HTMLElement | null) {
  const [open, setOpen] = useState<OpenColumn | null>(null);
  return {
    open, close: () => setOpen(null),
    show: (level: string) => {
      const box = holder();
      const heading = [...(box?.querySelectorAll("[data-level]") ?? [])].find((each) => each.getAttribute("data-level") === level) ?? null;
      setOpen({ level, ...under(box, heading) });
    },
  };
}

export function ColumnMenu({ open, name, levels, sides, onMove, onHide, onClose }: {
  open: OpenColumn | null;
  /** The column's name. */
  name: string;
  /** Every column's level, in their order. */
  levels: readonly string[];
  /** The runs of each value of it (null: comparing is not offered here, as in a dialog it would leave). */
  sides: readonly ColumnSide[] | null;
  onMove: (level: string, to: number) => void;
  onHide: (level: string) => void;
  onClose: () => void;
}) {
  const place = open === null ? -1 : levels.indexOf(open.level);
  const shown = place < 0 ? null : open;
  return (
    <HeadingMenu at={shown} label={shown ? name : ""} onClose={onClose}>
      {shown && (
        <>
          {sides && (sides.length > 1
            ? <Menu.Item renderRoot={(props) => <Link {...props} {...comparisonOf(sides)} />} title={`A side per value of ${name}: the runs with each, compared`}>{`Compare by ${name}`}</Menu.Item>
            : <Menu.Item disabled title={`Runs of one value of ${name} only: nothing to compare`}>{`Compare by ${name}`}</Menu.Item>)}
          <Menu.Item disabled={place === 0} onClick={() => onMove(shown.level, place - 1)}>Move left</Menu.Item>
          <Menu.Item disabled={place === levels.length - 1} onClick={() => onMove(shown.level, place + 1)}>Move right</Menu.Item>
          <Menu.Item onClick={() => onHide(shown.level)}>Hide column</Menu.Item>
        </>
      )}
    </HeadingMenu>
  );
}
