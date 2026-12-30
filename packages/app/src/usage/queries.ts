import { UsageDailyHistorySchema, type UsageDailyHistory } from "@getpaseo/protocol/messages";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { readValidatedJson } from "@/storage/validated-storage";
import { useTranslation } from "react-i18next";
import { supportsUsageReports, type DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { UsageReportChangedStatusPayloadSchema } from "@getpaseo/protocol/messages";
import {
  useIsMutating,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useShallow } from "zustand/shallow";
import { useHostQueries, useHostQuery, type HostQueryInput } from "@/data/host-query";
import { useLocalQueries, useLocalQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeConnectionStatuses,
  useHostsOnFirstConnection,
  useHostRuntimeIsConnected,
  useHosts,
  useVisibleHosts,
} from "@/runtime/host-runtime";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import { useUsageSetting, useUsageSettings } from "./setting";
import { usageCopy } from "./copy";
import { nextStripReset } from "./strip";
import { useRelativeTimeTick } from "./use-relative-time-tick";
import {
  dailyHistoryStorageKey,
  includeSavedAccounts,
  rememberHostUsage,
  saveDailyHistory,
  savedAccountsQuery,
  type SavedAccount,
} from "./saved-accounts";
import {
  acknowledgeDeferredRefresh,
  applyPushedReport,
  MANUAL_READING_TTL_MS,
  markUsageRefreshFailure,
  nextUsagePollDelayMs,
  replaceReport,
  resolveAgentUsageView,
  resolveUsageRefresh,
  resolveUsageView,
  settleReports,
  type UsageHost,
  type UsageQueryState,
  type AgentUsageView,
  type UsageRefresh,
  upsertReport,
} from "./model";
import type { UsageReportEntry, UsageView } from "./types";

// The daemon caches each report for five minutes, so re-reading it is cheap.
// An explicit refresh passes `forceRefresh` to bypass that cache.
const REPORTS_STALE_TIME_MS = 60_000;
// Keep the last host list between visits, including while a slow host streams its replacement.
const HOST_REPORTS_TIMING = {
  staleTimeMs: REPORTS_STALE_TIME_MS,
  refetchOnMount: true,
  gcTime: 30 * 60_000,
} as const;
const REPORTS_REFETCH_INTERVAL_MS = 5 * 60_000;
// A failed report is asked for again this often; the daemon backs its own retries off from 30s.
const FAILED_REPORTS_REFETCH_INTERVAL_MS = 60_000;

/** Every report list of a host: its own and each agent's. */
function hostUsageQueryKey(serverId: string) {
  return ["usage", serverId] as const;
}

/**
 * A host's own reports. The key differs only by host, so it is read with `dataShape: "value"`:
 * a list shape keeps the previous key's data while the next one loads, which would show one host's
 * reports as another's.
 */
function usageReportsQueryKey(serverId: string) {
  return [...hostUsageQueryKey(serverId), "reports"] as const;
}

function usageDailyHistoryQueryKey(serverId: string) {
  return [...hostUsageQueryKey(serverId), "dailyHistory"] as const;
}

export function useSavedUsageAccounts(hosts: readonly UsageHost[]) {
  return useLocalQueries<SavedAccount[]>(hosts.map((host) => savedAccountsQuery(host.serverId)));
}

function dailyHistoryQuery(serverId: string) {
  return {
    queryKey: usageDailyHistoryQueryKey(serverId),
    queryFn: () =>
      readValidatedJson(AsyncStorage, dailyHistoryStorageKey(serverId), UsageDailyHistorySchema),
    enabled: true,
    gcTime: HOST_REPORTS_TIMING.gcTime,
    networkMode: "always" as const,
    dataShape: "value" as const,
    immutableWhen: (history: UsageDailyHistory | null) => history !== null,
    retry: false,
  };
}

export function useDailyHistories(hosts: readonly UsageHost[]) {
  return useLocalQueries<UsageDailyHistory | null>(
    hosts.map((host) => dailyHistoryQuery(host.serverId)),
  );
}

function agentUsageQueryKey(serverId: string, agentId: string, usageScopeKey: string | undefined) {
  return [...hostUsageQueryKey(serverId), "agent", agentId, usageScopeKey ?? null] as const;
}

function useAgentUsageScopeKey(serverId: string, agentId: string | undefined) {
  return useSessionStore((state) =>
    agentId === undefined
      ? undefined
      : state.sessions[serverId]?.agents.get(agentId)?.usageScopeKey,
  );
}

function agentUsageStripQueryKey(
  serverId: string,
  agentId: string,
  usageScopeKey: string | undefined,
) {
  return [...agentUsageQueryKey(serverId, agentId, usageScopeKey), "strip"] as const;
}

function requireClient(serverId: string) {
  const client = getHostRuntimeStore().getClient(serverId);
  if (!client) throw new Error(usageCopy.clientUnavailable);
  return client;
}

/**
 * Lists a host's reports, or one agent's, writing each into `queryKey` as it streams in so a slow
 * source never holds back the others. The finished list then replaces the streamed one, dropping
 * any report the host no longer has, but never a report refreshed while the list streamed.
 */
async function streamReports(input: {
  client: DaemonClient;
  queryClient: QueryClient;
  queryKey: QueryKey;
  serverId: string;
  agentId?: string;
  forceRefresh?: boolean;
  requestId?: string;
  /** Once aborted, reports still on their way are dropped instead of written. */
  signal?: AbortSignal;
}): Promise<UsageReportEntry[]> {
  const {
    client,
    queryClient,
    queryKey,
    serverId,
    agentId,
    forceRefresh = false,
    requestId,
    signal,
  } = input;
  const { reports, dailyUsage } = await client.listUsageReports(
    { agentId, forceRefresh, requestId },
    (report) => {
      if (signal?.aborted) return;
      const entry = forceRefresh ? acknowledgeDeferredRefresh(report) : report;
      // A streamed report is not a loaded list: `dataUpdatedAt` stays where the last finished list
      // set it, 0 before the first, so the sidebar knows the first list is still loading.
      const { dataUpdatedAt = 0 } = queryClient.getQueryState(queryKey) ?? {};
      const currentReports = queryClient.setQueryData<UsageReportEntry[]>(
        queryKey,
        (current) => upsertReport(current, entry),
        { updatedAt: dataUpdatedAt },
      );
      if (agentId === undefined) {
        const accepted = currentReports?.find((item) => item.id === entry.id);
        if (accepted) rememberHostUsage(queryClient, serverId, [accepted]);
      }
    },
  );
  if (agentId === undefined && !signal?.aborted) {
    const historyKey = usageDailyHistoryQueryKey(serverId);
    // A slow disk read from before reconnect must never replace the live snapshot.
    void queryClient.cancelQueries({ queryKey: historyKey, exact: true }, { revert: false });
    queryClient.setQueryData<UsageDailyHistory | null>(historyKey, dailyUsage ?? null);
    if (dailyUsage) {
      // A failed collection can omit history entirely.
      saveDailyHistory(serverId, JSON.stringify(dailyUsage));
    }
  }
  const normalized = forceRefresh ? reports.map(acknowledgeDeferredRefresh) : reports;
  const settled = settleReports(queryClient.getQueryData<UsageReportEntry[]>(queryKey), normalized);
  if (agentId === undefined && !signal?.aborted) rememberHostUsage(queryClient, serverId, settled);
  return settled;
}

async function listReports(
  client: DaemonClient,
  queryClient: QueryClient,
  serverId: string,
  forceRefresh = false,
  signal?: AbortSignal,
): Promise<UsageReportEntry[]> {
  const queryKey = usageReportsQueryKey(serverId);
  const attempted = queryClient.getQueryData<UsageReportEntry[]>(queryKey) ?? [];
  try {
    return await streamReports({ client, queryClient, queryKey, serverId, forceRefresh, signal });
  } catch (error) {
    if (!signal?.aborted) recordUsageRefreshFailure(queryClient, queryKey, attempted);
    throw error;
  }
}

function recordUsageRefreshFailure(
  queryClient: QueryClient,
  queryKey: QueryKey,
  attempted: readonly UsageReportEntry[],
): void {
  const { dataUpdatedAt } = queryClient.getQueryState(queryKey) ?? {};
  queryClient.setQueryData<UsageReportEntry[]>(
    queryKey,
    (current) => markUsageRefreshFailure(current, attempted),
    { updatedAt: dataUpdatedAt },
  );
}

async function getReport(
  serverId: string,
  reportId: string,
  forceRefresh = false,
  agentId?: string,
): Promise<UsageReportEntry | null> {
  return (
    (
      await requireClient(serverId).listUsageReports(
        agentId === undefined ? { reportIds: [reportId], forceRefresh } : { agentId, forceRefresh },
      )
    ).reports.find((report) => report.id === reportId) ?? null
  );
}

/**
 * Applies the reports a host updates on its own from live provider quota events
 * to every usage list of that host showing the account, so they move without a poll.
 */
function useLiveUsageReports(serverId: string | null, enabled: boolean): void {
  const queryClient = useQueryClient();
  const client = useHostRuntimeClient(serverId ?? "");
  const connected = useHostRuntimeIsConnected(serverId ?? "");
  // COMPAT(usageReportUpdates): added in v0.18.2, remove gate after 2027-05-27.
  // Older hosts reject the event name, so subscribe only once the host advertises it.
  const supported = useHostFeature(serverId, "usageReportUpdates");
  useEffect(() => {
    if (!serverId || !client || !connected || !supported || !enabled) return;
    const feed = client.observeEvents(["status.usage_report_changed"]);
    feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "status") return;
        const parsed = UsageReportChangedStatusPayloadSchema.safeParse(message.payload);
        if (!parsed.success) return;
        for (const query of queryClient
          .getQueryCache()
          .findAll({ queryKey: hostUsageQueryKey(serverId) })) {
          if (!Array.isArray(query.state.data)) continue;
          const current = query.state.data as UsageReportEntry[];
          const next = applyPushedReport(current, parsed.data.report);
          if (!next || next === current) continue;
          // Preserve `dataUpdatedAt` so pushing one source never postpones the poll schedule
          // (or failed-report retry) of other sources in the same list.
          queryClient.setQueryData<UsageReportEntry[]>(query.queryKey, next, {
            updatedAt: query.state.dataUpdatedAt,
          });
          if (query.queryKey[2] === "reports") rememberHostUsage(queryClient, serverId, next);
        }
      },
    });
    return () => {
      void feed
        .release()
        .catch((error) => console.warn("[Usage] Failed to release the usage report feed", error));
    };
  }, [client, connected, enabled, queryClient, serverId, supported]);
}

