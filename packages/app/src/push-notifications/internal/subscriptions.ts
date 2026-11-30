import { parseServerInfoStatusPayload } from "@getpaseo/protocol/messages";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationPreferences,
  type NotificationPreferences,
} from "@getpaseo/protocol/notification-preferences";
import type { QueryClient } from "@tanstack/react-query";
import { queryClient as appQueryClient } from "@/data/query-client";
import {
  APP_SETTINGS_QUERY_KEY,
  loadAppSettingsFromStorage as loadAppSettingsFromStoragePure,
  type AppSettings,
  type SettingsDeps,
} from "@/hooks/use-settings/storage";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { z } from "zod";
import {
  getClawMuseStatusBindingSnapshot,
  subscribeClawMuseStatusBindings,
} from "@/clawmuse-status/binding-state";
import { notificationPreferencesStore, toDaemonPushPreferences } from "@/notifications/preferences";
import { readValidatedString } from "@/storage/validated-storage";
import type { RevokePushNotificationsInput, StartPushNotificationsInput } from "./types";

const STORAGE_PREFIX = "@paseo:expo-push-token:";
const ExpoPushTokenSchema = z.string().trim().min(1);

function storageKey(serverId: string): string {
  return `${STORAGE_PREFIX}${serverId}`;
}

async function resolveToken(serverId: string): Promise<string | null> {
  const { resolveExpoPushToken } = await import("./expo-token");
  return resolveExpoPushToken(serverId);
}

async function revokeOrQueueToken(input: RevokePushNotificationsInput): Promise<void> {
  const key = storageKey(input.serverId);
  const cached = await readValidatedString(AsyncStorage, key, ExpoPushTokenSchema);
  const pending = await notificationPreferencesStore.readPendingUnregisterToken(input.serverId);
  const token = cached ?? pending;
  if (!token) {
    return;
  }

  if (input.client?.isConnected) {
    if (input.client.getLastServerInfoMessage()?.features?.pushTokenRevocation === true) {
      try {
        await input.client.unregisterPushToken(token);
      } catch (error) {
        console.warn("[PushNotifications] Failed to revoke push token", error);
        await notificationPreferencesStore.recordPendingUnregisterToken(input.serverId, token);
        await AsyncStorage.removeItem(key);
        return;
      }
    }
    await AsyncStorage.removeItem(key);
    await notificationPreferencesStore.clearPendingUnregisterToken(input.serverId);
    return;
  }

  await notificationPreferencesStore.recordPendingUnregisterToken(input.serverId, token);
  await AsyncStorage.removeItem(key);
}

async function loadInitialAppSettings(settingsDeps?: SettingsDeps): Promise<AppSettings> {
  if (settingsDeps) {
    return loadAppSettingsFromStoragePure(settingsDeps);
  }
  const { loadAppSettingsFromStorage } = await import("@/hooks/use-settings");
  return loadAppSettingsFromStorage();
}

function readCachedPreferences(queryClient: QueryClient): NotificationPreferences | null {
  const cached = queryClient.getQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY);
  if (!cached) {
    return null;
  }
  return normalizeNotificationPreferences(cached.notifications);
}

export function startSubscription(input: StartPushNotificationsInput): () => void {
  let stopped = false;
  let token: string | null = null;
  let tokenRequestInFlight = false;
  let lastRegisteredKey: string | null = null;
  const queryClient = input.queryClient ?? appQueryClient;
  const requestToken = input.resolveToken ?? resolveToken;
  let structuredPreferences = readCachedPreferences(queryClient);
  void loadInitialAppSettings(input.settingsDeps)
    .then((loaded) => {
      if (stopped) return undefined;
      structuredPreferences =
        readCachedPreferences(queryClient) ??
        normalizeNotificationPreferences(loaded.notifications);
      register();
      return undefined;
    })
    .catch(() => {
      structuredPreferences ??= DEFAULT_NOTIFICATION_PREFERENCES;
      register();
    });

  const register = () => {
    if (stopped || !token || !structuredPreferences || !input.client.isConnected) {
      return;
    }
    const { hydrated, preferences } = notificationPreferencesStore.getSnapshot();
    if (!hydrated || !preferences.pushEnabled) {
      return;
    }
    const baseDaemonPrefs = toDaemonPushPreferences(preferences);
    const statusOwnsTaskAlerts =
      Platform.OS === "ios" &&
      !preferences.singleTaskChannelPriority &&
      getClawMuseStatusBindingSnapshot().hosts[input.serverId]?.kind === "bound";
    const daemonPrefs = statusOwnsTaskAlerts
      ? {
          ...baseDaemonPrefs,
          permission: false,
          finished: false,
          error: false,
          running: false,
        }
      : baseDaemonPrefs;
    const supportsPreferences =
      input.client.getLastServerInfoMessage()?.features?.pushNotificationPreferences === true;
    const combined = supportsPreferences
      ? { ...(structuredPreferences ?? DEFAULT_NOTIFICATION_PREFERENCES), ...daemonPrefs }
      : undefined;
    const registrationKey = token + ":" + JSON.stringify(combined);
    if (registrationKey === lastRegisteredKey) {
      return;
    }
    lastRegisteredKey = registrationKey;
    if (combined) input.client.registerPushToken(token, combined);
    else input.client.registerPushToken(token);
  };

  const sync = () => {
    if (stopped) {
      return;
    }
    const { hydrated, preferences } = notificationPreferencesStore.getSnapshot();
    if (!hydrated) {
      return;
    }

    if (!preferences.pushEnabled) {
      token = null;
      lastRegisteredKey = null;
      void revokeOrQueueToken({ client: input.client, serverId: input.serverId }).catch((error) =>
        console.warn("[PushNotifications] Failed to process push revocation", error),
      );
      return;
    }

    if (!input.client.isConnected) {
      return;
    }

    void notificationPreferencesStore.clearPendingUnregisterToken(input.serverId).catch(() => {});

    if (token) {
      register();
      return;
    }

    if (tokenRequestInFlight) {
      return;
    }
    tokenRequestInFlight = true;
    void requestToken(input.serverId)
      .then((resolved) => {
        tokenRequestInFlight = false;
        if (stopped) return undefined;
        token = resolved;
        register();
        return undefined;
      })
      .catch((error) => {
        tokenRequestInFlight = false;
        console.warn("[PushNotifications] Failed to register push token", error);
      });
  };

  const unsubscribeConnection = input.client.subscribeConnectionStatus((state) => {
    if (state.status === "connected") {
      lastRegisteredKey = null;
      sync();
    }
  });
  const unsubscribePrefs = notificationPreferencesStore.subscribe(sync);
  const unsubscribeStatusBindings = subscribeClawMuseStatusBindings(sync);

  void notificationPreferencesStore.ensureLoaded().then(() => {
    sync();
    return undefined;
  });

  const unsubscribeStatus =
    input.client.on?.("status", (message) => {
      if (message.type === "status" && parseServerInfoStatusPayload(message.payload)) register();
    }) ?? (() => undefined);
  const unsubscribeSettings = queryClient.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] !== APP_SETTINGS_QUERY_KEY[0]) return;
    structuredPreferences = readCachedPreferences(queryClient);
    register();
  });

  return () => {
    stopped = true;
    unsubscribeStatus();
    unsubscribeSettings();
    unsubscribeConnection();
    unsubscribePrefs();
    unsubscribeStatusBindings();
  };
}

export async function revokeSubscription(input: RevokePushNotificationsInput): Promise<void> {
  await revokeOrQueueToken(input);
}
