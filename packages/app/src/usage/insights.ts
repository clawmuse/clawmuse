import type { UsageActivity, UsageDailyHistory } from "@getpaseo/protocol/messages";
import {
  HISTORY_HARNESS_ORDER,
  type HostDailyHistoryEntry,
  type UsageHistoryHarness,
} from "./history-model";

// Reference USD per million tokens, from the installed Agent Usage rate table.
// Only exact model families with known prices are valued. No prefix fallback for new versions.
const prices: Record<string, readonly [number, number, number?]> = {
  "gpt-6.2-astra": [8, 40],
  "gpt-6-astra": [10, 50],
  "gpt-6.2-sol": [2, 10],
  "gpt-6.1-sol": [2, 10],
  "gpt-6-sol": [2, 10],
  "gpt-6.1-terra": [1, 5],
  "gpt-6-luna": [0.1, 0.5],
  "gpt-5.6-sol": [4, 20],
  "gpt-5.6-terra": [2, 12],
  "gpt-5.6-luna": [0.2, 1.2],
  "gpt-5.5": [5, 30],
  "gpt-5.5-pro": [30, 180],
  "gpt-5.4": [2.5, 15],
  "gpt-5.4-mini": [0.75, 4.5],
  "gpt-5.4-nano": [0.2, 1.25],
  "gpt-5.3-codex": [1.75, 14],
  "gpt-5.2": [1.75, 14],
  "gpt-5.2-codex": [1.75, 14],
  "gpt-5.1-codex": [1.25, 10],
  "opus-4.5": [5, 25],
  "opus-4.6": [5, 25],
  "opus-4.7": [5, 25],
  "opus-4.8": [5, 25],
  "opus-5": [5, 25],
  "opus-5.5": [4, 20, 0.2],
  "sonnet-4": [3, 15],
  "sonnet-4.5": [3, 15],
  "sonnet-4.6": [3, 15],
  "sonnet-5": [2, 10],
  "sonnet-5.5": [2, 10, 0.1],
  "haiku-4.5": [1, 5],
  "fable-5": [10, 50],
  "fable-5.1": [10, 50, 0.25],
  "fable-5.2": [8, 40, 0.2],
  "gemini-4-carbon": [4, 20],
  "gemini-4-argon": [4, 20],
  "gemini-4-neon": [3, 15],
  "gemini-4-hydrogen": [1.5, 7.5, 0.075],
  "gemini-3.8-flash": [0.75, 3.75],
  "gemini-3.7-flash": [0.75, 3.75],
  "gemini-3.6-flash": [0.75, 3.75],
  "gemini-3.5-flash": [1.5, 9],
  "gemini-3.1-pro": [2, 12],
  "gemini-3-pro": [2, 12],
  "gemini-3-flash": [0.5, 3],
  "gemini-2.5-pro": [1.25, 10],
  "gemini-2.5-flash": [0.3, 2.5],
};

export function estimateCost(row: UsageActivity) {
  const key = row.name
    .trim()
    .toLowerCase()
    .replace(/^claude /, "")
    .replaceAll(" ", "-");
  if (!row.parts || !Object.hasOwn(prices, key)) return null;
  const [input, output, read = input * 0.1] = prices[key]!;
  const [i, o, r, w] = row.parts;
  const write = /^(opus|sonnet|haiku|fable)-/.test(key) ? input * 1.25 : input;
  return {
    usd: (input * i + output * o + read * r + write * w) / 1e6,
    saved: ((input - read) * r) / 1e6,
  };
}

export function excludeCacheReads(history: UsageDailyHistory): UsageDailyHistory {
  const daily = history.daily.map((day) => {
    const tokens = day.tokens.map(() => 0);
    const modelTokens = day.modelTokens?.map((n, i) => {
      const read = day.modelCacheReadTokens?.[i];
      const harness = history.models?.[i]?.harness;
      if (read === undefined || !harness) return 0;
      const count = Math.max(0, n - read);
      const idx = HISTORY_HARNESS_ORDER.indexOf(harness);
      if (idx >= 0) tokens[idx] = (tokens[idx] ?? 0) + count;
      return count;
    });
    if (
      !modelTokens &&
      day.cacheReadTokens !== undefined &&
      day.tokens.filter((t) => t > 0).length === 1
    ) {
      const idx = day.tokens.findIndex((t) => t > 0);
      tokens[idx] = Math.max(0, day.tokens[idx]! - day.cacheReadTokens);
    }
    return {
      ...day,
      tokens,
      modelTokens,
      cacheReadTokens: 0,
      modelCacheReadTokens: modelTokens?.map(() => 0),
      costAvailable: false,
    };
  });
  return { ...history, daily };
}

