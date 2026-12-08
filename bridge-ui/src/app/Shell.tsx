/** The frame every page is in: a thin top bar (which repository, which
 * naavik, the pages used least), the pages in tabs in the main area
 * (`PageTabs`), and the tool windows on the edges (`ToolWindowFrame`,
 * `windows`). */

import { Group, Stack, Text, Title } from "@mantine/core";
import { Link } from "@tanstack/react-router";

import { useDomain } from "../api/hooks";
import { LaunchWatches } from "../features/launches/notifications";
import { AppearanceMenu } from "../ui/appearance";
import { ErrorPanel } from "../ui/ErrorPanel";
import { AnchorLink } from "../ui/links";
import { ToolWindowFrame } from "../ui/ToolWindowFrame";
import { PageTabs } from "./PageTabs";
import { TOOL_WINDOWS } from "./windows";

/** Pages opened from the top bar: those used least (the others are tool
 * windows, or opened from them). */
const PAGES = [
  { to: "/annotations", label: "Starred & tagged" },
  { to: "/comparisons", label: "Comparisons" },
] as const;

function TopBar({ repository, version }: { repository?: string; version?: string }) {
  return (
    <Group
      component="header"
      h={40}
      px="md"
      justify="space-between"
      wrap="nowrap"
      style={{ borderBottom: "1px solid var(--mantine-color-default-border)", flexShrink: 0 }}
    >
      <Group gap="lg" wrap="nowrap">
        <AnchorLink to="/campaigns" c="inherit" underline="never">
          <Title order={5}>naavik control room</Title>
        </AnchorLink>
        <Group gap="md" wrap="nowrap" component="nav" aria-label="Pages">
          {PAGES.map((page) => (
            <AnchorLink key={page.to} to={page.to} size="sm" c="dimmed"
              activeProps={{ c: "var(--neon-contrast, var(--mantine-color-text))" }}>
              {page.label}
            </AnchorLink>
          ))}
        </Group>
      </Group>
      <Group gap="xs" wrap="nowrap" miw={0}>
        {repository && (
          <Text size="xs" c="dimmed" truncate>
            {repository} · naavik {version}
          </Text>
        )}
        <AppearanceMenu />
      </Group>
    </Group>
  );
}

export function Shell() {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  if (meta.error) {
    return (
      <Stack p="md">
        <TopBar />
        <ErrorPanel error={meta.error} title="Could not reach the bridge" />
      </Stack>
    );
  }
  return (
    <ToolWindowFrame windows={TOOL_WINDOWS} header={<TopBar repository={meta.data?.repository} version={meta.data?.naavik_version} />}>
      <PageTabs />
      <LaunchWatches />
    </ToolWindowFrame>
  );
}

export function NotFound() {
  return (
    <Stack>
      <Title order={3}>No such page</Title>
      <Text size="sm">
        The control room has <Link to="/campaigns">campaigns</Link>, <Link to="/missions">missions</Link>, <Link to="/launches">launches</Link>,{" "}
        <Link to="/configs">session files</Link> and <Link to="/operations">action history</Link>. The tool windows on the
        edges open them too.
      </Text>
    </Stack>
  );
}
