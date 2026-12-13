import equal from "fast-deep-equal";
import {
  buildWorkspaceStructureProjects,
  type WorkspaceSort,
  type WorkspaceStructure,
  type WorkspaceStructureProject,
} from "@/projects/workspace-structure";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";
import type { ProjectDescriptor, WorkspaceDescriptor } from "../session-store";

export type { WorkspaceStructure, WorkspaceStructureProject } from "@/projects/workspace-structure";

export interface SessionsSnapshot {
  sessions: Record<
    string,
    {
      hasHydratedWorkspaces?: boolean;
      hasWorkspaceDirectorySnapshot?: boolean;
      workspaces: Map<string, WorkspaceDescriptor>;
      projects?: Map<string, ProjectDescriptor>;
    }
  >;
}

export interface SidebarOrderSnapshot {
  projectOrder: string[];
}

const EMPTY_WORKSPACE_KEYS: string[] = [];
const EMPTY_WORKSPACE_STRUCTURE: WorkspaceStructure = { projects: [] };

export const workspaceEqualityFns = {
  identity: Object.is as (a: unknown, b: unknown) => boolean,
  deep: equal as (a: unknown, b: unknown) => boolean,
};

function applyStoredOrdering<T>(input: {
  items: T[];
  storedOrder: readonly string[];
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

export function selectWorkspace(
  state: SessionsSnapshot,
  serverId: string | null,
  workspaceId: string | null,
): WorkspaceDescriptor | null {
  if (!serverId || !workspaceId) {
    return null;
  }
  const workspaces = state.sessions[serverId]?.workspaces;
  const workspaceKey = resolveWorkspaceMapKeyByIdentity({
    workspaces,
    workspaceId,
  });
  return workspaceKey ? (workspaces?.get(workspaceKey) ?? null) : null;
}

export function selectWorkspaceFields<T>(
  state: SessionsSnapshot,
  serverId: string | null,
  workspaceId: string | null,
  project: (w: WorkspaceDescriptor) => T,
): T | null {
  const workspace = selectWorkspace(state, serverId, workspaceId);
  return workspace ? project(workspace) : null;
}

export function selectWorkspaceDirectory(
  state: SessionsSnapshot,
  serverId: string | null,
  workspaceId: string | null,
): string | null {
  return selectWorkspace(state, serverId, workspaceId)?.workspaceDirectory || null;
}

export function selectWorkspaceExists(
  state: SessionsSnapshot,
  serverId: string | null,
  workspaceId: string | null,
): boolean {
  return selectWorkspace(state, serverId, workspaceId) !== null;
}

export function selectHasHydratedWorkspaces(
  state: SessionsSnapshot,
  serverId: string | null,
): boolean {
  return serverId ? (state.sessions[serverId]?.hasHydratedWorkspaces ?? false) : false;
}

export function selectHydratedWorkspaceServerIds(
  state: SessionsSnapshot,
  serverIds: readonly string[],
): string[] {
  return serverIds.filter((serverId) => state.sessions[serverId]?.hasHydratedWorkspaces === true);
}

export function selectWorkspaceDirectoryServerIds(
  state: SessionsSnapshot,
  serverIds: readonly string[],
): string[] {
  return serverIds.filter((serverId) => {
    const session = state.sessions[serverId];
    return (
      session?.hasHydratedWorkspaces === true || session?.hasWorkspaceDirectorySnapshot === true
    );
  });
}

export function selectWorkspaceStructureProjects(
  state: SessionsSnapshot,
  serverIds: readonly string[],
  workspaceSort?: WorkspaceSort,
): WorkspaceStructureProject[] {
  const sessions: Array<{
    serverId: string;
    workspaces: Iterable<WorkspaceDescriptor>;
    projects: Iterable<ProjectDescriptor>;
  }> = [];

  for (const serverId of serverIds) {
    const session = state.sessions[serverId];
    const workspaces = session?.workspaces;
    const projects = session?.projects;
    if (!projects || projects.size === 0) {
      continue;
    }
    sessions.push({
      serverId,
      workspaces: workspaces?.values() ?? [],
      projects: projects.values(),
    });
  }

  if (sessions.length === 0) {
    return EMPTY_WORKSPACE_STRUCTURE.projects;
  }

  return buildWorkspaceStructureProjects({ sessions, workspaceSort });
}

// Switching hosts recreates the selector. Keep one single-host result per live directory
// snapshot, without retaining old workspace maps or caching combinations of hosts.
const singleHostStructures = new WeakMap<
  Map<string, WorkspaceDescriptor>,
  {
    serverId: string;
    projects: Map<string, ProjectDescriptor>;
    sort: WorkspaceSort | undefined;
    result: WorkspaceStructureProject[];
  }
>();

export function createWorkspaceStructureProjectsSelector(
  serverIds: readonly string[],
  workspaceSort?: WorkspaceSort,
): (state: SessionsSnapshot) => WorkspaceStructureProject[] {
  let previousInputs: Array<{
    workspaces: Map<string, WorkspaceDescriptor> | undefined;
    projects: Map<string, ProjectDescriptor> | undefined;
  }> | null = null;
  let previousProjects: WorkspaceStructureProject[] | null = null;

  return (state) => {
    const inputs = serverIds.map((serverId) => ({
      workspaces: state.sessions[serverId]?.workspaces,
      projects: state.sessions[serverId]?.projects,
    }));
    const priorInputs = previousInputs;
    const unchanged =
      priorInputs !== null &&
      inputs.every(
        (input, index) =>
          input.workspaces === priorInputs[index]?.workspaces &&
          input.projects === priorInputs[index]?.projects,
      );
    if (unchanged && previousProjects) {
      return previousProjects;
    }

    previousInputs = inputs;
    const directory = inputs.length === 1 ? inputs[0] : undefined;
    if (!previousProjects && directory?.workspaces) {
      const cached = singleHostStructures.get(directory.workspaces);
      if (
        cached &&
        cached.serverId === serverIds[0] &&
        cached.projects === directory.projects &&
        cached.sort === workspaceSort
      ) {
        previousProjects = cached.result;
        return previousProjects;
      }
    }
    const next = selectWorkspaceStructureProjects(state, serverIds, workspaceSort);
    if (previousProjects) {
      const previousByKey = new Map(previousProjects.map((project) => [project.viewKey, project]));
      previousProjects = next.map((project) => {
        const previous = previousByKey.get(project.viewKey);
        return previous && equal(previous, project) ? previous : project;
      });
    } else {
      previousProjects = next;
    }
    if (directory?.workspaces && directory.projects) {
      singleHostStructures.set(directory.workspaces, {
        serverId: serverIds[0],
        projects: directory.projects,
        sort: workspaceSort,
        result: previousProjects,
      });
    }
    return previousProjects;
  };
}

export function selectProject(
  state: SessionsSnapshot,
  serverId: string | null,
  projectId: string | null,
): ProjectDescriptor | null {
  if (!serverId || !projectId) return null;
  return state.sessions[serverId]?.projects?.get(projectId) ?? null;
}

export function selectProjectIdForServer(
  state: SessionsSnapshot,
  input: {
    sourceServerId: string;
    projectId: string;
    targetServerId: string;
  },
): string | null {
  if (input.sourceServerId === input.targetServerId) return input.projectId;
  const source = selectProject(state, input.sourceServerId, input.projectId);
  if (!source?.projectKey) return null;
  for (const project of state.sessions[input.targetServerId]?.projects?.values() ?? []) {
    if (project.projectKey === source.projectKey) return project.projectId;
  }
  return null;
}

export function selectProjectOrder(state: SidebarOrderSnapshot): string[] {
  return state.projectOrder ?? EMPTY_WORKSPACE_KEYS;
}

// A directory snapshot can be revisited after looking at a different host. Keep
// the ordered array stable so downstream sidebar projections can reuse it too.
const orderedStructures = new WeakMap<
  WorkspaceStructureProject[],
  {
    projectOrder: readonly string[];
    workspaceOrderByProject?: Readonly<Record<string, string[]>>;
    result: WorkspaceStructure;
  }
>();

export function composeWorkspaceStructure(input: {
  projects: WorkspaceStructureProject[];
  projectOrder: readonly string[];
  workspaceOrderByProject?: Readonly<Record<string, string[]>>;
}): WorkspaceStructure {
  if (input.projects.length === 0) {
    return EMPTY_WORKSPACE_STRUCTURE;
  }

  const cached = orderedStructures.get(input.projects);
  if (
    cached &&
    cached.projectOrder === input.projectOrder &&
    cached.workspaceOrderByProject === input.workspaceOrderByProject
  )
    return cached.result;

  const orderedProjects = applyStoredOrdering({
    items: input.projects,
    storedOrder: input.projectOrder,
    getKey: (project) => project.viewKey,
  });

  const result = {
    // Keep the shared automatic projection immutable when applying a sidebar preference.
    // eslint-disable-next-line oxc/no-map-spread
    projects: orderedProjects.map((project) => {
      const storedOrder = input.workspaceOrderByProject?.[project.viewKey];
      if (!storedOrder) return project;
      const orderedProject = { ...project };
      orderedProject.workspaceKeys = applyStoredOrdering({
        items: project.workspaceKeys,
        storedOrder,
        getKey: (key) => key,
      });
      return orderedProject;
    }),
  };
  orderedStructures.set(input.projects, {
    projectOrder: input.projectOrder,
    workspaceOrderByProject: input.workspaceOrderByProject,
    result,
  });
  return result;
}

export function selectWorkspaceKeys(state: SessionsSnapshot, serverId: string | null): string[] {
  if (!serverId) {
    return EMPTY_WORKSPACE_KEYS;
  }
  const workspaces = state.sessions[serverId]?.workspaces;
  return workspaces ? Array.from(workspaces.keys()) : EMPTY_WORKSPACE_KEYS;
}

export function selectRecommendedProjectPaths(
  state: SessionsSnapshot,
  serverId: string | null,
): string[] {
  if (!serverId) {
    return EMPTY_WORKSPACE_KEYS;
  }
  const workspaces = state.sessions[serverId]?.workspaces;
  if (!workspaces) {
    return EMPTY_WORKSPACE_KEYS;
  }
  return Array.from(workspaces.values())
    .map((workspace) => workspace.projectRootPath)
    .filter((path) => path.length > 0);
}

export function selectProjectRootPaths(state: SessionsSnapshot, serverId: string | null): string[] {
  const projects = serverId ? state.sessions[serverId]?.projects : undefined;
  if (!projects || projects.size === 0) {
    return EMPTY_WORKSPACE_KEYS;
  }
  return Array.from(projects.values(), (project) => project.projectRootPath);
}

export function selectHasWorkspaces(state: SessionsSnapshot, serverId: string | null): boolean {
  if (!serverId) {
    return false;
  }
  return (state.sessions[serverId]?.workspaces?.size ?? 0) > 0;
}
