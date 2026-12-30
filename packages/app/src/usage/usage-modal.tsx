import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AdaptiveModalSheet, SheetHeaderSubtitle } from "@/components/adaptive-modal-sheet";
import { HostStatusIcon } from "@/components/host-status-icon";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { ArrowDownUp } from "@/components/icons/app-icons";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import {
  mutedIconColorMapping,
  useIconButtonChromeGlyphSize,
} from "@/components/ui/icon-button-chrome";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import { hostLabelColorStyle } from "@/hosts/host-badge";
import type { HostColor } from "@/hosts/appearance";
import { useHosts } from "@/runtime/host-runtime";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { hasUsageControls, UsageControls } from "./controls";
import { useUsageDisplay, type UsageDisplay } from "./display";
import { useUsageTabs, type UsageTab, ForecastPanel, SessionRanking } from "./activity-panels";
import { UsageHistoryCard, type HostDailyHistoryEntry } from "./history-card";
import { formatUsageHostLabel, useUsageHostSelection } from "./hosts";
import { SortedUsageList } from "./list";
import {
  matchesUsageProviderFilter,
  sortUsageReportsByReset,
  type UsageHost,
  type UsageProviderFilter,
} from "./model";
import { UsageMonitoringSettings } from "./monitoring";
import { useAutoRefreshManualUsageOnOpen, useHostsUsage } from "./queries";
import type { UsageView } from "./types";
import { UsageWidgetOverview } from "./widget-overview";
import { UsageBody, UsageMessage } from "./usage-section";
import { useRelativeTimeTick } from "./use-relative-time-tick";

interface UsageModalProps {
  visible: boolean;
  onClose: () => void;
  onDismiss: () => void;
}

/**
 * Usage over the current screen: a dialog on wide layouts, a bottom sheet on compact ones. It
 * shows the selected hosts' token history and quota reports with pins, a direct computer switcher
 * strip when multiple hosts are connected, and Refresh all + Settings in its title row.
 */
export function UsageModal(props: UsageModalProps) {
  const { t } = useTranslation();
  const { serverId, hosts, select } = useUsageHostSelection();
  if (!serverId) {
    return (
      <UsageModalFrame {...props}>
        <UsageMessage text={t("providerUsage.noHosts")} />
      </UsageModalFrame>
    );
  }
  return <HostUsageModal {...props} serverId={serverId} hosts={hosts} onSelectHost={select} />;
}

const SELECTED_ACCESSIBILITY_STATE = { selected: true } as const;
const UNSELECTED_ACCESSIBILITY_STATE = { selected: false } as const;

function UsageModalHostChip({
  serverId,
  label,
  color,
  selected,
  onSelect,
}: {
  serverId: string;
  label: string;
  color: HostColor;
  selected: boolean;
  onSelect: (serverId: string) => void;
}) {
  const handlePress = useCallback(() => onSelect(serverId), [onSelect, serverId]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={selected ? SELECTED_ACCESSIBILITY_STATE : UNSELECTED_ACCESSIBILITY_STATE}
      onPress={handlePress}
      style={[styles.hostChip, selected && styles.hostChipSelected]}
      highlightStyle={styles.hostChipPressed}
      testID={`usage-modal-host-chip-${serverId}`}
    >
      <HostStatusIcon serverId={serverId} size={13} />
      <Text
        numberOfLines={1}
        style={[
          styles.hostChipLabel,
          selected && styles.hostChipLabelSelected,
          hostLabelColorStyle(color),
        ]}
      >
        {label}
      </Text>
    </PressHighlight>
  );
}

function UsageModalHostSwitcher({
  hosts,
  hostColors,
  serverId,
  allLabel,
  onSelectHost,
}: {
  hosts: readonly UsageHost[];
  hostColors: ReadonlyMap<string, HostColor>;
  serverId: string;
  allLabel: string;
  onSelectHost: (serverId: string) => void;
}) {
  const selectAll = useCallback(() => onSelectHost(ALL_HOSTS_OPTION_ID), [onSelectHost]);
  if (hosts.length <= 1) return null;
  const isAll = serverId === ALL_HOSTS_OPTION_ID;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.hostSwitcherTrack}
      style={styles.hostSwitcher}
      testID="usage-modal-host-switcher"
    >
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={isAll ? SELECTED_ACCESSIBILITY_STATE : UNSELECTED_ACCESSIBILITY_STATE}
        onPress={selectAll}
        style={[styles.hostChip, isAll && styles.hostChipSelected]}
        highlightStyle={styles.hostChipPressed}
        testID="usage-modal-host-chip-all"
      >
        <Text style={[styles.hostChipLabel, isAll && styles.hostChipLabelSelected]}>
          {allLabel}
        </Text>
      </PressHighlight>
      {hosts.map((host) => (
        <UsageModalHostChip
          key={host.serverId}
          serverId={host.serverId}
          label={host.label}
          color={hostColors.get(host.serverId) ?? "none"}
          selected={serverId === host.serverId}
          onSelect={onSelectHost}
        />
      ))}
    </ScrollView>
  );
}