function pollDelay(query: {
  state: { data: UsageReportEntry[] | undefined; dataUpdatedAt: number; errorUpdatedAt: number };
}): number {
  return nextUsagePollDelayMs({
    reports: query.state.data,
    updatedAt: Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt),
    now: Date.now(),
    intervalMs: REPORTS_REFETCH_INTERVAL_MS,
    errorIntervalMs: FAILED_REPORTS_REFETCH_INTERVAL_MS,
  });
}

function supportsUsage(session: SessionState | undefined): boolean {
  return supportsUsageReports(session?.serverInfo?.features);
}

function hasManualReading(entry: UsageReportEntry) {
  return (
    entry.refresh === "manual" && (entry.report.status === "available" || !!entry.lastSuccessful)
  );
}

async function refreshReports(queryClient: QueryClient, serverId: string): Promise<void> {
  await queryClient.fetchQuery({
    queryKey: usageReportsQueryKey(serverId),
    queryFn: ({ signal }) =>
      listReports(requireClient(serverId), queryClient, serverId, true, signal),
    staleTime: 0,
  });
}

function toQueryState(
  query: {
    data: UsageReportEntry[] | undefined;
    error: unknown;
    isFetching: boolean;
  },
  saved?: SavedAccount[],
  showLive = true,
): UsageQueryState {
  return {
    data: includeSavedAccounts(showLive ? query.data : undefined, saved),
    error: query.error,
    isFetching: query.isFetching,
  };
}

