import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import type { AppReleaseChannel } from "../features/auto-updater.js";

export type DesktopUpdateMode = "automatic" | "notify" | "off";

export interface DesktopSettings {
  releaseChannel: AppReleaseChannel;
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

interface DesktopSettingsPatch {
  releaseChannel?: AppReleaseChannel;
  updates?: Partial<DesktopSettings["updates"]>;
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
}

export interface DesktopSettingsStore {
  get(): Promise<DesktopSettings>;
  patch(patch: unknown): Promise<DesktopSettings>;
  migrateLegacyRendererSettings(legacySettings: unknown): Promise<DesktopSettings>;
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

const DESKTOP_SETTINGS_FILENAME = "desktop-settings.json";

const ReleaseChannelSchema = z.enum(["stable", "beta"]);
const UpdateModeSchema = z.enum(["automatic", "notify", "off"]);

const UpdatesSchema = z
  .looseObject({
    mode: UpdateModeSchema.catch(DEFAULT_DESKTOP_SETTINGS.updates.mode),
    autoRestartWhenIdle: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.updates.autoRestartWhenIdle),
    rendererOtaEnabled: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.updates.rendererOtaEnabled),
    rendererOtaAutoApply: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.updates.rendererOtaAutoApply),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.updates }));

const NotificationsSchema = z
  .looseObject({
    enabled: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.enabled),
    playSound: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.playSound),
    permission: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.permission),
    finished: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.finished),
    error: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.error),
    running: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.running),
    goalsReview: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.goalsReview),
    showPreview: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.showPreview),
    suppressWhenFocused: z
      .boolean()
      .catch(DEFAULT_DESKTOP_SETTINGS.notifications.suppressWhenFocused),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.notifications }));

const DaemonSchema = z
  .looseObject({
    manageBuiltInDaemon: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.daemon.manageBuiltInDaemon),
    keepRunningAfterQuit: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.daemon }));

const DesktopSettingsSchema = z
  .looseObject({
    releaseChannel: ReleaseChannelSchema.catch(DEFAULT_DESKTOP_SETTINGS.releaseChannel),
    updates: UpdatesSchema,
    notifications: NotificationsSchema,
    daemon: DaemonSchema,
  })
  .catch(() => buildDefaultSettings());

const MigrationsSchema = z
  .looseObject({
    legacyRendererSettingsImported: z.boolean().catch(false),
    daemonStopOnQuitDefaultApplied: z.boolean().catch(false),
  })
  .catch(() => ({
    legacyRendererSettingsImported: false,
    daemonStopOnQuitDefaultApplied: false,
  }));

const PersistedDocumentSchema = z
  .looseObject({
    version: z.literal(1).catch(1),
    settings: DesktopSettingsSchema,
    migrations: MigrationsSchema,
  })
  .catch(() => buildDefaultDocument());

type StoredDesktopSettings = z.output<typeof DesktopSettingsSchema>;
type PersistedDesktopSettingsDocument = z.output<typeof PersistedDocumentSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceReleaseChannel(value: unknown): AppReleaseChannel | null {
  const result = ReleaseChannelSchema.safeParse(value);
  return result.success ? result.data : null;
}

function coerceUpdateMode(value: unknown): DesktopUpdateMode | null {
  const result = UpdateModeSchema.safeParse(value);
  return result.success ? result.data : null;
}

function coerceBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

function buildDefaultSettings(): StoredDesktopSettings {
  return {
    releaseChannel: DEFAULT_DESKTOP_SETTINGS.releaseChannel,
    updates: { ...DEFAULT_DESKTOP_SETTINGS.updates },
    notifications: { ...DEFAULT_DESKTOP_SETTINGS.notifications },
    daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon },
  };
}

function buildDefaultDocument(): PersistedDesktopSettingsDocument {
  return {
    version: 1,
    settings: buildDefaultSettings(),
    migrations: {
      legacyRendererSettingsImported: false,
      daemonStopOnQuitDefaultApplied: true,
    },
  };
}

