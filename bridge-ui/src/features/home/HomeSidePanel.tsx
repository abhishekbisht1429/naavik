/** Home's side panel for the dot selected: a file's name, path, kind,
 * campaign and problem, what it uses and what uses it, its launches, and
 * what can be done with it (Open, Pin, Rename, Delete, Move into a
 * campaign); a launch's state, host and time, its file, the launches it
 * runs after or analyses and those following it, Open and Delete. Each
 * thing named selects its own dot. */

import { Anchor, Badge, Button, Code, Group, Stack, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { ago } from "../../ui/format";
import type { Graph, GraphNode, PanelActions } from "../../ui/graphs";
import { AnchorLink } from "../../ui/links";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { RenameFile } from "../configs/RenameFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { KINDS, launchData, launchState } from "./homeGraphStyle";
import { pageOf } from "./pages";

/** The kinds of file that may be renamed and deleted on their own. */
const OWN_FILES = new Set(["mission", "session", "fragment", "other"]);

export function HomeSidePanel({ graph, node, actions }: { graph: Graph; node: GraphNode; actions: PanelActions }) {
  const byId = new Map(graph.nodes.map((each) => [each.id, each]));
  const out = graph.edges.filter((edge) => edge.source === node.id);
  const into = graph.edges.filter((edge) => edge.target === node.id);
  const named = (ids: string[], title: string) => ids.length > 0 && (
    <Stack gap={2}>
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">{title}</Text>
      {ids.map((id) => {
        const other = byId.get(id)!;
        return (
          <Anchor key={id} component="button" size="sm" ff="monospace" ta="left" style={{ overflowWrap: "anywhere" }}
            onClick={() => actions.select(id)}>
            {other.label}
          </Anchor>
        );
      })}
    </Stack>
  );
  const kind = KINDS[node.kind]?.name[0] ?? node.kind;
  return (
    <Stack gap="sm">
      <Group justify="space-between" wrap="nowrap" align="start">
        <Stack gap={0} miw={0}>
          <Title order={5} ff="monospace" style={{ overflowWrap: "anywhere" }}>{node.label.replace(/^.*\//, "")}</Title>
          <Text size="xs" c="dimmed">{kind}</Text>
        </Stack>
        <Button size="compact-xs" variant="subtle" onClick={actions.close}>Close</Button>
      </Group>
      {node.data?.type === "file" && <FileFacts node={node} />}
      {node.data?.type === "launch" && <LaunchFacts node={node} />}
      {node.data === null && <Text size="sm" c="dimmed">Its receipt is not on this machine: nothing more is known of it here.</Text>}
      <Actions node={node} />
      {named(out.filter((edge) => edge.relation !== "launched_from").map((edge) => edge.target),
        node.data?.type === "launch" ? "Runs after or analyses" : "Uses")}
      {named(into.filter((edge) => edge.relation !== "launched_from").map((edge) => edge.source),
        node.data?.type === "launch" ? "Run after or analysed by" : "Used by")}
      {named(out.filter((edge) => edge.relation === "launched_from").map((edge) => edge.target), "Launched from")}
      {named(into.filter((edge) => edge.relation === "launched_from").map((edge) => edge.source), "Launches")}
    </Stack>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <Text size="sm"><Text span c="dimmed">{label}: </Text>{children}</Text>;
}

function FileFacts({ node }: { node: GraphNode }) {
  if (node.data?.type !== "file") return null;
  const file = node.data;
  return (
    <Stack gap={2}>
      <Code style={{ overflowWrap: "anywhere" }}>{file.path}</Code>
      <Fact label="Campaign">{file.shared ? "shared by every campaign" : file.campaign ?? "none"}</Fact>
      {file.session_type && <Fact label="Session type">{file.session_type}</Fact>}
      {file.modified && <Fact label="Changed">{ago(file.modified)}</Fact>}
      {file.problem && <Text size="sm" c="red">{file.problem}</Text>}
    </Stack>
  );
}

function LaunchFacts({ node }: { node: GraphNode }) {
  const launch = launchData(node);
  if (!launch) return null;
  return (
    <Stack gap={2}>
      <Group gap="xs"><Badge variant="light" tt="none">{launchState(launch)}</Badge>
        {launch.launched_with_host && <Text size="sm">on {launch.launched_with_host}</Text>}</Group>
      {launch.created && <Fact label="Launched">{ago(launch.created)}</Fact>}
      {launch.campaign && <Fact label="Campaign">{launch.campaign}</Fact>}
      {launch.problem && <Text size="sm" c="dimmed">{launch.problem}</Text>}
    </Stack>
  );
}

function Actions({ node }: { node: GraphNode }) {
  const navigate = useNavigate();
  const pins = usePinnedFiles();
  const page = pageOf(node);
  const file = node.data?.type === "file" ? node.data : null;
  const launch = launchData(node);
  return (
    <Group gap="xs">
      {page && <Button size="xs" variant="light" onClick={() => void navigate(page)}>Open</Button>}
      {file && OWN_FILES.has(node.kind) && (
        <>
          <PinFile path={file.path} pins={pins} />
          <RenameFile path={file.path} />
          <DeleteButton targets={{ files: [file.path] }} label={file.path.replace(/^.*\//, "")} />
          {!file.shared && file.campaign === null && <AnchorLink to="/campaigns" size="xs">Move into a campaign</AnchorLink>}
        </>
      )}
      {launch && <DeleteButton targets={{ launches: [launch.mission] }} label={`launch ${launch.mission}`}
        disabled={launch.active ? "It is still running: cancel it first" : null} />}
    </Group>
  );
}