function AdditionalUsageTab({
  tab,
  views,
  display,
  hosts,
  onClose,
}: {
  tab: "sessions" | "forecast";
  views: ReturnType<typeof useHostsUsage>["views"];
  display: UsageDisplay;
  hosts: HostDailyHistoryEntry[];
  onClose: () => void;
}) {
  return tab === "forecast" ? (
    <ForecastPanel views={views} display={display} />
  ) : (
    <SessionRanking hosts={hosts} onClose={onClose} />
  );
}
function HostUsageModal({
  serverId,
  hosts,
  onSelectHost,
  ...props
}: UsageModalProps & {
  serverId: string;
  hosts: UsageHost[];
  onSelectHost: (serverId: string) => void;
}) {
  const [monitoring, setMonitoring] = useState(false);
  const [activeTab, setActiveTab] = useState<UsageTab>("quota");
  const [providerFilter, setProviderFilter] = useState<UsageProviderFilter>("all");
  const [sortByReset, setSortByReset] = useState(true);
  const toggleSortByReset = useCallback(() => setSortByReset((enabled) => !enabled), []);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const openOptions = useCallback(() => setOptionsOpen(true), []);
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const hostProfiles = useHosts();
  const hostColors = useMemo(
    () => new Map(hostProfiles.map((profile) => [profile.serverId, profile.appearance.color])),
    [hostProfiles],
  );
  const manageMonitoring = useCallback(() => setMonitoring(true), []);
  const closeMonitoring = useCallback(() => setMonitoring(false), []);
  const selectedHosts = useMemo(
    () => hosts.filter((host) => serverId === ALL_HOSTS_OPTION_ID || host.serverId === serverId),
    [hosts, serverId],
  );
  const { views, refresh, refreshHost } = useHostsUsage(selectedHosts);
  useAutoRefreshManualUsageOnOpen({ enabled: props.visible, views });
  const reports = views.flatMap(({ view }) => (view.kind === "ready" ? view.reports : []));
  const hostHistories = useMemo<HostDailyHistoryEntry[]>(
    () =>
      views.map(({ host, dailyUsage }) => ({
        serverId: host.serverId,
        label: host.label,
        offline: !host.isConnected,
        color: hostColors.get(host.serverId),
        dailyUsage,
      })),
    [hostColors, views],
  );
  const hasHistoryData = views.some(
    ({ view, dailyUsage }) => view.kind === "ready" || dailyUsage !== undefined,
  );
  const showTabs = views.some(
    ({ view, dailyUsage }) =>
      dailyUsage !== undefined || (view.kind !== "off" && view.kind !== "unavailable"),
  );
  const tabOptions = useUsageTabs();
  const { display } = useUsageDisplay(reports);
  const sortAvailable = reports.length > 0 && activeTab === "quota" && !monitoring;
  const showSortedQuotas = sortByReset && sortAvailable;
  const now = useRelativeTimeTick({
    enabled: props.visible && showSortedQuotas,
  });
  const { reports: sortedReports, hostId: contentHostId } = useMemo(() => {
    const ordered = showSortedQuotas
      ? sortUsageReportsByReset(
          views.flatMap(({ host, view }) =>
            view.kind === "ready"
              ? display
                  .arrange(view.reports)
                  .filter(
                    (entry) =>
                      display.isCardOn(entry) && matchesUsageProviderFilter(providerFilter, entry),
                  )
                  .map((entry) => ({ host, entry }))
              : [],
          ),
          now,
        )
      : [];
    // A sorted list with one contributing device still belongs to that host.
    const hostId =
      selectedHosts.length === 1 && ordered.length ? selectedHosts[0].serverId : serverId;
    return { reports: ordered, hostId };
  }, [display, now, providerFilter, selectedHosts, serverId, showSortedQuotas, views]);
  const hostsWithSortedReports = new Set(sortedReports.map(({ host }) => host.serverId));
  const hostSelection = useMemo(
    () => ({ hosts, serverId, onSelect: onSelectHost }),
    [hosts, onSelectHost, serverId],
  );
  let settingsServerId: string | null = serverId;
  if (serverId === ALL_HOSTS_OPTION_ID)
    settingsServerId = selectedHosts.length === 1 ? selectedHosts[0].serverId : null;
  const viewList = useMemo(() => views.map(({ view }) => view), [views]);
  const controls = useMemo(() => {
    if (!hasUsageControls(viewList, hostSelection)) return null;
    const leading =
      compact && sortAvailable ? (
        <UsageResetSortIconButton enabled={sortByReset} onToggle={toggleSortByReset} />
      ) : null;
    return (
      <UsageControls
        key={serverId}
        serverId={settingsServerId}
        views={viewList}
        onRefresh={refresh}
        hostSelection={hostSelection}
        onManageMonitoring={manageMonitoring}
        optionsOpen={optionsOpen}
        onOptionsOpenChange={setOptionsOpen}
      >
        {leading}
      </UsageControls>
    );
  }, [
    compact,
    hostSelection,
    manageMonitoring,
    optionsOpen,
    refresh,
    serverId,
    settingsServerId,
    sortAvailable,
    sortByReset,
    toggleSortByReset,
    viewList,
  ]);
  const allHostsLabel = t("sidebar.display.hostFilter.all");
  const hostLabel = formatUsageHostLabel(hostSelection, allHostsLabel);
  const showHostLabels = selectedHosts.length > 1;
  const quotaNodes = views.map(({ host, view }) => {
    const reportsShownElsewhere = hostsWithSortedReports.has(host.serverId);
    if (reportsShownElsewhere && view.kind === "ready" && !view.refreshFailed) return null;
    return (
      <HostUsageBody
        key={host.serverId}
        host={host}
        view={view}
        display={display}
        onRefreshHost={refreshHost}
        onOpenOptions={openOptions}
        showHostLabel={showHostLabels}
        reportsShownElsewhere={reportsShownElsewhere}
        providerFilter={providerFilter}
      />
    );
  });

  let modalBody: ReactNode;
  if (monitoring) {
    modalBody = selectedHosts.map((host) => (
      <SettingsSection key={host.serverId} title={host.label}>
        <UsageMonitoringSettings serverId={host.serverId} />
      </SettingsSection>
    ));
  } else if (!showTabs || activeTab === "quota") {
    modalBody = (
      <>
        {sortAvailable && !compact ? (
          <UsageResetSortButton enabled={sortByReset} onToggle={toggleSortByReset} />
        ) : null}
        {sortedReports.length > 0 ? (
          <SortedUsageList
            reports={sortedReports}
            display={display}
            showHostLabels={showHostLabels}
          />
        ) : null}
        {quotaNodes}
      </>
    );
  } else if (activeTab !== "usage") {
    modalBody = (
      <AdditionalUsageTab
        tab={activeTab}
        views={views}
        display={display}
        hosts={hostHistories}
        onClose={props.onClose}
      />
    );
  } else if (hasHistoryData) {
    modalBody = (
      <UsageHistoryCard
        hostHistories={hostHistories}
        scope={serverId === ALL_HOSTS_OPTION_ID ? "all" : "local"}
        showHostChips={false}
      />
    );
  } else if (views.some(({ view }) => view.kind === "loading")) {
    modalBody = <UsageMessage text={t("providerUsage.loading")} />;
  } else {
    modalBody = quotaNodes;
  }

  return (
    <UsageModalFrame {...props} actions={controls} subtitle={hostLabel}>
      {monitoring ? (
        <Button variant="ghost" size="sm" onPress={closeMonitoring}>
          {t("usageMonitoring.back")}
        </Button>
      ) : (
        <>
          {showTabs ? (
            <>
              <SegmentedControl
                size="sm"
                options={tabOptions}
                value={activeTab}
                onValueChange={setActiveTab}
                fill
                style={styles.viewTabs}
                testID="usage-view-tabs"
              />
              {activeTab === "quota" ? (
                <UsageWidgetOverview
                  visible={props.visible}
                  allHosts={serverId === ALL_HOSTS_OPTION_ID}
                  views={views}
                  display={display}
                  sortByReset={sortByReset}
                  providerFilter={providerFilter}
                  onProviderFilterChange={setProviderFilter}
                />
              ) : null}
            </>
          ) : null}
          <UsageModalHostSwitcher
            hosts={hosts}
            hostColors={hostColors}
            serverId={serverId}
            allLabel={allHostsLabel}
            onSelectHost={onSelectHost}
          />
        </>
      )}
      {/* Keyed by host so state the cards hold, such as a refresh in flight, never shows on another
          host's cards. The frame is not keyed: remounting it would dismiss a compact sheet, and
          Usage with it. */}
      <View key={serverId} style={styles.content} testID={`usage-host-${contentHostId}`}>
        {modalBody}
      </View>
    </UsageModalFrame>
  );
}