/**
 * A host's own reports: the one read behind the settings page and the sidebar, which share a cache
 * entry and differ only in when they ask.
 */
function useHostReportsQuery(
  serverId: string | null,
  timing: Pick<
    HostQueryInput<
      UsageReportEntry[],
      Error,
      UsageReportEntry[],
      ReturnType<typeof usageReportsQueryKey>
    >,
    "enabled" | "refetchOnMount" | "refetchInterval"
  >,
) {
  const queryClient = useQueryClient();
  const host = serverId ?? "";
  return useHostQuery({
    ...HOST_REPORTS_TIMING,
    ...timing,
    serverId,
    queryKey: usageReportsQueryKey(host),
    read: (client, { signal }) => listReports(client, queryClient, host, false, signal),
    dataShape: "value",
  });
}

/** Usage reports for one host, as shown on its settings page. */
export function useHostUsage(serverId: string): {
  view: UsageView;
  dailyUsage?: UsageDailyHistory;
  refresh: () => void;
} {
  const setting = useUsageSetting(serverId);
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const isSupported = useSessionStore((state) => supportsUsage(state.sessions[serverId]));
  const query = useHostReportsQuery(serverId, { enabled: isSupported && setting.enabled });
  const saved = useLocalQuery(savedAccountsQuery(serverId));
  const state = toQueryState(query, saved.data, isSupported || !isConnected);
  const now = useRelativeTimeTick({ enabled: !!state.data?.some(hasManualReading) });
  const historyQuery = useLocalQuery(dailyHistoryQuery(serverId));
  useLiveUsageReports(serverId, isConnected && isSupported && setting.enabled);
  const mutation = useMutation({
    mutationKey: [...usageReportsQueryKey(serverId), "refresh"],
    mutationFn: (hostId: string) => refreshReports(queryClient, hostId),
  });
  const { mutate, variables } = mutation;
  const refresh = useCallback(() => mutate(serverId), [mutate, serverId]);
  const { t } = useTranslation();
  const hostLabel = useHosts().find((host) => host.serverId === serverId)?.label ?? serverId;
  const view = resolveUsageView(
    {
      hostLabel,
      now,
      enabled: setting.ready ? setting.enabled : undefined,
      isConnected,
      supportsUsage: isSupported,
      query: state,
      refreshState: variables === serverId ? resolveUsageRefresh(mutation) : "idle",
    },
    t,
  );
  return {
    view,
    dailyUsage: setting.ready && !setting.enabled ? undefined : (historyQuery.data ?? undefined),
    refresh,
  };
}

