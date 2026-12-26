import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import contribute from "../index.server.js";
import { inputSchema, type UsageInput } from "../shared/input.js";
import {
  ClaudeUsageBackoffStore,
  FAILURE_BACKOFF_INITIAL_MS,
  FAILURE_BACKOFF_MAX_MS,
  isRateLimitMessage,
  MANUAL_REFRESH_COOLDOWN_MS,
  TRANSIENT_ERROR_BACKOFF_INITIAL_MS,
  TRANSIENT_ERROR_BACKOFF_MAX_MS,
} from "./backoff.js";
import {
  normalizeConfigDirKey,
  parseClaudeCliLoginStatus,
  parseClaudeCliPlanUsageLine,
  readClaudeCliPlanUsage,
  type ClaudeCliLoginStatus,
} from "./cli.js";
import {
  discover,
  fetchUsage,
  resetClaudeUsageStateForTest,
  type ClaudeCliLookup,
} from "./usage.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStatus(overrides: Partial<ClaudeCliLoginStatus> = {}): ClaudeCliLoginStatus {
  return {
    loggedIn: true,
    authMethod: "claude.ai",
    subscriptionType: "pro",
    planTier: "default_claude_ai",
    email: "alice@example.com",
    orgId: "org-123",
    orgName: "Alice Org",
    ...overrides,
  };
}

function makeLookup(
  overrides: Partial<ClaudeCliLookup> & {
    status?: ClaudeCliLoginStatus | null;
    rateLimits?: unknown;
    subscriptionType?: string;
  } = {},
): ClaudeCliLookup {
  const { status = makeStatus(), rateLimits, subscriptionType, ...rest } = overrides;
  return {
    env: {},
    home: "/fake-home",
    platform: "linux",
    binary: "/usr/local/bin/claude",
    backoff: new ClaudeUsageBackoffStore(),
    readStatus: async () => status,
    readPlanUsage: async () =>
      rateLimits === null
        ? null
        : {
            rateLimits: rateLimits ?? {
              five_hour: { utilization: 12, resets_at: "2026-12-11T18:00:00Z" },
              seven_day: { utilization: 34, resets_at: "2026-12-14T00:00:00Z" },
              extra_usage: { is_enabled: false },
            },
            ...(subscriptionType ? { subscriptionType } : {}),
          },
    ...rest,
  };
}

afterEach(() => {
  resetClaudeUsageStateForTest();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("claude usage source registration", () => {
  it("registers owner provider, locatorEnvKeys, and 15-minute cacheTtlMs", () => {
    const registered: UsageSourceRegistration[] = [];
    contribute({
      registerUsageSource: (source: UsageSourceRegistration) => {
        registered.push(source);
      },
    } as Parameters<typeof contribute>[0]);
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      id: "claude",
      label: "Claude",
      icon: "icon.svg",
      provider: "claude",
      providers: ["claude"],
      locatorEnvKeys: ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"],
      cacheTtlMs: 15 * 60_000,
    });
  });
});

describe("parseClaudeCliLoginStatus", () => {
  it("parses a first-party claude.ai subscription login", () => {
    const json = JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      email: "user@example.com",
      orgId: "org-1",
      orgName: "Personal",
      subscriptionType: "max",
      planTier: "default_claude_max_5x",
      loginExpiresAt: "2026-12-20T00:00:00Z",
    });
    expect(parseClaudeCliLoginStatus(json)).toEqual({
      loggedIn: true,
      authMethod: "claude.ai",
      email: "user@example.com",
      orgId: "org-1",
      orgName: "Personal",
      subscriptionType: "max",
      planTier: "default_claude_max_5x",
      loginExpiresAt: "2026-12-20T00:00:00.000Z",
    });
  });

  it("extracts planDisplayName from --text output when matching email and org", () => {
    const json = JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      email: "user@example.com",
      orgId: "org-1",
      orgName: "Personal",
    });
    const text = [
      "Login method: Claude Max account",
      "Email: user@example.com",
      "Organization: Personal · org-1",
    ].join("\n");
    expect(parseClaudeCliLoginStatus(json, text)?.planDisplayName).toBe("Max");
  });

  it("rejects non-subscription logins (API key, Bedrock, Vertex, raw oauth_token)", () => {
    expect(
      parseClaudeCliLoginStatus(
        JSON.stringify({
          loggedIn: true,
          authMethod: "api_key",
          apiKeySource: "ANTHROPIC_API_KEY",
          apiProvider: "firstParty",
        }),
      ),
    ).toEqual({ loggedIn: false, notSubscription: true });

    expect(
      parseClaudeCliLoginStatus(
        JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          apiProvider: "bedrock",
        }),
      ),
    ).toEqual({ loggedIn: false, notSubscription: true });

    expect(
      parseClaudeCliLoginStatus(
        JSON.stringify({
          loggedIn: true,
          authMethod: "oauth_token",
          apiProvider: "firstParty",
        }),
      ),
    ).toEqual({ loggedIn: false, notSubscription: true });
  });

  it("returns loggedIn: false when signed out", () => {
    expect(parseClaudeCliLoginStatus(JSON.stringify({ loggedIn: false }))).toEqual({
      loggedIn: false,
    });
  });
});

