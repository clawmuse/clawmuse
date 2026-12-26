import { useMemo } from "react";
import type {
  SidebarProjectEntry,
  SidebarWorkspacePlacement,
  SidebarStateBucket,
} from "@/hooks/sidebar-workspaces-view-model";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";

export interface SidebarGroupItem {
  serverId: string;
  workspaceId: string;
}

export interface SidebarGroupVisibilityInput<T> {
  items: readonly T[];
  expanded: boolean;
  policy: SidebarGroupVisibilityPolicy<T>;
  /** The workspace the group's rows highlight as selected. Null when no row can be selected. */
  selection: ActiveWorkspaceSelection | null;
}

export interface SidebarGroupVisibility<T> {
  /**
   * The open workspace when the collapsed limit would hide it. Rendered before `visibleItems`,
   * out of group order, outside any drag list. Never also present in `visibleItems`.
   */
  leadingItem: T | null;
  visibleItems: T[];
  canToggle: boolean;
}

export type SidebarGroupVisibilityPolicy<T> =
  | { kind: "pinned" }
  | { kind: "workspaces"; getStatusBucket: (item: T) => SidebarStateBucket };

export type SidebarRowVisibility<Row, Order = unknown> =
  | {
      kind: "all";
      items: readonly Row[];
      order: Order | null;
      listTestID: string;
    }
  | {
      kind: "collapsed";
      /** Rows hidden under this collapsed header; if active, the matching row peeks as leading. */
      hiddenItems: readonly Row[];
      leadingListTestID?: string;
    }
  | {
      kind: "truncated";
      expanded: boolean;
      /** Full ordered rows in this section (shown when expanded or sole overflow is active). */
      allItems: readonly Row[];
      /** Baseline rows always visible above "Show more". */
      baselineItems: readonly Row[];
      /** Overflow rows hidden behind "Show more" unless expanded or active. Non-empty. */
      overflowItems: readonly Row[];
      order: Order | null;
      listTestID: string;
      moreTestID: string;
    };

export interface ResolvedSidebarRowVisibility<Row, Order = unknown> {
  leading: Row | null;
  items: readonly Row[];
  order: Order | null;
  listTestID: string | null;
  leadingListTestID?: string;
  more: { expanded: boolean; hiddenCount: number; testID: string } | null;
}

const EMPTY_ROWS: readonly never[] = [];

const EMPTY_RESOLVED_VISIBILITY: ResolvedSidebarRowVisibility<never, never> = {
  leading: null,
  items: EMPTY_ROWS,
  order: null,
  listTestID: null,
  more: null,
};

// A placement can outrun its entry: a retained sidebar that is inactive (compact layout with the
// sidebar closed) or still waiting for sessions keeps an empty entry map. A missing entry renders
// no row, so it counts as Done and claims no slot past the limit.
export function createWorkspaceVisibilityPolicy<T extends { workspaceKey: string }>(
  entriesByKey: ReadonlyMap<string, { statusBucket: SidebarStateBucket }>,
): SidebarGroupVisibilityPolicy<T> {
  return {
    kind: "workspaces",
    getStatusBucket: (item) => entriesByKey.get(item.workspaceKey)?.statusBucket ?? "done",
  };
}

/**
 * Partitions a section's items once at projection time using the pinned (20) / workspace (7)
 * baseline cap and the non-`"done"` baseline exception, keeping selection independent so
 * highlight changes never force re-partitioning.
 */
export function partitionSidebarGroupRows<Item, Row, Order>(args: {
  items: readonly Item[];
  collapsed: boolean;
  expanded: boolean;
  policy: SidebarGroupVisibilityPolicy<Item>;
  toRow: (item: Item) => Row | null;
  order: Order | null;
  listTestID: string;
  moreTestID: string;
  leadingListTestID?: string;
}): SidebarRowVisibility<Row, Order> {
  const {
    items,
    collapsed,
    expanded,
    policy,
    toRow,
    order,
    listTestID,
    moreTestID,
    leadingListTestID,
  } = args;

  if (collapsed) {
    const hiddenItems: Row[] = [];
    for (const item of items) {
      const row = toRow(item);
      if (row) hiddenItems.push(row);
    }
    return {
      kind: "collapsed",
      hiddenItems: hiddenItems.length > 0 ? hiddenItems : EMPTY_ROWS,
      leadingListTestID,
    };
  }

  const limit = policy.kind === "pinned" ? 20 : 7;
  const allItems: Row[] = [];
  const baselineItems: Row[] = [];
  const overflowItems: Row[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const inBaseline =
      index < limit || (policy.kind === "workspaces" && policy.getStatusBucket(item) !== "done");
    const row = toRow(item);
    if (!row) continue;
    allItems.push(row);
    if (inBaseline) {
      baselineItems.push(row);
    } else {
      overflowItems.push(row);
    }
  }

  if (overflowItems.length === 0) {
    return {
      kind: "all",
      items: allItems.length > 0 ? allItems : EMPTY_ROWS,
      order,
      listTestID,
    };
  }

  return {
    kind: "truncated",
    expanded,
    allItems,
    baselineItems,
    overflowItems,
    order,
    listTestID,
    moreTestID,
  };
}

function isOpenWorkspace(
  item: SidebarGroupItem,
  selection: ActiveWorkspaceSelection | null,
): boolean {
  return (
    selection !== null &&
    item.serverId === selection.serverId &&
    item.workspaceId === selection.workspaceId
  );
}

