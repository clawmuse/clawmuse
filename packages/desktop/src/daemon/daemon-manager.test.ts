import { readFileSync, unlinkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDesktopAttachmentManager } from "../features/attachments";
import { DEFAULT_DESKTOP_SETTINGS } from "../settings/desktop-settings";
import { ExternalCliCommandError } from "./cli/external";
import { DaemonInstanceError } from "@getpaseo/server/daemon-control";
import {
  createDaemonCommandHandlers,
  keepsTerminalsOnStop,
  stopCapturedDaemon,
  type DesktopDaemonStopReason,
} from "./daemon-manager";

const mocks = vi.hoisted(() => ({
  paseoHome: "",
  isPackaged: true,
  settingsError: null as Error | null,
  settings: {
    releaseChannel: "stable" as "stable" | "nightly",
    updates: {
      mode: "automatic" as "automatic" | "notify" | "off",
    },
    notifications: {
      playSound: true,
    },
    daemon: {
      manageBuiltInDaemon: true,
      keepRunningAfterQuit: true,
    },
  },
  checkForAppUpdate: vi.fn(),
  runExternalCliJsonCommand: vi.fn(),
  runExternalCliTextCommand: vi.fn(),
  createNodeEntrypointInvocation: vi.fn(() => ({
    command: "node",
    args: [],
    env: {},
  })),
  spawnProcess: vi.fn(),
  startDaemonInstance:
    vi.fn<typeof import("@getpaseo/server/daemon-control").startDaemonInstance>(),
  stopDaemonInstance: vi.fn<typeof import("@getpaseo/server/daemon-control").stopDaemonInstance>(),
  downloadAndInstallUpdate:
    vi.fn<typeof import("../features/auto-updater.js").downloadAndInstallUpdate>(),
  logInfo: vi.fn(),
  logError: vi.fn(),
  appLogPath: "",
  getElectronLogFile: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => mocks.paseoHome),
    getVersion: vi.fn(() => "1.2.3"),
    get isPackaged() {
      return mocks.isPackaged;
    },
  },
  autoUpdater: undefined,
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn() },
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: mocks.logInfo,
    error: mocks.logError,
    transports: {
      file: {
        getFile: mocks.getElectronLogFile,
      },
    },
  },
}));

// Daemon command tests run outside Electron; updater behavior has its own suite.
vi.mock("../features/auto-updater.js", () => ({
  checkForAppUpdate: mocks.checkForAppUpdate,
  downloadAndInstallUpdate: mocks.downloadAndInstallUpdate,
}));

vi.mock("@getpaseo/server/daemon-control", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  spawnProcess: mocks.spawnProcess,
  startDaemonInstance: mocks.startDaemonInstance,
  stopDaemonInstance: mocks.stopDaemonInstance,
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => {
      if (mocks.settingsError) {
        throw mocks.settingsError;
      }
      return mocks.settings;
    },
    patch: vi.fn(),
    migrateLegacyRendererSettings: vi.fn(),
  }),
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: mocks.createNodeEntrypointInvocation,
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({
    entryPath: path.join(mocks.paseoHome, "daemon.js"),
    execArgv: [],
  })),
}));

vi.mock("./cli/external.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runExternalCliJsonCommand: mocks.runExternalCliJsonCommand,
  runExternalCliTextCommand: mocks.runExternalCliTextCommand,
}));

