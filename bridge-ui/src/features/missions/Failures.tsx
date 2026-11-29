/** A mission's failed experiments grouped by how they failed, read when
 * asked (`naavik failures`: from its status on its host, no log read):
 * each group's signature, how many, an example error, and its experiments,
 * each linking to its page (its log, attempts and record). */

import { Accordion, Badge, Button, Code, Group, Stack, Text } from "@mantine/core";
import { useState } from "react";

import { useDomain } from "../../api/hooks";
import { AnchorLink } from "../../ui/links";
import { Loading } from "../../ui/Loading";

export function MissionFailures({ mission }: { mission: string }) {
  const [asked, setAsked] = useState(false);
  const found = useDomain(
    "/api/v1/missions/{mission}/failures",
    { params: { path: { mission } } },
    { enabled: asked, refetchOnWindowFocus: false },
  );
  return (
    <Stack gap="xs">
      <Group>
        <Button size="xs" variant="light" loading={found.isFetching} onClick={() => (asked ? void found.refetch() : setAsked(true))}>
          {asked ? "Group again" : "Group its failures"}
        </Button>
      </Group>
      {asked && (
        <Loading query={found}>
          {(data) =>
            data.problem ? (
              <Text size="sm" c="red">
                {data.problem}
              </Text>
            ) : data.groups.length === 0 ? (
              <Text size="sm" c="dimmed">
                no experiment failed
              </Text>
            ) : (
              <Accordion variant="separated" multiple aria-label="Failures">
                {data.groups.map((group) => {
                  const example = group.experiments.find((item) => item.error)?.error;
                  return (
                    <Accordion.Item key={group.signature} value={group.signature}>
                      <Accordion.Control>
                        <Group gap="xs" wrap="nowrap">
                          <Badge color="red" variant="light">
                            {group.experiments.length}
                          </Badge>
                          <Text size="sm" ff="monospace">
                            {group.signature}
                          </Text>
                        </Group>
                      </Accordion.Control>
                      <Accordion.Panel>
                        <Stack gap={4}>
                          {group.experiments.map((item) => (
                            <Group key={`${item.experiment}:${String(item.attempt)}`} gap="xs">
                              <AnchorLink to="/missions/$mission/experiments/$" params={{ mission, _splat: item.experiment }} ff="monospace" size="sm">
                                {item.experiment}
                              </AnchorLink>
                              <Text size="xs" c="dimmed">
                                {item.state}
                                {item.error ? "" : item.detail ? ` · ${item.detail}` : ""}
                              </Text>
                            </Group>
                          ))}
                          {example && (
                            <Code block aria-label={`An example error: ${group.signature}`}>
                              {example}
                            </Code>
                          )}
                        </Stack>
                      </Accordion.Panel>
                    </Accordion.Item>
                  );
                })}
              </Accordion>
            )
          }
        </Loading>
      )}
    </Stack>
  );
}
