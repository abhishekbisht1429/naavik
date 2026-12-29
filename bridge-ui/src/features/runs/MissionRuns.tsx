/** The runs of one experiment (one per attempt that started), two of which
 * can be compared, and what they say otherwise than the mission. */

import { Alert, Checkbox, Group, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { ActionGlyph } from "../../ui/actionIcons";
import { useDomain } from "../../api/hooks";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { at } from "../../ui/format";
import { AnchorLink, ButtonLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { StateBadge } from "../../ui/StateBadge";
import { disagreement, launchOf, pick, type Run } from "./launch";

function columns(mission: string, picked: string[], toggle: (run: string) => void) {
  const column = columnsOf<Run>();
  return [
    column.display({
      id: "pick",
      header: "",
      cell: (cell) => (
        <Checkbox
          aria-label={`compare ${cell.row.original.run_id}`}
          checked={picked.includes(cell.row.original.run_id)}
          onChange={() => toggle(cell.row.original.run_id)}
        />
      ),
    }),
    column.accessor((run) => launchOf(run).attempt, { id: "attempt", header: "Attempt" }),
    column.accessor("run_id", {
      header: "Run record",
      cell: (cell) => (
        <AnchorLink to="/launches/$launch/runs/$run" params={{ launch: mission, run: cell.getValue() }} ff="monospace" size="sm">
          {cell.getValue()}
        </AnchorLink>
      ),
    }),
    column.accessor("started", { header: "Started", cell: (cell) => at(cell.getValue()) }),
    column.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
  ];
}

export function ExperimentRuns({
  mission,
  experiment,
}: {
  mission: string;
  experiment: { name: string; state: string; attempt: number | null; active: boolean };
}) {
  const runs = useDomain("/api/v1/missions/{mission}/runs", { params: { path: { mission } } });
  const [picked, setPicked] = useState<string[]>([]);
  const [left, right] = picked;
  return (
    <Loading query={runs}>
      {(data) => {
        const mine = data.items.filter((run) => launchOf(run).task === experiment.name);
        const differing = disagreement(experiment, mine);
        return (
          <Stack gap="xs">
            {[...data.warnings, ...data.problems].map((problem) => (
              <Alert key={problem} color="yellow">
                {problem}
              </Alert>
            ))}
            {differing && (
              <Alert color="orange" title="The records disagree">
                {differing}
              </Alert>
            )}
            <DataTable
              rows={mine}
              columns={columns(mission, picked, (run) => setPicked((current) => pick(current, run)))}
              rowKey={(run) => run.run_id}
              label="Run records"
              empty="No runs recorded"
            />
            {mine.length > 1 && (
              <Group>
                <Text size="sm" c="dimmed">
                  {picked.length < 2 ? "pick two to compare them" : `${left} with ${right}`}
                </Text>
                <ButtonLink
                  to="/launches/$launch/runs/$left/diff/$right"
                  params={{ launch: mission, left: left ?? "", right: right ?? "" }}
                  disabled={picked.length < 2}
                  variant="light"
                  size="xs"
                  leftSection={<ActionGlyph action="compare" />}
                >
                  Compare
                </ButtonLink>
              </Group>
            )}
          </Stack>
        );
      }}
    </Loading>
  );
}
