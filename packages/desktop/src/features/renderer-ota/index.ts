import path from "node:path";
import { app, BrowserWindow } from "electron";
import log from "electron-log/main";
import { MAC_RENDERER_PUBLIC_KEY } from "./manifest.js";
import { brand } from "../../brand.generated.js";
import { isLocalDesktopBuild } from "../../build-variant.js";
import type { AppReleaseChannel, AppUpdateCheckIntent } from "../app-update-rollout.js";
import {
  createRendererOtaService,
  type RendererOtaService,
  type RendererOtaStatus,
} from "./service.js";

export { type RendererOtaStatus };

const RENDERER_OTA_STATUS_EVENT = "paseo:event:renderer-ota-status";

let sharedService: RendererOtaService | null = null;

function resolveBundledAppDistDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app-dist");
  }
  return path.resolve(__dirname, "../../../app/dist");
}

function broadcastRendererOtaStatus(status: RendererOtaStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(RENDERER_OTA_STATUS_EVENT, status);
    } catch {
      // Window may be closing while broadcasting.
    }
  }
}

function reloadDesktopWindows(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.reloadIgnoringCache();
    } catch (error) {
      log.warn("[renderer-ota] failed to reload desktop window", error);
    }
  }
}

function isRendererOtaSupported(): boolean {
  if (!brand.automaticUpdates) {
    return false;
  }
  // The feed serves release renderers. A local build must not have its UI replaced by one.
  if (isLocalDesktopBuild()) {
    return false;
  }
  if (app.isPackaged) {
    return true;
  }
  return Boolean(process.env.CLAWMUSE_RENDERER_OTA_URL?.trim());
}

export function getRendererOtaService(): RendererOtaService {
  if (!sharedService) {
    sharedService = createRendererOtaService({
      storageDir: path.join(app.getPath("userData"), "renderer-ota"),
      bundledDistDir: resolveBundledAppDistDir(),
      currentDesktopVersion: () => app.getVersion(),
      isSupported: isRendererOtaSupported,
      feedBaseUrl: () => process.env.CLAWMUSE_RENDERER_OTA_URL,
      publicKeyPem: () =>
        process.env.CLAWMUSE_RENDERER_OTA_PUBLIC_KEY?.trim() ||
        (process.platform === "darwin" ? MAC_RENDERER_PUBLIC_KEY : undefined),
      onStatusChange: broadcastRendererOtaStatus,
      onReloadWindows: reloadDesktopWindows,
      log,
    });
  }
  return sharedService;
}

export function prepareRendererOtaOnStartup(): Promise<RendererOtaStatus> {
  return getRendererOtaService().prepareBoot();
}

export function getActiveRendererDistDir(): string {
  return getRendererOtaService().getActiveDistDir();
}

export function getRendererOtaStatus(): RendererOtaStatus {
  return getRendererOtaService().getStatus();
}

export function confirmRendererOtaBoot(): Promise<RendererOtaStatus> {
  return getRendererOtaService().confirmBoot();
}

export function checkForRendererOtaUpdate(input: {
  releaseChannel: AppReleaseChannel;
  intent: AppUpdateCheckIntent;
}): Promise<RendererOtaStatus> {
  return getRendererOtaService().checkForUpdate(input);
}

export function applyRendererOtaUpdate(): Promise<RendererOtaStatus> {
  return getRendererOtaService().applyPendingUpdate();
}

export function rollbackRendererOtaUpdate(): Promise<RendererOtaStatus> {
  return getRendererOtaService().rollbackToBundled();
}
