/** The frame every page is in: the header (which repository, which naavik,
 * the pages) and the page itself. */

import { AppShell, Group, Stack, Text, Title } from "@mantine/core";
import { Link, Outlet } from "@tanstack/react-router";

import { useDomain } from "../api/hooks";
import { MissionWatches } from "../features/missions/notifications";
import { ErrorPanel } from "../ui/ErrorPanel";
import { NavLinkLink } from "../ui/links";

const PAGES = [
  { to: "/missions", label: "Missions" },
  { to: "/runs", label: "Runs" },
  { to: "/annotations", label: "Starred & tagged" },
  { to: "/comparisons", label: "Comparisons" },
  { to: "/hosts", label: "Hosts" },
  { to: "/configs", label: "Configs" },
  { to: "/mission-files", label: "Mission files" },
  { to: "/operations", label: "Operations" },
] as const;

export function Shell() {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  return (
    <AppShell header={{ height: 52 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="lg" wrap="nowrap">
            <Title order={4}>naavik control room</Title>
            <Group gap={4} wrap="nowrap">
              {PAGES.map((page) => (
                <NavLinkLink
                  key={page.to}
                  to={page.to}
                  label={page.label}
                  activeProps={{ "data-active": true }}
                  w="auto"
                  py={4}
                  px="sm"
                />
              ))}
            </Group>
          </Group>
          {meta.data && (
            <Text size="sm" c="dimmed" truncate>
              {meta.data.repository} · naavik {meta.data.naavik_version}
            </Text>
          )}
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        {meta.error ? <ErrorPanel error={meta.error} title="The bridge cannot be read" /> : <Outlet />}
        {!meta.error && <MissionWatches />}
      </AppShell.Main>
    </AppShell>
  );
}

export function NotFound() {
  return (
    <Stack>
      <Title order={3}>No such page</Title>
      <Text size="sm">
        The control room has <Link to="/missions">missions</Link>, <Link to="/runs">runs</Link>,{" "}
        <Link to="/configs">session files</Link> and <Link to="/operations">operations</Link>.
      </Text>
    </Stack>
  );
}
