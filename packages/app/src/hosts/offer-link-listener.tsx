import { useEffect } from "react";
import { useRouter } from "expo-router";
import { isImportableConnectionLink } from "@/components/direct-connection-host";
import { useOpenAddHost } from "@/hosts/add-host";
import { onLinkOpened } from "@/hosts/opened-links";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

/** Routes external invitation and connection links into the unified AddHost pairing sheet. */
export function OfferLinkListener() {
  const router = useRouter();
  const openAddHost = useOpenAddHost();

  useEffect(
    () =>
      onLinkOpened((url) => {
        if (!isImportableConnectionLink(url)) return;
        openAddHost({
          openedLink: url,
          onAdded: (serverId) => router.replace(buildNewWorkspaceRoute({ serverId })),
        });
      }),
    [openAddHost, router],
  );

  return null;
}
