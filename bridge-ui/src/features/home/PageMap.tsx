/** The map of the page showing: a floating button at the page's bottom right
 * corner projects Home's graph, small (`GraphMap`), about that page's dot; a
 * page that is no dot (hosts, a comparison) is shown about the last one that
 * is. A click on a dot opens its page and the map goes there with it. The
 * graph is read only once the map is opened; closed, by the button or Escape,
 * it forgets what the reader did to it but where its dots are. Its large view
 * has the search and every filter. */

import { ActionIcon, Modal, Tooltip } from "@mantine/core";
import { IconArrowsMaximize, IconMap2 } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useDomain } from "../../api/hooks";
import { type Graph, GraphMap, type GraphNode, NetworkGraph, type Places, useHiddenStates } from "../../ui/graphs";
import { Loading } from "../../ui/Loading";
import { HOME_SETTINGS, LIVE_EVERY_MS } from "./HomePage";
import { HomeSidePanel } from "./HomeSidePanel";
import { mapStyle } from "./homeGraphStyle";
import { type NodePage, pageOf } from "./pages";
import "./PageMap.css";

/** What has Escape for itself: what is written in, what is opened over the page, and a tool window. */
const ITS_OWN_ESCAPE = "input, textarea, select, [contenteditable], [role=dialog], [role=menu], [role=listbox], [data-tool-window]";

export interface PageMapProps {
  /** The dots (or rings) of the page showing and of those before it in its tab, the nearest first. */
  at: string[];
  /** The dots of its tab's pages. */
  visited: string[];
  /** Opens a page, `apart`: in a tab of its own. */
  onOpen: (page: NodePage, apart: boolean) => void;
}

export function PageMap({ at, visited, onOpen }: PageMapProps) {
  const [open, setOpen] = useState(false);
  const places = useRef<Places | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if ((event.target as Element | null)?.closest?.(ITS_OWN_ESCAPE) || document.querySelector("[aria-modal=true]")) return;
      // Once everything in the page has heard it, and may have used it.
      setTimeout(() => { if (!event.defaultPrevented) setOpen(false); });
    };
    // Before everything in the page: an open tooltip keeps the key to itself.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  return (
    <>
      {open && <div className="page-map-beam" aria-hidden />}
      {open && <section className="page-map" aria-label="Map"><Projection at={at} visited={visited} places={places} onOpen={onOpen} /></section>}
      <Tooltip label="Where this page is: the map" position="left" disabled={open}>
        <ActionIcon className="page-map-button" size={40} radius="xl" variant={open ? "filled" : "default"} aria-label="Map" aria-expanded={open}
          onClick={() => setOpen(!open)}>
          <IconMap2 size={20} />
        </ActionIcon>
      </Tooltip>
    </>
  );
}

function Projection({ at, visited, places, onOpen }: PageMapProps & { places: React.RefObject<Places | null> }) {
  const graph = useDomain("/api/v1/graphs/file-and-launch", {}, { refetchInterval: LIVE_EVERY_MS });
  return <Loading query={graph}>{(data) => <Mapped graph={data} at={at} visited={visited} places={places} onOpen={onOpen} />}</Loading>;
}

function Mapped({ graph, at, visited, places, onOpen }: PageMapProps & { graph: Graph; places: React.RefObject<Places | null> }) {
  const style = useMemo(() => mapStyle(graph), [graph]);
  const [large, setLarge] = useState(false);
  // It hides what Home hides (Home's View, or the large view's: one choice).
  const [hiddenStates] = useHiddenStates(HOME_SETTINGS, style);
  /** What is on the map: its dots, and the rings round them. */
  const there = useMemo(() => new Set(graph.nodes.flatMap((node) =>
    [node.id, ...(style.groupings?.campaign?.(node) ?? []).map((ring) => ring.key)])), [graph, style]);
  const here = at.find((id) => there.has(id)) ?? null;
  const open = (node: GraphNode, apart = false) => {
    const page = pageOf(node);
    if (page) onOpen(page, apart);
  };
  // A page opened from the large view is seen: it closes.
  useEffect(() => setLarge(false), [here]);
  return (
    <>
      <GraphMap graph={graph} style={style} label="Where this page is" here={here} visited={visited} places={places} onOpen={open} hiddenStates={hiddenStates}
        actions={(
          <Tooltip label="Larger, with the search and every filter">
            <ActionIcon size="sm" variant="subtle" c="gray.3" aria-label="Larger map" onClick={() => setLarge(true)}><IconArrowsMaximize size={15} /></ActionIcon>
          </Tooltip>
        )} />
      <Modal opened={large} onClose={() => setLarge(false)} title="Map" size="90%">
        {large && (
          <NetworkGraph graph={graph} style={style} label="The map" settingsName="map" hideAs={HOME_SETTINGS} height="65vh" here={here} visited={visited}
            onOpen={(node) => open(node)} panel={(node, actions) => <HomeSidePanel graph={graph} node={node} actions={actions} />} />
        )}
      </Modal>
    </>
  );
}
