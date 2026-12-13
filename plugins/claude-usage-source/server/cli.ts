import { execFile, spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

export interface ClaudeCliLoginStatus {
  loggedIn: boolean;
  notSubscription?: true;
  authMethod?: string;
  subscriptionType?: string;
  planTier?: string;
  planDisplayName?: string;
  email?: string;
  orgId?: string;
  orgName?: string;
  loginExpiresAt?: string;
}

export interface ClaudeCliPlanUsage {
  rateLimits: unknown;
  subscriptionType?: string;
}

export interface ClaudeCliRunOptions {
  binary: string;
  env: NodeJS.ProcessEnv;
  configDir?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

const STATUS_TIMEOUT_MS = 10_000;
const PLAN_USAGE_TIMEOUT_MS = 15_000;
const PLAN_USAGE_EXIT_GRACE_MS = 25_000;
const PLAN_USAGE_FORCE_KILL_GRACE_MS = 5_000;
const PLAN_USAGE_INIT_ID = "clawmuse-init";
const PLAN_USAGE_REQUEST_ID = "clawmuse-plan-usage";

const CLAUDE_STATUS_ARGS = ["auth", "status", "--json"] as const;
const CLAUDE_TEXT_STATUS_ARGS = ["auth", "status", "--text"] as const;

const CLAUDE_PLAN_USAGE_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--setting-sources",
  "user",
] as const;

const STRIPPED_ENV_KEYS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SSE_PORT",
  "NODE_OPTIONS",
] as const;

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function displayName(value: unknown): string | undefined {
  const name = optionalString(value);
  return name && name.length <= 128 && !/\p{Cc}/u.test(name) ? name : undefined;
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) return false;
    if (platform === "win32") return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readPathEnv(env: NodeJS.ProcessEnv): string {
  return env.PATH ?? env.Path ?? env.path ?? "";
}

function windowsPathExts(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const exts = raw
    .split(";")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.startsWith("."));
  return exts.length > 0 ? exts : [".com", ".exe", ".bat", ".cmd"];
}

function collectBinaryCandidates(
  command: string,
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
): string[] {
  const pathEntries = readPathEnv(env)
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim().replace(/^"+|"+$/g, ""))
    .filter(Boolean);

  const candidates: string[] = [];
  if (platform === "win32") {
    const exts = windowsPathExts(env);
    const hasExt = /\.[a-z0-9]+$/i.test(command);
    for (const dir of pathEntries) {
      if (hasExt) {
        candidates.push(path.join(dir, command));
      } else {
        for (const ext of exts) candidates.push(path.join(dir, `${command}${ext}`));
        candidates.push(path.join(dir, command));
      }
    }
    if (!explicit) {
      candidates.push(
        path.join(home, ".local", "bin", "claude.exe"),
        path.join(home, ".claude", "local", "claude.exe"),
      );
    }
    return candidates;
  }

  for (const dir of pathEntries) {
    candidates.push(path.join(dir, command));
  }
  if (!explicit) {
    candidates.push(
      path.join(home, ".local", "bin", "claude"),
      path.join(home, ".claude", "local", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    );
  }
  return candidates;
}

/**
 * Resolves the local official `claude` CLI binary from explicit input, PATH,
 * or Claude Code's standard user installation locations.
 */
