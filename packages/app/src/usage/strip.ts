import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import {
  formatAgo,
  formatCompactCountdown,
  formatDisplayPct,
  formatProviderUsageLabel,
} from "./format";
import { displayPercent, resolveUsageSnapshot, usedPercent } from "./model";
import type { UsageDisplayAs } from "./preferences";
import { windowTone } from "./tone";
import type { UsageReportEntry, UsageTone, UsageWindow } from "./types";

// Match the daemon's ordinary cache lifetime. Manual readings can otherwise live indefinitely.
const MANUAL_READING_TTL_MS = 5 * 60_000;

/** One limit window as the composer's usage strip shows it: "5h 72% left · resets in 2h 13m". */
export interface AgentUsageStripWindow {
  key: string;
  name: string;
  percentText: string;
  /** Time until the window resets, null when unknown or already passed. */
  resetText: string | null;
  tone: UsageTone;
}

/** One account the agent runs under. */
export interface AgentUsageStripAccount {
  key: string;
  /** Identifies multiple accounts and manual sources without a visible window. */
  sourceLabel: string | null;
  manual?: { entry: UsageReportEntry; updatedText: string | null };
  windows: AgentUsageStripWindow[];
}

function fiveHourReset(window: UsageWindow): number {
  return window.id === "five_hour" && window.resetsAt ? Date.parse(window.resetsAt) : NaN;
}

/** Only an attempt made before the boundary needs to bypass the daemon cache. */
export function nextStripReset(reports: readonly UsageReportEntry[] = []): number {
  let next = Infinity;
  for (const entry of reports) {
    if (entry.refresh === "manual") continue;
    const attemptedAt = Date.parse(entry.fetchedAt);
    for (const window of resolveUsageSnapshot(entry)?.report.windows ?? []) {
      const reset = fiveHourReset(window);
      if (reset > attemptedAt) next = Math.min(next, reset);
    }
  }
  return next;
}

function windowName(window: UsageWindow, t: TFunction): string {
  if (window.id === "five_hour") return t("agentUsageStrip.fiveHour");
  if (window.id === "weekly") return t("agentUsageStrip.weekly");
  return window.shortLabel || formatProviderUsageLabel(window.id, window.label, t);
}

/**
 * The windows the strip shows for each account: the source's summary windows (session and
 * weekly), or every window when the source marks none. A failed poll keeps its last successful
 * numbers.
 */
export function resolveAgentUsageStrip(input: {
  reports: readonly UsageReportEntry[];
  displayAs: UsageDisplayAs;
  now: number;
  t?: TFunction;
}): AgentUsageStripAccount[] {
  const { reports, displayAs, now, t = i18n.t } = input;
  return reports.flatMap((entry) => {
    const snapshot = resolveUsageSnapshot(entry);
    const manual = entry.refresh === "manual";
    const relativeTime = manual ? formatAgo(snapshot?.successfulAt, now, t) : null;
    const stale =
      manual &&
      (!snapshot ||
        snapshot.retained ||
        entry.forecastStale ||
        !relativeTime ||
        now - Date.parse(snapshot.successfulAt) >= MANUAL_READING_TTL_MS);
    const measured = (snapshot?.report.windows ?? []).filter(
      (window) => displayPercent(window, displayAs) !== null,
    );
    const hasSummary = measured.some((window) => window.summary);
    const shown = measured
      .filter((window) => {
        if (hasSummary && !window.summary && !(manual && usedPercent(window) === 100)) return false;
        const reset =
          manual && window.resetsAt ? Date.parse(window.resetsAt) : fiveHourReset(window);
        return !Number.isFinite(reset) || reset > now;
      })
      .map((window): AgentUsageStripWindow => {
        const reset = formatCompactCountdown(window.resetsAt, now);
        // An exhausted window stays blocked until its known reset. Available quota can be spent.
        const hidePercent = stale && !(reset && usedPercent(window) === 100);
        return {
          key: window.id,
          name: windowName(window, t),
          percentText: hidePercent
            ? "—"
            : formatDisplayPct(displayPercent(window, displayAs) ?? 0, displayAs, undefined, t),
          resetText: reset ? t("agentUsageStrip.resetsIn", { duration: reset }) : null,
          tone: hidePercent ? "default" : windowTone(window),
        };
      });
    if (shown.length === 0 && (!manual || entry.report.status === "unavailable")) return [];
    return [
      {
        key: entry.id,
        sourceLabel: reports.length > 1 || shown.length === 0 ? entry.sourceLabel : null,
        manual: manual
          ? {
              entry,
              updatedText: relativeTime
                ? t("providerUsage.timing.lastUpdated", { relativeTime })
                : null,
            }
          : undefined,
        windows: shown,
      },
    ];
  });
}
