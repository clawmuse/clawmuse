import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { formatUsageErrorMessage } from "@/utils/error-messages";
import { usageCopy } from "./copy";
import { formatAmount, formatDeferredRetryLabel, formatRetryLabel } from "./format";
import type { UsageDisplayAs } from "./preferences";
import type {
  AvailableUsageReport,
  UsageBalance,
  UsageReport,
  UsageReportEntry,
  UsageView,
  UsageWindow,
} from "./types";

export type UsageProviderFilter = "all" | "antigravity" | "chatgpt" | "claude";
export type UsageProviderGroup = Exclude<UsageProviderFilter, "all">;

export function resolveUsageProviderGroup(input: {
  id?: string | null;
  sourceId?: string | null;
  sourceLabel?: string | null;
  logo?: string | null;
  providerLabel?: string | null;
}): UsageProviderGroup | null {
  const candidates = [
    input.sourceId,
    input.logo,
    input.providerLabel,
    input.sourceLabel,
    input.id?.split(":")[0],
  ];
  for (const raw of candidates) {
    const value = raw?.trim().toLowerCase();
    if (!value) continue;
    if (value === "antigravity" || value.includes("antigravity")) return "antigravity";
    if (
      value === "codex" ||
      value === "chatgpt" ||
      value === "openai" ||
      value.includes("codex") ||
      value.includes("chatgpt") ||
      value.includes("openai")
    ) {
      return "chatgpt";
    }
    if (value === "claude" || value.includes("claude")) return "claude";
  }
  return null;
}

export function matchesUsageProviderFilter(
  filter: UsageProviderFilter,
  input: Parameters<typeof resolveUsageProviderGroup>[0],
): boolean {
  if (filter === "all") return true;
  return resolveUsageProviderGroup(input) === filter;
}

export function isAntigravityGptWindow(
  window: Pick<UsageWindow, "id" | "label" | "shortLabel">,
): boolean {
  const id = window.id.trim().toLowerCase();
  if (
    id.startsWith("3p-") ||
    id.startsWith("3p_") ||
    id.includes("claude-gpt") ||
    id.includes("claude_gpt") ||
    /(?:^|[-_:])gpt(?:$|[-_:])/.test(id)
  ) {
    return true;
  }
  const text = `${window.label} ${window.shortLabel ?? ""}`;
  return /\b(?:claude\s*(?:and|&|\/)\s*gpt|gpt)\b/i.test(text);
}

export function usedPercent(window: UsageWindow): number | null {
  if (window.usedPct != null) return window.usedPct;
  if (window.remainingPct != null) return 100 - window.remainingPct;
  return null;
}

/** The percent a window shows under the user's used/remaining preference. */
export function displayPercent(window: UsageWindow, displayAs: UsageDisplayAs): number | null {
  if (displayAs === "used") return usedPercent(window);
  if (window.remainingPct != null) return window.remainingPct;
  const used = usedPercent(window);
  return used == null ? null : 100 - used;
}

/**
 * A pinnable row's accessible label: what pinning it pins, then what the row shows. The row is a
 * checkbox, so its checked state says whether it is pinned: "Pin Claude Session, 31% · resets in
 * 2h", checked.
 */
export function usagePinRowLabel(input: {
  pinLabel: string;
  value: string;
  trailing: string | null | undefined;
}): string {
  const summary = input.trailing ? `${input.value} · ${input.trailing}` : input.value;
  return `${input.pinLabel}, ${summary}`;
}

export interface ResolvedBalance {
  /** What the balance card row shows: "$14.00 / $50.00", "420 left", "$3.20". */
  amountText: string;
  /** The share of the limit used, when the balance has a limit. */
  usedPct: number | null;
  /** The meter fill share, respecting `displayAs` when provided. */
  fillPct: number | null;
}

/**
 * Which amounts a balance reads as: used of its limit, else what is left, else what was used. The
 * card row and the sidebar each format these, so they always agree on what a balance shows.
 */
export type BalanceAmount =
  | { kind: "ofLimit"; used: number | null; limit: number }
  | { kind: "remaining"; remaining: number }
  | { kind: "used"; used: number };

