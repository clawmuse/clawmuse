import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocalQuery } from "@/data/query";
import { getIsElectron } from "@/constants/platform";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import {
  useDesktopIpcErrorReporter,
  useDesktopIpcQueryErrorToast,
} from "@/desktop/hooks/desktop-ipc-error";
import type { ReleaseChannel } from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";

export const DESKTOP_SETTINGS_QUERY_KEY = ["desktop-settings"] as const;

export type DesktopUpdateMode = "automatic" | "notify" | "off";

export interface DesktopSettings {
  releaseChannel: ReleaseChannel;
  updates: {
    mode: DesktopUpdateMode;
    autoRestartWhenIdle: boolean;
    rendererOtaEnabled: boolean;
    rendererOtaAutoApply: boolean;
  };
  notifications: {
    enabled: boolean;
    playSound: boolean;
    permission: boolean;
    finished: boolean;
    error: boolean;
    running: boolean;
    goalsReview: boolean;
    showPreview: boolean;
    suppressWhenFocused: boolean;
  };
  daemon: {
    manageBuiltInDaemon: boolean;
    keepRunningAfterQuit: boolean;
  };
}

export interface DesktopSettingsPatch {
  releaseChannel?: ReleaseChannel;
  updates?: Partial<DesktopSettings["updates"]>;
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  releaseChannel: "stable",
  updates: {
    mode: "automatic",
    autoRestartWhenIdle: false,
    rendererOtaEnabled: true,
    rendererOtaAutoApply: false,
  },
  notifications: {
    enabled: true,
    playSound: true,
    permission: true,
    finished: true,
    error: true,
    running: false,
    goalsReview: true,
    showPreview: true,
    suppressWhenFocused: true,
  },
  daemon: {
    manageBuiltInDaemon: true,
    keepRunningAfterQuit: false,
  },
};

let latestDesktopSettings: DesktopSettings = DEFAULT_DESKTOP_SETTINGS;

export function getCachedDesktopSettings(): DesktopSettings {
  return latestDesktopSettings;
}

export function useDesktopSettings(): {
  settings: DesktopSettings;
  isLoading: boolean;
  isSaving: boolean;
  error: unknown;
  updateSettings: (updates: DesktopSettingsPatch) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const reportError = useDesktopIpcErrorReporter();
  const {
    data,
    isPending,
    error: loadError,
  } = useLocalQuery<DesktopSettings, Error>({
    queryKey: DESKTOP_SETTINGS_QUERY_KEY,
    queryFn: loadDesktopSettings,
    dataShape: "value",
    staleTimeMs: "untilInvalidated",
    refetchOnMount: false,
    gcTime: Infinity,
    retry: false,
  });
  useDesktopIpcQueryErrorToast({
    error: loadError,
    message: i18n.t("desktop.settings.loadFailed"),
    logLabel: "[DesktopSettings] Failed to load settings",
  });

  const { mutateAsync: saveDesktopSettings, isPending: isSaving } = useMutation<
    DesktopSettings,
    Error,
    DesktopSettingsPatch,
    DesktopSettingsMutationContext
  >({
    mutationFn: updatePersistedDesktopSettings,
    onMutate: (updates) => {
      const previous =
        queryClient.getQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY) ??
        DEFAULT_DESKTOP_SETTINGS;
      const merged = mergeDesktopSettings(previous, updates);
      latestDesktopSettings = merged;
      queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, merged);
      return { previous };
    },
    onSuccess: (persisted) => {
      latestDesktopSettings = persisted;
      queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, persisted);
    },
    onError: (saveError, _updates, context) => {
      if (context) {
        latestDesktopSettings = context.previous;
        queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, context.previous);
      }
      reportError({
        error: saveError,
        message: i18n.t("desktop.settings.saveFailed"),
        logLabel: "[DesktopSettings] Failed to save settings",
      });
    },
  });

  const updateSettings = useCallback(
    async (updates: DesktopSettingsPatch) => {
      if (!getIsElectron()) {
        return;
      }

      await saveDesktopSettings(updates);
    },
    [saveDesktopSettings],
  );

  return {
    settings: data ?? DEFAULT_DESKTOP_SETTINGS,
    isLoading: isPending,
    isSaving,
    error: loadError ?? null,
    updateSettings,
  };
}

interface DesktopSettingsMutationContext {
  previous: DesktopSettings;
}