describe("daemon-manager commands", () => {
  let fixtureRoot: string;
  let originalPaseoHome: string | undefined;

  it("reports persisted controlled-only policy while the daemon is stopped", async () => {
    mkdirSync(mocks.paseoHome, { recursive: true });
    writeFileSync(
      path.join(mocks.paseoHome, "remote-access.json"),
      JSON.stringify({ controlledOnly: true }),
    );
    writeFileSync(path.join(mocks.paseoHome, "server-id"), "srv_controlled");
    const status = await createDaemonCommandHandlers().desktop_daemon_status();
    expect(status).toMatchObject({
      controlledOnly: true,
      serverId: "srv_controlled",
      status: "stopped",
    });
  });

  beforeEach(() => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), "paseo daemon manager "));
    originalPaseoHome = process.env.PASEO_HOME;
    mocks.paseoHome = path.join(fixtureRoot, "home");
    mocks.isPackaged = true;
    process.env.PASEO_HOME = mocks.paseoHome;
    mocks.appLogPath = path.join(fixtureRoot, "main.log");
    mocks.settingsError = null;
    mocks.settings = DEFAULT_DESKTOP_SETTINGS;
    mocks.checkForAppUpdate.mockReset();
    mocks.downloadAndInstallUpdate.mockReset();
    mocks.runExternalCliJsonCommand.mockReset();
    mocks.runExternalCliTextCommand.mockReset();
    mocks.createNodeEntrypointInvocation.mockReset();
    mocks.createNodeEntrypointInvocation.mockReturnValue({ command: "node", args: [], env: {} });
    mocks.spawnProcess.mockReset();
    mocks.downloadAndInstallUpdate.mockReset();
    mocks.startDaemonInstance.mockReset();
    mocks.stopDaemonInstance.mockReset();
    mocks.logInfo.mockReset();
    mocks.logError.mockReset();
    mocks.getElectronLogFile.mockReset();
    mocks.getElectronLogFile.mockReturnValue({ path: mocks.appLogPath });
  });

  afterEach(() => {
    if (originalPaseoHome === undefined) {
      delete process.env.PASEO_HOME;
    } else {
      process.env.PASEO_HOME = originalPaseoHome;
    }
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  function setupUpdateDaemon() {
    let generation = 0;
    const lockPath = path.join(mocks.paseoHome, "paseo.pid");
    mkdirSync(mocks.paseoHome, { recursive: true });
    mocks.startDaemonInstance.mockImplementation(async (input) => {
      const instance = {
        pid: process.pid,
        // A fresh CI VM rejects locks stamped before its current boot.
        startedAt: new Date(Date.now() + generation++).toISOString(),
        hostname: hostname(),
        uid: process.getuid?.() ?? 0,
        listen: "127.0.0.1:6799",
        desktopManaged: input.mode === "managed",
      };
      writeFileSync(lockPath, JSON.stringify(instance));
      input.onAcquired?.(instance);
      return { instance, spawned: true };
    });
    mocks.stopDaemonInstance.mockImplementation(async () => {
      unlinkSync(lockPath);
      return { action: "stopped", pid: process.pid, forced: false, usedLifecycleRpc: false };
    });
    mocks.runExternalCliJsonCommand.mockImplementation(async () => {
      const instance = JSON.parse(readFileSync(lockPath, "utf8"));
      return {
        ...instance,
        localDaemon: "running",
        daemonVersion: "1.2.3",
        serverId: "srv_update",
      };
    });
    return createDaemonCommandHandlers();
  }

  it("creates a stable working directory for a downloaded desktop daemon", async () => {
    const commands = setupUpdateDaemon();
    rmSync(mocks.paseoHome, { recursive: true });
    await commands.start_desktop_daemon();
    expect(mocks.startDaemonInstance).toHaveBeenCalledWith(
      expect.objectContaining({ home: mocks.paseoHome, cwd: mocks.paseoHome }),
    );
    expect(await commands.desktop_daemon_status()).toMatchObject({ status: "running" });
  });

  it("preserves source-mode loader resolution from the checkout", async () => {
    mocks.isPackaged = false;
    const commands = setupUpdateDaemon();
    await commands.start_desktop_daemon();
    expect(mocks.startDaemonInstance).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: undefined }),
    );
  });

  it("preserves a readiness failure instead of returning an incomplete connection", async () => {
    const commands = setupUpdateDaemon();
    const failure = new DaemonInstanceError("DAEMON_NOT_READY", "Supervisor is still starting");
    mocks.startDaemonInstance.mockRejectedValueOnce(failure);
    await expect(commands.start_desktop_daemon()).rejects.toBe(failure);
  });

  it("waits for an already starting supervisor before returning its connection", async () => {
    const commands = setupUpdateDaemon();
    await mocks.startDaemonInstance({
      home: mocks.paseoHome,
      command: "node",
      args: [],
      env: {},
      mode: "managed",
    });
    const lockPath = path.join(mocks.paseoHome, "paseo.pid");
    const ready = JSON.parse(readFileSync(lockPath, "utf8"));
    const starting = { ...ready, listen: null };
    writeFileSync(lockPath, JSON.stringify(starting));
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce({
      ...starting,
      localDaemon: "not_ready",
    });
    mocks.startDaemonInstance.mockImplementationOnce(async () => {
      writeFileSync(lockPath, JSON.stringify(ready));
      return { instance: starting, spawned: false };
    });

    expect(await commands.start_desktop_daemon()).toMatchObject({
      status: "running",
      serverId: "srv_update",
      listen: ready.listen,
    });
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
  });

  it("restores the owned daemon before returning an installer failure, and permits a retry", async () => {
    const commands = setupUpdateDaemon();
    await commands.start_desktop_daemon();
    mocks.downloadAndInstallUpdate.mockImplementation(async (_input, beforeQuit) => {
      await beforeQuit?.();
      expect(await commands.desktop_daemon_status()).toMatchObject({ status: "stopped" });
      throw new Error("No authentication agent found.");
    });

    await expect(commands.install_app_update()).rejects.toThrow("No authentication agent found.");
    expect(await commands.desktop_daemon_status()).toMatchObject({
      status: "running",
      serverId: "srv_update",
      ownedByDesktop: true,
    });
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);

    mocks.downloadAndInstallUpdate.mockImplementationOnce(async (_input, beforeQuit) => {
      await beforeQuit?.();
      return { installed: true, version: "1.2.4", message: "Restarting" };
    });
    expect(await commands.install_app_update()).toMatchObject({ installed: true });
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);
    expect(await commands.desktop_daemon_status()).toMatchObject({ status: "stopped" });
  });

  it("restores a daemon even when shutdown reports failure after the process exits", async () => {
    const commands = setupUpdateDaemon();
    await commands.start_desktop_daemon();
    mocks.stopDaemonInstance.mockImplementationOnce(async () => {
      unlinkSync(path.join(mocks.paseoHome, "paseo.pid"));
      throw new Error("Shutdown confirmation failed");
    });
    mocks.downloadAndInstallUpdate.mockImplementation(async (_input, beforeQuit) => {
      await beforeQuit?.();
      throw new Error("Installer should not be reached");
    });
    await expect(commands.install_app_update()).rejects.toThrow("Shutdown confirmation failed");
    expect(await commands.desktop_daemon_status()).toMatchObject({
      status: "running",
      ownedByDesktop: true,
    });
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);
  });

  it("does not start a previously stopped daemon when installation fails", async () => {
    const commands = setupUpdateDaemon();
    mocks.downloadAndInstallUpdate.mockImplementation(async (_input, beforeQuit) => {
      await beforeQuit?.();
      throw new Error("Installer failed");
    });
    await expect(commands.install_app_update()).rejects.toThrow("Installer failed");
    expect(mocks.startDaemonInstance).not.toHaveBeenCalled();
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
  });

  it("leaves attached daemons running on update failure", async () => {
    const commands = setupUpdateDaemon();
    await mocks.startDaemonInstance({
      home: mocks.paseoHome,
      command: "node",
      args: [],
      env: {},
      mode: "standalone",
    });
    mocks.downloadAndInstallUpdate.mockImplementation(async (_input, beforeQuit) => {
      await beforeQuit?.();
      throw new Error("Installer failed");
    });
    await expect(commands.install_app_update()).rejects.toThrow("Installer failed");
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(1);
    expect(await commands.desktop_daemon_status()).toMatchObject({
      status: "running",
      ownedByDesktop: false,
    });
  });

  it("reports both installation and recovery errors if the daemon cannot restart", async () => {
    const commands = setupUpdateDaemon();
    await commands.start_desktop_daemon();
    mocks.startDaemonInstance.mockRejectedValueOnce(new Error("Disk full"));
    mocks.downloadAndInstallUpdate.mockImplementation(async (_input, beforeQuit) => {
      await beforeQuit?.();
      throw new Error("Permission denied");
    });
    await expect(commands.install_app_update()).rejects.toThrow(
      /Permission denied.*Local daemon recovery failed: Error: Disk full/,
    );
  });

  it("shares overlapping install requests until recovery finishes", async () => {
    const commands = setupUpdateDaemon();
    await commands.start_desktop_daemon();
    let requestInstall!: () => void;
    const requested = new Promise<void>((resolve) => {
      requestInstall = resolve;
    });
    let rejectInstall!: (error: Error) => void;
    const install = new Promise<never>((_resolve, reject) => {
      rejectInstall = reject;
    });
    mocks.downloadAndInstallUpdate.mockImplementation(async (_input, beforeQuit) => {
      await beforeQuit?.();
      requestInstall();
      return install;
    });
    const first = commands.install_app_update();
    const second = commands.install_app_update();
    const settled = Promise.allSettled([first, second]);
    await requested;
    rejectInstall(new Error("Permission denied"));
    expect(await settled).toEqual([
      { status: "rejected", reason: new Error("Permission denied") },
      { status: "rejected", reason: new Error("Permission denied") },
    ]);
    expect(mocks.downloadAndInstallUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);
    expect(await commands.desktop_daemon_status()).toMatchObject({ status: "running" });
  });

  it("reads the control policy without starting a CLI status probe", async () => {
    expect(await createDaemonCommandHandlers().desktop_daemon_status({ policyOnly: true })).toEqual(
      { controlledOnly: false },
    );
    expect(mocks.runExternalCliJsonCommand).not.toHaveBeenCalled();
  });

  it("returns the Electron main-process log tail from electron-log", () => {
    writeFileSync(
      mocks.appLogPath,
      Array.from({ length: 105 }, (_value, index) => `main log line ${index + 1}`).join("\n"),
    );
    const handlers = createDaemonCommandHandlers();

    expect(handlers.desktop_app_logs()).toEqual({
      logPath: mocks.appLogPath,
      contents: Array.from({ length: 100 }, (_value, index) => `main log line ${index + 6}`).join(
        "\n",
      ),
    });
  });

  it("exposes updater diagnostics through the desktop command boundary", () => {
    const diagnostics = createDaemonCommandHandlers().desktop_update_diagnostics();

    expect(diagnostics).toMatchObject({
      platform: process.platform,
      currentVersion: "1.2.3",
    });
  });

  it("reports a stopped daemon without launching the CLI when no local daemon runs", async () => {
    mkdirSync(mocks.paseoHome);
    writeFileSync(path.join(mocks.paseoHome, "server-id"), "srv_existing\n");
    mocks.runExternalCliJsonCommand.mockResolvedValue({
      home: mocks.paseoHome,
      pid: null,
      startedAt: null,
      listen: null,
      hostname: null,
      localDaemon: "stopped",
      desktopManaged: false,
      connectedDaemon: "not_probed",
    });

    const status = await createDaemonCommandHandlers().desktop_daemon_status();

    expect(status).toMatchObject({ serverId: "", status: "stopped", pid: null });
    expect(mocks.runExternalCliJsonCommand).not.toHaveBeenCalled();
  });

  it("selects owner IPC for a running local daemon even with a wildcard bind", async () => {
    mkdirSync(mocks.paseoHome);
    const instance = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      hostname: hostname(),
      uid: process.getuid?.() ?? 0,
      listen: "0.0.0.0:6799",
      ownerEndpoint: "/run/user/1000/paseo/owner-0123456789abcdef.sock",
    };
    writeFileSync(path.join(mocks.paseoHome, "paseo.pid"), JSON.stringify(instance));
    mocks.runExternalCliJsonCommand.mockResolvedValue({ ...instance, localDaemon: "running" });
    const status = await createDaemonCommandHandlers().desktop_daemon_status();
    expect(status.listen).toBe(instance.listen);
    expect(status.ownerEndpoint).toBe(instance.ownerEndpoint);
    mocks.runExternalCliJsonCommand.mockResolvedValue({
      ...instance,
      ownerEndpoint: undefined,
      localDaemon: "running",
    });
    const older = await createDaemonCommandHandlers().desktop_daemon_status();
    expect(older.ownerEndpoint).toBeUndefined();
    expect(older.listen).toBe(instance.listen);
  });
  it("reports an errored daemon when the local daemon state cannot be read", async () => {
    mkdirSync(mocks.paseoHome);
    writeFileSync(path.join(mocks.paseoHome, "paseo.pid"), "garbage");

    const status = await createDaemonCommandHandlers().desktop_daemon_status();

    expect(status).toMatchObject({ serverId: "", status: "errored", pid: null });
    expect(status.error).toBeTruthy();
  });

  it("delegates update checks to checkForAppUpdate even when desktop-settings.json cannot be read", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.checkForAppUpdate.mockResolvedValue({
      hasUpdate: true,
      readyToInstall: false,
      downloading: true,
      currentVersion: "1.2.3",
      latestVersion: "1.2.4",
      body: null,
      date: null,
      errorMessage: null,
    });
    mocks.downloadAndInstallUpdate.mockResolvedValue({
      installed: true,
      version: "1.2.4",
      message: "Update downloaded.",
    });

    mocks.settingsError = new SyntaxError("Unexpected token } in JSON");
    try {
      await createDaemonCommandHandlers().check_app_update({
        intent: "manual",
        releaseChannel: "nightly",
      });
      expect(mocks.checkForAppUpdate).toHaveBeenLastCalledWith({
        currentVersion: "1.2.3",
        releaseChannel: "nightly",
        intent: "manual",
      });

      await createDaemonCommandHandlers().check_app_update({ intent: "automatic" });
      expect(mocks.checkForAppUpdate).toHaveBeenLastCalledWith({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "automatic",
      });

      await createDaemonCommandHandlers().install_app_update({});
      expect(mocks.downloadAndInstallUpdate).toHaveBeenLastCalledWith(
        { currentVersion: "1.2.3", releaseChannel: "stable" },
        expect.any(Function),
      );
    } finally {
      mocks.settingsError = null;
      consoleWarn.mockRestore();
    }
  }, 15_000);
});