export function resolveBalanceAmount(balance: UsageBalance): BalanceAmount | null {
  const { used, remaining, limit } = balance;
  if (limit != null && limit > 0) {
    const usedAmount = used ?? (remaining != null ? limit - remaining : null);
    return { kind: "ofLimit", used: usedAmount, limit };
  }
  if (remaining != null) return { kind: "remaining", remaining };
  if (used != null) return { kind: "used", used };
  return null;
}

/** A balance as its card row reads it. */
export function resolveBalance(
  balance: UsageBalance,
  t: TFunction = i18n.t,
  locale?: string,
  displayAs?: UsageDisplayAs,
): ResolvedBalance {
  const amount = resolveBalanceAmount(balance);
  const format = (value: number) => formatAmount(value, balance.unit, locale);
  switch (amount?.kind) {
    case "ofLimit": {
      const usedPct = amount.used != null ? (amount.used / amount.limit) * 100 : null;
      const usedText = amount.used != null ? format(amount.used) : "—";
      const remainingAmount =
        balance.remaining ?? (amount.used != null ? Math.max(0, amount.limit - amount.used) : null);
      const shownAmount = displayAs === "remaining" ? remainingAmount : amount.used;
      const amountText =
        displayAs && shownAmount != null
          ? t(
              displayAs === "remaining" ? "usageMonitoring.remainingOf" : "usageMonitoring.usedOf",
              {
                amount: format(shownAmount),
                limit: format(amount.limit),
              },
            )
          : `${usedText} / ${format(amount.limit)}`;
      return {
        amountText,
        usedPct,
        fillPct: displayAs === "remaining" && usedPct !== null ? 100 - usedPct : usedPct,
      };
    }
    case "remaining":
      return {
        amountText: t("providerUsage.values.remaining", { amount: format(amount.remaining) }),
        usedPct: null,
        fillPct: null,
      };
    case "used":
      return { amountText: format(amount.used), usedPct: null, fillPct: null };
    case undefined:
      return { amountText: "—", usedPct: null, fillPct: null };
  }
}

/** The outcome of a user-requested usage refresh. */
export type UsageRefresh = "idle" | "pending" | "failed";

export function resolveUsageRefresh(mutation: {
  isPending: boolean;
  isError: boolean;
}): UsageRefresh {
  if (mutation.isPending) return "pending";
  if (mutation.isError) return "failed";
  return "idle";
}

/** Keep quota readings after a failed refresh and attach the outcome to the readings it targeted. */
export function markUsageRefreshFailure(
  current: UsageReportEntry[] | undefined,
  attempted: readonly UsageReportEntry[],
): UsageReportEntry[] | undefined {
  const attemptedAt = new Map(attempted.map((entry) => [entry.id, entry.fetchedAt]));
  return current?.map((entry) =>
    attemptedAt.get(entry.id) === entry.fetchedAt && !entry.forecastStale
      ? { ...entry, forecastStale: true }
      : entry,
  );
}

/**
 * A host's report list with one report swapped for its refreshed copy, in place.
 * `null` means the daemon no longer knows the ID, so the report leaves the list.
 */
export function replaceReport(
  reports: readonly UsageReportEntry[],
  reportId: string,
  refreshed: UsageReportEntry | null,
): UsageReportEntry[] {
  if (!refreshed) return reports.filter((report) => report.id !== reportId);
  return reports.map((report) =>
    report.id === reportId ? laterFetched(report, refreshed) : report,
  );
}

/** Marks a deferred report as explicitly refreshed by the user so the card acknowledges it. */
export function acknowledgeDeferredRefresh(entry: UsageReportEntry): UsageReportEntry {
  if (entry.report.status === "available" && entry.refreshDeferred) {
    return { ...entry, deferredRefreshAcknowledged: true };
  }
  return entry;
}

/**
 * The later-fetched of two copies of one report. A list request's copies were fetched when it
 * started, so a Refresh that lands while it streams is newer than what the request still delivers.
 */
