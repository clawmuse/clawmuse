import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import {
  readPinnedUsageWidgetDeviceIds,
  readUsageWidgetSnapshot,
  writeUsageWidgetSnapshot,
} from "@clawmuse/expo-agent-live-activity";
import Constants from "expo-constants";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AppState, Platform } from "react-native";
import type { ClawMuseStatusUsage } from "@/clawmuse-status/summary";
import { useClawMuseStatusSummary } from "@/clawmuse-status/use-summary";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import { useSidebarUsageHost } from "@/usage/hosts";
import type { UsageHost } from "@/usage/model";
import { useHostsUsage, useUsageHosts } from "@/usage/queries";
import type { UsageView } from "@/usage/types";
import {
  AUTO_USAGE_WIDGET_DEVICE_ID,
  buildHostUsageWidgetSnapshot,
  EMPTY_USAGE_WIDGET_STORE,
  mergeUsageWidgetState,
  parseUsageWidgetStore,
  reconcileUsageWidgetComputers,
  type AgentUsageSample,
  type UsageWidgetComputer,
  type UsageWidgetStore,
} from "./usage-widget-sync";

function collectHostAgentSamples(session: SessionState | undefined): AgentUsageSample[] {
  if (!session) return [];
  const merged = new Map<string, AgentUsageSample>();
  for (const agent of session.agentDetails.values()) {
    merged.set(agent.id, {
      id: agent.id,
      provider: agent.provider,
      model: agent.model,
      lastUsage: agent.lastUsage,
      lastActivityAt: agent.lastActivityAt,
      updatedAt: agent.updatedAt,
      turnOpen: agent.turn.phase === "open",
    });
  }
  for (const agent of session.agents.values()) {
    const detail = merged.get(agent.id);
    merged.set(agent.id, {
      id: agent.id,
      provider: agent.provider,
      model: agent.model ?? detail?.model ?? null,
      lastUsage: agent.lastUsage ?? detail?.lastUsage,
      lastActivityAt: agent.lastActivityAt,
      updatedAt: agent.updatedAt,
      turnOpen: agent.turn.phase === "open",
    });
  }
  return [...merged.values()];
}

// COMPAT(ios-antigravity-widget-logo): added in v1.6.2-beta.17 OTA, remove after 2027-02-01.
// Native iOS builds <= 1006002017 do not bundle logo-antigravity.imageset; omit the logo key
// so WidgetKit falls back to the monogram instead of rendering a blank missing image.
const FIRST_NATIVE_ANTIGRAVITY_LOGO_BUILD = 1006002018;

function supportsNativeAntigravityWidgetLogo(): boolean {
  const build = Number.parseInt(Constants.platform?.ios?.buildNumber ?? "", 10);
  return !Number.isFinite(build) || build >= FIRST_NATIVE_ANTIGRAVITY_LOGO_BUILD;
}

function serializeStoreForNativeWidget(store: UsageWidgetStore): string {
  if (supportsNativeAntigravityWidgetLogo()) {
    return JSON.stringify(store);
  }
  return JSON.stringify({
    ...store,
    states: Object.fromEntries(
      Object.entries(store.states).map(([id, state]) => [
        id,
        state.kind === "snapshot"
          ? {
              ...state,
              snapshot: {
                ...state.snapshot,
                sources: state.snapshot.sources.map((source) =>
                  source.logo === "antigravity" ? { ...source, logo: null } : source,
                ),
              },
            }
          : state,
      ]),
    ),
  });
}

function canonicalStoreFingerprint(store: UsageWidgetStore): string {
  return JSON.stringify({
    autoDeviceId: store.autoDeviceId,
    computers: store.computers,
    states: Object.fromEntries(
      Object.entries(store.states).map(([id, state]) => [
        id,
        state.kind === "snapshot"
          ? {
              kind: state.kind,
              deviceName: state.deviceName,
              sources: state.snapshot.sources,
              updatedMinute: Math.floor((state.snapshot.updatedAtMs ?? 0) / 60000),
              usage: state.snapshot.usage,
              locale: state.snapshot.locale,
            }
          : state,
      ]),
    ),
  });
}

