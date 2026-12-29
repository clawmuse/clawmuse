import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { settingsStyles } from "@/styles/settings";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import type { UsageDisplay } from "./display";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useUsageTabs, type UsageTab, ForecastPanel, SessionRanking } from "./activity-panels";
import { UsageHistoryCard, type HostDailyHistoryEntry } from "./history-card";
import { useUsageSetting } from "./setting";
import { UsageControls } from "./controls";
import { UsageMonitoringSettings } from "./monitoring";
import { UsageWidgetOverview } from "./widget-overview";
import { UsageList } from "./list";
import { matchesUsageProviderFilter, type UsageProviderFilter } from "./model";
import type { UsageView } from "./types";

export function UsageSection({
  serverId,
  title,
  view,
  dailyUsage,
  display,
  onRefresh,
  testID,
}: {
  serverId: string;
  title: string;
  view: UsageView;
  dailyUsage?: UsageDailyHistory;
  display: UsageDisplay;
  onRefresh: () => void;
  testID?: string;
}) {
  const { t } = useTranslation();
  const [monitoring, setMonitoring] = useState(false);
  const [activeTab, setActiveTab] = useState<UsageTab>("quota");
  const [providerFilter, setProviderFilter] = useState<UsageProviderFilter>("all");
  const manageMonitoring = useCallback(() => setMonitoring(true), []);
  const closeMonitoring = useCallback(() => setMonitoring(false), []);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const hostProfile = useHosts().find((host) => host.serverId === serverId);
  const hostHistories = useMemo<HostDailyHistoryEntry[]>(
    () => [
      {
        serverId,
        label: hostProfile?.label ?? serverId,
        color: hostProfile?.appearance.color,
        offline: !isConnected,
        dailyUsage,
      },
    ],
    [dailyUsage, hostProfile?.appearance.color, hostProfile?.label, serverId, isConnected],
  );
  const showTabs = view.kind !== "off" && (view.kind !== "unavailable" || dailyUsage !== undefined);
  const tabOptions = useUsageTabs();
  const trailing = useMemo(
    () => (
      <UsageControls
        serverId={serverId}
        views={[view]}
        onRefresh={onRefresh}
        onManageMonitoring={manageMonitoring}
      />
    ),
    [onRefresh, view, manageMonitoring, serverId],
  );

  let tabBody: React.ReactNode;
  if (!showTabs || activeTab === "quota") {
    tabBody = (
      <UsageBody
        serverId={serverId}
        view={view}
        display={display}
        onRefresh={onRefresh}
        providerFilter={providerFilter}
      />
    );
  } else if (activeTab === "forecast") {
    tabBody = (
      <ForecastPanel
        views={[
          {
            host: {
              serverId,
              label: hostProfile?.label ?? serverId,
              isConnected,
              supportsUsage: true,
            },
            view,
          },
        ]}
        display={display}
      />
    );
  } else if (activeTab === "sessions") {
    tabBody = <SessionRanking hosts={hostHistories} />;
  } else if (view.kind === "loading" && dailyUsage === undefined) {
    tabBody = <UsageMessage text={t("providerUsage.loading")} />;
  } else if (view.kind === "error" && dailyUsage === undefined) {
    tabBody = (
      <UsageBody
        serverId={serverId}
        view={view}
        display={display}
        onRefresh={onRefresh}
        providerFilter={providerFilter}
      />
    );
  } else {
    tabBody = <UsageHistoryCard hostHistories={hostHistories} scope="local" />;
  }

  return (
    <SettingsSection title={title} testID={testID} trailing={trailing}>
      {monitoring ? (
        <>
          <Button variant="ghost" size="sm" onPress={closeMonitoring}>
            {t("usageMonitoring.back")}
          </Button>
          <UsageMonitoringSettings key={serverId} serverId={serverId} />
        </>
      ) : (
        <View style={styles.sectionBody}>
          {showTabs && (
            <UsageWidgetOverview
              views={[
                { host: { serverId, label: hostProfile?.label ?? serverId, isConnected }, view },
              ]}
              display={display}
              allHosts={false}
              providerFilter={providerFilter}
              onProviderFilterChange={setProviderFilter}
            />
          )}
          {showTabs ? (
            <SegmentedControl
              size="sm"
              options={tabOptions}
              value={activeTab}
              onValueChange={setActiveTab}
              style={styles.tabs}
              testID="usage-view-tabs"
            />
          ) : null}
          {tabBody}
        </View>
      )}
    </SettingsSection>
  );
}

/** What a host's usage view shows: its reports, or why there are none. */
export function UsageBody({
  serverId,
  view,
  display,
  onRefresh,
  onOpenSources,
  reportsShownElsewhere = false,
  providerFilter = "all",
}: {
  serverId: string;
  view: UsageView;
  display: UsageDisplay;
  onRefresh: () => void;
  onOpenSources?: () => void;
  reportsShownElsewhere?: boolean;
  providerFilter?: UsageProviderFilter;
}) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const setting = useUsageSetting(serverId);
  const visibleReports = useMemo(
    () =>
      view.kind === "ready" && !reportsShownElsewhere
        ? display
            .arrange(view.reports)
            .filter(
              (entry) =>
                display.isCardOn(entry) && matchesUsageProviderFilter(providerFilter, entry),
            )
        : [],
    [display, providerFilter, reportsShownElsewhere, view],
  );
  if (view.kind === "off")
    return (
      <View>
        <UsageMessage text={view.message} />
        {setting.error ? <Alert variant="error" description={setting.error.message} /> : null}
        <Button disabled={!isConnected} onPress={setting.turnOn}>
          {t("providerUsage.turnOn")}
        </Button>
      </View>
    );
  if (view.kind === "unavailable") {
    return <UsageMessage text={view.message} />;
  }

  if (view.kind === "loading") {
    return <UsageMessage text={t("providerUsage.loading")} />;
  }

  if (view.kind === "error") {
    return (
      <Alert
        size="sm"
        variant="error"
        title={t("providerUsage.errorTitle")}
        description={view.message}
      >
        <Button variant="outline" disabled={!isConnected} onPress={onRefresh}>
          {t("providerUsage.retry")}
        </Button>
      </Alert>
    );
  }

  let content: React.ReactNode;
  if (reportsShownElsewhere) {
    content = null;
  } else if (view.reports.length === 0) {
    content = <UsageMessage text={t("providerUsage.empty")} />;
  } else if (visibleReports.length === 0) {
    content =
      providerFilter !== "all" ? null : (
        <View style={[settingsStyles.card, styles.emptyCard]} testID="usage-all-hidden">
          <Text style={styles.emptyText}>{t("providerUsage.allSourcesHidden")}</Text>
          {onOpenSources ? (
            <Button variant="outline" onPress={onOpenSources} testID="usage-choose-sources">
              {t("providerUsage.chooseSources")}
            </Button>
          ) : null}
        </View>
      );
  } else {
    content = <UsageList serverId={serverId} reports={visibleReports} display={display} />;
  }

  return (
    <View style={styles.sectionBody}>
      {view.refreshFailed ? (
        <Alert size="sm" variant="error" title={t("providerUsage.refreshFailed")} />
      ) : null}
      {content}
    </View>
  );
}

export function UsageMessage({ text }: { text: string }) {
  return (
    <View style={[settingsStyles.card, styles.emptyCard]}>
      <Text style={styles.emptyText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  sectionBody: {
    gap: theme.spacing[3],
  },
  tabs: {
    alignSelf: "flex-start",
  },
  emptyCard: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