function laterFetched(shown: UsageReportEntry, arriving: UsageReportEntry): UsageReportEntry {
  const shownAt = Date.parse(shown.fetchedAt);
  const arrivingAt = Date.parse(arriving.fetchedAt);
  if (shownAt > arrivingAt || (shownAt === arrivingAt && shown.forecastStale)) return shown;
  if (
    shown.deferredRefreshAcknowledged &&
    !arriving.deferredRefreshAcknowledged &&
    arriving.report.status === "available" &&
    arriving.refreshDeferred
  ) {
    return { ...arriving, deferredRefreshAcknowledged: true };
  }
  return arriving;
}

/**
 * A report list with a report the host pushed in place of its copy. A list without that report
 * stays as it is: the push names an account, not the lists that show it. The push carries usage
 * only, so the listed copy's `defaultEnabled` hint stays.
 */
export function applyPushedReport(
  reports: UsageReportEntry[] | undefined,
  pushed: UsageReportEntry,
): UsageReportEntry[] | undefined {
  const shown = reports?.find((entry) => entry.id === pushed.id);
  if (!reports || !shown) return reports;
  const next =
    shown.defaultEnabled === undefined
      ? pushed
      : { ...pushed, defaultEnabled: shown.defaultEnabled };
  if (laterFetched(shown, next) === shown) return reports;
  return replaceReport(reports, pushed.id, next);
}

/**
 * How long until the next poll, counted from the last time the reports were updated rather than
 * from when the poller mounted, so hiding and showing the summary keeps the schedule. A failed
 * report is polled again sooner; the daemon decides when a retry reaches the vendor. A failure
 * that says when to retry, such as a rate limit, is polled at that time and no sooner. A manual
 * report changes only on the user's Refresh and is no reason to poll sooner.
 */
export function nextUsagePollDelayMs(input: {
  reports: readonly UsageReportEntry[] | undefined;
  updatedAt: number;
  now: number;
  intervalMs: number;
  errorIntervalMs: number;
}): number {
  let failed = false;
  let retryAt = Number.POSITIVE_INFINITY;
  for (const entry of input.reports ?? []) {
    if (entry.refresh === "manual") continue;
    if (entry.report.status === "error") {
      const waitsUntil = entry.report.retryAt ? Date.parse(entry.report.retryAt) : Number.NaN;
      if (waitsUntil > input.now) retryAt = Math.min(retryAt, waitsUntil);
      else failed = true;
    } else if (entry.report.status === "available" && entry.refreshDeferred) {
      const waitsUntil = Date.parse(entry.refreshDeferred.retryAt);
      if (waitsUntil > input.now) retryAt = Math.min(retryAt, waitsUntil);
    }
  }
  const interval = failed ? input.errorIntervalMs : input.intervalMs;
  const scheduled = input.updatedAt <= 0 ? interval : interval - (input.now - input.updatedAt);
  return Math.max(1_000, Math.min(scheduled, retryAt - input.now));
}

/**
 * A report list with one streamed report in place of its previous copy, or appended if new. A
 * copy fetched after the streamed one stays.
 */
export function upsertReport(
  reports: readonly UsageReportEntry[] | undefined,
  report: UsageReportEntry,
): UsageReportEntry[] {
  if (!reports?.some((entry) => entry.id === report.id)) return [...(reports ?? []), report];
  return reports.map((entry) => (entry.id === report.id ? laterFetched(entry, report) : entry));
}

/**
 * Keep displayed reports in place: the finished list is in fetch-completion order, which can
 * change on every refresh. Drop missing reports, append new ones, and keep newer fetched copies.
 */
export function settleReports(
  shown: readonly UsageReportEntry[] | undefined,
  finished: readonly UsageReportEntry[],
): UsageReportEntry[] {
  const remaining = new Map(finished.map((report) => [report.id, report]));
  const settled: UsageReportEntry[] = [];
  for (const report of shown ?? []) {
    const arriving = remaining.get(report.id);
    if (!arriving) {
      continue;
    }
    settled.push(laterFetched(report, arriving));
    remaining.delete(report.id);
  }
  return [...settled, ...remaining.values()];
}

export interface UsageQueryState {
  data: UsageReportEntry[] | undefined;
  error: unknown;
  isFetching: boolean;
}

