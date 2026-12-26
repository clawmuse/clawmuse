import type pino from "pino";
import type { AgentNotificationReason } from "@getpaseo/protocol/agent-attention-notification";
import type { PushNotificationPreferences } from "@getpaseo/protocol/messages";
import {
  normalizeNotificationPreferences,
  shouldDeliverNotification,
  type NotificationKind,
  type NotificationPreferences,
} from "@getpaseo/protocol/notification-preferences";

import { PushService, type PushPayload } from "./push-service.js";
import { redactPushPayload } from "./redact.js";
import { PushTokenStore } from "./token-store.js";

export type { PushPayload };

const PUSH_TOKEN_LEASE_MS = 48 * 60 * 60 * 1000;

export interface SendAgentPushEventInput {
  reason: AgentNotificationReason;
  hasPresentClient: boolean;
  focusedOnTarget: boolean;
  withPreviewPayload: PushPayload;
  withoutPreviewPayload: PushPayload;
}

// COMPAT(pushNotificationPreferences): added in v0.18.0, remove after 2027-06-01.
// Mobile apps predating notification preferences cannot opt back into finished pushes, so
// tokens registered without explicit preferences retain the pre-v0.18 push filter.
const LEGACY_PUSH_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: true,
  hidePreviews: false,
  events: {
    agentPermission: true,
    agentError: false,
    agentFinished: true,
    terminalNeedsInput: true,
    terminalFinished: true,
  },
  plugins: {
    enabled: true,
    muted: [],
  },
};

export interface PushNotifications {
  renew(token: string, preferences?: PushNotificationPreferences): void;
  revoke(token: string): void;
  send(payload: PushPayload, kind?: NotificationKind): Promise<void>;
  sendAgentEvent(input: SendAgentPushEventInput): Promise<void>;
  hasAlertSubscriber?(input: {
    reason: AgentNotificationReason;
    hasPresentClient: boolean;
  }): boolean;
}

export type PushNotificationSender = Pick<PushNotifications, "send"> &
  Partial<Pick<PushNotifications, "sendAgentEvent">>;

function allowsReason(
  reason: AgentNotificationReason,
  preferences: PushNotificationPreferences | undefined,
): boolean {
  if (preferences?.enabled === false) return false;
  const explicit = preferences?.[reason];
  if (explicit !== undefined) return explicit;
  if (reason === "running") return false;
  const hasStructuredPreferences =
    preferences?.enabled !== undefined ||
    preferences?.hidePreviews !== undefined ||
    preferences?.events ||
    preferences?.plugins;
  const normalized = hasStructuredPreferences
    ? normalizeNotificationPreferences(preferences)
    : LEGACY_PUSH_NOTIFICATION_PREFERENCES;
  return shouldDeliverNotification(normalized, { kind: "agent", reason });
}

function isSubscriptionEligible(
  preferences: NotificationPreferences,
  rawPreferences: PushNotificationPreferences | undefined,
  kind: NotificationKind | undefined,
): boolean {
  if (kind?.kind === "agent") {
    return allowsReason(kind.reason, rawPreferences);
  }
  if (kind) {
    return shouldDeliverNotification(preferences, kind);
  }
  return preferences.enabled;
}

export function createPushNotifications(options: {
  logger: pino.Logger;
  filePath: string;
  now?: () => number;
  deliver?: (tokens: string[], payload: PushPayload) => Promise<void>;
}): PushNotifications {
  const now = options.now ?? Date.now;
  const store = new PushTokenStore(options.logger, options.filePath, now, PUSH_TOKEN_LEASE_MS);
  const service = new PushService({
    logger: options.logger,
    revokeToken: (token) => store.revokeToken(token),
  });
  const deliver =
    options.deliver ??
    ((tokens: string[], payload: PushPayload) => service.sendPush(tokens, payload));

  return {
    renew(token, preferences) {
      store.renewToken(token, preferences);
    },
    revoke(token) {
      store.revokeToken(token);
    },
    async send(payload, kind) {
      const subscriptions = store.getActiveSubscriptions();
      const fullTokens: string[] = [];
      const redactedTokens: string[] = [];
      for (const entry of subscriptions) {
        const preferences =
          entry.preferences !== undefined
            ? normalizeNotificationPreferences(entry.preferences)
            : LEGACY_PUSH_NOTIFICATION_PREFERENCES;
        const eligible = isSubscriptionEligible(preferences, entry.preferences, kind);
        if (!eligible) continue;
        if (preferences.hidePreviews || entry.preferences?.showPreview === false) {
          redactedTokens.push(entry.token);
        } else {
          fullTokens.push(entry.token);
        }
      }
      options.logger.info(
        {
          tokenCount: fullTokens.length + redactedTokens.length,
          fullTokenCount: fullTokens.length,
          redactedTokenCount: redactedTokens.length,
          activeTokenCount: subscriptions.length,
          kind,
        },
        "Sending push notification",
      );
      const deliveries: Promise<void>[] = [];
      if (fullTokens.length > 0) {
        deliveries.push(deliver(fullTokens, payload));
      }
      if (redactedTokens.length > 0) {
        deliveries.push(deliver(redactedTokens, redactPushPayload(payload, kind)));
      }
      await Promise.all(deliveries);
    },
    hasAlertSubscriber(input) {
      return store.getActiveSubscriptions().some((subscription) => {
        const prefs = subscription.preferences;
        if (!allowsReason(input.reason, prefs)) {
          return false;
        }
        const suppressWhenActive = prefs?.suppressWhenActive ?? true;
        return !(suppressWhenActive && input.hasPresentClient);
      });
    },
    async sendAgentEvent(input) {
      const subscriptions = store.getActiveSubscriptions();
      if (subscriptions.length === 0) return;

      const withPreviewTokens: string[] = [];
      const withoutPreviewTokens: string[] = [];

      for (const subscription of subscriptions) {
        const prefs = subscription.preferences;
        if (!allowsReason(input.reason, prefs)) {
          continue;
        }
        const suppressWhenActive = prefs?.suppressWhenActive ?? true;
        if (suppressWhenActive && (input.focusedOnTarget || input.hasPresentClient)) {
          continue;
        }
        if (prefs?.showPreview === false || prefs?.hidePreviews === true) {
          withoutPreviewTokens.push(subscription.token);
        } else {
          withPreviewTokens.push(subscription.token);
        }
      }

      const totalCount = withPreviewTokens.length + withoutPreviewTokens.length;
      if (totalCount === 0) return;
      options.logger.info(
        {
          reason: input.reason,
          tokenCount: totalCount,
          withPreviewCount: withPreviewTokens.length,
          withoutPreviewCount: withoutPreviewTokens.length,
        },
        "Sending agent push notification",
      );

      if (withPreviewTokens.length > 0) {
        await deliver(withPreviewTokens, input.withPreviewPayload);
      }
      if (withoutPreviewTokens.length > 0) {
        await deliver(withoutPreviewTokens, input.withoutPreviewPayload);
      }
    },
  };
}
