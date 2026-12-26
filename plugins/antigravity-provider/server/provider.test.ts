import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROVIDER_CAPABILITIES,
  ProviderEventSchema,
  type ProviderConnection,
  type ProviderContent,
  type ProviderEvent,
  type ProviderInput,
  type ProviderLaunch,
  type ProviderPersistence,
} from "@getpaseo/plugin/server/provider";
import contribute from "../index.server.js";
import { signalPlan } from "./internal/signals.js";
import { antigravityLoadReplayEndsAtResponse, createAntigravityProvider } from "./provider.js";
import { CredentialMonitor, readCredentialFile } from "./internal/credentials.js";
import { MAX_SUBAGENT_DEPTH, SubagentManager } from "./internal/subagents.js";
import { mapAcpToolCall, mapAcpToolCallTimeline } from "./internal/timeline.js";

const temporary: string[] = [];
const connections: ProviderConnection[] = [];
const fake = fileURLToPath(new URL("../test/agy.mjs", import.meta.url));
const credentials = new CredentialMonitor({ read: readCredentialFile, intervalMs: 20 });
const provider = createAntigravityProvider(undefined, credentials);

it("reviews a closed conversation from its transcript without starting the driver", async () => {
  const h = await harness();
  const conversationId = "155a02b6-e019-462f-b0a2-b15f275ff1c9";
  const logs = path.join(h.dataDir, "brain", conversationId, ".system_generated", "logs");
  await mkdir(logs, { recursive: true });
  const rows = [
    {
      type: "USER_INPUT",
      source: "USER_EXPLICIT",
      content: "<USER_REQUEST>Fix build</USER_REQUEST>",
    },
    { type: "PLANNER_RESPONSE", source: "MODEL", content: "Will look into it" },
    { type: "GENERIC", source: "MODEL", content: "Done" },
    { type: "PLANNER_RESPONSE", source: "MODEL", content: "Fixed the failing build" },
  ].map((row, step_index) =>
    JSON.stringify({
      ...row,
      step_index: step_index * 2,
      created_at: "2026-11-30T10:27:14Z",
      status: "DONE",
    }),
  );
  await writeFile(path.join(logs, "transcript.jsonl"), [rows[0], ...rows].join("\n"));
  const input = {
    type: "session.open",
    requestId: "read",
    sessionId: "reader",
    history: "replay",
    config: { cwd: h.cwd, env: {}, mcpServers: {}, settings: {}, persist: false },
    persistence: { version: 1, data: { conversationId } },
    activity: { lastUserMessageAt: "2026-11-30T10:27:14.144Z" },
  } as const;
  await h.request(input);
  expect(
    h.events.filter((event) => event.type === "timeline.item").map((event) => event.item),
  ).toEqual([
    { type: "user_message", id: "user-0", text: "Fix build" },
    { type: "assistant_message", id: "reply-6", text: "Fixed the failing build" },
  ]);
  await h.request({ type: "session.close", sessionId: "reader", requestId: "close" });
  await h.request({
    ...input,
    requestId: "boundary",
    activity: { lastUserMessageAt: "2026-11-30T10:27:15.000Z" },
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "request.failed",
      requestId: "boundary",
      error: expect.objectContaining({ code: "ACTIVITY_USER_TIME_BOUNDARY" }),
    }),
  );
  await h.request({
    ...input,
    requestId: "stale",
    activity: { lastUserMessageAt: "2026-12-01T00:00:00Z" },
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({ type: "request.failed", requestId: "stale" }),
  );
  const fullPath = path.join(logs, "transcript_full.jsonl");
  const shortened = rows.join("\n").replace(" the failing ", "\\n<truncated 13 bytes>\\n");
  await writeFile(path.join(logs, "transcript.jsonl"), shortened);
  await h.request({ ...input, requestId: "missing-full" });
  expect(h.events).toContainEqual(
    expect.objectContaining({ type: "request.failed", requestId: "missing-full" }),
  );
  await writeFile(fullPath, rows.slice(0, -1).join("\n"));
  await h.request({ ...input, requestId: "stale-full" });
  expect(h.events).toContainEqual(
    expect.objectContaining({ type: "request.failed", requestId: "stale-full" }),
  );
  await writeFile(fullPath, rows.join("\n"));
  await h.request({ ...input, sessionId: "restored", requestId: "complete-full" });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      sessionId: "restored",
      item: { type: "assistant_message", id: "reply-6", text: "Fixed the failing build" },
    }),
  );
  for (const [requestId, lines] of [
    ["truncated", [...rows, '{"step_index":']],
    ["reordered", [...rows, rows[1]]],
    ["conflicting-duplicate", [rows[0]!.replace("Fix build", "Other task"), ...rows]],
    ["missing-start", rows.slice(1)],
  ] as const) {
    await writeFile(path.join(logs, "transcript.jsonl"), lines.join("\n"));
    await h.request({ ...input, requestId });
    expect(h.events).toContainEqual(expect.objectContaining({ type: "request.failed", requestId }));
  }
  await expect(stat(path.join(h.cwd, "argv.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("registers the ACP provider and a manual account usage source", () => {
  const registrations: string[] = [];
  const usageSources: Array<{ id: string; refresh?: string }> = [];
  const server = {
    registerProvider: ({ id }: { id: string }) => {
      registrations.push(id);
    },
    registerUsageSource: (source: { id: string; refresh?: string }) => {
      usageSources.push(source);
    },
  };
  contribute(server);
  expect(registrations).toEqual(["antigravity"]);
  expect(usageSources).toMatchObject([{ id: "antigravity", refresh: "manual" }]);
});

it("publishes a monochrome, theme-aware provider icon", async () => {
  const icon = await readFile(new URL("../icon.svg", import.meta.url), "utf8");
  expect(icon).toContain('viewBox="0 0 24 24"');
  expect(icon).toContain('fill="currentColor"');
  expect(icon).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(|hsla?\(|url\(/i);
  expect(icon).not.toMatch(/<(?:style|mask|defs|linearGradient|radialGradient)\b|\bid=/i);
  expect([...icon.matchAll(/\b(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1])).toEqual([
    "currentColor",
  ]);
});

afterEach(async () => {
  await Promise.all(connections.splice(0).map((connection) => connection.close()));
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function harness(env: Record<string, string> = {}) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "antigravity-test-"));
  temporary.push(cwd);
  const log = path.join(cwd, "argv.ndjson");
  const dataDir = path.join(cwd, "agy-data");
  await mkdir(dataDir);
  const credentialPath = path.join(dataDir, "antigravity-oauth-token");
  await writeFile(
    credentialPath,
    JSON.stringify({
      auth_method: "consumer",
      id_token_email: "first@example.com",
      token: { refresh_token: "first-fixture" },
    }),
  );
  const launch: ProviderLaunch = {
    command: process.execPath,
    args: [fake, "--launch-prefix"],
    env: { AGY_TEST_LOG: log, ANTIGRAVITY_EXECUTABLE_DATA_DIR: dataDir, ...env },
  };
  const connection = await provider.connect({
    versions: [1],
    capabilities: PROVIDER_CAPABILITIES,
    launch,
  });
  connections.push(connection);
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => {
    ProviderEventSchema.parse(event);
    events.push(event);
  });
  async function wait(predicate: (event: ProviderEvent) => boolean) {
    await expect.poll(() => events.some(predicate), { timeout: 5000, interval: 10 }).toBe(true);
    const event = events.find(predicate);
    if (!event) throw new Error("Expected event missing");
    return event;
  }
  async function request(input: ProviderInput) {
    await connection.send(input);
    if ("requestId" in input)
      await wait(
        (event) =>
          "requestId" in event &&
          event.requestId === input.requestId &&
          (event.type === "request.completed" ||
            event.type === "request.failed" ||
            event.type === "session.ready" ||
            event.type === "catalog"),
      );
  }
  async function open(
    restored?: ProviderPersistence,
    sessionId = "s",
    mode?: string,
    history: "replay" | "skip" = "replay",
  ) {
    await request({
      type: "session.open",
      requestId: `open-${events.length}`,
      sessionId,
      persistence: restored,
      history,
      config: {
        cwd,
        env: { AGY_SESSION_VALUE: "session-overlay" },
        settings: {},
        mcpServers: {
          "test-mcp": {
            type: "stdio",
            command: "node",
            args: ["mcp.js"],
          },
        },
        persist: true,
        systemPrompt: "SYSTEM PREFIX",
        ...(mode ? { mode } : {}),
      },
    });
  }
  async function message(content: ProviderContent[], sessionId = "s") {
    const clientMessageId = `prompt-${events.length}`;
    await connection.send({
      type: "session.prompt",
      sessionId,
      prompt: {
        clientMessageId,
        delivery: "auto",
        input: { type: "message", content },
      },
    });
    await wait(
      (event) =>
        event.type === "session.prompt_result" && event.clientMessageId === clientMessageId,
    );
    return clientMessageId;
  }
  function prompt(text: string) {
    return message([{ type: "text", text }]);
  }
  async function steer(text: string, clientMessageId = `steer-${events.length}`, sessionId = "s") {
    await connection.send({
      type: "session.prompt",
      sessionId,
      prompt: {
        clientMessageId,
        delivery: "steer",
        input: { type: "message", content: [{ type: "text", text }] },
      },
    });
    return wait(
      (event) =>
        event.type === "session.prompt_result" && event.clientMessageId === clientMessageId,
    );
  }
  async function completed(clientMessageId: string) {
    const result = events.find(
      (event) =>
        event.type === "session.prompt_result" && event.clientMessageId === clientMessageId,
    );
    if (!result || result.type !== "session.prompt_result" || result.result.type !== "turn")
      throw new Error("Prompt was not admitted");
    const turnId = result.result.turnId;
    return wait(
      (event) =>
        event.type === "session.turn" && event.turnId === turnId && event.state !== "started",
    );
  }
  async function records() {
    return (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }
  function persistence() {
    const opened = events.find((event) => event.type === "session.opened");
    if (!opened || opened.type !== "session.opened" || !opened.persistence)
      throw new Error("Missing persistence");
    return opened.persistence;
  }
  async function acpLaunches() {
    return (await records()).filter((entry) => entry.args?.includes("acp"));
  }
  async function modelChanges() {
    return (await records())
      .filter((entry) => entry.rpc?.method === "session/set_model")
      .map((entry) => entry.rpc.params as { sessionId: string; modelId: string });
  }
  async function selectedPermissionOptions() {
    return (await records())
      .filter((entry) => entry.rpc?.result?.outcome?.outcome === "selected")
      .map((entry) => entry.rpc.result.outcome.optionId as string);
  }
  async function hasRpcMethod(method: string) {
    return (await records()).some((entry) => entry.rpc?.method === method);
  }
  async function allowPermission(name?: string, sessionId = "s") {
    const perm = (await wait(
      (event) =>
        event.type === "session.permission" && (name === undefined || event.request.name === name),
    )) as Extract<ProviderEvent, { type: "session.permission" }>;
    await connection.send({
      type: "session.permission",
      sessionId,
      permissionId: perm.request.id,
      response: { behavior: "allow" },
    });
    return perm.request;
  }
  async function canceledTurn(sessionId = "s") {
    return wait(
      (event) =>
        event.type === "session.turn" &&
        event.sessionId === sessionId &&
        event.state === "canceled",
    );
  }
  async function failedRequest(requestId: string) {
    return wait((event) => event.type === "request.failed" && event.requestId === requestId);
  }
  async function failedPrompt(clientMessageId: string) {
    return wait(
      (event) =>
        event.type === "session.prompt_result" && event.clientMessageId === clientMessageId,
    );
  }
  function turnMaxTokenSnapshots(clientMessageId: string): Array<number | undefined> {
    const admitted = events.find(
      (event): event is Extract<ProviderEvent, { type: "session.prompt_result" }> =>
        event.type === "session.prompt_result" && event.clientMessageId === clientMessageId,
    );
    if (!admitted || admitted.result.type !== "turn") {
      throw new Error(`Expected admitted turn for ${clientMessageId}`);
    }
    return events
      .filter(
        (event): event is Extract<ProviderEvent, { type: "session.usage" }> =>
          event.type === "session.usage" && event.turnId === admitted.result.turnId,
      )
      .map((event) => event.usage.contextWindowMaxTokens);
  }
  function latestMode(sessionId = "s"): string | undefined {
    return events.findLast(
      (event): event is Extract<ProviderEvent, { type: "session.config" }> =>
        event.type === "session.config" && event.sessionId === sessionId,
    )?.config.mode;
  }
  return {
    credentialPath,
    connection,
    events,
    launch,
    cwd,
    dataDir,
    wait,
    request,
    open,
    prompt,
    steer,
    message,
    completed,
    records,
    persistence,
    acpLaunches,
    modelChanges,
    selectedPermissionOptions,
    hasRpcMethod,
    allowPermission,
    canceledTurn,
    failedRequest,
    failedPrompt,
    turnMaxTokenSnapshots,
    latestMode,
  };
}

it("reports a live quota notice split across ACP chunks even when agy ends normally", async () => {
  const h = await harness();
  await h.open();
  const before = Date.now();
  await h.completed(await h.prompt("LIVE_QUOTA_NOTICE"));
  const limits = h.events.flatMap((event) =>
    event.type === "session.usage" && event.quotaLimit ? [event.quotaLimit] : [],
  );
  expect(limits).toEqual([
    {
      id: "gemini-limit",
      label: "Gemini",
      windowIds: ["gemini-5h", "gemini-weekly"],
      resetsAt: expect.any(String),
    },
  ]);
  const reportedAt = Date.parse(limits[0]!.resetsAt) - (49 * 60 + 46) * 1000;
  expect(reportedAt).toBeGreaterThanOrEqual(before);
  expect(reportedAt).toBeLessThanOrEqual(Date.now());
});

function isProcessDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

it("retires an idle old-account process before its refresh can overwrite a switched login, then loads the same conversation", async () => {
  const h = await harness({ AGY_TEST_REFRESH_DELAY_MS: "4000" });
  await h.open();
  const saved = h.persistence();
  const [initial] = await h.acpLaunches();
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      auth_method: "consumer",
      id_token_email: "second@example.com",
      token: { refresh_token: "second-fixture" },
    }),
  );
  await expect.poll(() => isProcessDead(initial.pid), { timeout: 2000, interval: 10 }).toBe(true);
  if (process.platform !== "win32") {
    expect((await h.records()).some((r) => r.signal === "SIGTERM")).toBe(true);
  }
  const next = await h.prompt("HELLO");
  expect(await h.completed(next)).toMatchObject({ state: "completed" });
  expect((await h.acpLaunches()).map((r) => r.credentialEmail)).toEqual([
    "first@example.com",
    "second@example.com",
  ]);
  expect(
    (await h.records())
      .filter((r) => r.rpc?.method === "session/resume")
      .map((r) => r.rpc.params.sessionId),
  ).toEqual([saved.data.conversationId]);
  expect((await h.records()).some((r) => r.credentialRefresh)).toBe(false);
  expect(() => process.kill(initial.pid, 0)).toThrow();
  expect(JSON.parse(await readFile(h.credentialPath, "utf8")).id_token_email).toBe(
    "second@example.com",
  );
});

