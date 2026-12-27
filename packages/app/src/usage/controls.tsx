import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { UsageRefreshButton } from "./refresh-button";
import { UsageOptions } from "./options";
import { useUsageDisplay, type UsageDisplay } from "./display";
import { hasHostChoice, type UsageHostSelection } from "./hosts";
import { useHostUsage } from "./queries";
import type { UsageView } from "./types";

/**
 * The controls on the right of every usage title row: Refresh all and the Settings cog. A host
 * that cannot report usage has none, unless there is another host to switch to: the host choice
 * lives in the cog, so the cog stays.
 */
export function UsageControls({
  views,
  children,
  serverId = null,
  display,
  onRefresh,
  hostSelection,
  onManageMonitoring,
  optionsOpen,
  onOptionsOpenChange,
}: {
  views: readonly UsageView[];
  children?: ReactNode;
  serverId?: string | null;
  display?: UsageDisplay;
  onRefresh: () => void;
  hostSelection?: UsageHostSelection;
  onManageMonitoring?: () => void;
  optionsOpen?: boolean;
  onOptionsOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const canRefresh =
    serverId !== null
      ? isConnected
      : hostSelection?.hosts.some(
          (host, index) =>
            host.isConnected &&
            views[index]?.kind !== "off" &&
            views[index]?.kind !== "unavailable",
        );
  const busy = views.some(
    (view) => view.kind === "loading" || (view.kind === "ready" && view.isRefreshing),
  );
  if (!hasUsageControls(views, hostSelection)) return null;
  return (
    <View style={styles.controls}>
      {children}
      {views.some((view) => view.kind !== "off" && view.kind !== "unavailable") ? (
        <UsageRefreshButton
          busy={busy}
          disabled={!canRefresh}
          disabledTooltip={t("workspace.terminal.hostDisconnected")}
          onRefresh={onRefresh}
        />
      ) : null}
      <UsageOptions
        serverId={serverId}
        hostSelection={hostSelection}
        reports={views.flatMap((view) => (view.kind === "ready" ? view.reports : []))}
        onManageMonitoring={onManageMonitoring}
        display={display}
        open={optionsOpen}
        onOpenChange={onOptionsOpenChange}
      />
    </View>
  );
}

export function hasUsageControls(
  views: readonly UsageView[],
  hostSelection: UsageHostSelection | undefined,
): boolean {
  return views.some((view) => view.kind !== "unavailable") || hasHostChoice(hostSelection);
}

const styles = StyleSheet.create((theme) => ({
  controls: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));

/**
 * One host’s usage for the Usage modal, and its title-row controls: null when there is nothing to
 * control, so the header leaves no empty island.
 */
export function useHostUsageWithControls(hostSelection: UsageHostSelection): {
  view: UsageView;
  display: UsageDisplay;
  refresh: () => void;
  controls: ReactElement | null;
  openOptions: () => void;
} {
  const { view, refresh } = useHostUsage(hostSelection.serverId);
  const { display } = useUsageDisplay(view.kind === "ready" ? view.reports : []);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const openOptions = useCallback(() => setOptionsOpen(true), []);
  const controls = useMemo(
    () =>
      hasUsageControls([view], hostSelection) ? (
        // Keyed by host, so state one host's controls hold, such as a failed setting change,
        // never shows on another's.
        <UsageControls
          key={hostSelection.serverId}
          serverId={hostSelection.serverId}
          views={[view]}
          display={display}
          onRefresh={refresh}
          hostSelection={hostSelection}
          optionsOpen={optionsOpen}
          onOptionsOpenChange={setOptionsOpen}
        />
      ) : null,
    [display, hostSelection, optionsOpen, refresh, view],
  );
  return { view, display, refresh, controls, openOptions };
}