export function resolveClaudeBinary(options: {
  explicit?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir();

  const explicit = optionalString(options.explicit);
  if (
    explicit &&
    (path.isAbsolute(explicit) || explicit.includes("/") || explicit.includes("\\"))
  ) {
    return isExecutableFile(explicit, platform) ? explicit : null;
  }

  const candidates = collectBinaryCandidates(explicit ?? "claude", explicit, env, home, platform);
  for (const candidate of candidates) {
    if (existsSync(candidate) && isExecutableFile(candidate, platform)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Normalizes a Claude config directory into a stable slot key (empty string for
 * the default `~/.claude` directory, matching Cindy's `planUsageKey`).
 */
export function normalizeConfigDirKey(
  configDir: string | undefined,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = optionalString(configDir);
  if (!trimmed) return "";
  const p = platform === "win32" ? path.win32 : path.posix;
  const normalize = (value: string) =>
    platform === "win32" ? p.resolve(value).toLowerCase() : p.resolve(value);
  const resolved = normalize(trimmed);
  return resolved === normalize(p.join(home, ".claude")) ? "" : resolved;
}

export function buildClaudeCliEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  configDir?: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of STRIPPED_ENV_KEYS) {
    delete env[key];
  }
  const trimmedConfigDir = optionalString(configDir);
  if (trimmedConfigDir) {
    env.CLAUDE_CONFIG_DIR = trimmedConfigDir;
  }
  return env;
}

function resolveSpawnInvocation(
  binary: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(binary)) {
    const comspec = env.ComSpec ?? env.COMSPEC ?? "cmd.exe";
    return {
      command: comspec,
      args: ["/d", "/s", "/c", binary, ...args],
    };
  }
  return { command: binary, args: [...args] };
}

function statusRecord(stdout: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function textDisplayName(record: Record<string, unknown>, stdout: string): string | undefined {
  const fields = new Map<string, string>();
  for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
    const match = /^\s*(Login method|Email|Organization):\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    if (fields.has(match[1]!)) return undefined;
    fields.set(match[1]!, match[2]!);
  }
  const email = optionalString(record.email);
  const orgName = optionalString(record.orgName);
  const orgId = optionalString(record.orgId);
  if (!email || fields.get("Email") !== email || (!orgName && !orgId)) return undefined;
  const organization = fields.get("Organization");
  if (
    organization !== (orgName ?? orgId) &&
    !(orgName && orgId && organization === `${orgName} · ${orgId}`)
  ) {
    return undefined;
  }
  const match = /^Claude (.+) account$/.exec(fields.get("Login method") ?? "");
  return match ? displayName(match[1]) : undefined;
}

function parseLoginExpiry(value: unknown): string | undefined {
  const raw = optionalString(value);
  return raw && raw.length <= 64 && Number.isFinite(Date.parse(raw))
    ? new Date(raw).toISOString()
    : undefined;
}

function assignIfPresent<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}

/**
 * Parses `claude auth status --json` (and optional `--text` supplement) following
 * Cindy's `packages/maker-core/src/agents/claude-code/cli-login-status.ts`.
 */
export function parseClaudeCliLoginStatus(
  stdout: string,
  textStdout?: string,
): ClaudeCliLoginStatus | null {
  const record = statusRecord(stdout);
  if (!record || typeof record.loggedIn !== "boolean") return null;

  const authMethod = optionalString(record.authMethod);
  const apiProvider = optionalString(record.apiProvider);
  if (!record.loggedIn || authMethod === "none") {
    return { loggedIn: false };
  }

  const isSubscription =
    authMethod === "claude.ai" &&
    optionalString(record.apiKeySource) === undefined &&
    (apiProvider === undefined || apiProvider === "firstParty");

  if (!isSubscription) {
    return { loggedIn: false, notSubscription: true };
  }

  const status: ClaudeCliLoginStatus = { loggedIn: true };
  assignIfPresent(status, "authMethod", authMethod);
  assignIfPresent(status, "subscriptionType", optionalString(record.subscriptionType));
  assignIfPresent(status, "planTier", optionalString(record.planTier));
  assignIfPresent(
    status,
    "planDisplayName",
    displayName(record.planDisplayName) ??
      (textStdout ? textDisplayName(record, textStdout) : undefined),
  );
  assignIfPresent(status, "email", optionalString(record.email));
  assignIfPresent(status, "orgId", optionalString(record.orgId));
  assignIfPresent(status, "orgName", optionalString(record.orgName));
  assignIfPresent(status, "loginExpiresAt", parseLoginExpiry(record.loginExpiresAt));
  return status;
}

function execStatusCommand(
  binary: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  platform: NodeJS.Platform,
  acceptErrorOutput: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const invocation = resolveSpawnInvocation(binary, args, env, platform);
    execFile(
      invocation.command,
      invocation.args,
      {
        env,
        timeout: timeoutMs,
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        if (typeof stdout === "string" && stdout.trim() && (!error || acceptErrorOutput)) {
          resolve(stdout);
          return;
        }
        if (error) reject(error);
        else resolve("");
      },
    );
  });
}

