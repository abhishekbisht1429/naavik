/** Home: the repository at a glance. A line of counts (each a link to its
 * page), then the config files and the launches made from them as one
 * moving graph (`NetworkGraph`): files are dots, what one names is a line;
 * launches are shown on asking. Selecting a dot opens its side panel
 * (`HomeSidePanel`); double-clicking it opens its page. */

import { Group, Stack, Text, Title } from "@mantine/core";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";

import { useDomain } from "../../api/hooks";
import { Loading } from "../../ui/Loading";
import { AnchorLink } from "../../ui/links";
import { type Graph, type GraphNode, NetworkGraph } from "../../ui/graphs";
import { homeGraphStyle, launchData } from "./homeGraphStyle";
import { HomeSidePanel } from "./HomeSidePanel";
import { type NodePage, pageOf } from "./pages";
import { useOpenInTab } from "../../ui/openInTab";

/** How often Home reads the graph again while it is open. */
export const LIVE_EVERY_MS = 30_000;
/** The name Home's graph settings are kept under (the map hides what it hides). */
export const HOME_SETTINGS = "home";

export function HomePage() {
  // Read again as launches go on (each as last observed: no host is asked); a dot already drawn keeps its place.
  const graph = useDomain("/api/v1/graphs/file-and-launch", {}, { refetchInterval: LIVE_EVERY_MS });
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
  const style = useMemo(() => homeGraphStyle(graph), [graph]);
  if (graph.nodes.length === 0) {
    return <Text size="sm" c="dimmed">No config files yet: make a campaign, a session or a mission from <AnchorLink to="/campaigns" size="sm">Campaigns</AnchorLink>.</Text>;
  }
  return (
    <NetworkGraph graph={graph} style={style} label="Files and launches" settingsName={HOME_SETTINGS} height="fill" onOpen={onOpen}
      panel={(node, actions) => <HomeSidePanel graph={graph} node={node} actions={actions} open={openPage} />} />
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
