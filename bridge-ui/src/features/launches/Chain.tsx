/** What a mission runs after (its file's `after`, with the jobs it waited
 * for) and what runs after it, from the receipts here. */

import { Accordion, Group, Stack, Text } from "@mantine/core";

import { useDomain } from "../../api/hooks";
import { ErrorPanel } from "../../ui/ErrorPanel";
import { AnchorLink } from "../../ui/links";
import { launchPage } from "../home/pages";

function Linked({ missions }: { missions: string[] }) {
  return missions.map((id) => (
    <AnchorLink key={id} {...launchPage(id)} ff="monospace" size="sm">
      {id}
    </AnchorLink>
  ));
}

/** What it waited for when it was launched: their jobs not yet ended. */
function waitedFor(jobs: number): string {
  return jobs === 0 ? "(they had ended when it was launched)" : `(launched waiting for ${jobs} of their jobs)`;
}

export function LaunchChain({ mission }: { mission: string }) {
  const chain = useDomain("/api/v1/missions/{mission}/chain", {
    params: { path: { mission } },
  });
  // Found only on its host: no receipt here, so nothing here runs after it either.
  if (chain.error)
    return chain.error.status === 404 ? null : <ErrorPanel error={chain.error} title="What it runs after" />;
  if (!chain.data || (chain.data.after.length === 0 && chain.data.runs_after_it.length === 0)) return null;
  return (
    <Accordion.Item value="Launch dependencies">
      <Accordion.Control>Launch dependencies</Accordion.Control>
      <Accordion.Panel>
        <Stack gap="xs">
          {chain.data.after.length > 0 && (
            <Group gap="xs">
              <Text size="sm">Runs after</Text>
              <Linked missions={chain.data.after.map((item) => item.mission)} />
              <Text size="xs" c="dimmed">
                {waitedFor(chain.data.after.reduce((count, item) => count + item.jobs.length, 0))}
              </Text>
            </Group>
          )}
          {chain.data.runs_after_it.length > 0 && (
            <Group gap="xs">
              <Text size="sm">Runs after it</Text>
              <Linked missions={chain.data.runs_after_it} />
            </Group>
          )}
        </Stack>
      </Accordion.Panel>
    </Accordion.Item>
  );
}
