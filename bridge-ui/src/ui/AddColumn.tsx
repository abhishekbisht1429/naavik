/** What a drawing may show too, as one button with a list: a column a tree may be split by, an axis hidden. The
 * likeliest are listed; the rest (`others`) under "More", searched by name. The
 * button is there while there is nothing to add (it then says so), so it is always in the same place. */

import { ActionIcon, Menu, TextInput } from "@mantine/core";
import { IconColumnInsertRight } from "@tabler/icons-react";
import { type CSSProperties, useState } from "react";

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
  /** What else may be added, listed (and searched) once "More" is chosen. */
  others?: readonly ColumnOffer[];
  /** What the button says when pointed at (left out: its label). */
  title?: string;
}

const OTHERS_HEIGHT = 260;

export function AddColumn({ offers, onAdd, label, heading, none, style, onOpen, more, others = [], title = label }: AddColumnProps) {
  const nothing = offers.length === 0 && others.length === 0 && more === undefined;
  const [all, setAll] = useState(false);
  const [sought, setSought] = useState("");
  const words = sought.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all ? others.filter((offer) => words.every((word) => `${offer.name} ${offer.key}`.toLowerCase().includes(word))) : [];
  const item = (offer: ColumnOffer) => (
    <Menu.Item key={offer.key} aria-label={offer.label} title={offer.key} onClick={() => onAdd(offer.key)}
      rightSection={offer.note ? <span style={{ fontSize: 11, opacity: 0.6 }}>{offer.note}</span> : undefined}>
      {offer.name}
    </Menu.Item>
  );
  return (
    <div style={style ? { position: "absolute", ...style } : undefined}>
      <Menu position="bottom-start" withinPortal onOpen={onOpen} onClose={() => { setAll(false); setSought(""); }}>
        <Menu.Target>
          <ActionIcon size="sm" variant="default" aria-label={label} disabled={nothing} title={nothing ? none : title}>
            <IconColumnInsertRight size={14} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>{heading}</Menu.Label>
          {offers.map(item)}
          {others.length > 0 && !all && (
            <Menu.Item closeMenuOnClick={false} onClick={() => setAll(true)}
              rightSection={<span style={{ fontSize: 11, opacity: 0.6 }}>{others.length}</span>}>More…</Menu.Item>
          )}
          {all && (
            <>
              <Menu.Divider />
              <TextInput size="xs" m={4} data-autofocus autoFocus aria-label="Find a setting" placeholder="Find a setting" value={sought}
                onChange={(event) => setSought(event.currentTarget.value)} />
              <div style={{ maxHeight: OTHERS_HEIGHT, overflowY: "auto" }}>
                {found.map(item)}
                {found.length === 0 && <Menu.Label>no setting of that name</Menu.Label>}
              </div>
            </>
          )}
          {more ? <Menu.Label aria-label="More columns">{more}</Menu.Label> : null}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}
