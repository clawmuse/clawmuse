import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";
import { sortProjectsByLastRun } from "@/projects/workspace-structure";
import equal from "fast-deep-equal";
import type { PrHint } from "@/git/pr-hint";
import { selectPrHintFromStatus } from "@/git/pr-hint";
import { type HostProjectListItem } from "@/projects/host-project-model";
import type { PendingCreateAttempt } from "@/stores/create-flow-store";
import { resolveWorkspaceBranch, type WorkspaceDescriptor } from "@/stores/session-store";
import type {
  WorkspaceStructureHostPlacement,
  WorkspaceStructureProject,
} from "@/projects/workspace-structure";
import { projectNameForWorkspace } from "@/components/sidebar/workspace-meta-row/workspace-meta-facts";
import { aggregateSidebarStateBuckets } from "@/utils/sidebar-agent-state";
import { shortenPath } from "@/utils/shorten-path";
import type { WorkspaceAgentActivity } from "@/utils/workspace-agent-activity";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";

const EMPTY_PROJECTS: SidebarProjectEntry[] = [];
const EMPTY_KEYS: readonly string[] = [];

export type SidebarStateBucket = WorkspaceDescriptor["status"];

export interface SidebarWorkspacePlacement {
  workspaceKey: string;
  serverId: string;
  workspaceId: string;
  /** Null, with the other project fields, when the workspace belongs to no project. */
  projectViewKey: string | null;
  projectName: string | null;
  projectRootPath?: string;
  workspaceDirectory?: string;
  projectKind: WorkspaceStructureProject["projectKind"] | null;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  background?: boolean;
  name: string;
}

export interface SidebarStatusWorkspacePlacement extends SidebarWorkspacePlacement {
  statusBucket: SidebarStateBucket;
  statusEnteredAt: Date | null;
  /** Everything the workspace's agents wait on, from the descriptor. 0 from an older daemon. */
  waitingOn: number;
  /** The workspace's active heartbeats, from the descriptor. 0 from an older daemon. */
  heartbeatCount: number;
}

export interface SidebarWorkspaceEntry extends SidebarStatusWorkspacePlacement {
  // The times the Created and Last prompt sorts order by. Null from a host that predates them.
  createdAt: Date | null;
  lastUserMessageAt: Date | null;
  workspaceDirectory: string;
  workspaceDirectoryLabel: string;
  // Raw user-set title (null when the name is derived from branch/directory).
  // Prefills the rename input and signals whether a reset is available.
  title: string | null;
  pinnedAt?: string | null;
  labels?: string[];
  // Checkout branch (null when not a git checkout or detached HEAD).
  currentBranch: string | null;
  archivingAt: string | null;
  diffStat: { additions: number; deletions: number } | null;
  prHint: PrHint | null;
  archiveHasUncommittedChanges: boolean | null;
  archiveUnpushedCommitCount: number | null;
  scripts: WorkspaceDescriptor["scripts"];
  hasRunningScripts: boolean;
}

export interface SidebarProjectEntry {
  viewKey: string;
  projectName: string;
  projectKind: WorkspaceStructureProject["projectKind"];
  iconWorkingDir: string;
  hosts: WorkspaceStructureHostPlacement[];
  workspaces: SidebarWorkspacePlacement[];
}

export interface SidebarWorkspacePlacementModel {
  /** Every placement: the projects' workspaces, then the ones that belong to no project. */
  workspaces: SidebarWorkspacePlacement[];
  projects: SidebarProjectEntry[];
  /** Workspaces that belong to no project, across every host. */
  unownedWorkspaces: SidebarWorkspacePlacement[];
  projectNamesByViewKey: Map<string, string>;
}

export interface SidebarWorkspaceSession {
  serverId: string;
  workspaces: Map<string, WorkspaceDescriptor>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
}

interface SidebarWorkspaceSessionSource {
  workspaces: Map<string, WorkspaceDescriptor>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
}

export function selectSidebarWorkspaceSessions(
  sessions: Record<string, SidebarWorkspaceSessionSource | undefined>,
  serverIds: readonly string[],
): SidebarWorkspaceSession[] {
  const selected: SidebarWorkspaceSession[] = [];
  for (const serverId of serverIds) {
    const session = sessions[serverId];
    if (!session) {
      continue;
    }
    selected.push({
      serverId,
      workspaces: session.workspaces,
      workspaceAgentActivity: session.workspaceAgentActivity,
    });
  }
  return selected;
}

