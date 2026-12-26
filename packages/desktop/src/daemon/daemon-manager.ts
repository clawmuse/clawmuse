import { readControlledOnlyPolicy } from "./remote-access-policy.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { app, ipcMain, powerMonitor } from "electron";
import log from "electron-log/main";
import {
  resolvePaseoHome,
  ensurePrivateDirectory,
  waitForDaemonReady,
  readDaemonInstance,
  isSameDaemonInstance,
  type DaemonInstance,
} from "@getpaseo/server/daemon-files";
import { getDesktopBuildIdentity, isLocalDesktopBuild } from "../build-variant.js";
import {
  createDesktopAttachmentManager,
  type DesktopAttachmentManager,
} from "../features/attachments.js";
import type { stopDaemonInstance } from "@getpaseo/server/daemon-control";
import type { AppUpdateCheckIntent, AppReleaseChannel } from "../features/app-update-types.js";
import type { AppUpdateInstallResult } from "../features/app-update-service.js";
import {
  getBundledCliShimPath,
  getCliInstallStatus,
  installCli,
  uninstallCli,
} from "../integrations/cli-install/index.js";
import { windowTransport } from "./local-transport.js";
import { createNodeEntrypointInvocation, resolveDaemonRunnerEntrypoint } from "./runtime-paths.js";
import {
  ExternalCliCommandError,
  runExternalCliJsonCommand,
  runExternalCliTextCommand,
} from "./cli/external.js";
import {
  createDesktopSettingsCommandHandlers,
  type DesktopCommandHandler,
} from "../settings/desktop-settings-commands.js";
import type { DesktopSettings } from "../settings/desktop-settings.js";
import { getDesktopSettingsStore } from "../settings/desktop-settings-electron.js";
import { isRunningUnderARM64Translation } from "../system/arm64-translation.js";
import { describeSandbox } from "../diagnostics/sandbox.js";
import { getDesktopAppLogs } from "../diagnostics/app-logs.js";
import { getDesktopUpdaterDiagnostics } from "../diagnostics/updater.js";
import {
  deleteLegacySkillSelection,
  readLegacySkillSelection,
} from "../integrations/legacy-skill-selection.js";
import { tailFile } from "../diagnostics/tail-file.js";

function loadDaemonControl() {
  return import("@getpaseo/server/daemon-control");
}

function loadServerConfiguration() {
  return import("@getpaseo/server/configuration");
}

function loadAutoUpdater() {
  return import("../features/auto-updater.js");
}

function loadRendererOta() {
  return import("../features/renderer-ota/index.js");
}

const DAEMON_LOG_FILENAME = "daemon.log";
// The address @getpaseo/server writes into a home that has no configuration yet.
const RELEASE_DAEMON_LISTEN = "127.0.0.1:6767";
let ownedLaunch: { home: string; instance: DaemonInstance } | null = null;

type DesktopDaemonState = "starting" | "running" | "stopped" | "errored";
const DESKTOP_DAEMON_STOP_REASON_VALUES = [
  "manual_ipc",
  "settings",
  "host_remove",
  "quit",
  "app_update",
  "version_mismatch",
  "restart",
] as const;
export type DesktopDaemonStopReason = (typeof DESKTOP_DAEMON_STOP_REASON_VALUES)[number];

const DESKTOP_DAEMON_STOP_REASONS = new Set<string>(DESKTOP_DAEMON_STOP_REASON_VALUES);
const DEFAULT_DESKTOP_DAEMON_STOP_REASON: DesktopDaemonStopReason = "manual_ipc";

export interface DesktopDaemonStatus {
  controlledOnly?: boolean;
  serverId: string;
  status: DesktopDaemonState;
  listen: string | null;
  ownerEndpoint?: string;
  hostname: string | null;
  pid: number | null;
  home: string;
  version: string | null;
  desktopManaged: boolean;
  ownedByDesktop: boolean;
  startedAt: string | null;
  error: string | null;
}

interface DesktopDaemonLogs {
  logPath: string;
  contents: string;
}

function parseReleaseChannel(
  args: Record<string, unknown> | undefined,
): AppReleaseChannel | undefined {
  if (args?.releaseChannel === "nightly") {
    return "nightly";
  }
  if (args?.releaseChannel === "stable") {
    return "stable";
  }
  return undefined;
}