/** Queries retain their host keys so switching filters cannot move data or refreshes to another host. */
export function useHostsUsage(hosts: UsageHost[]) {
  const settings = useUsageSettings(hosts);
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const queries = useHostQueries<UsageReportEntry[]>(
    hosts.map((host, index) => ({
      queryKey: usageReportsQueryKey(host.serverId),
      serverId: host.serverId,
      read: (client, { signal }) => listReports(client, queryClient, host.serverId, false, signal),
      enabled: host.supportsUsage && settings[index] === true,
      dataShape: "value",
      ...HOST_REPORTS_TIMING,
    })),
  );
  // Subscribe to history independently: a history refresh can leave quota reports unchanged.
  const histories = useDailyHistories(hosts);
  const saved = useSavedUsageAccounts(hosts);
  const states = queries.map((query, index) => {
    const host = hosts[index];
    return toQueryState(query, saved[index].data, host.supportsUsage || !host.isConnected);
  });
  const now = useRelativeTimeTick({
    enabled: states.some((state) => state.data?.some(hasManualReading)),
  });
  const refreshHost = useCallback(
    (serverId: string) => {
      void refreshReports(queryClient, serverId).catch(() => undefined);
    },
    [queryClient],
  );
  const refresh = useCallback(() => {
    hosts.forEach((host, index) => {
      if (host.isConnected && host.supportsUsage && settings[index] === true)
        refreshHost(host.serverId);
    });
  }, [hosts, refreshHost, settings]);
  const views = hosts.map((host, index) => {
    const query = queries[index];
    return {
      host,
      dailyUsage: settings[index] === false ? undefined : (histories[index].data ?? undefined),
      view: resolveUsageView(
        {
          hostLabel: host.label,
          now,
          enabled: settings[index],
          isConnected: host.isConnected,
          supportsUsage: host.supportsUsage,
          query: states[index],
          refreshState: resolveUsageRefresh({
            isPending: query.isFetching,
            isError: query.error !== null,
          }),
        },
        t,
      ),
    };
  });
  return { views, refresh, refreshHost };
}

