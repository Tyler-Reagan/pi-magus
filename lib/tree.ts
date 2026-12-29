/**
 * Pure session-tree model for the branch view.
 *
 * The session is reduced to turns (your message + the agent's last text
 * reply). At each split, the most recently used side continues its branch;
 * the others become child branches split off at the turn they branched from.
 */

export type Turn = {
  entry: any;
  parent?: Turn;
  children: Turn[];
  tip: string;
  latest: number;
};

export type Branch = {
  id: string;
  turns: Turn[];
  from?: Turn;
  parent?: Branch;
  /** 1-based index of the turn in the parent branch this branch split after. */
  splitIndex?: number;
  children: Branch[];
  latest: number;
};

export type Row = { branch: Branch; prefix: string };

/** Nerd Font branch/split icon, or "" when icons are off. */
export function branchIcon(hasParent: boolean | undefined, nerd: boolean): string {
  if (!nerd) return "";
  return hasParent ? "\uF126" : "\uE0A0";
}

/** Entries come in the order they were written, so parents always precede children. */
export function readTurns(entries: any[]): { roots: Turn[]; owner: Map<string, Turn> } {
  const roots: Turn[] = [];
  const owner = new Map<string, Turn>();
  entries.forEach((entry, order) => {
    const parent = entry.parentId ? owner.get(entry.parentId) : undefined;
    if (entry.type === "message" && entry.message.role === "user") {
      const turn: Turn = { entry, parent, children: [], tip: entry.id, latest: order };
      (parent?.children ?? roots).push(turn);
      owner.set(entry.id, turn);
    } else if (parent) {
      parent.tip = entry.id;
      owner.set(entry.id, parent);
    }
    // only conversation counts as using a branch, not labels or extensions' bookkeeping
    if (entry.type === "message" && entry.message.role !== "system")
      for (let t = owner.get(entry.id); t; t = t.parent) t.latest = order;
  });
  return { roots, owner };
}

export function readBranches(roots: Turn[]): Branch[] {
  const top: Branch[] = [];
  const add = (start: Turn, parent: Branch | undefined, from: Turn | undefined): Branch => {
    const branch: Branch = { id: start.entry.id, turns: [], from, parent, children: [], latest: start.latest };
    if (parent) parent.children.push(branch);
    else top.push(branch);
    const sides: { start: Turn; from: Turn }[] = [];
    const pickNext = (options: Turn[], at: Turn) => {
      let next = options[0];
      for (const o of options) if (o.latest > next.latest) next = o;
      for (const o of options) if (o !== next) sides.push({ start: o, from: at });
      return next;
    };
    let turn: Turn | undefined = start;
    while (turn) {
      branch.turns.push(turn);
      branch.latest = Math.max(branch.latest, turn.latest);
      turn = turn.children.length ? pickNext(turn.children, turn) : undefined;
    }
    for (const side of sides) {
      const child = add(side.start, branch, side.from);
      child.splitIndex = branch.turns.indexOf(side.from) + 1;
    }
    branch.children.sort((a, b) => (a.splitIndex ?? 0) - (b.splitIndex ?? 0) || b.latest - a.latest);
    return branch;
  };
  for (const root of [...roots].sort((a, b) => b.latest - a.latest)) add(root, undefined, undefined);
  return top;
}

export function allBranches(top: Branch[]): Branch[] {
  const out: Branch[] = [];
  const walk = (branch: Branch) => {
    out.push(branch);
    branch.children.forEach(walk);
  };
  top.forEach(walk);
  return out;
}

/**
 * Collapse every branch with children unless it lies on one of the open paths.
 */
export function defaultCollapsed(top: Branch[], open: (Branch | undefined)[]): Set<string> {
  const openIds = new Set<string>();
  for (const branch of open)
    for (let x = branch; x; x = x.parent) if (x.children.length) openIds.add(x.id);
  const collapsed = new Set<string>();
  for (const branch of allBranches(top))
    if (branch.children.length && !openIds.has(branch.id)) collapsed.add(branch.id);
  return collapsed;
}

/**
 * Flatten branches to display rows with box-drawing hierarchy prefixes.
 * `include` prunes the tree for search; connectors are recomputed over the
 * rows that remain, so a pruned sibling doesn't leave a dangling `├─`.
 */
export function rowsOf(
  top: Branch[],
  collapsed: Set<string> = new Set(),
  include?: (branch: Branch) => boolean,
): Row[] {
  const rows: Row[] = [];
  const visit = (branch: Branch, prefix: string, last: boolean, root: boolean) => {
    if (include && !include(branch)) return;
    const rowPrefix = root ? "" : prefix + (last ? "└─ " : "├─ ");
    rows.push({ branch, prefix: rowPrefix });
    if (collapsed.has(branch.id)) return;
    const children = include ? branch.children.filter(include) : branch.children;
    const childPrefix = root ? "" : prefix + (last ? "   " : "│  ");
    children.forEach((child, i) => visit(child, childPrefix, i === children.length - 1, false));
  };
  top.forEach((branch) => visit(branch, "", true, true));
  return rows;
}
