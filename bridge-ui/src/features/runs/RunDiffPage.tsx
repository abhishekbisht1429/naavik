/** Two runs compared: what differs in their code, config, environment and
 * ranks (`naavik runs diff`). */

import { Group, SimpleGrid, Stack, Switch, Text, Title } from "@mantine/core";

import type { UseQueryResult } from "@tanstack/react-query";

import type { ApiError } from "../../api/client";
import { useDomain } from "../../api/hooks";
import type { Model } from "../../api/models";
import { DataTable, columnsOf } from "../../ui/DataTable";
import { valueText } from "../../ui/format";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";
import { TextBlock } from "../../ui/TextBlock";

type Change = Model<"Change">;

/** One side of a change: its value, or that the key is not there. */
export function side(change: Change, which: "left" | "right"): string {
  const present = which === "left" ? change.in_left : change.in_right;
  return present ? valueText(change[which]) || '""' : "(absent)";
}

function changeColumns(left: string, right: string) {
  const column = columnsOf<Change>();
  return [
    column.accessor("key", { header: "Key", cell: (cell) => <Text ff="monospace" size="sm">{cell.getValue()}</Text> }),
    column.accessor((change) => side(change, "left"), { id: "left", header: left, enableSorting: false }),
    column.accessor((change) => side(change, "right"), { id: "right", header: right, enableSorting: false }),
  ];
}

const SECTIONS = [
  ["config", "Config"],
  ["environment", "Environment"],
  ["ranks", "Ranks"],
] as const;

interface Compared {
  left: string;
  right: string;
  allKeys: boolean;
  onAllKeys: (allKeys: boolean) => void;
}

/** Two runs of this machine's registry. */
export function RunDiffPage(compared: Compared) {
  const { left, right, allKeys } = compared;
  const differences = useDomain("/api/v1/runs/{left}/diff/{right}", {
    params: { path: { left, right }, query: { all_keys: allKeys } },
  });
  return <Difference {...compared} differences={differences} />;
}

/** Two runs of one mission. */
export function MissionRunDiffPage({ mission, ...compared }: Compared & { mission: string }) {
  const { left, right, allKeys } = compared;
  const differences = useDomain("/api/v1/missions/{mission}/runs/{left}/diff/{right}", {
    params: { path: { mission, left, right }, query: { all_keys: allKeys } },
  });
  return <Difference {...compared} differences={differences} mission={mission} />;
}

function Difference({
  allKeys,
  onAllKeys,
  differences,
  mission,
}: Compared & { mission?: string; differences: UseQueryResult<Model<"RunDifferences">, ApiError> }) {
  return (
    <Loading query={differences}>
      {(data) => {
        const columns = changeColumns(data.left, data.right);
        return (
          <Stack>
            {mission && (
              <AnchorLink to="/launches/$launch" params={{ launch: mission }} size="sm" ff="monospace">
                ← {mission}
              </AnchorLink>
            )}
            <Group justify="space-between">
              <Title order={3} ff="monospace">
                {data.left} ↔ {data.right}
              </Title>
              <Switch
                label="Keys that are expected to differ too"
                checked={allKeys}
                onChange={(event) => onAllKeys(event.currentTarget.checked)}
              />
            </Group>
            <Stack gap="xs">
              <Title order={4}>Code</Title>
              {data.code === null ? (
                <Text size="sm" c="dimmed">
                  the same commit
                </Text>
              ) : (
                <SimpleGrid cols={2}>
                  {data.code.map((code, index) => (
                    <Stack key={index} gap={4}>
                      <Text size="sm" ff="monospace">
                        {index === 0 ? data.left : data.right}
                      </Text>
                      <TextBlock value={code} />
                    </Stack>
                  ))}
                </SimpleGrid>
              )}
            </Stack>
            {SECTIONS.map(([key, title]) => (
              <Stack key={key} gap="xs">
                <Title order={4}>{title}</Title>
                <DataTable
                  rows={data[key]}
                  columns={columns}
                  rowKey={(change) => change.key}
                  label={title}
                  empty="the same"
                />
              </Stack>
            ))}
            {data.not_compared.length > 0 && (
              <Text size="sm" c="dimmed">
                not compared: {data.not_compared.join(", ")}
              </Text>
            )}
          </Stack>
        );
      }}
    </Loading>
  );
}