it("stops all idle sessions sharing a login and restores each with the new account", async () => {
  const h = await harness();
  await h.open();
  await h.open(undefined, "s2");
  const initialLaunches = await h.acpLaunches();
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      id_token_email: "second@example.com",
      token: { refresh_token: "second-fixture" },
    }),
  );
  await expect
    .poll(() => initialLaunches.every((launch) => isProcessDead(launch.pid)), {
      timeout: 2000,
    })
    .toBe(true);
  if (process.platform !== "win32") {
    expect((await h.records()).filter((r) => r.signal === "SIGTERM")).toHaveLength(2);
  }
  expect(await h.completed(await h.prompt("HELLO"))).toMatchObject({ state: "completed" });
  expect(await h.completed(await h.message([{ type: "text", text: "HELLO" }], "s2"))).toMatchObject(
    { state: "completed" },
  );
  expect((await h.acpLaunches()).map((r) => r.credentialEmail)).toEqual([
    "first@example.com",
    "first@example.com",
    "second@example.com",
    "second@example.com",
  ]);
});

it("ends an active old-account turn with an actionable error and accepts the next prompt", async () => {
  const h = await harness();
  await h.open();
  await h.prompt("HANG");
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      id_token_email: "second@example.com",
      token: { refresh_token: "second-fixture" },
    }),
  );
  await h.wait(
    (e) => e.type === "session.turn" && e.state === "failed" && e.error?.code === "ACCOUNT_CHANGED",
  );
  expect(await h.completed(await h.prompt("HELLO"))).toMatchObject({ state: "completed" });
  expect(await h.acpLaunches()).toHaveLength(2);
});

it("retires on logout without relaunching a login flow, then resumes after sign-in", async () => {
  const h = await harness();
  await h.open();
  const [initial] = await h.acpLaunches();
  await rm(h.credentialPath);
  await expect.poll(() => isProcessDead(initial.pid), { timeout: 2000 }).toBe(true);
  const rejected = await h.failedPrompt(await h.prompt("HELLO"));
  expect(rejected).toMatchObject({ result: { type: "failed", error: { code: "AUTH_REQUIRED" } } });
  expect(await h.acpLaunches()).toHaveLength(1);
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      id_token_email: "second@example.com",
      token: { refresh_token: "second-fixture" },
    }),
  );
  expect(await h.completed(await h.prompt("HELLO"))).toMatchObject({ state: "completed" });
});

it("keeps the runtime through ordinary token renewal and a temporarily unreadable store", async () => {
  const h = await harness();
  await h.open();
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      id_token_email: "first@example.com",
      token: {
        access_token: "renewed-fixture",
        refresh_token: "rotated-fixture",
        expiry: "2099-01-01T00:00:00Z",
      },
    }),
  );
  expect(await h.completed(await h.prompt("HELLO"))).toMatchObject({ state: "completed" });
  await writeFile(h.credentialPath, "{incomplete write");
  expect(await h.completed(await h.prompt("HELLO"))).toMatchObject({ state: "completed" });
  expect(await h.acpLaunches()).toHaveLength(1);
  expect((await h.records()).some((r) => r.signal === "SIGTERM")).toBe(false);
});