function parseAppUpdateCheckIntent(
  args: Record<string, unknown> | undefined,
): AppUpdateCheckIntent {
  return args?.intent === "manual" ? "manual" : "automatic";
}

function parseDesktopDaemonStopReason(
  args: Record<string, unknown> | undefined,
): DesktopDaemonStopReason {
  const reason = args?.reason;
  if (typeof reason === "string" && DESKTOP_DAEMON_STOP_REASONS.has(reason)) {
    return reason as DesktopDaemonStopReason;
  }
  return DEFAULT_DESKTOP_DAEMON_STOP_REASON;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function getPaseoHome(): string {
  return resolvePaseoHome(process.env);
}

function logFilePath(): string {
  return path.join(getPaseoHome(), DAEMON_LOG_FILENAME);
}

export function isDesktopManagedDaemonRunningSync(): boolean {
  if (!ownedLaunch) return false;
  try {
    const lock = JSON.parse(readFileSync(path.join(ownedLaunch.home, "paseo.pid"), "utf8"));
    return isSameDaemonInstance(lock, ownedLaunch.instance) && isProcessRunning(lock.pid);
  } catch {
    return false;
  }
}

export async function stopDesktopDaemonViaCli(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
): Promise<void> {
  await stopDesktopDaemon(reason);
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

function logDesktopDaemonLifecycle(message: string, details?: Record<string, unknown>): void {
  log.info("[desktop daemon]", message, {
    pid: process.pid,
    ...details,
  });
}

function statusFromDaemonProbe(
  payload: Record<string, unknown>,
  home: string,
): DesktopDaemonStatus {
  const controlledOnly = readControlledOnlyPolicy(home);
  const local = typeof payload.localDaemon === "string" ? payload.localDaemon : "stopped";
  const processAlive = local === "running" || local === "not_ready";
  let status: DesktopDaemonState = "stopped";
  if (local === "not_ready") status = "starting";
  if (local === "running") status = "running";
  return {
    controlledOnly,
    serverId: typeof payload.serverId === "string" ? payload.serverId : stoppedServerId(home),
    status,
    listen: typeof payload.listen === "string" ? payload.listen : null,
    ownerEndpoint: typeof payload.ownerEndpoint === "string" ? payload.ownerEndpoint : undefined,
    hostname:
      status === "running" && typeof payload.hostname === "string" ? payload.hostname : null,
    pid: processAlive && typeof payload.pid === "number" ? payload.pid : null,
    home,
    version: typeof payload.daemonVersion === "string" ? payload.daemonVersion : null,
    desktopManaged: payload.desktopManaged === true,
    startedAt: typeof payload.startedAt === "string" ? payload.startedAt : null,
    ownedByDesktop: Boolean(
      ownedLaunch &&
      ownedLaunch.home === home &&
      payload.pid === ownedLaunch.instance.pid &&
      payload.startedAt === ownedLaunch.instance.startedAt,
    ),
    error: null,
  };
}

function stoppedServerId(home: string): string {
  return readControlledOnlyPolicy(home) ? readSavedServerId(home) : "";
}

function readSavedServerId(home: string): string {
  try {
    return readFileSync(path.join(home, "server-id"), "utf8").trim();
  } catch {
    return "";
  }
}

function resolveDesktopAppVersion(): string {
  if (app.isPackaged) {
    return app.getVersion();
  }

  try {
    const packageJsonPath = path.join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
      return pkg.version.trim();
    }
  } catch {
    // Fall back to Electron's default version if the package metadata is unavailable.
  }

  return app.getVersion();
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

export async function resolveDesktopDaemonStatus(): Promise<DesktopDaemonStatus> {
  const home = getPaseoHome();

  try {
    // The app polls this while no local daemon runs. Answer that case in-process,
    // since launching the CLI once per poll keeps spawning processes while idle.
    if (!(await readDaemonInstance(home))) {
      return statusFromDaemonProbe({ localDaemon: "stopped" }, home);
    }

    const payload = (await runExternalCliJsonCommand([
      "daemon",
      "status",
      "--home",
      home,
      "--json",
    ])) as Record<string, unknown>;
    return statusFromDaemonProbe(payload, home);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logDesktopDaemonLifecycle("resolveStatus failed", { error: errorMessage });
    return {
      controlledOnly: readControlledOnlyPolicy(home),
      serverId: stoppedServerId(home),
      status: "errored",
      listen: null,
      hostname: null,
      pid: null,
      home,
      version: null,
      desktopManaged: false,
      ownedByDesktop: false,
      startedAt: null,
      error: errorMessage,
    };
  }
}

function normalizeVersion(version: string | null): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^v/i, "");
}

