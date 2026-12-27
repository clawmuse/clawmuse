/**
 * @vitest-environment jsdom
 */
import type {
  PluginListing,
  PluginListingDetail,
  PluginListingIndex,
} from "@getpaseo/protocol/plugin-registry";
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { connectReconnectingHost } from "@/test/reconnecting-host";
import { useFreshListings, usePluginDirectory, usePluginListing } from "./queries";

const LISTING: PluginListing = {
  id: "acme/notes",
  name: "Notes",
  description: "",
  categories: [],
  author: { github: "acme" },
  repository: { url: "https://github.com/acme/notes" },
  artifact: { kind: "git", commit: "a".repeat(40) },
  media: [],
  submittedAt: "2026-10-01T00:00:00.000Z",
  reviewedAt: "2026-10-02T00:00:00.000Z",
  updatedAt: "2026-10-02T00:00:00.000Z",
  publishedAt: "2026-10-02T00:00:00.000Z",
};

/** What the detail read adds to the index entry, so a test can tell the two apart. */
const DETAIL: PluginListingDetail = { ...LISTING, readme: "# Notes" };

const INDEX: PluginListingIndex = {
  schemaVersion: 1,
  generatedAt: "2026-10-02T00:00:00.000Z",
  registry: { name: "main", url: "https://main.example.com" },
  categories: [],
  plugins: [LISTING],
  featured: [],
};

async function connectRegistryHost(serverId: string) {
  return connectReconnectingHost({
    serverId,
    features: { pluginRegistry: true },
    answers: {
      listPluginRegistry: async () => INDEX,
      getRegistryPlugin: async () => DETAIL,
    },
  });
}

describe("plugin directory", () => {
  it("keeps listings across a disconnect", async () => {
    const connection = await connectRegistryHost("directory-kept");
    const { result } = connection.render(() => usePluginDirectory("directory-kept"));
    await waitFor(() => expect(result.current.query.data).toEqual(INDEX));
    await connection.disconnect();
    expect(result.current.query.data).toEqual(INDEX);
  });
});

describe("plugin listings", () => {
  it("keep the open listing while its host is away", async () => {
    const connection = await connectRegistryHost("listing-kept");
    const { result } = connection.render(() => ({
      page: usePluginListing("listing-kept", LISTING.id),
      install: useFreshListings([{ serverId: "listing-kept", listingId: LISTING.id }]),
    }));
    await waitFor(() => expect(result.current.page.data).toBeDefined());
    await waitFor(() => expect(result.current.install[0]!.pending).toBe(false));

    await connection.disconnect();

    expect(result.current.page.data).toEqual(DETAIL);
    expect(result.current.install[0]).toMatchObject({ pending: false, listing: DETAIL });
  });
});
