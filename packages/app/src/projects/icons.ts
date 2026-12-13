import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { ProjectIcon } from "@getpaseo/protocol/messages";
import { useHostFeatureAvailabilityMap } from "@/runtime/host-features";
import { projectIconCache } from "@/projects/icon-cache";
import type { ProjectIconTarget } from "@/projects/icon-target";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";

/**
 * Daemons without custom-icon support only answer the legacy cwd lookup, which
 * still serves their automatically discovered icons.
 */
export function resolveProjectIconLookup(
  target: Pick<ProjectIconTarget, "projectId" | "iconWorkingDir">,
  supportsCustomIcons: boolean | null,
): { kind: "project"; projectId: string } | { kind: "legacy"; cwd: string } | null {
  if (supportsCustomIcons === null) return null;
  return supportsCustomIcons
    ? { kind: "project", projectId: target.projectId }
    : { kind: "legacy", cwd: target.iconWorkingDir };
}

function legacyIconQueryKey(serverId: string, cwd: string) {
  return ["projectIcon", serverId, "legacy", cwd] as const;
}

export function projectIconDataUri(icon: ProjectIcon | null): string | null {
  if (!icon) return null;
  return `data:${icon.mimeType};base64,${icon.data}`;
}

function selectIconData(queries: readonly { data?: string | null }[]) {
  return queries.map((query) => query.data ?? null);
}

export function useProjectIcon({ serverId, cwd }: { serverId: string; cwd: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);

  const query = useQuery({
    queryKey: legacyIconQueryKey(serverId, cwd),
    queryFn: async (): Promise<ProjectIcon | null> => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const result = await client.requestProjectIcon(cwd);
      return result.icon;
    },
    enabled: Boolean(client && isConnected && cwd),
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  return {
    icon: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
  };
}

export function useProjectIcons(input: {
  projects: readonly ProjectIconTarget[];
}): Map<string, string | null> {
  const { cached, requests } = useMemo(
    () => projectIconCache.plan(input.projects),
    [input.projects],
  );
  const serverIds = useMemo(
    () => [...new Set(requests.map(({ target }) => target.serverId))],
    [requests],
  );
  const supportsCustomIcons = useHostFeatureAvailabilityMap(serverIds, "projectCustomIcon");

  const data = useQueries({
    combine: selectIconData,
    queries: requests.map(({ target }) => {
      return {
        ...projectIconCache.query(
          target,
          supportsCustomIcons.get(target.serverId) ?? null,
          () => getHostRuntimeStore().getClient(target.serverId),
          isHostRuntimeConnected(getHostRuntimeStore().getSnapshot(target.serverId)),
        ),
        select: projectIconDataUri,
      };
    }),
  });

  return useMemo(() => {
    const byProject = new Map<string, string | null>();
    for (const [key, icon] of cached) byProject.set(key, projectIconDataUri(icon));
    requests.forEach(({ viewKeys }, index) => {
      for (const key of viewKeys) byProject.set(key, data[index] ?? null);
    });
    return byProject;
  }, [cached, data, requests]);
}