describe("parseClaudeCliPlanUsageLine", () => {
  it("parses a successful get_usage control_response", () => {
    const line = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "clawmuse-plan-usage",
        response: {
          rate_limits_available: true,
          subscription_type: "max",
          rate_limits: { five_hour: { utilization: 25 } },
        },
      },
    });
    expect(parseClaudeCliPlanUsageLine(line)).toEqual({
      usage: {
        rateLimits: { five_hour: { utilization: 25 } },
        subscriptionType: "max",
      },
    });
  });

  it("returns null usage when rate_limits_available is false", () => {
    const line = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "clawmuse-plan-usage",
        response: {
          rate_limits_available: false,
          rate_limits: null,
        },
      },
    });
    expect(parseClaudeCliPlanUsageLine(line)).toEqual({ usage: null });
  });

  it("ignores unrelated request IDs and non-JSON lines", () => {
    expect(parseClaudeCliPlanUsageLine("not json")).toBeNull();
    expect(
      parseClaudeCliPlanUsageLine(
        JSON.stringify({
          type: "control_response",
          response: { subtype: "success", request_id: "clawmuse-init", response: {} },
        }),
      ),
    ).toBeNull();
  });

  it("surfaces error control responses", () => {
    const line = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: "clawmuse-plan-usage",
        error: "Rate limited (429)",
      },
    });
    expect(parseClaudeCliPlanUsageLine(line)).toEqual({
      error: "claude get_usage failed: Rate limited (429)",
      usage: null,
    });
  });
});

