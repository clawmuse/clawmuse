import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useUsageDisplay } from "./display";
import { useAutoRefreshManualUsageOnOpen, useHostUsage } from "./queries";
import { UsageSection } from "./usage-section";

/** A host's usage reports, for its settings page. */
export function HostUsageSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { view, dailyUsage, refresh } = useHostUsage(serverId);
  const openViews = useMemo(
    () => [{ host: { serverId, isConnected }, view }],
    [isConnected, serverId, view],
  );
  useAutoRefreshManualUsageOnOpen({ enabled: true, views: openViews });
  const { display } = useUsageDisplay(view.kind === "ready" ? view.reports : []);
  return (
    <UsageSection
      serverId={serverId}
      title={t("providerUsage.title")}
      view={view}
      dailyUsage={dailyUsage}
      display={display}
      onRefresh={refresh}
      testID="usage-card"
    />
  );
}