const NO_REPORTS: UsageReportEntry[] = [];

interface UsageHostReportsInput {
  serverId: string | null;
  shouldPoll?: boolean;
}

/**
 * A host's reports, with periodic refresh enabled only by the visible sidebar summary. The last
 * list stays while the host is away. `settled` turns true once a report list has finished loading
 * or failed, or there is none to load, which includes a host that is away.
 */
export function useUsageHostReports({ serverId, shouldPoll = false }: UsageHostReportsInput): {
  reports: UsageReportEntry[];
  settled: boolean;
} {
  const setting = useUsageSetting(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const query = useHostReportsQuery(serverId, {
    enabled: setting.enabled,
    // Respect `staleTimeMs` instead of the `"always"` default so hiding and
    // reopening the sidebar does not trigger an extra fetch or reset `dataUpdatedAt`, and do not
    // refetch stale cached reports when an inactive offscreen drawer warms up on idle.
    refetchOnMount: shouldPoll,
    // Re-read after every update of the reports, so the next poll is due five minutes after the
    // last one landed, however often the summary was hidden in between.
    refetchInterval: shouldPoll ? pollDelay : false,
  });
  useLiveUsageReports(serverId, setting.enabled);
  if (serverId === null || !setting.ready) {
    return { reports: NO_REPORTS, settled: serverId === null };
  }
  if (!setting.enabled) return { reports: NO_REPORTS, settled: true };
  return {
    reports: query.data ?? NO_REPORTS,
    settled: !isConnected || query.dataUpdatedAt > 0 || query.errorUpdatedAt > 0,
  };
}

/**
 * The reports of the account an agent runs under, as its meter's tooltip or sheet shows them.
 * Fetched while either is mounted, so only while it is open. Kept in the cache between opens, so
 * the first frame of a reopen shows them while its own request refreshes them.
 */
export function useAgentUsage(serverId: string, agentId: string): AgentUsageView {
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const canReport = useHostReportsUsage(serverId);
  const usageScopeKey = useAgentUsageScopeKey(serverId, agentId);
  const queryKey = agentUsageQueryKey(serverId, agentId, usageScopeKey);
  const query = useHostQuery({
    serverId,
    queryKey,
    // Consuming the signal cancels the request when the details close, so a report still on its
    // way cannot land under a scope the agent has since left.
    read: (client, { signal }) =>
      streamReports({ client, queryClient, queryKey, serverId, agentId, signal }),
    enabled: canReport,
    // Another agent's reports never stand in while this one's load.
    dataShape: "value",
    // COMPAT(agentUsageScopeKey): added in v0.15.4, remove after 2027-05-09. Without the key,
    // an agent resumed under another login keeps its query, so its reports die with the details.
    gcTime: usageScopeKey === undefined ? 0 : Infinity,
    // The daemon's errors (an unknown agent) do not heal on retry, and reopening the details
    // fetches again; retrying would hold the loading sentence for seconds instead.
    retry: false,
    staleTimeMs: REPORTS_STALE_TIME_MS,
  });
  useLiveUsageReports(serverId, isConnected && canReport);
  const { t } = useTranslation();
  return resolveAgentUsageView({ canReport, isConnected, query: toQueryState(query) }, t);
}

/**
 * Prefix of the composer strip's request IDs, so host logs and the e2e usage fixture can tell its
 * background re-reads from the context window details' own requests.
 */
export const AGENT_USAGE_STRIP_REQUEST_PREFIX = "agent-usage-strip:";

// Ordinary polls use the daemon's five-minute cache.
const AGENT_USAGE_STRIP_REFETCH_MS = 60_000;

/**
 * The agent's usage for the composer strip, re-read every minute while it stays on screen. Kept
 * apart from the details' query, which fetches on each open and drops its reports on close.
 */
export function useAgentUsageStrip(serverId: string, agentId: string): AgentUsageView {
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const canReport = useHostReportsUsage(serverId);
  useLiveUsageReports(serverId, isConnected && canReport);
  const usageScopeKey = useAgentUsageScopeKey(serverId, agentId);
  const queryKey = agentUsageStripQueryKey(serverId, agentId, usageScopeKey);
  const query = useHostQuery({
    serverId,
    queryKey,
    read: (client, { signal }) =>
      streamReports({
        client,
        queryClient,
        queryKey,
        serverId,
        agentId,
        forceRefresh:
          nextStripReset(queryClient.getQueryData<UsageReportEntry[]>(queryKey)) <= Date.now(),
        requestId: `${AGENT_USAGE_STRIP_REQUEST_PREFIX}${crypto.randomUUID()}`,
        signal,
      }),
    enabled: canReport,
    dataShape: "value",
    // A strip for another agent never stands in, and none is kept once it unmounts.
    gcTime: 0,
    retry: false,
    staleTimeMs: AGENT_USAGE_STRIP_REFETCH_MS,
    refetchInterval: AGENT_USAGE_STRIP_REFETCH_MS,
  });
  const resetAt = nextStripReset(query.data);
  const { refetch } = query;
  useEffect(() => {
    if (!isConnected || !canReport || !Number.isFinite(resetAt)) return;
    const timer = setTimeout(
      () => {
        void refetch({ cancelRefetch: false });
      },
      Math.max(0, resetAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [canReport, isConnected, resetAt, refetch]);
  const { t } = useTranslation();
  return resolveAgentUsageView({ canReport, isConnected, query: toQueryState(query) }, t);
}

/** Whether a host reports usage (even while transiently away), read without fetching anything. */
export function useHostReportsUsage(serverId: string): boolean {
  const isSupported = useSessionStore((state) => supportsUsage(state.sessions[serverId]));
  const setting = useUsageSetting(serverId);
  return isSupported && setting.enabled;
}

/** Every host with whether it is connected and reports usage, in host order. */
export function useUsageHosts(): UsageHost[] {
  const hosts = useVisibleHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const connectionStatuses = useHostRuntimeConnectionStatuses(serverIds);
  const firstConnecting = useHostsOnFirstConnection(serverIds);
  const supportedServerIds = useSessionStore(
    useShallow((state) => serverIds.filter((serverId) => supportsUsage(state.sessions[serverId]))),
  );
  const informedServerIds = useSessionStore(
    useShallow((state) => serverIds.filter((serverId) => state.sessions[serverId]?.serverInfo)),
  );
  return useMemo(
    () =>
      hosts.map((host) => {
        const status = connectionStatuses.get(host.serverId);
        const isConnected = status === "online";
        return {
          serverId: host.serverId,
          label: host.label,
          isConnected,
          isConnecting:
            firstConnecting.has(host.serverId) ||
            (isConnected && !informedServerIds.includes(host.serverId)),
          supportsUsage: supportedServerIds.includes(host.serverId),
        };
      }),
    [connectionStatuses, firstConnecting, hosts, informedServerIds, supportedServerIds],
  );
}

function reportRefreshMutationKey(
  serverId: string,
  reportId: string,
  agentId?: string,
  usageScopeKey?: string,
) {
  const baseKey =
    agentId === undefined
      ? usageReportsQueryKey(serverId)
      : agentUsageQueryKey(serverId, agentId, usageScopeKey);
  return [...baseKey, "refresh", reportId] as const;
}

function applyRefreshedReport(
  queryClient: QueryClient,
  serverId: string,
  reportId: string,
  report: UsageReportEntry | null,
  agentId?: string,
) {
  const next = report ? acknowledgeDeferredRefresh(report) : null;
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: hostUsageQueryKey(serverId) })) {
    if (!Array.isArray(query.state.data)) continue;
    if (next === null && agentId !== undefined && query.queryKey[2] === "reports") continue;
    queryClient.setQueryData<UsageReportEntry[]>(
      query.queryKey,
      (reports) => (reports ? replaceReport(reports, reportId, next) : reports),
      { updatedAt: query.state.dataUpdatedAt },
    );
  }
  if (next) rememberHostUsage(queryClient, serverId, [next]);
}

function failRefreshedReport(
  queryClient: QueryClient,
  serverId: string,
  attempted: UsageReportEntry,
  agentId?: string,
  usageScopeKey?: string,
) {
  const scopePrefix =
    agentId === undefined
      ? usageReportsQueryKey(serverId)
      : agentUsageQueryKey(serverId, agentId, usageScopeKey);
  for (const query of queryClient.getQueryCache().findAll({ queryKey: scopePrefix })) {
    recordUsageRefreshFailure(queryClient, query.queryKey, [attempted]);
  }
}

async function executeReportRefresh(
  queryClient: QueryClient,
  serverId: string,
  attempted: UsageReportEntry,
  agentId?: string,
  usageScopeKey?: string,
): Promise<UsageReportEntry | null> {
  const mutationKey = reportRefreshMutationKey(serverId, attempted.id, agentId, usageScopeKey);
  const mutation = queryClient.getMutationCache().build(queryClient, {
    mutationKey,
    mutationFn: (target: UsageReportEntry) => getReport(serverId, target.id, true, agentId),
  });
  try {
    const report = await mutation.execute(attempted);
    applyRefreshedReport(queryClient, serverId, attempted.id, report, agentId);
    return report;
  } catch (error) {
    failRefreshedReport(queryClient, serverId, attempted, agentId, usageScopeKey);
    throw error;
  }
}

/** Whether an Antigravity report needs an on-demand refresh when the user opens a usage panel. */
export function needsOnOpenUsageRefresh(entry: UsageReportEntry, now: number): boolean {
  if (entry.sourceId !== "antigravity" || entry.refresh !== "manual" || entry.savedOnly) {
    return false;
  }
  if (entry.report.status === "unavailable") return false;
  if (entry.report.status === "available") {
    const at = Date.parse(entry.successfulAt ?? entry.fetchedAt);
    return !Number.isFinite(at) || now - at >= MANUAL_READING_TTL_MS;
  }
  if (entry.report.status === "error") {
    const at = Date.parse(entry.fetchedAt);
    return !Number.isFinite(at) || now - at >= MANUAL_READING_TTL_MS;
  }
  return true;
}

/**
 * Automatically refreshes unfetched or stale (>= 5m) Antigravity reports once per panel-open
 * session, without polling in the background while closed.
 */
export function useAutoRefreshManualUsageOnOpen(input: {
  enabled: boolean;
  views: readonly {
    host: { serverId: string; isConnected?: boolean; supportsUsage?: boolean };
    view: UsageView;
  }[];
}): void {
  const { enabled, views } = input;
  const queryClient = useQueryClient();
  const attemptedRef = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) {
      attemptedRef.current.clear();
      return;
    }
    const now = Date.now();
    for (const { host, view } of views) {
      if (host.isConnected === false || host.supportsUsage === false || view.kind !== "ready") {
        continue;
      }
      for (const entry of view.reports) {
        const attemptKey = `${host.serverId}\0${entry.id}`;
        if (attemptedRef.current.has(attemptKey)) continue;
        if (!needsOnOpenUsageRefresh(entry, now)) continue;
        const mutationKey = reportRefreshMutationKey(host.serverId, entry.id);
        if (queryClient.isMutating({ mutationKey, exact: true }) > 0) {
          attemptedRef.current.add(attemptKey);
          continue;
        }
        attemptedRef.current.add(attemptKey);
        void executeReportRefresh(queryClient, host.serverId, entry).catch(() => undefined);
      }
    }
  }, [enabled, queryClient, views]);
}

