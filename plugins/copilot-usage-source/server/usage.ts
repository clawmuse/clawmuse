import type { UsageInput } from "../shared/input.js";
import { promises as fs, constants } from "node:fs";
import { homedir } from "node:os";
import { join, delimiter } from "node:path";
import { z } from "zod";
import {
  unavailable,
  toneFromUsedPct,
  windowFromUsedPct,
  type UsageAccount,
  type UsageScope,
  type UsageReport,
  type UsageDetail,
  type UsageBalance,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { extractGithubComOAuthAccount } from "./hosts-yml.js";

const ApiOptionalStringSchema = z.preprocess(
  (value) => (value == null ? undefined : value),
  z.coerce.string().optional(),
);
const QuotaSchema = z.object({
  entitlement: z.number().finite().nullish(),
  remaining: z.number().finite().nullish(),
  quota_remaining: z.number().finite().nullish(),
  unlimited: z.boolean().nullish(),
  has_quota: z.boolean().nullish(),
});
const SnapshotSchema = z.object({
  has_quota: z.boolean().nullish(),
  entitlement: z.number().nonnegative().nullish(),
  remaining: z.number().finite().nullish(),
  percent_remaining: z.number().finite().nullish(),
  unlimited: z.boolean().optional(),
});
const CopilotUsageResponseSchema = z.object({
  copilot_plan: ApiOptionalStringSchema,
  quota_reset_date: ApiOptionalStringSchema,
  quota_reset_date_utc: ApiOptionalStringSchema,
  quota_snapshots: z.record(z.string(), z.unknown()).nullish(),
});

async function readFileAccount(locator: string) {
  try {
    return extractGithubComOAuthAccount(await fs.readFile(locator, "utf8"));
  } catch {
    return undefined;
  }
}

async function readToken(input: UsageInput): Promise<string | undefined> {
  if (input.store === "env") return process.env[input.locator]?.trim() || undefined;
  return (await readFileAccount(input.locator))?.token;
}

const OPENCODE_COPILOT_PROVIDERS = new Set(["github-copilot", "github-copilot-enterprise"]);

async function discoverFromEnv(
  env: NodeJS.ProcessEnv,
  { matchHostEnv = false }: { matchHostEnv?: boolean } = {},
): Promise<UsageAccount[]> {
  for (const locator of ["COPILOT_TOKEN", "GITHUB_TOKEN", "GITHUB_PAT"]) {
    const value = env[locator]?.trim();
    if (!value || (matchHostEnv && value !== process.env[locator]?.trim())) continue;
    const input = { store: "env", locator } as const;
    return [
      !matchHostEnv && locator !== "COPILOT_TOKEN"
        ? { key: "default", harness: "GitHub", input }
        : { key: "default", input },
    ];
  }
  const home = env.HOME || env.USERPROFILE || homedir();
  const configDirectory =
    env.GH_CONFIG_DIR ??
    (env.APPDATA
      ? join(env.APPDATA, "GitHub CLI")
      : join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "gh"));
  const input = { store: "file", locator: join(configDirectory, "hosts.yml") } as const;
  const account = await readFileAccount(input.locator);
  if (!account) return [];
  return [
    matchHostEnv
      ? { key: "default", input }
      : { key: "default", label: account.user, harness: "GitHub CLI", input },
  ];
}

async function hasCopilotCommand(): Promise<boolean> {
  const extensions =
    process.platform === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const filename = join(directory, `copilot${extension}`);
      try {
        await fs.access(filename, process.platform === "win32" ? constants.F_OK : constants.X_OK);
        if ((await fs.stat(filename)).isFile()) return true;
      } catch {
        // Continue through PATH without launching the agent or its login flow.
      }
    }
  }
  return false;
}

export async function discover(monitoring: "auto" | "always" = "auto"): Promise<UsageAccount[]> {
  if (process.env.COPILOT_TOKEN?.trim()) return discoverFromEnv(process.env);
  if (monitoring !== "always" && !(await hasCopilotCommand())) return [];
  return discoverFromEnv(process.env);
}

export async function discoverSession(
  scope: Extract<UsageScope, { kind: "session" }>,
): Promise<UsageAccount[]> {
  const modelProvider = scope.model?.includes("/") ? scope.model.split("/", 1)[0] : undefined;
  const matches =
    scope.provider === "copilot" ||
    (scope.provider === "opencode" && OPENCODE_COPILOT_PROVIDERS.has(modelProvider ?? ""));
  if (!matches) return [];
  return discoverFromEnv(scope.env, { matchHostEnv: true });
}

