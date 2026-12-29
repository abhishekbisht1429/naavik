/** A tree to read, always open: each node a label and its children, drawn as nested lists with
 * connector lines (nothing collapses or is picked). What a mission's job makes, say. */

import type { ReactNode } from "react";

import "./StaticTree.css";

export interface StaticTreeNode {
  /** Unique among its siblings. */
  key: string;
  label: ReactNode;
  children?: StaticTreeNode[];
  /** Names the node for assistive technology and tests (its label's text when not given). */
  ariaLabel?: string;
}

function Branches({ nodes }: { nodes: StaticTreeNode[] }) {
  return (
    <ul className="static-tree-branches">
      {nodes.map((node) => (
        <li key={node.key} className="static-tree-node" aria-label={node.ariaLabel}>
          <div className="static-tree-label">{node.label}</div>
          {node.children && node.children.length > 0 && <Branches nodes={node.children} />}
        </li>
      ))}
    </ul>
  );
}

/** `nodes` as one tree, named `label`. */
export function StaticTree({ nodes, label }: { nodes: StaticTreeNode[]; label: string }) {
  return (
    <div className="static-tree" aria-label={label}>
      <Branches nodes={nodes} />
    </div>
  );
}