it("does not acknowledge close until a retiring account's process has exited", async () => {
  const h = await harness({ AGY_TEST_IGNORE_SIGNALS: "yes" });
  await h.open();
  await h.prompt("HANG");
  const [old] = await h.acpLaunches();
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      id_token_email: "second@example.com",
      token: { refresh_token: "second-fixture" },
    }),
  );
  await h.wait((e) => e.type === "session.turn" && e.state === "failed");
  await h.request({ type: "session.close", sessionId: "s", requestId: "close-during-retirement" });
  expect(() => process.kill(old.pid, 0)).toThrow();
});

it("stops the old owner as soon as a switch is observed while configure is awaiting an RPC", async () => {
  const h = await harness({
    AGY_TEST_SET_MODE_DELAY_MS: "1200",
    AGY_TEST_REFRESH_DELAY_MS: "1000",
  });
  await h.open();
  const [old] = await h.acpLaunches();
  await h.connection.send({
    type: "session.configure",
    requestId: "slow-configure",
    sessionId: "s",
    changes: { mode: "accept-edits" },
  });
  await expect.poll(() => h.hasRpcMethod("session/set_mode")).toBe(true);
  await writeFile(
    h.credentialPath,
    JSON.stringify({
      id_token_email: "second@example.com",
      token: { refresh_token: "second-fixture" },
    }),
  );
  await expect
    .poll(
      () => {
        try {
          process.kill(old.pid, 0);
          return false;
        } catch {
          return true;
        }
      },
      { timeout: 800 },
    )
    .toBe(true);
  await h.failedRequest("slow-configure");
  expect(JSON.parse(await readFile(h.credentialPath, "utf8")).id_token_email).toBe(
    "second@example.com",
  );
  expect((await h.records()).some((r) => r.credentialRefresh)).toBe(false);
});

it("starts via agy acp --stdio without full-access warnings, passes systemPrompt in _meta, and exposes slash commands", async () => {
  const h = await harness();
  expect(h.connection.capabilities).toEqual([
    "prompt.message",
    "prompt.command",
    "prompt.image",
    "prompt.steer",
    "session.can_stop_runtime",
    "session.activity",
    "session.configure",
    "session.list",
    "session.persistence",
    "session.subsession",
    "permission",
  ]);
  await h.open();
  expect(h.events.some((event) => event.type === "session.notice")).toBe(false);
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "session.config",
      sessionId: "s",
      config: expect.objectContaining({
        mode: "default",
        model: "gemini-4-argon-medium",
      }),
    }),
  );
  await h.wait((event) => event.type === "session.commands");
  expect(h.events).toContainEqual({
    type: "session.commands",
    sessionId: "s",
    commands: [
      {
        name: "plan",
        kind: "command",
        description: "Plan a task before execution",
        argumentHint: "<task>",
      },
      { name: "compact", kind: "command", description: "Compact conversation context" },
    ],
  });

  await h.completed(await h.prompt("HELLO"));
  await h.completed(await h.prompt("HELLO AGAIN"));
  const text = h.events.filter(
    (event) => event.type === "timeline.item" && event.item.type === "assistant_message",
  );
  expect(
    text.map((event) =>
      event.type === "timeline.item" && event.item.type === "assistant_message"
        ? event.item.text
        : "",
    ),
  ).toEqual(["PHASE0_HELLO", "PHASE0_HELLO\n", "PHASE0_HELLO", "PHASE0_HELLO\n"]);

  const records = await h.records();
  const launchEntry = records.find((entry) => entry.args?.includes("acp"));
  expect(launchEntry.args).toEqual(["--launch-prefix", "acp", "--stdio", "--add-dir", h.cwd]);
  expect(launchEntry.args).not.toContain("--dangerously-skip-permissions");
  expect(launchEntry.env).toBe("session-overlay");

  const sessionNewRpc = records.find((entry) => entry.rpc?.method === "session/new")?.rpc;
  expect(sessionNewRpc?.params).toMatchObject({
    cwd: h.cwd,
    mcpServers: [{ name: "test-mcp", command: "node", args: ["mcp.js"], env: [] }],
    _meta: {
      antigravity: {
        systemPrompt: { append: "SYSTEM PREFIX" },
      },
    },
  });
  expect(
    records.filter((entry) => entry.input).map((entry) => entry.input.message.content),
  ).toEqual(["HELLO", "HELLO AGAIN"]);
});

it("prompts for tool permission in default mode and resolves allow and deny responses", async () => {
  const h = await harness();
  await h.open();

  // Turn 1: Deny the shell command
  const firstPrompt = await h.prompt("TOOLS");
  const firstPermission = await h.wait(
    (event) => event.type === "session.permission" && event.request.kind === "tool",
  );
  if (firstPermission.type !== "session.permission") throw new Error("Expected permission");
  expect(firstPermission.request).toMatchObject({
    name: "run_command",
    kind: "tool",
    title: "printf PHASE0_SHELL",
    detail: { type: "shell", command: "printf PHASE0_SHELL" },
  });
  await h.connection.send({
    type: "session.permission",
    sessionId: "s",
    permissionId: firstPermission.request.id,
    response: { behavior: "deny" },
  });
  await h.wait(
    (event) =>
      event.type === "session.permission_resolved" &&
      event.permissionId === firstPermission.request.id,
  );
  expect(await h.completed(firstPrompt)).toMatchObject({ state: "completed" });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        name: "run_command",
        status: "failed",
        detail: expect.objectContaining({ type: "shell", command: "printf PHASE0_SHELL" }),
      }),
    }),
  );

  // Turn 2: Allow the shell command
  const secondPrompt = await h.prompt("TOOLS");
  const secondPermission = await h.wait(
    (event) =>
      event.type === "session.permission" &&
      event.request.kind === "tool" &&
      event.request.id !== firstPermission.request.id,
  );
  if (secondPermission.type !== "session.permission") throw new Error("Expected permission");
  await h.connection.send({
    type: "session.permission",
    sessionId: "s",
    permissionId: secondPermission.request.id,
    response: { behavior: "allow" },
  });
  expect(await h.completed(secondPrompt)).toMatchObject({ state: "completed" });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        name: "run_command",
        status: "completed",
        detail: expect.objectContaining({
          type: "shell",
          command: "printf PHASE0_SHELL",
          output: "PHASE0_SHELL",
        }),
      }),
    }),
  );
});

it("auto-approves edits in accept-edits mode while still prompting for shell commands, and auto-approves everything in full-access mode", async () => {
  const h = await harness();
  await h.open(undefined, "s", "accept-edits");

  const editAndShell = await h.prompt("EDIT_AND_SHELL");
  const shellPerm = await h.wait((event) => event.type === "session.permission");
  if (shellPerm.type !== "session.permission") throw new Error("Expected shell permission");
  // The edit tool was auto-approved; only the shell command requested permission!
  expect(shellPerm.request).toMatchObject({
    name: "run_command",
    kind: "tool",
    detail: { type: "shell", command: "npm test" },
  });

  // Switching mode to full-access while a permission is pending auto-approves it immediately!
  await h.request({
    type: "session.configure",
    requestId: "switch-full",
    sessionId: "s",
    changes: { mode: "full-access" },
  });
  expect(await h.completed(editAndShell)).toMatchObject({ state: "completed" });

  // In full-access mode, subsequent tool calls run without any session.permission prompt
  const permCountBefore = h.events.filter((event) => event.type === "session.permission").length;
  await h.completed(await h.prompt("TOOLS"));
  expect(h.events.filter((event) => event.type === "session.permission")).toHaveLength(
    permCountBefore,
  );
});

it("maps elicitation/create (ask_question) to a native question permission and returns user answers", async () => {
  const h = await harness();
  await h.open();

  const askTurn = await h.prompt("ASK_QUESTION");
  const questionEvent = await h.wait(
    (event) => event.type === "session.permission" && event.request.kind === "question",
  );
  if (questionEvent.type !== "session.permission") throw new Error("Expected question permission");
  expect(questionEvent.request).toMatchObject({
    name: "ask_question",
    kind: "question",
    title: "The agent has a question.",
    input: {
      questions: [
        {
          id: "q0",
          header: "Question",
          question: "Which UI library should we use?",
          options: [{ label: "React" }, { label: "Vue" }],
          multiSelect: false,
          allowOther: true,
          allowEmpty: false,
        },
      ],
    },
  });

  await h.connection.send({
    type: "session.permission",
    sessionId: "s",
    permissionId: questionEvent.request.id,
    response: {
      behavior: "allow",
      updatedInput: {
        answers: {
          Question: "Svelte",
        },
      },
    },
  });

  expect(await h.completed(askTurn)).toMatchObject({ state: "completed" });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        type: "assistant_message",
        text: 'QUESTION_RESULT:{"action":"accept","content":{"q0":"Other","q0_other":"Svelte"}}\n',
      }),
    }),
  );
});

