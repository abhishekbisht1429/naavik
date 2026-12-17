/** A local graph: Home's graph around one file or launch (its node id in the
 * file-and-launch graph), a step at first, further on asking, its launches
 * shown; selecting a dot opens Home's side panel, double-clicking its page.
 * Inline, or behind a button in a page's header (`LocalGraphButton`). */

import { ActionIcon, Modal, Text, Tooltip } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { useDomain } from "../../api/hooks";
import { ActionGlyph } from "../../ui/actionIcons";
import { type Graph, type GraphNode, NetworkGraph } from "../../ui/graphs";
import { Loading } from "../../ui/Loading";
import { HomeSidePanel } from "./HomeSidePanel";
import { LIVE_EVERY_MS } from "./HomePage";
import { localGraphStyle } from "./homeGraphStyle";
import { pageOf } from "./pages";

export function LocalGraph({ around, label, height = 360 }: { around: string; label: string; height?: number | string }) {
  const graph = useDomain("/api/v1/graphs/file-and-launch", {}, { refetchInterval: LIVE_EVERY_MS });
  return <Loading query={graph}>{(data) => <Around graph={data} around={around} label={label} height={height} />}</Loading>;
}

function Around({ graph, around, label, height }: { graph: Graph; around: string; label: string; height: number | string }) {
  const style = useMemo(() => localGraphStyle(graph), [graph]);
  const navigate = useNavigate();
  const open = (node: GraphNode) => {
    const page = pageOf(node);
    if (page) void navigate(page);
  };
  if (!graph.nodes.some((node) => node.id === around)) {
    return <Text size="sm" c="dimmed">It is not in this repository's graph of files and launches.</Text>;
  }
  return (
    <NetworkGraph graph={graph} style={style} label={label} settingsName="around" height={height} around={[around]} onOpen={open}
      panel={(node, actions) => <HomeSidePanel graph={graph} node={node} actions={actions} />} />
  );
}

/** The header button opening the local graph around `around` (named `name` in its title). */
export function LocalGraphButton({ around, name }: { around: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="Graph around it">
        <ActionIcon size="sm" variant="subtle" aria-label="Graph around it" onClick={() => setOpen(true)}>
          <ActionGlyph action="graph" size={16} />
        </ActionIcon>
      </Tooltip>
      <Modal opened={open} onClose={() => setOpen(false)} title={`Around ${name}`} size="90%">
        {open && <LocalGraph around={around} label={`Around ${name}`} height="65vh" />}
      </Modal>
    </>
  );
}
