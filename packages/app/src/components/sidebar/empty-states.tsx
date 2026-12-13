import { type ReactNode, useCallback, useMemo } from "react";
import { Import, Plus, RefreshCcw } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useClawMuseAccount } from "@/clawmuse/account-provider";
import { useClawMuseDeviceLabel } from "@/clawmuse/device-label";
import { Button } from "@/components/ui/button";
import {
  formatSavedHostConnectionMessage,
  useSavedHostConnections,
} from "@/components/saved-host-connection-notice";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatuses,
  useVisibleHosts,
} from "@/runtime/host-runtime";
import { useNetworkOfflineForHosts } from "@/runtime/network-status/model";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";

function SidebarEmptyStateCard({
  testID,
  title,
  description,
  children,
}: {
  testID: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.card} testID={testID}>
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
      </View>
      <View style={styles.actions}>{children}</View>
    </View>
  );
}

/**
 * The things the sidebar's workspace list says when it has no rows.
 *
 * Both are bodies, not screens: a list mode renders one where its groups would go, inside its own
 * scroll and below the section header it already owns. The header carries the display menu's
 * trigger, and an empty state that replaces the list rather than its body takes the header with
 * it — which is how filtering the last row away used to close the menu you were filtering from.
 */
export function SidebarFilterEmptyState() {
  const { t } = useTranslation();
  const clearLabelFilter = useSidebarViewStore((state) => state.clearLabelFilter);
  const clearProjectFilters = useSidebarViewStore((state) => state.clearProjectFilters);
  // Clears every filter that can empty the list, not just the one that did. The card names no
  // filter, so a Clear that undid only one of two active filters would leave it on screen looking
  // like it had failed.
  const clearFilters = useCallback(() => {
    clearLabelFilter();
    clearProjectFilters();
  }, [clearLabelFilter, clearProjectFilters]);

  return (
    <SidebarEmptyStateCard
      testID="sidebar-filter-empty-state"
      title={t("sidebar.filterEmpty.title")}
      description={t("sidebar.filterEmpty.description")}
    >
      <Button
        variant="secondary"
        size="sm"
        style={styles.action}
        textStyle={styles.actionText}
        onPress={clearFilters}
      >
        {t("sidebar.filterEmpty.clear")}
      </Button>
    </SidebarEmptyStateCard>
  );
}

export function SidebarProjectEmptyState({
  onAddProject,
  onImportSession,
  onRefresh,
}: {
  onAddProject?: () => void;
  onImportSession?: () => void;
  onRefresh?: () => void;
}) {
  const { t } = useTranslation();
  const connectivity = useProjectConnectivity();

  if (connectivity.kind === "network-offline") {
    return <SidebarNetworkOfflineEmptyState onRefresh={onRefresh} />;
  }

  if (connectivity.kind === "hosts-away") {
    return (
      <SidebarHostAwayEmptyState
        hosts={connectivity.hosts}
        isFiltered={connectivity.isFiltered}
        onRefresh={onRefresh}
      />
    );
  }

  return (
    <SidebarEmptyStateCard
      testID="sidebar-project-empty-state"
      title={t("sidebar.project.empty.title")}
      description={t("sidebar.project.empty.description")}
    >
      <Button
        variant="secondary"
        size="sm"
        leftIcon={Plus}
        style={styles.action}
        textStyle={styles.actionText}
        onPress={onAddProject}
      >
        {t("sidebar.actions.addProject")}
      </Button>
      <Button
        variant="outline"
        size="sm"
        leftIcon={Import}
        style={styles.action}
        textStyle={styles.actionText}
        onPress={onImportSession}
      >
        {t("importSession.title")}
      </Button>
    </SidebarEmptyStateCard>
  );
}

interface AwayHost {
  serverId: string;
  label: string;
  connecting: boolean;
}

type SidebarProjectConnectivity =
  | { kind: "network-offline" }
  | { kind: "hosts-away"; hosts: AwayHost[]; isFiltered: boolean }
  | { kind: "available" };