function shouldRestartForVersion(current: DesktopDaemonStatus): boolean {
  if (!current.desktopManaged) return false;
  const appVersion = normalizeVersion(resolveDesktopAppVersion());
  const daemonVersion = normalizeVersion(current.version);
  return Boolean(appVersion && daemonVersion && appVersion !== daemonVersion);
}

function assertBuiltInDaemonManagementEnabled(settings: DesktopSettings): void {
  if (!settings.daemon.manageBuiltInDaemon) {
    throw new Error("Built-in daemon management is disabled.");
  }
}

/**
 * Keeps a local build's daemon off the port an installed release listens on. The daemon and
 * the CLI both write the release address into a home that has no configuration yet, so that
 * address is replaced; any other one was chosen on purpose and stays.
 */
export async function pinLocalDaemonListen(home: string, listen: string): Promise<void> {
  const { editPersistedConfig, readPersistedConfig } = await loadServerConfiguration();
  const current = readPersistedConfig(home, { defaultsIfMissing: true }).daemon?.listen;
  if (current !== listen && (current == null || current === RELEASE_DAEMON_LISTEN)) {
    editPersistedConfig(home, "daemon.listen", { value: listen });
  }
}

async function startDaemon(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());

  const current = await resolveDesktopDaemonStatus();
  logDesktopDaemonLifecycle("initial status check before start", {
    status: current.status,
    pid: current.pid,
    listen: current.listen,
    serverId: current.serverId || null,
    error: current.error,
    desktopManaged: current.desktopManaged,
  });
  if (current.status === "running" || current.status === "starting") {
    if (shouldRestartForVersion(current)) {
      logDesktopDaemonLifecycle("daemon version mismatch, restarting", {
        appVersion: normalizeVersion(resolveDesktopAppVersion()),
        daemonVersion: normalizeVersion(current.version),
      });
      await stopDesktopDaemon("version_mismatch");
    } else if (current.status === "running") {
      return current;
    }
  }

  const { startDaemonInstance } = await loadDaemonControl();
  const home = getPaseoHome();
  // Packaged daemons outlive their launcher and its cwd (sudo, temporary extraction,
  // or a removed project). Source-mode --import tsx still resolves from the checkout.
  const cwd = app.isPackaged ? home : undefined;
  if (cwd) ensurePrivateDirectory(cwd);
  const { daemonListen } = getDesktopBuildIdentity();
  if (daemonListen) await pinLocalDaemonListen(home, daemonListen);
  const invocation = createNodeEntrypointInvocation({
    entrypoint: resolveDaemonRunnerEntrypoint(),
    argvMode: "node-script",
    args: [],
    baseEnv: process.env,
  });
  const launch = await startDaemonInstance({
    home,
    cwd,
    ...invocation,
    env: { ...invocation.env, PASEO_CLI: getBundledCliShimPath() },
    mode: "managed",
    desktopManaged: true,
    onAcquired: (instance) => {
      ownedLaunch = { home, instance };
    },
  });
  // An existing or concurrently acquired supervisor may still be booting. Keep
  // the renderer's startup request pending until this exact instance is ready.
  await waitForDaemonReady(home, { instance: launch.instance });
  return resolveDesktopDaemonStatus();
}

export async function stopDesktopDaemon(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
  confirmedInstance?: { pid: number; startedAt: string },
): Promise<DesktopDaemonStatus> {
  const home = getPaseoHome();
  const instance = await readDaemonInstance(home);
  const launchedThisSession = Boolean(
    instance &&
    ownedLaunch &&
    ownedLaunch.home === home &&
    isSameDaemonInstance(instance, ownedLaunch.instance),
  );
  const owned = launchedThisSession || (await replacesDesktopDaemon(reason, instance));
  const explicit =
    reason === "manual_ipc" &&
    confirmedInstance &&
    instance &&
    instance.pid === confirmedInstance.pid &&
    instance.startedAt === confirmedInstance.startedAt;
  if (confirmedInstance && !explicit)
    throw new Error(
      "Daemon changed since confirmation; inspect its current home and PID before stopping it.",
    );
  if (!instance || (!owned && !explicit)) return resolveDesktopDaemonStatus();
  const keepTerminals = keepsTerminalsOnStop(reason, process.platform);
  logDesktopDaemonLifecycle("stopping captured supervisor", {
    reason,
    pid: instance.pid,
    owned,
    keepTerminals,
  });
  await stopCapturedDaemon({ home, instance, reason, keepTerminals });
  if (launchedThisSession) ownedLaunch = null;
  return resolveDesktopDaemonStatus();
}

