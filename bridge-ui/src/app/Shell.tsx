/** The frame every page is in: the header (which bridge, which repository)
 * and the page itself. */

import { Alert, AppShell, Code, Group, Stack, Text, Title } from "@mantine/core";
import { Outlet } from "@tanstack/react-router";

import { useDomain } from "../api/hooks";

export function Shell() {
  const meta = useDomain("/api/v1/meta", {});
  return (
    <AppShell header={{ height: 52 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Title order={4}>naavik control room</Title>
          {meta.data && (
            <Text size="sm" c="dimmed">
              {meta.data.repository} · naavik {meta.data.naavik_version}
            </Text>
          )}
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        {meta.error ? (
          <Alert color="red" title="The bridge refused this page">
            {meta.error.message}
          </Alert>
        ) : (
          <Outlet />
        )}
      </AppShell.Main>
    </AppShell>
  );
}

export function Overview() {
  const meta = useDomain("/api/v1/meta", {});
  return (
    <Stack>
      <Text>The control room's screens arrive with the next step.</Text>
      {meta.data && <Code block>{JSON.stringify(meta.data, null, 2)}</Code>}
    </Stack>
  );
}