export function areSidebarWorkspaceSessionsEqual(
  left: readonly SidebarWorkspaceSession[],
  right: readonly SidebarWorkspaceSession[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    const leftSession = left[index];
    const rightSession = right[index];
    if (
      !leftSession ||
      !rightSession ||
      leftSession.serverId !== rightSession.serverId ||
      leftSession.workspaces !== rightSession.workspaces ||
      leftSession.workspaceAgentActivity !== rightSession.workspaceAgentActivity
    ) {
      return false;
    }
  }
  return true;
}

export function createSidebarWorkspaceEntry(input: {
  serverId: string;
  workspace: WorkspaceDescriptor;
  projectViewKey?: string | null;
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
  workspaceAgentActivity?: ReadonlyMap<string, WorkspaceAgentActivity>;
}): SidebarWorkspaceEntry {
  const projectViewKey =
    input.projectViewKey === undefined ? input.workspace.projectId : input.projectViewKey;
  const effectiveStatus = deriveEffectiveWorkspaceStatus(input);
  return {
    workspaceKey: `${input.serverId}:${input.workspace.id}`,
    serverId: input.serverId,
    workspaceId: input.workspace.id,
    projectViewKey,
    projectName: projectNameForWorkspace(input.workspace),
    projectRootPath: input.workspace.projectRootPath ?? undefined,
    workspaceDirectory: input.workspace.workspaceDirectory,
    workspaceDirectoryLabel:
      input.workspace.worktreeSlug ?? shortenPath(input.workspace.workspaceDirectory),
    projectKind: input.workspace.projectKind,
    workspaceKind: input.workspace.workspaceKind,
    background: input.workspace.background,
    name: input.workspace.name,
    title: input.workspace.title ?? null,
    pinnedAt: input.workspace.pinnedAt,
    labels: input.workspace.labels ?? EMPTY_WORKSPACE_LABELS,
    currentBranch: resolveWorkspaceBranch(input.workspace),
    statusBucket: effectiveStatus.status,
    statusEnteredAt: effectiveStatus.enteredAt,
    waitingOn: input.workspace.waitingOn ?? 0,
    heartbeatCount: input.workspace.heartbeatCount ?? 0,
    createdAt: input.workspace.createdAt,
    lastUserMessageAt: input.workspace.lastUserMessageAt,
    archivingAt: input.workspace.archivingAt,
    diffStat: input.workspace.diffStat,
    prHint: selectPrHintFromStatus(
      input.workspace.githubRuntime?.pullRequest,
      input.workspace.forge,
    ),
    archiveHasUncommittedChanges: input.workspace.gitRuntime?.isDirty ?? null,
    archiveUnpushedCommitCount: input.workspace.gitRuntime?.aheadOfOrigin ?? null,
    scripts: input.workspace.scripts,
    hasRunningScripts: input.workspace.scripts.some((script) => script.lifecycle === "running"),
  };
}

const EMPTY_WORKSPACE_LABELS: string[] = [];

export interface ProjectStatusSession {
  workspaces: Map<string, WorkspaceDescriptor>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
}

export function deriveProjectStatusBucket(
  workspaces: readonly SidebarWorkspacePlacement[],
  entries: ReadonlyMap<string, SidebarWorkspaceEntry>,
): SidebarStateBucket {
  return aggregateSidebarStateBuckets(
    workspaces.map(({ workspaceKey }) => entries.get(workspaceKey)?.statusBucket ?? "done"),
  );
}

/**
 * What a host-strip chip says about one host: how many of its workspaces are running and whether
 * any is blocked on the user. Reads the host's whole session rather than the sidebar's placements,
 * because the strip has to report hosts the host filter is currently hiding.
 */
export interface SidebarHostActivity {
  running: number;
  needsInput: boolean;
}

export function deriveSidebarHostActivity(input: {
  serverId: string;
  session: ProjectStatusSession | undefined;
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
}): SidebarHostActivity {
  let running = 0;
  let needsInput = false;
  if (!input.session) return { running, needsInput };
  for (const workspace of input.session.workspaces.values()) {
    if (workspace.archivingAt) continue;
    const { status } = deriveEffectiveWorkspaceStatus({
      serverId: input.serverId,
      workspace,
      pendingCreateAttempts: input.pendingCreateAttempts,
      workspaceAgentActivity: input.session.workspaceAgentActivity,
    });
    if (status === "running") running += 1;
    if (status === "needs_input") needsInput = true;
  }
  return { running, needsInput };
}

