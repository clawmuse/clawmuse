import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { RotateCw } from "@/components/icons/app-icons";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import {
  describeWelcomeHostFailure,
  selectWelcomeHostConnections,
  type WelcomeHostConnection,
  type WelcomeHostSnapshot,
} from "@/components/welcome-host-failures";

type Translate = (key: string, options?: Record<string, unknown>) => string;

interface SavedHostConnectionCache {
  key: string;
  value: WelcomeHostConnection[];
}

function subscribeHostRuntime(onStoreChange: () => void): () => void {
  return getHostRuntimeStore().subscribeAll(onStoreChange);
}

function readSavedHostConnections(
  hosts: readonly HostProfile[],
  cache: SavedHostConnectionCache | null,
): SavedHostConnectionCache {
  const runtime = getHostRuntimeStore();
  const key = hosts
    .map((host) => {
      const snapshot = runtime.getSnapshot(host.serverId);
      return JSON.stringify({
        serverId: host.serverId,
        label: host.label,
        preferredConnectionId: host.preferredConnectionId,
        connections: host.connections,
        connectionStatus: snapshot?.connectionStatus ?? null,
        lastError: snapshot?.lastError ?? null,
        clientLastError: snapshot?.client?.lastError ?? null,
        activeConnectionId: snapshot?.activeConnectionId ?? null,
        activeType: snapshot?.activeConnection?.type ?? null,
        activeEndpoint: snapshot?.activeConnection?.endpoint ?? null,
      });
    })
    .join("\n");
  if (cache?.key === key) return cache;

  const snapshots = new Map<string, WelcomeHostSnapshot | null>();
  for (const host of hosts) {
    const snapshot = runtime.getSnapshot(host.serverId);
    snapshots.set(
      host.serverId,
      snapshot
        ? {
            connectionStatus: snapshot.connectionStatus,
            lastError: snapshot.lastError,
            clientLastError: snapshot.client?.lastError ?? null,
            activeConnectionId: snapshot.activeConnectionId,
            activeConnection: snapshot.activeConnection,
          }
        : null,
    );
  }
  return { key, value: selectWelcomeHostConnections({ hosts, snapshots }) };
}

export function useSavedHostConnections(hosts: readonly HostProfile[]): WelcomeHostConnection[] {
  const cacheRef = useRef<SavedHostConnectionCache | null>(null);
  const getSnapshot = useCallback(() => {
    const next = readSavedHostConnections(hosts, cacheRef.current);
    cacheRef.current = next;
    return next.value;
  }, [hosts]);
  return useSyncExternalStore(subscribeHostRuntime, getSnapshot, getSnapshot);
}

export function savedHostFailureLabels(t: Translate) {
  return {
    failedToConnect: (endpoint: string) => t("pairing.direct.errors.failedToConnect", { endpoint }),
    noAdditionalDetails: (detail: string) =>
      t("pairing.direct.errors.noAdditionalDetails", { detail }),
    timedOut: t("pairing.direct.errors.timedOut"),
    refused: t("pairing.direct.errors.refused"),
    hostNotFound: t("pairing.direct.errors.hostNotFound"),
    hostUnreachable: t("pairing.direct.errors.hostUnreachable"),
    tlsError: t("pairing.direct.errors.tlsError"),
    unableToConnect: t("pairing.direct.errors.unableToConnect"),
    reasonUnavailable: t("onboarding.savedHost.reasonUnavailable"),
  };
}

/** Host name, address, and the refusal, including a reason kept only on the client. */
export function formatSavedHostConnectionMessage(
  failure: WelcomeHostConnection,
  t: Translate,
): string {
  const explained = describeWelcomeHostFailure({
    reason: failure.reason,
    status: failure.status,
    labels: savedHostFailureLabels(t),
  });
  return [
    t(explained ? "onboarding.savedHost.failed" : "onboarding.savedHost.connecting", {
      hostName: failure.name,
    }),
    failure.address,
    explained?.summary,
    explained?.raw,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}

export function SavedHostConnectionNotice({
  failure,
  onRetry,
  testID,
}: {
  failure: WelcomeHostConnection;
  onRetry?: () => void;
  testID?: string;
}) {
  const { t } = useTranslation();
  const labels = useMemo(() => savedHostFailureLabels(t), [t]);
  const explained = describeWelcomeHostFailure({
    reason: failure.reason,
    status: failure.status,
    labels,
  });
  const retry = useCallback(() => {
    if (onRetry) {
      onRetry();
      return;
    }
    const runtime = getHostRuntimeStore();
    void runtime.reconnectHost(failure.serverId).catch(() => undefined);
    void runtime.runProbeCycleNow(failure.serverId).catch(() => undefined);
  }, [failure.serverId, onRetry]);
  const description = [failure.address, explained?.summary, explained?.raw]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  return (
    <View style={styles.notice}>
      <Alert
        variant={explained ? "error" : "info"}
        size="sm"
        title={t(explained ? "onboarding.savedHost.failed" : "onboarding.savedHost.connecting", {
          hostName: failure.name,
        })}
        description={description}
        testID={testID ?? `saved-host-failure-${failure.serverId}`}
      >
        <Button
          variant="outline"
          leftIcon={RotateCw}
          onPress={retry}
          testID={`saved-host-retry-${failure.serverId}`}
        >
          {t("common.actions.retry")}
        </Button>
      </Alert>
    </View>
  );
}

export function SavedHostRecoveryNotice({
  host,
  onManageHost,
  manageOnly = false,
}: {
  manageOnly?: boolean;
  host: HostProfile;
  onManageHost: (serverId: string) => void;
}) {
  const { t } = useTranslation();
  const hostList = useMemo(() => [host], [host]);
  const [failure] = useSavedHostConnections(hostList);
  const labels = useMemo(() => savedHostFailureLabels(t), [t]);
  const explained = failure
    ? describeWelcomeHostFailure({
        reason: failure.reason,
        status: failure.status,
        labels,
      })
    : null;
  const retry = useCallback(() => {
    const runtime = getHostRuntimeStore();
    void runtime.reconnectHost(host.serverId).catch(() => undefined);
    void runtime.runProbeCycleNow(host.serverId).catch(() => undefined);
  }, [host.serverId]);
  const manageHost = useCallback(() => {
    onManageHost(host.serverId);
  }, [host.serverId, onManageHost]);
  if (!failure || !explained) return null;
  if (manageOnly) {
    if (!host.connections.some((connection) => connection.type !== "routed")) return null;
    return (
      <Button
        size="sm"
        variant="outline"
        onPress={manageHost}
        testID={`manage-host-${host.serverId}`}
      >
        {t("workspace.route.manageHost")}
      </Button>
    );
  }
  return (
    <View style={styles.recovery} testID={`host-recovery-${host.serverId}`}>
      <Text accessibilityRole="alert" style={styles.recoveryError}>
        {formatSavedHostConnectionMessage(failure, t)}
      </Text>
      <View style={styles.recoveryActions}>
        <Button
          size="sm"
          variant="outline"
          leftIcon={RotateCw}
          onPress={retry}
          testID={`retry-host-${host.serverId}`}
        >
          {t("common.actions.retry")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={manageHost}
          testID={`manage-host-${host.serverId}`}
        >
          {t("workspace.route.manageHost")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: { width: "100%" },
  recovery: {
    width: "100%",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    marginBottom: theme.spacing[3],
  },
  recoveryError: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "left",
  },
  recoveryActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
