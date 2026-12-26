/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n as testI18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { setNetworkStatus } from "@/runtime/network-status/model";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import type { HostProfile } from "@/types/host-connection";
import { SidebarProjectEmptyState } from "./empty-states";

const accountState = vi.hoisted(() => ({ account: { id: "alice" } as { id: string } | null }));
vi.mock("@/clawmuse/account-provider", () => ({
  useClawMuseAccount: () => ({ state: accountState }),
  useOptionalClawMuseAccountModel: () => ({ state: accountState }),
}));

function makeHost(serverId: string, label: string, endpoint?: string): HostProfile {
  const now = "2026-11-21T00:00:00.000Z";
  const connectionId = endpoint ? `direct:${endpoint}` : null;
  return {
    serverId,
    label,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections:
      endpoint && connectionId ? [{ id: connectionId, type: "directTcp", endpoint }] : [],
    preferredConnectionId: connectionId,
    createdAt: now,
    updatedAt: now,
  };
}

function setHostProfiles(hosts: HostProfile[]): void {
  (
    getHostRuntimeStore() as unknown as {
      setHostsAndSync: (hosts: HostProfile[]) => void;
    }
  ).setHostsAndSync(hosts);
}

describe("sidebar offline and unreachable states", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let queryClient: QueryClient | null = null;

  const renderElement = (element: React.ReactElement) => {
    act(() => {
      root?.render(<QueryClientProvider client={queryClient!}>{element}</QueryClientProvider>);
    });
  };

  beforeEach(async () => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    accountState.account = { id: "alice" };
    await testI18n.changeLanguage("en");
    useSidebarViewStore.getState().clearHostFilters();
    setNetworkStatus({ online: true, type: "wifi" });
    setHostProfiles([]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient();
  });

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    queryClient?.clear();
    container?.remove();
    useSidebarViewStore.getState().clearHostFilters();
    setNetworkStatus({ online: true, type: "unknown" });
    setHostProfiles([]);
    await testI18n.changeLanguage("en");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows a clear offline empty state with retry when the device has no network", () => {
    setNetworkStatus({ online: false, type: "none" });
    const onRefresh = vi.fn();
    const runtime = getHostRuntimeStore();
    const ensureSpy = vi.spyOn(runtime, "ensureConnectedAll").mockImplementation(() => {});
    const probeSpy = vi.spyOn(runtime, "runProbeCycleNow").mockResolvedValue();

    renderElement(<SidebarProjectEmptyState onRefresh={onRefresh} />);

    const card = container?.querySelector('[data-testid="sidebar-network-offline-empty-state"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("No internet connection");

    const retry = container?.querySelector('[data-testid="sidebar-network-offline-retry"]');
    expect(retry).not.toBeNull();
    act(() => {
      fireEvent.click(retry!);
    });

    expect(ensureSpy).toHaveBeenCalledWith({ verify: true });
    expect(probeSpy).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("keeps saved host diagnostics out of the signed-out sidebar", () => {
    accountState.account = null;
    setHostProfiles([makeHost("srv-cloud", "Internal cloud")]);
    renderElement(<SidebarProjectEmptyState />);
    expect(container?.textContent).not.toContain("Internal cloud");
    expect(container?.querySelector('[data-testid="sidebar-host-away-empty-state"]')).toBeNull();
  });

  it("shows an unreachable host empty state even without a host filter when every host is offline", () => {
    setHostProfiles([makeHost("srv-offline", "Work Mac")]);

    renderElement(<SidebarProjectEmptyState />);

    const card = container?.querySelector('[data-testid="sidebar-host-away-empty-state"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Work Mac");
    expect(container?.querySelector('[data-testid="sidebar-host-away-retry"]')).not.toBeNull();
  });

  it("shows the host name, address, and refusal in the unreachable host empty state", async () => {
    await testI18n.changeLanguage("zh-CN");
    const host = makeHost("srv-office", "Office Mac", "127.0.0.1:6769");
    setHostProfiles([host]);

    const runtime = getHostRuntimeStore();
    const getSnapshot = runtime.getSnapshot.bind(runtime);
    let status: "error" | "online" = "error";
    vi.spyOn(runtime, "getSnapshot").mockImplementation((serverId) => {
      const snapshot = getSnapshot(serverId);
      if (!snapshot || serverId !== host.serverId) return snapshot;
      return {
        ...snapshot,
        connectionStatus: status,
        lastError: status === "error" ? "connect ECONNREFUSED 127.0.0.1:6769" : null,
      };
    });

    renderElement(<SidebarProjectEmptyState />);
    const node = container?.querySelector('[data-testid="sidebar-host-away-empty-state"]');
    expect(node?.textContent).toContain("Office Mac");
    expect(node?.textContent).toContain("127.0.0.1:6769");
    expect(node?.textContent).toContain("连接被拒绝");
    expect(node?.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6769");

    status = "online";
    renderElement(<SidebarProjectEmptyState />);
    expect(container?.querySelector('[data-testid="sidebar-project-empty-state"]')).not.toBeNull();
  });
});