export async function readClaudeCliLoginStatus(
  options: ClaudeCliRunOptions,
): Promise<ClaudeCliLoginStatus | null> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? STATUS_TIMEOUT_MS;
  const env = buildClaudeCliEnv(options.env, options.configDir);
  const deadline = Date.now() + timeoutMs;

  const jsonStdout = await execStatusCommand(
    options.binary,
    CLAUDE_STATUS_ARGS,
    env,
    timeoutMs,
    platform,
    true,
  );
  const status = parseClaudeCliLoginStatus(jsonStdout);
  if (
    !status?.loggedIn ||
    status.planDisplayName ||
    !status.email ||
    (!status.orgName && !status.orgId)
  ) {
    return status;
  }

  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return status;

  try {
    const textStdout = await execStatusCommand(
      options.binary,
      CLAUDE_TEXT_STATUS_ARGS,
      env,
      remainingMs,
      platform,
      false,
    );
    return parseClaudeCliLoginStatus(jsonStdout, textStdout) ?? status;
  } catch {
    return status;
  }
}

/**
 * Parses a single NDJSON line from `claude -p --input-format stream-json --output-format stream-json`
 * looking for the `get_usage` `control_response` (ported from Cindy's `parseClaudeCliPlanUsageLine`).
 */
export function parseClaudeCliPlanUsageLine(
  line: string,
): { error?: string; usage: ClaudeCliPlanUsage | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const message = parsed as { type?: unknown; response?: unknown };
  if (
    message.type !== "control_response" ||
    !message.response ||
    typeof message.response !== "object"
  ) {
    return null;
  }

  const response = message.response as Record<string, unknown>;
  if (response.request_id !== PLAN_USAGE_REQUEST_ID) return null;

  if (response.subtype !== "success") {
    return {
      error: `claude get_usage failed: ${optionalString(response.error) ?? "unknown error"}`,
      usage: null,
    };
  }

  const body =
    response.response && typeof response.response === "object"
      ? (response.response as Record<string, unknown>)
      : {};

  if (body.rate_limits_available === false) {
    return { usage: null };
  }

  if (!body.rate_limits || typeof body.rate_limits !== "object") {
    return { error: "claude get_usage response has no rate_limits", usage: null };
  }

  const subscriptionType = optionalString(body.subscription_type);
  return {
    usage: {
      rateLimits: body.rate_limits,
      ...(subscriptionType ? { subscriptionType } : {}),
    },
  };
}

interface PlanUsageSlot {
  inflight?: {
    binary: string;
    promise: Promise<ClaudeCliPlanUsage | null>;
  };
  tail: Promise<void>;
}

const planUsageSlots = new Map<string, PlanUsageSlot>();
const activePlanUsageCleanups = new Set<() => void>();
let planUsageGeneration = 0;

function unrefTimer(timer: unknown): void {
  if (
    timer &&
    typeof timer === "object" &&
    "unref" in timer &&
    typeof (timer as { unref?: unknown }).unref === "function"
  ) {
    (timer as { unref: () => void }).unref();
  }
}

function runPlanUsageSubprocess(options: {
  binary: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  timeoutMs: number;
  onSettled: () => void;
  onExited: () => void;
}): Promise<ClaudeCliPlanUsage | null> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      const invocation = resolveSpawnInvocation(
        options.binary,
        CLAUDE_PLAN_USAGE_ARGS,
        options.env,
        options.platform,
      );
      child = spawn(invocation.command, invocation.args, {
        env: options.env,
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch (err) {
      options.onSettled();
      options.onExited();
      reject(err);
      return;
    }

    let settled = false;
    let draining = false;
    let exited = false;
    let buffer = "";
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanupTimers = () => {
      clearTimeout(timer);
      clearTimeout(exitTimer);
      clearTimeout(forceKillTimer);
    };

    const markExited = () => {
      if (exited) return;
      exited = true;
      cleanupTimers();
      activePlanUsageCleanups.delete(cleanupForReset);
      options.onExited();
    };

    const finish = (err: Error | null, value?: ClaudeCliPlanUsage | null) => {
      if (settled) return;
      settled = true;
      buffer = "";
      clearTimeout(timer);
      options.onSettled();
      if (err) reject(err);
      else resolve(value ?? null);
    };

    const drainChild = () => {
      if (exited || draining) return;
      draining = true;
      exitTimer = setTimeout(() => {
        if (exited) return;
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore already-exited child.
        }
        if (exited) return;
        forceKillTimer = setTimeout(() => {
          if (exited) return;
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore already-exited child.
          }
        }, PLAN_USAGE_FORCE_KILL_GRACE_MS);
        unrefTimer(forceKillTimer);
      }, PLAN_USAGE_EXIT_GRACE_MS);
      unrefTimer(exitTimer);
      try {
        child.stdin?.end();
      } catch {
        // Ignore broken stdin on immediate exit.
      }
    };

    const cleanupForReset = () => {
      exited = true;
      settled = true;
      buffer = "";
      cleanupTimers();
      activePlanUsageCleanups.delete(cleanupForReset);
      try {
        child.kill("SIGKILL");
      } catch {
        // Best-effort test cleanup.
      }
    };
    activePlanUsageCleanups.add(cleanupForReset);

    const timer = setTimeout(() => {
      finish(new Error("claude get_usage timed out"));
      drainChild();
    }, options.timeoutMs);

    child.once("error", (err) => {
      finish(err);
      markExited();
    });

    child.once("close", (code) => {
      markExited();
      finish(new Error(`claude cli exited before get_usage response (code ${code})`));
    });

    child.stdin?.on("error", () => {
      // Handled via close/error events.
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      buffer += chunk.toString("utf8");
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const outcome = parseClaudeCliPlanUsageLine(line);
        if (!outcome) continue;
        if (outcome.error) finish(new Error(outcome.error));
        else finish(null, outcome.usage);
        drainChild();
        return;
      }
    });

    const write = (message: unknown) => {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    };
    write({
      type: "control_request",
      request_id: PLAN_USAGE_INIT_ID,
      request: { subtype: "initialize" },
    });
    write({
      type: "control_request",
      request_id: PLAN_USAGE_REQUEST_ID,
      request: { subtype: "get_usage", skip_behaviors: true },
    });
  });
}

