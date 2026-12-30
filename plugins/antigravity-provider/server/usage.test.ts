import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseLoginStatusEmail, readQuotaLimit, Usage } from "./usage.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

it("scopes timed stops to the model pool and ignores quotes, billing errors and unknown models", () => {
  const notice = "⚠ Individual quota reached. Resets in 1d4h2m10s.";
  const now = Date.parse("2026-12-23T03:00:00Z");
  expect(readQuotaLimit(notice, "claude-opus-5", now)).toMatchObject({
    windowIds: ["3p-5h", "3p-weekly"],
    resetsAt: "2026-12-24T07:02:10.000Z",
  });
  expect(readQuotaLimit(notice, "orchestrator-carbon", now)?.id).toBe("gemini-limit");
  expect(readQuotaLimit(notice, "unknown", now)).toBeNull();
  expect(readQuotaLimit("Example: " + notice, "gemini-4-carbon", now)).toBeNull();
  expect(
    readQuotaLimit("HTTP 429: insufficient prepaid balance", "gemini-4-carbon", now),
  ).toBeNull();
});

it("discovers the resolved account and maps the CLI's quota buckets", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(
    cli,
    `
    const args = process.argv.slice(2);
    if (JSON.stringify(args) === JSON.stringify(['login', '--status'])) {
      const email = process.env.HOME?.endsWith('-other') ? 'other@gmail.com' : 'alice@gmail.com';
      console.log('Signed in as ' + email + ' (Google OAuth).');
      process.exit(0);
    }
    if (JSON.stringify(args) !== JSON.stringify(['usage', '--json'])) process.exit(2);
    console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.25, reset_time: '2026-11-19T14:25:08Z' },
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.7 },
        { id: 'disabled', name: 'Weekly', window: 'weekly', disabled: true, remaining_fraction: 1 }
      ] }
    ] } } }));
  `,
  );
  const usage = new Usage();
  const launch = {
    command: process.execPath,
    args: [cli, "acp", "--disable-telemetry"],
    env: { HOME: directory },
  };
  const source = usage.registration();
  const accounts = await source.discover({ kind: "global", launch });
  expect(accounts).toHaveLength(1);
  expect(accounts[0]?.label).toBe("alice@gmail.com");
  expect(
    await source.discover({
      kind: "session",
      provider: "antigravity",
      env: { HOME: directory },
      launch,
    }),
  ).toEqual(accounts);
  expect(
    await source.discover({
      kind: "session",
      provider: "antigravity",
      env: { HOME: `${directory}-other` },
    }),
  ).toEqual([]);
  expect(
    await source.discover({ kind: "session", provider: "codex", env: { HOME: directory } }),
  ).toEqual([]);
  const otherLaunch = { ...launch, env: { HOME: `${directory}-other` } };
  const other = await source.discover({
    kind: "session",
    provider: "antigravity",
    env: otherLaunch.env,
    launch: otherLaunch,
  });
  expect(other[0]?.label).toBe("other@gmail.com");
  expect(other[0]?.key).not.toBe(accounts[0]?.key);
  expect(other[0]?.input).not.toEqual(accounts[0]?.input);
  expect(await source.fetch(accounts[0]!.input)).toMatchObject({
    status: "available",
    windows: [
      {
        id: "gemini-5h",
        label: "Gemini · 5h",
        shortLabel: "5h",
        durationSeconds: 18_000,
        usedPct: 75,
        remainingPct: 25,
        resetsAt: "2026-11-19T14:25:08Z",
      },
      { id: "gemini-weekly", shortLabel: "wk", usedPct: expect.closeTo(30), summary: true },
      {
        id: "disabled",
        label: "Gemini · Weekly · Disabled",
        shortLabel: "wk",
        usedPct: null,
        remainingPct: null,
      },
    ],
  });
});

it("uses compact group and period shorthands when multiple groups are reported", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(
    cli,
    `
    console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9 },
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.8 }
      ] },
      { name: 'Claude and GPT models', buckets: [
        { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1 }
      ] }
    ] } } }));
  `,
  );
  const launch = { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } };
  const source = new Usage().registration();
  const [account] = await source.discover({ kind: "global", launch });
  expect(await source.fetch(account!.input)).toMatchObject({
    status: "available",
    windows: [
      { id: "gemini-5h", label: "Gemini · 5h", shortLabel: "Gemini 5h" },
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        shortLabel: "Gemini wk",
        durationSeconds: 604_800,
      },
      { id: "3p-weekly", label: "Claude/GPT · Weekly", shortLabel: "Claude/GPT wk" },
    ],
  });
});

it("surfaces CLI errors instead of reporting a successful quota", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(
    cli,
    `console.log(JSON.stringify({ status: 'ERROR', error: 'Authentication required' }));`,
  );
  const usage = new Usage();
  const launch = { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } };
  const source = usage.registration();
  const [account] = await source.discover({ kind: "global", launch });
  await expect(source.fetch(account!.input)).rejects.toThrow("Authentication required");
});

const commandFailure =
  "Antigravity usage command failed or timed out. Check that agy is signed in.";
const eligibilityError =
  "Eligibility check failed: your account is not eligible for Antigravity in your location";