it("maps multi-question agy oneOf/anyOf elicitations to const IDs, _other write-ins, and plain_text tool output", async () => {
  const h = await harness();
  await h.open();

  const askTurn = await h.prompt("ASK_MULTI_ONEOF_QUESTION");
  const questionEvent = await h.wait(
    (event) => event.type === "session.permission" && event.request.kind === "question",
  );
  if (questionEvent.type !== "session.permission") throw new Error("Expected question permission");
  expect(questionEvent.request).toMatchObject({
    name: "ask_question",
    kind: "question",
    title: "The agent has 4 questions.",
    input: {
      questions: [
        {
          id: "q1",
          header: "Question 1",
          question: "Who approves PROD?",
          options: [{ label: "Owner or SRE" }, { label: "Owner only" }],
          multiSelect: false,
          allowOther: true,
          allowEmpty: false,
        },
        {
          id: "q2",
          header: "Question 2",
          question: "Initial rollout scope?",
          options: [{ label: "Core repos" }, { label: "All repos" }],
          multiSelect: false,
          allowOther: true,
          allowEmpty: false,
        },
        {
          id: "q3",
          header: "Question 3",
          question: "Any custom rollout note?",
          options: [],
          multiSelect: false,
          allowOther: true,
          allowEmpty: false,
        },
        {
          id: "q4",
          header: "Question 4",
          question: "Target regions?",
          options: [{ label: "US, EU, and APAC" }, { label: "LATAM" }],
          multiSelect: true,
          allowOther: true,
          allowEmpty: false,
        },
      ],
    },
  });

  await h.connection.send({
    type: "session.permission",
    sessionId: "s",
    permissionId: questionEvent.request.id,
    response: {
      behavior: "allow",
      updatedInput: {
        answers: {
          "Question 1": "Owner only",
          "Question 2": "Start with shop-agent-platform only",
          "Question 3": "Lock head_sha before merge",
          "Question 4": "US, EU, and APAC, ME-Central",
        },
      },
    },
  });

  expect(await h.completed(askTurn)).toMatchObject({ state: "completed" });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        type: "assistant_message",
        text: [
          "A1: Owner only",
          "A2: Start with shop-agent-platform only",
          "A3: Lock head_sha before merge",
          "A4: US, EU, and APAC, ME-Central",
          'WIRE:{"action":"accept","content":{"q1":"2","q2_other":"Start with shop-agent-platform only","q3_other":"Lock head_sha before merge","q4_other":"ME-Central","q4":["1"]}}',
          "",
        ].join("\n"),
      }),
    }),
  );
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        type: "tool_call",
        name: "ask_question",
        status: "completed",
        detail: {
          type: "plain_text",
          label: "Questions",
          text: [
            "Q1: Who approves PROD?\nA1: Owner only",
            "Q2: Initial rollout scope?\nA2: Start with shop-agent-platform only",
            "Q3: Any custom rollout note?\nA3: Lock head_sha before merge",
            "Q4: Target regions?\nA4: US, EU, and APAC, ME-Central",
          ].join("\n\n"),
        },
      }),
    }),
  );
});

it("stays alive and completes turn when Antigravity logs transient API retry messages to stderr", async () => {
  const h = await harness();
  await h.open();
  const turn = await h.completed(await h.prompt("TRANSIENT_RETRY"));
  expect(turn).toMatchObject({ type: "session.turn", state: "completed" });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({
        type: "assistant_message",
        text: "RECOVERED_AFTER_RETRY\n",
      }),
    }),
  );
  const launches = (await h.records()).filter((entry) => entry.args?.includes("acp"));
  expect(launches).toHaveLength(1);
});

it("streams reasoning, usage updates, and resumes session via session/load with history replay or skip", async () => {
  const h = await harness();
  await h.open();
  await h.completed(await h.prompt("MULTI"));
  await h.completed(await h.prompt("MULTI"));
  const usages = h.events.filter(
    (event) => event.type === "session.usage" && event.usage.tokenSpeed?.streaming === false,
  );
  expect(
    usages.map((event) => (event.type === "session.usage" ? event.usage.inputTokens : null)),
  ).toEqual([11263, 11604]);
  expect(
    h.events.some((event) => event.type === "timeline.item" && event.item.type === "reasoning"),
  ).toBe(true);

  const persistence = h.persistence();
  await h.request({ type: "session.close", sessionId: "s", requestId: "close" });

  const second = await harness();
  await second.open(persistence);
  expect(
    second.events
      .filter((event) => event.type === "timeline.item")
      .map((event) => (event.type === "timeline.item" ? event.item : null)),
  ).toEqual([
    {
      type: "user_message",
      id: "user_message_chunk:replay-u1",
      messageId: "replay-u1",
      text: "REPLAYED_USER",
    },
    {
      type: "assistant_message",
      id: "agent_message_chunk:replay-a1",
      messageId: "replay-a1",
      text: "REPLAYED_ASSISTANT",
    },
  ]);
  await second.completed(await second.prompt("RESUME"));
  expect(second.events.findLast((event) => event.type === "session.usage")).toMatchObject({
    usage: { inputTokens: 11815 },
  });

  const third = await harness();
  await third.open(persistence, "s", undefined, "skip");
  expect(third.events.filter((event) => event.type === "timeline.item")).toEqual([]);
});

it.each([false, true])(
  "restores a saved model and effort with a flat catalog (split ACP controls: %s)",
  async (splitControls) => {
    const h = await harness({ AGY_TEST_SPLIT_CONFIG: splitControls ? "yes" : "no" });
    await h.request({
      type: "session.open",
      sessionId: "s",
      requestId: "restore",
      config: {
        cwd: h.cwd,
        env: {},
        mcpServers: {},
        settings: {},
        model: "gemini-3.8-flash",
        thinkingOption: "low",
        persist: true,
      },
      persistence: { version: 1, data: { conversationId: "e5cf1e2d-c715-4328-8e67-4a85c8dc3cda" } },
      history: "replay",
    });
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "timeline.item",
        item: expect.objectContaining({ text: "REPLAYED_ASSISTANT" }),
      }),
    );
    expect(h.events.findLast((event) => event.type === "session.config")?.config.model).toBe(
      "gemini-3.8-flash-low",
    );
    await h.request({
      type: "session.configure",
      sessionId: "s",
      requestId: "switch-effort",
      changes: { model: "gemini-3.8-flash-high" },
    });
    expect(h.events.findLast((event) => event.type === "session.config")?.config.model).toBe(
      "gemini-3.8-flash-high",
    );
    if (splitControls) {
      const configs = (await h.records()).filter(
        (entry) => entry.rpc?.method === "session/set_config_option",
      );
      expect(configs.map((entry) => entry.rpc.params.value)).toEqual([
        "gemini-3.8-flash",
        "low",
        "gemini-3.8-flash",
        "high",
      ]);
    } else {
      expect((await h.modelChanges()).map(({ modelId }) => modelId)).toEqual([
        "gemini-3.8-flash-low",
        "gemini-3.8-flash-high",
      ]);
    }
  },
);

it("maps subagent steps to a tool carrying the child conversation ID", async () => {
  const h = await harness();
  await h.open();
  await h.completed(await h.prompt("SUBAGENT"));
  expect(h.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "timeline.item",
        item: expect.objectContaining({
          name: "invoke_subagent",
          status: "completed",
          detail: expect.objectContaining({
            type: "sub_agent",
            childSessionId: "b6f02329-7415-49a7-a9a9-1cd09e898d26",
          }),
        }),
      }),
    ]),
  );
});

it.each(["HANG", "TOOL_HANG"])(
  "cancels %s cleanly via ACP session/cancel without killing the process",
  async (text) => {
    const h = await harness();
    await h.open();
    const message = await h.prompt(text);
    await h.wait(
      (event) =>
        event.type === "timeline.item" &&
        (event.item.type === "assistant_message" || event.item.type === "tool_call"),
    );
    await h.request({ type: "session.interrupt", requestId: "interrupt", sessionId: "s" });
    expect(await h.completed(message)).toMatchObject({ state: "canceled" });
    await h.completed(await h.prompt("HELLO"));
    expect(await h.acpLaunches()).toHaveLength(1);
    expect(await h.hasRpcMethod("session/cancel")).toBe(true);
  },
);

it("stops an unresponsive driver that ignores session/cancel and signals, then reloads the conversation on next prompt", async () => {
  const h = await harness({ AGY_TEST_IGNORE_CANCEL: "yes", AGY_TEST_IGNORE_SIGNALS: "yes" });
  await h.open();
  const message = await h.prompt("HANG");
  await h.wait(
    (event) => event.type === "timeline.item" && event.item.type === "assistant_message",
  );
  await h.request({ type: "session.interrupt", requestId: "interrupt-timeout", sessionId: "s" });
  expect(await h.completed(message)).toMatchObject({ state: "canceled" });
  expect((await h.records()).filter((entry) => entry.signal)).toEqual(
    process.platform === "win32" ? [] : [{ signal: "SIGINT" }, { signal: "SIGTERM" }],
  );
  await h.completed(await h.prompt("HELLO"));
  expect(
    h.events.some(
      (event) =>
        event.type === "timeline.item" &&
        (event.item.type === "user_message" || event.item.type === "assistant_message") &&
        event.item.text.startsWith("REPLAYED_"),
    ),
  ).toBe(false);
  expect(await h.acpLaunches()).toHaveLength(2);
  expect(await h.hasRpcMethod("session/resume")).toBe(true);
});