/**
 * What a project-strip chip says about one project: how many of its workspaces are running and
 * whether any is blocked on the user. Reads the project's workspaces directly from session state
 * so chips for projects outside the active project filter keep their status indicators live.
 */
export function deriveSidebarProjectActivity(input: {
  project: SidebarProjectEntry;
  sessionsByServerId: ReadonlyMap<string, ProjectStatusSession>;
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
  showBackground?: boolean;
}): SidebarHostActivity {
  let running = 0;
  let needsInput = false;
  for (const placement of input.project.workspaces) {
    if (!input.showBackground && placement.background) continue;
    const session = input.sessionsByServerId.get(placement.serverId);
    if (!session) continue;
    const workspace = session.workspaces.get(placement.workspaceId);
    if (!workspace || workspace.archivingAt) continue;
    if (!input.showBackground && workspace.background) continue;
    const { status } = deriveEffectiveWorkspaceStatus({
      serverId: placement.serverId,
      workspace,
      pendingCreateAttempts: input.pendingCreateAttempts,
      workspaceAgentActivity: session.workspaceAgentActivity,
    });
    if (status === "running") running += 1;
    if (status === "needs_input") needsInput = true;
  }
  return { running, needsInput };
}

function isHostProjectList(
  input: SidebarPlacementStructure | readonly HostProjectListItem[],
): input is readonly HostProjectListItem[] {
  return Array.isArray(input);
}

/** Reuse the sorted placement model while the immutable directory snapshot is alive. */
export function createSidebarWorkspacePlacementSelector(): (
  input: SidebarPlacementStructure | readonly HostProjectListItem[],
) => SidebarWorkspacePlacementModel {
  const models = new WeakMap<
    readonly HostProjectListItem[],
    {
      unownedWorkspaceKeys: readonly string[];
      serverIds: readonly string[];
      model: SidebarWorkspacePlacementModel;
    }
  >();
  let previous: SidebarWorkspacePlacementModel | null = null;
  return (input) => {
    const isArray = isHostProjectList(input);
    const structure: SidebarPlacementStructure = isArray
      ? { projects: input, unownedWorkspaceKeys: EMPTY_KEYS, serverIds: EMPTY_KEYS }
      : input;
    // A host switch recreates the ID array. Only loose rows need the IDs to
    // disambiguate host prefixes, and their keys can change independently.
    const cached = models.get(structure.projects);
    if (
      cached &&
      ((structure.unownedWorkspaceKeys.length === 0 && cached.unownedWorkspaceKeys.length === 0) ||
        (cached.unownedWorkspaceKeys === structure.unownedWorkspaceKeys &&
          equal(cached.serverIds, structure.serverIds)))
    ) {
      previous = cached.model;
      return cached.model;
    }
    const next = buildSidebarWorkspacePlacementModel({
      ...structure,
      projects: sortProjectsByLastRun(structure.projects),
    });
    const previousProjects = new Map(
      previous?.projects.map((project) => [project.viewKey, project]),
    );
    const previousWorkspaces = new Map(
      previous?.workspaces.map((workspace) => [workspace.workspaceKey, workspace]),
    );
    next.projects = next.projects.map((project) => {
      const prior = previousProjects.get(project.viewKey);
      if (prior && equal(prior, project)) return prior;
      project.workspaces = project.workspaces.map((workspace) => {
        const priorWorkspace = previousWorkspaces.get(workspace.workspaceKey);
        return priorWorkspace && equal(priorWorkspace, workspace) ? priorWorkspace : workspace;
      });
      return project;
    });
    const unownedWorkspaces = next.unownedWorkspaces.map((workspace) => {
      const priorWorkspace = previousWorkspaces.get(workspace.workspaceKey);
      return priorWorkspace && equal(priorWorkspace, workspace) ? priorWorkspace : workspace;
    });
    next.unownedWorkspaces =
      previous && equal(previous.unownedWorkspaces, unownedWorkspaces)
        ? previous.unownedWorkspaces
        : unownedWorkspaces;
    next.workspaces = [
      ...next.projects.flatMap((project) => project.workspaces),
      ...next.unownedWorkspaces,
    ];
    models.set(structure.projects, {
      unownedWorkspaceKeys: structure.unownedWorkspaceKeys,
      serverIds: structure.serverIds,
      model: next,
    });
    previous = next;
    return next;
  };
}

export interface SidebarPlacementStructure {
  projects: readonly HostProjectListItem[];
  unownedWorkspaceKeys: readonly string[];
  /** The hosts the keys come from, so a key splits into its host and workspace id. */
  serverIds: readonly string[];
}

