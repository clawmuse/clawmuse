import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import {
  clawMuseDaemonFeedUpdater,
  type ClawMuseDaemonFeedUpdater,
} from "./clawmuse-daemon-feed.js";
import { daemonInstallOriginRuntime, type DaemonInstallOriginRuntime } from "./install-origin.js";
import { brand } from "../../../brand.generated.js";

export type DaemonSelfUpdatePhase = "starting" | "downloading" | "installing" | "complete";

export interface DaemonSelfUpdateResult {
  success: boolean;
  error: string | null;
  newVersion: string | null;
}

export interface DaemonSelfUpdateInput {
  daemonVersion: string | null;
  desktopManaged: boolean;
  onProgress: (phase: DaemonSelfUpdatePhase) => void;
  logger: DaemonSelfUpdateLogger;
}

export interface DaemonSelfUpdateLogger {
  error(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

export interface DaemonSelfUpdateRuntime {
  feed: ClawMuseDaemonFeedUpdater;
  installOrigin: DaemonInstallOriginRuntime;
}

export class DaemonSelfUpdateInProgressError extends Error {
  constructor() {
    super("An update is already in progress");
    this.name = "DaemonSelfUpdateInProgressError";
  }
}

const defaultRuntime: DaemonSelfUpdateRuntime = {
  feed: clawMuseDaemonFeedUpdater,
  installOrigin: daemonInstallOriginRuntime,
};

const DESKTOP_MANAGED_UPDATE_ERROR = `This daemon is managed by ${brand.name} Desktop. Update ${brand.name} Desktop on the host.`;

export class DaemonSelfUpdater {
  private inProgress = false;

  constructor(private readonly runtime: DaemonSelfUpdateRuntime = defaultRuntime) {}

  async update(input: DaemonSelfUpdateInput): Promise<DaemonSelfUpdateResult> {
    if (input.desktopManaged) {
      return { success: false, error: DESKTOP_MANAGED_UPDATE_ERROR, newVersion: null };
    }

    if (this.inProgress) {
      throw new DaemonSelfUpdateInProgressError();
    }

    this.inProgress = true;
    try {
      input.onProgress("starting");
      const currentServerPackageRoot = this.runtime.installOrigin.resolveCurrentServerPackageRoot();
      const installTarget = await this.runtime.feed.resolveInstallTarget(currentServerPackageRoot);
      const { manifest, target, archiveUrl } = await this.runtime.feed.fetchManifest(
        input.daemonVersion,
      );

      const { newVersion } = await this.runtime.feed.downloadAndInstall({
        installTarget,
        manifest,
        target,
        archiveUrl,
        onProgress: (phase) => input.onProgress(phase),
      });

      input.onProgress("complete");
      return { success: true, error: null, newVersion };
    } catch (error) {
      input.logger.error({ err: error }, "Daemon self-update failed with exception");
      return { success: false, error: getErrorMessage(error), newVersion: null };
    } finally {
      this.inProgress = false;
    }
  }
}

export const daemonSelfUpdater = new DaemonSelfUpdater();
