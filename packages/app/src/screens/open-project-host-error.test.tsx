/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import { SavedHostRecoveryNotice } from "@/components/saved-host-connection-notice";

function makeHost(): HostProfile {
  const now = "2026-11-30T00:00:00.000Z";
  return {
    serverId: "srv_office",
    label: "Office Mac",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    preferredConnectionId: "direct:127.0.0.1:6769",
    connections: [{ id: "direct:127.0.0.1:6769", type: "directTcp", endpoint: "127.0.0.1:6769" }],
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

describe("SavedHostRecoveryNotice", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(async () => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.changeLanguage("zh-CN");
    setHostProfiles([]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      act(() => root?.unmount());
    }
    container?.remove();
    setHostProfiles([]);
    await i18n.changeLanguage("en");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps host name, address, refusal, retry, and manage actions visible across connecting and clears when online", () => {
    const host = makeHost();
    setHostProfiles([host]);

    const runtime = getHostRuntimeStore();
    const getSnapshot = runtime.getSnapshot.bind(runtime);
    const reconnectSpy = vi.spyOn(runtime, "reconnectHost").mockResolvedValue();
    const probeSpy = vi.spyOn(runtime, "runProbeCycleNow").mockResolvedValue();
    const onManageHost = vi.fn();
    let status: "error" | "connecting" | "online" = "error";
    vi.spyOn(runtime, "getSnapshot").mockImplementation((serverId) => {
      const snapshot = getSnapshot(serverId);
      if (!snapshot || serverId !== host.serverId) return snapshot;
      return {
        ...snapshot,
        connectionStatus: status,
        lastError: status === "error" ? "connect ECONNREFUSED 127.0.0.1:6769" : null,
        client: {
          ...snapshot.client,
          lastError: status === "online" ? null : "connect ECONNREFUSED 127.0.0.1:6769",
        } as typeof snapshot.client,
      };
    });

    const renderNotice = () => {
      act(() => root?.render(<SavedHostRecoveryNotice host={host} onManageHost={onManageHost} />));
    };

    renderNotice();
    let recovery = container?.querySelector('[data-testid="host-recovery-srv_office"]');
    expect(recovery?.textContent).toContain("无法连接 Office Mac");
    expect(recovery?.textContent).toContain("127.0.0.1:6769");
    expect(recovery?.textContent).toContain("连接被拒绝");
    expect(recovery?.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6769");

    status = "connecting";
    renderNotice();
    recovery = container?.querySelector('[data-testid="host-recovery-srv_office"]');
    expect(recovery?.textContent).toContain("无法连接 Office Mac");
    expect(recovery?.textContent).toContain("127.0.0.1:6769");
    expect(recovery?.textContent).toContain("连接被拒绝");
    expect(recovery?.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6769");

    const retry = container?.querySelector('[data-testid="retry-host-srv_office"]');
    const manage = container?.querySelector('[data-testid="manage-host-srv_office"]');
    expect(retry).not.toBeNull();
    expect(manage).not.toBeNull();
    act(() => {
      fireEvent.click(retry!);
      fireEvent.click(manage!);
    });
    expect(reconnectSpy).toHaveBeenCalledWith("srv_office");
    expect(probeSpy).toHaveBeenCalledWith("srv_office");
    expect(onManageHost).toHaveBeenCalledWith("srv_office");

    status = "online";
    renderNotice();
    expect(container?.querySelector('[data-testid="host-recovery-srv_office"]')).toBeNull();
  });
});