/** Same on-open refresh for an agent's context-window usage details sheet/popover. */
export function useAutoRefreshAgentManualUsageOnOpen(input: {
  enabled: boolean;
  serverId: string;
  agentId: string;
  view: AgentUsageView;
}): void {
  const { enabled, serverId, agentId, view } = input;
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const usageScopeKey = useAgentUsageScopeKey(serverId, agentId);
  const attemptedRef = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) {
      attemptedRef.current.clear();
      return;
    }
    if (!isConnected || view.kind !== "ready") return;
    const now = Date.now();
    for (const entry of view.reports) {
      const attemptKey = `${serverId}\0${agentId}\0${usageScopeKey ?? ""}\0${entry.id}`;
      if (attemptedRef.current.has(attemptKey)) continue;
      if (!needsOnOpenUsageRefresh(entry, now)) continue;
      const mutationKey = reportRefreshMutationKey(serverId, entry.id, agentId, usageScopeKey);
      if (queryClient.isMutating({ mutationKey, exact: true }) > 0) {
        attemptedRef.current.add(attemptKey);
        continue;
      }
      attemptedRef.current.add(attemptKey);
      void executeReportRefresh(queryClient, serverId, entry, agentId, usageScopeKey).catch(
        () => undefined,
      );
    }
  }, [agentId, enabled, isConnected, queryClient, serverId, usageScopeKey, view]);
}