// Staleness threshold for manual readings: older values stay visible (dimmed) and refresh on panel open.
export const MANUAL_READING_TTL_MS = 5 * 60_000;

export function isManualReadingStale(entry: UsageReportEntry, now: number): boolean {
  if (entry.refresh !== "manual") return false;
  const snapshot = resolveUsageSnapshot(entry);
  if (!snapshot) return false;
  if (snapshot.retained || entry.forecastStale || entry.savedOnly) return true;
  const fetchedMs = Date.parse(snapshot.successfulAt);
  return !Number.isFinite(fetchedMs) || now - fetchedMs >= MANUAL_READING_TTL_MS;
}

function currentAntigravityWindows(windows: UsageWindow[], now: number): UsageWindow[] {
  const withoutExpiredStops = windows.filter((window) => {
    const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
    return !(usedPercent(window) === 100 && Number.isFinite(reset) && reset <= now);
  });
  const hasActiveSyntheticLimit = withoutExpiredStops.some((window) => {
    if (!window.id.endsWith("-limit") || usedPercent(window) !== 100) return false;
    const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
    return !Number.isFinite(reset) || reset > now;
  });
  const eligible = hasActiveSyntheticLimit
    ? withoutExpiredStops
    : withoutExpiredStops.filter(
        (window) =>
          window.usedPct != null ||
          window.remainingPct != null ||
          /\bdisabled\b/i.test(window.label),
      );
  const active = eligible.filter((window) => {
    const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
    return !Number.isFinite(reset) || reset > now;
  });
  return active.length > 0 ? active : eligible;
}

function currentHostReport(entry: UsageReportEntry, now: number): UsageReportEntry {
  if (entry.sourceId !== "antigravity" || entry.refresh !== "manual") return entry;
  const snapshot = resolveUsageSnapshot(entry);
  if (!snapshot) return entry;
  const windows = currentAntigravityWindows(snapshot.report.windows, now);
  if (windows.length === snapshot.report.windows.length) return entry;
  const report = { ...snapshot.report, windows };
  if (snapshot.retained) {
    return {
      ...entry,
      lastSuccessful: windows.length ? { fetchedAt: snapshot.successfulAt, report } : undefined,
    };
  }
  return windows.length
    ? { ...entry, report }
    : { ...entry, successfulAt: undefined, report: { status: "not_fetched" } };
}

export function resolveUsageView(
  input: {
    enabled?: boolean;
    hostLabel: string;
    isConnected: boolean;
    supportsUsage: boolean;
    query: UsageQueryState | undefined;
    refreshState?: UsageRefresh;
    now?: number;
  },
  t: TFunction = i18n.t,
): UsageView {
  const { hostLabel, isConnected, supportsUsage, query, refreshState } = input;
  if (isConnected && !supportsUsage && !query?.data?.some((entry) => entry.savedOnly)) {
    return {
      kind: "unavailable",
      message: t("providerUsage.hostUpgradeRequired", { host: hostLabel }),
    };
  }
  if (input.enabled === false) {
    return { kind: "off", message: t("providerUsage.off", { host: hostLabel }) };
  }
  if (query?.data) {
    const now = input.now ?? Date.now();
    return {
      kind: "ready",
      reports: query.data.map((entry) => currentHostReport(entry, now)),
      isRefreshing: query.isFetching || refreshState === "pending",
      refreshFailed: refreshState === "failed",
    };
  }
  if (!isConnected) {
    return {
      kind: "unavailable",
      message: t("providerUsage.hostUnavailable", { host: hostLabel }),
    };
  }
  if (query?.error) {
    return {
      kind: "error",
      message: query.error instanceof Error ? query.error.message : String(query.error),
    };
  }
  return { kind: "loading" };
}

/** What a meter popover shows of its agent's usage: nothing while the host cannot say. */
export type AgentUsageView =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; reports: UsageReportEntry[] };