export function buildSidebarWorkspacePlacementModel(
  input: SidebarPlacementStructure,
): SidebarWorkspacePlacementModel {
  const projects = buildSidebarProjectsFromHostProjects({ projects: input.projects });
  const unownedWorkspaces = input.unownedWorkspaceKeys.map((workspaceKey) =>
    createUnownedWorkspacePlacement({ workspaceKey, serverIds: input.serverIds }),
  );
  return {
    projects,
    unownedWorkspaces,
    workspaces: [...projects.flatMap((project) => project.workspaces), ...unownedWorkspaces],
    projectNamesByViewKey: new Map(
      projects.map((project) => [project.viewKey, project.projectName]),
    ),
  };
}

function createUnownedWorkspacePlacement(input: {
  workspaceKey: string;
  serverIds: readonly string[];
}): SidebarWorkspacePlacement {
  const identity = resolveWorkspaceKeyIdentity({
    serverIds: input.serverIds,
    workspaceKey: input.workspaceKey,
  });
  return {
    workspaceKey: identity.workspaceKey,
    serverId: identity.serverId,
    workspaceId: identity.workspaceId,
    projectViewKey: null,
    projectName: null,
    workspaceDirectory: undefined,
    projectKind: null,
    workspaceKind: "directory",
    name: identity.workspaceId,
  };
}

function createStructuralWorkspaceEntry(input: {
  project: HostProjectListItem;
  workspaceKey: string;
}): SidebarWorkspacePlacement {
  const identity = resolveWorkspaceKeyIdentity({
    serverIds: input.project.hosts.map((host) => host.serverId),
    workspaceKey: input.workspaceKey,
  });

  return {
    workspaceKey: identity.workspaceKey,
    serverId: identity.serverId,
    workspaceId: identity.workspaceId,
    projectViewKey: input.project.viewKey,
    projectName: input.project.projectName,
    projectRootPath: input.project.iconWorkingDir,
    workspaceDirectory: undefined,
    projectKind: input.project.projectKind,
    workspaceKind: "checkout",
    name: identity.workspaceId,
  };
}

const serverIdsByPrefix = new WeakMap<readonly string[], readonly string[]>();

function orderedServerIds(serverIds: readonly string[]): readonly string[] {
  if (serverIds.length < 2) return serverIds;
  const cached = serverIdsByPrefix.get(serverIds);
  if (cached) return cached;
  const sorted = [...serverIds].sort((left, right) => right.length - left.length);
  serverIdsByPrefix.set(serverIds, sorted);
  return sorted;
}

function resolveWorkspaceKeyIdentity(input: {
  serverIds: readonly string[];
  workspaceKey: string;
}): {
  workspaceKey: string;
  serverId: string;
  workspaceId: string;
} {
  const serverIdsByLongestPrefix = orderedServerIds(input.serverIds);

  for (const serverId of serverIdsByLongestPrefix) {
    const prefix = `${serverId}:`;
    if (!input.workspaceKey.startsWith(prefix)) continue;
    const workspaceId = input.workspaceKey.slice(prefix.length);
    if (!workspaceId) continue;
    return {
      workspaceKey: input.workspaceKey,
      serverId,
      workspaceId,
    };
  }

  const separatorIndex = input.workspaceKey.indexOf(":");
  if (separatorIndex > 0) {
    return {
      workspaceKey: input.workspaceKey,
      serverId: input.workspaceKey.slice(0, separatorIndex),
      workspaceId: input.workspaceKey.slice(separatorIndex + 1),
    };
  }

  const serverId = input.serverIds[0] ?? input.workspaceKey;
  return {
    workspaceKey: `${serverId}:${input.workspaceKey}`,
    serverId,
    workspaceId: input.workspaceKey,
  };
}

// Placements are stable across host switches. Live activity, workspace changes and
// create attempts must still invalidate the displayed status, including while offline.
export function createSidebarEntriesSelector() {
  const snapshots = new WeakMap<
    readonly SidebarWorkspacePlacement[],
    {
      sessions: SidebarWorkspaceSession[];
      pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
      entries: ReadonlyMap<string, SidebarWorkspaceEntry>;
    }
  >();
  return (input: Parameters<typeof buildSidebarWorkspaceEntries>[0]) => {
    const cached = snapshots.get(input.placements);
    if (
      cached &&
      cached.pendingCreateAttempts === input.pendingCreateAttempts &&
      areSidebarWorkspaceSessionsEqual(cached.sessions, input.sessions)
    )
      return cached.entries;
    const entries = buildSidebarWorkspaceEntries({
      ...input,
      previousEntries: cached?.entries ?? input.previousEntries,
    });
    snapshots.set(input.placements, {
      sessions: input.sessions,
      pendingCreateAttempts: input.pendingCreateAttempts,
      entries,
    });
    return entries;
  };
}