it("switches models dynamically via session/set_model without respawning the process, and rejects invalid models/modes", async () => {
  const h = await harness();
  await h.open();
  await h.request({
    type: "session.configure",
    requestId: "change",
    sessionId: "s",
    changes: { model: "gemini-3.8-flash-low", mode: "accept-edits" },
  });
  await h.completed(await h.prompt("HELLO"));
  expect(
    h.events.some(
      (event) =>
        event.type === "timeline.item" &&
        (event.item.type === "user_message" || event.item.type === "assistant_message") &&
        event.item.text.startsWith("REPLAYED_"),
    ),
  ).toBe(false);
  expect(await h.acpLaunches()).toHaveLength(1);
  expect(await h.modelChanges()).toEqual([
    {
      sessionId: "e5cf1e2d-c715-4328-8e67-4a85c8dc3cda",
      modelId: "gemini-3.8-flash-low",
    },
  ]);

  await h.request({
    type: "session.configure",
    requestId: "clear-model",
    sessionId: "s",
    changes: { model: null },
  });
  expect((await h.modelChanges()).map((change) => change.modelId)).toEqual([
    "gemini-3.8-flash-low",
    "gemini-4-argon-medium",
  ]);

  await h.request({
    type: "session.configure",
    requestId: "switch-plan",
    sessionId: "s",
    changes: { mode: "plan" },
  });
  expect(h.latestMode("s")).toBe("plan");

  await h.request({
    type: "session.configure",
    requestId: "invalid-mode",
    sessionId: "s",
    changes: { mode: "unknown-mode" },
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "request.failed",
      requestId: "invalid-mode",
      error: { code: "INVALID_MODE", message: "Unknown Antigravity mode: unknown-mode" },
    }),
  );

  await h.request({
    type: "session.configure",
    requestId: "invalid-model",
    sessionId: "s",
    changes: { model: "unknown" },
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "request.failed",
      requestId: "invalid-model",
      error: expect.objectContaining({ code: "INVALID_MODEL" }),
    }),
  );
});

it("keeps the previous model when session/set_model fails so a retry succeeds", async () => {
  const h = await harness({ AGY_TEST_FAIL_SET_MODEL_ONCE: "yes" });
  await h.open();
  await h.request({
    type: "session.configure",
    requestId: "set-model-fail",
    sessionId: "s",
    changes: { model: "gemini-3.8-flash-low" },
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "request.failed",
      requestId: "set-model-fail",
    }),
  );
  await h.request({
    type: "session.configure",
    requestId: "set-model-retry",
    sessionId: "s",
    changes: { model: "gemini-3.8-flash-low" },
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      type: "request.completed",
      requestId: "set-model-retry",
    }),
  );
  expect(await h.acpLaunches()).toHaveLength(1);
  expect((await h.modelChanges()).map((change) => change.modelId)).toEqual([
    "gemini-3.8-flash-low",
    "gemini-3.8-flash-low",
  ]);
});

it("prompts for external MCP tools with a query field in accept-edits mode and prefers allow_once", async () => {
  const h = await harness();
  await h.open(undefined, "s", "accept-edits");
  const id = await h.prompt("MCP_QUERY_TOOL");
  await h.allowPermission("mcp__db__query");
  await h.completed(id);
  expect(await h.selectedPermissionOptions()).toEqual(["allow_once"]);
});

it.each(["auth", "exit", "stderr"])(
  "reports startup %s without waiting for init forever",
  async (startup) => {
    const h = await harness({ AGY_TEST_STARTUP: startup });
    await h.open();
    expect(h.events.filter((event) => event.type === "session.ready")).toEqual([]);
    const failure = h.events.find((event) => event.type === "request.failed");
    expect(failure).toMatchObject({
      type: "request.failed",
      error: {
        message: expect.stringMatching(startup === "exit" ? /exited/ : /Run `agy` and sign in/),
      },
    });
  },
);

describe("mid-turn steering", () => {
  it("reports busy for auto prompts during a turn and rejects steer when idle", async () => {
    const h = await harness();
    await h.open();

    const idleSteer = await h.steer("IDLE_STEER", "steer-idle");
    expect(idleSteer).toMatchObject({
      type: "session.prompt_result",
      result: { type: "failed", error: { code: "NO_ACTIVE_TURN" } },
    });

    await h.prompt("HANG");
    const second = await h.prompt("SECOND");
    expect(
      h.events.find(
        (event) => event.type === "session.prompt_result" && event.clientMessageId === second,
      ),
    ).toMatchObject({
      type: "session.prompt_result",
      result: { type: "failed", error: { code: "TURN_ACTIVE" } },
    });
  });

  it("steers an active turn without cancelling running tools and completes under the same turn", async () => {
    const h = await harness();
    await h.open();

    const first = await h.prompt("STEER_ACTIVE_TOOL");
    const firstResult = h.events.find(
      (event) => event.type === "session.prompt_result" && event.clientMessageId === first,
    );
    expect(firstResult).toMatchObject({ type: "session.prompt_result", result: { type: "turn" } });
    const turnId =
      firstResult?.type === "session.prompt_result" && firstResult.result.type === "turn"
        ? firstResult.result.turnId
        : "";

    await h.wait(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "tool_call" &&
        event.item.callId === "steer-tool-1" &&
        event.item.status === "running",
    );

    const steerResult = await h.steer("STEER_FOLLOWUP_COMPLETE", "steer-1");
    expect(steerResult).toMatchObject({
      type: "session.prompt_result",
      clientMessageId: "steer-1",
      result: { type: "steer", turnId },
    });

    await expect(h.completed(first)).resolves.toMatchObject({
      type: "session.turn",
      turnId,
      state: "completed",
    });

    const toolUpdates = h.events.filter(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "tool_call" &&
        event.item.callId === "steer-tool-1",
    );
    expect(
      toolUpdates.map((event) =>
        event.type === "timeline.item" && event.item.type === "tool_call"
          ? event.item.status
          : null,
      ),
    ).toEqual(["running", "completed"]);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "timeline.item",
        item: expect.objectContaining({
          type: "assistant_message",
          text: "STEERED_REPLY:STEER_FOLLOWUP_COMPLETE",
        }),
      }),
    );

    const rpcs = (await h.records())
      .map((entry: { rpc?: { method?: string } }) => entry.rpc?.method)
      .filter(Boolean);
    expect(rpcs).not.toContain("session/cancel");
  });

  it("queues extra steers with at most two prompts in flight and delivers them in submission order", async () => {
    const h = await harness();
    await h.open();

    const first = await h.prompt("STEER_ACTIVE_TOOL");
    await h.wait(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "tool_call" &&
        event.item.callId === "steer-tool-1",
    );

    await h.steer("STEER_QUEUE_STEP:A", "A");
    await h.steer("STEER_QUEUE_STEP:B", "B");
    await h.steer("STEER_QUEUE_STEP:C:FINAL", "C");

    await expect(h.completed(first)).resolves.toMatchObject({
      type: "session.turn",
      state: "completed",
    });

    const promptInputs = (await h.records())
      .map((entry: { input?: { message?: { content?: string } } }) => entry.input?.message?.content)
      .filter((content: string | undefined): content is string => Boolean(content));
    expect(promptInputs).toEqual([
      "STEER_ACTIVE_TOOL",
      "STEER_QUEUE_STEP:A",
      "STEER_QUEUE_STEP:B",
      "STEER_QUEUE_STEP:C:FINAL",
    ]);
    expect(h.events.some((event) => event.type === "session.notice")).toBe(false);
  });

  it("cancels on Stop even if draining prompts return end_turn and notifies unsent steers", async () => {
    const h = await harness();
    await h.open();

    const first = await h.prompt("STEER_ACTIVE_TOOL CANCEL_END_TURN");
    await h.wait(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "tool_call" &&
        event.item.callId === "steer-tool-1",
    );

    await h.steer("STEER_ACTIVE_TOOL CANCEL_END_TURN A", "A");
    await h.steer("STEER_ACTIVE_TOOL CANCEL_END_TURN B", "B");

    await h.request({ type: "session.interrupt", requestId: "stop-steer", sessionId: "s" });

    await expect(h.completed(first)).resolves.toMatchObject({
      type: "session.turn",
      state: "canceled",
    });
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "session.notice",
        notice: expect.objectContaining({
          id: "acp:steer-error:B",
          severity: "error",
        }),
      }),
    );
  });

  it("notifies only a failed steer RPC and dispatches the next queued steer", async () => {
    const h = await harness();
    await h.open();

    const first = await h.prompt("STEER_ACTIVE_TOOL");
    await h.wait(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "tool_call" &&
        event.item.callId === "steer-tool-1",
    );

    await h.steer("STEER_RPC_ERROR", "bad-steer");
    await h.steer("STEER_FOLLOWUP_COMPLETE", "good-steer");

    await expect(h.completed(first)).resolves.toMatchObject({
      type: "session.turn",
      state: "completed",
    });
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "session.notice",
        notice: expect.objectContaining({
          id: "acp:steer-error:bad-steer",
          description: expect.stringContaining("steer rpc rejected"),
        }),
      }),
    );
  });

  it("fails the turn and notifies unsent queued steers when a steer hits an executor error", async () => {
    const h = await harness();
    await h.open();

    const first = await h.prompt("STEER_ACTIVE_TOOL");
    await h.wait(
      (event) =>
        event.type === "timeline.item" &&
        event.item.type === "tool_call" &&
        event.item.callId === "steer-tool-1",
    );

    await h.steer("STEER_EXECUTOR_ERROR", "failing-steer");
    await h.steer("STEER_FOLLOWUP_COMPLETE", "queued-after-fail");

    await expect(h.completed(first)).resolves.toMatchObject({
      type: "session.turn",
      state: "failed",
      error: { message: expect.stringContaining("model overloaded") },
    });
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "session.notice",
        notice: expect.objectContaining({
          id: "acp:steer-error:queued-after-fail",
        }),
      }),
    );
  });
});