const printError = `console.log(JSON.stringify({ status: 'ERROR', error: '${eligibilityError}' }))`;

it.each([
  ["eligibility error", printError, eligibilityError],
  ["stderr only", "process.stderr.write('authentication token=private')", commandFailure],
  ["invalid JSON", "console.log('invalid')", commandFailure],
  [
    "success JSON",
    "console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }))",
    commandFailure,
  ],
  [
    "timeout after an error",
    `${printError}; process.on('SIGTERM', () => process.exit(1)); setInterval(() => {}, 1000)`,
    commandFailure,
  ],
])("reports a failed CLI with %s", async (_, script, expected) => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(cli, `${script}; process.exitCode = 1;`);
  const launch = { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } };
  const source = new Usage({ commandTimeoutMs: 1500 }).registration();
  const [account] = await source.discover({ kind: "global", launch });
  if (!account) throw new Error("Expected a discovered account");
  await expect(source.fetch(account.input)).rejects.toMatchObject({ message: expected });
});

it("is fetched only when the user refreshes, because each fetch refreshes quota on Google's backend", () => {
  expect(new Usage().registration().refresh).toBe("manual");
});

it("maps agy's real /usage output and hides the reset time of an untouched window", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  // Captured from agy 1.5.21 `agy -p /usage --output-format json`, descriptions trimmed.
  await writeFile(
    cli,
    `console.log(JSON.stringify({"conversation_id":"","status":"SUCCESS","response":"","duration_seconds":0,"num_turns":0,
      "command":{"name":"usage","data":{"description":"","groups":[
        {"name":"Gemini Models","buckets":[
          {"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.9323641657829285,"reset_time":"2026-12-08T06:03:55Z"},
          {"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.7691792845726013,"reset_time":"2026-12-01T11:03:55Z"}]},
        {"name":"Claude and GPT models","buckets":[
          {"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},
          {"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}));`,
  );
  const launch = { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } };
  const source = new Usage().registration();
  const [account] = await source.discover({ kind: "global", launch });
  expect(await source.fetch(account!.input)).toMatchObject({
    status: "available",
    windows: [
      { id: "gemini-5h", label: "Gemini · 5h", resetsAt: "2026-12-01T11:03:55Z" },
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        usedPct: expect.closeTo(6.76, 2),
        resetsAt: "2026-12-08T06:03:55Z",
      },
      { id: "3p-5h", label: "Claude/GPT · 5h", usedPct: 0, resetsAt: null },
      { id: "3p-weekly", label: "Claude/GPT · Weekly", usedPct: 0, resetsAt: null },
    ],
  });
});

it("reports API key sign-in as having no subscription quota", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(
    cli,
    `
    if (process.argv[2] === 'login') {
      process.stderr.write("Error: not signed in; run 'agy login' to sign in\\n");
      process.exit(1);
    }
    console.log(JSON.stringify({ status: 'ERROR', error: '/usage is not supported when authenticated with GEMINI_API_KEY' }));
    `,
  );
  const launch = { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } };
  const source = new Usage().registration();
  const [account] = await source.discover({ kind: "global", launch });
  expect(account?.label).toBeUndefined();
  expect(await source.fetch(account!.input)).toEqual({
    status: "unavailable",
    problem: {
      kind: "no_quota",
      detail:
        "Antigravity reports quota only for Google sign-in. API key billing has no subscription quota.",
    },
  });
});

it("deduplicates launches signed in to the same Google account and updates after account switch", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const stateFile = path.join(directory, "email.txt");
  const cli = path.join(directory, "cli.cjs");
  await writeFile(stateFile, "Alice@gmail.com");
  await writeFile(
    cli,
    `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args[0] === 'login' && args[1] === '--status') {
      const email = fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8').trim();
      console.log('Signed in as ' + email + ' (Google OAuth).');
      process.exit(0);
    }
    console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9 }
      ] }
    ] } } }));
    `,
  );
  let now = 1_000;
  const source = new Usage({ now: () => now, statusCacheTtlMs: 10_000 }).registration();
  const launchA = {
    command: process.execPath,
    args: [cli, "acp"],
    env: { HOME: `${directory}-a` },
  };
  const launchB = {
    command: process.execPath,
    args: [cli, "acp"],
    env: { HOME: `${directory}-b` },
  };

  const [firstA] = await source.discover({ kind: "global", launch: launchA });
  await writeFile(stateFile, "alice@gmail.com");
  const [firstB] = await source.discover({ kind: "global", launch: launchB });
  expect(firstA?.label).toBe("Alice@gmail.com");
  expect(firstB?.label).toBe("alice@gmail.com");
  expect(firstA?.key).toBe(firstB?.key);

  // Switching account and refreshing invalidates the cached email on the next discovery.
  await writeFile(stateFile, "bob@gmail.com");
  await source.fetch(firstA!.input);
  const [switched] = await source.discover({ kind: "global", launch: launchA });
  expect(switched?.label).toBe("bob@gmail.com");
  expect(switched?.key).not.toBe(firstA?.key);

  // Cache also refreshes once TTL elapses.
  await writeFile(stateFile, "carol@gmail.com");
  now += 10_001;
  const [afterTtl] = await source.discover({ kind: "global", launch: launchA });
  expect(afterTtl?.label).toBe("carol@gmail.com");
  expect(afterTtl?.key).not.toBe(switched?.key);
});