const CHECKED_ACCESSIBILITY_STATE = { checked: true } as const;
const UNCHECKED_ACCESSIBILITY_STATE = { checked: false } as const;
const ThemedArrowDownUp = withUnistyles(ArrowDownUp);

function UsageResetSortIconButton({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const iconSize = useIconButtonChromeGlyphSize("small", true);
  return (
    <ToolbarButton
      label={t("providerUsage.sortByReset")}
      compact
      selected={enabled}
      aria-pressed={enabled}
      onPress={onToggle}
      testID="usage-sort-by-reset"
    >
      <ThemedArrowDownUp size={iconSize} uniProps={mutedIconColorMapping} />
    </ToolbarButton>
  );
}

function UsageResetSortButton({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant={enabled ? "secondary" : "outline"}
      size="sm"
      leftIcon={ArrowDownUp}
      accessibilityRole="checkbox"
      accessibilityState={enabled ? CHECKED_ACCESSIBILITY_STATE : UNCHECKED_ACCESSIBILITY_STATE}
      aria-checked={enabled}
      onPress={onToggle}
      style={styles.sortButton}
      testID="usage-sort-by-reset"
    >
      {t("providerUsage.sortByReset")}
    </Button>
  );
}

interface HostUsageBodyProps {
  host: UsageHost;
  view: UsageView;
  display: UsageDisplay;
  onRefreshHost: (serverId: string) => void;
  showHostLabel: boolean;
  onOpenOptions: () => void;
  reportsShownElsewhere: boolean;
  providerFilter: UsageProviderFilter;
}

function HostUsageBody({
  host,
  view,
  display,
  onRefreshHost,
  showHostLabel,
  onOpenOptions,
  reportsShownElsewhere,
  providerFilter,
}: HostUsageBodyProps) {
  const refresh = useCallback(() => onRefreshHost(host.serverId), [host.serverId, onRefreshHost]);
  if (
    providerFilter !== "all" &&
    view.kind === "ready" &&
    !view.refreshFailed &&
    !view.reports.some(
      (entry) => display.isCardOn(entry) && matchesUsageProviderFilter(providerFilter, entry),
    )
  ) {
    return null;
  }
  const body = (
    <UsageBody
      serverId={host.serverId}
      view={view}
      display={display}
      onRefresh={refresh}
      onOpenSources={onOpenOptions}
      reportsShownElsewhere={reportsShownElsewhere}
      providerFilter={providerFilter}
    />
  );
  return (
    <View testID={`usage-host-${host.serverId}`}>
      {showHostLabel ? <SettingsSection title={host.label}>{body}</SettingsSection> : body}
    </View>
  );
}

function UsageModalFrame({
  visible,
  onClose,
  onDismiss,
  actions,
  subtitle,
  children,
}: UsageModalProps & { actions?: ReactNode; subtitle?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const title = t(builtinSidebarNavLabelKey("usage"));
  const header = useMemo(
    () => ({
      title,
      titleTestID: "usage-modal-title",
      subtitle: subtitle ? (
        <SheetHeaderSubtitle text={subtitle} testID="usage-modal-host" />
      ) : undefined,
      actions,
    }),
    [actions, subtitle, title],
  );
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      desktopMaxWidth={720}
      contextBridge={null}
      testID="usage-modal"
    >
      <View testID="usage-modal-body">{children}</View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  sortButton: {
    alignSelf: "flex-end",
  },
  viewTabs: {
    marginBottom: theme.spacing[3],
  },
  hostSwitcher: {
    marginBottom: theme.spacing[3],
  },
  hostSwitcherTrack: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  hostChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  hostChipSelected: {
    backgroundColor: theme.colors.surface3,
    borderColor: theme.colors.borderAccent,
  },
  hostChipPressed: {
    backgroundColor: theme.colors.surface3,
  },
  hostChipLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    maxWidth: 180,
  },
  hostChipLabelSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  content: {
    gap: theme.spacing[4],
  },
}));