let updateInstallation: Promise<AppUpdateInstallResult> | null = null;

async function restoreDaemonAfterFailedUpdate(installError: unknown): Promise<void> {
  try {
    const status = await startDaemon();
    if (status.status !== "running") {
      throw new Error(status.error ?? "Local daemon is not ready.");
    }
    logDesktopDaemonLifecycle("restored daemon after failed app update", { pid: status.pid });
  } catch (recoveryError) {
    log.error("[desktop daemon] failed to restore daemon after app update", recoveryError);
    throw new Error(
      `Update did not complete (${String(installError)}). Local daemon recovery failed: ${String(recoveryError)}`,
      { cause: recoveryError },
    );
  }
}

async function installAppUpdate(
  args: Record<string, unknown> | undefined,
): Promise<AppUpdateInstallResult> {
  let restoreDaemon = false;
  let result: AppUpdateInstallResult;
  try {
    const { downloadAndInstallUpdate } = await loadAutoUpdater();
    result = await downloadAndInstallUpdate(
      {
        currentVersion: resolveDesktopAppVersion(),
        releaseChannel: await resolveRequestedReleaseChannel(args),
      },
      async () => {
        // Record ownership before stopping: even a partially failed shutdown
        // must restore the daemon, but an attached or stopped host stays alone.
        const instance = await readDaemonInstance(getPaseoHome());
        restoreDaemon =
          isDesktopManagedDaemonRunningSync() ||
          (await replacesDesktopDaemon("app_update", instance));
        await stopDesktopDaemon("app_update");
      },
    );
  } catch (error) {
    if (restoreDaemon) await restoreDaemonAfterFailedUpdate(error);
    throw error;
  }
  if (restoreDaemon && !result.installed) {
    await restoreDaemonAfterFailedUpdate(new Error(result.message));
  }
  return result;
}

/** An app update or a version mismatch replaces the daemon with the one this Desktop bundles. */
function isReplacement(reason: DesktopDaemonStopReason): boolean {
  return reason === "app_update" || reason === "version_mismatch";
}

/**
 * While Desktop manages the built-in daemon, a replacement applies to every daemon Desktop
 * launched, which `paseo.pid` records as `desktopManaged`. That includes one an earlier Desktop
 * session left running. Other automatic stops apply only to a daemon this session launched.
 */
async function replacesDesktopDaemon(
  reason: DesktopDaemonStopReason,
  instance: DaemonInstance | null,
): Promise<boolean> {
  if (!isReplacement(reason) || instance?.desktopManaged !== true) return false;
  return (await getDesktopSettingsStore().get()).daemon.manageBuiltInDaemon;
}

export interface StopCapturedDaemonInput {
  home: string;
  instance: DaemonInstance;
  reason: DesktopDaemonStopReason;
  keepTerminals: boolean;
  stopInstance?: typeof stopDaemonInstance;
  runCliJson?: typeof runExternalCliJsonCommand;
  log?: typeof logDesktopDaemonLifecycle;
}