export function buildSidebarWorkspaceEntries(input: {
  placements: readonly SidebarWorkspacePlacement[];
  sessions: SidebarWorkspaceSession[];
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
  previousEntries?: ReadonlyMap<string, SidebarWorkspaceEntry>;
}): ReadonlyMap<string, SidebarWorkspaceEntry> {
  if (input.placements.length === 0 || input.sessions.length === 0) {
    return new Map();
  }

  const sessionByServerId = new Map(input.sessions.map((session) => [session.serverId, session]));
  const entries = new Map<string, SidebarWorkspaceEntry>();
  const previousKeys = input.previousEntries?.keys();
  let unchanged = input.previousEntries !== undefined;

  for (const placement of input.placements) {
    const session = sessionByServerId.get(placement.serverId);
    if (!session) continue;
    const workspaceKey = resolveWorkspaceMapKeyByIdentity({
      workspaces: session.workspaces,
      workspaceId: placement.workspaceId,
    });
    const workspace = workspaceKey ? session.workspaces.get(workspaceKey) : null;
    if (!workspace) continue;

    const entry = createSidebarWorkspaceEntry({
      serverId: placement.serverId,
      workspace,
      projectViewKey: placement.projectViewKey,
      pendingCreateAttempts: input.pendingCreateAttempts,
      workspaceAgentActivity: session.workspaceAgentActivity,
    });
    const previousEntry = input.previousEntries?.get(placement.workspaceKey);
    const nextEntry =
      previousEntry && areSidebarWorkspaceEntriesEqual(previousEntry, entry)
        ? previousEntry
        : entry;
    entries.set(placement.workspaceKey, nextEntry);
    unchanged =
      previousKeys?.next().value === placement.workspaceKey &&
      previousEntry === nextEntry &&
      unchanged;
  }

  // Resuming a retained sidebar must not invalidate its project/filter projections
  // when the directory has not changed while it was hidden.
  return unchanged && input.previousEntries?.size === entries.size
    ? input.previousEntries
    : entries;
}

export function areSidebarWorkspaceEntriesEqual(
  left: SidebarWorkspaceEntry,
  right: SidebarWorkspaceEntry,
): boolean {
  return left === right || equal(left, right);
}

export function buildSidebarProjectsFromStructure(input: {
  projects: WorkspaceStructureProject[];
}): SidebarProjectEntry[] {
  return buildSidebarProjectsFromHostProjects({
    projects: input.projects.map((project) => ({
      viewKey: project.viewKey,
      projectKey: project.projectKey,
      projectName: project.projectName,
      projectKind: project.projectKind,
      iconWorkingDir: project.iconWorkingDir,
      hosts: project.hosts,
      workspaceKeys: project.workspaceKeys,
    })),
  });
}

export function buildSidebarProjectsFromHostProjects(input: {
  projects: readonly HostProjectListItem[];
}): SidebarProjectEntry[] {
  if (input.projects.length === 0) {
    return EMPTY_PROJECTS;
  }

  return input.projects.map((project) => ({
    viewKey: project.viewKey,
    projectName: project.projectName,
    projectKind: project.projectKind,
    iconWorkingDir: project.iconWorkingDir,
    hosts: project.hosts,
    workspaces: project.workspaceKeys.map((workspaceKey) =>
      createStructuralWorkspaceEntry({
        project,
        workspaceKey,
      }),
    ),
  }));
}

// Host labels disambiguate which machine a workspace lives on; they only earn their
// space once the visible sidebar spans more than one host. Counting distinct hosts
// across the visible projects (not all connected hosts) keeps labels off when a host
// filter pins the view to a single host.
export function shouldShowSidebarHostLabels(input: {
  projects: readonly { hosts: readonly { serverId: string }[] }[];
  unownedWorkspaces: readonly { serverId: string }[];
}): boolean {
  let firstServerId: string | undefined;
  for (const project of input.projects) {
    for (const host of project.hosts) {
      firstServerId ??= host.serverId;
      if (host.serverId !== firstServerId) return true;
    }
  }
  for (const workspace of input.unownedWorkspaces) {
    firstServerId ??= workspace.serverId;
    if (workspace.serverId !== firstServerId) return true;
  }
  return false;
}