describe("discovery", () => {
  it("reuses one discovered catalog for two opens and configure, and refreshes explicit catalog requests", async () => {
    const h = await harness();
    await h.open();
    await h.open(undefined, "second");
    await h.request({
      type: "session.configure",
      requestId: "configure-cached",
      sessionId: "second",
      changes: { model: "gemini-3.8-flash-low" },
    });
    expect(
      (await h.records()).filter((entry) => entry.args && entry.args.includes("models")),
    ).toHaveLength(1);
    await h.request({ type: "catalog", requestId: "refresh" });
    expect(
      (await h.records()).filter((entry) => entry.args && entry.args.includes("models")),
    ).toHaveLength(2);
  });

  it.each(["1.1.15", "1.2.12", "1.2.13", "1.4.1"])(
    "accepts driver-capable version %s",
    async (version) => {
      const h = await harness({ AGY_TEST_VERSION: version });
      expect(await provider.status?.({ launch: h.launch })).toEqual({ available: true });
    },
  );

  it("parses tab-separated catalog and exposes default, accept-edits, and full-access modes", async () => {
    const h = await harness();
    await h.request({ type: "catalog", requestId: "catalog" });
    const event = h.events[0];
    expect(event).toMatchObject({
      type: "catalog",
      catalog: {
        models: expect.arrayContaining([
          {
            id: "gemini-3.8-flash-low",
            label: "Gemini 3.8 Flash (Low)",
            contextWindowMaxTokens: 1_048_576,
          },
        ]),
        thinkingOptions: [],
        defaultMode: "default",
      },
    });
    if (event.type !== "catalog") throw new Error("Missing catalog");
    expect(event.catalog.models).toHaveLength(11);
    expect(event.catalog.models[0]?.isDefault).toBe(true);
    expect(event.catalog.defaultModel).toBe(event.catalog.models[0]?.id);
    expect(event.catalog.modes).toEqual([
      {
        id: "default",
        label: "Default",
        icon: "Shield",
        colorTier: "safe",
        permissionTier: "safe",
        description: "Asks for permission before running shell commands or editing files.",
      },
      {
        id: "accept-edits",
        label: "Accept edits",
        icon: "ShieldPlus",
        colorTier: "moderate",
        permissionTier: "moderate",
        description: "Automatically approves file edits and asks before running shell commands.",
      },
      {
        id: "auto",
        label: "Auto",
        icon: "ShieldAlert",
        permissionTier: "dangerous",
        isUnattended: false,
        description: "Automatically executes actions within Antigravity's autonomous policy.",
      },
      {
        id: "plan",
        label: "Plan",
        icon: "ShieldEllipsis",
        colorTier: "planning",
        permissionTier: "safe",
        description: "Plans carefully before executing a task.",
      },
      {
        id: "full-access",
        label: "Full access",
        icon: "ShieldOff",
        colorTier: "dangerous",
        permissionTier: "dangerous",
        isUnattended: true,
        description: "Automatically approves all tool calls and shell commands without asking.",
      },
    ]);
  });

  it("reports missing, old, unauthenticated and available launches", async () => {
    expect(await provider.status?.({})).toMatchObject({
      available: false,
      diagnostic: expect.stringContaining("agy not found"),
    });
    const missing = await harness();
    expect(
      await provider.status?.({
        launch: { ...missing.launch, command: path.join(missing.cwd, "missing-agy") },
      }),
    ).toMatchObject({ available: false, diagnostic: expect.stringContaining("ENOENT") });
    const old = await harness({ AGY_TEST_VERSION: "1.1.14" });
    expect(await provider.status?.({ launch: old.launch })).toMatchObject({
      available: false,
      diagnostic: expect.stringContaining("1.1.15"),
    });
    const unauthenticated = await harness({ AGY_TEST_AUTH: "missing" });
    expect(await provider.status?.({ launch: unauthenticated.launch })).toEqual({
      available: false,
      diagnostic: expect.stringContaining(
        "Antigravity authentication failed. Run `agy` and sign in, then retry.",
      ),
    });
    const authenticated = await harness();
    expect(await provider.status?.({ launch: authenticated.launch })).toEqual({ available: true });
  });

  it("keys catalog caching by the complete effective launch without exposing env values", async () => {
    const h = await harness();
    const key = await provider.getCatalogCacheKey?.({ scope: "global", launch: h.launch });
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(
      await provider.getCatalogCacheKey?.({
        scope: "workspace",
        cwd: h.cwd,
        force: true,
        launch: h.launch,
      }),
    ).toBe(key);
    expect(
      await provider.getCatalogCacheKey?.({
        scope: "global",
        launch: { ...h.launch, args: [...h.launch.args, "changed"] },
      }),
    ).not.toBe(key);
    expect(
      await provider.getCatalogCacheKey?.({
        scope: "global",
        launch: { ...h.launch, env: { ...h.launch.env, HOME: "different" } },
      }),
    ).not.toBe(key);
  });
});

describe("process signal plans", () => {
  it.each(["SIGINT", "SIGTERM", "SIGKILL"] as const)("kills the Windows tree for %s", (signal) => {
    expect(signalPlan({ platform: "win32", pid: 123, signal })).toEqual({
      type: "tree",
      command: "taskkill",
      args: ["/PID", "123", "/T", "/F"],
    });
  });
  it.each(["SIGINT", "SIGTERM", "SIGKILL"] as const)(
    "preserves POSIX group signal %s",
    (signal) => {
      expect(signalPlan({ platform: "linux", pid: 123, signal })).toEqual({
        type: "group",
        pid: -123,
        signal,
      });
    },
  );
});

