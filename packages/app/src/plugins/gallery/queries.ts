import { skipToken, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { preloadMarkdownParser } from "@/components/markdown/parser-ready";
import type { PluginUpdatePreview } from "@getpaseo/protocol/messages";
import type { PluginListingDetail, PluginListingIndex } from "@getpaseo/protocol/plugin-registry";
import { pluginUpdatesQueryKey } from "@/plugins/plugin-list";
import {
  hostQueryOptions,
  useHostQueries,
  useHostQuery,
  type HostQueriesInput,
  type HostQueryInput,
} from "@/data/host-query";
import { useHostFeature } from "@/runtime/host-features";
import {
  useHostRuntimeIsConnected,
  useHostRuntimeStore,
  type HostRuntimeStore,
} from "@/runtime/host-runtime";
import type { ListingAnswer } from "./install-target";

// The directory changes when a maintainer publishes, not while someone browses. These queries
// refetch on mount only once stale, so opening a plugin's page does not fetch them again.
const DIRECTORY_STALE_MS = 10 * 60_000;

function pluginDirectoryQueryInput(serverId: string): HostQueryInput<PluginListingIndex> {
  return {
    serverId,
    queryKey: ["plugin-directory", serverId],
    read: (client) => client.listPluginRegistry(),
    dataShape: "value",
    staleTimeMs: DIRECTORY_STALE_MS,
    refetchOnMount: true,
  };
}

function pluginListingQueryInput(serverId: string, listingId: string | undefined) {
  return {
    serverId,
    queryKey: ["plugin-listing", serverId, listingId],
    read: listingId === undefined ? skipToken : (client) => client.getRegistryPlugin(listingId),
    dataShape: "value",
    staleTimeMs: DIRECTORY_STALE_MS,
    refetchOnMount: true,
  } satisfies HostQueryInput<PluginListingDetail>;
}

export function usePluginDirectory(serverId: string) {
  const supported = useHostFeature(serverId, "pluginRegistry");
  const query = useHostQuery({ ...pluginDirectoryQueryInput(serverId), enabled: supported });
  return { supported, query };
}

export function usePrefetchPluginListing(serverId: string) {
  const queryClient = useQueryClient();
  const runtime = useHostRuntimeStore();
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "pluginRegistry");
  return useCallback(
    (listingId: string | undefined) => {
      if (connected && supported && listingId) {
        prefetchListing(queryClient, runtime, pluginListingQueryInput(serverId, listingId));
      }
    },
    [connected, queryClient, runtime, serverId, supported],
  );
}

/** One listing with its overview. */
export function usePluginListing(serverId: string, listingId: string | undefined) {
  // COMPAT(pluginRegistry): added in v0.16.0, remove gate after 2027-05-15.
  const supported = useHostFeature(serverId, "pluginRegistry");
  return useHostQuery({ ...pluginListingQueryInput(serverId, listingId), enabled: supported });
}

/**
 * What each host's own directory has for a listing right now. A copy cached while browsing does not
 * count as an answer, because the host installs what its directory has at that moment.
 */
export function useFreshListings(
  lookups: readonly { serverId: string; listingId: string }[],
): ListingAnswer[] {
  const queries = useHostQueries(
    lookups.map(({ serverId, listingId }) => ({
      ...pluginListingQueryInput(serverId, listingId),
      staleTimeMs: 0,
      retry: 1,
    })),
  );
  return lookups.map((lookup, index) => {
    const query = queries[index]!;
    // A host that is away is not asked, so nothing is on its way from it.
    const pending = !query.isFetchedAfterMount && query.isFetching;
    const answered = pending || query.isFetchedAfterMount;
    return {
      ...lookup,
      pending,
      listing: answered && !query.isError ? query.data : undefined,
    };
  });
}

/** Prefetches a listing's overview and warms the Markdown parser before navigation commits. */
function prefetchListing(
  queryClient: QueryClient,
  runtime: HostRuntimeStore,
  listing: HostQueryInput<PluginListingDetail>,
) {
  preloadMarkdownParser();
  void queryClient.prefetchQuery(hostQueryOptions(listing, runtime));
}

/** One host's plugins checked for a newer reviewed version. */
export function pluginUpdatesQueryInput(
  serverId: string,
  enabled: boolean,
): HostQueriesInput<PluginUpdatePreview[]> {
  return {
    serverId,
    queryKey: pluginUpdatesQueryKey(serverId),
    read: (client) => client.previewPluginUpdates(),
    enabled,
    dataShape: "list",
    staleTimeMs: DIRECTORY_STALE_MS,
    refetchOnMount: true,
  };
}