export function applyStoredOrdering<T>(input: {
  items: T[];
  storedOrder: string[];
  getKey: (item: T) => string;
}): T[] {
  if (input.items.length <= 1 || input.storedOrder.length === 0) {
    return input.items;
  }

  const itemByKey = new Map<string, T>();
  for (const item of input.items) {
    itemByKey.set(input.getKey(item), item);
  }

  const prunedOrder: string[] = [];
  const seen = new Set<string>();
  for (const key of input.storedOrder) {
    if (!itemByKey.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    prunedOrder.push(key);
  }

  if (prunedOrder.length === 0) {
    return input.items;
  }

  const orderedSet = new Set(prunedOrder);
  const ordered: T[] = [];
  let orderedIndex = 0;

  for (const item of input.items) {
    const key = input.getKey(item);
    if (!orderedSet.has(key)) {
      ordered.push(item);
      continue;
    }

    const targetKey = prunedOrder[orderedIndex] ?? key;
    orderedIndex += 1;
    ordered.push(itemByKey.get(targetKey) ?? item);
  }

  return ordered;
}

export function appendMissingOrderKeys(input: {
  currentOrder: string[];
  visibleKeys: string[];
}): string[] {
  if (input.visibleKeys.length === 0) {
    return input.currentOrder;
  }

  const existingKeys = new Set(input.currentOrder);
  const missingKeys = input.visibleKeys.filter((key) => !existingKeys.has(key));
  if (missingKeys.length === 0) {
    return input.currentOrder;
  }

  return [...input.currentOrder, ...missingKeys];
}

export function prependMissingOrderKeys(input: {
  currentOrder: string[];
  visibleKeys: string[];
}): string[] {
  if (input.visibleKeys.length === 0) {
    return input.currentOrder;
  }

  const existingKeys = new Set(input.currentOrder);
  const missingKeys = input.visibleKeys.filter((key) => !existingKeys.has(key));
  if (missingKeys.length === 0) {
    return input.currentOrder;
  }

  return [...missingKeys, ...input.currentOrder];
}

export interface SidebarOrderUpdates {
  projectOrder: string[] | null;
  workspaceOrders: Array<{ projectViewKey: string; order: string[] }>;
}

export function computeSidebarOrderUpdates(input: {
  projects: SidebarProjectEntry[];
  persistedProjectOrder: string[];
  getWorkspaceOrder?: (projectViewKey: string) => string[];
}): SidebarOrderUpdates {
  if (input.projects.length === 0) {
    return { projectOrder: null, workspaceOrders: [] };
  }

  const nextProjectOrder = appendMissingOrderKeys({
    currentOrder: input.persistedProjectOrder,
    visibleKeys: input.projects.map((project) => project.viewKey),
  });
  const projectOrder = nextProjectOrder === input.persistedProjectOrder ? null : nextProjectOrder;

  const workspaceOrders: Array<{ projectViewKey: string; order: string[] }> = [];
  for (const project of input.projects) {
    if (!input.getWorkspaceOrder) break;
    const persistedWorkspaceOrder = input.getWorkspaceOrder(project.viewKey);
    const nextWorkspaceOrder = prependMissingOrderKeys({
      currentOrder: persistedWorkspaceOrder,
      visibleKeys: project.workspaces.map((workspace) => workspace.workspaceKey),
    });
    if (nextWorkspaceOrder !== persistedWorkspaceOrder) {
      workspaceOrders.push({ projectViewKey: project.viewKey, order: nextWorkspaceOrder });
    }
  }

  return { projectOrder, workspaceOrders };
}

export interface SidebarLoadingState {
  isLoading: boolean;
  isInitialLoad: boolean;
  isRevalidating: boolean;
}

export function deriveSidebarLoadingState(input: {
  isActive: boolean;
  hostRegistryLoaded: boolean;
  serverIds: string[];
  hydratedServerIds: string[];
  hasProjects: boolean;
}): SidebarLoadingState {
  const hasRegisteredHosts = input.serverIds.length > 0;
  const awaitingHostRegistry = !hasRegisteredHosts && !input.hostRegistryLoaded;
  const hydratedSet = new Set(input.hydratedServerIds);
  const hasPendingServer = input.serverIds.some((serverId) => !hydratedSet.has(serverId));
  const isLoading = input.isActive && (awaitingHostRegistry || hasPendingServer);
  const isInitialLoad = isLoading && !input.hasProjects;
  return { isLoading, isInitialLoad, isRevalidating: false };
}
