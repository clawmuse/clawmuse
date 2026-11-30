import { listenToDesktopEvent, type DesktopEventUnlisten } from "@/desktop/electron/events";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import type { DesktopUpdateMode } from "@/desktop/settings/desktop-settings";
import {
  shouldShowDesktopUpdateSection,
  type DesktopAppUpdateCheckIntent,
  type DesktopReleaseChannel,
} from "@/desktop/updates/desktop-updates";

export const RENDERER_OTA_AUTO_APPLY_IDLE_MS = 30 * 1000;
export const RENDERER_OTA_STABLE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
export const RENDERER_OTA_BETA_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export interface DesktopRendererOtaStatus {
  supported: boolean;
  bundledDesktopVersion: string | null;
  activeId: string | null;
  activeCreatedAt: string | null;
  pendingId: string | null;
  pendingCreatedAt: string | null;
  pendingNotes: string | null;
  checking: boolean;
  downloading: boolean;
  lastCheckedAt: number | null;
  errorMessage: string | null;
}

export const EMPTY_RENDERER_OTA_STATUS: DesktopRendererOtaStatus = {
  supported: false,
  bundledDesktopVersion: null,
  activeId: null,
  activeCreatedAt: null,
  pendingId: null,
  pendingCreatedAt: null,
  pendingNotes: null,
  checking: false,
  downloading: false,
  lastCheckedAt: null,
  errorMessage: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toStringOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseDesktopRendererOtaStatus(raw: unknown): DesktopRendererOtaStatus {
  if (!isRecord(raw)) {
    return EMPTY_RENDERER_OTA_STATUS;
  }
  return {
    supported: raw.supported === true,
    bundledDesktopVersion: toStringOrNull(raw.bundledDesktopVersion),
    activeId: toStringOrNull(raw.activeId),
    activeCreatedAt: toStringOrNull(raw.activeCreatedAt),
    pendingId: toStringOrNull(raw.pendingId),
    pendingCreatedAt: toStringOrNull(raw.pendingCreatedAt),
    pendingNotes: toStringOrNull(raw.pendingNotes),
    checking: raw.checking === true,
    downloading: raw.downloading === true,
    lastCheckedAt: toNumberOrNull(raw.lastCheckedAt),
    errorMessage: toStringOrNull(raw.errorMessage),
  };
}

export function resolveRendererOtaCheckIntervalMs(releaseChannel: DesktopReleaseChannel): number {
  return releaseChannel === "beta"
    ? RENDERER_OTA_BETA_CHECK_INTERVAL_MS
    : RENDERER_OTA_STABLE_CHECK_INTERVAL_MS;
}

export interface ShouldAutoApplyRendererOtaInput {
  isDesktopApp: boolean;
  supported: boolean;
  updateMode: DesktopUpdateMode;
  rendererOtaEnabled: boolean;
  rendererOtaAutoApply: boolean;
  isApplying: boolean;
  pendingId: string | null;
  lastAttemptedId: string | null;
  systemIdleMs: number | null;
  minIdleMs?: number;
}

export function shouldAutoApplyRendererOta(input: ShouldAutoApplyRendererOtaInput): boolean {
  if (!input.isDesktopApp || !input.supported) return false;
  if (input.updateMode === "off") return false;
  if (!input.rendererOtaEnabled || !input.rendererOtaAutoApply) return false;
  if (input.isApplying) return false;
  if (!input.pendingId) return false;
  if (input.lastAttemptedId === input.pendingId) return false;
  if (input.systemIdleMs === null || !Number.isFinite(input.systemIdleMs)) return false;
  const threshold = input.minIdleMs ?? RENDERER_OTA_AUTO_APPLY_IDLE_MS;
  return input.systemIdleMs >= threshold;
}

export async function getDesktopRendererOtaStatus(): Promise<DesktopRendererOtaStatus> {
  if (!shouldShowDesktopUpdateSection()) {
    return EMPTY_RENDERER_OTA_STATUS;
  }
  const raw = await invokeDesktopCommand<unknown>("get_renderer_ota_status");
  return parseDesktopRendererOtaStatus(raw);
}

export async function confirmDesktopRendererOtaBoot(): Promise<DesktopRendererOtaStatus> {
  if (!shouldShowDesktopUpdateSection()) {
    return EMPTY_RENDERER_OTA_STATUS;
  }
  const raw = await invokeDesktopCommand<unknown>("confirm_renderer_ota_boot");
  return parseDesktopRendererOtaStatus(raw);
}

export async function checkDesktopRendererOtaUpdate(input: {
  releaseChannel: DesktopReleaseChannel;
  intent: DesktopAppUpdateCheckIntent;
}): Promise<DesktopRendererOtaStatus> {
  if (!shouldShowDesktopUpdateSection()) {
    return EMPTY_RENDERER_OTA_STATUS;
  }
  const raw = await invokeDesktopCommand<unknown>("check_renderer_ota_update", input);
  return parseDesktopRendererOtaStatus(raw);
}

export async function applyDesktopRendererOtaUpdate(): Promise<DesktopRendererOtaStatus> {
  if (!shouldShowDesktopUpdateSection()) {
    return EMPTY_RENDERER_OTA_STATUS;
  }
  const raw = await invokeDesktopCommand<unknown>("apply_renderer_ota_update");
  return parseDesktopRendererOtaStatus(raw);
}

export async function rollbackDesktopRendererOtaUpdate(): Promise<DesktopRendererOtaStatus> {
  if (!shouldShowDesktopUpdateSection()) {
    return EMPTY_RENDERER_OTA_STATUS;
  }
  const raw = await invokeDesktopCommand<unknown>("rollback_renderer_ota_update");
  return parseDesktopRendererOtaStatus(raw);
}

export async function subscribeDesktopRendererOtaStatus(
  handler: (status: DesktopRendererOtaStatus) => void,
): Promise<DesktopEventUnlisten> {
  if (!shouldShowDesktopUpdateSection()) {
    return () => {};
  }
  return listenToDesktopEvent<unknown>("renderer-ota-status", (payload) => {
    handler(parseDesktopRendererOtaStatus(payload));
  });
}
