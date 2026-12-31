/** A tree's shape and its layout, whatever it is a tree of: a node per value of a level, the leaves its runs
 * (keys); laid out left to right, a column per depth, a row per leaf shown (or per closed node, standing for
 * what is under it), each parent at the middle of its children's rows. Pure: drawn by `TreeBody`. */

export interface TreeNode {
  /** Unique in the tree: the path of `level=value` from the root. */
  id: string;
  /** What its level is (a setting, "job", "recipe"); null for the root and for a leaf of its own. */
  level: string | null;
  /** Its value of its level, as said ("0.1"); the tree's name for the root; a run's key for a leaf of its own. */
  label: string;
  /** Its value whole, where its label is a name for it (a checkpoint's path). */
  whole?: string;
  depth: number;
  children: TreeNode[];
  /** Every run under it (keys), in the order of the tree. */
  runs: string[];
  /** A leaf's run; null for a node with children. */
  run: string | null;
}

/** The order of the levels after `level` is moved to place `to` among `levels` (the levels shown, in their
 * order): what `experimentTree` takes as `order`. */
export function movedLevel(levels: readonly string[], level: string, to: number): string[] {
  const rest = levels.filter((each) => each !== level);
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), level, ...rest.slice(at)];
}

/** Only the root open: "Collapse all". */
export function collapsed(root: TreeNode): Set<string> {
  return new Set([root.id]);
}

/** Every node with children, open: "Expand all". */
export function allExpanded(root: TreeNode): Set<string> {
  const ids = new Set<string>();
  const walk = (node: TreeNode) => {
    if (node.children.length === 0) return;
    ids.add(node.id);
    node.children.forEach(walk);
  };
  walk(root);
  return ids;
}

export interface Placed {
  node: TreeNode;
  /** Its row (a fraction for a parent: the middle of its children's rows). */
  y: number;
  /** The rows its shown descendants span [first, last] (its own row for a row). */
  span: [number, number];
}

export interface TreeLayout {
  /** Each shown node, parents before their children. */
  nodes: Placed[];
  /** The rows, top down: a leaf, or a collapsed node standing for its runs. */
  rows: TreeNode[];
  /** How many depths are shown (columns of the tree). */
  depth: number;
  /** Each shown depth's level name, when every node shown there has the same level (null: they differ). */
  levels: (string | null)[];
}

/** The tree laid out with `expanded` nodes open: a row per leaf or collapsed node, parents centred on
 * their children. */
export function treeLayout(root: TreeNode, expanded: ReadonlySet<string>): TreeLayout {
  const nodes: Placed[] = [];
  const rows: TreeNode[] = [];
  let depth = 0;
  const levels = new Map<number, Set<string | null>>();
  const place = (node: TreeNode): Placed => {
    depth = Math.max(depth, node.depth);
    if (node.depth > 0) levels.set(node.depth, (levels.get(node.depth) ?? new Set()).add(node.level));
    const at = nodes.length;
    nodes.push(undefined as unknown as Placed);
    let placed: Placed;
    if (node.children.length === 0 || !expanded.has(node.id)) {
      rows.push(node);
      placed = { node, y: rows.length - 1, span: [rows.length - 1, rows.length - 1] };
    } else {
      const children = node.children.map(place);
      const first = children[0]!;
      const last = children.at(-1)!;
      placed = { node, y: (first.y + last.y) / 2, span: [first.span[0], last.span[1]] };
    }
    nodes[at] = placed;
    return placed;
  };
  place(root);
  const shownLevels = Array.from({ length: depth + 1 }, (_, at) => {
    if (at === 0) return null;
    const seen = levels.get(at);
    return seen && seen.size === 1 ? [...seen][0]! : null;
  });
  return { nodes, rows, depth, levels: shownLevels };
}

/** Where a node's label is drawn so it stays in view: its row, moved inside the shown part of its span
 * (rows [top, bottom]) when its row is scrolled away but some of its children are not. */
export function labelRow(placed: Placed, top: number, bottom: number): number {
  const [first, last] = placed.span;
  if (last < top || first > bottom) return placed.y;
  return Math.min(Math.max(placed.y, Math.max(first, top)), Math.min(last, bottom));
}

/** Each node's parent (the root has none). */
export function parents(root: TreeNode): Map<string, TreeNode> {
  const found = new Map<string, TreeNode>();
  const walk = (node: TreeNode) => node.children.forEach((child) => {
    found.set(child.id, node);
    walk(child);
  });
  walk(root);
  return found;
}
