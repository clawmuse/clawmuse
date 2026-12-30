import type { PluginSessionsRuntime } from "./agent-tools.js";
import type { PluginLifecycle } from "./lifecycle/index.js";
import path from "node:path";
import { stat, rm } from "node:fs/promises";
import type pino from "pino";
import type { ProviderInstallation, ProviderRegistration } from "@getpaseo/plugin/server/provider";
import type { HostedProviderRegistration } from "../agent/plugin-provider.js";
import {
  PluginIdSchema,
  type PluginLogEntry,
  type PluginListItem,
  type PluginSource,
  type PluginSourceStatusItem,
  type PluginSourceUpdateItem,
  type PluginUpdateSelection,
  type PluginUpdateProposal,
  type PluginUpdatePreview,
  type PluginUpdateResult,
} from "@getpaseo/protocol/messages";
import { parsePluginSourceReference } from "@getpaseo/protocol/plugin-source-reference";
import { assertPluginCompatibility } from "@getpaseo/protocol/plugin-requirements";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import {
  conversationPlugins,
  isConversationPluginEnabled,
  resolvePluginsEnabled,
  type ConversationPluginId,
} from "@getpaseo/protocol/conversation-plugins";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import { type ManagedPluginCandidate, ManagedPluginSources } from "./managed-source.js";
import { readPluginManifest } from "./manifest.js";
import { expandTilde } from "../../utils/path.js";
import { runPluginBuild } from "./preparation.js";
import {
  PluginRuntime,
  type PluginRpcCaller,
  type PluginWorktreeManagerRuntime,
} from "./runtime.js";
export type { PluginRpcCaller };
import type { PluginRuntimeSubscription } from "./runtime-subscription.js";
import {
  BuiltinPluginLoader,
  bundledPluginCounterparts,
  type BuiltinPlugin,
  type BundledPluginCounterpart,
} from "./builtin/index.js";
import { startInPublishOrder } from "./publish-order.js";
import type {
  PluginProviderInstallationMetadata,
  PluginProviderMetadata,
  PluginTunnelProviderMetadata,
  PluginUsageSourceMetadata,
} from "./plugin-process-protocol.js";
import type { RegisteredTunnelProvider, TunnelManager } from "../tunnels/index.js";
import { readPluginProviderIcon } from "./provider-icon.js";
import {
  type AgentUsageLookup,
  type ListUsageReportsOptions,
  type UsageObservation,
  UsageSourceRegistry,
  withoutLaunch,
} from "./usage-sources/index.js";
import type { UsageReportEntry } from "@getpaseo/protocol/messages";

const BUILTIN_PROVIDER_ID_SET: ReadonlySet<string> = new Set(BUILTIN_PROVIDER_IDS);

interface PluginRuntimePort {
  sessionAttachments?: PluginRuntime["sessionAttachments"];
  isToolPluginAvailable?: PluginRuntime["isToolPluginAvailable"];
  callTool?: PluginRuntime["callTool"];
  authentication?: PluginRuntime["authentication"];
  emit?: PluginLifecycle["emit"];
  hasHook?: (name: string) => boolean;
  authenticateAccess?: PluginRuntime["authenticateAccess"];
  checkAccessAdmitBefore?: PluginLifecycle["checkAccessAdmitBefore"];
  checkAccessPolicyBefore?: PluginLifecycle["checkAccessPolicyBefore"];
  checkAccessInvitationBefore?: PluginLifecycle["checkAccessInvitationBefore"];
  evaluatePermissionBefore?: PluginLifecycle["evaluatePermissionBefore"];
  checkAgentMessageBefore?: PluginLifecycle["checkAgentMessageBefore"];
  drainEvents?: PluginRuntime["drainEvents"];
  before?: PluginLifecycle["before"];
  wait?: PluginLifecycle["wait"];
  checkWorkspaceArchive?: PluginRuntime["checkWorkspaceArchive"];
  hasWorktreeManager?: PluginWorktreeManagerRuntime["hasWorktreeManager"];
  createWorktree?: PluginWorktreeManagerRuntime["createWorktree"];
  removeWorktree?: PluginWorktreeManagerRuntime["removeWorktree"];
  restoreWorktree?: PluginWorktreeManagerRuntime["restoreWorktree"];
  catalog: PluginRuntime["catalog"];
  invokeWithPermissions: PluginRuntime["invokeWithPermissions"];
  startSubscription: PluginRuntime["startSubscription"];
  getLogs(pluginId: string): PluginLogEntry[];
  clearLogs(pluginId: string): void;
  getProviderRegistrations?(pluginId: string): readonly PluginProviderMetadata[];
  getUsageSourceRegistrations(pluginId: string): readonly PluginUsageSourceMetadata[];
  getTunnelProviderRegistrations?(pluginId: string): readonly PluginTunnelProviderMetadata[];
  getTunnelProviderStatus?: PluginRuntime["getTunnelProviderStatus"];
  openTunnel?: PluginRuntime["openTunnel"];
  fetchUsage: PluginRuntime["fetchUsage"];
  discoverUsage: PluginRuntime["discoverUsage"];
  connectProvider: PluginRuntime["connectProvider"];
  getProviderCatalogCacheKey?: PluginRuntime["getProviderCatalogCacheKey"];
  getProviderStatus?: PluginRuntime["getProviderStatus"];
  callProviderInstance?: PluginRuntime["callProviderInstance"];
  inspectProviderInstallation?: PluginRuntime["inspectProviderInstallation"];
  checkProviderUpdates?: PluginRuntime["checkProviderUpdates"];
  updateProvider?: PluginRuntime["updateProvider"];
  validatePlugin?(path: string): Promise<void>;
  /** Publishes once `publishTurn` settles, or as soon as the plugin is ready without one. */
  startPlugin(
    pluginId: string,
    path: string,
    canPublish: () => boolean,
    publishTurn?: Promise<unknown>,
  ): Promise<void>;
  startBuiltinPlugin?(plugin: BuiltinPlugin, publishTurn: Promise<unknown>): Promise<void>;
  stopPluginById(pluginId: string): Promise<boolean>;
  stopAll(): Promise<void>;
  subscribe(listener: (pluginId: string, error?: string) => void): () => void;
  subscribeUnexpectedExit?(listener: (pluginId: string, reason: string) => void): () => void;
  bindPaseoSessionHost(sessionHost: Parameters<PluginRuntime["bindPaseoSessionHost"]>[0]): void;
}

/** How a plugin that starts as part of a group publishes. */
interface GroupStart {
  publishTurn: Promise<unknown>;
  announceProviders: () => void;
}

interface PluginServiceDependencies {
  authenticationOptions?: ConstructorParameters<
    typeof import("../authentication/index.js").AuthenticationService
  >[0];
  usageAgents?: AgentUsageLookup;
  tunnelManager?: TunnelManager;
  settingsDirectory?: string;
  dataDirectory: string;
  runtime?: PluginRuntimePort;
  managedSources?: ManagedPluginSources;
  builtinPlugins?: BuiltinPluginLoader;
  onRequiredPluginFailure?: (failure: { pluginId: string; reason: string }) => void;
}

function resolvePluginStatus(input: {
  enabled: boolean;
  globallyEnabled: boolean;
  running: boolean;
}): PluginListItem["status"] {
  if (!input.enabled || !input.globallyEnabled) return "disabled";
  return input.running ? "running" : "failed";
}

const USAGE_DISCOVERY_TTL_MS = 60_000;

export class PluginService {
  private readonly runtime: PluginRuntimePort;
  private readonly managedSources: ManagedPluginSources | null;
  private readonly builtinPluginIds: ReadonlySet<string>;
  private readonly builtinPlugins: BuiltinPluginLoader;
  private readonly logger: pino.Logger;
  private readonly errors = new Map<string, string>();
  /**
   * Restarts in progress. A restart stops the plugin before its replacement starts; a session refresh waits for it,
   * so the gap never reads as the plugin's removal. A restart that fails to start reads as one.
   */
  private readonly restarts = new Set<Promise<void>>();
  /** Restarts of required plugins in progress; pre-launch hooks wait so launches never skip a required plugin. */
  private readonly requiredRestarts = new Set<Promise<void>>();
  private readonly listeners = new Set<(pluginId: string) => void>();
  private readonly providers = new Map<string, HostedProviderRegistration>();
  private readonly usageSources: UsageSourceRegistry;
  private readonly usageSourceIdsByPlugin = new Map<string, string[]>();
  private readonly tunnelManager: TunnelManager | null;
  private readonly tunnelProviderIdsByPlugin = new Map<string, string[]>();
  private readonly providerIdsByPlugin = new Map<string, readonly string[]>();
  private readonly providerListeners = new Set<() => void>();
  private lifecycle = Promise.resolve();
  private globalStartsBlocked = true;
  private readonly pendingOperations = new Map<
    string,
    { kind: "disable" | "remove"; completion: Promise<void> }
  >();
  private started = false;
  private startupComplete = false;
  private stopping = false;
  private requiredFailureReported = false;
  private readonly settingsListeners = new Set<(pluginId: string, settingsId: string) => void>();