function useProjectConnectivity(): SidebarProjectConnectivity {
  const hosts = useVisibleHosts();
  const hostFilters = useSidebarViewStore((state) => state.hostFilters);
  const deviceLabel = useClawMuseDeviceLabel();
  const filteredHosts = useMemo(
    () => hosts.filter((host) => hostFilters.includes(host.serverId)),
    [hostFilters, hosts],
  );
  const isFiltered = filteredHosts.length > 0;
  const targets = isFiltered ? filteredHosts : hosts;
  const targetIds = useMemo(() => targets.map((host) => host.serverId), [targets]);
  const statuses = useHostRuntimeConnectionStatuses(targetIds);
  const isNetworkOffline = useNetworkOfflineForHosts(statuses);
  if (isNetworkOffline) return { kind: "network-offline" };
  if (targets.length === 0 || targets.some((host) => statuses.get(host.serverId) === "online")) {
    return { kind: "available" };
  }
  return {
    kind: "hosts-away",
    isFiltered,
    hosts: targets.map((host) => ({
      serverId: host.serverId,
      label: deviceLabel(host.serverId, host.label),
      connecting: statuses.get(host.serverId) === "connecting",
    })),
  };
}

function SidebarNetworkOfflineEmptyState({ onRefresh }: { onRefresh?: () => void }) {
  const { t } = useTranslation();
  const handleRetry = useCallback(() => {
    const runtime = getHostRuntimeStore();
    runtime.ensureConnectedAll({ verify: true });
    void runtime.runProbeCycleNow();
    onRefresh?.();
  }, [onRefresh]);

  return (
    <SidebarEmptyStateCard
      testID="sidebar-network-offline-empty-state"
      title={t("connectionResilience.list.offlineTitle")}
      description={t("connectionResilience.list.offlineDescription")}
    >
      <Button
        variant="secondary"
        size="sm"
        leftIcon={RefreshCcw}
        style={styles.action}
        textStyle={styles.actionText}
        onPress={handleRetry}
        testID="sidebar-network-offline-retry"
      >
        {t("common.actions.retry")}
      </Button>
    </SidebarEmptyStateCard>
  );
}

function SidebarHostAwayEmptyState({
  hosts,
  isFiltered,
  onRefresh,
}: {
  hosts: AwayHost[];
  isFiltered: boolean;
  onRefresh?: () => void;
}) {
  const { t } = useTranslation();
  const { state: accountState } = useClawMuseAccount();
  const visibleHosts = useVisibleHosts();
  const awayIds = useMemo(() => new Set(hosts.map((host) => host.serverId)), [hosts]);
  const awayHosts = useMemo(
    () => visibleHosts.filter((host) => awayIds.has(host.serverId)),
    [awayIds, visibleHosts],
  );
  const failures = useSavedHostConnections(awayHosts);
  const clearHostFilters = useSidebarViewStore((state) => state.clearHostFilters);
  const handleRetry = useCallback(() => {
    const runtime = getHostRuntimeStore();
    runtime.ensureConnectedAll({ verify: true });
    void runtime.runProbeCycleNow();
    onRefresh?.();
  }, [onRefresh]);

  if (!accountState.account) return null;
  const [only] = hosts;
  const onlyFailure =
    hosts.length === 1 && only
      ? failures.find((failure) => failure.serverId === only.serverId)
      : undefined;
  let title = isFiltered
    ? t("sidebar.display.hostFilter.allOfflineTitle")
    : t("connectionResilience.list.hostsOfflineTitle");
  if (hosts.length === 1 && only) {
    title =
      only.connecting && !onlyFailure?.reason
        ? t("sidebar.display.hostFilter.connectingTitle", { name: only.label })
        : t("sidebar.display.hostFilter.offlineTitle", { name: only.label });
  }
  const failureDetail = failures
    .map((failure) => formatSavedHostConnectionMessage(failure, t))
    .join("\n");
  const fallbackDescription = isFiltered
    ? t("sidebar.display.hostFilter.offlineDescription")
    : t("connectionResilience.list.hostsOfflineDescription");
  const description = failureDetail || fallbackDescription;

  return (
    <SidebarEmptyStateCard
      testID="sidebar-host-away-empty-state"
      title={title}
      description={description}
    >
      <Button
        variant="secondary"
        size="sm"
        leftIcon={RefreshCcw}
        style={styles.action}
        textStyle={styles.actionText}
        onPress={handleRetry}
        testID="sidebar-host-away-retry"
      >
        {t("common.actions.retry")}
      </Button>
      {isFiltered ? (
        <Button
          variant="outline"
          size="sm"
          style={styles.action}
          textStyle={styles.actionText}
          onPress={clearHostFilters}
        >
          {t("sidebar.display.hostFilter.showAll")}
        </Button>
      ) : null}
    </SidebarEmptyStateCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    marginTop: theme.spacing[3],
    padding: theme.spacing[4],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
  },
  copy: {
    gap: theme.spacing[1],
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    marginTop: theme.spacing[4],
  },
  action: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    maxWidth: "100%",
  },
  actionText: {
    minWidth: 0,
    flexShrink: 1,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
