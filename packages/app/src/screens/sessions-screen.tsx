import { useMemo, useState, useCallback, useEffect, type ReactElement } from "react";
import { View, Text } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { router } from "expo-router";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronLeft, Import, RefreshCcw } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { AgentList } from "@/components/agent-list";
import { SearchField } from "@/components/ui/search-field";
import { HostFilter } from "@/components/hosts/host-filter";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker";
import { useIsCompactFormFactor } from "@/constants/layout";
import { type AgentHistoryHostError, useAgentHistory } from "@/hooks/use-agent-history";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useImportSession } from "@/hooks/use-import-session";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatuses,
  useVisibleHosts,
} from "@/runtime/host-runtime";
import { useNetworkOfflineForHosts } from "@/runtime/network-status/model";

/** Long enough that a typed word is one request, short enough to feel live. */
const SEARCH_DEBOUNCE_MS = 200;

const sessionsHostOptionTestID = (serverId: string) => `sessions-host-filter-item-${serverId}`;

/**
 * A host that failed while others answered. Without this the list silently
 * under-reports, and under a query "No sessions match" becomes a claim the app
 * has no basis for.
 */
function SessionHostErrorsBanner({
  errors,
  t,
}: {
  errors: AgentHistoryHostError[];
  t: TFunction;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  return (
    <View
      style={[
        styles.errorsBannerWrap,
        isCompact ? styles.horizontalPaddingCompact : styles.horizontalPaddingWide,
      ]}
    >
      <View style={styles.errorsBanner} testID="sessions-host-errors">
        {errors.map((error) => (
          <Text key={error.serverId} style={styles.errorsBannerText}>
            {t("sessions.hostLoadFailed", { host: error.serverName })}
          </Text>
        ))}
      </View>
    </View>
  );
}

function SessionsOfflineBanner({
  onRetry,
  t,
}: {
  onRetry: () => void;
  t: TFunction;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  return (
    <View
      style={[
        styles.errorsBannerWrap,
        isCompact ? styles.horizontalPaddingCompact : styles.horizontalPaddingWide,
      ]}
    >
      <View style={styles.offlineBanner} testID="sessions-offline-banner">
        <Text style={styles.offlineBannerText}>{t("connectionResilience.list.offlineBanner")}</Text>
        <Button variant="ghost" size="sm" leftIcon={RefreshCcw} onPress={onRetry}>
          {t("common.actions.retry")}
        </Button>
      </View>
    </View>
  );
}

function SessionsScreenBody({
  agents,
  emptyText,
  isInitialLoad,
  isManualRefresh,
  isOnline,
  isSearching,
  allTargetsOffline,
  listFooterComponent,
  search,
  showLoadError,
  spinnerColor,
  t,
  onBack,
  onClearSearch,
  onImportSession,
  onRefresh,
}: {
  agents: ReturnType<typeof useAgentHistory>["agents"];
  emptyText: string;
  isInitialLoad: boolean;
  isManualRefresh: boolean;
  isOnline: boolean;
  isSearching: boolean;
  allTargetsOffline: boolean;
  listFooterComponent: ReactElement | null;
  search: string;
  showLoadError: boolean;
  spinnerColor: string;
  t: TFunction;
  onBack: () => void;
  onClearSearch: () => void;
  onImportSession: () => void;
  onRefresh: () => void;
}): ReactElement {
  if (isInitialLoad && isOnline) {
    return (
      <View style={styles.loadingContainer}>
        <LoadingSpinner size="large" color={spinnerColor} />
      </View>
    );
  }

  if (showLoadError) {
    return (
      <View style={styles.emptyContainer}>
        <Text style={styles.emptyText}>{t("sessions.loadError")}</Text>
        <Button variant="ghost" onPress={onRefresh}>
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  }

  if (agents.length === 0 && (!isOnline || allTargetsOffline)) {
    return (
      <View style={styles.emptyContainer} testID="sessions-offline-empty">
        <Text style={styles.emptyTitle}>
          {isOnline
            ? t("connectionResilience.list.hostsOfflineTitle")
            : t("connectionResilience.list.offlineTitle")}
        </Text>
        <Text style={styles.emptyDescription}>
          {isOnline
            ? t("connectionResilience.list.hostsOfflineDescription")
            : t("connectionResilience.list.offlineDescription")}
        </Text>
        <Button
          variant="secondary"
          leftIcon={RefreshCcw}
          onPress={onRefresh}
          testID="sessions-offline-retry"
        >
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  }

  if (agents.length === 0) {
    return (
      <View style={styles.emptyContainer} testID="sessions-empty">
        <Text style={styles.emptyText}>{emptyText}</Text>
        {isSearching ? (
          <Button variant="ghost" onPress={onClearSearch}>
            {t("sessions.actions.clearSearch")}
          </Button>
        ) : (
          <Button variant="ghost" leftIcon={ChevronLeft} onPress={onBack}>
            Back
          </Button>
        )}
        <Button variant="ghost" leftIcon={Import} onPress={onImportSession}>
          {t("importSession.title")}
        </Button>
      </View>
    );
  }

  return (
    <AgentList
      agents={agents}
      showCheckoutInfo={false}
      isRefreshing={isManualRefresh}
      onRefresh={onRefresh}
      listFooterComponent={listFooterComponent}
      showAttentionIndicator={false}
      showHostColumn
      search={isSearching ? search : undefined}
    />
  );
}

/** An empty list means something different once a query is narrowing it. */
function resolveEmptyText(input: {
  t: TFunction;
  isSearching: boolean;
  isAllHosts: boolean;
}): string {
  if (input.isSearching) return input.t("sessions.noMatches");
  if (input.isAllHosts) return input.t("sessions.empty");
  return "No sessions for this host";
}

export function SessionsScreen() {
  const isFocused = useIsFocused();

  if (!isFocused) {
    return <View style={styles.container} />;
  }

  return <SessionsScreenContent />;
}

function SessionsScreenContent() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const importSession = useImportSession();
  const hosts = useVisibleHosts();
  const [selectedHost, setSelectedHost] = useState(ALL_HOSTS_OPTION_ID);
  const [searchInput, setSearchInput] = useState("");
  const search = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS).trim();
  const historyServerId = selectedHost === ALL_HOSTS_OPTION_ID ? null : selectedHost;
  const targetServerIds = useMemo(
    () => (historyServerId ? [historyServerId] : hosts.map((host) => host.serverId)),
    [historyServerId, hosts],
  );
  const connectionStatuses = useHostRuntimeConnectionStatuses(targetServerIds);
  const isNetworkOffline = useNetworkOfflineForHosts(connectionStatuses);
  const allTargetsOffline = useMemo(() => {
    if (targetServerIds.length === 0) return false;
    return targetServerIds.every((serverId) => {
      const status = connectionStatuses.get(serverId);
      return status === "offline" || status === "error";
    });
  }, [connectionStatuses, targetServerIds]);
  const {
    agents,
    hasMore,
    isInitialLoad,
    isLoadingMore,
    isError,
    isSearchSupported,
    isSearchTruncated,
    hostErrors,
    loadMore,
    refreshAll,
  } = useAgentHistory({
    serverId: historyServerId,
    search,
  });
  const isSearching = isSearchSupported && search.length > 0;

  useEffect(() => {
    if (
      selectedHost !== ALL_HOSTS_OPTION_ID &&
      !hosts.some((host) => host.serverId === selectedHost)
    ) {
      setSelectedHost(ALL_HOSTS_OPTION_ID);
    }
  }, [hosts, selectedHost]);

  const [isManualRefresh, setIsManualRefresh] = useState(false);

  const handleRefresh = useCallback(() => {
    setIsManualRefresh(true);
    const runtime = getHostRuntimeStore();
    runtime.ensureConnectedAll({ verify: true });
    void runtime.runProbeCycleNow();
    void refreshAll().finally(() => setIsManualRefresh(false));
  }, [refreshAll]);

  // Searching filters the chronological history without changing its date buckets.
  const emptyText = resolveEmptyText({
    t,
    isSearching,
    isAllHosts: selectedHost === ALL_HOSTS_OPTION_ID,
  });
  const showHostFilter = hosts.length > 1;
  const showFilterRow = showHostFilter || isSearchSupported;
  const showLoadError = isError && agents.length === 0;

  const handleBack = useCallback(() => {
    router.navigate("/open-project");
  }, []);

  const handleClearSearch = useCallback(() => setSearchInput(""), []);

  const listFooterComponent = useMemo(() => {
    // COMPAT(historyPagination): old daemons return a truncated relevance page.
    // Added in v0.8.0; remove after 2027-03-16 once the daemon floor supports search pagination.
    if (isSearchTruncated) {
      return (
        <View style={styles.footer}>
          <Text style={styles.footerHint}>{t("sessions.tooManyMatches")}</Text>
        </View>
      );
    }
    if (!hasMore) {
      return null;
    }
    return (
      <View style={styles.footer}>
        <Button variant="ghost" onPress={loadMore} disabled={isLoadingMore}>
          {isLoadingMore ? "Loading..." : t("sessions.actions.loadMore")}
        </Button>
      </View>
    );
  }, [hasMore, isLoadingMore, isSearchTruncated, loadMore, t]);

  const isCompact = useIsCompactFormFactor();
  return (
    <View style={styles.container}>
      <MenuHeader title={t("sessions.title")} />
      {showFilterRow ? (
        <View
          style={[
            styles.filterContainer,
            isCompact ? styles.horizontalPaddingCompact : styles.horizontalPaddingWide,
          ]}
        >
          {isSearchSupported ? (
            <SearchField
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder={t("sessions.searchPlaceholder")}
              clearAccessibilityLabel={t("sessions.actions.clearSearch")}
              testID="sessions-search-input"
              clearTestID="sessions-search-clear"
            />
          ) : null}
          {showHostFilter ? (
            <HostFilter
              hosts={hosts}
              selectedHost={selectedHost}
              onSelectHost={setSelectedHost}
              triggerTestID="sessions-host-filter-trigger"
              hostOptionTestID={sessionsHostOptionTestID}
            />
          ) : null}
        </View>
      ) : null}
      {isNetworkOffline && agents.length > 0 ? (
        <SessionsOfflineBanner onRetry={handleRefresh} t={t} />
      ) : null}
      {hostErrors.length > 0 && !isNetworkOffline && !allTargetsOffline ? (
        <SessionHostErrorsBanner errors={hostErrors} t={t} />
      ) : null}
      <SessionsScreenBody
        agents={agents}
        emptyText={emptyText}
        isInitialLoad={isInitialLoad}
        isManualRefresh={isManualRefresh}
        isOnline={!isNetworkOffline}
        isSearching={isSearching}
        allTargetsOffline={allTargetsOffline}
        listFooterComponent={listFooterComponent}
        search={search}
        showLoadError={showLoadError}
        spinnerColor={theme.colors.foregroundMuted}
        t={t}
        onBack={handleBack}
        onClearSearch={handleClearSearch}
        onImportSession={importSession.open}
        onRefresh={handleRefresh}
      />
      {importSession.sheet}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  filterContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[4],
  },
  horizontalPaddingCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  horizontalPaddingWide: {
    paddingHorizontal: theme.spacing[6],
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[6],
    padding: theme.spacing[6],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  emptyDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
    maxWidth: 320,
  },
  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
    paddingVertical: theme.spacing[1.5],
  },
  offlineBannerText: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  footer: {
    alignItems: "center",
    paddingVertical: theme.spacing[4],
  },
  footerHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  errorsBannerWrap: {
    paddingTop: theme.spacing[3],
  },
  errorsBanner: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[1],
  },
  errorsBannerText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
}));
