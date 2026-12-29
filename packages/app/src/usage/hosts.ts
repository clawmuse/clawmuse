import { useCallback } from "react";
import { getHostPickerLabel } from "@/components/hosts/host-picker";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { useAppSettings } from "@/hooks/use-settings";
import { useRouteLocationSelector, type RouteLocation } from "@/navigation/route-location";
import { useHostRegistryLoaded } from "@/runtime/host-runtime";
import { useLastWorkspaceServerId } from "@/stores/navigation-active-workspace-store";
import {
  isUsageHostPending,
  resolveUsageHostId,
  resolveUsageModalHostId,
  type UsageHost,
  type UsageHostChoice,
} from "./model";
import { setUsageHost } from "./preferences";
import { useDailyHistories, useSavedUsageAccounts, useUsageHosts } from "./queries";

function selectActiveWorkspaceServerId(location: RouteLocation): string | null {
  return location.activeWorkspace?.serverId ?? null;
}

/** The active workspace's host; off a workspace route, the last workspace visited. */
function useActiveServerId(): string | null {
  const activeServerId = useRouteLocationSelector(selectActiveWorkspaceServerId);
  const lastServerId = useLastWorkspaceServerId();
  return activeServerId ?? lastServerId ?? null;
}

function useUsageHostChoice(): UsageHostChoice {
  const { settings } = useAppSettings();
  return {
    pickedServerId: settings.usage.serverId,
    activeServerId: useActiveServerId(),
    hosts: useUsageHosts(),
  };
}

/**
 * The host the sidebar Usage row reads, or null when none reports usage; `pending` while that is
 * only because the saved hosts are still loading or one is still connecting.
 */
export function useSidebarUsageHost(): { serverId: string | null; pending: boolean } {
  const choice = useUsageHostChoice();
  const hostsLoaded = useHostRegistryLoaded();
  const serverId = resolveUsageHostId(choice);
  return { serverId, pending: serverId === null && (!hostsLoaded || isUsageHostPending(choice)) };
}

/** Keep known reporting hosts through a disconnect, including hosts without daily history. */
export function useUsageHostSelection(): {
  serverId: string | null;
  hosts: UsageHost[];
  select: (serverId: string) => void;
} {
  const { updateSettings } = useAppSettings();
  const choice = useUsageHostChoice();
  const histories = useDailyHistories(choice.hosts);
  const accounts = useSavedUsageAccounts(choice.hosts);
  const hosts = choice.hosts.filter(
    (host, index) =>
      host.isConnected ||
      host.supportsUsage ||
      accounts[index].data?.length ||
      histories[index].data?.days.length,
  );
  const select = useCallback(
    (serverId: string) => {
      void updateSettings((current) => ({ usage: setUsageHost(current.usage, serverId) }));
    },
    [updateSettings],
  );
  return { serverId: resolveUsageModalHostId({ ...choice, hosts }), hosts, select };
}

/** The hosts to choose between, and which one is shown. */
export interface UsageHostSelection {
  hosts: UsageHost[];
  serverId: string;
  onSelect: (serverId: string) => void;
}

/** Whether there is more than one host to show usage for. */
export function hasHostChoice(
  hostSelection: UsageHostSelection | undefined,
): hostSelection is UsageHostSelection {
  return (hostSelection?.hosts.length ?? 0) > 1;
}

/** Label for the selected host (or "All hosts") when multiple hosts are available. */
export function formatUsageHostLabel(
  hostSelection: UsageHostSelection | undefined,
  allHostsLabel: string,
): string | undefined {
  if (!hasHostChoice(hostSelection)) return undefined;
  return hostSelection.serverId === ALL_HOSTS_OPTION_ID
    ? allHostsLabel
    : getHostPickerLabel(hostSelection.hosts, hostSelection.serverId);
}
