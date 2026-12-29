import { execFileSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pino from "pino";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { compileDirectoryPlugin, compilePlugin } from "../compiler.js";
import { readPluginManifest } from "../manifest.js";
import { PluginRuntime } from "../runtime.js";
import { createTestSessionHost } from "../test-fixtures/test-session-host.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { loadConfig } from "../../config.js";
import {
  BuiltinPluginLoader,
  builtinPlugins,
  optionalBundledPlugins,
  prebuildBuiltinPlugin,
  resolveBuiltinPluginsRoot,
  retiredBundledPlugins,
} from "./index.js";
import { capabilitiesRpc } from "../../../../../../plugins/device-preview/shared/contracts.js";
import { getStateRpc as evolutionGetStateRpc } from "../../../../../../plugins/product-evolution/shared/contracts.js";

import {
  listRunsRpc,
  getRunRpc,
  createRunRpc,
} from "../../../../../../plugins/multi-agent-orchestration/shared/contracts.js";

const roots: string[] = [];

test("orchestration builds outside the monorepo without workspace dependencies", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "standalone-orchestration-"));
  roots.push(directory);
  await cp(path.join(resolveBuiltinPluginsRoot(), "multi-agent-orchestration"), directory, {
    recursive: true,
    filter: (source) => path.basename(source) !== "node_modules",
  });
  const bundles = await compilePlugin({
    server: path.join(directory, "index.server.ts"),
    client: path.join(directory, "index.client.tsx"),
  });
  expect(bundles.serverBundle).toBeTruthy();
  expect(bundles.clientBundle).toContain("topology");
});

test("standalone orchestration installs cleanly, loads both bundles, and validates DAGs before dispatch", async () => {
  const id = "multi-agent-orchestration";
  expect(builtinPlugins).not.toContain(id);
  expect(optionalBundledPlugins).not.toContain(id);
  expect(retiredBundledPlugins).toContain(id);
  const daemon = await createTestPaseoDaemon({
    agentClients: createTestAgentClients(),
    daemonVersion: "1.6.5",
    pluginsEnabled: true,
    builtinPlugins: new BuiltinPluginLoader(resolveBuiltinPluginsRoot(), [], [], [], [id]),
  });
  const client = new DaemonClient({
    url: "ws://127.0.0.1:" + daemon.port + "/ws",
    appVersion: "1.6.5",
  });
  try {
    vi.stubEnv("PASEO_HOME", daemon.paseoHome);
    await client.connect();
    expect(await client.listPlugins()).toEqual([]);
    await client.installPluginSource({
      source: path.join(resolveBuiltinPluginsRoot(), id),
    });
    expect(await client.listPlugins()).toMatchObject([{ id, enabled: true, status: "running" }]);
    const initial = await client.invokePluginRpc(id, listRunsRpc.name, {
      workspaceId: "test-only",
    });
    expect(listRunsRpc.output.parse(initial)).toEqual({ runs: [] });
    await expect(
      client.invokePluginRpc(id, createRunRpc.name, {
        title: "cycle",
        autoStart: false,
        tasks: [{ slug: "self", title: "self", prompt: "noop", dependsOn: ["self"] }],
      }),
    ).rejects.toThrow(/cycle/i);
    const cwd = await mkdtemp(path.join(os.tmpdir(), "orch-project-"));
    roots.push(cwd);
    const parent = await client.createAgent({ provider: "codex", cwd, modeId: "default" });
    await client.sendMessage(parent.id, ">> model:codex/gpt-5.4-mini Say hello");
    await expect
      .poll(
        async () => {
          const result = await client.invokePluginRpc(id, listRunsRpc.name, {
            coordinatorAgentId: parent.id,
          });
          const run = listRunsRpc.output.parse(result).runs[0];
          if (!run) return null;
          const details = await client.invokePluginRpc(id, getRunRpc.name, { runId: run.id });
          const snapshot = getRunRpc.output.parse(details).snapshot;
          return {
            status: run.status,
            error: snapshot?.tasks[0]?.latestError,
            worker: snapshot?.dispatches[0]?.agentId,
          };
        },
        { timeout: 10000 },
      )
      .toMatchObject({ status: "completed", error: null, worker: expect.any(String) });
    await expect
      .poll(
        async () => {
          const history = await client.fetchAgentTimeline(parent.id, { projection: "projected" });
          return history.entries.filter((e) => e.item.type === "plugin").map((e) => e.item);
        },
        { timeout: 10_000 },
      )
      .toMatchObject([{ kind: "orch-run-card", data: { status: "completed" } }]);
  } finally {
    vi.unstubAllEnvs();
    await client.close();
    await daemon.close();
  }
}, 90_000);