describe("desktop stops and terminals", () => {
  const reasons: DesktopDaemonStopReason[] = [
    "manual_ipc",
    "settings",
    "host_remove",
    "quit",
    "app_update",
    "version_mismatch",
    "restart",
  ];

  it("keeps terminals only for an app update or version-mismatch restart, never on Windows", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(reasons.filter((reason) => keepsTerminalsOnStop(reason, platform))).toEqual([
        "app_update",
        "version_mismatch",
      ]);
    }
    expect(reasons.filter((reason) => keepsTerminalsOnStop(reason, "win32"))).toEqual([]);
  });

  function stopHarness(runCliJson: (args: string[]) => Promise<unknown>) {
    const stops: Array<{ keepTerminals: boolean | undefined }> = [];
    const logged: string[] = [];
    const instance = {
      pid: 4242,
      startedAt: "2026-10-21T00:00:00.000Z",
      hostname: "host",
      uid: 501,
      listen: "127.0.0.1:6799",
      ownerEndpoint: "/run/user/1000/paseo/owner-0123456789abcdef.sock",
    };
    const stopInstance = (async (
      _home: string,
      options: {
        keepTerminals?: boolean;
        requestShutdown?: (ready: { listen: string }) => Promise<void>;
      },
    ) => {
      stops.push({ keepTerminals: options.keepTerminals });
      await options.requestShutdown?.(instance);
      return { action: "stopped", pid: instance.pid, forced: false, usedLifecycleRpc: true };
    }) as unknown as NonNullable<Parameters<typeof stopCapturedDaemon>[0]["stopInstance"]>;
    return {
      stops,
      logged,
      input: {
        home: "/tmp/paseo-home",
        instance,
        stopInstance,
        runCliJson,
        log: (message: string) => logged.push(message),
      } as Omit<Parameters<typeof stopCapturedDaemon>[0], "reason" | "keepTerminals">,
    };
  }

  it("stops a pre-IPC daemon at its advertised address during a version upgrade", async () => {
    const calls: string[][] = [];
    const harness = stopHarness(async (args) => {
      calls.push(args);
      return { action: "shutdown_requested" };
    });
    delete harness.input.instance.ownerEndpoint;
    await stopCapturedDaemon({
      ...harness.input,
      reason: "version_mismatch",
      keepTerminals: false,
    });
    expect(calls).toEqual([["daemon", "stop", "--host", "127.0.0.1:6799", "--json"]]);
  });

  it("asks the daemon to keep its terminals on an app update", async () => {
    const calls: string[][] = [];
    const harness = stopHarness(async (args) => {
      calls.push(args);
      return { action: "shutdown_requested" };
    });

    await stopCapturedDaemon({ ...harness.input, reason: "app_update", keepTerminals: true });

    expect(harness.stops).toEqual([{ keepTerminals: true }]);
    expect(calls).toEqual([
      [
        "daemon",
        "stop",
        "--host",
        "/run/user/1000/paseo/owner-0123456789abcdef.sock",
        "--keep-terminals",
        "--app-update",
        "--json",
      ],
    ]);
  });

  it("stops a daemon without the capability with its terminals closed, and says so", async () => {
    const calls: string[][] = [];
    const harness = stopHarness(async (args) => {
      calls.push(args);
      if (args.includes("--keep-terminals")) {
        throw new ExternalCliCommandError("refused", {
          code: "TERMINALS_KEEP_UNSUPPORTED",
          version: "0.11.0",
        });
      }
      return { action: "shutdown_requested" };
    });

    await stopCapturedDaemon({ ...harness.input, reason: "app_update", keepTerminals: true });

    expect(harness.stops).toEqual([{ keepTerminals: true }, { keepTerminals: false }]);
    expect(calls[1]).toEqual([
      "daemon",
      "stop",
      "--host",
      "/run/user/1000/paseo/owner-0123456789abcdef.sock",
      "--app-update",
      "--json",
    ]);
    expect(harness.logged).toContain(
      "daemon v0.11.0 cannot keep terminals; stopping it and closing them",
    );
  });

  it("does not retry a keep stop that failed for another reason", async () => {
    const harness = stopHarness(async () => {
      throw new ExternalCliCommandError("unreachable", { code: "DAEMON_UNREACHABLE" });
    });

    await expect(
      stopCapturedDaemon({ ...harness.input, reason: "app_update", keepTerminals: true }),
    ).rejects.toThrow("unreachable");
    expect(harness.stops).toEqual([{ keepTerminals: true }]);
  });

  it("scopes attachment writes and garbage collection by sender webContentsId", async () => {
    const originalPaseoHome = process.env.PASEO_HOME;
    const tempHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-attachments-"));
    process.env.PASEO_HOME = tempHome;
    try {
      const attachments = createDesktopAttachmentManager();
      attachments.registerWindow(10);
      attachments.registerWindow(20);
      const handlers = createDaemonCommandHandlers({ attachments });

      const written = (await handlers.write_attachment_bytes(
        { attachmentId: "att_win10", bytes: new Uint8Array([1, 2, 3]), extension: ".png" },
        { senderWebContentsId: 10 },
      )) as { path: string };
      await handlers.garbage_collect_attachment_files(
        { referencedIds: ["att_win10"] },
        { senderWebContentsId: 10 },
      );

      // Window 20 sweeps with no references; window 10's file must remain readable.
      await expect(
        handlers.garbage_collect_attachment_files(
          { referencedIds: [] },
          { senderWebContentsId: 20 },
        ),
      ).resolves.toBe(0);
      await expect(
        handlers.read_file_base64({ path: written.path }, { senderWebContentsId: 10 }),
      ).resolves.toBe(Buffer.from([1, 2, 3]).toString("base64"));
    } finally {
      if (originalPaseoHome === undefined) {
        delete process.env.PASEO_HOME;
      } else {
        process.env.PASEO_HOME = originalPaseoHome;
      }
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});
