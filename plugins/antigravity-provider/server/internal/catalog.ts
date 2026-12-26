import { createHash } from "node:crypto";
import type {
  ProviderCatalog,
  ProviderLaunch,
  ProviderModel,
  ProviderMode,
  ProviderStatus,
} from "@getpaseo/plugin/server/provider";
import { probe } from "./process.js";
import { AntigravityError } from "./wire.js";

export const DEFAULT_STATUS_CACHE_TTL_MS = 5 * 60_000;
const MAX_STATUS_CACHE_ENTRIES = 16;

export interface StatusProbeOptions {
  now?: () => number;
  ttlMs?: number;
}

export interface StatusProbe {
  getStatus(launch: ProviderLaunch): Promise<ProviderStatus>;
  invalidate(launch: ProviderLaunch): void;
}

export type AntigravityModeId = "default" | "accept-edits" | "auto" | "plan" | "full-access";

export const DEFAULT_MODE: AntigravityModeId = "default";

// Bump whenever mode metadata (permissionTier/icons/modes) changes so disk-cached catalogs refresh.
const MODE_CATALOG_CACHE_VERSION = "mode-tiers:3";

// ACP modes carry no permission tier, and constrained agents cannot launch an unclassified mode.
// As of agy 1.5.25, plan only adds planning instructions: it asks before edits and commands like
// default does and runs them once approved, so it is "safe" rather than the read-only "planning".
// auto is "dangerous" because it writes files outside the workspace without asking, while staying
// attended (isUnattended: false) with neutral display color so warning color remains reserved for
// unattended full-access.
export const modes: readonly ProviderMode[] = [
  {
    id: "default",
    icon: "Shield",
    colorTier: "safe",
    permissionTier: "safe",
    label: "Default",
    description: "Asks for permission before running shell commands or editing files.",
  },
  {
    id: "accept-edits",
    icon: "ShieldPlus",
    colorTier: "moderate",
    permissionTier: "moderate",
    label: "Accept edits",
    description: "Automatically approves file edits and asks before running shell commands.",
  },
  {
    id: "auto",
    icon: "ShieldAlert",
    permissionTier: "dangerous",
    isUnattended: false,
    label: "Auto",
    description: "Automatically executes actions within Antigravity's autonomous policy.",
  },
  {
    id: "plan",
    icon: "ShieldEllipsis",
    colorTier: "planning",
    permissionTier: "safe",
    label: "Plan",
    description: "Plans carefully before executing a task.",
  },
  {
    id: "full-access",
    icon: "ShieldOff",
    colorTier: "dangerous",
    permissionTier: "dangerous",
    label: "Full access",
    description: "Automatically approves all tool calls and shell commands without asking.",
    isUnattended: true,
  },
];

export function antigravityLoadReplayEndsAtResponse(
  agentInfo: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  if (agentInfo?.name !== "Antigravity ACP Server" || typeof agentInfo.version !== "string") {
    return false;
  }
  // Accept optional semver prerelease/build suffix (e.g. 1.5.30-beta.1) as well as bare x.y.z.
  const version = /^(\d+)\.(\d+)\.(\d+)(?:[-+].+)?$/.exec(agentInfo.version);
  if (!version) return false;
  const [, major, minor, patch] = version.map(Number);
  return major! > 1 || (major === 1 && (minor! > 5 || (minor === 5 && patch! >= 15)));
}

export function launchCacheKey(launch: ProviderLaunch, credential?: unknown): string {
  const env = Object.entries(launch.env).sort(([left], [right]) => left.localeCompare(right));
  return createHash("sha256")
    .update(
      JSON.stringify(
        credential === undefined
          ? [MODE_CATALOG_CACHE_VERSION, launch.command, launch.args, env]
          : [MODE_CATALOG_CACHE_VERSION, launch.command, launch.args, env, credential],
      ),
    )
    .digest("hex");
}

export function inferModelContextWindowMaxTokens(
  modelId: string | null | undefined,
): number | undefined {
  if (!modelId) return undefined;
  const normalized = modelId.trim().toLowerCase();
  if (normalized.startsWith("gemini-")) return 1_048_576;
  if (normalized.startsWith("claude-")) return 200_000;
  if (normalized.startsWith("gpt-oss-")) return 131_072;
  return undefined;
}

export async function getCatalog(launch: ProviderLaunch, cwd?: string): Promise<ProviderCatalog> {
  const output = await probe({ launch, args: ["models"], cwd });
  const models: ProviderModel[] = [];
  for (const line of output.trim().split(/\r?\n/)) {
    const [id, label, ...extra] = line.split("\t");
    if (!id || !label || extra.length > 0)
      throw new AntigravityError("Invalid `agy models` output", "INVALID_CATALOG");
    if (models.some((model) => model.id === id))
      throw new AntigravityError(`Duplicate Antigravity model: ${id}`, "INVALID_CATALOG");
    const contextWindowMaxTokens = inferModelContextWindowMaxTokens(id);
    const isFirst = models.length === 0;
    models.push({
      id,
      label,
      ...(isFirst ? { isDefault: true } : {}),
      ...(contextWindowMaxTokens !== undefined ? { contextWindowMaxTokens } : {}),
    });
  }
  return {
    models,
    modes,
    thinkingOptions: [],
    ...(models[0] ? { defaultModel: models[0].id } : {}),
    defaultMode: DEFAULT_MODE,
  };
}

