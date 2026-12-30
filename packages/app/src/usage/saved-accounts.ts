import { UsageReportEntrySchema } from "@getpaseo/protocol/messages";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Query, QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { readValidatedJson } from "@/storage/validated-storage";
import { usedPercent } from "./model";
import type { UsageReportEntry } from "./types";

// Only account identity, quota samples and the last successful meters belong on disk. Never save
// plugin error text, login diagnostics, SVGs, arbitrary details or agent reports.
const accountSchema = UsageReportEntrySchema.pick({
  id: true,
  sourceId: true,
  sourceLabel: true,
  account: true,
  providerInstances: true,
  refresh: true,
  fetchedAt: true,
  defaultEnabled: true,
  lastSuccessful: true,
}).extend({
  quotaHistory: z
    .array(z.object({ at: z.number(), reset: z.string(), id: z.string(), used: z.number() }))
    .optional(),
});
export type SavedAccount = z.infer<typeof accountSchema>;

function storageKey(serverId: string) {
  return `@paseo:usage-accounts:v1:${serverId}`;
}

export function dailyHistoryStorageKey(serverId: string) {
  return `@paseo:usage-history:v1:${serverId}`;
}

// Keep the durable roster out of the live query prefix: invalidating a provider,
// settling a stream or receiving a push must never replace the entire roster.
export function savedAccountsQuery(serverId: string) {
  return {
    queryKey: ["usage-accounts", serverId] as const,
    queryFn: async () =>
      (await readValidatedJson(AsyncStorage, storageKey(serverId), z.array(accountSchema))) ?? [],
    dataShape: "value" as const,
    networkMode: "always" as const,
    immutableWhen: () => true,
    retry: false,
  };
}

function observedAt(entry: UsageReportEntry) {
  if (entry.report.status !== "available" || entry.refreshDeferred || entry.forecastStale)
    return NaN;
  return Date.parse(entry.report.observedAt ?? entry.successfulAt ?? entry.fetchedAt);
}

export function recordQuota(entry: UsageReportEntry, previous?: SavedAccount) {
  const history = previous?.quotaHistory ?? [];
  const at = observedAt(entry);
  if (!Number.isFinite(at) || entry.report.status !== "available") return history;
  const next = history.filter(
    (point) => point.at >= at - 24 * 3600_000 && Date.parse(point.reset) > at,
  );
  for (const window of entry.report.windows) {
    const used = usedPercent(window);
    const reset = window.resetsAt;
    if (used == null || !reset || !(Date.parse(reset) > at)) continue;
    const last = next.findLast((point) => point.id === window.id);
    if (last && last.at >= at) continue;
    if (last && (last.reset !== reset || used < last.used)) {
      for (let i = next.length - 1; i >= 0; i--) if (next[i]?.id === window.id) next.splice(i, 1);
    } else if (last && at - last.at < 5 * 60_000) continue;
    next.push({ at, reset, id: window.id, used });
  }
  return next.slice(-512);
}

function saveAccount(entry: UsageReportEntry, previous?: SavedAccount): SavedAccount {
  const { id, sourceId, sourceLabel, fetchedAt, refresh, defaultEnabled } = entry;
  const reading =
    entry.report.status === "available"
      ? { fetchedAt: entry.successfulAt ?? fetchedAt, report: entry.report }
      : (entry.lastSuccessful ?? previous?.lastSuccessful);
  const providerInstances = entry.providerInstances ?? previous?.providerInstances;
  return {
    id,
    sourceId,
    sourceLabel,
    fetchedAt,
    refresh,
    defaultEnabled,
    ...(providerInstances?.length ? { providerInstances } : {}),
    account: { label: entry.account.label || previous?.account.label },
    quotaHistory: recordQuota(entry, previous),
    lastSuccessful: reading && {
      fetchedAt: reading.fetchedAt,
      report: {
        status: "available",
        planLabel: reading.report.planLabel,
        windows: reading.report.windows,
        balances: reading.report.balances,
      },
    },
  };
}

const writes = new Map<string, Promise<void>>();
// Coalesce streaming updates that arrive while storage is busy. A newly paired host
// with the same server ID has its own query and cannot inherit a pending batch.
const pending = new WeakMap<Query, Map<string, UsageReportEntry>>();

