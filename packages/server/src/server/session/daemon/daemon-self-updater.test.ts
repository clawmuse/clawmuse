import { describe, expect, test } from "vitest";
import {
  DaemonSelfUpdateInProgressError,
  DaemonSelfUpdater,
  type DaemonSelfUpdatePhase,
  type DaemonSelfUpdateRuntime,
} from "./daemon-self-updater.js";
import type {
  ClawMuseDaemonFeedUpdater,
  DaemonUpdateManifest,
  DaemonUpdateTarget,
  StandaloneDaemonInstallTarget,
} from "./clawmuse-daemon-feed.js";

interface TestLogger {
  errors: Array<{ obj: object; msg?: string }>;
  warnings: Array<{ obj: object; msg?: string }>;
  error(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

type RuntimeCall = "resolveInstallTarget" | "fetchManifest" | "downloadAndInstall";

const standaloneServerRoot = "/opt/clawmuse-daemon/app/node_modules/@getpaseo/server";
const standaloneTarget: StandaloneDaemonInstallTarget = {
  parentDir: "/opt/clawmuse-daemon/app",
  nodeModulesDir: "/opt/clawmuse-daemon/app/node_modules",
};

const sampleTarget: DaemonUpdateTarget = {
  url: "releases/1.6.2-beta.16/clawmuse-daemon-1.6.2-beta.16-linux-x64.tar.gz",
  sha256: "a".repeat(64),
  size: 1024,
  nodeMajor: 22,
};

const sampleManifest: DaemonUpdateManifest = {
  schemaVersion: 1,
  channel: "beta",
  version: "1.6.2-beta.16",
  publishedAt: "2026-12-11T08:00:00.000Z",
  targets: {
    "linux-x64": sampleTarget,
  },
};

function createLogger(): TestLogger {
  return {
    errors: [],
    warnings: [],
    error(obj, msg) {
      this.errors.push({ obj, msg });
    },
    warn(obj, msg) {
      this.warnings.push({ obj, msg });
    },
  };
}

function createRuntime(input: {
  calls?: RuntimeCall[];
  currentServerPackageRoot?: string | null;
  resolveInstallTargetError?: Error;
  fetchManifestError?: Error;
  downloadAndInstall?: ClawMuseDaemonFeedUpdater["downloadAndInstall"];
}): DaemonSelfUpdateRuntime {
  const calls = input.calls ?? [];
  return {
    feed: {
      async resolveInstallTarget() {
        calls.push("resolveInstallTarget");
        if (input.resolveInstallTargetError) {
          throw input.resolveInstallTargetError;
        }
        return standaloneTarget;
      },
      async fetchManifest() {
        calls.push("fetchManifest");
        if (input.fetchManifestError) {
          throw input.fetchManifestError;
        }
        return {
          feedBaseUrl: "https://agent-relay.clawmuse.com/updates/daemon/",
          channel: "beta",
          manifest: sampleManifest,
          targetKey: "linux-x64",
          target: sampleTarget,
          archiveUrl:
            "https://agent-relay.clawmuse.com/updates/daemon/releases/1.6.2-beta.16/clawmuse-daemon-1.6.2-beta.16-linux-x64.tar.gz",
        };
      },
      async downloadAndInstall(opts) {
        calls.push("downloadAndInstall");
        if (input.downloadAndInstall) {
          return input.downloadAndInstall(opts);
        }
        opts.onProgress?.("downloading");
        opts.onProgress?.("installing");
        return { newVersion: opts.manifest.version };
      },
    },
    installOrigin: {
      resolveCurrentServerPackageRoot() {
        return input.currentServerPackageRoot === undefined
          ? standaloneServerRoot
          : input.currentServerPackageRoot;
      },
    },
  };
}

async function runUpdate(input: {
  runtime: DaemonSelfUpdateRuntime;
  daemonVersion?: string | null;
  desktopManaged?: boolean;
  phases?: DaemonSelfUpdatePhase[];
}) {
  const logger = createLogger();
  const updater = new DaemonSelfUpdater(input.runtime);
  const phases = input.phases ?? [];
  const result = await updater.update({
    daemonVersion: input.daemonVersion ?? "1.6.2-beta.15",
    desktopManaged: input.desktopManaged ?? false,
    onProgress: (phase) => phases.push(phase),
    logger,
  });
  return { result, logger, phases };
}

describe("DaemonSelfUpdater", () => {
  test("refuses a Desktop-managed daemon without touching the update feed", async () => {
    const calls: RuntimeCall[] = [];
    const runtime = createRuntime({ calls });

    const { result, phases } = await runUpdate({ runtime, desktopManaged: true });

    expect(result).toEqual({
      success: false,
      error: "This daemon is managed by ClawMuse Desktop. Update ClawMuse Desktop on the host.",
      newVersion: null,
    });
    expect(phases).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("updates a standalone ClawMuse daemon from the ClawMuse feed", async () => {
    const calls: RuntimeCall[] = [];
    const runtime = createRuntime({ calls });

    const { result, phases } = await runUpdate({ runtime });

    expect(result).toEqual({
      success: true,
      error: null,
      newVersion: "1.6.2-beta.16",
    });
    expect(phases).toEqual(["starting", "downloading", "installing", "complete"]);
    expect(calls).toEqual(["resolveInstallTarget", "fetchManifest", "downloadAndInstall"]);
  });

  test("stops before fetching manifest when the install target is not standalone", async () => {
    const calls: RuntimeCall[] = [];
    const runtime = createRuntime({
      calls,
      resolveInstallTargetError: new Error(
        "This daemon is running from a ClawMuse Desktop bundle. Switch this host to the standalone ClawMuse daemon or update ClawMuse Desktop.",
      ),
    });

    const { result, phases } = await runUpdate({ runtime });

    expect(result).toEqual({
      success: false,
      error:
        "This daemon is running from a ClawMuse Desktop bundle. Switch this host to the standalone ClawMuse daemon or update ClawMuse Desktop.",
      newVersion: null,
    });
    expect(phases).toEqual(["starting"]);
    expect(calls).toEqual(["resolveInstallTarget"]);
  });

  test("surfaces manifest fetch failures cleanly", async () => {
    const calls: RuntimeCall[] = [];
    const runtime = createRuntime({
      calls,
      fetchManifestError: new Error("Failed to fetch ClawMuse daemon update manifest (503)"),
    });

    const { result, phases } = await runUpdate({ runtime });

    expect(result).toEqual({
      success: false,
      error: "Failed to fetch ClawMuse daemon update manifest (503)",
      newVersion: null,
    });
    expect(phases).toEqual(["starting"]);
    expect(calls).toEqual(["resolveInstallTarget", "fetchManifest"]);
  });

  test("rejects concurrent update requests", async () => {
    const calls: RuntimeCall[] = [];
    let finishInstall: ((value: { newVersion: string }) => void) | null = null;
    let markStarted: (() => void) | null = null;
    const installStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const runtime = createRuntime({
      calls,
      downloadAndInstall: async () => {
        markStarted?.();
        return new Promise<{ newVersion: string }>((resolve) => {
          finishInstall = resolve;
        });
      },
    });
    const logger = createLogger();
    const updater = new DaemonSelfUpdater(runtime);

    const firstUpdate = updater.update({
      daemonVersion: "1.6.2-beta.15",
      desktopManaged: false,
      onProgress: () => {},
      logger,
    });
    await installStarted;

    await expect(
      updater.update({
        daemonVersion: "1.6.2-beta.15",
        desktopManaged: false,
        onProgress: () => {},
        logger,
      }),
    ).rejects.toBeInstanceOf(DaemonSelfUpdateInProgressError);

    finishInstall?.({ newVersion: "1.6.2-beta.16" });
    await expect(firstUpdate).resolves.toMatchObject({
      success: true,
      newVersion: "1.6.2-beta.16",
    });
    expect(calls).toEqual(["resolveInstallTarget", "fetchManifest", "downloadAndInstall"]);
  });
});