const quotas = [
  ["chat", "Chat requests"],
  ["completions", "Code completions"],
  ["premium_interactions", "Premium requests"],
] as const;

const windowQuotas = [
  ["premium_interactions", "Premium requests"],
  ["chat", "Chat credits"],
  ["completions", "Inline completions"],
] as const;

export async function fetchUsage(
  input: UsageInput,
  fetchApi: typeof fetch = fetch,
): Promise<UsageReport> {
  const token = await readToken(input);
  if (!token) throw new Error("Copilot login store no longer exists");
  const res = await fetchApi("https://api.github.com/copilot_internal/user", {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/json",
      "Editor-Version": "vscode/1.96.2",
      "Editor-Plugin-Version": "copilot-chat/0.26.7",
      "User-Agent": "GitHubCopilotChat/0.26.7",
      "X-Github-Api-Version": "2025-04-01",
    },
  });
  if (res.status === 401 || res.status === 403)
    return unavailable({ kind: "rejected", status: res.status });
  if (!res.ok) throw new Error(`Copilot usage API returned ${res.status}`);

  const resp = CopilotUsageResponseSchema.parse(await res.json());
  // A date alone does not report the reset hour or timezone. Keep it in details.
  const resetTime = resp.quota_reset_date?.includes("T") ? Date.parse(resp.quota_reset_date) : NaN;
  const resetsAt = Number.isFinite(resetTime) ? new Date(resetTime).toISOString() : null;
  const details: UsageDetail[] = [
    {
      id: "copilot_source",
      label: "Account source",
      value: accountSource(input),
    },
  ];
  const balances = quotaBalances(resp.quota_snapshots, resetsAt, details);
  const windows = quotaWindows(resp, details);
  if (resp.quota_reset_date)
    details.push({ id: "reset", label: "Quota reset", value: resp.quota_reset_date });
  return {
    status: "available",
    planLabel: resp.copilot_plan || undefined,
    windows,
    balances,
    details,
  };
}

function quotaWindows(
  resp: z.infer<typeof CopilotUsageResponseSchema>,
  details: UsageDetail[],
): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const [id, label] of windowQuotas) {
    const parsed = SnapshotSchema.safeParse(resp.quota_snapshots?.[id]);
    const snapshot = parsed.success ? parsed.data : undefined;
    if (
      !snapshot ||
      snapshot.unlimited ||
      snapshot.has_quota === false ||
      snapshot.entitlement === 0
    )
      continue;
    if (snapshot.percent_remaining != null) {
      windows.push(
        windowFromUsedPct({
          id,
          label,
          utilizationPct: Math.max(0, Math.min(100, 100 - snapshot.percent_remaining)),
          resetsAt: resp.quota_reset_date_utc || resp.quota_reset_date,
        }),
      );
    }
    if (
      id === "premium_interactions" &&
      snapshot.remaining != null &&
      snapshot.entitlement != null
    ) {
      details.push({
        id: "premium_remaining",
        label: "Premium requests remaining",
        value: `${Math.max(0, snapshot.remaining)} / ${snapshot.entitlement}`,
      });
    }
  }
  return windows;
}

function quotaBalances(
  snapshots: z.infer<typeof CopilotUsageResponseSchema>["quota_snapshots"],
  resetsAt: string | null,
  details: UsageDetail[],
): UsageBalance[] {
  const balances: UsageBalance[] = [];
  for (const [key, label] of quotas) {
    const id = `copilot_${key}`;
    const parsed = QuotaSchema.safeParse(snapshots?.[key]);
    if (!parsed.success) {
      details.push({ id, label, value: "Not reported" });
      continue;
    }
    const quota = parsed.data;
    if (quota.unlimited) {
      details.push({ id, label, value: "Unlimited" });
      continue;
    }
    if (quota.has_quota === false) {
      details.push({ id, label, value: "Not included" });
      continue;
    }
    const reportedRemaining = quota.remaining ?? quota.quota_remaining;
    const limit = quota.entitlement;
    if (reportedRemaining == null || limit == null || limit <= 0) {
      details.push({ id, label, value: "Not reported" });
      continue;
    }
    const remaining = Math.max(0, reportedRemaining);
    const used = Math.max(0, limit - remaining);
    balances.push({
      id,
      label,
      remaining,
      used,
      limit,
      unit: "requests",
      resetsAt,
      tone: toneFromUsedPct((used / limit) * 100),
    });
  }
  return balances;
}

function accountSource(input: UsageInput): string {
  if (input.store === "file") return "GitHub CLI";
  return input.locator === "COPILOT_TOKEN" ? "Copilot token" : "GitHub token";
}