/** Stops the supervisor desktop captured, keeping its terminals when asked and supported. */
export async function stopCapturedDaemon(input: StopCapturedDaemonInput): Promise<void> {
  const stopInstance = input.stopInstance ?? (await loadDaemonControl()).stopDaemonInstance;
  const runCliJson = input.runCliJson ?? runExternalCliJsonCommand;
  const logLifecycle = input.log ?? logDesktopDaemonLifecycle;
  const stop = (keep: boolean) =>
    stopInstance(input.home, {
      instance: input.instance,
      timeoutMs: 15_000,
      keepTerminals: keep,
      requestShutdown: async (ready) => {
        await runCliJson([
          "daemon",
          "stop",
          "--host",
          ready.ownerEndpoint ?? ready.listen,
          ...(keep ? ["--keep-terminals"] : []),
          ...(input.reason === "app_update" ? ["--app-update"] : []),
          "--json",
        ]);
      },
    });
  try {
    await stop(input.keepTerminals);
  } catch (error) {
    // The CLI refuses a keep stop before sending anything when the daemon predates the feature;
    // that daemon closes terminals on every stop, as every upgrade did before.
    if (
      !input.keepTerminals ||
      !(error instanceof ExternalCliCommandError) ||
      error.code !== "TERMINALS_KEEP_UNSUPPORTED"
    ) {
      throw error;
    }
    const version = typeof error.error?.version === "string" ? error.error.version : "unknown";
    logLifecycle(`daemon v${version} cannot keep terminals; stopping it and closing them`, {
      reason: input.reason,
      pid: input.instance.pid,
    });
    await stop(false);
  }
}

/**
 * Whether a desktop stop keeps the daemon's terminals running for the daemon that replaces it.
 * Only when one comes straight back (an app update, a version-mismatch restart), and never on
 * Windows: a surviving terminal worker runs Paseo.exe and would lock the install folder the
 * update replaces. Quit, Settings, host removal and manual stops close terminals.
 */
export function keepsTerminalsOnStop(
  reason: DesktopDaemonStopReason,
  platform: NodeJS.Platform,
): boolean {
  if (platform === "win32") return false;
  return isReplacement(reason);
}

async function restartDaemon(): Promise<DesktopDaemonStatus> {
  await runExternalCliJsonCommand(["daemon", "restart", "--home", getPaseoHome(), "--json"]);
  return resolveDesktopDaemonStatus();
}

function getDaemonLogs(): DesktopDaemonLogs {
  const logPath = logFilePath();
  return {
    logPath,
    contents: tailFile(logPath, 100),
  };
}

async function getCliDaemonStatus(): Promise<string> {
  return await runExternalCliTextCommand(["daemon", "status", "--home", getPaseoHome()]);
}

async function getLocalDaemonVersion(): Promise<{ version: string | null; error: string | null }> {
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running") {
    return { version: null, error: "Daemon is not running." };
  }
  return {
    version: status.version,
    error: status.version ? null : "Running daemon did not report a version.",
  };
}

