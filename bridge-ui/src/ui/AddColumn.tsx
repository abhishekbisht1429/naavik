/** What a drawing may show too, as one button with a list: a column a tree may be split by, an axis hidden. The
 * likeliest are listed; the rest (`others`) under "More", searched by name. The
 * button is there while there is nothing to add (it then says so), so it is always in the same place. */

import { ActionIcon, Button, Menu, TextInput } from "@mantine/core";
import { IconColumnInsertRight } from "@tabler/icons-react";
import { type CSSProperties, Fragment, useEffect, useRef, useState } from "react";

import { keepsEscape } from "./keepsEscape";

export interface ColumnOffer {
  key: string;
  name: string;
  /** What choosing it is called (to a screen reader, and to find it by). */
  label: string;
  /** What is said after its name: why it is not shown. */
  note?: string;
  /** What heads it in the list, with the others of the same (left out: under the list's own heading). */
  group?: string;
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
  /** The button says its label (left out: its picture alone, where it stands over a drawing). */
  worded?: boolean;
}

export function AddColumn({ offers, onAdd, label, heading, none, style, onOpen, more, others = [], title = label, worded = false }: AddColumnProps) {
  const nothing = offers.length === 0 && others.length === 0 && more === undefined;
  const [all, setAll] = useState(false);
  const [sought, setSought] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLDivElement>(null);
  // "More" chosen: the list is scrolled to the search, what it finds in sight under it.
  useEffect(() => {
    if (all && list.current && search.current) list.current.scrollTop += search.current.getBoundingClientRect().top - list.current.getBoundingClientRect().top;
  }, [all]);
  const words = sought.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all ? others.filter((offer) => words.every((word) => `${offer.name} ${offer.key}`.toLowerCase().includes(word))) : [];
  const item = (offer: ColumnOffer) => (
    <Menu.Item key={offer.key} aria-label={offer.label} title={offer.key} onClick={() => onAdd(offer.key)}
      rightSection={offer.note ? <span style={{ fontSize: 11, opacity: 0.6 }}>{offer.note}</span> : undefined}>
      {offer.name}
    </Menu.Item>
  );
  /** The columns of the list's own heading, then each group's under its own. */
  const grouped = (among: readonly ColumnOffer[]) => [undefined, ...new Set(among.flatMap((offer) => offer.group ?? []))].map((group) => (
    <Fragment key={group ?? ""}>
      {group !== undefined && <Menu.Label>{group}</Menu.Label>}
      {among.filter((offer) => offer.group === group).map(item)}
    </Fragment>
  ));
  return (
    <div style={style ? { position: "absolute", ...style } : undefined}>
      <Menu position="bottom-start" withinPortal onOpen={onOpen} onClose={() => { setAll(false); setSought(""); }}>
        <Menu.Target>
          {worded
            ? <Button size="compact-xs" variant="default" disabled={nothing} title={nothing ? none : title} leftSection={<IconColumnInsertRight size={14} />}>{label}</Button>
            : (
              <ActionIcon size="sm" variant="default" aria-label={label} disabled={nothing} title={nothing ? none : title}>
                <IconColumnInsertRight size={14} />
              </ActionIcon>
            )}
        </Menu.Target>
        <Menu.Dropdown ref={list} {...keepsEscape}>
          <Menu.Label>{heading}</Menu.Label>
          {grouped(offers)}
          {others.length > 0 && !all && (
            <Menu.Item closeMenuOnClick={false} onClick={() => setAll(true)}
              rightSection={<span style={{ fontSize: 11, opacity: 0.6 }}>{others.length}</span>}>More…</Menu.Item>
          )}
          {all && (
            <>
              <Menu.Divider />
              {/* In sight while what it finds scrolls under it. */}
              <div ref={search} style={{ position: "sticky", top: 0, zIndex: 1, padding: 4, background: "inherit" }}>
                <TextInput size="xs" data-autofocus autoFocus aria-label="Find a setting" placeholder="Find a setting" value={sought}
                  onChange={(event) => setSought(event.currentTarget.value)} />
              </div>
              {grouped(found)}
              {found.length === 0 && <Menu.Label>no setting of that name</Menu.Label>}
            </>
          )}
          {more ? <Menu.Label aria-label="More columns">{more}</Menu.Label> : null}
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}