export function resolveAgentUsageView(
  input: {
    canReport: boolean;
    isConnected?: boolean;
    query: UsageQueryState;
  },
  t: TFunction = i18n.t,
): AgentUsageView {
  const { canReport, isConnected = true, query } = input;
  if (!canReport) return { kind: "none" };
  if (!isConnected) {
    return query.data && query.data.length > 0
      ? { kind: "ready", reports: query.data }
      : { kind: "none" };
  }
  // A failed request keeps the reports from before it, or those that streamed in before it failed;
  // shown alone they would pass for the agent's complete, current usage.
  if (query.error) {
    const reason = query.error instanceof Error ? query.error.message : String(query.error);
    return { kind: "error", message: t("providerUsage.agentError", { reason }) };
  }
  if (query.data) {
    return query.data.length === 0 ? { kind: "none" } : { kind: "ready", reports: query.data };
  }
  return { kind: "loading" };
}

export interface UsageHost {
  serverId: string;
  label: string;
  isConnected: boolean;
  /** On its first connection attempt, or connected and not yet told what it supports. A host
   * retrying after that attempt ended is not connecting: it has no usage until it is back. */
  isConnecting?: boolean;
  supportsUsage: boolean;
}

/** Where usage looks for its host: the user's saved pick, then the workspace they are in. */
export interface UsageHostChoice {
  pickedServerId: string | null;
  activeServerId: string | null;
  hosts: readonly UsageHost[];
}

/**
 * The host the sidebar Usage row reads: the picked host, else the active workspace's host, else the
 * first host. Each only while it reports usage. Connected hosts come first; while none of them
 * reports usage the row stays with a host that is away and shows what was last read from it.
 */
export function resolveUsageHostId(choice: UsageHostChoice): string | null {
  const reporting = choice.hosts.filter((host) => host.supportsUsage);
  const connected = reporting.filter((host) => host.isConnected);
  const candidates = connected.length > 0 ? connected : reporting;
  const find = (serverId: string | null) => candidates.find((host) => host.serverId === serverId);
  return (
    (find(choice.pickedServerId) ?? find(choice.activeServerId) ?? candidates[0])?.serverId ?? null
  );
}

/** Whether the sidebar Usage row has no host yet only because a host is still connecting. */
export function isUsageHostPending(choice: UsageHostChoice): boolean {
  return (
    resolveUsageHostId(choice) === null && choice.hosts.some((host) => Boolean(host.isConnecting))
  );
}

/** The picker supplies the visible computers with a connection or saved history. */
export function resolveUsageModalHostId(choice: UsageHostChoice): string | null {
  if (choice.hosts.length === 0) return null;
  const picked = choice.hosts.find((host) => host.serverId === choice.pickedServerId);
  return picked?.serverId ?? ALL_HOSTS_OPTION_ID;
}

export interface UsageSnapshot {
  report: AvailableUsageReport;
  successfulAt: string;
  retained: boolean;
}

/** The latest successful values and their freshness, independent of the latest attempt's outcome. */
export function resolveUsageSnapshot(entry: UsageReportEntry): UsageSnapshot | null {
  if (entry.report.status === "available") {
    // COMPAT(usageSuccessfulAt): added in v0.12.0, remove after 2027-04-17 once daemon floor >= v0.12.0.
    // Old daemons expose only attempt time for available reports, never for failures.
    return {
      report: entry.report,
      successfulAt: entry.successfulAt ?? entry.fetchedAt,
      retained: false,
    };
  }
  // COMPAT(usageLastSuccessful): added in v0.12.0, remove after 2027-04-17 once daemon floor >= v0.12.0.
  // Older daemons cannot provide history; a failed attempt is never a successful update.
  const retained = entry.lastSuccessful;
  if (!retained) return null;
  return { report: retained.report, successfulAt: retained.fetchedAt, retained: true };
}

