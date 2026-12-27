/** What a drawing may show too, as one button with a list: a column a tree may be split by, an axis hidden. The
 * button is there while there is nothing to add (it then says so), so it is always in the same place. */

import { ActionIcon, Menu } from "@mantine/core";
import { IconColumnInsertRight } from "@tabler/icons-react";
import type { CSSProperties } from "react";

export interface ColumnOffer {
  key: string;
  name: string;
  /** What choosing it is called (to a screen reader, and to find it by). */
  label: string;
  /** What is said after its name: why it is not shown. */
  note?: string;
}

export interface AddColumnProps {
  offers: readonly ColumnOffer[];
  onAdd: (key: string) => void;
  /** What the button is called, what its list is headed, and what it says with nothing to add. */
  label: string;
  heading: string;
  none: string;
  /** Where it is over the drawing. */
  style?: CSSProperties;
  /** Its list was opened (more may be asked for then). */
  onOpen?: () => void;
  /** Said last in its list: more is being read, or could not be. With it, the button is there with nothing to add. */
  more?: string;
}

export function AddColumn({ offers, onAdd, label, heading, none, style, onOpen, more }: AddColumnProps) {
  const nothing = offers.length === 0 && more === undefined;
  return (
    <div style={{ position: "absolute", ...style }}>
      <Menu position="bottom-start" withinPortal onOpen={onOpen}>
        <Menu.Target>
          <ActionIcon size="sm" variant="default" aria-label={label} disabled={nothing} title={nothing ? none : label}>
            <IconColumnInsertRight size={14} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>{heading}</Menu.Label>
          {offers.map((offer) => (
            <Menu.Item key={offer.key} aria-label={offer.label} onClick={() => onAdd(offer.key)}
              rightSection={offer.note ? <span style={{ fontSize: 11, opacity: 0.6 }}>{offer.note}</span> : undefined}>
              {offer.name}
            </Menu.Item>
          ))}
          {more ? <Menu.Label aria-label="More columns">{more}</Menu.Label> : null}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}