function toDesktopSettings(stored: StoredDesktopSettings): DesktopSettings {
  return {
    releaseChannel: stored.releaseChannel,
    updates: {
      mode: stored.updates.mode,
      autoRestartWhenIdle: stored.updates.autoRestartWhenIdle,
      rendererOtaEnabled: stored.updates.rendererOtaEnabled,
      rendererOtaAutoApply: stored.updates.rendererOtaAutoApply,
    },
    notifications: {
      enabled: stored.notifications.enabled,
      playSound: stored.notifications.playSound,
      permission: stored.notifications.permission,
      finished: stored.notifications.finished,
      error: stored.notifications.error,
      running: stored.notifications.running,
      goalsReview: stored.notifications.goalsReview,
      showPreview: stored.notifications.showPreview,
      suppressWhenFocused: stored.notifications.suppressWhenFocused,
    },
    daemon: {
      manageBuiltInDaemon: stored.daemon.manageBuiltInDaemon,
      keepRunningAfterQuit: stored.daemon.keepRunningAfterQuit,
    },
  };
}

const NOTIFICATION_BOOLEAN_KEYS = [
  "enabled",
  "playSound",
  "permission",
  "finished",
  "error",
  "running",
  "goalsReview",
  "showPreview",
  "suppressWhenFocused",
] as const satisfies ReadonlyArray<keyof DesktopSettings["notifications"]>;

function coerceDesktopSettingsPatch(input: unknown): DesktopSettingsPatch {
  if (!isRecord(input)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};
  const releaseChannel = coerceReleaseChannel(input.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }

  if (isRecord(input.updates)) {
    const updatesPatch: Partial<DesktopSettings["updates"]> = {};
    const mode = coerceUpdateMode(input.updates.mode);
    if (mode) {
      updatesPatch.mode = mode;
    }
    const autoRestartWhenIdle = coerceBoolean(input.updates.autoRestartWhenIdle);
    if (autoRestartWhenIdle !== null) {
      updatesPatch.autoRestartWhenIdle = autoRestartWhenIdle;
    }
    const rendererOtaEnabled = coerceBoolean(input.updates.rendererOtaEnabled);
    if (rendererOtaEnabled !== null) {
      updatesPatch.rendererOtaEnabled = rendererOtaEnabled;
    }
    const rendererOtaAutoApply = coerceBoolean(input.updates.rendererOtaAutoApply);
    if (rendererOtaAutoApply !== null) {
      updatesPatch.rendererOtaAutoApply = rendererOtaAutoApply;
    }
    if (Object.keys(updatesPatch).length > 0) {
      patch.updates = updatesPatch;
    }
  }

  if (isRecord(input.notifications)) {
    const notificationsPatch: Partial<DesktopSettings["notifications"]> = {};
    for (const key of NOTIFICATION_BOOLEAN_KEYS) {
      const coerced = coerceBoolean(input.notifications[key]);
      if (coerced !== null) {
        notificationsPatch[key] = coerced;
      }
    }
    if (Object.keys(notificationsPatch).length > 0) {
      patch.notifications = notificationsPatch;
    }
  }

  if (isRecord(input.daemon)) {
    const daemonPatch: Partial<DesktopSettings["daemon"]> = {};
    const manageBuiltInDaemon = coerceBoolean(input.daemon.manageBuiltInDaemon);
    if (manageBuiltInDaemon !== null) {
      daemonPatch.manageBuiltInDaemon = manageBuiltInDaemon;
    }
    const keepRunningAfterQuit = coerceBoolean(input.daemon.keepRunningAfterQuit);
    if (keepRunningAfterQuit !== null) {
      daemonPatch.keepRunningAfterQuit = keepRunningAfterQuit;
    }
    if (Object.keys(daemonPatch).length > 0) {
      patch.daemon = daemonPatch;
    }
  }

  return patch;
}

function pickDesktopSettingsFromLegacyRendererSettings(
  legacySettings: unknown,
): DesktopSettingsPatch {
  if (!isRecord(legacySettings)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};
  const releaseChannel = coerceReleaseChannel(legacySettings.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }

  const manageBuiltInDaemon = coerceBoolean(legacySettings.manageBuiltInDaemon);
  if (manageBuiltInDaemon !== null) {
    patch.daemon = { manageBuiltInDaemon };
  }

  return patch;
}

