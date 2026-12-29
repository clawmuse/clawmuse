import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  UsageActivitySchema,
  type UsageActivity,
  type UsageDailyHistory,
} from "@getpaseo/protocol/messages";
import { z } from "zod";
import { writeFileAtomic } from "../../atomic-file.js";
import type { ParsedUsageSample } from "./local-daily-usage.js";

type Insights = NonNullable<UsageDailyHistory["insights"]>;
type Month = Insights["months"][number];
interface Handle {
  provider: string;
  sessionId: string;
}
export interface UsageArchiveOptions {
  file: string;
  agents: () => Promise<
    readonly {
      id: string;
      cwd: string;
      persistence?: Handle | null;
      previousSessions?: readonly Handle[];
    }[]
  >;
  warn: (error: unknown) => void;
}
const archiveSchema = z.object({
  activity: z.array(UsageActivitySchema),
  closed: z.array(
    z.object({ month: z.string(), tokens: z.number(), uncached: z.number().optional() }),
  ),
});

function shortId(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function linkKey(provider: string, id: string) {
  if (id.startsWith("plugin:")) {
    try {
      const parsed = z
        .object({
          data: z.object({
            conversationId: z.string().optional(),
            threadId: z.string().optional(),
            sessionId: z.string().optional(),
          }),
        })
        .parse(JSON.parse(id.slice(7)));
      id = parsed.data.conversationId ?? parsed.data.threadId ?? parsed.data.sessionId ?? id;
    } catch {
      /* Older opaque handles stay unmatched. */
    }
  }
  const harness = provider.split(":")[0];
  return JSON.stringify([harness === "claude" ? "claude-code" : harness, id]);
}

async function sessionLinks(options?: UsageArchiveOptions) {
  const links = new Map<string, { id: string; cwd: string }>();
  if (!options) return links;
  try {
    const agents = await options.agents();
    for (const agent of agents) {
      for (const handle of agent.previousSessions ?? []) {
        links.set(linkKey(handle.provider, handle.sessionId), agent);
      }
    }
    for (const agent of agents) {
      const handle = agent.persistence;
      if (handle) links.set(linkKey(handle.provider, handle.sessionId), agent);
    }
  } catch (error) {
    options.warn(error);
  }
  return links;
}

function activityKey(row: UsageActivity) {
  return JSON.stringify([row.day, row.hour, row.harness, row.session, row.name]);
}

function addMonth(months: Map<string, Month>, row: UsageActivity) {
  const month = row.day.slice(0, 7);
  const total = months.get(month) ?? { month, tokens: 0, uncached: 0 };
  total.tokens += row.tokens;
  if (!row.parts || total.uncached === undefined) delete total.uncached;
  else total.uncached += row.tokens - row.parts[2];
  months.set(month, total);
}

async function bucketActivity(
  samples: readonly ParsedUsageSample[],
  days: readonly string[],
  dayOf: (ms: number) => string,
  options?: UsageArchiveOptions,
) {
  const links = await sessionLinks(options);
  const current = new Map<string, UsageActivity>();
  const ids = new Map<string, string>();
  function id(value: string) {
    const result = ids.get(value) ?? shortId(value);
    ids.set(value, result);
    return result;
  }
  for (const sample of samples) {
    const day = dayOf(sample.timestampMs);
    if (day < days[0]! || day > days[days.length - 1]! || sample.tokens <= 0) continue;
    const native = sample.sessionId;
    const agent = native ? links.get(linkKey(sample.harness, native)) : undefined;
    const cwd = sample.cwd || agent?.cwd;
    const b = sample.breakdown;
    const row: UsageActivity = {
      day,
      hour: new Date(sample.timestampMs).getHours(),
      harness: sample.harness,
      name: sample.model.slice(0, 160),
      session: native ? id(native) : "",
      ...(agent ? { agentId: agent.id } : {}),
      ...(cwd
        ? { project: path.basename(cwd.replaceAll("\\", "/")).slice(0, 96), projectKey: id(cwd) }
        : {}),
      tokens: sample.tokens,
      calls: 1,
      ...(b
        ? { parts: [b.inputTokens, b.outputTokens, b.cacheReadTokens, b.cacheWriteTokens] }
        : {}),
      ...(sample.costUsd !== undefined ? { reported: sample.costUsd } : {}),
    };
    const key = activityKey(row);
    const existing = current.get(key);
    if (!existing) {
      current.set(key, row);
      continue;
    }
    existing.calls++;
    existing.tokens += row.tokens;
    if (existing.reported !== undefined && row.reported !== undefined)
      existing.reported += row.reported;
    else delete existing.reported;
    if (existing.parts && row.parts) {
      for (let i = 0; i < 4; i++) existing.parts[i]! += row.parts[i]!;
    } else delete existing.parts;
  }

  return current;
}
function mergeArchive(
  prior: string,
  current: Map<string, UsageActivity>,
  closed: Map<string, Month>,
  days: readonly string[],
) {
  if (prior) {
    const previous = archiveSchema.parse(JSON.parse(prior));
    for (const month of previous.closed) closed.set(month.month, month);
    for (const old of previous.activity) {
      // Move each expired bucket exactly once. A purge or a truncated log cannot
      // erase already observed usage, and rescanning the same hour is idempotent.
      if (old.day < days[0]!) {
        addMonth(closed, old);
        continue;
      }
      const key = activityKey(old);
      const fresh = current.get(key);
      if (!fresh || fresh.tokens < old.tokens) current.set(key, old);
    }
  }
}
export async function collectActivity(
  samples: readonly ParsedUsageSample[],
  days: readonly string[],
  now: number,
  dayOf: (ms: number) => string,
  options?: UsageArchiveOptions,
): Promise<{ insights: Insights; samples: ParsedUsageSample[] }> {
  const current = await bucketActivity(samples, days, dayOf, options);
  const closed = new Map<string, Month>();
  let archiveUnavailable = false;
  if (options) {
    try {
      const prior = await readFile(options.file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      mergeArchive(prior, current, closed, days);
      const next = JSON.stringify({
        activity: [...current.values()],
        closed: [...closed.values()],
      });
      if (next !== prior) await writeFileAtomic(options.file, next);
    } catch (error) {
      archiveUnavailable = true;
      options.warn(error);
    }
  }
  const months = new Map(closed);
  const rows = [...current.values()];
  const merged = rows.map((row): ParsedUsageSample => {
    addMonth(months, row);
    const parts = row.parts;
    return {
      timestampMs: Date.parse(row.day + "T12:00:00"),
      harness: row.harness,
      model: row.name,
      tokens: row.tokens,
      costUsd: row.reported,
      ...(parts
        ? {
            breakdown: {
              inputTokens: parts[0],
              outputTokens: parts[1],
              cacheReadTokens: parts[2],
              cacheWriteTokens: parts[3],
            },
          }
        : {}),
    };
  });
  // Keep list responses bounded on busy hosts. Daily/long-term totals use the full set.
  const limit = 3000;
  const truncated = rows.length > limit;
  if (truncated) rows.sort((a, b) => b.day.localeCompare(a.day) || b.tokens - a.tokens);
  return {
    samples: merged,
    insights: {
      collectedAt: now,
      activity: rows.slice(0, limit),
      months: [...months.values()],
      ...(truncated ? { truncated: true } : {}),
      ...(archiveUnavailable ? { archiveUnavailable: true } : {}),
    },
  };
}
