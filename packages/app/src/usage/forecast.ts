import { MANUAL_READING_TTL_MS, resolveUsageSnapshot, usedPercent, type UsageHost } from "./model";
import { usagePace } from "./pace";
import type { UsageReportEntry, UsageView, UsageWindow } from "./types";

const HOUR = 3600_000;
function estimate(entry: UsageReportEntry, window: UsageWindow, observed: string, now: number) {
  const used = usedPercent(window);
  const at = Date.parse(observed);
  const reset = Date.parse(window.resetsAt ?? "");
  const fallback = usagePace(window, observed, now);
  if (used === null || used >= 100 || !(reset > now) || window.runsOutAt) return { pace: fallback };
  const first = entry.quotaHistory?.find(
    (point) =>
      point.id === window.id &&
      point.reset === window.resetsAt &&
      point.at <= at - 5 * 60_000 &&
      point.at >= at - 3 * HOUR &&
      point.used < used,
  );
  if (!first) return { pace: fallback };
  const rate = ((used - first.used) * HOUR) / (at - first.at);
  const end = at + ((100 - used) * HOUR) / rate;
  const pace: ReturnType<typeof usagePace> =
    end < reset
      ? { kind: "runsOut", at: new Date(end).toISOString() }
      : { kind: used + (rate * (reset - at)) / HOUR >= 90 ? "tight" : "onTrack" };
  return { pace, rate };
}

function isCurrent(entry: UsageReportEntry) {
  return (
    entry.report.status === "available" &&
    !entry.savedOnly &&
    !entry.refreshDeferred &&
    !entry.forecastStale
  );
}
function recentAccounts(views: readonly { host: UsageHost; view: UsageView }[], now: number) {
  const accounts = new Map<
    string,
    { host: UsageHost; entry: UsageReportEntry; fresh: boolean; at: number }
  >();
  for (const { host, view } of views) {
    if (view.kind !== "ready") continue;
    for (const entry of view.reports) {
      const snapshot = resolveUsageSnapshot(entry);
      const at = Date.parse(snapshot?.report.observedAt ?? snapshot?.successfulAt ?? "") || 0;
      const age = now - at;
      const fresh =
        isCurrent(entry) &&
        host.isConnected &&
        !view.refreshFailed &&
        age >= -60000 &&
        age < (entry.refresh === "manual" ? MANUAL_READING_TTL_MS : 15 * 60_000);
      const label = entry.account.label?.trim().toLowerCase();
      const key = JSON.stringify([
        entry.sourceId,
        label?.includes("@") ? label : [host.serverId, entry.id],
      ]);
      const prior = accounts.get(key);
      if (!prior || (fresh !== prior.fresh ? fresh : at > prior.at))
        accounts.set(key, { host, entry, at, fresh });
    }
  }
  return accounts;
}
export function accountForecasts(
  views: readonly { host: UsageHost; view: UsageView }[],
  now: number,
) {
  const accounts = recentAccounts(views, now);
  const ranked = [...accounts]
    .map(([key, { host, entry, at, fresh }]) => {
      const snapshot = resolveUsageSnapshot(entry);
      const windows = (snapshot?.report.windows ?? []).map((window) => {
        const used = usedPercent(window);
        const reset = Date.parse(window.resetsAt ?? "");
        const active = fresh && reset > now && used !== null && used >= 0 && used <= 100;
        const { pace, rate } = active
          ? estimate(entry, window, new Date(at).toISOString(), now)
          : { pace: { kind: "unknown" as const }, rate: undefined };
        const remaining = active && used !== null ? 100 - used : null;
        const score =
          remaining === null || remaining <= 0 || pace.kind === "runsOut" || pace.kind === "unknown"
            ? -1
            : remaining + (pace.kind === "onTrack" ? 15 : 0) + 10 / (1 + (reset - now) / HOUR);
        return { window, remaining, pace, rate, score };
      });
      const score = windows.length ? Math.min(...windows.map((w) => w.score)) : -1;
      return { key, host, entry, at, fresh, windows, score, recommended: false };
    })
    .sort((a, b) => b.score - a.score || b.at - a.at);
  const seen = new Set<string>();
  for (const row of ranked) {
    if (row.score < 0 || seen.has(row.entry.sourceId)) continue;
    row.recommended = true;
    seen.add(row.entry.sourceId);
  }
  return ranked;
}