async function resolveRequestedReleaseChannel(
  args: Record<string, unknown> | undefined,
): Promise<AppReleaseChannel> {
  const explicit = parseReleaseChannel(args);
  if (explicit) return explicit;
  try {
    return (await getDesktopSettingsStore().get()).releaseChannel;
  } catch (error) {
    console.warn(
      "[auto-updater] Failed to read release channel from desktop settings, defaulting to stable:",
      error,
    );
    return "stable";
  }
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

/** The `clawmuse` commands on this machine point at the installed release. A local build must not move them. */
function guardLocalBuildCliInstall(install: () => Promise<unknown>): Promise<unknown> {
  if (!isLocalDesktopBuild()) return install();
  return Promise.reject(
    new Error(
      "A local build does not install its CLI. The commands on this computer belong to the installed release.",
    ),
  );
}

export function createDaemonCommandHandlers(options?: {
  attachments?: DesktopAttachmentManager;
}): Record<string, DesktopCommandHandler> {
  const attachments = options?.attachments ?? createDesktopAttachmentManager();
  return {
    ...createDesktopSettingsCommandHandlers({ settingsStore: getDesktopSettingsStore() }),
    desktop_get_runtime_info: () => ({
      appVersion: resolveDesktopAppVersion(),
      runningUnderARM64Translation: isRunningUnderARM64Translation(),
    }),
    desktop_daemon_status: (args) => {
      if (args?.policyOnly === true)
        return { controlledOnly: readControlledOnlyPolicy(getPaseoHome()) };
      return resolveDesktopDaemonStatus();
    },
    start_desktop_daemon: () => startDaemon(),
    stop_desktop_daemon: (args) =>
      stopDesktopDaemon(
        parseDesktopDaemonStopReason(args),
        typeof args?.pid === "number" && typeof args.startedAt === "string"
          ? { pid: args.pid, startedAt: args.startedAt }
          : undefined,
      ),
    restart_desktop_daemon: () => restartDaemon(),
    desktop_daemon_logs: () => getDaemonLogs(),
    desktop_sandbox_diagnostics: () =>
      describeSandbox({
        disabled: app.commandLine.hasSwitch("no-sandbox"),
        launcherReason: process.env.PASEO_DESKTOP_SANDBOX_REASON,
      }),
    desktop_app_logs: () => getDesktopAppLogs(),
    desktop_update_diagnostics: () => getDesktopUpdaterDiagnostics(),
    desktop_get_system_idle_time: () => powerMonitor.getSystemIdleTime() * 1000,
    cli_daemon_status: () => getCliDaemonStatus(),
    write_attachment_base64: (args, context) =>
      attachments.writeAttachmentBase64(args ?? {}, context?.senderWebContentsId),
    write_attachment_bytes: (args, context) =>
      attachments.writeAttachmentBytes(args ?? {}, context?.senderWebContentsId),
    copy_attachment_file: (args, context) =>
      attachments.copyAttachmentFileToManagedStorage(args ?? {}, context?.senderWebContentsId),
    read_file_base64: (args, context) =>
      attachments.readManagedFileBase64(args ?? {}, context?.senderWebContentsId),
    find_attachment_file: (args, context) =>
      attachments.findManagedAttachmentFile(args ?? {}, context?.senderWebContentsId),
    delete_attachment_file: (args, context) =>
      attachments.deleteManagedAttachmentFile(args ?? {}, context?.senderWebContentsId),
    garbage_collect_attachment_files: (args, context) =>
      attachments.garbageCollectManagedAttachmentFiles(args ?? {}, context?.senderWebContentsId),
    open_local_daemon_transport: (args, context) =>
      windowTransport(context?.senderWebContentsId).open(args),
    send_local_daemon_transport_message: (args, context) => {
      return windowTransport(context?.senderWebContentsId).send(
        args as { sessionId: string; text?: string; binaryBase64?: string },
      );
    },
    close_local_daemon_transport: (args, context) => {
      const sessionId =
        typeof args === "object" && args !== null && "sessionId" in args
          ? (args as { sessionId: string }).sessionId
          : "";
      if (sessionId) windowTransport(context?.senderWebContentsId).close(sessionId);
    },
    check_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      const releaseChannel = await resolveRequestedReleaseChannel(args);
      const intent = parseAppUpdateCheckIntent(args);
      const { checkForAppUpdate } = await loadAutoUpdater();
      return checkForAppUpdate({
        currentVersion,
        releaseChannel,
        intent,
      });
    },
    install_app_update: (args) => {
      updateInstallation ??= installAppUpdate(args).finally(() => {
        updateInstallation = null;
      });
      return updateInstallation;
    },
    get_renderer_ota_status: async () => (await loadRendererOta()).getRendererOtaStatus(),
    check_renderer_ota_update: async (args) => {
      const releaseChannel = await resolveRequestedReleaseChannel(args);
      const intent = parseAppUpdateCheckIntent(args);
      return (await loadRendererOta()).checkForRendererOtaUpdate({ releaseChannel, intent });
    },
    apply_renderer_ota_update: async () => (await loadRendererOta()).applyRendererOtaUpdate(),
    rollback_renderer_ota_update: async () => (await loadRendererOta()).rollbackRendererOtaUpdate(),
    confirm_renderer_ota_boot: async () => (await loadRendererOta()).confirmRendererOtaBoot(),
    get_local_daemon_version: () => getLocalDaemonVersion(),
    install_cli: () => guardLocalBuildCliInstall(installCli),
    uninstall_cli: () => guardLocalBuildCliInstall(uninstallCli),
    get_cli_install_status: () => getCliInstallStatus(),
    read_legacy_skill_selection: () => readLegacySkillSelection(),
    delete_legacy_skill_selection: () => deleteLegacySkillSelection(),
  };
}

export function registerDaemonManager(options?: { attachments?: DesktopAttachmentManager }): void {
  const handlers = createDaemonCommandHandlers(options);

  ipcMain.handle("paseo:invoke", async (event, command: string, args?: Record<string, unknown>) => {
    const handler = handlers[command];
    if (!handler) {
      throw new Error(`Unknown desktop command: ${command}`);
    }
    return await handler(args, { senderWebContentsId: event.sender.id });
  });
}