describe("discover", () => {
  it("discovers a local Claude CLI subscription without touching credentials or HTTP", async () => {
    const accounts = await discover({ kind: "global" }, makeLookup());
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.label).toBe("alice@example.com");
    expect(accounts[0]?.harness).toBe("Claude");
    expect(accounts[0]?.provider).toBe("claude");
    expect(inputSchema.parse(accounts[0]?.input)).toEqual({
      route: { store: "claude-cli", binary: "/usr/local/bin/claude" },
      accountKey: accounts[0]?.key,
    });
  });

  it("skips discovery when external provider env vars are configured", async () => {
    for (const env of [
      { ANTHROPIC_BASE_URL: "https://proxy.example.com" },
      { CLAUDE_CODE_USE_BEDROCK: "1" },
      { CLAUDE_CODE_USE_VERTEX: "true" },
      { CLAUDE_CODE_USE_FOUNDRY: "yes" },
      { ANTHROPIC_API_KEY: "sk-ant-test" },
      { ANTHROPIC_AUTH_TOKEN: "tok-test" },
      { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-setup" },
    ]) {
      const accounts = await discover({ kind: "global" }, makeLookup({ env }));
      expect(accounts).toEqual([]);
    }
  });

  it("suppresses wrapper binaries and isolating flags while keeping harmless stock claude flags", async () => {
    for (const launch of [
      { command: "claude", args: ["--chrome"], env: { HOME: "/fake-home" } },
      {
        command: "C:\\Users\\alice\\.local\\bin\\claude.exe",
        args: ["--chrome", "--verbose"],
        env: { HOME: "/fake-home" },
      },
      {
        command: "/opt/claude-nightly/claude",
        args: ["--model", "sonnet", "-p", "-c"],
        env: { HOME: "/fake-home", ANTHROPIC_BASE_URL: "https://api.anthropic.com/" },
      },
    ]) {
      const accounts = await discover({ kind: "global", launch }, makeLookup());
      expect(accounts).toHaveLength(1);
    }

    for (const launch of [
      { command: "/opt/homebrew/bin/teamcodex", args: ["run", "--"], env: { HOME: "/fake-home" } },
      { command: "claude", args: ["--settings", "/tmp/alt.json"], env: { HOME: "/fake-home" } },
      { command: "claude", args: ["--setting-sources=local"], env: { HOME: "/fake-home" } },
      { command: "claude", args: ["--chrome", "--bare"], env: { HOME: "/fake-home" } },
      {
        command: "claude",
        args: [],
        env: { HOME: "/fake-home", ANTHROPIC_BASE_URL: "https://llm-proxy.example" },
      },
    ]) {
      expect(await discover({ kind: "global", launch }, makeLookup())).toEqual([]);
      expect(
        await discover(
          { kind: "session", provider: "claude", env: { HOME: "/fake-home" }, launch },
          makeLookup(),
        ),
      ).toEqual([]);
    }
  });

  it("respects session scope provider and custom CLAUDE_CONFIG_DIR", async () => {
    expect(await discover({ kind: "session", provider: "codex", env: {} }, makeLookup())).toEqual(
      [],
    );

    const accounts = await discover(
      {
        kind: "session",
        provider: "claude",
        env: { HOME: "/fake-home", CLAUDE_CONFIG_DIR: "/fake-home/.claude-work" },
      },
      makeLookup(),
    );
    expect(accounts).toHaveLength(1);
    expect((accounts[0]!.input as UsageInput).route.configDir).toBe("/fake-home/.claude-work");
  });

  it("returns empty when signed out or non-subscription", async () => {
    expect(await discover({ kind: "global" }, makeLookup({ status: { loggedIn: false } }))).toEqual(
      [],
    );
    expect(
      await discover(
        { kind: "global" },
        makeLookup({ status: { loggedIn: false, notSubscription: true } }),
      ),
    ).toEqual([]);
  });
});