function enqueue(serverId: string, write: () => Promise<void>): Promise<void> {
  const next = (writes.get(serverId) ?? Promise.resolve())
    .then(write)
    .catch(() => {
      // Storage may be unavailable. Live usage must still work.
    })
    .finally(() => {
      if (writes.get(serverId) === next) writes.delete(serverId);
    });
  writes.set(serverId, next);
  return next;
}

function claimedInstancesBySource(
  entries: Iterable<Pick<UsageReportEntry, "id" | "sourceId" | "providerInstances">>,
) {
  const bySource = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!entry.providerInstances?.length) continue;
    let ids = bySource.get(entry.sourceId);
    if (!ids) {
      ids = new Set<string>();
      bySource.set(entry.sourceId, ids);
    }
    for (const instance of entry.providerInstances) ids.add(instance.id);
  }
  return bySource;
}

function isSupersededByClaimedInstances(
  account: Pick<SavedAccount, "sourceId" | "providerInstances">,
  claimedBySource: Map<string, Set<string>>,
): boolean {
  const instances = account.providerInstances;
  if (!instances?.length) return false;
  const claimed = claimedBySource.get(account.sourceId);
  if (!claimed?.size) return false;
  return instances.every((instance) => claimed.has(instance.id));
}

export function rememberHostUsage(
  client: QueryClient,
  serverId: string,
  reports: UsageReportEntry[],
) {
  if (!reports.length) return;
  const options = savedAccountsQuery(serverId);
  const list = client.getQueryCache().find({ queryKey: ["usage", serverId, "reports"] });
  if (!list) return;
  const batch = pending.get(list) ?? new Map<string, UsageReportEntry>();
  for (const report of reports) batch.set(report.id, report);
  if (pending.has(list)) return;
  pending.set(list, batch);
  void enqueue(serverId, async () => {
    pending.delete(list);
    if (client.getQueryCache().find({ queryKey: list.queryKey }) !== list) return;
    const previous = await client.ensureQueryData(options);
    if (client.getQueryCache().find({ queryKey: list.queryKey }) !== list) return;
    const accounts = new Map(previous.map((account) => [account.id, account]));
    const claimed = claimedInstancesBySource(batch.values());
    for (const [id, existing] of accounts) {
      if (!batch.has(id) && isSupersededByClaimedInstances(existing, claimed)) {
        accounts.delete(id);
      }
    }
    for (const entry of batch.values()) {
      accounts.set(entry.id, saveAccount(entry, accounts.get(entry.id)));
    }
    const next = client.setQueryData(options.queryKey, [...accounts.values()]);
    if (next !== previous) await AsyncStorage.setItem(storageKey(serverId), JSON.stringify(next));
  });
}

export function saveDailyHistory(serverId: string, history: string) {
  void enqueue(serverId, () => AsyncStorage.setItem(dailyHistoryStorageKey(serverId), history));
}

export function includeSavedAccounts(live: UsageReportEntry[] | undefined, saved?: SavedAccount[]) {
  if (!saved?.length) return live;
  const accounts = new Map(saved.map((entry) => [entry.id, entry]));
  const result: UsageReportEntry[] = [];
  const claimed = claimedInstancesBySource(live ?? []);
  for (const entry of live ?? []) {
    const known = accounts.get(entry.id);
    accounts.delete(entry.id);
    result.push(
      known
        ? {
            ...entry,
            ...(known.quotaHistory?.length ? { quotaHistory: known.quotaHistory } : {}),
            ...(entry.report.status === "not_fetched" &&
            !entry.lastSuccessful &&
            known.lastSuccessful
              ? { lastSuccessful: known.lastSuccessful }
              : {}),
            account: entry.account.label ? entry.account : known.account,
          }
        : entry,
    );
  }
  for (const entry of accounts.values()) {
    if (isSupersededByClaimedInstances(entry, claimed)) continue;
    result.push({ ...entry, savedOnly: true, report: { status: "not_fetched" } });
  }
  return result;
}

export async function forgetHostUsage(client: QueryClient, serverId: string) {
  client.removeQueries({ queryKey: ["usage", serverId] });
  client.removeQueries({ queryKey: savedAccountsQuery(serverId).queryKey });
  await enqueue(serverId, async () => {
    await Promise.all([
      AsyncStorage.removeItem(storageKey(serverId)),
      AsyncStorage.removeItem(dailyHistoryStorageKey(serverId)),
    ]);
  });
}
