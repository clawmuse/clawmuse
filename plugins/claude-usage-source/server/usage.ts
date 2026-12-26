import { homedir } from "node:os";
import { z } from "zod";
import {
  hashAccountKey,
  isWrapperLaunch,
  toneFromUsedPct,
  unavailable,
  windowFromUsedPct,
  type UsageAccount,
  type UsageBalance,
  type UsageDetail,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import type { Route, UsageInput } from "../shared/input.js";
import { ClaudeUsageBackoffStore, isRateLimitMessage } from "./backoff.js";
import {
  normalizeConfigDirKey,
  readClaudeCliLoginStatus,
  readClaudeCliPlanUsage,
  resetClaudeCliStateForTest,
  resolveClaudeBinary,
  type ClaudeCliLoginStatus,
  type ClaudeCliPlanUsage,
  type ClaudeCliRunOptions,
} from "./cli.js";

const ApiNumberSchema = z.coerce.number().finite();

const ResetAtSchema = z.union([z.string(), z.number().finite()]).nullish();

const ClaudeUsageWindowSchema = z.object({
  utilization: ApiNumberSchema,
  resets_at: ResetAtSchema,
});

const ClaudeScopeLabelSchema = z
  .object({ id: z.string().nullish(), display_name: z.string().nullish() })
  .nullish();

const ClaudeLimitSchema = z.object({
  kind: z.string(),
  percent: ApiNumberSchema.nullish(),
  utilization: ApiNumberSchema.nullish(),
  resets_at: ResetAtSchema,
  scope: z.object({ model: ClaudeScopeLabelSchema, surface: ClaudeScopeLabelSchema }).nullish(),
});

const ClaudeModelScopedSchema = z.object({
  display_name: z.string().min(1),
  id: z.string().nullish(),
  utilization: ApiNumberSchema.nullish(),
  percent: ApiNumberSchema.nullish(),
  resets_at: ResetAtSchema,
});

const ClaudeExtraUsageSchema = z.object({
  is_enabled: z.boolean().optional(),
  currency: z.string().nullish(),
  used_credits: ApiNumberSchema.nullish(),
  monthly_limit: ApiNumberSchema.nullish(),
  utilization: ApiNumberSchema.nullish(),
});

const ClaudeUsageResponseSchema = z.object({
  five_hour: ClaudeUsageWindowSchema.nullish(),
  seven_day: ClaudeUsageWindowSchema.nullish(),
  seven_day_opus: ClaudeUsageWindowSchema.nullish(),
  seven_day_sonnet: ClaudeUsageWindowSchema.nullish(),
  seven_day_omelette: ClaudeUsageWindowSchema.nullish(),
  seven_day_fable: ClaudeUsageWindowSchema.nullish(),
  // Deliberately permissive: additive or newly-shaped entries are validated one at a time.
  limits: z.array(z.unknown()).nullish(),
  model_scoped: z.array(z.unknown()).nullish(),
  extra_usage: ClaudeExtraUsageSchema.nullish(),
});

type ClaudeUsageResponse = z.infer<typeof ClaudeUsageResponseSchema>;
type ClaudeLimit = z.infer<typeof ClaudeLimitSchema>;

const SCOPED_WEEKLY_KIND = "weekly_scoped";
const SESSION_KIND = "session";
const WEEKLY_ALL_KIND = "weekly_all";
const RATE_LIMIT_MULTIPLIER = /^\d+x$/i;

export const CLAUDE_ISOLATING_FLAGS = ["--settings", "--setting-sources", "--bare"] as const;

export interface ClaudeCliLookup {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => number;
  binary?: string;
  backoff?: ClaudeUsageBackoffStore;
  readStatus?: (options: ClaudeCliRunOptions) => Promise<ClaudeCliLoginStatus | null>;
  readPlanUsage?: (
    options: ClaudeCliRunOptions & { home?: string },
  ) => Promise<ClaudeCliPlanUsage | null>;
}

const defaultBackoffStore = new ClaudeUsageBackoffStore();

function normalizeResetAt(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function buildClaudePlan(
  planDisplayName: string | undefined,
  subscriptionType: string | undefined,
  rateLimitTier: string | undefined,
): string | null {
  if (planDisplayName?.trim()) return planDisplayName.trim();
  if (!subscriptionType?.trim()) return null;
  const trimmed = subscriptionType.trim();
  const label = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  const tier = rateLimitTier?.split("_").pop();
  return tier && RATE_LIMIT_MULTIPLIER.test(tier) ? `${label} ${tier}` : label;
}

interface ScopedLimit {
  dimension: "model" | "surface";
  id: string | null;
  name: string;
  usedPct: number | null;
  resetsAt: string | null;
}

const LEGACY_SCOPED_WINDOWS: ReadonlyArray<{
  field: "seven_day_opus" | "seven_day_sonnet" | "seven_day_omelette" | "seven_day_fable";
  name: string;
}> = [
  { field: "seven_day_opus", name: "Opus" },
  { field: "seven_day_sonnet", name: "Sonnet" },
  { field: "seven_day_omelette", name: "Omelette" },
  { field: "seven_day_fable", name: "Fable" },
];

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function isSameLimit(a: ScopedLimit, b: ScopedLimit): boolean {
  if (a.dimension !== b.dimension) return false;
  if (a.id && b.id) return a.id === b.id;
  return normalizeName(a.name) === normalizeName(b.name);
}

function reconcileScopedLimits(
  legacy: ScopedLimit[],
  fromStructured: ScopedLimit[],
): ScopedLimit[] {
  const reconciled = [...legacy];
  for (const limit of fromStructured) {
    const index = reconciled.findIndex((candidate) => isSameLimit(candidate, limit));
    if (index === -1) {
      reconciled.push(limit);
      continue;
    }
    const twin = reconciled[index];
    reconciled[index] = {
      ...limit,
      usedPct: limit.usedPct ?? twin?.usedPct ?? null,
      resetsAt: limit.resetsAt ?? twin?.resetsAt ?? null,
    };
  }
  return reconciled;
}

function scopedLimitFromEntry(limit: ClaudeLimit): ScopedLimit | null {
  for (const dimension of ["model", "surface"] as const) {
    const entry = limit.scope?.[dimension];
    const id = entry?.id?.trim() || null;
    const name = entry?.display_name?.trim() || id;
    if (name) {
      const pct = limit.percent ?? limit.utilization;
      return {
        dimension,
        id,
        name,
        usedPct: pct == null ? null : clampPct(pct),
        resetsAt: normalizeResetAt(limit.resets_at),
      };
    }
  }
  return null;
}

function scopedWindowId(limit: ScopedLimit): string {
  return `weekly_${limit.dimension}_${limit.id ?? normalizeName(limit.name)}`;
}

function uniqueWindowId(candidate: string, taken: Set<string>): string {
  if (!taken.has(candidate)) return candidate;
  for (let suffix = 2; ; suffix += 1) {
    const next = `${candidate}_${suffix}`;
    if (!taken.has(next)) return next;
  }
}

function legacyScopedLimits(resp: ClaudeUsageResponse): ScopedLimit[] {
  const limits: ScopedLimit[] = [];
  for (const spec of LEGACY_SCOPED_WINDOWS) {
    const window = resp[spec.field];
    if (!window) continue;
    limits.push({
      dimension: "model",
      id: null,
      name: spec.name,
      usedPct: clampPct(window.utilization),
      resetsAt: normalizeResetAt(window.resets_at),
    });
  }
  return limits;
}

function parseLimitsArray(limits: ClaudeUsageResponse["limits"]): {
  session: { usedPct: number; resetsAt: string | null } | null;
  weekly: { usedPct: number; resetsAt: string | null } | null;
  scoped: ScopedLimit[];
} {
  let session: { usedPct: number; resetsAt: string | null } | null = null;
  let weekly: { usedPct: number; resetsAt: string | null } | null = null;
  const scoped: ScopedLimit[] = [];

  if (!limits) return { session, weekly, scoped };

  for (const entry of limits) {
    const result = ClaudeLimitSchema.safeParse(entry);
    if (!result.success) {
      console.warn({ err: result.error }, "Skipping unparseable Claude usage limit entry");
      continue;
    }
    const { kind, percent, utilization, resets_at } = result.data;
    const pct = percent ?? utilization;

    if (kind === SESSION_KIND && pct != null) {
      session = { usedPct: clampPct(pct), resetsAt: normalizeResetAt(resets_at) };
      continue;
    }
    if (kind === WEEKLY_ALL_KIND && pct != null) {
      weekly = { usedPct: clampPct(pct), resetsAt: normalizeResetAt(resets_at) };
      continue;
    }
    if (kind === SCOPED_WEEKLY_KIND) {
      const limit = scopedLimitFromEntry(result.data);
      if (!limit) {
        console.warn("Skipping scoped Claude usage limit with no resolvable scope name");
        continue;
      }
      scoped.push(limit);
    }
  }
  return { session, weekly, scoped };
}

function parseModelScopedArray(entries: ClaudeUsageResponse["model_scoped"]): ScopedLimit[] {
  if (!entries) return [];
  const parsed: ScopedLimit[] = [];
  for (const raw of entries) {
    const result = ClaudeModelScopedSchema.safeParse(raw);
    if (!result.success) continue;
    const pct = result.data.utilization ?? result.data.percent;
    parsed.push({
      dimension: "model",
      id: result.data.id?.trim() || null,
      name: result.data.display_name.trim(),
      usedPct: pct == null ? null : clampPct(pct),
      resetsAt: normalizeResetAt(result.data.resets_at),
    });
  }
  return parsed;
}

function extraUsageSummaryWindow(
  extraUsage: ClaudeUsageResponse["extra_usage"],
): UsageWindow | null {
  if (!extraUsage || extraUsage.currency?.toUpperCase() !== "USD") return null;
  const pct =
    extraUsage.used_credits != null &&
    extraUsage.monthly_limit != null &&
    extraUsage.monthly_limit > 0
      ? (extraUsage.used_credits / extraUsage.monthly_limit) * 100
      : extraUsage.utilization;
  if (pct == null || !Number.isFinite(pct)) return null;
  const usedPct = clampPct(pct);
  return windowFromUsedPct({
    id: "extra_usage_monthly",
    label: "Monthly spend",
    shortLabel: "mo",
    summary: true,
    utilizationPct: usedPct,
    tone: toneFromUsedPct(usedPct),
  });
}

function extraUsageBalances(extraUsage: ClaudeUsageResponse["extra_usage"]): UsageBalance[] {
  if (extraUsage?.currency?.toUpperCase() !== "USD") return [];
  const used = extraUsage.used_credits == null ? undefined : extraUsage.used_credits / 100;
  const limit = extraUsage.monthly_limit == null ? undefined : extraUsage.monthly_limit / 100;
  if (used == null && limit == null) return [];
  return [
    {
      id: "extra_usage_monthly",
      label: "Extra usage",
      shortLabel: "extra",
      used,
      remaining: used != null && limit != null ? Math.max(0, limit - used) : undefined,
      limit,
      unit: "usd",
      tone: toneFromUsedPct(
        used != null && limit != null && limit > 0 ? (used / limit) * 100 : null,
      ),
    },
  ];
}

function buildUsageWindows(resp: ClaudeUsageResponse): UsageWindow[] {
  const fromLimits = parseLimitsArray(resp.limits);
  const fromModelScoped = parseModelScopedArray(resp.model_scoped);

  const session =
    fromLimits.session ??
    (resp.five_hour
      ? {
          usedPct: clampPct(resp.five_hour.utilization),
          resetsAt: normalizeResetAt(resp.five_hour.resets_at),
        }
      : null);

  const weekly =
    fromLimits.weekly ??
    (resp.seven_day
      ? {
          usedPct: clampPct(resp.seven_day.utilization),
          resetsAt: normalizeResetAt(resp.seven_day.resets_at),
        }
      : null);

  const windows: UsageWindow[] = [];
  if (session) {
    windows.push(
      windowFromUsedPct({
        id: "five_hour",
        label: "Session",
        shortLabel: "5h",
        summary: true,
        utilizationPct: session.usedPct,
        durationSeconds: 5 * 3600,
        resetsAt: session.resetsAt,
        tone: toneFromUsedPct(session.usedPct),
      }),
    );
  }
  if (weekly) {
    windows.push(
      windowFromUsedPct({
        id: "weekly",
        label: "Weekly",
        shortLabel: "wk",
        summary: true,
        utilizationPct: weekly.usedPct,
        durationSeconds: 7 * 86400,
        resetsAt: weekly.resetsAt,
        tone: toneFromUsedPct(weekly.usedPct),
      }),
    );
  }

  const scoped = reconcileScopedLimits(legacyScopedLimits(resp), [
    ...fromModelScoped,
    ...fromLimits.scoped,
  ]);
  const taken = new Set<string>();
  for (const limit of scoped) {
    const id = uniqueWindowId(scopedWindowId(limit), taken);
    taken.add(id);
    windows.push(
      windowFromUsedPct({
        id,
        label: `Weekly \u00b7 ${limit.name}`,
        shortLabel: `wk ${limit.name}`,
        utilizationPct: limit.usedPct,
        durationSeconds: 7 * 86400,
        resetsAt: limit.resetsAt,
        tone: toneFromUsedPct(limit.usedPct),
      }),
    );
  }

  if (windows.length > 0) return windows;
  const summaryWindow = extraUsageSummaryWindow(resp.extra_usage);
  return summaryWindow ? [summaryWindow] : [];
}

function enabled(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";
}

function shouldSuppressLocalClaudeAuth(
  env: NodeJS.ProcessEnv,
  launch: UsageScope["launch"] | undefined,
): boolean {
  if (
    isWrapperLaunch({
      launch,
      expectedBinary: "claude",
      isolatingFlags: CLAUDE_ISOLATING_FLAGS,
    })
  ) {
    return true;
  }
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim();
  const foreignBaseUrl =
    Boolean(baseUrl) && baseUrl!.replace(/\/+$/, "").toLowerCase() !== "https://api.anthropic.com";
  return (
    foreignBaseUrl ||
    enabled(env.CLAUDE_CODE_USE_BEDROCK) ||
    enabled(env.CLAUDE_CODE_USE_VERTEX) ||
    enabled(env.CLAUDE_CODE_USE_FOUNDRY) ||
    Boolean(env.ANTHROPIC_API_KEY?.trim()) ||
    Boolean(env.ANTHROPIC_AUTH_TOKEN?.trim()) ||
    Boolean(env.CLAUDE_CODE_OAUTH_TOKEN?.trim())
  );
}

function deriveAccountKey(status: ClaudeCliLoginStatus, route: Route): string {
  const email = status.email?.trim().toLowerCase() ?? "";
  const orgId = status.orgId?.trim() ?? "";
  if (email || orgId) {
    return hashAccountKey(`claude-cli:${email}\0${orgId}`);
  }
  return hashAccountKey(JSON.stringify(route));
}

function effectiveEnv(scope: UsageScope | undefined, lookup: ClaudeCliLookup): NodeJS.ProcessEnv {
  const base = lookup.env ?? process.env;
  if (scope?.kind === "session") {
    return { ...base, ...scope.env, ...scope.launch?.env };
  }
  if (scope?.launch) {
    return { ...base, ...scope.launch.env };
  }
  return base;
}

function effectiveHome(env: NodeJS.ProcessEnv, lookup: ClaudeCliLookup): string {
  return env.HOME || env.USERPROFILE || lookup.home || homedir();
}

function effectiveConfigDir(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform) {
  const raw = env.CLAUDE_CONFIG_DIR?.trim();
  if (!raw) return undefined;
  return normalizeConfigDirKey(raw, home, platform) ? raw : undefined;
}

function resolveEffectiveBinary(options: {
  explicitBinary: string | undefined;
  env: NodeJS.ProcessEnv;
  home: string;
  platform: NodeJS.Platform;
  hasCustomRunner: boolean;
}): string | null {
  if (options.hasCustomRunner && options.explicitBinary) {
    return options.explicitBinary;
  }
  return (
    resolveClaudeBinary({
      explicit: options.explicitBinary,
      env: options.env,
      home: options.home,
      platform: options.platform,
    }) ?? (options.hasCustomRunner ? "claude" : null)
  );
}

/**
 * Discovers the logged-in Claude subscription account using only the local
 * official `claude auth status --json` CLI (zero token extraction and zero
 * direct Anthropic HTTP calls).
 */
export async function discover(
  scope: UsageScope,
  lookup: ClaudeCliLookup = {},
): Promise<UsageAccount[]> {
  if (scope.kind === "session" && scope.provider !== "claude") return [];

  const env = effectiveEnv(scope, lookup);
  if (shouldSuppressLocalClaudeAuth(env, scope.launch)) return [];

  const platform = lookup.platform ?? process.platform;
  const home = effectiveHome(env, lookup);
  const explicitBinary = lookup.binary ?? scope.launch?.command;
  const binary = resolveEffectiveBinary({
    explicitBinary,
    env,
    home,
    platform,
    hasCustomRunner: Boolean(lookup.readStatus),
  });
  if (!binary) return [];

  const configDir = effectiveConfigDir(env, home, platform);
  const status = await (lookup.readStatus ?? readClaudeCliLoginStatus)({
    binary,
    env,
    configDir,
    platform,
  }).catch(() => null);
  if (!status?.loggedIn || status.notSubscription) return [];

  const route: Route = {
    store: "claude-cli",
    ...(configDir ? { configDir } : {}),
    ...(explicitBinary ? { binary } : {}),
  };
  const key = deriveAccountKey(status, route);
  return [
    {
      key,
      ...(status.email ? { label: status.email } : {}),
      harness: "Claude",
      provider: "claude",
      input: { route, accountKey: key },
    },
  ];
}

function backoffReport(until: number, kind: "rate_limit" | "error"): UsageReport {
  return {
    status: "error",
    error:
      kind === "rate_limit" ? "Rate limited by Claude." : "Claude usage temporarily unavailable.",
    retryAt: new Date(until).toISOString(),
  };
}

function checkStatusUnavailable(
  status: ClaudeCliLoginStatus | null,
  nowMs: number,
): UsageReport | null {
  if (!status?.loggedIn) {
    return unavailable({ kind: "rejected", status: 401, refreshedBy: "claude" });
  }
  if (!status.loginExpiresAt) return null;
  const expiresMs = Date.parse(status.loginExpiresAt);
  return Number.isFinite(expiresMs) && expiresMs <= nowMs
    ? unavailable({
        kind: "expired",
        expiresAt: status.loginExpiresAt,
        refreshedBy: "claude",
      })
    : null;
}

function buildAvailableReport(
  status: ClaudeCliLoginStatus,
  planUsage: ClaudeCliPlanUsage,
): UsageReport {
  const resp = ClaudeUsageResponseSchema.parse(planUsage.rateLimits);
  const windows = buildUsageWindows(resp);
  const balances = extraUsageBalances(resp.extra_usage);
  if (windows.length === 0 && balances.length === 0) {
    console.warn("Claude CLI usage response parsed but produced no windows");
  }
  const details: UsageDetail[] = [];
  if (resp.extra_usage?.is_enabled !== undefined) {
    details.push({
      id: "extra_usage",
      label: "Extra usage",
      value: resp.extra_usage.is_enabled ? "Enabled" : "Disabled",
    });
  }
  const plan = buildClaudePlan(
    status.planDisplayName,
    planUsage.subscriptionType ?? status.subscriptionType,
    status.planTier,
  );
  return {
    status: "available",
    planLabel: plan ?? undefined,
    windows,
    balances,
    details,
  };
}

/**
 * Reads Claude plan usage via the local official `claude` CLI's `get_usage`
 * control protocol, modeled after Cindy (`makecindy/cindy`). Never extracts
 * OAuth credentials or sends direct requests to Anthropic's OAuth endpoints.
 */
export async function fetchUsage(
  input: UsageInput,
  lookup: ClaudeCliLookup = {},
): Promise<UsageReport> {
  const env = lookup.env ?? process.env;
  const platform = lookup.platform ?? process.platform;
  const home = effectiveHome(env, lookup);
  const now = lookup.now ?? Date.now;
  const backoff = lookup.backoff ?? defaultBackoffStore;

  const binary = resolveEffectiveBinary({
    explicitBinary: lookup.binary ?? input.route.binary,
    env,
    home,
    platform,
    hasCustomRunner: Boolean(lookup.readPlanUsage),
  });
  if (!binary) throw new Error("Claude CLI not found");

  const configDir = input.route.configDir;
  const status = await (lookup.readStatus ?? readClaudeCliLoginStatus)({
    binary,
    env,
    configDir,
    platform,
  });
  const nowMs = now();
  const statusProblem = checkStatusUnavailable(status, nowMs);
  if (statusProblem) return statusProblem;

  const currentKey = deriveAccountKey(status!, input.route);
  if (input.accountKey && currentKey !== input.accountKey) {
    throw new Error(
      "This Claude login now belongs to a different account. Refresh the usage list.",
    );
  }

  const slotKey = normalizeConfigDirKey(configDir, home, platform);
  const active = backoff.activeBackoff(slotKey, nowMs);
  if (active) return backoffReport(active.until, active.kind);

  const recent = backoff.recentSuccess(slotKey, currentKey, nowMs);
  if (recent) return recent;

  let planUsage: ClaudeCliPlanUsage | null;
  try {
    planUsage = await (lookup.readPlanUsage ?? readClaudeCliPlanUsage)({
      binary,
      env,
      configDir,
      platform,
      home,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = isRateLimitMessage(message) ? "rate_limit" : "error";
    console.warn(`Claude CLI usage fetch failed (${kind}): ${message}`);
    const { until } = backoff.recordFailure(slotKey, now(), { kind });
    return backoffReport(until, kind);
  }

  const report = planUsage
    ? buildAvailableReport(status!, planUsage)
    : unavailable({
        kind: "no_quota",
        detail: "This Claude login does not report plan usage limits.",
      });
  backoff.recordSuccess(slotKey, currentKey, report, now());
  return report;
}

export function resetClaudeUsageStateForTest(): void {
  defaultBackoffStore.clear();
  resetClaudeCliStateForTest();
}