/**
 * Refreshes a host report, or the agent's session reports. The result replaces the card
 * in the requesting view. Host and agent views can use different logins of the same account.
 */
export function useReportRefresh(
  serverId: string,
  entry: UsageReportEntry,
  agentId?: string,
): { refresh: () => void; refreshState: UsageRefresh } {
  const queryClient = useQueryClient();
  const usageScopeKey = useAgentUsageScopeKey(serverId, agentId);
  const mutationKey = reportRefreshMutationKey(serverId, entry.id, agentId, usageScopeKey);
  const isMutating = useIsMutating({ mutationKey, exact: true }) > 0;
  const mutation = useMutation({
    mutationKey,
    mutationFn: (attempted: UsageReportEntry) => getReport(serverId, attempted.id, true, agentId),
    onSuccess: (report, attempted) => {
      applyRefreshedReport(queryClient, serverId, attempted.id, report, agentId);
    },
    onError: (_error, attempted) => {
      failRefreshedReport(queryClient, serverId, attempted, agentId, usageScopeKey);
    },
  });
  const { mutate } = mutation;
  const refresh = useCallback(() => mutate(entry), [mutate, entry]);
  return {
    refresh,
    refreshState: isMutating ? "pending" : resolveUsageRefresh(mutation),
  };
}
