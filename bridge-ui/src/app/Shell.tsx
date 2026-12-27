/** The frame every page is in: a thin top bar (the project's name, which
 * naavik, the pages used least), the pages in tabs in the main area
 * (`PageTabs`), and the tool windows on the edges (`ToolWindowFrame`,
 * `windows`). */

import { Group, Stack, Text, Title } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";

import { useChangedElsewhere, useDomain } from "../api/hooks";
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
  { to: "/campaigns", label: "Campaigns" },
  { to: "/annotations", label: "Starred & tagged" },
  { to: "/comparisons", label: "Comparisons" },
  { to: "/deleted", label: "Deleted" },
] as const;

/** A project's name: the folder of the repository the bridge serves. */
function projectName(repository: string): string {
  const folders = repository.split(/[\\/]+/).filter(Boolean);
  return folders[folders.length - 1] ?? repository;
}

/** The top bar: the project's name (its repository's folder; "naavik" until the bridge says it), which the
 * browser tab's title says too, and which naavik, the full path on hover. */
function TopBar({ repository, version }: { repository?: string; version?: string }) {
  const name = repository ? projectName(repository) : "naavik";
  useEffect(() => {
    if (repository) document.title = `${projectName(repository)} · naavik`;
  }, [repository]);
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
        <AnchorLink to="/" c="inherit" underline="never">
          <Title order={5} title={repository}>{name}</Title>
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
        {version && (
          <Text size="xs" c="dimmed" truncate title={repository}>
            naavik {version}
          </Text>
        )}
        <AppearanceMenu />
      </Group>
    </Group>
  );
}

export function Shell() {
  const meta = useDomain("/api/v1/meta", {}, { staleTime: Infinity });
  // What another tab of the control room changes is asked for again here too.
  useChangedElsewhere();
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
