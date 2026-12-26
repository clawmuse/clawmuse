import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { agentHistoryQueryKey, allAgentHistoryQueryRootKey } from "./agent-history-query-key";

export interface ArchiveAgentInput {
  serverId: string;
  agentId: string;
}

const EMPTY_PENDING_ARCHIVE_AGENT_IDS = new Set<string>();

export function toArchiveKey(input: ArchiveAgentInput): string {
  const serverId = input.serverId.trim();
  const agentId = input.agentId.trim();
  if (!serverId || !agentId) {
    return "";
  }
  return `${serverId}:${agentId}`;
}

export function selectPendingArchiveAgentIds(
  pendingKeys: ReadonlySet<string>,
  serverId: string,
): ReadonlySet<string> {
  const normalizedServerId = serverId.trim();
  if (!normalizedServerId) {
    return EMPTY_PENDING_ARCHIVE_AGENT_IDS;
  }

  const prefix = `${normalizedServerId}:`;
  let agentIds: string[] | null = null;
  for (const key of pendingKeys) {
    if (!key.startsWith(prefix)) {
      continue;
    }
    const agentId = key.slice(prefix.length);
    if (!agentId) {
      continue;
    }
    agentIds ??= [];
    agentIds.push(agentId);
  }

  if (!agentIds || agentIds.length === 0) {
    return EMPTY_PENDING_ARCHIVE_AGENT_IDS;
  }
  return new Set(agentIds);
}

export function isAgentArchiving(input: ArchiveAgentInput): boolean {
  const serverId = input.serverId.trim();
  const agentId = input.agentId.trim();
  if (!serverId || !agentId) {
    return false;
  }
  return getHostRuntimeStore().isAgentArchiving(serverId, agentId);
}

