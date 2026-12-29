/** Home's side panel for the dot selected: a file's name, path, kind,
 * campaign and problem, what it uses and what uses it, its launches, and
 * what can be done with it (Open, Pin, Rename, Duplicate for a session,
 * Delete, Move into a campaign); a launch's state, host and time, its file, the launches it
 * runs after or analyses and those following it, its experiments, Open and
 * Delete; an experiment's state, settings and launch, and Open; the tags
 * of each (put on and taken off there); where the page compares (Home), a launch, an experiment or a config file
 * added to the comparison or taken out. Each thing named selects its own dot. */

import { Badge, Button, CloseButton, Code, Group, NavLink, Stack, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { ago } from "../../ui/format";
import type { Graph, GraphNode, PanelActions } from "../../ui/graphs";
import { AnchorLink } from "../../ui/links";
import { PinFile, usePinnedFiles } from "../configs/pinnedFiles";
import { DuplicateSession } from "../configs/DuplicateSession";
import { RenameFile } from "../configs/RenameFile";
import { DeleteButton } from "../deletions/DeleteButton";
import { experimentData, fileNameOf, kindName, launchData, launchState, NOT_OBSERVED } from "./homeGraphStyle";
import { type NodePage, pageOf, sessionPage } from "./pages";
import type { Picks } from "../comparisons/picking/usePicks";
import { pickOfNode } from "./picking";
import { NodeTags, type Tag } from "./tags";

/** The kinds of file that may be renamed and deleted on their own. */
const OWN_FILES = new Set(["mission", "session", "fragment", "other"]);

export function HomeSidePanel({ graph, node, actions, open, tags, picks }: {
  graph: Graph; node: GraphNode; actions: PanelActions;
  /** How its Open opens the node's page; none: where it is. */
  open?: (page: NodePage) => void;
  /** The checkout's tags: the node's are listed, and more put on; none: no tags shown. */
  tags?: Tag[];
  /** What is picked for comparison (the page's tray shows it): the node is added to it or taken out; none: not offered. */
  picks?: Picks;
}) {
  const byId = new Map(graph.nodes.map((each) => [each.id, each]));
  const out = graph.edges.filter((edge) => edge.source === node.id);
  const into = graph.edges.filter((edge) => edge.target === node.id);
  const named = (ids: string[], title: string) => ids.length > 0 && (
    <Stack gap={2}>
      <Text size="xs" fw={700} c="dimmed" tt="uppercase">{title}</Text>
      {ids.map((id) => <Named key={id} node={byId.get(id)!} onSelect={() => actions.select(id)} />)}
    </Stack>
  );
  /** The lines of the groups below of their own; the rest are what it uses or follows. */
  const apart = (edge: { relation: string }) => edge.relation === "launched_from" || edge.relation === "experiment_of";
  return (
    <Stack gap="sm">
      <Group justify="space-between" wrap="nowrap" align="start">
        <Stack gap={0} miw={0}>
          <Title order={5} ff="monospace" style={{ overflowWrap: "anywhere" }}>{fileNameOf(node) ?? node.label.replace(/^.*\//, "")}</Title>
          <Text size="xs" c="dimmed">{kindName(node)}</Text>
        </Stack>
        <CloseButton aria-label="Close" title="Close" onClick={actions.close} style={{ flexShrink: 0 }} />
      </Group>
      {node.data?.type === "file" && <FileFacts node={node} />}
      {node.data?.type === "launch" && <LaunchFacts node={node} />}
      {node.data?.type === "experiment" && <ExperimentFacts node={node} />}
      {node.data === null && <Text size="sm" c="dimmed">Its receipt is not on this machine: nothing more is known of it here.</Text>}
      <Actions node={node} {...(open ? { open } : {})} {...(picks ? { picks } : {})} />
      {tags && <NodeTags node={node} tags={tags} />}
      {named(out.filter((edge) => !apart(edge)).map((edge) => edge.target),
        node.data?.type === "launch" ? "Runs after or analyses" : "Uses")}
      {named(into.filter((edge) => !apart(edge)).map((edge) => edge.source),
        node.data?.type === "launch" ? "Run after or analysed by" : "Used by")}
      {named(out.filter((edge) => edge.relation === "launched_from").map((edge) => edge.target), "Launched from")}
      {named(into.filter((edge) => edge.relation === "launched_from").map((edge) => edge.source), "Launches")}
      {named(out.filter((edge) => edge.relation === "experiment_of").map((edge) => edge.target), "Experiment of")}
      {named(into.filter((edge) => edge.relation === "experiment_of").map((edge) => edge.source), "Experiments")}
    </Stack>
  );
}

/** One file or launch the panel names, a row of its own selecting its dot: a file's name (`fileNameOf`), its
 * folder under it (its whole path, for a file named otherwise; shortened from the start), its kind at the right;
 * the whole path on hover and as the row's name. */
function Named({ node, onSelect }: { node: GraphNode; onSelect: () => void }) {
  const slash = node.data?.type === "file" ? node.label.lastIndexOf("/") : -1;
  const declared = node.data?.type === "file" && node.data.declared_name !== null;
  const under = declared ? node.label : slash > 0 ? node.label.slice(0, slash) : null;
  return (
    <NavLink component="button" onClick={onSelect} aria-label={node.label} title={node.label} py={4} px={6}
      style={{ borderRadius: "var(--mantine-radius-sm)" }}
      label={<Text size="sm" ff="monospace" truncate="end">{fileNameOf(node) ?? node.label}</Text>}
      description={under && <Text size="xs" c="dimmed" ff="monospace" truncate="start">{under}</Text>}
      rightSection={<Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>{kindName(node)}</Text>} />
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

function ExperimentFacts({ node }: { node: GraphNode }) {
  const experiment = experimentData(node);
  if (!experiment) return null;
  return (
    <Stack gap={2}>
      {experiment.state === null ? <Text size="sm" c="dimmed">{NOT_OBSERVED}</Text>
        : <Group gap="xs"><Badge variant="light" tt="none">{experiment.state}</Badge></Group>}
      {experiment.campaign && <Fact label="Campaign">{experiment.campaign}</Fact>}
      {experiment.values && <Fact label="Settings"><Text span size="sm" ff="monospace" style={{ overflowWrap: "anywhere" }}>{experiment.values}</Text></Fact>}
    </Stack>
  );
}

function Actions({ node, open, picks }: { node: GraphNode; open?: (page: NodePage) => void; picks?: Picks }) {
  const navigate = useNavigate();
  const pins = usePinnedFiles();
  const show = (page: NodePage) => (open ? open(page) : void navigate(page));
  const page = pageOf(node);
  const file = node.data?.type === "file" ? node.data : null;
  const launch = launchData(node);
  const side = picks ? pickOfNode(node) : null;
  return (
    <Group gap="xs">
      {page && <Button size="xs" variant="light" onClick={() => show(page)}>Open</Button>}
      {picks && side && (
        <Button size="xs" variant="default" onClick={() => picks.toggle(side)}>
          {picks.of(side.targets) ? "Remove from comparison" : "Add to comparison"}
        </Button>
      )}
      {file && OWN_FILES.has(node.kind) && (
        <>
          <PinFile path={file.path} pins={pins} />
          <RenameFile path={file.path} />
          {node.kind === "session" && <DuplicateSession path={file.path} onDuplicated={(path) => show(sessionPage(path))} />}
          <DeleteButton targets={{ files: [file.path] }} label={file.path.replace(/^.*\//, "")} />
          {!file.shared && file.campaign === null && <AnchorLink to="/campaigns" size="xs">Move into a campaign</AnchorLink>}
        </>
      )}
      {launch && <DeleteButton targets={{ launches: [launch.mission] }} label={`launch ${launch.mission}`}
        disabled={launch.active ? "It is still running: cancel it first" : null} />}
    </Group>
  );
}
