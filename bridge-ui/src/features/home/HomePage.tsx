/** Home: the repository at a glance. A line of counts (each a link to its
 * page), then the config files and the launches made from them as one
 * moving graph (`NetworkGraph`): files are dots, what one names is a line;
 * launches are shown on asking. Selecting a dot opens its side panel
 * (`HomeSidePanel`); double-clicking it opens its page. Compare turns
 * picking on: a click on a launch, an experiment or a config file picks it
 * into the comparison tray (`comparisons/picking`) in place of selecting it. */

import { Button, Group, Stack, Text, Title } from "@mantine/core";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { Loading } from "../../ui/Loading";
import { AnchorLink } from "../../ui/links";
import { type Graph, type GraphNode, NetworkGraph } from "../../ui/graphs";
import { homeGraphStyle, launchData } from "./homeGraphStyle";
import { useLiveGraph } from "./liveGraph";
import { useDomain } from "../../api/hooks";
import { HomeSidePanel } from "./HomeSidePanel";
import { missionRingId, type NodePage, pageOf } from "./pages";
import { useOpenInTab } from "../../ui/openInTab";
import { type LitTag, tagsByNode, useSpotlight, useTags } from "./tags";
import { TagsMenu } from "./TagsPanel";
import { PickTray } from "../comparisons/picking/PickTray";
import { usePicks } from "../comparisons/picking/usePicks";
import { notPickedSays, PICKED_HERE, pickOfNode } from "./picking";

/** The name Home's graph settings are kept under (the map hides what it hides). */
export const HOME_SETTINGS = "home";

export function HomePage() {
  // Read again as launches go on, their hosts asked meanwhile; a dot already drawn keeps its place.
  const graph = useLiveGraph();
  const navigate = useNavigate();
  const router = useRouter();
  const openInTab = useOpenInTab();
  // Home stays where it is: a page opened from it is in a tab of its own (outside the tabs, where it is).
  const openPage = (page: NodePage) => {
    if (openInTab) openInTab(router.buildLocation(page as never).href);
    else void navigate(page);
  };
  const open = (node: GraphNode) => {
    const page = pageOf(node);
    if (page) openPage(page);
  };
  return (
    <Stack gap="sm" p="md">
      <Group justify="space-between" align="baseline">
        <Title order={3}>Home</Title>
        {graph.data && <Counts graph={graph.data} />}
      </Group>
      <Loading query={graph}>
        {(data) => <HomeGraph graph={data} onOpen={open} openPage={openPage} />}
      </Loading>
    </Stack>
  );
}

function HomeGraph({ graph, onOpen, openPage }: { graph: Graph; onOpen: (node: GraphNode) => void; openPage: (page: NodePage) => void }) {
  const tags = useTags();
  const byNode = useMemo(() => tagsByNode(tags), [tags]);
  const style = useMemo(() => homeGraphStyle(graph, byNode), [graph, byNode]);
  // The tags lit (this visit's, as the states are), each in its glow's colour: what they select lit, the rest dimmed;
  // while the pointer is over a tag's row in the Tags panel, only what that tag selects.
  const [lit, setLit] = useState<LitTag[]>([]);
  const [isolated, setIsolated] = useState<string | null>(null);
  const shownLit = useMemo(() => lit.filter((each) => tags.some((tag) => tag.name === each.name)), [lit, tags]);
  const shown = useMemo(() => {
    const tag = isolated === null ? undefined : tags.find((each) => each.name === isolated);
    return tag ? [shownLit.find((each) => each.name === tag.name) ?? { name: tag.name, colour: tag.colour }] : shownLit;
  }, [isolated, tags, shownLit]);
  const spotlight = useSpotlight(graph, shown);
  // The dot selected is the page's to say: while picking, a click picks its dot (or takes it out) in place of
  // selecting it, and no side panel is open; what the click could not pick is said in the tray.
  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [notPicked, setNotPicked] = useState<string | null>(null);
  const picks = usePicks();
  const picked = useMemo(() => new Set(picks.picks.flatMap((pick) => (pick.targets.length === 1 ? pick.targets : []))), [picks.picks]);
  const clicked = (id: string | null) => {
    if (!picking) { setSelected(id); return; }
    const node = id === null ? undefined : graph.nodes.find((each) => each.id === id);
    if (!node) return;
    const side = pickOfNode(node);
    if (side) picks.toggle(side);
    setNotPicked(side ? null : notPickedSays(node));
  };
  const leavePicking = () => { setPicking(false); setNotPicked(null); };
  if (graph.nodes.length === 0) {
    return <Text size="sm" c="dimmed">No config files yet: make a campaign, a session or a mission from <AnchorLink to="/campaigns" size="sm">Campaigns</AnchorLink>.</Text>;
  }
  return (
    <>
      <PickTray picking={picking} hint={`click ${PICKED_HERE} to pick it`} said={notPicked} onDone={leavePicking} />
      <NetworkGraph graph={graph} style={style} label="Files and launches" settingsName={HOME_SETTINGS} height="fill" onOpen={onOpen}
        zoomInto={missionZoom} selected={selected} onSelected={clicked} picked={picked}
        spotlight={spotlight} controls={(
          <>
            <Button size="xs" variant={picking ? "filled" : "default"} aria-pressed={picking}
              title={picking ? "Leave picking: a click selects a dot again (what is picked stays in the tray)"
                : `Pick as many as you want to compare: a click on ${PICKED_HERE} picks it`}
              onClick={() => { if (picking) leavePicking(); else { setPicking(true); setSelected(null); } }}>Compare</Button>
            <TagsMenu lit={shownLit} onLit={setLit} onIsolate={setIsolated} />
          </>
        )}
        panel={(node, actions) => <HomeSidePanel graph={graph} node={node} actions={actions} open={openPage} tags={tags} picks={picks} />} />
    </>
  );
}

/** How many of each there are, each a link to where they are listed. */
function Counts({ graph }: { graph: Graph }) {
  const campaigns = useDomain("/api/v1/campaigns", {});
  const count = (kind: string) => graph.nodes.filter((node) => node.kind === kind).length;
  const running = graph.nodes.filter((node) => launchData(node)?.active).length;
  const problems = graph.nodes.filter((node) => node.data?.type === "file" && node.data.problem).length;
  const plural = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`;
  return (
    <Group gap="md" aria-label="Counts">
      {campaigns.data && <AnchorLink to="/campaigns" size="sm">{plural(campaigns.data.length, "campaign", "campaigns")}</AnchorLink>}
      <AnchorLink to="/missions" size="sm">{plural(count("mission"), "mission", "missions")}</AnchorLink>
      <AnchorLink to="/configs" size="sm">{plural(count("session"), "session", "sessions")}</AnchorLink>
      <AnchorLink to="/components" size="sm">{plural(count("fragment"), "shared component", "shared components")}</AnchorLink>
      <AnchorLink to="/launches" search={{ active: true }} size="sm">{plural(running, "launch running", "launches running")}</AnchorLink>
      {problems > 0 && <Text size="sm" c="red">{plural(problems, "file with a problem", "files with problems")}</Text>}
    </Group>
  );
}

/** A mission file opened from the drawing: its ring (it and its launches) zoomed into first, then its page. */
function missionZoom(node: GraphNode): string | null {
  const page = pageOf(node);
  return page?.to === "/missions/$" ? missionRingId(page.params._splat) : null;
}