export function usePendingArchiveAgentKeys(): ReadonlySet<string> {
  const subscribe = useCallback(
    (listener: () => void) => getHostRuntimeStore().subscribeAgentArchive(listener),
    [],
  );
  const getSnapshot = useCallback(() => getHostRuntimeStore().getPendingArchiveAgentKeys(), []);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePendingArchiveAgentIds(serverId: string): ReadonlySet<string> {
  const pendingKeys = usePendingArchiveAgentKeys();
  return useMemo(
    () => selectPendingArchiveAgentIds(pendingKeys, serverId),
    [pendingKeys, serverId],
  );
}

/**
 * Archives an agent immediately through the host runtime archive reconciler.
 */
export async function archiveAgent(input: ArchiveAgentInput): Promise<void> {
  const serverId = input.serverId.trim();
  const agentId = input.agentId.trim();
  if (!serverId || !agentId) {
    return;
  }
  const runtime = getHostRuntimeStore();
  let capturedError: unknown = null;
  let hasError = false;
  runtime.setAgentArchiveDesired(serverId, agentId, "archived", {
    immediate: true,
    onError: (error) => {
      capturedError = error;
      hasError = true;
    },
  });
  await runtime.whenAgentArchiveSettled(serverId, agentId);
  if (hasError) {
    throw capturedError;
  }
}

export interface AgentsListQueryData {
  entries?: Array<{ agent?: { id?: string | null } | null } | null>;
}

export interface AgentHistoryQueryAgent {
  id?: string | null;
  serverId?: string | null;
  archivedAt?: Date | null;
}

export interface AgentHistoryQueryPage {
  agents?: AgentHistoryQueryAgent[];
}

export interface AgentHistoryQueryData {
  pages?: AgentHistoryQueryPage[];
}

export interface ArchivedAgentCloseResult {
  agentId: string;
  archivedAt: string;
}

function removeAgentFromListPayload<T extends AgentsListQueryData | undefined>(
  payload: T,
  agentId: string,
): T {
  if (!payload || !Array.isArray(payload.entries) || !agentId) {
    return payload;
  }
  const filtered = payload.entries.filter((entry) => entry?.agent?.id !== agentId);
  if (filtered.length === payload.entries.length) {
    return payload;
  }
  return {
    ...payload,
    entries: filtered,
  } as T;
}

function removeAgentFromCachedLists(queryClient: QueryClient, input: ArchiveAgentInput): void {
  const agentId = input.agentId.trim();
  if (!agentId) {
    return;
  }
  queryClient.setQueryData<AgentsListQueryData | undefined>(
    ["sidebarAgentsList", input.serverId],
    (current) => removeAgentFromListPayload(current, agentId),
  );
  queryClient.setQueryData<AgentsListQueryData | undefined>(
    ["allAgents", input.serverId],
    (current) => removeAgentFromListPayload(current, agentId),
  );
}

function markAgentArchivedInHistoryPayload<T extends AgentHistoryQueryData | undefined>(
  payload: T,
  input: ArchiveAgentInput & { archivedAt: string },
): T {
  if (!payload || !Array.isArray(payload.pages) || !input.agentId) {
    return payload;
  }
  const archivedAt = new Date(input.archivedAt);
  if (Number.isNaN(archivedAt.getTime())) {
    return payload;
  }
  let changed = false;
  const pages = payload.pages.map((page) => {
    if (!Array.isArray(page.agents)) {
      return page;
    }
    let pageChanged = false;
    const agents = page.agents.map((agent) => {
      if (
        agent.id !== input.agentId ||
        (agent.serverId != null && agent.serverId !== input.serverId)
      ) {
        return agent;
      }
      pageChanged = true;
      changed = true;
      return { ...agent, archivedAt };
    });
    return pageChanged ? { ...page, agents } : page;
  });
  return changed ? ({ ...payload, pages } as T) : payload;
}

function markAgentArchivedInHistoryCache(
  queryClient: QueryClient,
  input: ArchiveAgentInput & { archivedAt: string },
): void {
  queryClient.setQueryData<AgentHistoryQueryData | undefined>(
    agentHistoryQueryKey(input.serverId),
    (current) => markAgentArchivedInHistoryPayload(current, input),
  );
  queryClient.setQueriesData<AgentHistoryQueryData | undefined>(
    { queryKey: allAgentHistoryQueryRootKey() },
    (current) => markAgentArchivedInHistoryPayload(current, input),
  );
}

export function applyArchivedAgentCloseResults(input: {
  queryClient: QueryClient;
  serverId: string;
  results: ArchivedAgentCloseResult[];
  invalidateQueries?: boolean;
}): void {
  if (input.results.length === 0) {
    return;
  }
  const runtime = getHostRuntimeStore();
  for (const result of input.results) {
    const archivedAt = new Date(result.archivedAt);
    if (!Number.isNaN(archivedAt.getTime())) {
      runtime.archiveAgentSnapshot(input.serverId, result.agentId, archivedAt.toISOString());
    }
    removeAgentFromCachedLists(input.queryClient, {
      serverId: input.serverId,
      agentId: result.agentId,
    });
    markAgentArchivedInHistoryCache(input.queryClient, {
      serverId: input.serverId,
      agentId: result.agentId,
      archivedAt: result.archivedAt,
    });
  }
  if (input.invalidateQueries ?? true) {
    void input.queryClient.invalidateQueries({
      queryKey: ["sidebarAgentsList", input.serverId],
    });
    void input.queryClient.invalidateQueries({
      queryKey: ["allAgents", input.serverId],
    });
    void input.queryClient.invalidateQueries({
      queryKey: agentHistoryQueryKey(input.serverId),
    });
    void input.queryClient.invalidateQueries({
      queryKey: allAgentHistoryQueryRootKey(),
    });
  }
}

export function useArchiveAgent() {
  const pendingKeys = usePendingArchiveAgentKeys();

  const archive = useCallback((input: ArchiveAgentInput): Promise<void> => archiveAgent(input), []);

  const isArchivingAgent = useCallback(
    (input: ArchiveAgentInput): boolean => {
      const key = toArchiveKey(input);
      return key ? pendingKeys.has(key) : false;
    },
    [pendingKeys],
  );

  return {
    archiveAgent: archive,
    isArchivingAgent,
  };
}