  constructor(
    logger: pino.Logger,
    private readonly configStore: DaemonConfigStore,
    private readonly daemonVersion: string,
    private readonly dependencies: PluginServiceDependencies,
  ) {
    this.logger = logger.child({ module: "plugin-service" });
    this.usageSources = new UsageSourceRegistry(
      Date.now,
      300_000,
      this.logger,
      dependencies.usageAgents,
      20_000,
      USAGE_DISCOVERY_TTL_MS,
      () => ({
        modes: this.configStore.get().usageMonitoring,
        providers: this.configStore.get().providers,
      }),
    );
    this.tunnelManager = dependencies.tunnelManager ?? null;
    this.runtime =
      dependencies.runtime ??
      new PluginRuntime(logger, daemonVersion, {
        authenticationOptions: dependencies.authenticationOptions,
        settingsDirectory: dependencies.settingsDirectory,
        dataDirectory: dependencies.dataDirectory,
        isPluginRequired: (pluginId) => this.isEnabledRequired(pluginId),
        onSettingsChanged: (pluginId, settingsId) => {
          this.usageSources.invalidateDiscovery();
          for (const listener of this.settingsListeners) listener(pluginId, settingsId);
        },
        onTunnelProvidersChanged: (pluginId) => {
          void this.syncTunnelProviders(pluginId).catch((error) => {
            this.logger.warn(
              { err: error, pluginId },
              "Failed to synchronize plugin tunnel providers",
            );
          });
        },
      });
    this.managedSources = dependencies.managedSources ?? null;
    this.builtinPlugins = dependencies.builtinPlugins ?? new BuiltinPluginLoader(undefined, []);
    this.builtinPluginIds = this.builtinPlugins.ids;
    this.runtime.subscribe((pluginId, error) => {
      this.removeProviderRegistrations(pluginId);
      this.removeUsageSources(pluginId);
      void this.removeTunnelProviders(pluginId);
      if (error) this.errors.set(pluginId, error);
      this.notify(pluginId);
    });
    this.runtime.subscribeUnexpectedExit?.((pluginId, reason) => {
      if (!this.startupComplete || this.stopping) return;
      if (!this.isEnabledRequired(pluginId)) return;
      this.reportRequiredPluginFailure(pluginId, reason);
    });
  }

  hasHook(name: string): boolean {
    return this.runtime.hasHook?.(name) ?? false;
  }

  needsAdmissionCheck(): boolean {
    return (
      this.hasHook("access.admit.before") ||
      this.requiredRestarts.size > 0 ||
      this.requiredFailureReported
    );
  }

  readonly authenticateAccess: PluginRuntime["authenticateAccess"] = async (connection) => {
    await this.waitForRequiredPluginsReady();
    if (!this.runtime.authenticateAccess) return { type: "abstain" };
    return this.runtime.authenticateAccess(connection);
  };

  readonly checkAccessAdmitBefore: NonNullable<PluginLifecycle["checkAccessAdmitBefore"]> = async (
    request,
    context,
  ) => {
    await this.waitForRequiredPluginsReady();
    if (this.runtime.checkAccessAdmitBefore) {
      return this.runtime.checkAccessAdmitBefore(request, context);
    }
    const expiresAt = request.expiresAt ? Date.parse(request.expiresAt) : undefined;
    return {
      kind: "allow",
      permissions: request.permissions,
      ...(expiresAt !== undefined && Number.isFinite(expiresAt) ? { expiresAt } : {}),
      ...(request.sessionMetadata !== undefined
        ? { sessionMetadata: { ...request.sessionMetadata } }
        : {}),
    };
  };

  readonly checkAccessPolicyBefore: NonNullable<PluginLifecycle["checkAccessPolicyBefore"]> =
    async (request, context) => {
      await this.waitForRequiredPluginsReady();
      return (await this.runtime.checkAccessPolicyBefore?.(request, context)) ?? { allowed: true };
    };

  readonly checkAccessInvitationBefore: NonNullable<
    PluginLifecycle["checkAccessInvitationBefore"]
  > = async (request, context) => {
    await this.waitForRequiredPluginsReady();
    return (
      (await this.runtime.checkAccessInvitationBefore?.(request, context)) ?? { allowed: true }
    );
  };

  readonly evaluatePermissionBefore: NonNullable<PluginLifecycle["evaluatePermissionBefore"]> =
    async (payload, context) => {
      await this.waitForRequiredPluginsReady();
      return (
        (await this.runtime.evaluatePermissionBefore?.(payload, context)) ?? {
          type: "passthrough",
        }
      );
    };

  readonly checkAgentMessageBefore: NonNullable<PluginLifecycle["checkAgentMessageBefore"]> =
    async (request, context) => {
      await this.waitForRequiredPluginsReady();
      return (await this.runtime.checkAgentMessageBefore?.(request, context)) ?? { allowed: true };
    };

  readonly emit: PluginLifecycle["emit"] = (name, event, context) => {
    this.runtime.emit?.(name, event, context);
  };

  readonly openSession: PluginSessionsRuntime["openSession"] = async (request, caller) => {
    await this.waitForRequiredPluginsReady();
    if (this.runtime.sessionAttachments)
      return this.runtime.sessionAttachments.open(request, caller);
    return { ...request, tools: [], mcpServers: {}, mcpServerOwners: {} };
  };

  readonly sessionLaunched: PluginSessionsRuntime["sessionLaunched"] = (agentId) => {
    this.runtime.sessionAttachments?.launched(agentId);
  };

  readonly sessionLaunchFailed: PluginSessionsRuntime["sessionLaunchFailed"] = (agentId) => {
    this.runtime.sessionAttachments?.launchFailed(agentId);
  };

  readonly refreshSession: PluginSessionsRuntime["refreshSession"] = async (agentId, options) => {
    while (this.restarts.size > 0) await Promise.all(this.restarts);
    await this.waitForRequiredPluginsReady();
    return (await this.runtime.sessionAttachments?.refresh(agentId, options)) ?? { stale: false };
  };

  readonly sessionTools: PluginSessionsRuntime["sessionTools"] = (agentId) => {
    return this.runtime.sessionAttachments?.tools(agentId) ?? [];
  };

  readonly closeSession: PluginSessionsRuntime["closeSession"] = (agentId) => {
    this.runtime.sessionAttachments?.close(agentId);
  };

  readonly callTool: PluginSessionsRuntime["callTool"] = async (
    pluginId,
    pluginInstanceId,
    agent,
    name,
    input,
    signal,
  ) => {
    if (!this.runtime.isToolPluginAvailable?.(pluginId, pluginInstanceId) || !this.runtime.callTool)
      return { isError: true, text: `Plugin is not available: ${pluginId}` };
    return this.runtime.callTool(pluginId, pluginInstanceId, agent, name, input, signal);
  };

  readonly wait: PluginLifecycle["wait"] = async (name, payload, context) => {
    await this.runtime.wait?.(name, payload, context);
  };

  async drainEvents(): Promise<void> {
    await this.runtime.drainEvents?.();
  }

  readonly before: PluginLifecycle["before"] = async (name, request, context) => {
    await this.waitForRequiredPluginsReady();
    if (this.runtime.before) {
      return this.runtime.before(name, request, context);
    }
    return request;
  };

  readonly checkWorkspaceArchive: PluginRuntime["checkWorkspaceArchive"] = async (
    workspace,
    options,
  ) => {
    await this.waitForRequiredPluginsReady();
    return (await this.runtime.checkWorkspaceArchive?.(workspace, options)) ?? [];
  };

  readonly hasWorktreeManager: PluginWorktreeManagerRuntime["hasWorktreeManager"] = (options) => {
    return this.runtime.hasWorktreeManager?.(options) ?? false;
  };

  readonly createWorktree: PluginWorktreeManagerRuntime["createWorktree"] = async (
    request,
    options,
  ) => {
    return (await this.runtime.createWorktree?.(request, options)) ?? null;
  };

  readonly removeWorktree: PluginWorktreeManagerRuntime["removeWorktree"] = async (
    request,
    options,
  ) => {
    return (await this.runtime.removeWorktree?.(request, options)) ?? null;
  };

  readonly restoreWorktree: PluginWorktreeManagerRuntime["restoreWorktree"] = async (
    request,
    options,
  ) => {
    return (await this.runtime.restoreWorktree?.(request, options)) ?? null;
  };

  /** Forgets cached usage for sources tied to these providers; others keep their last reports. */
  invalidateUsageForProviders(providers: readonly string[]): void {
    this.usageSources.invalidateProviders(providers);
  }

  get authentication(): PluginRuntime["authentication"] | undefined {
    return this.runtime.authentication;
  }