test("installing standalone clawmuse-multi-agent-orchestration removes a retired bundled copy so normal chats never hit orch_delegate_inline collisions", async () => {
  const bundledId = "multi-agent-orchestration";
  const standaloneId = "clawmuse-multi-agent-orchestration";
  const standaloneDir = await mkdtemp(path.join(os.tmpdir(), "standalone-orch-install-"));
  roots.push(standaloneDir);
  await cp(path.join(resolveBuiltinPluginsRoot(), bundledId), standaloneDir, {
    recursive: true,
    filter: (source) => path.basename(source) !== "node_modules",
  });
  const manifestPath = path.join(standaloneDir, "paseo-plugin.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
  await writeFile(manifestPath, JSON.stringify({ ...manifest, id: standaloneId }));

  const daemon = await createTestPaseoDaemon({
    agentClients: createTestAgentClients(),
    daemonVersion: "1.6.5",
    pluginsEnabled: true,
    builtinPlugins: new BuiltinPluginLoader(resolveBuiltinPluginsRoot(), [], [], [], [bundledId]),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "1.6.5",
  });
  try {
    vi.stubEnv("PASEO_HOME", daemon.paseoHome);
    await client.connect();
    // Simulate a legacy host that previously enabled the retired bundled copy.
    await client.installPluginSource({
      source: path.join(resolveBuiltinPluginsRoot(), bundledId),
    });
    expect(await client.listPlugins()).toMatchObject([
      { id: bundledId, enabled: true, status: "running" },
    ]);

    const cwd = await mkdtemp(path.join(os.tmpdir(), "orch-chat-"));
    roots.push(cwd);
    const agent = await client.createAgent({ provider: "codex", cwd, modeId: "default" });
    await client.sendMessage(agent.id, "Basic chat before installing standalone copy");

    await client.installPluginSource({ source: standaloneDir });
    expect(await client.listPlugins()).toMatchObject([
      { id: standaloneId, enabled: true, status: "running" },
    ]);

    // Existing idle chat reloads its plugin session without hitting orch_delegate_inline collision.
    await client.sendMessage(agent.id, "Basic chat after installing standalone copy");
  } finally {
    vi.unstubAllEnvs();
    await client.close();
    await daemon.close();
  }
}, 90_000);

test("product evolution is optional, compiles cleanly, and serves state RPC without invoking models", async () => {
  expect(builtinPlugins).not.toContain("product-evolution");
  expect(optionalBundledPlugins).toContain("product-evolution");
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "1.6.0",
    pluginsEnabled: true,
    builtinPlugins: new BuiltinPluginLoader(resolveBuiltinPluginsRoot(), [], ["product-evolution"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "1.6.0" });
  try {
    await client.connect();
    expect(await client.listPlugins()).toMatchObject([
      {
        id: "product-evolution",
        bundled: true,
        enabled: false,
        status: "disabled",
        setupScreen: "settings",
      },
    ]);
    await client.enablePlugin("product-evolution");
    const snapshot = await client.invokePluginRpc(
      "product-evolution",
      evolutionGetStateRpc.name,
      {},
    );
    expect(evolutionGetStateRpc.output.safeParse(snapshot).success).toBe(true);
    await client.disablePlugin("product-evolution");
    expect(await client.listPlugins()).toMatchObject([
      { id: "product-evolution", enabled: false, status: "disabled" },
    ]);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 30_000);

test("device preview installs cleanly as a standalone plugin and its RPC lifecycle works without a host SDK", async () => {
  expect(builtinPlugins).not.toContain("device-preview");
  expect(optionalBundledPlugins).not.toContain("device-preview");
  expect(retiredBundledPlugins).toContain("device-preview");
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "1.4.4",
    pluginsEnabled: true,
    builtinPlugins: new BuiltinPluginLoader(
      resolveBuiltinPluginsRoot(),
      [],
      [],
      [],
      ["device-preview"],
    ),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "1.4.4" });
  try {
    await client.connect();
    expect(await client.listPlugins()).toEqual([]);
    await client.installPluginSource({
      source: path.join(resolveBuiltinPluginsRoot(), "device-preview"),
    });
    expect(await client.listPlugins()).toMatchObject([
      { id: "device-preview", enabled: true, status: "running" },
    ]);
    const capabilities = await client.invokePluginRpc("device-preview", capabilitiesRpc.name, {});
    expect(capabilitiesRpc.output.safeParse(capabilities).success).toBe(true);
    await expect(
      client.invokePluginRpc("device-preview", "device-preview.start", {
        platform: "android",
        deviceId: "a;shutdown",
        quality: "balanced",
      }),
    ).rejects.toThrow();
    await expect(
      client.invokePluginRpc("device-preview", "device-preview.frame", {
        operationId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      }),
    ).rejects.toThrow("预览操作不存在或已过期");
    await client.disablePlugin("device-preview");
    expect(await client.listPlugins()).toMatchObject([
      { id: "device-preview", enabled: false, status: "disabled" },
    ]);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 30_000);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(root: string, id: string, client = false): Promise<string> {
  const directory = path.join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({ id, requirements: { paseo: ">=0.9.2" } }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    "export default function contribute() { return () => {}; }",
  );
  if (client) {
    await writeFile(
      path.join(directory, "index.client.tsx"),
      "export default function contribute() { const marker = 'builtin-client-marker'; void marker; return () => {}; }",
    );
  }
  return directory;
}

const CONTRIBUTING_SERVER_SOURCE = `
import { z } from "zod";
export default function contribute(server) {
  server.registerProvider({
    id: "fixture-provider",
    label: "Fixture Provider",
    icon: "icon.svg",
    async connect() { throw new Error("unused"); },
  });
  server.registerUsageSource({
    id: "fixture-usage",
    label: "Fixture Usage",
    icon: "icon.svg",
    input: z.object({}),
    async discover() { return []; },
    async fetch() { throw new Error("unused"); },
  });
  server.registerTunnelProvider({
    id: "fixture-tunnel",
    label: "Fixture Tunnel",
    async status() { return { status: "available" }; },
    async open() {},
  });
  return () => {};
}`;

async function prebuiltFixture(client = false): Promise<{ id: string; directory: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-builtin-prebuilt-"));
  roots.push(root);
  return { id: "prebuilt", directory: await fixture(root, "prebuilt", client) };
}

async function contributingFixture(): Promise<{ id: string; directory: string }> {
  const plugin = await prebuiltFixture(true);
  const { directory } = plugin;
  await writeFile(path.join(directory, "index.server.ts"), CONTRIBUTING_SERVER_SOURCE);
  await writeFile(
    path.join(directory, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>',
  );
  return plugin;
}

/** A runtime that counts how often a built-in is handed to the compiler. */
function countingRuntime(plugin: { directory: string }) {
  const compiled: string[] = [];
  const runtime = new PluginRuntime(pino({ level: "silent" }), "0.9.2", {
    dataDirectory: path.join(path.dirname(plugin.directory), "data"),
    compileBuiltinSource: (directory, version, builtinId) => {
      compiled.push(directory);
      return compileDirectoryPlugin(directory, version, builtinId);
    },
    sessionHost: createTestSessionHost("0.9.2"),
  });
  onTestFinished(() => runtime.stopAll());
  return { runtime, compiled };
}

async function startAndDescribe(plugin: { id: string; directory: string }) {
  const { runtime, compiled } = countingRuntime(plugin);
  await runtime.startBuiltinPlugin(plugin);
  return {
    compiled,
    contributions: {
      catalog: runtime.catalog(),
      providers: runtime.getProviderRegistrations(plugin.id),
      usageSources: runtime.getUsageSourceRegistrations(plugin.id),
      tunnelProviders: runtime.getTunnelProviderRegistrations(plugin.id),
    },
  };
}

test("a prebuilt built-in contributes what its source does without reaching the compiler", async () => {
  const plugin = await contributingFixture();
  const fromSource = await startAndDescribe(plugin);

  await prebuildBuiltinPlugin(plugin, "0.9.2");
  const prebuilt = await startAndDescribe(plugin);

  expect(fromSource.compiled).toEqual([plugin.directory]);
  expect(prebuilt.compiled).toEqual([]);
  expect(prebuilt.contributions).toEqual(fromSource.contributions);
  expect(prebuilt.contributions.catalog[0]?.clientBundle).toContain("builtin-client-marker");
  expect(prebuilt.contributions.providers.map(({ id }) => id)).toEqual(["fixture-provider"]);
  expect(prebuilt.contributions.usageSources.map(({ id }) => id)).toEqual(["fixture-usage"]);
  expect(prebuilt.contributions.tunnelProviders.map(({ id }) => id)).toEqual(["fixture-tunnel"]);
});

test.each([
  { name: "truncated", contents: '{"serverBundle":', error: /Invalid prebuilt plugin bundle/ },
  { name: "misshapen", contents: "{}", error: /Invalid prebuilt plugin bundle/ },
  {
    name: "unrunnable",
    contents: JSON.stringify({ serverBundle: "(function(", clientBundle: null }),
    error: SyntaxError,
  },
])("a $name prebuilt bundle fails instead of compiling the source", async (prebuilt) => {
  const plugin = await prebuiltFixture();
  await writeFile(path.join(plugin.directory, "paseo-plugin.bundles.json"), prebuilt.contents);
  const { runtime, compiled } = countingRuntime(plugin);

  await expect(runtime.startBuiltinPlugin(plugin)).rejects.toThrow(prebuilt.error);
  expect(compiled).toEqual([]);
  expect(runtime.catalog()).toEqual([]);
});

test.each([
  {
    name: "an unsatisfied requirement",
    manifest: { id: "prebuilt", requirements: { paseo: ">=99.0.0" } },
    error: /99\.0\.0/,
  },
  {
    name: "another plugin's ID",
    manifest: { id: "other", requirements: { paseo: ">=0.9.2" } },
    error: /Built-in plugin prebuilt has manifest ID other/,
  },
])("a prebuilt built-in with $name is rejected like a compiled one", async (invalid) => {
  const plugin = await prebuiltFixture();
  await prebuildBuiltinPlugin(plugin, "0.9.2");
  await writeFile(
    path.join(plugin.directory, "paseo-plugin.json"),
    JSON.stringify(invalid.manifest),
  );
  const { runtime, compiled } = countingRuntime(plugin);

  await expect(runtime.startBuiltinPlugin(plugin)).rejects.toThrow(invalid.error);
  expect(compiled).toEqual([]);
});

test("a built-in without a server entry fails the build as it fails to start", async () => {
  const plugin = await prebuiltFixture(true);
  await rm(path.join(plugin.directory, "index.server.ts"));
  const { runtime } = countingRuntime(plugin);
  const needsServerEntry = /Built-in plugin prebuilt needs a server entry/;

  await expect(prebuildBuiltinPlugin(plugin, "0.9.2")).rejects.toThrow(needsServerEntry);
  await expect(runtime.startBuiltinPlugin(plugin)).rejects.toThrow(needsServerEntry);
});

test("starts every built-in at once and hands out publish turns in list order", async () => {
  const ids = ["first", "second", "third"];
  const gates = new Map(ids.map((id) => [id, Promise.withResolvers<void>()]));
  const begun: string[] = [];
  const published: string[] = [];
  const loading = new BuiltinPluginLoader("/builtin", ids).load(async ({ id }, publishTurn) => {
    begun.push(id);
    await gates.get(id)!.promise;
    await publishTurn;
    published.push(id);
  });

  expect(begun).toEqual(ids);
  gates.get("third")!.resolve();
  gates.get("second")!.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  expect(published).toEqual([]);
  gates.get("first")!.resolve();
  await loading;
  expect(published).toEqual(ids);
});

test("listed built-ins resolve to matching manifests and compile", async () => {
  const root = resolveBuiltinPluginsRoot();
  for (const id of [...builtinPlugins, ...optionalBundledPlugins]) {
    const directory = path.join(root, id);
    expect((await readPluginManifest(directory)).id).toBe(id);
    const findEntry = async (names: string[]) => {
      for (const name of names) {
        const entry = path.join(directory, name);
        if ((await stat(entry).catch(() => null))?.isFile()) return entry;
      }
      return null;
    };
    const bundles = await compilePlugin({
      server: await findEntry(["index.server.ts", "index.server.tsx"]),
      client: await findEntry(["index.client.ts", "index.client.tsx"]),
    });
    expect(bundles.serverBundle).toBeTruthy();
  }
});

test("official conversation plugins default on, persist opt-outs, and follow the global switch", async () => {
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "1.1.0",
    builtinPlugins: new BuiltinPluginLoader(
      undefined,
      [],
      [],
      ["usage-display", "prompt-prediction"],
    ),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "1.1.0" });
  try {
    await client.connect();
    expect(await client.listPlugins()).toMatchObject([
      { id: "prompt-prediction", bundled: true, enabled: true, status: "running" },
      { id: "usage-display", bundled: true, enabled: true, status: "running" },
    ]);
    expect(await client.getPluginCatalog()).toEqual([]);
    await expect(client.removePlugin("usage-display")).rejects.toThrow(/disable/i);
    await client.disablePlugin("usage-display");
    await client.disablePlugin("prompt-prediction");
    expect((await client.getDaemonConfig()).config).toMatchObject({
      plugins: { "usage-display": { enabled: false } },
      metadataGeneration: { promptPredictions: false },
    });
    expect(loadConfig(daemon.paseoHome, { env: {} })).toMatchObject({
      plugins: { "usage-display": { enabled: false } },
      metadataGeneration: { promptPredictions: false },
    });
    expect(await client.getPluginSourceStatus()).toEqual([]);
    expect(await client.previewPluginUpdates()).toEqual([]);
    await client.patchDaemonConfig({ pluginsEnabled: false });
    await client.enablePlugin("usage-display");
    expect(await client.listPlugins()).toMatchObject([
      { id: "prompt-prediction", enabled: false, status: "disabled" },
      { id: "usage-display", enabled: true, status: "disabled" },
    ]);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect(await client.listPlugins()).toMatchObject([
      { id: "prompt-prediction", enabled: false, status: "disabled" },
      { id: "usage-display", enabled: true, status: "running" },
    ]);
    await client.enablePlugin("prompt-prediction");
    expect((await client.getDaemonConfig()).config.metadataGeneration.promptPredictions).toBe(true);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("official translation is disabled by default and only applies after explicit model configuration", async () => {
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "1.5.5",
    pluginsEnabled: true,
    builtinPlugins: new BuiltinPluginLoader(
      resolveBuiltinPluginsRoot(),
      [],
      ["conversation-translation"],
    ),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "1.5.5",
  });
  const pluginId = "conversation-translation";
  try {
    await client.connect();
    expect(await client.listPlugins()).toMatchObject([
      {
        id: pluginId,
        bundled: true,
        enabled: false,
        status: "disabled",
        setupScreen: "translation",
      },
    ]);
    expect(await client.getPluginCatalog()).toEqual([]);
    expect(
      await daemon.daemon.agentManager.transformUserPrompt({
        agentId: "translation-test",
        prompt: "Hello",
      }),
    ).toBe("Hello");
    await expect(
      client.invokePluginRpc(pluginId, "translation.reply", { text: "Hello" }),
    ).rejects.toThrow();
    await expect(client.removePlugin(pluginId)).rejects.toThrow(/disable/i);
    await client.enablePlugin(pluginId);
    expect((await client.getPluginCatalog()).map(({ id }) => id)).toEqual([pluginId]);
    const initial = await client.invokePluginRpc(pluginId, "settings.translation.read", {});
    expect(initial).toMatchObject({ status: "ready", values: { provider: "", model: "" } });
    // Enabled but unconfigured must not invoke a CLI (even when no CLI account is available).
    expect(await client.invokePluginRpc(pluginId, "translation.reply", { text: "Hello" })).toEqual({
      text: "Hello",
    });
    expect(
      await daemon.daemon.agentManager.transformUserPrompt({
        agentId: "translation-test",
        prompt: "Hello",
      }),
    ).toBe("Hello");
    await client.invokePluginRpc(pluginId, "settings.translation.write", {
      revision: z.object({ revision: z.string() }).parse(initial).revision,
      values: { provider: "codex", model: "user-selected-model" },
    });
    expect(
      await daemon.daemon.agentManager.transformUserPrompt({
        agentId: "translation-test",
        prompt: "Hello",
      }),
    ).toContain("Respond in English");
    await client.disablePlugin(pluginId);
    expect(await client.getPluginCatalog()).toEqual([]);
    expect(
      await daemon.daemon.agentManager.transformUserPrompt({
        agentId: "translation-test",
        prompt: "Hello",
      }),
    ).toBe("Hello");
    await expect(
      client.invokePluginRpc(pluginId, "translation.reply", { text: "Hello" }),
    ).rejects.toThrow();
    await client.patchDaemonConfig({ pluginsEnabled: false });
    expect(await client.enablePlugin(pluginId)).toMatchObject({
      enabled: true,
      status: "disabled",
    });
    expect(await client.getPluginCatalog()).toEqual([]);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.reloadPlugin(pluginId);
    expect(await client.invokePluginRpc(pluginId, "settings.translation.read", {})).toMatchObject({
      values: { provider: "codex", model: "user-selected-model" },
    });
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("listed client bundle is published while plugins are disabled; unlisted directory is inert", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-builtin-fixture-"));
  roots.push(root);
  await fixture(root, "listed", true);
  await fixture(root, "unlisted", true);
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["listed"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  try {
    await client.connect();
    expect(await client.listPlugins()).toEqual([]);
    const catalog = await client.getPluginCatalog();
    expect(catalog.map(({ id }) => id)).toEqual(["listed"]);
    expect(catalog[0]?.clientBundle).toContain("builtin-client-marker");
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("a repeated catalog fetch leaves out the client bundle the client already holds", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-builtin-catalog-cache-"));
  roots.push(root);
  const directory = await fixture(root, "large", true);
  // About the size of a real plugin client bundle.
  await writeFile(
    path.join(directory, "index.client.tsx"),
    `const payload = ${JSON.stringify("x".repeat(1_000_000))};
export default function contribute() { void payload; return () => {}; }`,
  );
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["large"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  const responseBytes: number[] = [];
  const unsubscribe = client.subscribeRawMessages((message) => {
    if (message.type === "plugin.catalog.get.response") {
      responseBytes.push(JSON.stringify(message).length);
    }
  });
  try {
    await client.connect();
    const first = await client.getPluginCatalog();
    const second = await client.getPluginCatalog();

    expect(second).toEqual(first);
    expect(second[0]?.clientBundle).toContain("x".repeat(1_000_000));
    expect(responseBytes).toHaveLength(2);
    expect(responseBytes[0]).toBeGreaterThan(1_000_000);
    expect(responseBytes[1]).toBeLessThan(500);
  } finally {
    unsubscribe();
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("directory, Git, and npm installs reject a reserved ID", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-builtin-install-"));
  roots.push(root);
  const directory = await fixture(root, "reserved");
  const gitDirectory = await fixture(root, "git-source");
  await writeFile(
    path.join(gitDirectory, "paseo-plugin.json"),
    JSON.stringify({ id: "reserved", requirements: { paseo: ">=0.9.2" } }),
  );
  execFileSync("git", ["init", "-q", gitDirectory]);
  execFileSync("git", [
    "-C",
    gitDirectory,
    "-c",
    "user.name=Paseo Tests",
    "-c",
    "user.email=paseo@example.test",
    "add",
    ".",
  ]);
  execFileSync("git", [
    "-C",
    gitDirectory,
    "-c",
    "user.name=Paseo Tests",
    "-c",
    "user.email=paseo@example.test",
    "commit",
    "-qm",
    "fixture",
  ]);
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["reserved"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  try {
    await client.connect();
    await expect(client.installDirectoryPlugin(directory)).rejects.toThrow(
      /reserved for a built-in/,
    );
    await expect(
      client.installPluginSource({ source: pathToFileURL(gitDirectory).href }),
    ).rejects.toThrow(/reserved for a built-in/);
    await expect(
      client.installPluginSource({ source: "npm:unused-fixture", id: "reserved" }),
    ).rejects.toThrow(/reserved for a built-in/);
    // "paseo/<panel>" names Paseo's own panels, so no plugin can take the id.
    await expect(client.installDirectoryPlugin(gitDirectory, "paseo")).rejects.toThrow(
      /reserved for Paseo/,
    );
    await expect(
      client.installPluginSource({ source: "npm:unused-fixture", id: "paseo" }),
    ).rejects.toThrow(/reserved for Paseo/);
    expect(await client.listPlugins()).toEqual([]);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);
