/** A vertical tab list beside what it chooses between (inside a vertical `Tabs`), each tab with its
 * count; it collapses to a narrow strip (each tab's initial and count, its name on hover), and stays
 * as last left wherever side tabs are shown. */

import { ActionIcon, Badge, Tabs, Tooltip } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand } from "@tabler/icons-react";

export interface SideTab {
  value: string;
  label: string;
  count: number;
}

export function SideTabList({ tabs, label, width = 170 }: {
  tabs: SideTab[];
  /** Its accessible name. */
  label?: string;
  /** How wide it is, open. */
  width?: number;
}) {
  const [collapsed, setCollapsed] = useLocalStorage({ key: "naavik.side-tabs.collapsed", defaultValue: false, getInitialValueInEffect: false });
  const toggle = (
    <Tooltip label={collapsed ? "Expand the side tabs" : "Collapse the side tabs"}>
      <ActionIcon variant="subtle" size="sm" color="gray" aria-label={collapsed ? "Expand the side tabs" : "Collapse the side tabs"}
        aria-expanded={!collapsed} onClick={() => setCollapsed((shut) => !shut)} style={{ alignSelf: collapsed ? "center" : "flex-end" }}>
        {collapsed ? <IconLayoutSidebarLeftExpand size={16} /> : <IconLayoutSidebarLeftCollapse size={16} />}
      </ActionIcon>
    </Tooltip>
  );
  return (
    <Tabs.List w={collapsed ? 52 : width} aria-label={label} style={{ flexShrink: 0, transition: "width 120ms ease" }}>
      {toggle}
      {tabs.map((tab) => collapsed
        ? (
          <Tooltip key={tab.value} label={`${tab.label} (${tab.count})`} position="right">
            <Tabs.Tab value={tab.value} aria-label={`${tab.label} ${tab.count}`} px={4} style={{ justifyContent: "center" }}>
              {tab.label.charAt(0)}<sub style={{ marginLeft: 2, opacity: 0.8 }}>{tab.count}</sub>
            </Tabs.Tab>
          </Tooltip>
        )
        : (
          <Tabs.Tab key={tab.value} value={tab.value} rightSection={<Badge size="xs" variant="default">{tab.count}</Badge>}>
            {tab.label}
          </Tabs.Tab>
        ))}
    </Tabs.List>
  );
}