function syncHostsIntoStore(input: {
  initialStore: UsageWidgetStore;
  computers: readonly UsageWidgetComputer[];
  preferredDeviceId: string | null;
  views: readonly { host: UsageHost; view: UsageView; dailyUsage?: UsageDailyHistory }[];
  sessions: Readonly<Record<string, SessionState>>;
  serviceUsages: readonly ClawMuseStatusUsage[];
  locale: string;
  nowMs: number;
}): UsageWidgetStore {
  let nextStore = reconcileUsageWidgetComputers(input.initialStore, {
    computers: input.computers,
    preferredDeviceId: input.preferredDeviceId,
  });

  for (const { host, view, dailyUsage } of input.views) {
    if (view.kind === "off") {
      delete nextStore.states[host.serverId];
      continue;
    }
    // Keep an offline host's original observation time; never substitute another
    // host's aggregated cloud quota for this computer's account readings.
    if (!host.isConnected) continue;
    // Streamed reports are partial until the host finishes listing its accounts.
    if (
      view.kind === "loading" ||
      view.kind === "error" ||
      (view.kind === "ready" && view.isRefreshing)
    ) {
      continue;
    }

    const previousState = nextStore.states[host.serverId];
    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports: view.kind === "ready" ? view.reports : [],
      previousSnapshot: previousState?.kind === "snapshot" ? previousState.snapshot : undefined,
      agents: collectHostAgentSamples(input.sessions[host.serverId]),
      dailyUsage,
      deviceName: host.label,
      locale: input.locale,
      nowMs: input.nowMs,
    });
    nextStore = mergeUsageWidgetState(nextStore, {
      deviceId: host.serverId,
      deviceName: host.label,
      preferredDeviceId: input.preferredDeviceId,
      nowMs: input.nowMs,
      state: {
        kind: "snapshot",
        receivedAtMs: input.nowMs,
        deviceName: host.label,
        snapshot,
      },
    });
  }

  if (input.views.length === 0 && input.serviceUsages.length > 0) {
    const syntheticId = "clawmuse-cloud";
    const { snapshot } = buildHostUsageWidgetSnapshot({
      serviceUsages: input.serviceUsages,
      agents: [],
      locale: input.locale,
      nowMs: input.nowMs,
    });
    nextStore = mergeUsageWidgetState(nextStore, {
      deviceId: syntheticId,
      deviceName: "ClawMuse",
      preferredDeviceId: syntheticId,
      nowMs: input.nowMs,
      state: {
        kind: "snapshot",
        receivedAtMs: input.nowMs,
        deviceName: "ClawMuse",
        snapshot,
      },
    });
  }

  nextStore = reconcileUsageWidgetComputers(nextStore, {
    computers: nextStore.computers,
    preferredDeviceId: input.preferredDeviceId,
  });
  return nextStore;
}

export function UsageWidgetBridge() {
  if (Platform.OS !== "ios") {
    return null;
  }
  return <IosUsageWidgetBridge />;
}

function IosUsageWidgetBridge() {
  const { i18n } = useTranslation();
  const hasPairedHosts = useHosts().length > 0;
  const usageHosts = useUsageHosts();
  const { serverId: usageHostId } = useSidebarUsageHost();
  const { views, refreshHost } = useHostsUsage(usageHosts);
  const statusSummary = useClawMuseStatusSummary();
  const sessions = useSessionStore((state) => state.sessions);

  const viewsRef = useRef(views);
  viewsRef.current = views;

  const storeRef = useRef<UsageWidgetStore>(EMPTY_USAGE_WIDGET_STORE);
  const lastWrittenJsonRef = useRef<string | null>(null);

  useEffect(() => {
    const existingRaw = readUsageWidgetSnapshot();
    if (existingRaw) {
      storeRef.current = parseUsageWidgetStore(existingRaw);
      lastWrittenJsonRef.current = canonicalStoreFingerprint(storeRef.current);
    }
  }, []);

  // Refresh any host that a placed home-screen or lock-screen widget is pinned to.
  useEffect(() => {
    const refreshPinned = () => {
      const pinnedIds = readPinnedUsageWidgetDeviceIds();
      const refreshAll = pinnedIds.length === 0 || pinnedIds.includes(AUTO_USAGE_WIDGET_DEVICE_ID);
      for (const { host, view } of viewsRef.current) {
        if (!host.isConnected || !host.supportsUsage || view.kind !== "ready") continue;
        if (refreshAll || pinnedIds.includes(host.serverId)) {
          refreshHost(host.serverId);
        }
      }
    };
    refreshPinned();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        refreshPinned();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [refreshHost, usageHosts]);

  const computers = useMemo(
    () => usageHosts.map((host) => ({ id: host.serverId, name: host.label })),
    [usageHosts],
  );

  const preferredDeviceId = useMemo(() => {
    if (usageHostId) return usageHostId;
    const firstOnline = usageHosts.find((host) => host.isConnected);
    return firstOnline?.serverId ?? usageHosts[0]?.serverId ?? null;
  }, [usageHostId, usageHosts]);

  useEffect(() => {
    const nextStore = syncHostsIntoStore({
      initialStore: storeRef.current,
      computers,
      preferredDeviceId,
      views,
      sessions,
      serviceUsages: hasPairedHosts ? [] : (statusSummary?.usages ?? []),
      locale: i18n.language || "en",
      nowMs: Date.now(),
    });

    storeRef.current = nextStore;
    const canonical = canonicalStoreFingerprint(nextStore);
    if (canonical !== lastWrittenJsonRef.current) {
      if (writeUsageWidgetSnapshot(serializeStoreForNativeWidget(nextStore))) {
        lastWrittenJsonRef.current = canonical;
      }
    }
  }, [computers, hasPairedHosts, i18n.language, preferredDeviceId, sessions, statusSummary, views]);

  return null;
}
