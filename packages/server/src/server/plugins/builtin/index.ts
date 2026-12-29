import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  conversationPluginIds,
  type ConversationPluginId,
} from "@getpaseo/protocol/conversation-plugins";
import { z } from "zod";

import { compileDirectoryPlugin } from "../compiler.js";
import { readDaemonPluginManifest } from "../manifest.js";
import { startInPublishOrder } from "../publish-order.js";

export const builtinPlugins = [
  "antigravity-provider",
  "claude-usage-source",
  "cloudflared-tunnel",
  "codex-usage-source",
  "copilot-usage-source",
  "cursor-usage-source",
  "fx-provider",
  "goose-provider",
  "grok-usage-source",
  "hermes-provider",
  "hoplite-provider",
  "kimi-usage-source",
  "minimax-usage-source",
  "mistral-vibe-provider",
  "muse-provider",
  "omp-usage-source",
  "opencode-go-usage-source",
  "openrouter-host-usage-source",
  "tailscale-funnel",
  "worktree-include",
  "zai-usage-source",
] as const;

export const optionalBundledPlugins = [
  "conversation-translation",
  "capacity-retry",
  "product-evolution",
] as const;

/**
 * Official plugins formerly shipped in `optionalBundledPlugins` that now distribute exclusively
 * through the ClawMuse plugin registry. Existing hosts with an active legacy bundled entry keep
 * their relocated path until replaced by the registry package; new hosts never see a bundled copy
 * and their IDs are no longer reserved.
 */
export const retiredBundledPlugins = ["device-preview", "multi-agent-orchestration"] as const;

/**
 * Counterpart mapping between retired bundled plugin IDs and their ClawMuse Registry standalone
 * packages, used to prune duplicate legacy entries and keep only one copy active per host.
 */
export interface BundledPluginCounterpart {
  readonly bundledId: (typeof retiredBundledPlugins)[number];
  readonly standaloneId: string;
  readonly registryId: string;
}

export const bundledPluginCounterparts: readonly BundledPluginCounterpart[] = [
  {
    bundledId: "multi-agent-orchestration",
    standaloneId: "clawmuse-multi-agent-orchestration",
    registryId: "clawmuse/multi-agent-orchestration",
  },
  {
    bundledId: "device-preview",
    standaloneId: "clawmuse-device-preview",
    registryId: "clawmuse/device-preview",
  },
];

export function resolveBuiltinPluginsRoot(moduleUrl: string | URL = import.meta.url): string {
  const moduleDir = path.dirname(fileURLToPath(moduleUrl));
  const archiveSegment = `${path.sep}app.asar${path.sep}`;
  const archiveIndex = moduleDir.indexOf(archiveSegment);
  if (archiveIndex !== -1) {
    // esbuild runs outside Electron's filesystem shim and cannot read archive entries.
    return path.join(moduleDir.slice(0, archiveIndex), "builtin-plugins");
  }
  const candidates = [
    path.resolve(moduleDir, "..", "..", "..", "builtin-plugins"),
    path.resolve(moduleDir, "..", "..", "..", "..", "..", "..", "plugins"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

export interface BuiltinPlugin {
  id: string;
  directory: string;
}

export class BuiltinPluginLoader {
  readonly ids: ReadonlySet<string>;
  readonly optional: ReadonlyMap<string, string>;
  readonly retired: ReadonlyMap<string, string>;
  readonly conversation: ReadonlySet<ConversationPluginId>;
  readonly conversationDirectory = path.dirname(fileURLToPath(import.meta.url));

  constructor(
    private readonly root = resolveBuiltinPluginsRoot(),
    private readonly list: readonly string[] = builtinPlugins,
    optional: readonly string[] = list === builtinPlugins ? optionalBundledPlugins : [],
    conversation: readonly ConversationPluginId[] = list === builtinPlugins
      ? conversationPluginIds
      : [],
    retired: readonly string[] = list === builtinPlugins ? retiredBundledPlugins : [],
  ) {
    this.ids = new Set([...list, ...optional, ...conversation]);
    this.optional = new Map(optional.map((id) => [id, path.join(root, id)]));
    this.retired = new Map(retired.map((id) => [id, path.join(root, id)]));
    this.conversation = new Set(conversation);
  }

  async load(
    start: (plugin: BuiltinPlugin, publishTurn: Promise<unknown>) => Promise<void>,
  ): Promise<void> {
    await startInPublishOrder({
      items: this.list,
      start: (id, publishTurn) => start({ id, directory: path.join(this.root, id) }, publishTurn),
    });
  }
}

const PREBUILT_BUNDLES_FILENAME = "paseo-plugin.bundles.json";
const PrebuiltBundlesSchema = z.strictObject({
  serverBundle: z.string().min(1),
  clientBundle: z.string().nullable(),
});

/** Compiles a built-in ahead of time, so a daemon running this output never has to. */
export async function prebuildBuiltinPlugin(plugin: BuiltinPlugin, version: string): Promise<void> {
  const { serverBundle, clientBundle } = await compileBuiltin({
    plugin,
    version,
    compileSource: compileDirectoryPlugin,
  });
  await writeFile(
    path.join(plugin.directory, PREBUILT_BUNDLES_FILENAME),
    JSON.stringify({ serverBundle, clientBundle }),
  );
}

interface BuiltinSource {
  plugin: BuiltinPlugin;
  version: string;
  compileSource: typeof compileDirectoryPlugin;
}

/** A directory plugin may be client-only. A built-in always has a server entry. */
async function compileBuiltin({ plugin, version, compileSource }: BuiltinSource) {
  const compiled = await compileSource(plugin.directory, version, plugin.id);
  const { serverBundle } = compiled;
  if (!serverBundle) throw new Error(`Built-in plugin ${plugin.id} needs a server entry`);
  return { ...compiled, serverBundle };
}

/** Built output carries prebuilt bundles. A source checkout does not, so it compiles. */
export async function loadBuiltinPlugin(input: BuiltinSource) {
  const { plugin, version } = input;
  const bundles = await readPrebuiltBundles(plugin.directory);
  if (!bundles) return compileBuiltin(input);
  const manifest = await readDaemonPluginManifest({
    directory: plugin.directory,
    version,
    builtinId: plugin.id,
  });
  return { ...bundles, manifest };
}

async function readPrebuiltBundles(
  directory: string,
): Promise<z.infer<typeof PrebuiltBundlesSchema> | null> {
  const file = path.join(directory, PREBUILT_BUNDLES_FILENAME);
  let contents: string;
  try {
    contents = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return PrebuiltBundlesSchema.parse(JSON.parse(contents));
  } catch (cause) {
    throw new Error(`Invalid prebuilt plugin bundle: ${file}`, { cause });
  }
}
