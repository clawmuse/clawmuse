import {
  sidebarMetrics,
  SIDEBAR_CONTENT_END_INSET,
  SIDEBAR_ITEM_HIT_SLOP,
} from "@/components/sidebar/sidebar-metrics";
import { type ComponentType, type ReactNode, useCallback, useMemo } from "react";
import FunnelX from "lucide-react-native/icons/funnel-x";
import { FolderPlus, Import, RefreshCcw } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { type PressableStateCallbackType, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useClawMuseAccount, useOptionalClawMuseAccountModel } from "@/clawmuse/account-provider";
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

import { useSidebarSurfaceStyles } from "@/components/sidebar-surface";
import { DensityIcon } from "@/components/ui/density-icon";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { densityIconBox } from "@/styles/density";

function SidebarEmptyActionRow({
  icon,
  title,
  description,
  onPress,
  testID,
}: {
  icon: ComponentType<{ size: number; color: string; strokeWidth?: number }>;
  title: string;
  description: string;
  onPress?: () => void;
  testID: string;
}) {
  const surfaceStyles = useSidebarSurfaceStyles();
  const rowStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.row,
      hovered && !pressed && surfaceStyles.hover,
    ],
    [surfaceStyles.hover],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={description}
      hitSlop={SIDEBAR_ITEM_HIT_SLOP}
      onPress={onPress}
      style={rowStyle}
      highlightStyle={surfaceStyles.selected}
      testID={testID}
    >
      {({ hovered, pressed }) => {
        const lit = Boolean(hovered) || pressed;
        return (
          <>
            <View style={styles.iconSlot} aria-hidden>
              <DensityIcon icon={icon} size="md" color={lit ? "foreground" : "foregroundMuted"} />
            </View>
            <View style={styles.copy}>
              <Text style={[styles.title, lit && styles.titleLit]}>{title}</Text>
              <Text style={styles.description} numberOfLines={1}>
                {description}
              </Text>
            </View>
          </>
        );
      }}
    </Pressable>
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
  // Clears every filter that can empty the list, not just the one that did. The row names no
  // filter, so a Clear that undid only one of two active filters would leave it on screen looking
  // like it had failed.
  const clearFilters = useCallback(() => {
    clearLabelFilter();
    clearProjectFilters();
  }, [clearLabelFilter, clearProjectFilters]);

  return (
    <View style={styles.list} testID="sidebar-filter-empty-state">
      <SidebarEmptyActionRow
        icon={FunnelX}
        title={t("sidebar.filterEmpty.clear")}
        description={t("sidebar.filterEmpty.title")}
        onPress={clearFilters}
        testID="sidebar-empty-clear-filters"
      />
    </View>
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
  const accountModel = useOptionalClawMuseAccountModel();

  if (connectivity.kind === "network-offline") {
    return <SidebarNetworkOfflineEmptyState onRefresh={onRefresh} />;
  }

  if (connectivity.kind === "hosts-away" && accountModel) {
    return (
      <SidebarHostAwayEmptyState
        hosts={connectivity.hosts}
        isFiltered={connectivity.isFiltered}
        onRefresh={onRefresh}
      />
    );
  }

  return (
    <View style={styles.list} testID="sidebar-project-empty-state">
      <SidebarEmptyActionRow
        icon={FolderPlus}
        title={t("sidebar.actions.addProject")}
        description={t("sidebar.project.empty.addProjectDescription")}
        onPress={onAddProject}
        testID="sidebar-empty-add-project"
      />
      <SidebarEmptyActionRow
        icon={Import}
        title={t("importSession.title")}
        description={t("sidebar.project.empty.importSessionDescription")}
        onPress={onImportSession}
        testID="sidebar-empty-import-session"
      />
    </View>
  );
}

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
      <View style={styles.cardCopy}>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.cardDescription}>{description}</Text>
      </View>
      <View style={styles.actions}>{children}</View>
    </View>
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

function SidebarHostAwayEmptyState(props: {
  hosts: AwayHost[];
  isFiltered: boolean;
  onRefresh?: () => void;
}) {
  const model = useOptionalClawMuseAccountModel();
  if (!model) return null;
  return <SidebarHostAwayEmptyStateInner {...props} />;
}

function SidebarHostAwayEmptyStateInner({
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

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    list: {
      minWidth: 0,
    },
    // Matches a sidebar workspace row's geometry, rails, radius, and hover/press fills.
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: theme.spacing[2],
      minHeight: metrics.rowHeight,
      marginBottom: metrics.itemGap,
      paddingVertical: metrics.rowPadding,
      paddingLeft: theme.spacing[2],
      paddingRight: SIDEBAR_CONTENT_END_INSET,
      borderRadius: theme.borderRadius.lg,
      userSelect: "none",
    },
    iconSlot: {
      width: densityIconBox("md"),
      height: metrics.titleLine,
      flexShrink: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    copy: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.normal,
      lineHeight: metrics.titleLine,
      opacity: 0.76,
    },
    titleLit: {
      opacity: 1,
    },
    description: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      lineHeight: metrics.metaLine,
    },
    card: {
      marginTop: theme.spacing[3],
      padding: theme.spacing[4],
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
    },
    cardCopy: {
      gap: theme.spacing[1],
    },
    cardTitle: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.normal,
    },
    cardDescription: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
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
  };
});