export function selectSidebarGroupVisibility<T extends SidebarGroupItem>(
  input: SidebarGroupVisibilityInput<T>,
): SidebarGroupVisibility<T> {
  const { items, expanded, policy, selection } = input;
  const limit = policy.kind === "pinned" ? 20 : 7;
  const baseline: T[] = [];
  let leadingItem: T | null = null;
  let canToggle = false;

  items.forEach((item, index) => {
    const inBaseline =
      index < limit || (policy.kind === "workspaces" && policy.getStatusBucket(item) !== "done");
    if (inBaseline) {
      baseline.push(item);
    } else if (leadingItem === null && isOpenWorkspace(item, selection)) {
      leadingItem = item;
    } else {
      canToggle = true;
    }
  });

  if (expanded || !canToggle) {
    return { leadingItem: null, visibleItems: items.slice(), canToggle };
  }

  return {
    leadingItem,
    visibleItems: baseline,
    canToggle,
  };
}

const PINNED_POLICY = { kind: "pinned" } as const;

interface LimitedSidebarGroupInput<T> {
  items: readonly T[];
  selection: ActiveWorkspaceSelection | null;
  /**
   * Whether the user revealed the whole group. The caller owns it: a native drop remounts the
   * rows it moved, and a reveal held inside a row would reset with them.
   */
  expanded: boolean;
  policy?: SidebarGroupVisibilityPolicy<T>;
}

export function useLimitedSidebarGroup<T extends SidebarGroupItem>({
  items,
  selection,
  expanded,
  policy = PINNED_POLICY,
}: LimitedSidebarGroupInput<T>): SidebarGroupVisibility<T> {
  return useMemo(
    () => selectSidebarGroupVisibility({ items, expanded, policy, selection }),
    [expanded, items, policy, selection],
  );
}

export type SidebarProjectRow =
  | { kind: "project"; project: SidebarProjectEntry }
  | { kind: "workspace"; workspace: SidebarWorkspacePlacement; first: boolean; last: boolean }
  | { kind: "toggle"; projectKey: string; expanded: boolean };

// Window the actual rendered rows, including long expanded groups, in the same
// FlatList. Nesting another list in a project cell blocks later projects on iOS.
export function buildSidebarProjectRows(input: {
  projects: readonly SidebarProjectEntry[];
  entries: ReadonlyMap<string, { statusBucket: SidebarStateBucket }>;
  collapsed: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  selection: ActiveWorkspaceSelection | null;
}): SidebarProjectRow[] {
  const rows: SidebarProjectRow[] = [];
  const policy = createWorkspaceVisibilityPolicy<SidebarWorkspacePlacement>(input.entries);
  for (const project of input.projects) {
    rows.push({ kind: "project", project });
    if (!project.workspaces.length || input.collapsed.has(project.viewKey)) continue;
    const expanded = input.expanded.has(project.viewKey);
    const { leadingItem, visibleItems, canToggle } = selectSidebarGroupVisibility({
      items: project.workspaces,
      policy,
      selection: input.selection,
      expanded,
    });
    if (leadingItem)
      rows.push({ kind: "workspace", workspace: leadingItem, first: true, last: false });
    visibleItems.forEach((workspace, index) => {
      rows.push({
        kind: "workspace",
        workspace,
        first: !leadingItem && index === 0,
        last: !canToggle && index === visibleItems.length - 1,
      });
    });
    if (canToggle) rows.push({ kind: "toggle", projectKey: project.viewKey, expanded });
  }
  return rows;
}

export function sidebarProjectRowKey(row: SidebarProjectRow): string {
  if (row.kind === "workspace") return "workspace:" + row.workspace.workspaceKey;
  if (row.kind === "toggle") return "toggle:" + row.projectKey;
  return "project:" + row.project.viewKey;
}

/**
 * Resolves a partitioned section's visible rows, collapsed peek, promoted overflow leader, and
 * "Show more" state against `activeSelectionKey` without touching structural placement.
 */
export function resolveSidebarGroupVisibility<Row extends { key: string }, Order>(
  rows: SidebarRowVisibility<Row, Order> | null,
  activeSelectionKey: string | null,
): ResolvedSidebarRowVisibility<Row, Order> {
  if (rows === null) {
    return EMPTY_RESOLVED_VISIBILITY;
  }
  switch (rows.kind) {
    case "all":
      return {
        leading: null,
        items: rows.items,
        order: rows.order,
        listTestID: rows.listTestID,
        more: null,
      };
    case "collapsed": {
      const leading =
        activeSelectionKey !== null
          ? (rows.hiddenItems.find((row) => row.key === activeSelectionKey) ?? null)
          : null;
      return {
        leading,
        items: EMPTY_ROWS,
        order: null,
        listTestID: null,
        leadingListTestID: rows.leadingListTestID,
        more: null,
      };
    }
    case "truncated": {
      const matchedOverflow =
        activeSelectionKey !== null
          ? (rows.overflowItems.find((row) => row.key === activeSelectionKey) ?? null)
          : null;
      const hiddenCount = rows.overflowItems.length - (matchedOverflow ? 1 : 0);
      const canToggle = hiddenCount > 0;
      if (rows.expanded || !canToggle) {
        return {
          leading: null,
          items: rows.allItems,
          order: rows.order,
          listTestID: rows.listTestID,
          more: canToggle
            ? { expanded: rows.expanded, hiddenCount, testID: rows.moreTestID }
            : null,
        };
      }
      return {
        leading: matchedOverflow,
        items: rows.baselineItems,
        order: rows.order,
        listTestID: rows.listTestID,
        more: { expanded: false, hiddenCount, testID: rows.moreTestID },
      };
    }
  }
}