/**
 * Fetches Claude subscription plan usage through the local official `claude`
 * CLI's `get_usage` control protocol. Serializes subprocesses per config
 * directory and coalesces concurrent callers (ported from Cindy's
 * `readClaudeCliPlanUsage`).
 */
export function readClaudeCliPlanUsage(
  options: ClaudeCliRunOptions & { home?: string },
): Promise<ClaudeCliPlanUsage | null> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? options.env.HOME ?? options.env.USERPROFILE ?? homedir();
  const key = normalizeConfigDirKey(options.configDir, home, platform);
  const existing = planUsageSlots.get(key);
  if (existing?.inflight && existing.inflight.binary === options.binary) {
    return existing.inflight.promise;
  }

  const generation = planUsageGeneration;
  const previousTail = existing?.tail ?? Promise.resolve();

  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const slot: PlanUsageSlot = existing ?? { tail: exitPromise };
  slot.tail = exitPromise;
  planUsageSlots.set(key, slot);

  let exitResolved = false;
  const releaseSlotIfIdle = () => {
    if (
      exitResolved &&
      planUsageSlots.get(key) === slot &&
      slot.tail === exitPromise &&
      !slot.inflight
    ) {
      planUsageSlots.delete(key);
    }
  };

  let inflightEntry: NonNullable<PlanUsageSlot["inflight"]> | undefined;
  const clearInflight = () => {
    if (inflightEntry && slot.inflight === inflightEntry) {
      slot.inflight = undefined;
      releaseSlotIfIdle();
    }
  };

  const run = (async (): Promise<ClaudeCliPlanUsage | null> => {
    let delegatedExit = false;
    const markExited = () => {
      if (exitResolved) return;
      exitResolved = true;
      resolveExit();
      releaseSlotIfIdle();
    };

    try {
      await previousTail;
      if (generation !== planUsageGeneration) {
        clearInflight();
        markExited();
        return null;
      }
      const env = buildClaudeCliEnv(options.env, key ? options.configDir : undefined);
      delegatedExit = true;
      return await runPlanUsageSubprocess({
        binary: options.binary,
        env,
        platform,
        timeoutMs: options.timeoutMs ?? PLAN_USAGE_TIMEOUT_MS,
        onSettled: clearInflight,
        onExited: markExited,
      });
    } catch (err) {
      clearInflight();
      if (!delegatedExit) markExited();
      throw err;
    }
  })();

  inflightEntry = { binary: options.binary, promise: run };
  slot.inflight = inflightEntry;
  return run;
}

export function resetClaudeCliStateForTest(): void {
  planUsageGeneration += 1;
  for (const cleanup of Array.from(activePlanUsageCleanups)) cleanup();
  activePlanUsageCleanups.clear();
  planUsageSlots.clear();
}
