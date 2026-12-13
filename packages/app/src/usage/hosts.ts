import { useCallback } from "react";
import { getHostPickerLabel } from "@/components/hosts/host-picker";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { useAppSettings } from "@/hooks/use-settings";
import {
  useActiveWorkspaceSelection,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import {
  resolveUsageHostId,
  resolveUsageModalHostId,
  type UsageHost,
  type UsageHostChoice,
} from "./model";
import { setUsageHost } from "./preferences";
import { useDailyHistories, useUsageHosts } from "./queries";

/** The active workspace's host; off a workspace route, the last workspace visited. */
function useActiveServerId(): string | null {
  const active = useActiveWorkspaceSelection();
  const last = useLastWorkspaceSelection();
  return active?.serverId ?? last?.serverId ?? null;
}

function useUsageHostChoice(): UsageHostChoice {
  const { settings } = useAppSettings();
  return {
    pickedServerId: settings.usage.serverId,
    activeServerId: useActiveServerId(),
    hosts: useUsageHosts(),
  };
}

/** The host the sidebar Usage row reads, or null when none reports usage. */
export function useUsageHostId(): string | null {
  return resolveUsageHostId(useUsageHostChoice());
}

/** Offline computers remain selectable while they have a saved daily history. */
export function useUsageHostSelection(): {
  serverId: string | null;
  hosts: UsageHost[];
  select: (serverId: string) => void;
} {
  const { updateSettings } = useAppSettings();
  const choice = useUsageHostChoice();
  const histories = useDailyHistories(choice.hosts);
  const hosts = choice.hosts.filter(
    (host, index) => host.isConnected || histories[index].data?.days.length,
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
