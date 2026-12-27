import { useMutation } from "@tanstack/react-query";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { useShallow } from "zustand/shallow";
import { useHostQueries } from "@/data/host-query";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import type { UsageHost } from "./model";
import { useCallback } from "react";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useSessionStore } from "@/stores/session-store";

/** Host policy comes from the live daemon config replica. */
export function useUsageSetting(serverId: string | null) {
  const supported = useSessionStore((state) =>
    Boolean(serverId && state.sessions[serverId]?.serverInfo?.features?.usageSetting),
  );
  const { config, patchConfig } = useDaemonConfig(supported ? serverId : null);
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => patchConfig({ usage: { enabled } }),
  });
  const setEnabled = mutation.mutate;
  const turnOn = useCallback(() => setEnabled(true), [setEnabled]);
  return {
    supported,
    error: mutation.error,
    // COMPAT(usageSetting): added in v0.14, remove after 2027-05-01.
    enabled: !supported || (config !== null && config.usage?.enabled !== false),
    ready: !supported || config !== null,
    setEnabled,
    turnOn,
  };
}

/** Share the live config replica when the all-hosts view owns several usage queries. */
export function useUsageSettings(hosts: UsageHost[]) {
  const supported = useSessionStore(
    useShallow((state) =>
      hosts.map((host) =>
        Boolean(state.sessions[host.serverId]?.serverInfo?.features?.usageSetting),
      ),
    ),
  );
  const configs = useHostQueries<MutableDaemonConfig>(
    hosts.map((host, index) => ({
      queryKey: daemonConfigQueryKey(host.serverId),
      serverId: host.serverId,
      enabled: supported[index],
      dataShape: "value",
      staleTimeMs: "untilInvalidated",
      gcTime: Infinity,
      read: async (client) => (await client.getDaemonConfig()).config,
    })),
  );
  return hosts.map((_host, index) => {
    if (!supported[index]) return true;
    const config = configs[index].data;
    return config ? config.usage?.enabled !== false : undefined;
  });
}