describe("fetchUsage", () => {
  it("parses session, weekly, scoped limits, model_scoped, and extra_usage", async () => {
    const lookup = makeLookup({
      status: makeStatus({ planDisplayName: "Max 5x" }),
      rateLimits: {
        five_hour: { utilization: 18, resets_at: "2026-12-11T17:00:00Z" },
        seven_day: { utilization: 42, resets_at: "2026-12-14T00:00:00Z" },
        seven_day_opus: { utilization: 10, resets_at: "2026-12-14T00:00:00Z" },
        model_scoped: [
          { display_name: "Sonnet", utilization: 22, resets_at: "2026-12-14T00:00:00Z" },
        ],
        limits: [
          {
            kind: "weekly_scoped",
            percent: 15,
            resets_at: "2026-12-14T00:00:00Z",
            scope: { model: { display_name: "Opus" } },
          },
          {
            kind: "weekly_scoped",
            percent: 5,
            resets_at: "2026-12-14T00:00:00Z",
            scope: { surface: { id: "claude_code", display_name: "Claude Code" } },
          },
        ],
        extra_usage: { is_enabled: true },
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const report = await fetchUsage(account!.input as UsageInput, lookup);

    expect(report.status).toBe("available");
    if (report.status !== "available") return;
    expect(report.planLabel).toBe("Max 5x");
    expect(report.windows.map((w) => [w.id, w.usedPct])).toEqual([
      ["five_hour", 18],
      ["weekly", 42],
      ["weekly_model_opus", 15],
      ["weekly_model_sonnet", 22],
      ["weekly_surface_claude_code", 5],
    ]);
    expect(report.details).toEqual([{ id: "extra_usage", label: "Extra usage", value: "Enabled" }]);
  });

  it("prefers planDisplayName such as Ultra and falls back to subscriptionType + planTier when blank", async () => {
    const ultraLookup = makeLookup({
      status: makeStatus({
        subscriptionType: "max",
        planTier: "default_claude_max_20x",
        planDisplayName: "Ultra",
      }),
    });
    const [ultraAccount] = await discover({ kind: "global" }, ultraLookup);
    expect(await fetchUsage(ultraAccount!.input as UsageInput, ultraLookup)).toMatchObject({
      status: "available",
      planLabel: "Ultra",
    });

    const blankLookup = makeLookup({
      status: makeStatus({
        subscriptionType: "max",
        planTier: "default_claude_max_20x",
        planDisplayName: "   ",
      }),
    });
    const [blankAccount] = await discover({ kind: "global" }, blankLookup);
    expect(await fetchUsage(blankAccount!.input as UsageInput, blankLookup)).toMatchObject({
      status: "available",
      planLabel: "Max 20x",
    });
  });

  it("reports Enterprise USD extra_usage balances and monthly spend fallback window", async () => {
    const lookup = makeLookup({
      rateLimits: {
        extra_usage: {
          is_enabled: true,
          currency: "USD",
          used_credits: 2500,
          monthly_limit: 10000,
        },
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const report = await fetchUsage(account!.input as UsageInput, lookup);

    expect(report.status).toBe("available");
    if (report.status !== "available") return;
    expect(report.windows.map((w) => [w.id, w.usedPct])).toEqual([["extra_usage_monthly", 25]]);
    expect(report.balances).toEqual([
      {
        id: "extra_usage_monthly",
        label: "Extra usage",
        shortLabel: "extra",
        used: 25,
        remaining: 75,
        limit: 100,
        unit: "usd",
        tone: "ok",
      },
    ]);
  });

  it("supports limits[] session and weekly_all entries without legacy top-level keys", async () => {
    const lookup = makeLookup({
      rateLimits: {
        limits: [
          { kind: "session", percent: 27, resets_at: 1797000000 },
          { kind: "weekly_all", percent: 61, resets_at: "2026-12-15T00:00:00Z" },
        ],
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const report = await fetchUsage(account!.input as UsageInput, lookup);

    expect(report.status).toBe("available");
    if (report.status !== "available") return;
    expect(report.windows.map((w) => [w.id, w.usedPct])).toEqual([
      ["five_hour", 27],
      ["weekly", 61],
    ]);
    expect(report.windows[0]?.resetsAt).toBe(new Date(1797000000 * 1000).toISOString());
  });

  it("returns no_quota when CLI reports rate_limits_available: false", async () => {
    const lookup = makeLookup({ rateLimits: null });
    const [account] = await discover({ kind: "global" }, lookup);
    const report = await fetchUsage(account!.input as UsageInput, lookup);
    expect(report).toEqual({
      status: "unavailable",
      problem: {
        kind: "no_quota",
        detail: "This Claude login does not report plan usage limits.",
      },
    });
  });

  it("returns rejected when signed out and expired when loginExpiresAt has passed", async () => {
    let currentStatus: ClaudeCliLoginStatus | null = makeStatus();
    const now = Date.parse("2026-12-11T12:00:00Z");
    const lookup = makeLookup({
      now: () => now,
      readStatus: async () => currentStatus,
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const input = account!.input as UsageInput;

    currentStatus = { loggedIn: false };
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "unavailable",
      problem: { kind: "rejected", status: 401, refreshedBy: "claude" },
    });

    currentStatus = makeStatus({ loginExpiresAt: "2026-12-11T11:00:00.000Z" });
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "unavailable",
      problem: {
        kind: "expired",
        expiresAt: "2026-12-11T11:00:00.000Z",
        refreshedBy: "claude",
      },
    });
  });

  it("rejects mismatched account after login switch without calling get_usage", async () => {
    let currentStatus = makeStatus({ email: "old@example.com", orgId: "org-old" });
    let planCalls = 0;
    const lookup = makeLookup({
      readStatus: async () => currentStatus,
      readPlanUsage: async () => {
        planCalls += 1;
        return { rateLimits: { five_hour: { utilization: 10 } } };
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    currentStatus = makeStatus({ email: "new@example.com", orgId: "org-new" });

    await expect(fetchUsage(account!.input as UsageInput, lookup)).rejects.toThrow(
      "This Claude login now belongs to a different account. Refresh the usage list.",
    );
    expect(planCalls).toBe(0);
  });

  it("returns error with retryAt under Cindy exponential backoff (5m -> 10m -> 20m -> 30m) and resets after success", async () => {
    let now = Date.parse("2026-12-11T12:00:00Z");
    let calls = 0;
    let shouldFail = true;
    const backoff = new ClaudeUsageBackoffStore();
    const lookup = makeLookup({
      now: () => now,
      backoff,
      readPlanUsage: async () => {
        calls += 1;
        if (shouldFail) throw new Error("claude get_usage failed: Rate limited (429)");
        return { rateLimits: { five_hour: { utilization: 7 } } };
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const input = account!.input as UsageInput;

    // 1st failure -> 5m backoff with retryAt
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(now + FAILURE_BACKOFF_INITIAL_MS).toISOString(),
    });
    expect(calls).toBe(1);

    // Calling during backoff does not invoke CLI again
    now += 2 * 60_000;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(now + 3 * 60_000).toISOString(),
    });
    expect(calls).toBe(1);

    // 2nd failure after 5m -> 10m backoff
    now += 3 * 60_000;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(now + 10 * 60_000).toISOString(),
    });
    expect(calls).toBe(2);

    // 3rd failure after 10m -> 20m backoff
    now += 10 * 60_000;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(now + 20 * 60_000).toISOString(),
    });
    expect(calls).toBe(3);

    // 4th failure after 20m -> capped at 30m backoff
    now += 20 * 60_000;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(now + FAILURE_BACKOFF_MAX_MS).toISOString(),
    });
    expect(calls).toBe(4);

    // Success resets backoff back to 5m initial tier
    now += FAILURE_BACKOFF_MAX_MS;
    shouldFail = false;
    const ok = await fetchUsage(input, lookup);
    expect(ok.status).toBe("available");
    expect(calls).toBe(5);

    // Wait past manual refresh cooldown, fail again -> initial 5m backoff
    now += MANUAL_REFRESH_COOLDOWN_MS + 1_000;
    shouldFail = true;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(now + FAILURE_BACKOFF_INITIAL_MS).toISOString(),
    });
    expect(calls).toBe(6);
  });

  it("does not misclassify missing rate_limits payload as 429 and uses short transient backoff", async () => {
    expect(isRateLimitMessage("claude get_usage response has no rate_limits")).toBe(false);
    expect(isRateLimitMessage("missing rate_limits in response")).toBe(false);
    expect(isRateLimitMessage("claude get_usage timed out")).toBe(false);
    expect(isRateLimitMessage("claude get_usage failed: Rate limited (429)")).toBe(true);
    expect(isRateLimitMessage("claude get_usage failed: Rate limit exceeded")).toBe(true);
    expect(isRateLimitMessage("Too Many Requests")).toBe(true);
    expect(isRateLimitMessage("Please try again later")).toBe(true);

    let now = Date.parse("2026-12-11T12:00:00Z");
    let calls = 0;
    const backoff = new ClaudeUsageBackoffStore();
    const lookup = makeLookup({
      now: () => now,
      backoff,
      readPlanUsage: async () => {
        calls += 1;
        throw new Error("claude get_usage response has no rate_limits");
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const input = account!.input as UsageInput;

    // 1st transient failure -> 30s backoff (not 5m rate-limit backoff)
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Claude usage temporarily unavailable.",
      retryAt: new Date(now + TRANSIENT_ERROR_BACKOFF_INITIAL_MS).toISOString(),
    });
    expect(calls).toBe(1);

    // 2nd transient failure -> 60s backoff
    now += TRANSIENT_ERROR_BACKOFF_INITIAL_MS;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Claude usage temporarily unavailable.",
      retryAt: new Date(now + TRANSIENT_ERROR_BACKOFF_INITIAL_MS * 2).toISOString(),
    });
    expect(calls).toBe(2);

    // 3rd transient failure -> capped at 2m backoff
    now += TRANSIENT_ERROR_BACKOFF_INITIAL_MS * 2;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Claude usage temporarily unavailable.",
      retryAt: new Date(now + TRANSIENT_ERROR_BACKOFF_MAX_MS).toISOString(),
    });
    expect(calls).toBe(3);

    // 4th transient failure -> remains capped at 2m
    now += TRANSIENT_ERROR_BACKOFF_MAX_MS;
    expect(await fetchUsage(input, lookup)).toEqual({
      status: "error",
      error: "Claude usage temporarily unavailable.",
      retryAt: new Date(now + TRANSIENT_ERROR_BACKOFF_MAX_MS).toISOString(),
    });
    expect(calls).toBe(4);
  });

  it("coalesces rapid refreshes within the 15s manual cooldown window", async () => {
    let now = Date.parse("2026-12-11T12:00:00Z");
    let calls = 0;
    const lookup = makeLookup({
      now: () => now,
      readPlanUsage: async () => {
        calls += 1;
        return { rateLimits: { five_hour: { utilization: calls * 10 } } };
      },
    });
    const [account] = await discover({ kind: "global" }, lookup);
    const input = account!.input as UsageInput;

    const first = await fetchUsage(input, lookup);
    now += 5_000;
    const second = await fetchUsage(input, lookup);
    expect(calls).toBe(1);
    expect(second).toEqual(first);

    now += MANUAL_REFRESH_COOLDOWN_MS;
    const third = await fetchUsage(input, lookup);
    expect(calls).toBe(2);
    expect(third.status === "available" ? third.windows[0]?.usedPct : null).toBe(20);
  });
});