export async function loadDesktopSettings(): Promise<DesktopSettings> {
  if (!getIsElectron()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  const parsed = parseDesktopSettings(await invokeDesktopCommand<unknown>("get_desktop_settings"));
  latestDesktopSettings = parsed;
  return parsed;
}

export async function updatePersistedDesktopSettings(
  updates: DesktopSettingsPatch,
): Promise<DesktopSettings> {
  if (!getIsElectron()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  const parsed = parseDesktopSettings(
    await invokeDesktopCommand<unknown>("patch_desktop_settings", normalizePatch(updates)),
  );
  latestDesktopSettings = parsed;
  return parsed;
}

export async function migrateLegacyDesktopSettings(input: {
  manageBuiltInDaemon?: boolean;
  releaseChannel?: ReleaseChannel;
}): Promise<void> {
  if (!getIsElectron()) {
    return;
  }
  await invokeDesktopCommand("migrate_legacy_desktop_settings", input);
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseUpdateMode(value: unknown): DesktopUpdateMode {
  if (value === "automatic" || value === "notify" || value === "off") {
    return value;
  }
  return DEFAULT_DESKTOP_SETTINGS.updates.mode;
}

function parseDesktopSettings(raw: unknown): DesktopSettings {
  const record = isRecord(raw) ? raw : {};
  const updates = isRecord(record.updates) ? record.updates : {};
  const notifications = isRecord(record.notifications) ? record.notifications : {};
  const daemon = isRecord(record.daemon) ? record.daemon : {};
  const defaults = DEFAULT_DESKTOP_SETTINGS.notifications;

  return {
    releaseChannel:
      record.releaseChannel === "beta" || record.releaseChannel === "nightly"
        ? record.releaseChannel
        : "stable",
    updates: {
      mode: parseUpdateMode(updates.mode),
      autoRestartWhenIdle: readBoolean(
        updates.autoRestartWhenIdle,
        DEFAULT_DESKTOP_SETTINGS.updates.autoRestartWhenIdle,
      ),
      rendererOtaEnabled: readBoolean(
        updates.rendererOtaEnabled,
        DEFAULT_DESKTOP_SETTINGS.updates.rendererOtaEnabled,
      ),
      rendererOtaAutoApply: readBoolean(
        updates.rendererOtaAutoApply,
        DEFAULT_DESKTOP_SETTINGS.updates.rendererOtaAutoApply,
      ),
    },
    notifications: {
      enabled: readBoolean(notifications.enabled, defaults.enabled),
      playSound: readBoolean(notifications.playSound, defaults.playSound),
      permission: readBoolean(notifications.permission, defaults.permission),
      finished: readBoolean(notifications.finished, defaults.finished),
      error: readBoolean(notifications.error, defaults.error),
      running: readBoolean(notifications.running, defaults.running),
      goalsReview: readBoolean(notifications.goalsReview, defaults.goalsReview),
      showPreview: readBoolean(notifications.showPreview, defaults.showPreview),
      suppressWhenFocused: readBoolean(
        notifications.suppressWhenFocused,
        defaults.suppressWhenFocused,
      ),
    },
    daemon: {
      manageBuiltInDaemon: readBoolean(
        daemon.manageBuiltInDaemon,
        DEFAULT_DESKTOP_SETTINGS.daemon.manageBuiltInDaemon,
      ),
      keepRunningAfterQuit: readBoolean(
        daemon.keepRunningAfterQuit,
        DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit,
      ),
    },
  };
}

function mergeDesktopSettings(
  current: DesktopSettings,
  updates: DesktopSettingsPatch,
): DesktopSettings {
  return {
    releaseChannel: updates.releaseChannel ?? current.releaseChannel,
    updates: {
      ...current.updates,
      ...updates.updates,
    },
    notifications: {
      ...current.notifications,
      ...updates.notifications,
    },
    daemon: {
      ...current.daemon,
      ...updates.daemon,
    },
  };
}

function normalizePatch(updates: DesktopSettingsPatch): Record<string, unknown> {
  return {
    ...(updates.releaseChannel ? { releaseChannel: updates.releaseChannel } : {}),
    ...(updates.updates ? { updates: updates.updates } : {}),
    ...(updates.notifications ? { notifications: updates.notifications } : {}),
    ...(updates.daemon ? { daemon: updates.daemon } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