export interface ActivityFilter {
  days: readonly string[];
  harness?: UsageHistoryHarness | "all";
  modelKey?: string | null;
  uncached: boolean;
}
export interface Ranking {
  key: string;
  label: string;
  tokens: number;
  calls: number;
  serverId: string;
  host: string;
  offline?: boolean;
  agentId?: string;
  project?: string;
  projectKey?: string;
  harness: string;
  last: string;
}

export function analyzeActivity(hosts: readonly HostDailyHistoryEntry[], filter: ActivityFilter) {
  const sessions = new Map<string, Ranking>();
  const projects = new Map<string, Ranking>();
  const models = new Map<
    string,
    {
      name: string;
      tokens: number;
      calls: number;
      input: number;
      read: number;
      write: number;
      output: number;
      complete: boolean;
    }
  >();
  const hours = Array<number>(24).fill(0);
  const heat = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const months = new Map<string, number>();
  const unpriced = new Set<string>();
  const days = new Set(filter.days);
  let total = 0,
    calls = 0,
    reported = 0,
    estimated = 0,
    saved = 0,
    estimatedCalls = 0,
    reportedCalls = 0;
  let incomplete = false,
    archiveIncomplete = false;
  function recordMetrics(row: UsageActivity, tokens: number) {
    const weekday = (new Date(row.day + "T12:00:00").getDay() + 6) % 7;
    hours[row.hour]! += tokens;
    if (heat[weekday]) heat[weekday][row.hour]! += tokens;
    const cost = estimateCost(row);
    if (cost) saved += cost.saved;
    if (row.reported !== undefined) {
      reported += row.reported;
      reportedCalls += row.calls;
    } else if (cost) {
      estimated += cost.usd;
      estimatedCalls += row.calls;
    } else unpriced.add(row.name);
    const model = models.get(row.name) ?? {
      name: row.name,
      tokens: 0,
      calls: 0,
      input: 0,
      read: 0,
      write: 0,
      output: 0,
      complete: true,
    };
    model.tokens += tokens;
    model.calls += row.calls;
    if (row.parts) {
      model.input += row.parts[0];
      model.output += row.parts[1];
      model.read += row.parts[2];
      model.write += row.parts[3];
    } else model.complete = false;
    models.set(row.name, model);
  }
  function recordRankings(host: HostDailyHistoryEntry, row: UsageActivity, tokens: number) {
    for (const group of [sessions, projects]) {
      const bySession = group === sessions;
      const key = JSON.stringify([
        host.serverId,
        ...(bySession ? [row.harness, row.session] : [row.projectKey ?? row.project]),
      ]);
      const item = group.get(key) ?? {
        key,
        label: bySession ? row.session.slice(0, 8) : (row.project ?? ""),
        host: host.label,
        serverId: host.serverId,
        offline: host.offline,
        agentId: bySession ? row.agentId : undefined,
        project: row.project,
        projectKey: JSON.stringify([host.serverId, row.projectKey ?? row.project]),
        harness: row.harness,
        tokens: 0,
        calls: 0,
        last: row.day,
      };
      item.calls += row.calls;
      item.tokens += tokens;
      if (row.day > item.last) item.last = row.day;
      group.set(key, item);
    }
  }
  for (const host of hosts) {
    const insights = host.dailyUsage?.insights;
    if (!insights) {
      incomplete = true;
      continue;
    }
    if (insights.truncated) incomplete = true;
    for (const month of insights.months) {
      const value = filter.uncached ? month.uncached : month.tokens;
      if (value === undefined) {
        archiveIncomplete = true;
        continue;
      }
      months.set(month.month, (months.get(month.month) ?? 0) + value);
    }
    for (const row of insights.activity) {
      if (
        !days.has(row.day) ||
        (filter.harness && filter.harness !== "all" && row.harness !== filter.harness) ||
        (filter.modelKey && filter.modelKey !== "model:" + row.harness + ":" + row.name)
      )
        continue;
      if (filter.uncached && !row.parts) {
        incomplete = true;
        continue;
      }
      const tokens = filter.uncached ? row.tokens - row.parts![2] : row.tokens;
      total += tokens;
      calls += row.calls;
      recordMetrics(row, tokens);
      recordRankings(host, row, tokens);
    }
  }
  const rank = (list: Map<string, Ranking>) =>
    [...list.values()].sort((a, b) => b.tokens - a.tokens);
  return {
    total,
    calls,
    hours,
    heat,
    months: [...months.entries()].sort(([a], [b]) => b.localeCompare(a)),
    archiveIncomplete,
    models: [...models.values()].sort((a, b) => b.tokens - a.tokens),
    sessions: rank(sessions),
    projects: rank(projects),
    estimated,
    estimatedCalls,
    reported,
    reportedCalls,
    saved,
    unpriced: [...unpriced],
    incomplete,
  };
}
