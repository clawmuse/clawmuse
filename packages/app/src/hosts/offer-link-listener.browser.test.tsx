/* Test controls deliberately bind callbacks to each simulated link event. */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OfferLinkListener } from "./offer-link-listener";

const links = vi.hoisted(() => ({
  openCallback: null as ((url: string) => void) | null,
  unsubscribe: vi.fn(),
  openAddHost: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("@/hosts/opened-links", () => ({
  onLinkOpened: (callback: (url: string) => void) => {
    links.openCallback = callback;
    return links.unsubscribe;
  },
}));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const router = { ...actual.useRouter(), replace: links.replace };
  return { ...actual, useRouter: () => router };
});

vi.mock("@/hosts/add-host", () => ({
  useOpenAddHost: () => links.openAddHost,
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.clearAllMocks();
  links.openCallback = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = () => act(() => root.render(<OfferLinkListener />));

it("routes an opened invitation link into AddHost and navigates to open-project when added", () => {
  render();
  expect(links.openCallback).not.toBeNull();

  const url = "https://app.clawmuse.com/#offer=invitation";
  act(() => links.openCallback?.(url));

  expect(links.openAddHost).toHaveBeenCalledOnce();
  const options = links.openAddHost.mock.calls[0][0];
  expect(options.openedLink).toBe(url);

  options.onAdded("srv_invited");
  expect(links.replace).toHaveBeenCalledWith("/new?serverId=srv_invited");
});

it("ignores non-connection links", () => {
  render();
  act(() => links.openCallback?.("https://app.clawmuse.com/settings"));
  expect(links.openAddHost).not.toHaveBeenCalled();
});