describe("readClaudeCliPlanUsage subprocess protocol", () => {
  it("sends initialize + get_usage control requests, parses response, and coalesces concurrent callers", async () => {
    const dir = createTempDir("claude-cli-mock-");
    const scriptPath = join(dir, "mock-claude.mjs");
    writeFileSync(
      scriptPath,
      [
        "import readline from 'node:readline';",
        "const rl = readline.createInterface({ input: process.stdin });",
        "let sawInit = false;",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {",
        "    sawInit = true;",
        "    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');",
        "  }",
        "  if (msg.type === 'control_request' && msg.request?.subtype === 'get_usage') {",
        "    if (!sawInit || msg.request.skip_behaviors !== true) process.exit(2);",
        "    setTimeout(() => {",
        "      process.stdout.write(JSON.stringify({",
        "        type: 'control_response',",
        "        response: {",
        "          subtype: 'success',",
        "          request_id: msg.request_id,",
        "          response: {",
        "            subscription_type: 'pro',",
        "            rate_limits_available: true,",
        "            rate_limits: { five_hour: { utilization: 33, resets_at: '2026-12-11T19:00:00Z' } }",
        "          }",
        "        }",
        "      }) + '\\n');",
        "    }, 30);",
        "  }",
        "});",
        "rl.on('close', () => process.exit(0));",
      ].join("\n"),
    );

    const wrapperPath =
      process.platform === "win32" ? join(dir, "claude.cmd") : join(dir, "claude");
    if (process.platform === "win32") {
      writeFileSync(wrapperPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
    } else {
      writeFileSync(wrapperPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`);
      chmodSync(wrapperPath, 0o755);
    }

    const [a, b] = await Promise.all([
      readClaudeCliPlanUsage({ binary: wrapperPath, env: process.env, configDir: dir }),
      readClaudeCliPlanUsage({ binary: wrapperPath, env: process.env, configDir: dir }),
    ]);

    expect(a).toEqual({
      subscriptionType: "pro",
      rateLimits: { five_hour: { utilization: 33, resets_at: "2026-12-11T19:00:00Z" } },
    });
    expect(b).toEqual(a);
  });

  it("normalizes default ~/.claude config dir to empty slot key", () => {
    expect(normalizeConfigDirKey(undefined, "/home/alice", "linux")).toBe("");
    expect(normalizeConfigDirKey("/home/alice/.claude", "/home/alice", "linux")).toBe("");
    expect(normalizeConfigDirKey("/home/alice/.claude-work", "/home/alice", "linux")).toBe(
      "/home/alice/.claude-work",
    );
  });
});
