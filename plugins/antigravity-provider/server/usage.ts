import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { execCommand } from "@getpaseo/plugin/server";
import type { ProviderLaunch, ProviderQuotaLimit } from "@getpaseo/plugin/server/provider";
import {
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  windowFromUsedPct,
  type UsageSourceRegistration,
} from "@getpaseo/plugin/server/usage";

const LOGIN_STATUS_TIMEOUT_MS = 5_000;
const ACCOUNT_STATUS_TTL_MS = 10_000;

// ACP reports the same warning for a five-hour and a weekly stop. The duration alone
// cannot distinguish them, even when less than five hours remain.
export function readQuotaLimit(
  text: string,
  model: string | null,
  now: number,
): ProviderQuotaLimit | null {
  if (!model || text.length > 512) return null;
  const match =
    /^(?:⚠️?\s*)?Individual quota reached\.(?: Please upgrade your subscription to increase your limits\.)? Resets in (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\.$/i.exec(
      text.trim(),
    );
  if (!match) return null;
  const seconds =
    Number(match[1] ?? 0) * 86400 +
    Number(match[2] ?? 0) * 3600 +
    Number(match[3] ?? 0) * 60 +
    Number(match[4] ?? 0);
  if (!(seconds > 0 && seconds <= 7 * 86400)) return null;
  const gemini = /^(gemini|orchestrator)\b/i.test(model);
  if (!gemini && !/^(claude|gpt)\b/i.test(model)) return null;
  const group = gemini ? "gemini" : "3p";
  return {
    id: `${group}-limit`,
    label: gemini ? "Gemini" : "Claude/GPT",
    windowIds: [`${group}-5h`, `${group}-weekly`],
    resetsAt: new Date(now + seconds * 1000).toISOString(),
  };
}

const input = z.object({ launch: z.string() }).strict();
const response = z.object({
  status: z.string(),
  error: z.string().optional(),
  response: z.string().optional(),
  command: z
    .object({
      name: z.literal("usage"),
      data: z.object({
        groups: z.array(
          z.object({
            name: z.string(),
            buckets: z.array(
              z.object({
                id: z.string().min(1),
                name: z.string(),
                window: z.string(),
                remaining_fraction: z.number().min(0).max(1).nullish(),
                reset_time: z.string().nullish(),
                disabled: z.boolean().optional(),
              }),
            ),
          }),
        ),
      }),
    })
    .optional(),
});

function accountKey(env: ProviderLaunch["env"], email?: string): string {
  if (email) return hashAccountKey(`antigravity:${email.toLowerCase()}`);
  return hashAccountKey(
    path.resolve(
      env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ??
        env.ANTIGRAVITY_HOME ??
        path.join(env.HOME ?? env.USERPROFILE ?? homedir(), ".gemini", "antigravity-cli"),
    ),
  );
}

function cliPrefixArgs(launch: ProviderLaunch): string[] {
  const acpIndex = launch.args.indexOf("acp");
  return acpIndex < 0 ? launch.args : launch.args.slice(0, acpIndex);
}

export function parseLoginStatusEmail(stdout: string): string | undefined {
  const match = /\bSigned in as\s+([^\s()]+@[^\s()]+)/i.exec(stdout);
  const email = match?.[1]?.replace(/[.,;:]+$/, "").trim();
  return email && /^[^@\s]+@[^@\s]+$/.test(email) ? email : undefined;
}

async function readSignedInEmail(launch: ProviderLaunch): Promise<string | undefined> {
  try {
    const { stdout } = await execCommand(
      launch.command,
      [...cliPrefixArgs(launch), "login", "--status"],
      {
        env: launch.env,
        shell: false,
        timeout: LOGIN_STATUS_TIMEOUT_MS,
        maxBuffer: 8192,
      },
    );
    return parseLoginStatusEmail(stdout);
  } catch {
    return undefined;
  }
}

function formatWindowLabel(name: string, window: string): string {
  if (window.trim().toLowerCase() === "5h") return "5h";
  return name.trim().replace(/(?:\s+Limit)?\s+Remaining$/i, "");
}

function shortWindow(window: string): string {
  const trimmed = window.trim();
  const normalized = trimmed.toLowerCase();
  if (normalized === "weekly") return "wk";
  if (normalized === "monthly") return "mo";
  return trimmed;
}

function windowDurationSeconds(window: string): number | undefined {
  switch (window.trim().toLowerCase()) {
    case "5h":
      return 5 * 3600;
    case "weekly":
      return 7 * 86400;
    default:
      return undefined;
  }
}

// agy reports the Unix epoch as the reset time of a window nobody has used yet.
function resetTime(value: string | null | undefined): string | null {
  if (!value || Date.parse(value) <= 0) return null;
  return value;
}

// agy has no subscription quota to report when it signs in with an API key.
function isApiKeySignIn(message: string): boolean {
  return /GEMINI_API_KEY|api[ _-]?key/i.test(message);
}

function formatGroupLabel(name: string): string {
  const cleaned = name
    .trim()
    .replace(/(?:^|\s+)models$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/^claude\s*(?:and|&|\/)\s*gpt$/i.test(cleaned)) return "Claude/GPT";
  return cleaned;
}

function windowSortOrder(window: string): number {
  switch (window.trim().toLowerCase()) {
    case "5h":
      return 0;
    case "weekly":
      return 1;
    default:
      return 2;
  }
}

function formatShortLabel(groupLabel: string, window: string): string {
  const period = shortWindow(window);
  return groupLabel ? `${groupLabel} ${period}` : period;
}

export interface UsageOptions {
  now?: () => number;
  statusCacheTtlMs?: number;
}

export class Usage {
  private readonly launches = new Map<string, ProviderLaunch>();
  private readonly emailCache = new Map<string, { email?: string; expiresAt: number }>();
  private readonly emailInFlight = new Map<string, Promise<string | undefined>>();
  private readonly now: () => number;
  private readonly statusCacheTtlMs: number;

  constructor(options: UsageOptions = {}) {
    this.now = options.now ?? Date.now;
    this.statusCacheTtlMs = options.statusCacheTtlMs ?? ACCOUNT_STATUS_TTL_MS;
  }

  private async resolveAccountEmail(
    locator: string,
    launch: ProviderLaunch,
  ): Promise<string | undefined> {
    const cached = this.emailCache.get(locator);
    if (cached && cached.expiresAt > this.now()) return cached.email;
    const pending = this.emailInFlight.get(locator);
    if (pending) return pending;
    const request = readSignedInEmail(launch)
      .then((email) => {
        if (this.statusCacheTtlMs > 0) {
          this.emailCache.set(locator, { email, expiresAt: this.now() + this.statusCacheTtlMs });
        }
        return email;
      })
      .finally(() => {
        if (this.emailInFlight.get(locator) === request) this.emailInFlight.delete(locator);
      });
    this.emailInFlight.set(locator, request);
    return request;
  }

  registration(): UsageSourceRegistration {
    return {
      id: "antigravity",
      label: "Antigravity",
      icon: "icon.svg",
      input,
      provider: "antigravity",
      // Each `agy usage --json` refreshes the quota on Google's backend, and Google publishes no
      // safe polling interval. Google's CLI maintainers ask callers to run it only when asked.
      refresh: "manual",
      discover: async (scope) => {
        if (scope.kind === "session" && scope.provider !== "antigravity") return [];
        if (!scope.launch) return [];
        const launch = scope.launch;
        const locator = hashAccountKey(JSON.stringify(launch));
        this.launches.set(locator, launch);
        const email = await this.resolveAccountEmail(locator, launch);
        const key = accountKey(launch.env, email);
        return [{ key, ...(email ? { label: email } : {}), input: { launch: locator } }];
      },
      fetch: async (value) => {
        const { launch: locator } = input.parse(value);
        const launch = this.launches.get(locator);
        if (!launch) throw new Error("Antigravity launch no longer exists");
        this.emailCache.delete(locator);
        const acpIndex = launch.args.indexOf("acp");
        if (acpIndex < 0) throw new Error("Antigravity launch does not contain the acp subcommand");
        let result;
        try {
          result = await execCommand(
            launch.command,
            [...launch.args.slice(0, acpIndex), "usage", "--json"],
            {
              env: launch.env,
              shell: false,
              timeout: 18_000,
              maxBuffer: 1024 * 1024,
            },
          );
        } catch {
          throw new Error(
            "Antigravity usage command failed or timed out. Check that agy is signed in.",
          );
        }
        const data = response.parse(JSON.parse(result.stdout));
        if (data.status !== "SUCCESS") {
          const message = data.error || data.response || `agy usage returned ${data.status}`;
          if (isApiKeySignIn(message)) {
            return unavailable({
              kind: "no_quota",
              detail:
                "Antigravity reports quota only for Google sign-in. API key billing has no subscription quota.",
            });
          }
          throw new Error(message);
        }
        if (!data.command) throw new Error("agy did not return usage data");
        const groups = data.command.data.groups;
        const includeGroup = groups.length > 1;
        const windows = groups.flatMap((group) => {
          const groupLabel = formatGroupLabel(group.name);
          const buckets = [...group.buckets].sort(
            (left, right) => windowSortOrder(left.window) - windowSortOrder(right.window),
          );
          return buckets.flatMap((bucket) => {
            if (!bucket.disabled && bucket.remaining_fraction == null) return [];
            const used = bucket.disabled ? null : (1 - bucket.remaining_fraction!) * 100;
            return [
              windowFromUsedPct({
                id: bucket.id,
                label: [
                  groupLabel,
                  formatWindowLabel(bucket.name, bucket.window),
                  bucket.disabled ? "Disabled" : null,
                ]
                  .filter(Boolean)
                  .join(" · "),
                shortLabel: formatShortLabel(includeGroup ? groupLabel : "", bucket.window),
                summary: !bucket.disabled && bucket.window === "weekly",
                utilizationPct: used,
                durationSeconds: windowDurationSeconds(bucket.window),
                resetsAt: bucket.disabled ? null : resetTime(bucket.reset_time),
                tone: used === null ? "default" : toneFromUsedPct(used),
              }),
            ];
          });
        });
        if (windows.length === 0)
          return unavailable({ kind: "no_quota", detail: "No usage quota reported by agy" });
        return { status: "available", windows };
      },
    };
  }
}