describe("image prompts", () => {
  it.each(["session", "connection"])(
    "encodes mixed content as private session files, auto-approves session image reads in default mode, and cleans up on %s close",
    async (close) => {
      const h = await harness();
      await h.open();
      const png = await readFile(
        new URL("../test/fixtures/image-file-external.png", import.meta.url),
      );
      const jpeg = Buffer.from("image file bytes");
      await h.completed(
        await h.message([
          { type: "text", text: "Describe these images." },
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: "Compare them." },
          { type: "image", data: jpeg.toString("base64"), mimeType: "image/jpeg" },
        ]),
      );
      const sent = (await h.records()).find((entry) => entry.input).input.message.content;
      const lines = sent.split("\n");
      const pngPath = lines[1].slice("Attached image: ".length);
      const jpegPath = lines[3].slice("Attached image: ".length);
      expect(sent).toBe(
        `Describe these images.\nAttached image: ${pngPath}\nCompare them.\nAttached image: ${jpegPath}`,
      );
      expect(path.isAbsolute(pngPath)).toBe(true);
      expect(path.extname(pngPath)).toBe(".png");
      expect(path.extname(jpegPath)).toBe(".jpg");
      expect(path.dirname(pngPath)).toBe(path.dirname(jpegPath));
      expect(path.dirname(pngPath)).not.toBe(h.cwd);
      expect(await readFile(pngPath)).toEqual(png);
      expect(await readFile(jpegPath)).toEqual(jpeg);
      if (process.platform !== "win32") {
        expect((await stat(path.dirname(pngPath))).mode & 0o777).toBe(0o700);
        expect((await stat(pngPath)).mode & 0o777).toBe(0o600);
        expect((await stat(jpegPath)).mode & 0o777).toBe(0o600);
      }
      // Reading the attached image in default mode was auto-approved without a permission prompt
      expect(h.events.filter((event) => event.type === "session.permission")).toHaveLength(0);
      expect(h.events).toContainEqual(
        expect.objectContaining({
          type: "timeline.item",
          item: expect.objectContaining({ type: "assistant_message", text: "IMAGE_READ_OK\n" }),
        }),
      );
      if (close === "connection") await h.connection.close();
      else await h.request({ type: "session.close", requestId: "close-images", sessionId: "s" });
      await expect(stat(path.dirname(pngPath))).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("keeps image-only prompts in distinct session directories until each session closes", async () => {
    const h = await harness();
    await h.open();
    await h.open(undefined, "other");
    const content: ProviderContent[] = [
      { type: "image", data: "aW1hZ2U=", mimeType: "image/webp" },
    ];
    await h.completed(await h.message(content));
    await h.completed(await h.message(content));
    await h.completed(await h.message(content, "other"));
    const paths = (await h.records())
      .filter((entry) => entry.input)
      .map((entry) => entry.input.message.content.split("Attached image: ")[1]);
    expect(new Set(paths).size).toBe(3);
    expect(path.dirname(paths[0])).toBe(path.dirname(paths[1]));
    expect(path.dirname(paths[0])).not.toBe(path.dirname(paths[2]));
    expect(paths.every((file: string) => path.extname(file) === ".webp")).toBe(true);
    await h.request({ type: "session.close", requestId: "close-first", sessionId: "s" });
    await expect(stat(path.dirname(paths[0]))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(paths[2], "utf8")).toBe("image");
    await h.connection.close();
    await expect(stat(path.dirname(paths[2]))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a non-image MIME type before writing to native stdin", async () => {
    const h = await harness();
    await h.open();
    const id = await h.message([{ type: "image", data: "dGV4dA==", mimeType: "text/plain" }]);
    expect(
      h.events.find(
        (event) => event.type === "session.prompt_result" && event.clientMessageId === id,
      ),
    ).toMatchObject({
      result: { type: "failed", error: { message: expect.stringContaining("image MIME type") } },
    });
    expect((await h.records()).filter((entry) => entry.input)).toHaveLength(0);
  });

  it("acknowledges session.interrupt immediately without waiting behind a slow agy driver startup (#9312)", async () => {
    const h = await harness({ AGY_TEST_SESSION_LOAD_DELAY_MS: "900" });
    await h.open();
    // Switching to full-access while idle retires the initial driver so the next prompt must spawn & load agy
    await h.request({
      type: "session.configure",
      requestId: "cfg-full",
      sessionId: "s",
      changes: { mode: "full-access" },
    });

    await h.connection.send({
      type: "session.prompt",
      sessionId: "s",
      prompt: {
        clientMessageId: "slow-start-msg",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "First prompt" }] },
      },
    });

    const interruptStart = Date.now();
    await h.request({
      type: "session.interrupt",
      requestId: "interrupt-during-start",
      sessionId: "s",
    });
    const interruptElapsedMs = Date.now() - interruptStart;
    expect(interruptElapsedMs).toBeLessThan(400);

    await h.canceledTurn("s");

    // Replacement prompt reuses the warming driver without spawning a duplicate process
    const replacementMsg = await h.message([
      { type: "text", text: "Second prompt after fast cancel" },
    ]);
    await h.completed(replacementMsg);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "timeline.item",
        sessionId: "s",
        item: expect.objectContaining({ type: "assistant_message", text: "PHASE0_HELLO\n" }),
      }),
    );
  });

  it("fails queued session.prompt, session.configure, and concurrent session.can_stop_runtime without deadlocking when session.open fails", async () => {
    const h = await harness({ AGY_TEST_STARTUP: "auth" });

    await h.connection.send({
      type: "session.open",
      requestId: "open-fail-queue",
      sessionId: "s-deadlock",
      config: {
        cwd: h.cwd,
        env: {},
        settings: {},
        mcpServers: {},
        persist: true,
      },
    });
    await h.connection.send({
      type: "session.configure",
      requestId: "cfg-after-failed-open",
      sessionId: "s-deadlock",
      changes: { mode: "accept-edits" },
    });
    await h.connection.send({
      type: "session.prompt",
      sessionId: "s-deadlock",
      prompt: {
        clientMessageId: "prompt-after-failed-open",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "Hello" }] },
      },
    });
    await h.connection.send({
      type: "session.can_stop_runtime",
      requestId: "can-stop-during-failed-open",
      sessionId: "s-deadlock",
    });

    await h.failedRequest("open-fail-queue");
    expect(await h.failedRequest("cfg-after-failed-open")).toMatchObject({
      type: "request.failed",
      error: { code: "UNKNOWN_SESSION" },
    });
    expect(await h.failedPrompt("prompt-after-failed-open")).toMatchObject({
      type: "session.prompt_result",
      result: { type: "failed", error: { code: "UNKNOWN_SESSION" } },
    });
    expect(await h.failedRequest("can-stop-during-failed-open")).toMatchObject({
      type: "request.failed",
      error: { code: "UNKNOWN_SESSION" },
    });

    // connection.close() awaits all inFlight promises — proves zero self-deadlock on sessionQueues
    await h.connection.close();
  });

  it("refreshes contextWindowMaxTokens instead of reusing a stale usage_update.size after switching models", async () => {
    const h = await harness({ AGY_TEST_EXTRA_MODELS: "claude" });
    await h.open();

    const firstPromptId = await h.prompt("USAGE_SIZE_OVERRIDE");
    await h.completed(firstPromptId);
    expect(h.turnMaxTokenSnapshots(firstPromptId)[0]).toBe(900_000);

    await h.request({
      type: "session.configure",
      requestId: "switch-to-claude",
      sessionId: "s",
      changes: { model: "claude-sonnet-4-6" },
    });
    expect(h.events).toContainEqual({
      type: "request.completed",
      requestId: "switch-to-claude",
    });

    const secondPromptId = await h.prompt("USAGE_USED_ONLY");
    await h.completed(secondPromptId);
    expect(new Set(h.turnMaxTokenSnapshots(secondPromptId))).toEqual(new Set([200_000]));
  });

  it("ignores JSON-RPC method-not-found from session/set_mode while surfacing genuine mode-switch failures", async () => {
    const legacy = await harness({ AGY_TEST_SET_MODE: "unsupported" });
    await legacy.open(undefined, "s", "accept-edits");
    expect(legacy.latestMode("s")).toBe("accept-edits");
    await legacy.request({
      type: "session.configure",
      requestId: "legacy-default",
      sessionId: "s",
      changes: { mode: "default" },
    });
    expect(legacy.latestMode("s")).toBe("default");

    const failing = await harness({ AGY_TEST_SET_MODE: "fail" });
    await failing.open();
    expect(failing.latestMode("s")).toBe("default");
    await failing.request({
      type: "session.configure",
      requestId: "reject-accept-edits",
      sessionId: "s",
      changes: { mode: "accept-edits" },
    });
    expect(await failing.failedRequest("reject-accept-edits")).toMatchObject({
      type: "request.failed",
      error: { message: expect.stringContaining("Mode switch rejected by backend") },
    });
    expect(failing.latestMode("s")).toBe("default");
  });
});

it.runIf(process.platform === "win32")(
  "launches an Antigravity command shim for probes and conversation startup",
  async () => {
    const h = await harness();
    const shim = path.join(h.cwd, "agy launcher.cmd");
    await writeFile(shim, `@echo off\r\n"${process.execPath}" "${fake}" %*\r\n`);
    h.launch.command = shim;
    h.launch.args = ["--launch-prefix"];
    expect(await provider.status!({ launch: h.launch })).toEqual({ available: true });
    await h.open();
    expect(await h.wait((event) => event.type === "session.opened")).toMatchObject({
      sessionId: "s",
    });
  },
);

it("caches positive status probes within TTL, lists non-summary sessions, encodes uploaded files, and reports tokenSpeed", async () => {
  let currentTime = 1_000;
  const cachedProvider = createAntigravityProvider({
    now: () => currentTime,
    statusCacheTtlMs: 60_000,
  });
  const h = await harness();
  expect(await cachedProvider.status!({ launch: h.launch })).toEqual({ available: true });
  expect(await cachedProvider.status!({ launch: h.launch })).toEqual({ available: true });
  const versionProbesBeforeExpiry = (await h.records()).filter((entry) =>
    entry.args?.includes("--version"),
  );
  expect(versionProbesBeforeExpiry).toHaveLength(1);
  currentTime += 61_000;
  expect(await cachedProvider.status!({ launch: h.launch })).toEqual({ available: true });
  const versionProbesAfterExpiry = (await h.records()).filter((entry) =>
    entry.args?.includes("--version"),
  );
  expect(versionProbesAfterExpiry).toHaveLength(2);

  await h.connection.send({
    type: "sessions",
    requestId: "list-sessions",
    cwd: h.cwd,
  });
  const listed = await h.wait(
    (event) => event.type === "sessions" && event.requestId === "list-sessions",
  );
  expect(listed).toEqual({
    type: "sessions",
    requestId: "list-sessions",
    sessions: [
      {
        persistence: {
          version: 1,
          data: { conversationId: "e5cf1e2d-c715-4328-8e67-4a85c8dc3cda" },
        },
        cwd: h.cwd,
        title: "Saved CLI Session",
        updatedAt: "2026-11-18T00:00:00Z",
      },
    ],
  });

  await h.open();
  const uploadedPath = path.join(h.cwd, "notes.txt");
  await writeFile(uploadedPath, "hello");
  const clientMessageId = await h.message([
    { type: "text", text: "HELLO" },
    {
      type: "uploaded_file",
      id: "up-1",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 5,
      path: uploadedPath,
    },
  ]);
  const completedTurn = await h.completed(clientMessageId);
  const usageEvent = h.events.findLast((event) => event.type === "session.usage");
  expect(usageEvent).toMatchObject({
    type: "session.usage",
    turnId: completedTurn.turnId,
    usage: {
      tokenSpeed: expect.objectContaining({
        streaming: false,
      }),
    },
  });
});