  subscribeSettings(listener: (pluginId: string, settingsId: string) => void): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }

  subscribe(listener: (pluginId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  bindPaseoSessionHost(sessionHost: Parameters<PluginRuntime["bindPaseoSessionHost"]>[0]): void {
    this.runtime.bindPaseoSessionHost(sessionHost);
  }

  getProviderRegistrations(): readonly HostedProviderRegistration[] {
    return [...this.providers.values()].sort((left, right) => left.id.localeCompare(right.id));
  }

  listUsageReports(options?: ListUsageReportsOptions) {
    return this.usageSources.listReports(options);
  }

  listUsageMonitoringSources() {
    return this.usageSources.listMonitoringSources();
  }

  resolveTargetUsageReports(...args: Parameters<UsageSourceRegistry["resolveTargetReports"]>) {
    return this.usageSources.resolveTargetReports(...args);
  }

  listLegacyUsage() {
    return this.usageSources.listLegacyUsage();
  }

  subscribeUsageReports(listener: (entry: UsageReportEntry) => void): () => void {
    return this.usageSources.subscribe(listener);
  }

  /** Merges usage an agent observed into its account's report; see UsageSourceRegistry. */
  observeUsage(agentId: string, observation: UsageObservation): void {
    void this.usageSources.observeUsage(agentId, observation).catch((error) => {
      this.logger.warn({ err: error, agentId }, "Failed to apply observed usage");
    });
  }

  /** Refreshes throttled manual usage (e.g. Antigravity) after an active turn completes. */
  refreshUsageAfterTurn(agentId: string): void {
    void this.usageSources.refreshAfterTurn(agentId).catch((error) => {
      this.logger.warn({ err: error, agentId }, "Failed to refresh usage after turn");
    });
  }

  subscribeProviderRegistrations(listener: () => void): () => void {
    this.providerListeners.add(listener);
    return () => this.providerListeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const config = this.configStore.get();
    const enabledRequired = Object.entries(config.plugins ?? {})
      .filter(([, source]) => source.enabled !== false && source.required === true)
      .map(([pluginId]) => pluginId)
      .sort((left, right) => left.localeCompare(right));
    this.globalStartsBlocked = config.pluginsEnabled !== true;
    if (config.pluginsEnabled !== true && enabledRequired.length > 0) {
      const list = enabledRequired.join(", ");
      const recovery =
        enabledRequired.length === 1
          ? `paseo plugin unrequire ${enabledRequired[0]} --offline`
          : "paseo plugin unrequire <id> --offline";
      const message = `Required plugin${enabledRequired.length === 1 ? "" : "s"} failed to start because plugins are disabled: ${list}. Enable plugins with "paseo daemon config set pluginsEnabled true", or clear the required flag with "${recovery}" or in config.json.`;
      this.logger.fatal({ requiredPlugins: enabledRequired }, message);
      throw new Error(message);
    }
    const reconciled = await this.reconcileRetiredAndCounterparts({
      reconcileDuplicates: config.pluginsEnabled === true,
    });
    for (const id of reconciled) this.notify(id);
    const effectiveConfig = this.configStore.get();
    const enabledIds = Object.entries(this.sources(effectiveConfig.plugins))
      .filter(([, source]) => source.enabled !== false)
      .map(([pluginId]) => pluginId);
    await this.startBootPlugins(effectiveConfig.pluginsEnabled === true ? enabledIds : []);
    if (config.pluginsEnabled === true) {
      if (enabledRequired.length > 0) {
        const running = new Set(this.runtime.catalog().map((plugin) => plugin.id));
        const failed = enabledRequired.filter((pluginId) => !running.has(pluginId));
        if (failed.length > 0) {
          const details = failed
            .map(
              (pluginId) => `${pluginId} (${this.errors.get(pluginId) ?? "plugin did not start"})`,
            )
            .join("; ");
          const recovery =
            failed.length === 1
              ? `paseo plugin unrequire ${failed[0]} --offline`
              : "paseo plugin unrequire <id> --offline";
          const message = `Required plugin${failed.length === 1 ? "" : "s"} failed to start: ${details}. Fix the plugin, or clear the required flag with "${recovery}" or in config.json.`;
          this.logger.fatal({ failedPlugins: failed }, message);
          await this.stopAllPlugins().catch(() => undefined);
          throw new Error(message);
        }
      }
    }
    this.startupComplete = true;
    this.configStore.onFieldChange("pluginsEnabled", (value) => {
      this.usageSources.invalidateDiscovery();
      this.handleGlobalSwitch(value === true);
    });
    this.configStore.onFieldChange("providers", () => {
      this.usageSources.invalidateDiscovery();
    });
  }

  async listPlugins(): Promise<PluginListItem[]> {
    const config = this.configStore.get();
    const running = new Set(this.runtime.catalog().map((plugin) => plugin.id));
    const plugins = await Promise.all(
      Object.entries(this.sources()).map(async ([id, source]) => {
        const enabled = source.enabled !== false;
        const item: PluginListItem = {
          id,
          path: source.path,
          enabled,
          required: source.required === true,
          status: resolvePluginStatus({
            enabled,
            globallyEnabled: config.pluginsEnabled === true,
            running: running.has(id),
          }),
        };
        if (this.builtinPlugins.optional?.has(id)) item.bundled = true;
        const manifest = await readPluginManifest(path.resolve(source.path)).catch(() => null);
        if (manifest) {
          item.name = manifest.name;
          item.setupScreen = manifest.setupScreen;
          item.description = manifest.description;
          item.icon = manifest.icon;
          item.media = manifest.media;
        }
        item.installation = await this.managedSources
          ?.describe(id, source.path)
          .catch(() => undefined);
        if (!this.managedSources)
          item.installation = { identity: { kind: "directory", path: path.resolve(source.path) } };
        if (item.installation?.identity.kind === "git") {
          item.source = "git";
          item.remote = item.installation.identity.remote;
          item.commit = item.installation.currentRevision;
        }
        const error = this.errors.get(id);
        if (error && item.status === "failed") item.error = error;
        return item;
      }),
    );
    for (const id of this.builtinPlugins.conversation ?? []) {
      const enabled = isConversationPluginEnabled(config, id);
      plugins.push({
        id,
        ...conversationPlugins[id],
        path: this.builtinPlugins.conversationDirectory,
        bundled: true,
        enabled,
        status: resolvePluginStatus({
          enabled,
          globallyEnabled: resolvePluginsEnabled(config),
          running: true,
        }),
      });
    }
    return plugins.sort((left, right) => left.id.localeCompare(right.id));
  }

  getLogs(pluginId: string): PluginLogEntry[] {
    if (!this.builtinPluginIds.has(pluginId)) {
      this.requireSource(pluginId);
    }
    return this.runtime.getLogs(pluginId);
  }

  catalog(): ReturnType<PluginRuntime["catalog"]> {
    return this.runtime.catalog();
  }

  private assertPluginIdNotReserved(pluginId: string): void {
    // "paseo/<panel>" names Paseo's own panels to plugins.
    if (pluginId === "paseo") {
      throw new Error(`Plugin ID "${pluginId}" is reserved for Paseo`);
    }
    if (this.builtinPluginIds.has(pluginId)) {
      throw new Error(`Plugin ID "${pluginId}" is reserved for a built-in plugin`);
    }
  }

  async installDirectory(input: { path: string; id?: string }): Promise<PluginListItem> {
    return this.enqueue(async () => {
      const directory = path.resolve(input.path);
      const manifest = await readPluginManifest(directory);
      assertPluginCompatibility({ ...manifest, version: this.daemonVersion, runtime: "daemon" });
      const pluginId = PluginIdSchema.parse(input.id ?? manifest.id);
      this.assertPluginIdNotReserved(pluginId);
      const existing = this.configStore.get().plugins?.[pluginId];
      if (existing) {
        if (!this.isRetiredBundledSource(pluginId, existing)) {
          throw new Error(
            `Plugin ID "${pluginId}" is already configured; choose another ID with --id`,
          );
        }
        if (existing.enabled !== false && existing.required === true) {
          throw new Error(
            `Cannot replace required plugin "${pluginId}". Clear its required flag or disable it first.`,
          );
        }
      }
      const mutation = await this.patchSourceForInstall(pluginId, {
        source: "directory",
        path: directory,
        enabled: true,
      });
      await this.stopReplacedAndCounterparts(pluginId, mutation);
      if (this.canPublish(pluginId)) await this.startConfigured(pluginId);
      this.notify(pluginId);
      const installed = await this.requireItem(pluginId);
      if (installed.status === "failed") {
        throw new Error(installed.error ?? `Plugin failed to start: ${pluginId}`);
      }
      return installed;
    });
  }

  async inspectDirectory(configuredPath: string): Promise<{ id: string }> {
    return readPluginManifest(path.resolve(configuredPath));
  }

  async installSource(input: {
    source: string;
    id?: string;
    ref?: string;
  }): Promise<PluginListItem> {
    if (input.id) this.assertPluginIdNotReserved(input.id);
    const reference = parsePluginSourceReference(input.source);
    if (reference.kind === "directory") {
      const directory = path.resolve(expandTilde(reference.source));
      const info = await stat(directory).catch(() => null);
      if (!info?.isDirectory()) throw new Error(`Plugin directory does not exist: ${directory}`);
      if (input.ref) throw new Error("Plugin --ref is only valid for Git sources");
      const pluginDirectory = resolveLocalPluginPath(directory, reference.pluginPath);
      return this.installDirectory({ path: pluginDirectory, id: input.id });
    }
    const managedSources = this.requireManagedSources();
    return this.enqueue(async () => {
      let candidate = await managedSources.prepareInstall({
        ...input,
        source: reference.source,
        pluginPath: reference.pluginPath,
      });
      let pluginId: string;
      const candidateRegistryId = candidate.record.registry?.id;
      try {
        await this.checkRequirements(candidate.directory);
        pluginId = PluginIdSchema.parse(input.id ?? candidate.defaultId);
        this.assertPluginIdNotReserved(pluginId);
        const existing = this.configStore.get().plugins?.[pluginId];
        if (existing) {
          if (!this.isRetiredBundledSource(pluginId, existing)) {
            throw new Error(
              `Plugin ID "${pluginId}" is already configured; choose another ID with --id`,
            );
          }
          if (existing.enabled !== false && existing.required === true) {
            throw new Error(
              `Cannot replace required plugin "${pluginId}". Clear its required flag or disable it first.`,
            );
          }
        }
        this.assertCounterpartsNotRequired(
          pluginId,
          this.enabledCounterpartsFor(pluginId, this.sources(), candidateRegistryId),
        );
        await runPluginBuild(candidate.directory, candidate.build, this.logger);
        candidate = await managedSources.place(pluginId, candidate);
        await this.validateCandidate(candidate);
        await managedSources.verifyCandidate(pluginId, candidate);
      } catch (error) {
        await managedSources.discard(candidate);
        throw error;
      }
      const mutation = await this.patchSourceForInstall(
        pluginId,
        {
          source: "directory",
          path: candidate.directory,
          enabled: true,
        },
        candidateRegistryId,
      );
      try {
        await this.stopReplacedAndCounterparts(pluginId, mutation);
        if (this.canPublish(pluginId)) await this.startExplicit(pluginId, candidate.directory);
        managedSources.commit(pluginId, candidate.record);
      } catch (error) {
        await this.stopPlugin(pluginId);
        if (mutation.replacedRetired) {
          await this.patchSource(pluginId, mutation.replacedRetired);
        } else {
          await this.removeSource(pluginId);
        }
        await managedSources.discard(candidate);
        this.errors.delete(pluginId);
        if (mutation.replacedRetired?.enabled !== false && mutation.replacedRetired) {
          if (this.canPublish(pluginId)) await this.startConfigured(pluginId);
        }
        await this.restoreInstallCounterparts(mutation);
        this.notify(pluginId);
        throw error;
      }
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  /** Reads the default registry's directory. Not queued: it touches no local state. */
  listRegistry() {
    return this.requireManagedSources().listRegistry();
  }

  getRegistryPlugin(id: string) {
    return this.requireManagedSources().getRegistryPlugin(id);
  }

  async statusSources(pluginId?: string): Promise<PluginSourceStatusItem[]> {
    return this.enqueue(async () => {
      const sources = this.configStore.get().plugins ?? {};
      const selected = pluginId
        ? [[pluginId, this.requireSource(pluginId)] as const]
        : Object.entries(sources).filter(([id]) => !this.isConversationPlugin(id));
      const managedSources = this.requireManagedSources();
      const statuses: PluginSourceStatusItem[] = [];
      for (const [id, source] of selected) {
        statuses.push(await managedSources.status(id, source.path));
      }
      return statuses.sort((left, right) => left.id.localeCompare(right.id));
    });
  }

  // COMPAT(plugin-immediate-update): added in v0.8.0; remove after 2027-03-16 when clients use reviewed targets.
  async updateSources(_pluginId?: string): Promise<PluginSourceUpdateItem[]> {
    throw new Error("Update the client to review plugin updates before applying them.");
  }

  async previewUpdates(input: {
    pluginId?: string;
    target?: PluginUpdateSelection;
  }): Promise<PluginUpdatePreview[]> {
    if (input.target && !input.pluginId)
      throw new Error("An explicit update target requires one plugin ID");
    const sources = this.configStore.get().plugins ?? {};
    const ids = input.pluginId
      ? [input.pluginId]
      : Object.keys(sources)
          .filter((id) => !this.isConversationPlugin(id))
          .sort();
    return Promise.all(
      ids.map(async (id) => {
        try {
          return await this.requireManagedSources().preview(
            id,
            this.requireSource(id).path,
            input.target,
          );
        } catch (error) {
          return {
            id,
            outcome: "error" as const,
            links: [],
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
  }

  async applyUpdates(proposals: PluginUpdateProposal[]): Promise<PluginUpdateResult[]> {
    return this.enqueue(async () => {
      const results: PluginUpdateResult[] = [];
      for (const proposal of proposals) {
        try {
          results.push(await this.updateSource(proposal));
        } catch (error) {
          results.push({
            id: proposal.id,
            outcome: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return results;
    });
  }

  async reloadPlugin(pluginId: string): Promise<PluginListItem> {
    if (this.isConversationPlugin(pluginId)) return this.requireItem(pluginId);
    return this.enqueue(async () => {
      const source = this.requireEnabledSource(pluginId);
      if (this.configStore.get().pluginsEnabled !== true) {
        throw new Error("Plugins are globally disabled");
      }
      const required = source.required === true;
      if (required && this.runtime.validatePlugin) {
        await this.runtime.validatePlugin(source.path);
      }
      this.errors.delete(pluginId);
      await this.restart(
        async () => {
          await this.stopPlugin(pluginId);
          try {
            await this.startExplicit(pluginId, source.path);
          } catch (error) {
            if (await this.shouldFailClosedAfterRestartError(pluginId)) {
              this.reportRequiredPluginFailure(
                pluginId,
                error instanceof Error ? error.message : String(error),
              );
            }
            throw error;
          }
        },
        { required },
      );
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  async setPluginRequired(pluginId: string, required: boolean): Promise<PluginListItem> {
    return this.enqueue(async () => {
      const source = this.requireSource(pluginId);
      if (required) {
        if (this.configStore.get().pluginsEnabled !== true) {
          throw new Error("Cannot mark a plugin as required while plugins are disabled");
        }
        if (source.enabled === false) {
          throw new Error(`Cannot mark disabled plugin "${pluginId}" as required; enable it first`);
        }
        const isRunning = this.runtime.catalog().some((plugin) => plugin.id === pluginId);
        if (!isRunning) {
          throw new Error(
            `Cannot mark failed plugin "${pluginId}" as required; fix and reload it first`,
          );
        }
        await this.patchSource(pluginId, (current) => {
          if (current.enabled === false) {
            throw new Error(
              `Cannot mark disabled plugin "${pluginId}" as required; enable it first`,
            );
          }
          return { ...current, required: true };
        });
        const stillRunning = this.runtime.catalog().some((plugin) => plugin.id === pluginId);
        if (!stillRunning && this.isEnabledRequired(pluginId) && !this.stopping) {
          this.reportRequiredPluginFailure(
            pluginId,
            this.errors.get(pluginId) ?? "Plugin exited while being marked as required",
          );
          throw new Error(
            `Required plugin "${pluginId}" exited while saving configuration; daemon is shutting down`,
          );
        }
      } else {
        await this.patchSource(pluginId, (current) => {
          const { required: _ignored, ...rest } = current;
          return rest;
        });
      }
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  async enablePlugin(pluginId: string): Promise<PluginListItem> {
    if (this.isConversationPlugin(pluginId)) return this.setConversationPlugin(pluginId, true);
    let required = false;
    const disabledCounterparts = await this.patchSourceDisablingCounterparts(pluginId, (source) => {
      required = source.required === true;
      return { ...source, enabled: true };
    });
    this.errors.delete(pluginId);
    const run = () =>
      this.enqueue(async () => {
        await this.stopDisabledCounterparts(pluginId, disabledCounterparts);
        // Cancellation persistence uses the store queue, so it never waits behind a blocked start.
        await this.waitForPendingOperations(pluginId);
        const current = this.requireSource(pluginId);
        if (
          current.enabled !== false &&
          this.configStore.get().pluginsEnabled === true &&
          !this.isPluginRunning(pluginId)
        ) {
          try {
            await this.startExplicit(pluginId, current.path);
          } catch (error) {
            if (current.required === true) await this.rollbackRequiredEnable(pluginId);
            throw error;
          }
        }
        this.notify(pluginId);
        return this.requireItem(pluginId);
      });
    if (!required) return run();
    let item!: PluginListItem;
    await this.restart(
      async () => {
        item = await run();
      },
      { required: true },
    );
    return item;
  }

  async disablePlugin(pluginId: string): Promise<PluginListItem> {
    if (this.isConversationPlugin(pluginId)) return this.setConversationPlugin(pluginId, false);
    const operation = {
      kind: "disable",
      completion: this.patchSource(pluginId, (source) => {
        const { required: _ignored, ...rest } = source;
        return { ...rest, enabled: false };
      }),
    } as const;
    this.pendingOperations.set(pluginId, operation);
    try {
      await operation.completion;
    } finally {
      if (this.pendingOperations.get(pluginId) === operation)
        this.pendingOperations.delete(pluginId);
    }
    const stopping = this.stopPlugin(pluginId);
    return this.enqueue(async () => {
      await stopping;
      this.errors.delete(pluginId);
      this.notify(pluginId);
      return this.requireItem(pluginId);
    });
  }

  async removePlugin(pluginId: string): Promise<void> {
    if (this.builtinPlugins.optional?.has(pluginId) || this.isConversationPlugin(pluginId)) {
      throw new Error("Bundled plugins cannot be removed; disable the plugin instead.");
    }
    this.requireSource(pluginId);
    const operation = { kind: "remove", completion: this.removeSource(pluginId) } as const;
    this.pendingOperations.set(pluginId, operation);
    try {
      await operation.completion;
    } finally {
      if (this.pendingOperations.get(pluginId) === operation)
        this.pendingOperations.delete(pluginId);
    }
    const stopping = this.stopPlugin(pluginId);
    await this.enqueue(async () => {
      await stopping;
      this.runtime.clearLogs(pluginId);
      this.errors.delete(pluginId);
      this.notify(pluginId);
      await this.managedSources?.remove(pluginId);
      if (this.dependencies.settingsDirectory)
        await rm(path.join(this.dependencies.settingsDirectory, pluginId), {
          recursive: true,
          force: true,
        });
    });
  }

  invokePluginRpc(
    pluginId: string,
    method: string,
    input: unknown,
    caller: PluginRpcCaller,
  ): ReturnType<PluginRuntime["invokeWithPermissions"]> {
    return this.runtime.invokeWithPermissions(pluginId, method, input, caller);
  }

  subscribePluginRpc(
    pluginId: string,
    method: string,
    input: unknown,
    caller: PluginRpcCaller,
  ): PluginRuntimeSubscription {
    return this.runtime.startSubscription(pluginId, method, input, caller);
  }

  async stopAllPlugins(): Promise<void> {
    this.stopping = true;
    this.globalStartsBlocked = true;
    const stopping = this.stopAll();
    await this.enqueue(async () => {
      await stopping;
      await this.stopAll();
    });
  }

  /**
   * Starts built-ins and configured plugins together. Built-ins publish first, in loader order, then
   * configured plugins in config order.
   */
  private async startBootPlugins(configuredIds: readonly string[]): Promise<void> {
    await this.announceTogether(configuredIds, async (announceProviders) => {
      // The compiler takes work in call order. Configured plugins go first because they also have a
      // process to launch, so built-ins start one tick later.
      const builtins = Promise.resolve().then(() => this.startBuiltinPlugins(announceProviders));
      const configured = startInPublishOrder({
        items: configuredIds,
        after: builtins,
        start: async (pluginId, publishTurn) => {
          // A built-in owns its ID: a configured plugin of that ID starts only if it failed.
          if (this.builtinPluginIds.has(pluginId)) await publishTurn;
          await this.startConfigured(pluginId, { publishTurn, announceProviders });
        },
      });
      await Promise.all([builtins, configured]);
    });
  }

  private async startBuiltinPlugins(announceProviders: () => void): Promise<void> {
    await this.builtinPlugins.load(async (plugin, publishTurn) => {
      try {
        await this.runtime.startBuiltinPlugin?.(plugin, publishTurn);
        await this.publishContributions(plugin.id, plugin.directory, announceProviders);
      } catch (error) {
        this.logger.error({ err: error, pluginId: plugin.id }, "Failed to start built-in plugin");
      }
    });
  }

  /**
   * Holds the announcements of a group start until all of it has settled, so provider and catalog
   * listeners rebuild once. Changes to single plugins made meanwhile still announce at once.
   */
  private async announceTogether(
    pluginIds: readonly string[],
    start: (announceProviders: () => void) => Promise<unknown>,
  ): Promise<void> {
    let providersChanged = false;
    try {
      await start(() => {
        providersChanged = true;
      });
    } finally {
      if (providersChanged) this.notifyProviderRegistrations();
      for (const pluginId of pluginIds) this.notify(pluginId);
    }
  }

  private handleGlobalSwitch(enabled: boolean): void {
    if (!enabled) {
      this.globalStartsBlocked = true;
      const stopping = this.stopConfiguredPlugins();
      for (const id of Object.keys(this.sources())) this.notify(id);
      for (const id of this.builtinPlugins.conversation ?? []) this.notify(id);
      void this.enqueue(async () => {
        await stopping;
      }).catch((error) => this.logger.error({ err: error }, "Failed to disable plugins"));
      return;
    }
    void this.enqueue(async () => {
      this.globalStartsBlocked = false;
      await this.reconcileRetiredAndCounterparts({ reconcileDuplicates: true });
      const sources = this.sources();
      await this.announceTogether(Object.keys(sources), (announceProviders) =>
        startInPublishOrder({
          items: Object.keys(sources).filter((pluginId) => sources[pluginId]?.enabled !== false),
          start: (pluginId, publishTurn) =>
            this.startConfigured(pluginId, { publishTurn, announceProviders }),
        }),
      );
      for (const id of this.builtinPlugins.conversation ?? []) this.notify(id);
    }).catch((error) => this.logger.error({ err: error }, "Failed to enable plugins"));
  }

  private async startConfigured(pluginId: string, group?: GroupStart): Promise<void> {
    const source = this.sources()[pluginId];
    if (
      !source ||
      source.enabled === false ||
      !this.canPublish(pluginId) ||
      this.isPluginRunning(pluginId)
    )
      return;
    this.errors.delete(pluginId);
    try {
      await this.startPlugin(pluginId, source.path, group);
    } catch (error) {
      if (this.canPublish(pluginId)) this.recordFailure(pluginId, error);
    }
  }

  private async startExplicit(pluginId: string, sourcePath: string): Promise<void> {
    try {
      await this.startPlugin(pluginId, sourcePath);
    } catch (error) {
      if (this.canPublish(pluginId)) {
        this.recordFailure(pluginId, error);
        this.notify(pluginId);
      }
      throw error;
    }
  }

  private canPublish(pluginId: string): boolean {
    const config = this.configStore.get();
    const source = this.sources()[pluginId];
    return (
      !this.pendingOperations.has(pluginId) &&
      !this.globalStartsBlocked &&
      config.pluginsEnabled === true &&
      source !== undefined &&
      source.enabled !== false
    );
  }

  private async startPlugin(
    pluginId: string,
    sourcePath: string,
    group?: GroupStart,
  ): Promise<void> {
    await this.runtime.startPlugin(
      pluginId,
      sourcePath,
      () => this.canPublish(pluginId),
      group?.publishTurn,
    );
    await this.publishContributions(pluginId, sourcePath, group?.announceProviders);
  }

  /**
   * Publishes what a started plugin contributes, all of it or none: a failure withdraws the rest and
   * stops the plugin. A group start passes `announceProviders`, so listeners never see the half of it.
   */
  private async publishContributions(
    pluginId: string,
    pluginDirectory: string,
    announceProviders?: () => void,
  ): Promise<void> {
    try {
      await this.publishProviderRegistrations(pluginId, pluginDirectory, announceProviders);
      this.publishUsageSources(pluginId);
      this.publishTunnelProviders(pluginId);
    } catch (error) {
      try {
        this.removeProviderRegistrations(pluginId, announceProviders);
        this.removeUsageSources(pluginId);
        await this.removeTunnelProviders(pluginId);
      } finally {
        await this.runtime.stopPluginById(pluginId);
      }
      throw error;
    }
  }

  private async stopPlugin(pluginId: string): Promise<boolean> {
    this.removeProviderRegistrations(pluginId);
    this.removeUsageSources(pluginId);
    await this.removeTunnelProviders(pluginId);
    return this.runtime.stopPluginById(pluginId);
  }

  private async stopConfiguredPlugins(): Promise<void> {
    const stopping = Object.keys(this.sources()).map((id) => this.stopPlugin(id));
    await Promise.all(stopping);
  }

  private async stopAll(): Promise<void> {
    for (const pluginId of this.providerIdsByPlugin.keys()) {
      this.removeProviderRegistrations(pluginId);
    }
    for (const pluginId of this.usageSourceIdsByPlugin.keys()) this.removeUsageSources(pluginId);
    await Promise.all(
      [...this.tunnelProviderIdsByPlugin.keys()].map((pluginId) =>
        this.removeTunnelProviders(pluginId),
      ),
    );
    await this.runtime.stopAll();
  }

  private buildTunnelProviders(pluginId: string): RegisteredTunnelProvider[] {
    const metadata = this.runtime.getTunnelProviderRegistrations?.(pluginId) ?? [];
    return metadata.map((provider) => {
      const entry: RegisteredTunnelProvider = {
        id: provider.id,
        pluginId,
        label: provider.label,
        description: provider.description,
        docsUrl: provider.docsUrl,
        status: (options) => {
          if (!this.runtime.getTunnelProviderStatus) {
            throw new Error("Plugin runtime cannot query tunnel provider status");
          }
          return this.runtime.getTunnelProviderStatus(pluginId, provider.id, options);
        },
        open: (exposureId, target, callbacks) => {
          if (!this.runtime.openTunnel) {
            throw new Error("Plugin runtime cannot open tunnels");
          }
          return this.runtime.openTunnel(pluginId, provider.id, exposureId, target, callbacks);
        },
      };
      return entry;
    });
  }

  private publishTunnelProviders(pluginId: string): void {
    if (!this.tunnelManager) return;
    const providers = this.buildTunnelProviders(pluginId);
    const registered: string[] = [];
    try {
      for (const provider of providers) {
        this.tunnelManager.registerProvider(provider);
        registered.push(provider.id);
      }
    } catch (error) {
      for (const id of registered) {
        void this.tunnelManager.unregisterProvider(id);
      }
      throw error;
    }
    if (registered.length > 0) {
      this.tunnelProviderIdsByPlugin.set(pluginId, registered);
    }
  }

  private async syncTunnelProviders(pluginId: string): Promise<void> {
    if (!this.tunnelManager) return;
    const providers = this.buildTunnelProviders(pluginId);
    await this.tunnelManager.syncPluginProviders(pluginId, providers);
    if (providers.length > 0) {
      this.tunnelProviderIdsByPlugin.set(
        pluginId,
        providers.map((provider) => provider.id),
      );
    } else {
      this.tunnelProviderIdsByPlugin.delete(pluginId);
    }
  }

  private async removeTunnelProviders(pluginId: string): Promise<void> {
    this.tunnelProviderIdsByPlugin.delete(pluginId);
    if (!this.tunnelManager) return;
    await this.tunnelManager.unregisterPlugin(pluginId);
  }

  private publishUsageSources(pluginId: string): void {
    const metadata = this.runtime.getUsageSourceRegistrations(pluginId);
    const registered: string[] = [];
    try {
      for (const source of metadata) {
        const isBuiltinProviderSource =
          source.provider !== undefined && BUILTIN_PROVIDER_ID_SET.has(source.provider);
        const pluginRegistersProvider =
          source.provider !== undefined &&
          Boolean(
            this.runtime
              .getProviderRegistrations?.(pluginId)
              .some((provider) => provider.id === source.provider),
          );
        if (
          source.provider &&
          !isBuiltinProviderSource &&
          !pluginRegistersProvider &&
          !this.builtinPluginIds.has(pluginId)
        ) {
          throw new Error(
            `Usage source ${source.id} references a provider outside plugin ${pluginId}`,
          );
        }
        // Only built-in plugins or plugins that register the provider themselves own its
        // configured host launch (which may carry provider secrets such as broker tokens).
        const ownsProviderLaunch =
          source.provider !== undefined &&
          (pluginRegistersProvider || this.builtinPluginIds.has(pluginId));
        this.usageSources.register({
          id: source.id,
          label: source.label,
          icon: source.icon,
          refresh: source.refresh,
          cacheTtlMs: source.cacheTtlMs,
          provider: ownsProviderLaunch ? source.provider : undefined,
          providers: source.providers ?? (source.provider ? [source.provider] : undefined),
          locatorEnvKeys: source.locatorEnvKeys,
          discover: async (scope) => {
            const launch =
              scope.kind === "global" && ownsProviderLaunch && source.provider
                ? await this.dependencies.usageAgents?.resolveLaunch?.(source.provider)
                : undefined;
            const scoped =
              scope.kind === "session" &&
              (!ownsProviderLaunch || source.provider !== scope.provider)
                ? withoutLaunch(scope)
                : scope;
            const result = await this.runtime.discoverUsage(
              pluginId,
              source.id,
              scoped.kind === "global" && launch ? { ...scoped, launch } : scoped,
            );
            if (!Array.isArray(result))
              throw new Error(`Invalid usage discovery from ${source.id}`);
            return result;
          },
          fetch: (input) => {
            return this.runtime.fetchUsage(pluginId, source.id, input);
          },
        });
        registered.push(source.id);
      }
    } catch (error) {
      for (const id of registered) this.usageSources.unregister(id);
      throw error;
    }
    this.usageSourceIdsByPlugin.set(pluginId, registered);
  }

  private removeUsageSources(pluginId: string): void {
    for (const id of this.usageSourceIdsByPlugin.get(pluginId) ?? [])
      this.usageSources.unregister(id);
    this.usageSourceIdsByPlugin.delete(pluginId);
  }

  private async publishProviderRegistrations(
    pluginId: string,
    pluginDirectory: string,
    announce: () => void = () => this.notifyProviderRegistrations(),
  ): Promise<void> {
    const metadata = this.runtime.getProviderRegistrations?.(pluginId) ?? [];
    for (const provider of metadata) {
      if (BUILTIN_PROVIDER_ID_SET.has(provider.id)) {
        throw new Error(`Plugin ${pluginId} cannot register builtin provider ID "${provider.id}"`);
      }
      if (this.providers.has(provider.id)) {
        throw new Error(`Plugin ${pluginId} cannot register provider ID "${provider.id}" twice`);
      }
    }
    const registrations = await Promise.all(
      metadata.map((provider) =>
        this.workerProviderRegistration(pluginId, pluginDirectory, provider),
      ),
    );
    const ids = registrations.map((provider) => provider.id);
    for (const provider of registrations) {
      this.providers.set(provider.id, {
        ...provider,
      });
    }
    if (ids.length > 0) {
      this.providerIdsByPlugin.set(pluginId, ids);
      announce();
    }
  }

  private async workerProviderRegistration(
    pluginId: string,
    pluginDirectory: string,
    provider: PluginProviderMetadata,
  ): Promise<HostedProviderRegistration> {
    const registration: Omit<ProviderRegistration, "command" | "instance"> = {
      id: provider.id,
      label: provider.label,
      description: provider.description,
      docsUrl: provider.docsUrl,
      launchWrap: provider.launchWrap,
      requiresConfiguration: provider.requiresConfiguration,
      catalogRefresh: provider.catalogRefresh,
      authentication: provider.authentication,
      status: provider.hasStatus
        ? (request) => {
            if (!this.runtime.getProviderStatus)
              throw new Error("Plugin runtime cannot resolve provider status");
            return this.runtime.getProviderStatus(pluginId, provider.id, request);
          }
        : undefined,
      getCatalogCacheKey: provider.hasCatalogCacheKey
        ? (options) => {
            if (!this.runtime.getProviderCatalogCacheKey)
              throw new Error("Plugin runtime cannot resolve catalogue keys");
            return this.runtime.getProviderCatalogCacheKey(pluginId, provider.id, options);
          }
        : undefined,
      installation: provider.installation
        ? this.providerInstallation(pluginId, provider.id, provider.installation)
        : undefined,
      icon: provider.iconPath
        ? await readPluginProviderIcon(pluginDirectory, provider.iconPath)
        : undefined,
      connect: (request) => this.runtime.connectProvider(pluginId, provider.id, request),
    };
    if (!provider.instance) return { ...registration, command: provider.command };
    return {
      ...registration,
      command: provider.command,
      workerInstance: {
        metadata: provider.instance,
        call: (request) => {
          if (!this.runtime.callProviderInstance)
            throw new Error("Plugin runtime cannot run provider instance hooks");
          return this.runtime.callProviderInstance(pluginId, provider.id, request);
        },
      },
    };
  }

  private providerInstallation(
    pluginId: string,
    providerId: string,
    metadata: PluginProviderInstallationMetadata,
  ): ProviderInstallation {
    return {
      installUrl: metadata.installUrl,
      updateUrl: metadata.updateUrl,
      inspect: metadata.hasInspect
        ? (context) => {
            if (!this.runtime.inspectProviderInstallation)
              throw new Error("Plugin runtime cannot inspect provider installations");
            return this.runtime.inspectProviderInstallation(pluginId, providerId, context);
          }
        : undefined,
      checkForUpdates: metadata.hasCheckForUpdates
        ? (context) => {
            if (!this.runtime.checkProviderUpdates)
              throw new Error("Plugin runtime cannot check provider updates");
            return this.runtime.checkProviderUpdates(pluginId, providerId, context);
          }
        : undefined,
      update: metadata.hasUpdate
        ? (context) => {
            if (!this.runtime.updateProvider)
              throw new Error("Plugin runtime cannot update providers");
            return this.runtime.updateProvider(pluginId, providerId, context);
          }
        : undefined,
    };
  }

  private removeProviderRegistrations(
    pluginId: string,
    announce: () => void = () => this.notifyProviderRegistrations(),
  ): void {
    const ids = this.providerIdsByPlugin.get(pluginId);
    if (!ids) return;
    this.providerIdsByPlugin.delete(pluginId);
    for (const id of ids) this.providers.delete(id);
    announce();
  }

  private notifyProviderRegistrations(): void {
    this.usageSources.invalidateDiscovery();
    for (const listener of this.providerListeners) listener();
  }

  private async waitForRequiredPluginsReady(): Promise<void> {
    while (this.requiredRestarts.size > 0) await Promise.all(this.requiredRestarts);
    if (this.requiredFailureReported) {
      throw new Error("A required plugin failed; daemon is shutting down");
    }
  }

  private async restart(
    run: () => Promise<void>,
    options: { required?: boolean } = {},
  ): Promise<void> {
    const restart = run();
    const settled = restart.catch(() => {});
    this.restarts.add(settled);
    if (options.required) this.requiredRestarts.add(settled);
    try {
      await restart;
    } finally {
      this.restarts.delete(settled);
      if (options.required) this.requiredRestarts.delete(settled);
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.lifecycle.then(operation, operation);
    this.lifecycle = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private recordFailure(pluginId: string, error: unknown): void {
    this.errors.set(pluginId, error instanceof Error ? error.message : String(error));
  }

  private async checkRequirements(directory: string): Promise<void> {
    const manifest = await readPluginManifest(directory);
    assertPluginCompatibility({ ...manifest, version: this.daemonVersion, runtime: "daemon" });
  }

  private async updateSource(proposal: PluginUpdateProposal): Promise<PluginUpdateResult> {
    const pluginId = proposal.id;
    const managedSources = this.requireManagedSources();
    const source = this.requireSource(pluginId);
    let candidate = await managedSources.prepareUpdate(proposal, source.path);
    try {
      await this.checkRequirements(candidate.directory);
      await runPluginBuild(candidate.directory, candidate.build, this.logger);
      candidate = await managedSources.place(pluginId, candidate);
      await this.validateCandidate(candidate);
      await managedSources.verifyCandidate(pluginId, candidate, proposal.target);
      await managedSources.assertCurrent(proposal, this.requireSource(pluginId).path);
    } catch (error) {
      await managedSources.discard(candidate);
      throw error;
    }

    const current = this.requireSource(pluginId);
    const isRunning = this.runtime.catalog().some((plugin) => plugin.id === pluginId);
    const shouldActivate =
      current.enabled !== false && this.configStore.get().pluginsEnabled === true;
    await this.restart(
      async () => {
        if (shouldActivate && isRunning) await this.stopPlugin(pluginId);
        try {
          if (shouldActivate) await this.startExplicit(pluginId, candidate.directory);
          await this.patchSource(pluginId, (currentSource) => ({
            ...currentSource,
            path: candidate.directory,
          }));
        } catch (error) {
          try {
            if (shouldActivate) await this.stopPlugin(pluginId);
            await this.waitForPendingOperations(pluginId);
            try {
              this.errors.delete(pluginId);
              if (isRunning && this.canPublish(pluginId))
                await this.startExplicit(pluginId, source.path);
            } finally {
              await managedSources.discard(candidate);
            }
          } catch (recoveryError) {
            if (await this.shouldFailClosedAfterRestartError(pluginId)) {
              this.reportRequiredPluginFailure(
                pluginId,
                recoveryError instanceof Error ? recoveryError.message : String(recoveryError),
              );
            }
            throw new Error(
              `Update failed: ${error instanceof Error ? error.message : String(error)}; restoring previous plugin also failed: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`,
              { cause: recoveryError },
            );
          } finally {
            this.notify(pluginId);
          }
          if (
            !this.runtime.catalog().some((plugin) => plugin.id === pluginId) &&
            (await this.shouldFailClosedAfterRestartError(pluginId))
          ) {
            this.reportRequiredPluginFailure(
              pluginId,
              error instanceof Error ? error.message : String(error),
            );
          }
          throw error;
        }
      },
      { required: current.required === true },
    );
    this.errors.delete(pluginId);
    this.notify(pluginId);
    let warning: string | undefined;
    try {
      await managedSources.removeVersion(pluginId, source.path);
    } catch (error) {
      warning = `Plugin updated, but previous installation cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    return {
      id: pluginId,
      outcome: "updated",
      plugin: await this.requireItem(pluginId),
      ...(warning ? { warning } : {}),
    };
  }

  private validateCandidate(candidate: ManagedPluginCandidate): Promise<void> {
    if (!this.runtime.validatePlugin) {
      throw new Error("Plugin runtime cannot validate managed sources");
    }
    return this.runtime.validatePlugin(candidate.directory);
  }

  private requireManagedSources(): ManagedPluginSources {
    if (!this.managedSources) throw new Error("Plugin source management is unavailable");
    return this.managedSources;
  }

  // Resolve shipped paths at runtime: an app upgrade can move its installation directory.
  // Only an explicit enable is persisted; merely discovering a plugin never starts it.
  private sources(configured = this.configStore.get().plugins ?? {}): Record<string, PluginSource> {
    const sources = { ...configured };
    for (const id of this.builtinPlugins.conversation ?? []) delete sources[id];
    for (const [id, directory] of this.builtinPlugins.optional ?? []) {
      sources[id] = {
        source: "directory",
        path: directory,
        enabled: configured[id]?.enabled === true,
      };
    }
    for (const [id, directory] of this.builtinPlugins.retired ?? []) {
      const existing = sources[id];
      if (existing && this.isRetiredBundledSource(id, existing)) {
        sources[id] = {
          ...existing,
          path: directory,
        };
      }
    }
    return sources;
  }

  private isConversationPlugin(id: string): id is ConversationPluginId {
    return this.builtinPlugins.conversation?.has(id as ConversationPluginId) ?? false;
  }

  private async setConversationPlugin(id: ConversationPluginId, enabled: boolean) {
    if (id === "prompt-prediction") {
      await this.configStore.patch({ metadataGeneration: { promptPredictions: enabled } });
    } else {
      await this.patchSource(id, {
        source: "directory",
        path: this.builtinPlugins.conversationDirectory,
        enabled,
      });
    }
    this.notify(id);
    return this.requireItem(id);
  }

  private requireSource(pluginId: string): PluginSource {
    PluginIdSchema.parse(pluginId);
    const source = this.sources()[pluginId];
    if (!source) throw new Error(`Plugin is not configured: ${pluginId}`);
    return source;
  }

  private requireEnabledSource(pluginId: string): PluginSource {
    const source = this.requireSource(pluginId);
    if (source.enabled === false) throw new Error(`Plugin is disabled: ${pluginId}`);
    return source;
  }

  private async patchSource(
    pluginId: string,
    update: PluginSource | ((source: PluginSource) => PluginSource),
  ): Promise<void> {
    await this.configStore.patch((current) => {
      const source = this.sources(current.plugins ?? {})[pluginId];
      if (typeof update === "function" && !source)
        throw new Error(`Plugin is not configured: ${pluginId}`);
      return {
        plugins: {
          ...current.plugins,
          [pluginId]: typeof update === "function" ? update(source!) : update,
        },
      };
    });
  }

  private isRetiredBundledSource(pluginId: string, source: PluginSource): boolean {
    const retiredDir = this.builtinPlugins.retired?.get(pluginId);
    if (!retiredDir) return false;
    if (this.managedSources?.hasRecord(pluginId)) return false;
    if (path.resolve(source.path) === path.resolve(retiredDir)) return true;
    const segments = source.path.split(/[\\/]+/).filter(Boolean);
    return segments.at(-1) === pluginId && segments.at(-2) === "builtin-plugins";
  }

  private findCounterpartGroup(
    pluginId: string,
    registryId?: string,
  ): BundledPluginCounterpart | undefined {
    const resolvedRegistryId = registryId ?? this.managedSources?.registryId(pluginId);
    return bundledPluginCounterparts.find(
      (group) =>
        pluginId === group.bundledId ||
        pluginId === group.standaloneId ||
        resolvedRegistryId === group.registryId,
    );
  }

  private enabledCounterpartsFor(
    pluginId: string,
    sources: Record<string, PluginSource>,
    registryId?: string,
  ): string[] {
    const group = this.findCounterpartGroup(pluginId, registryId);
    if (!group) return [];
    return Object.entries(sources)
      .filter(([candidateId, source]) => {
        if (candidateId === pluginId || source.enabled === false) return false;
        return this.findCounterpartGroup(candidateId) === group;
      })
      .map(([candidateId]) => candidateId)
      .sort((left, right) => left.localeCompare(right));
  }

  private retiredCounterpartsFor(
    pluginId: string,
    configured: Record<string, PluginSource>,
    registryId?: string,
  ): string[] {
    const group = this.findCounterpartGroup(pluginId, registryId);
    if (!group) return [];
    return Object.entries(configured)
      .filter(([candidateId, source]) => {
        if (candidateId === pluginId || source.required === true) return false;
        return (
          this.isRetiredBundledSource(candidateId, source) &&
          this.findCounterpartGroup(candidateId) === group
        );
      })
      .map(([candidateId]) => candidateId)
      .sort((left, right) => left.localeCompare(right));
  }

  private assertCounterpartsNotRequired(
    pluginId: string,
    counterparts: readonly string[],
    configured: Record<string, PluginSource> = this.configStore.get().plugins ?? {},
  ): void {
    const required = counterparts.filter(
      (otherId) => configured[otherId]?.enabled !== false && configured[otherId]?.required === true,
    );
    if (required.length === 0) return;
    throw new Error(
      `Cannot enable "${pluginId}" while required counterpart plugin${required.length === 1 ? "" : "s"} ${required.join(", ")} ${required.length === 1 ? "is" : "are"} enabled. Clear the required flag or disable it first.`,
    );
  }

  private needsRetiredOrCounterpartReconcile(
    reconcileDuplicates: boolean,
    configured: Record<string, PluginSource> = this.configStore.get().plugins ?? {},
  ): boolean {
    const allSources = this.sources(configured);
    const enabledByGroup = new Map<BundledPluginCounterpart, number>();
    for (const [id, source] of Object.entries(allSources)) {
      if (source.enabled === false) {
        const persisted = configured[id];
        if (
          persisted &&
          persisted.required !== true &&
          this.isRetiredBundledSource(id, persisted)
        ) {
          return true;
        }
        continue;
      }
      const group = this.findCounterpartGroup(id);
      if (!group) continue;
      const nextCount = (enabledByGroup.get(group) ?? 0) + 1;
      if (nextCount > 1 && reconcileDuplicates) return true;
      enabledByGroup.set(group, nextCount);
    }
    for (const [id, source] of Object.entries(configured)) {
      if (source.required === true || !this.isRetiredBundledSource(id, source)) continue;
      const group = this.findCounterpartGroup(id);
      if (group && (enabledByGroup.get(group) ?? 0) > 1) return true;
    }
    return false;
  }

  private collectEnabledCounterpartGroups(
    allSources: Record<string, PluginSource>,
  ): Map<BundledPluginCounterpart, string[]> {
    const groups = new Map<BundledPluginCounterpart, string[]>();
    for (const [id, source] of Object.entries(allSources)) {
      if (source.enabled === false) continue;
      const group = this.findCounterpartGroup(id);
      if (!group) continue;
      const members = groups.get(group) ?? [];
      members.push(id);
      groups.set(group, members);
    }
    return groups;
  }

  private pruneRetiredBundledEntries(
    configured: Record<string, PluginSource>,
    nextPlugins: Record<string, PluginSource>,
    enabledGroups: Map<BundledPluginCounterpart, string[]>,
    winners: Map<string, string>,
  ): string[] {
    const pruned: string[] = [];
    for (const [id, source] of Object.entries(configured)) {
      if (source.required === true || !this.isRetiredBundledSource(id, source)) continue;
      const group = this.findCounterpartGroup(id);
      const enabledOthers = group
        ? (enabledGroups.get(group) ?? []).filter((candidate) => candidate !== id)
        : [];
      if (source.enabled !== false && enabledOthers.length === 0) continue;
      delete nextPlugins[id];
      pruned.push(id);
      if (enabledOthers[0]) winners.set(id, enabledOthers[0]);
      if (group) enabledGroups.set(group, enabledOthers);
    }
    return pruned;
  }

  private disableDuplicateCounterpartEntries(
    configured: Record<string, PluginSource>,
    allSources: Record<string, PluginSource>,
    nextPlugins: Record<string, PluginSource>,
    enabledGroups: Map<BundledPluginCounterpart, string[]>,
    winners: Map<string, string>,
  ): string[] {
    const disabled: string[] = [];
    const isRequired = (id: string) => configured[id]?.required === true;
    for (const [group, members] of enabledGroups) {
      if (members.length <= 1) continue;
      const sorted = [...members].sort((left, right) => left.localeCompare(right));
      const winner =
        sorted.find(isRequired) ??
        sorted.find((id) => id === group.standaloneId) ??
        sorted.find((id) => id !== group.bundledId) ??
        sorted[0]!;
      for (const id of sorted) {
        if (id === winner || isRequired(id)) continue;
        const source = allSources[id];
        if (!source) continue;
        const { required: _ignored, ...rest } = source;
        nextPlugins[id] = { ...rest, enabled: false };
        disabled.push(id);
        winners.set(id, winner);
      }
    }
    return disabled;
  }

  /**
   * Prunes retired bundled entries that are disabled or superseded by an enabled standalone copy,
   * and disables any remaining non-required duplicate counterparts when `reconcileDuplicates` is
   * set. Keeps an active legacy bundled entry running if no standalone copy has replaced it yet.
   */
  private async reconcileRetiredAndCounterparts(options: {
    reconcileDuplicates: boolean;
  }): Promise<string[]> {
    if (!this.needsRetiredOrCounterpartReconcile(options.reconcileDuplicates)) return [];
    let pruned: string[] = [];
    let disabled: string[] = [];
    let winners = new Map<string, string>();
    await this.configStore.patch((current) => {
      const configured = current.plugins ?? {};
      const allSources = this.sources(configured);
      const nextPlugins: Record<string, PluginSource> = { ...configured };
      const nextWinners = new Map<string, string>();
      const enabledGroups = this.collectEnabledCounterpartGroups(allSources);
      const nextPruned = this.pruneRetiredBundledEntries(
        configured,
        nextPlugins,
        enabledGroups,
        nextWinners,
      );
      const nextDisabled = options.reconcileDuplicates
        ? this.disableDuplicateCounterpartEntries(
            configured,
            allSources,
            nextPlugins,
            enabledGroups,
            nextWinners,
          )
        : [];
      pruned = nextPruned;
      disabled = nextDisabled;
      winners = nextWinners;
      return nextPruned.length > 0 || nextDisabled.length > 0 ? { plugins: nextPlugins } : {};
    });
    for (const id of pruned) {
      this.errors.delete(id);
      this.logger.info(
        { retiredPluginId: id, activePluginId: winners.get(id) },
        "Removed retired bundled plugin entry",
      );
    }
    for (const id of disabled) {
      this.errors.delete(id);
      this.logger.warn(
        { disabledPluginId: id, activePluginId: winners.get(id) },
        "Disabled duplicate counterpart plugin so bundled and standalone copies do not collide",
      );
    }
    return [...pruned, ...disabled];
  }

  private async patchSourceForInstall(
    pluginId: string,
    nextSource: PluginSource,
    registryId?: string,
  ): Promise<{
    replacedRetired: PluginSource | null;
    removedRetired: Array<{ id: string; previous: PluginSource }>;
    disabled: string[];
  }> {
    let replacedRetired: PluginSource | null = null;
    let removedRetired: Array<{ id: string; previous: PluginSource }> = [];
    let disabled: string[] = [];
    await this.configStore.patch((current) => {
      const configured = current.plugins ?? {};
      const existingSameId = configured[pluginId];
      if (existingSameId) {
        if (!this.isRetiredBundledSource(pluginId, existingSameId)) {
          throw new Error(
            `Plugin ID "${pluginId}" is already configured; choose another ID with --id`,
          );
        }
        if (existingSameId.enabled !== false && existingSameId.required === true) {
          throw new Error(
            `Cannot replace required plugin "${pluginId}". Clear its required flag or disable it first.`,
          );
        }
      }
      const allSources = this.sources(configured);
      const enabledCounterparts = this.enabledCounterpartsFor(pluginId, allSources, registryId);
      this.assertCounterpartsNotRequired(pluginId, enabledCounterparts, configured);
      const retiredCounterpartIds = new Set(
        this.retiredCounterpartsFor(pluginId, configured, registryId),
      );

      const nextPlugins: Record<string, PluginSource> = {
        ...configured,
        [pluginId]: nextSource,
      };
      const nextRemovedRetired: Array<{ id: string; previous: PluginSource }> = [];
      for (const otherId of retiredCounterpartIds) {
        const previous = configured[otherId];
        if (!previous) continue;
        delete nextPlugins[otherId];
        nextRemovedRetired.push({ id: otherId, previous });
      }
      const nextDisabled: string[] = [];
      for (const otherId of enabledCounterparts) {
        if (retiredCounterpartIds.has(otherId)) continue;
        const otherSource = allSources[otherId];
        if (!otherSource) continue;
        const { required: _ignored, ...rest } = otherSource;
        nextPlugins[otherId] = { ...rest, enabled: false };
        nextDisabled.push(otherId);
      }
      replacedRetired = existingSameId ?? null;
      removedRetired = nextRemovedRetired;
      disabled = nextDisabled;
      return { plugins: nextPlugins };
    });
    return { replacedRetired, removedRetired, disabled };
  }

  private async stopReplacedAndCounterparts(
    activePluginId: string,
    mutation: {
      replacedRetired: PluginSource | null;
      removedRetired: ReadonlyArray<{ id: string; previous: PluginSource }>;
      disabled: readonly string[];
    },
  ): Promise<void> {
    if (mutation.replacedRetired) {
      await this.stopPlugin(activePluginId);
    }
    const removedIds = mutation.removedRetired
      .map(({ id }) => id)
      .filter((otherId) => !this.sources()[otherId]);
    if (removedIds.length > 0) {
      await Promise.all(removedIds.map((otherId) => this.stopPlugin(otherId)));
      for (const otherId of removedIds) {
        this.errors.delete(otherId);
        this.logger.info(
          { retiredPluginId: otherId, activePluginId },
          "Removed retired bundled counterpart plugin after installing standalone package",
        );
        this.notify(otherId);
      }
    }
    await this.stopDisabledCounterparts(activePluginId, mutation.disabled);
  }

  private async restoreInstallCounterparts(mutation: {
    removedRetired: ReadonlyArray<{ id: string; previous: PluginSource }>;
    disabled: readonly string[];
  }): Promise<void> {
    for (const { id, previous } of mutation.removedRetired) {
      try {
        await this.patchSource(id, previous);
        if (previous.enabled !== false && this.canPublish(id)) await this.startConfigured(id);
      } catch (restoreError) {
        this.logger.warn(
          { err: restoreError, pluginId: id },
          "Failed to restore retired bundled counterpart after failed install",
        );
      } finally {
        this.notify(id);
      }
    }
    await this.restoreDisabledCounterparts(mutation.disabled);
  }

  private async patchSourceDisablingCounterparts(
    pluginId: string,
    update: PluginSource | ((source: PluginSource) => PluginSource),
    registryId?: string,
  ): Promise<string[]> {
    let disabledCounterparts: string[] = [];
    await this.configStore.patch((current) => {
      const configured = current.plugins ?? {};
      const allSources = this.sources(configured);
      const source = allSources[pluginId];
      if (typeof update === "function" && !source) {
        throw new Error(`Plugin is not configured: ${pluginId}`);
      }
      const nextSource = typeof update === "function" ? update(source!) : update;
      const counterparts =
        nextSource.enabled !== false
          ? this.enabledCounterpartsFor(pluginId, allSources, registryId)
          : [];
      this.assertCounterpartsNotRequired(pluginId, counterparts, configured);
      const nextPlugins: Record<string, PluginSource> = {
        ...configured,
        [pluginId]: nextSource,
      };
      for (const otherId of counterparts) {
        const otherSource = allSources[otherId];
        if (!otherSource) continue;
        const { required: _ignored, ...rest } = otherSource;
        nextPlugins[otherId] = { ...rest, enabled: false };
      }
      disabledCounterparts = counterparts;
      return { plugins: nextPlugins };
    });
    return disabledCounterparts;
  }

  private async stopDisabledCounterparts(
    activePluginId: string,
    counterparts: readonly string[],
  ): Promise<void> {
    if (counterparts.length === 0) return;
    const toStop = counterparts.filter((otherId) => this.sources()[otherId]?.enabled === false);
    if (toStop.length === 0) return;
    await Promise.all(toStop.map((otherId) => this.stopPlugin(otherId)));
    for (const otherId of toStop) {
      this.errors.delete(otherId);
      this.logger.info(
        { disabledPluginId: otherId, activePluginId },
        "Disabled counterpart plugin to prevent duplicate hook or tool collisions",
      );
      this.notify(otherId);
    }
  }

  private async restoreDisabledCounterparts(counterparts: readonly string[]): Promise<void> {
    for (const otherId of counterparts) {
      try {
        await this.patchSource(otherId, (source) => ({ ...source, enabled: true }));
        if (this.canPublish(otherId)) await this.startConfigured(otherId);
      } catch (restoreError) {
        this.logger.warn(
          { err: restoreError, pluginId: otherId },
          "Failed to restore counterpart plugin after failed install",
        );
      } finally {
        this.notify(otherId);
      }
    }
  }

  private async removeSource(pluginId: string): Promise<void> {
    await this.configStore.patch((current) => {
      const sources = { ...current.plugins };
      delete sources[pluginId];
      return { plugins: sources };
    });
  }

  private async requireItem(pluginId: string): Promise<PluginListItem> {
    const item = (await this.listPlugins()).find((plugin) => plugin.id === pluginId);
    if (!item) throw new Error(`Plugin is not configured: ${pluginId}`);
    return item;
  }

  private notify(pluginId: string): void {
    for (const listener of this.listeners) listener(pluginId);
  }

  private isPluginRunning(pluginId: string): boolean {
    return this.runtime.catalog().some((plugin) => plugin.id === pluginId);
  }

  private isEnabledRequired(pluginId: string): boolean {
    const source = this.configStore.get().plugins?.[pluginId];
    return source !== undefined && source.enabled !== false && source.required === true;
  }

  private async rollbackRequiredEnable(pluginId: string): Promise<void> {
    try {
      await this.patchSource(pluginId, (source) => ({ ...source, enabled: false }));
    } catch (rollbackError) {
      if (await this.shouldFailClosedAfterRestartError(pluginId)) {
        this.reportRequiredPluginFailure(
          pluginId,
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        );
      }
    }
  }

  private async waitForPendingOperations(pluginId: string): Promise<void> {
    while (true) {
      const pending = this.pendingOperations.get(pluginId);
      if (!pending) break;
      await pending.completion.catch(() => {});
      if (this.pendingOperations.get(pluginId) === pending) break;
    }
  }

  private async shouldFailClosedAfterRestartError(pluginId: string): Promise<boolean> {
    await this.waitForPendingOperations(pluginId);
    return (
      !this.stopping &&
      this.isEnabledRequired(pluginId) &&
      !this.globalStartsBlocked &&
      this.configStore.get().pluginsEnabled === true
    );
  }

  private reportRequiredPluginFailure(pluginId: string, reason: string): void {
    if (this.requiredFailureReported) return;
    this.requiredFailureReported = true;
    this.logger.fatal(
      { pluginId, reason },
      "Required plugin stopped unexpectedly; triggering fail-closed daemon shutdown",
    );
    this.dependencies.onRequiredPluginFailure?.({ pluginId, reason });
  }
}

function resolveLocalPluginPath(directory: string, pluginPath: string | undefined): string {
  if (!pluginPath) return directory;
  if (path.isAbsolute(pluginPath)) throw new Error("Plugin path must be relative to the source");
  const pluginDirectory = path.resolve(directory, pluginPath);
  const relative = path.relative(directory, pluginDirectory);
  const escapesSource =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (escapesSource) throw new Error("Plugin path must stay inside the source directory");
  return pluginDirectory;
}