it("parses email addresses from agy login --status output", () => {
  expect(parseLoginStatusEmail("Signed in as endtonet@gmail.com (Google OAuth).\n")).toBe(
    "endtonet@gmail.com",
  );
  expect(parseLoginStatusEmail("Signed in as user+work@company.co.")).toBe("user+work@company.co");
  expect(parseLoginStatusEmail("Error: not signed in; run 'agy login' to sign in")).toBeUndefined();
  expect(parseLoginStatusEmail("")).toBeUndefined();
});

async function fetchUsage(payload: unknown) {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-usage-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(cli, `console.log(JSON.stringify(${JSON.stringify(payload)}));`);
  const launch = { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } };
  const source = new Usage().registration();
  const [account] = await source.discover({ kind: "global", launch });
  if (!account) throw new Error("Expected a discovered account");
  return source.fetch(account.input);
}

it("reports per-model usage when agy omits window names", async () => {
  const result = await fetchUsage({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "All Models",
            buckets: [
              {
                id: "gemini-4-carbon-medium",
                name: "Gemini 4 Carbon (Medium)",
                remaining_fraction: 1,
                reset_time: "1970-01-01T00:00:00Z",
              },
              {
                id: "gemini-4-carbon-high",
                name: "Gemini 4 Carbon (High)",
                remaining_fraction: 1,
                reset_time: "1970-01-01T00:00:00Z",
              },
            ],
          },
        ],
      },
    },
  });
  expect(result).toMatchObject({
    status: "available",
    windows: [
      {
        id: "gemini-4-carbon-medium",
        label: "All · Gemini 4 Carbon (Medium)",
        usedPct: 0,
        remainingPct: 100,
        resetsAt: null,
      },
      {
        id: "gemini-4-carbon-high",
        label: "All · Gemini 4 Carbon (High)",
        usedPct: 0,
        remainingPct: 100,
        resetsAt: null,
      },
    ],
  });
  if (result.status !== "available") throw new Error("Expected model usage");
  for (const window of result.windows) {
    expect(window).not.toHaveProperty("durationSeconds");
    expect(window).not.toHaveProperty("summary");
    expect(window).not.toHaveProperty("shortLabel");
  }
});

it("orders windows shortest-first (5h, weekly, monthly, untimed) and preserves ties", async () => {
  const result = await fetchUsage({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "untimed-b", name: "Untimed B", remaining_fraction: 0.9 },
              { id: "monthly", name: "Monthly", window: "monthly", remaining_fraction: 0.8 },
              { id: "weekly-b", name: "Weekly B", window: "weekly", remaining_fraction: 0.7 },
              { id: "untimed-a", name: "Untimed A", remaining_fraction: 0.6 },
              { id: "five-hour", name: "5h", window: "5h", remaining_fraction: 0.5 },
              {
                id: "weekly-a",
                name: "Weekly A",
                window: "weekly",
                disabled: true,
                remaining_fraction: 1,
              },
            ],
          },
        ],
      },
    },
  });
  expect(result.status).toBe("available");
  if (result.status !== "available") throw new Error("Expected available usage");
  expect(result.windows.map((w) => w.id)).toEqual([
    "five-hour",
    "weekly-b",
    "weekly-a",
    "monthly",
    "untimed-b",
    "untimed-a",
  ]);
  expect(result.windows.map((w) => w.durationSeconds)).toEqual([
    18_000,
    604_800,
    604_800,
    undefined,
    undefined,
    undefined,
  ]);
  expect(result.windows.map((w) => w.summary)).toEqual([
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});

it("disables agy background auto-updates during usage checks unless explicitly overridden", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-auto-update-"));
  directories.push(directory);
  const cli = path.join(directory, "cli.cjs");
  await writeFile(
    cli,
    `
    const args = process.argv.slice(2);
    if (args[0] === 'login') {
      console.log('Signed in as auto@gmail.com');
      process.exit(0);
    }
    console.log(JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [{
            name: String(process.env.AGY_CLI_DISABLE_AUTO_UPDATE),
            buckets: [{ id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.5 }],
          }],
        },
      },
    }));
  `,
  );
  const source = new Usage().registration();
  const [defaultAccount] = await source.discover({
    kind: "global",
    launch: { command: process.execPath, args: [cli, "acp"], env: { HOME: directory } },
  });
  expect(await source.fetch(defaultAccount!.input)).toMatchObject({
    status: "available",
    windows: [{ label: "true · Weekly" }],
  });

  const [overriddenAccount] = await source.discover({
    kind: "global",
    launch: {
      command: process.execPath,
      args: [cli, "acp"],
      env: { HOME: `${directory}-override`, AGY_CLI_DISABLE_AUTO_UPDATE: "false" },
    },
  });
  expect(await source.fetch(overriddenAccount!.input)).toMatchObject({
    status: "available",
    windows: [{ label: "false · Weekly" }],
  });
});
