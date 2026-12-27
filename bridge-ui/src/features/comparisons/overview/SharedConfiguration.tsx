/** What the ring's hub ("shared") opens beside it, in the selected configuration's place: everything the mission's
 * configurations are made of, as one tree. A fold per component (the session's own entries first) with how many
 * settings it has; under it its settings nested by their path, each with the value every configuration has and,
 * quietly, where it comes from (a default dim); a setting they differ in is in its place, marked as varying, with
 * its values in short. A long tree starts folded but for the components with a varying setting, and has a filter. */

import { TextInput } from "@mantine/core";
import { useId, useMemo, useState } from "react";

import { useKept, useRemembered } from "../../../ui/kept";
import { StaticTree, type StaticTreeNode } from "../../../ui/StaticTree";
import { plural } from "../../missions/describe";
import { FoldButton, PanelBody } from "./PanelFold";
import { type Overview, overviewKey } from "./overview";
import { type ComponentGroup, countsText, matching, settingCount, type SettingNode, sharedTree } from "./sharedConfiguration";

import "./sharedConfiguration.css";

export interface SharedProps {
  overview: Overview;
  /** Folds the panel to the ring's side (none: it has no such control here). */
  onFold?: () => void;
}

export function SharedConfiguration({ overview, onFold }: SharedProps) {
  const tree = useMemo(() => sharedTree(overview), [overview]);
  const kept = overviewKey(overview);
  // Which components are open, where the reader set it: how the panel is looked at, the next visit too.
  const [set, setSet] = useRemembered<Record<string, boolean>>(`missionOverview:sharedOpen:${kept}`, {});
  const [filter, setFilter] = useKept(`missionOverview:sharedFilter:${kept}`, "");
  // While filtering, every component with a match is open; those the reader shuts meanwhile, until the filter changes.
  const [shut, setShut] = useState<readonly string[]>([]);
  const wanted = tree.long ? filter.trim().toLowerCase() : "";
  const groups = tree.groups.map((group) => ({ group, nodes: matching(group.nodes, wanted) }))
    .filter(({ group, nodes }) => !wanted || nodes.length > 0 || group.name.toLowerCase().includes(wanted));
  const isOpen = (group: ComponentGroup) => (wanted ? !shut.includes(group.key) : set[group.key] ?? group.open);
  const toggle = (group: ComponentGroup) => {
    if (wanted) setShut((was) => (was.includes(group.key) ? was.filter((key) => key !== group.key) : [...was, group.key]));
    else setSet((was) => ({ ...was, [group.key]: !(was[group.key] ?? group.open) }));
  };

  return (
    <section className="mo-panel mo-shared" aria-label="What every configuration is made of" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="mo-panel-head">
        <span className="mo-title">Shared · the whole configuration</span>
        <span className="mo-note" style={{ flex: 1 }} aria-label="Its counts">{countsText(tree)}</span>
        {onFold && <FoldButton onFold={onFold} />}
      </div>
      <div className="mo-dim mo-shared-files" aria-label="Its session files">
        {tree.files.length ? <>session file{tree.files.length > 1 ? "s" : ""}: <span className="mo-mono">{tree.files.join(", ")}</span></> : "no session file is known"}
        {!overview.defaults_filled && <> · defaults could not be filled in: a setting nobody wrote is not listed</>}
      </div>
      {tree.long && (
        <TextInput size="xs" type="search" placeholder={`Filter its ${tree.settings} settings: an address, a value`} aria-label="Filter the settings"
          value={filter} onChange={(event) => { setFilter(event.currentTarget.value); setShut([]); }} />
      )}
      <PanelBody label="Its components and their settings">
        {tree.groups.length === 0 ? (
          <span className="mo-dim" style={{ fontSize: 12.5 }}>No setting is known: the sessions of its configurations could not be read.</span>
        ) : groups.length === 0 ? (
          <span className="mo-dim" style={{ fontSize: 12.5 }}>no setting has “{filter.trim()}” in its address or its value</span>
        ) : (
          <div className="mo-shared-groups">
            {groups.map(({ group, nodes }) => (
              <Component key={group.key} group={group} nodes={nodes} filtered={!!wanted} open={isOpen(group)} onToggle={() => toggle(group)} />
            ))}
          </div>
        )}
      </PanelBody>
    </section>
  );
}

/** A component: its fold (its name, what is known of it, its counts), and open, its settings as a tree. */
function Component({ group, nodes, filtered, open, onToggle }: {
  group: ComponentGroup; nodes: SettingNode[]; filtered: boolean; open: boolean; onToggle: () => void;
}) {
  const id = useId();
  const shown = settingCount(nodes);
  // A component with no settings of its own has nothing to open: its line says so, and is no control.
  const said = (
    <>
      <span className="mo-shared-caret" aria-hidden>{group.settings === 0 ? "" : open ? "▾" : "▸"}</span>
      <span className="mo-mono mo-shared-component">{group.name}</span>
      {group.implementation && <span className="mo-mono mo-dim" title="The registered component it is">{group.implementation}</span>}
      {group.only && (
        <span className="mo-dim" title="Not every configuration has this component">
          {group.only.length ? `only in ${group.only.slice(0, 4).join(", ")}${group.only.length > 4 ? ` +${group.only.length - 4}` : ""}` : "not in every configuration"}
        </span>
      )}
      <span className="mo-shared-count">
        {group.varying > 0 && <span className="mo-badge">{group.varying} {group.varying === 1 ? "varies" : "vary"}</span>}
        <span className="mo-dim">{filtered ? `${shown} of ${group.settings}` : group.settings ? plural(group.settings, "setting") : "no settings of its own"}</span>
      </span>
    </>
  );
  return (
    <div className="mo-shared-group" role="group" aria-label={group.name}>
      {group.settings === 0 ? <div className="mo-shared-fold" data-empty>{said}</div>
        : <button type="button" className="mo-shared-fold" aria-expanded={open} aria-controls={id} onClick={onToggle}>{said}</button>}
      {open && nodes.length > 0 && (
        <div id={id} className="mo-shared-settings">
          <StaticTree label={`Settings of ${group.name}`} nodes={nodes.map(treeNode)} />
        </div>
      )}
    </div>
  );
}

/** A node as the tree draws it: a mapping its name, a setting its row (named by its address). */
function treeNode(node: SettingNode): StaticTreeNode {
  if ("children" in node) {
    return { key: node.key, label: <span className="mo-mono mo-shared-mapping">{node.name}</span>, children: node.children.map(treeNode) };
  }
  const { setting } = node;
  return {
    key: node.key, ariaLabel: node.address,
    label: (
      <span className="mo-shared-row" data-default={(!setting.varies && setting.default) || undefined} data-varies={setting.varies || undefined}>
        <span className="mo-mono mo-shared-name" title={node.address}>{node.name}</span>
        {setting.varies ? (
          <>
            <span className="mo-shared-value" title={setting.whole}>
              <span className="mo-badge">varies</span>{" "}
              <span className="mo-mono">{setting.values.join(" | ")}{setting.more ? ` +${setting.more}` : ""}</span>
            </span>
            <span className="mo-dim mo-shared-origin">{setting.why}</span>
          </>
        ) : (
          <>
            <span className="mo-mono mo-shared-value" title={setting.whole !== setting.value ? setting.whole : undefined}>{setting.value}</span>
            <span className="mo-dim mo-shared-origin" title={setting.where ?? undefined}>{setting.origin}</span>
          </>
        )}
      </span>
    ),
  };
}