export async function getStatus(launch: ProviderLaunch): Promise<ProviderStatus> {
  try {
    const version = (await probe({ launch, args: ["--version"] })).trim();
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match)
      return {
        available: false,
        diagnostic: "Could not read the Antigravity version. Update `agy` to 1.1.15 or later.",
      };
    const [, major, minor, patch] = match.map(Number);
    const supported = major > 1 || (major === 1 && (minor > 1 || (minor === 1 && patch >= 15)));
    if (!supported)
      return {
        available: false,
        diagnostic: `Antigravity ${version} is unsupported. Update \`agy\` to 1.1.15 or later.`,
      };
    await getCatalog(launch);
    return { available: true };
  } catch (error) {
    if (!(error instanceof AntigravityError)) throw error;
    return { available: false, diagnostic: error.message };
  }
}

export function createStatusProbe(options: StatusProbeOptions = {}): StatusProbe {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? DEFAULT_STATUS_CACHE_TTL_MS;
  const positiveCache = new Map<string, number>();
  const inFlight = new Map<string, Promise<ProviderStatus>>();

  function rememberAvailable(key: string, currentTime: number): void {
    if (ttlMs <= 0) return;
    for (const [entryKey, expiresAt] of positiveCache) {
      if (currentTime >= expiresAt) positiveCache.delete(entryKey);
    }
    positiveCache.delete(key);
    if (positiveCache.size >= MAX_STATUS_CACHE_ENTRIES) {
      const oldest = positiveCache.keys().next().value;
      if (oldest !== undefined) positiveCache.delete(oldest);
    }
    positiveCache.set(key, currentTime + ttlMs);
  }

  return {
    getStatus(launch) {
      const key = launchCacheKey(launch);
      const currentTime = now();
      const expiresAt = positiveCache.get(key);
      if (expiresAt !== undefined) {
        if (currentTime < expiresAt) return Promise.resolve({ available: true });
        positiveCache.delete(key);
      }
      const existing = inFlight.get(key);
      if (existing) return existing;
      const pending = getStatus(launch)
        .then((status) => {
          if (status.available) rememberAvailable(key, now());
          else positiveCache.delete(key);
          return status;
        })
        .finally(() => {
          inFlight.delete(key);
        });
      inFlight.set(key, pending);
      return pending;
    },
    invalidate(launch) {
      positiveCache.delete(launchCacheKey(launch));
    },
  };
}

export function splitModelEffort(model: string) {
  const match = /^(.*)-(xhigh|high|medium|low|minimal)$/.exec(model);
  return match ? { model: match[1], effort: match[2] } : null;
}

export function resolveModelSelection(
  model: string | undefined,
  thinkingOption: string | undefined,
  catalog: ProviderCatalog,
) {
  if (!model || catalog.models.some((option) => option.id === model))
    return { model, thinkingOption };
  // ACP exposes model and effort separately. The CLI fallback lists the same pair as one ID.
  const combined =
    thinkingOption && catalog.models.find((option) => option.id === model + "-" + thinkingOption);
  if (combined) return { model: combined.id, thinkingOption: undefined };
  const parts = splitModelEffort(model);
  const base = parts ? catalog.models.find((option) => option.id === parts.model) : undefined;
  if (!base || !parts) return { model, thinkingOption };
  const legacyEffort = base.thinkingOptions?.some((option) => option.id === parts.effort)
    ? parts.effort
    : undefined;
  return { model: base.id, thinkingOption: thinkingOption ?? legacyEffort };
}

export function validateSelection(
  config: { model?: string; mode?: string; thinkingOption?: string },
  catalog: ProviderCatalog,
): void {
  const model = catalog.models.find(
    (option) => option.id === (config.model ?? catalog.defaultModel),
  );
  if (config.model && !model)
    throw new AntigravityError("Unknown Antigravity model: " + config.model, "INVALID_MODEL");
  if (config.mode && !catalog.modes.some((mode) => mode.id === config.mode))
    throw new AntigravityError("Unknown Antigravity mode: " + config.mode, "INVALID_MODE");
  if (
    config.thinkingOption &&
    !(model?.thinkingOptions ?? catalog.thinkingOptions ?? []).some(
      (option) => option.id === config.thinkingOption,
    )
  ) {
    throw new AntigravityError(
      "This Antigravity model does not support the selected thinking option",
      "UNSUPPORTED_THINKING",
    );
  }
}
