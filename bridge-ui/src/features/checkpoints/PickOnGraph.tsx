/** The checkpoint picker's graph: Home's graph of files and launches, with
 * the launches and their runs lit, each run in its state's colour, and
 * everything else dimmed (a file holds no checkpoint). A click on a launch
 * chooses it; a click on a run chooses its launch and that run. The graph's
 * own search lights what matches, and its states light or hide the runs by
 * how they stand. */

import { Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";

import { type Graph, type GraphStyle, NetworkGraph } from "../../ui/graphs";
import { experimentData, kindName, KINDS, launchData, localGraphStyle, nameOf } from "../home/homeGraphStyle";
import { useLiveGraph } from "../home/liveGraph";
import { experimentNodeId, launchNodeId } from "../home/pages";

/** The name the picker's graph settings are kept under. */
const SETTINGS = "checkpoints";

/** What is picked on the picker's graph, as it says it. */
const PICKED_HERE = "a launch or one of its runs";

/** Home's style with the launches and their experiments shown: they are what is picked here. */
function pickerGraphStyle(graph: Graph): GraphStyle {
  const style = localGraphStyle(graph);
  return { ...style, kinds: { ...style.kinds, experiment: { ...KINDS.experiment!, shown: true } } };
}

/** The graph to pick on. `launch`: the launch chosen (marked); `runs`: its runs with a checkpoint picked (ringed).
 * `onLaunch`: a launch was clicked; `onRun`: a run of `launch` was. Nothing while the graph cannot be read: the
 * launch is then chosen by name. */
export function PickOnGraph({ launch, runs, onLaunch, onRun }: {
  launch: string | null; runs: readonly string[];
  onLaunch: (launch: string) => void; onRun: (launch: string, run: string) => void;
}) {
  const graph = useLiveGraph();
  if (graph.error) return <Text size="xs" c="dimmed">The graph of launches could not be read: choose the launch by its name.</Text>;
  if (!graph.data) return <Text size="xs" c="dimmed">reading the graph of launches…</Text>;
  return <Drawn graph={graph.data} launch={launch} runs={runs} onLaunch={onLaunch} onRun={onRun} />;
}

function Drawn({ graph, launch, runs, onLaunch, onRun }: {
  graph: Graph; launch: string | null; runs: readonly string[];
  onLaunch: (launch: string) => void; onRun: (launch: string, run: string) => void;
}) {
  const style = useMemo(() => pickerGraphStyle(graph), [graph]);
  // The launches and their runs lit, none with a glow of its own; every other dot dimmed.
  const spotlight = useMemo(() => new Map<string, readonly string[]>(
    graph.nodes.filter((node) => launchData(node) || experimentData(node)).map((node) => [node.id, []])), [graph]);
  const picked = useMemo(() => new Set(launch === null ? [] : runs.map((run) => experimentNodeId(launch, run))), [launch, runs]);
  const [notPicked, setNotPicked] = useState<string | null>(null);
  const clicked = (id: string | null) => {
    const node = id === null ? undefined : graph.nodes.find((each) => each.id === id);
    if (!node) return;
    const [ofLaunch, run] = [launchData(node), experimentData(node)];
    if (ofLaunch) onLaunch(ofLaunch.mission);
    else if (run) onRun(run.launch, run.name);
    setNotPicked(ofLaunch || run ? null : `${nameOf(node)} (${kindName(node)}) holds no checkpoint: pick ${PICKED_HERE}`);
  };
  if (spotlight.size === 0) return <Text size="xs" c="dimmed">No launch yet: nothing has a checkpoint to pick.</Text>;
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed">
        Click {PICKED_HERE}: a run's colour says how it stands, and the states above light or hide runs by it. The files are
        dimmed: they hold no checkpoint.
      </Text>
      <NetworkGraph graph={graph} style={style} label="Launches and their runs" settingsName={SETTINGS} height={340}
        selected={launch === null ? null : launchNodeId(launch)} onSelected={clicked} picked={picked} spotlight={spotlight} />
      {notPicked && <Text size="xs" c="dimmed" role="status">{notPicked}</Text>}
    </Stack>
  );
}