it("falls back to session/load when session/resume returns method-not-found", async () => {
  const h = await harness({ AGY_TEST_SESSION_RESUME: "unsupported" });
  await h.open();
  await h.completed(await h.prompt("HELLO"));
  const saved = h.persistence();
  await h.request({ type: "session.close", sessionId: "s", requestId: "close-fallback" });

  const resumed = await harness({ AGY_TEST_SESSION_RESUME: "unsupported" });
  await resumed.open(saved, "s-fallback", "default", "skip");
  expect(resumed.events.filter((event) => event.type === "timeline.item")).toEqual([]);
  expect(await resumed.hasRpcMethod("session/resume")).toBe(true);
  expect(await resumed.hasRpcMethod("session/load")).toBe(true);
});

it(
  "discovers modern model and thinking options when a command override omits acp",
  { timeout: 30_000 },
  async () => {
    const h = await harness({ AGY_TEST_VERSION: "1.5.14", AGY_TEST_SPLIT_CONFIG: "yes" });
    const result = new Promise<ProviderEvent>((resolve) => {
      h.connection.onEvent((event) => {
        if (event.type === "catalog" || event.type === "request.failed") resolve(event);
      });
    });
    await h.connection.send({ type: "catalog", requestId: "bare-catalog", cwd: h.cwd });

    expect(await result).toMatchObject({
      type: "catalog",
      catalog: {
        models: [
          {
            id: "gemini-3.8-flash",
            defaultThinkingOptionId: "medium",
            thinkingOptions: [{ id: "high" }, { id: "medium" }, { id: "low" }],
          },
        ],
      },
    });
    expect((await h.acpLaunches()).map((launch) => launch.args)).toContainEqual([
      "--launch-prefix",
      "acp",
      "--stdio",
    ]);
  },
);

describe("ported upstream Antigravity enhancements", () => {
  it("maps update_steps tool calls to Paseo todos and unwraps call_mcp_tool", () => {
    const running = mapAcpToolCallTimeline({
      toolCallId: "steps-1",
      title: "update_steps",
      status: "in_progress",
      rawInput: { steps: [{ title: "Inspect", status: "in_progress" }] },
    });
    expect(running).toEqual([]);

    const completed = mapAcpToolCallTimeline({
      toolCallId: "steps-1",
      title: "update_steps",
      status: "completed",
      rawInput: {
        steps: [
          { title: "Inspect", status: "done" },
          { title: "Inspect", status: "in_progress" },
          { title: "Skip me", status: "skipped" },
          { title: "Broken", status: "failed" },
          { title: "Next", status: "pending" },
        ],
      },
    });
    expect(completed).toEqual([
      {
        type: "todo",
        id: "acp-plan",
        items: [
          { id: '["Inspect",1]', text: "Inspect", status: "completed", completed: true },
          { id: '["Inspect",2]', text: "Inspect", status: "in_progress", completed: false },
          { id: '["Skip me",1]', text: "Skip me (skipped)", status: "completed", completed: true },
          { id: '["Broken",1]', text: "Broken (failed)", status: "pending", completed: false },
          { id: '["Next",1]', text: "Next", status: "pending", completed: false },
        ],
      },
    ]);

    const failed = mapAcpToolCallTimeline({
      toolCallId: "steps-2",
      title: "update_steps",
      status: "failed",
      rawInput: { steps: [{ title: "Inspect", status: "done" }] },
      rawOutput: { error: "Invalid plan" },
    });
    expect(failed).toMatchObject([
      { type: "tool_call", callId: "steps-2", status: "failed", error: "Invalid plan" },
    ]);

    const wrappedMcp = mapAcpToolCall({
      toolCallId: "mcp-1",
      title: "call_mcp_tool",
      status: "completed",
      rawInput: { ServerName: "paseo", ToolName: "list_agents", Arguments: { limit: 5 } },
      rawOutput: { agents: [] },
    });
    expect(wrappedMcp).toMatchObject({
      type: "tool_call",
      name: "paseo.list_agents",
      mcp: { server: "paseo", tool: "list_agents" },
      detail: { type: "unknown", input: { limit: 5 } },
    });
  });

  it("memoizes agy --version by binary stat and retries after an empty answer", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "antigravity-version-retry-"));
    temporary.push(dir);
    const marker = path.join(dir, "probed");
    const calls = path.join(dir, "calls.txt");
    const script = path.join(dir, "flaky-agy.cjs");
    await writeFile(
      script,
      `
      const fs = require("node:fs");
      fs.appendFileSync(${JSON.stringify(calls)}, "probe\\n");
      if (!fs.existsSync(${JSON.stringify(marker)})) {
        fs.writeFileSync(${JSON.stringify(marker)}, "1");
        process.exit(0);
      }
      console.log("1.5.30");
      `,
    );
    const launch = {
      command: process.execPath,
      args: [script, "acp"],
      env: {},
      resolved: true,
    };
    const p = createAntigravityProvider();
    expect(await p.installation!.inspect({ launch })).toEqual({ status: "installed" });
    expect(await p.installation!.inspect({ launch })).toEqual({
      status: "installed",
      version: "1.5.30",
    });
    // Subsequent inspection hits the stat-keyed cache without re-running the CLI.
    expect(await p.installation!.inspect({ launch })).toEqual({
      status: "installed",
      version: "1.5.30",
    });
    expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(2);
  });

  it("detects when Antigravity ACP load replay ends at the session/load response", () => {
    expect(
      antigravityLoadReplayEndsAtResponse({ name: "Antigravity ACP Server", version: "1.5.14" }),
    ).toBe(false);
    expect(
      antigravityLoadReplayEndsAtResponse({ name: "Antigravity ACP Server", version: "1.5.15" }),
    ).toBe(true);
    expect(
      antigravityLoadReplayEndsAtResponse({
        name: "Antigravity ACP Server",
        version: "1.5.30-beta.1",
      }),
    ).toBe(true);
    expect(antigravityLoadReplayEndsAtResponse({ name: "Other Server", version: "2.0.0" })).toBe(
      false,
    );
    expect(antigravityLoadReplayEndsAtResponse(null)).toBe(false);
  });

  it("advertises subsession capability below MAX_SUBAGENT_DEPTH, blocks closed/killed parents, and closes bottom-up", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "antigravity-subagents-guard-"));
    temporary.push(dir);
    const emitted: ProviderEvent[] = [];
    const manager = new SubagentManager("root", dir, dir, (event) => emitted.push(event));

    let parentId = "root";
    for (let depth = 1; depth <= MAX_SUBAGENT_DEPTH + 1; depth += 1) {
      const childId = `child-${depth}`;
      manager.registerLaunch(parentId, {
        childSessionId: childId,
        toolCallId: `call-${depth}`,
        title: `Worker ${depth}`,
        cwd: dir,
      });
      parentId = childId;
    }

    const opened = emitted.filter(
      (event): event is Extract<ProviderEvent, { type: "session.opened" }> =>
        event.type === "session.opened",
    );
    expect(opened.map((event) => event.sessionId)).toEqual(
      Array.from({ length: MAX_SUBAGENT_DEPTH }, (_, i) => `child-${i + 1}`),
    );
    expect(opened[0]?.capabilities).toEqual(["session.subsession"]);
    expect(opened[MAX_SUBAGENT_DEPTH - 2]?.capabilities).toEqual(["session.subsession"]);
    expect(opened[MAX_SUBAGENT_DEPTH - 1]?.capabilities).toEqual([]);

    // Killed parent must not spawn a late nested child.
    manager.applyControlAction({ kind: "kill", conversationIds: ["child-1"] });
    const countBeforeLateSpawn = emitted.length;
    manager.registerLaunch("child-1", {
      childSessionId: "late-nested",
      toolCallId: "call-late",
      cwd: dir,
    });
    expect(
      emitted
        .slice(countBeforeLateSpawn)
        .some((event) => event.type === "session.opened" && event.sessionId === "late-nested"),
    ).toBe(false);

    // Teardown closes deepest children before their parents.
    manager.close();
    const closedIds = emitted
      .filter(
        (event): event is Extract<ProviderEvent, { type: "session.closed" }> =>
          event.type === "session.closed",
      )
      .map((event) => event.sessionId);
    expect(closedIds).toEqual(
      Array.from({ length: MAX_SUBAGENT_DEPTH }, (_, i) => `child-${MAX_SUBAGENT_DEPTH - i}`),
    );

    // Closed manager never opens new children.
    manager.registerLaunch("root", {
      childSessionId: "after-close",
      toolCallId: "call-after-close",
      cwd: dir,
    });
    expect(
      emitted.some((event) => event.type === "session.opened" && event.sessionId === "after-close"),
    ).toBe(false);
  });
});