function mergeDesktopSettings(
  current: StoredDesktopSettings,
  patch: DesktopSettingsPatch,
): StoredDesktopSettings {
  return {
    ...current,
    releaseChannel: patch.releaseChannel ?? current.releaseChannel,
    updates: { ...current.updates, ...patch.updates },
    notifications: { ...current.notifications, ...patch.notifications },
    daemon: { ...current.daemon, ...patch.daemon },
  };
}

function hasLegacyRendererOwnedPatch(patch: DesktopSettingsPatch): boolean {
  return patch.releaseChannel !== undefined || patch.daemon?.manageBuiltInDaemon !== undefined;
}

function coerceDocument(input: unknown): PersistedDesktopSettingsDocument {
  const document = PersistedDocumentSchema.parse(input);
  if (document.migrations.daemonStopOnQuitDefaultApplied) {
    return document;
  }

  return {
    ...document,
    settings: {
      ...document.settings,
      daemon: {
        ...document.settings.daemon,
        keepRunningAfterQuit: DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit,
      },
    },
    migrations: { ...document.migrations, daemonStopOnQuitDefaultApplied: true },
  };
}

export function createDesktopSettingsStore({
  userDataPath,
}: {
  userDataPath: string;
}): DesktopSettingsStore {
  const filePath = path.join(userDataPath, DESKTOP_SETTINGS_FILENAME);
  let cachedDocument: PersistedDesktopSettingsDocument | null = null;
  let operationQueue: Promise<void> = Promise.resolve();

  function enqueueOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = operationQueue.then(operation, operation);
    operationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function writeDocument(document: PersistedDesktopSettingsDocument): Promise<void> {
    await mkdir(userDataPath, { recursive: true });
    const tempFilePath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    await writeFile(tempFilePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    await rename(tempFilePath, filePath);
    cachedDocument = document;
  }

  async function loadDocumentUnlocked(): Promise<PersistedDesktopSettingsDocument> {
    if (cachedDocument) {
      return cachedDocument;
    }

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") {
        throw error;
      }
      const document = buildDefaultDocument();
      await writeDocument(document);
      return document;
    }
    const document = coerceDocument(JSON.parse(raw));
    cachedDocument = document;
    return document;
  }

  async function initializeLegacyRendererMigrationUnlocked(): Promise<PersistedDesktopSettingsDocument> {
    try {
      return await loadDocumentUnlocked();
    } catch {
      const document = buildDefaultDocument();
      await writeDocument(document);
      return document;
    }
  }

  return {
    async get(): Promise<DesktopSettings> {
      const document = await enqueueOperation(async () => {
        if (cachedDocument) {
          return cachedDocument;
        }
        return loadDocumentUnlocked();
      });
      return toDesktopSettings(document.settings);
    },

    async patch(patch: unknown): Promise<DesktopSettings> {
      return enqueueOperation(async () => {
        const current = await loadDocumentUnlocked();
        const coercedPatch = coerceDesktopSettingsPatch(patch);
        const next = mergeDesktopSettings(current.settings, coercedPatch);
        await writeDocument({
          ...current,
          settings: next,
          migrations: {
            ...current.migrations,
            legacyRendererSettingsImported:
              current.migrations.legacyRendererSettingsImported ||
              hasLegacyRendererOwnedPatch(coercedPatch),
          },
        });
        return toDesktopSettings(next);
      });
    },

    async migrateLegacyRendererSettings(legacySettings: unknown): Promise<DesktopSettings> {
      return enqueueOperation(async () => {
        const current = await initializeLegacyRendererMigrationUnlocked();
        if (current.migrations.legacyRendererSettingsImported) {
          return toDesktopSettings(current.settings);
        }

        const next = mergeDesktopSettings(
          current.settings,
          pickDesktopSettingsFromLegacyRendererSettings(legacySettings),
        );
        await writeDocument({
          ...current,
          settings: next,
          migrations: {
            ...current.migrations,
            legacyRendererSettingsImported: true,
          },
        });
        return toDesktopSettings(next);
      });
    },
  };
}