/** Weekly resets take precedence, with the account-wide window ahead of scoped weekly windows. */
function usageResetOrder(entry: UsageReportEntry, now: number): [group: number, resetsAt: number] {
  const windows = resolveUsageSnapshot(entry)?.report.windows ?? [];
  let accountWeek = Infinity;
  let scopedWeek = Infinity;
  let other = Infinity;
  for (const window of windows) {
    const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
    if (!Number.isFinite(resetsAt) || resetsAt <= now) continue;
    if (window.id === "weekly" || window.id === "seven_day") {
      accountWeek = Math.min(accountWeek, resetsAt);
    } else if (
      window.durationSeconds === 7 * 86_400 ||
      /(^|[:_-])weekly($|[:_-])/.test(window.id) ||
      /^(weekly|7-day limit|1-week limit)$/i.test(window.label)
    ) {
      scopedWeek = Math.min(scopedWeek, resetsAt);
    } else {
      other = Math.min(other, resetsAt);
    }
  }
  if (accountWeek !== Infinity) return [0, accountWeek];
  if (scopedWeek !== Infinity) return [0, scopedWeek];
  if (other !== Infinity) return [1, other];
  return [2, 0];
}

/** Equal reset times keep their relative positions from the regular card order. */
export function sortUsageReportsByReset<T extends { entry: UsageReportEntry }>(
  reports: readonly T[],
  now: number,
): T[] {
  return reports
    .map((report) => {
      const [group, resetsAt] = usageResetOrder(report.entry, now);
      return { report, group, resetsAt };
    })
    .sort((a, b) => a.group - b.group || a.resetsAt - b.resetsAt)
    .map(({ report }) => report);
}

/** Current outcome owns messages; only a successful poll owns values and freshness. */
export function resolveUsageReport(entry: UsageReportEntry, t: TFunction, now = Date.now()) {
  const snapshot = resolveUsageSnapshot(entry);
  const messages = usageFailureMessages(entry, t, now);
  const deferredRetryAt =
    entry.report.status === "available" ? (entry.refreshDeferred?.retryAt ?? null) : null;
  const notice = usageNotice(entry, deferredRetryAt, t, now);
  if (!snapshot) {
    return {
      forecastAt: null,
      windows: [],
      balances: [],
      details: [],
      planLabel: null,
      successfulAt: null,
      retained: false,
      messages,
      deferredRetryAt,
      notice,
    };
  }
  const { report } = snapshot;
  const staleManual = isManualReadingStale(entry, now);
  return {
    forecastAt:
      !snapshot.retained && !entry.forecastStale && !staleManual
        ? (report.observedAt ?? snapshot.successfulAt)
        : null,
    windows: report.windows,
    balances: report.balances ?? [],
    details: report.details ?? [],
    planLabel: report.planLabel ?? null,
    successfulAt: snapshot.successfulAt,
    retained: snapshot.retained,
    messages,
    deferredRetryAt,
    notice,
  };
}

function usageNotice(
  entry: UsageReportEntry,
  deferredRetryAt: string | null,
  t: TFunction,
  now: number,
): string | null {
  if (entry.savedOnly) return null;
  if (entry.report.status === "not_fetched") {
    return entry.lastSuccessful
      ? null
      : t("providerUsage.notFetched", { source: entry.sourceLabel });
  }
  if (deferredRetryAt && entry.deferredRefreshAcknowledged) {
    return formatDeferredRetryLabel(deferredRetryAt, now, t);
  }
  return null;
}

/** Why the latest attempt failed, one line per login; empty unless it failed. */
function usageFailureMessages(entry: UsageReportEntry, t: TFunction, now: number): string[] {
  const { report } = entry;
  if (report.status !== "error" && report.status !== "unavailable") return [];
  if (!entry.loginErrors?.length) return [usageProblemText(report, t, now)];
  const messages = entry.loginErrors.map(({ harness, report: loginReport }) => {
    const message = usageProblemText(loginReport, t, now);
    return harness === entry.sourceLabel ? message : `${harness}: ${message}`;
  });
  return [...new Set(messages)];
}

function usageProblemText(
  report: Exclude<UsageReport, { status: "not_fetched" }>,
  t: TFunction,
  now: number,
): string {
  if (report.status === "error") {
    const retry = report.retryAt ? formatRetryLabel(report.retryAt, now, t) : null;
    const message = formatUsageErrorMessage(report.error, t);
    return retry ? `${message} ${retry}` : message;
  }
  if (report.status === "unavailable") return usageCopy.problem(report.problem, new Date(), t);
  return "";
}
