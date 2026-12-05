import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  renderWorkspaceReconnectNotice,
  renderWorkspaceRouteGate,
} from "./workspace-route-state-views";

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("zh-CN");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  await i18n.changeLanguage("en");
  vi.unstubAllGlobals();
});

function element(id: string): HTMLElement {
  const result = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!result) throw new Error(`Missing control: ${id}`);
  return result;
}

describe("workspace route host failure surfaces", () => {
  it("renders host name, address, refusal, and actions in workspace reconnecting and unreachable views", () => {
    const onRetryHost = vi.fn();
    const onManageHost = vi.fn();
    const actions = {
      onRetryHost,
      onManageHost,
      onDismissMissingWorkspace: vi.fn(),
      onRecoverWorkspace: vi.fn(),
      onRetryRecoveryInspection: vi.fn(),
    };

    const reconnectingState = {
      kind: "reconnecting" as const,
      hostName: "Office Mac",
      hostAddress: "127.0.0.1:6769",
      connectionStatus: "connecting" as const,
      lastError: "connect ECONNREFUSED 127.0.0.1:6769",
      hasHydratedWorkspaces: false,
    };

    act(() =>
      root.render(
        <>
          {renderWorkspaceRouteGate({ serverId: "host-test", state: reconnectingState, actions })}
          {renderWorkspaceReconnectNotice({
            state: reconnectingState,
            onRetryHost,
            onManageHost,
          })}
        </>,
      ),
    );

    const notice = element("workspace-reconnect-failure");
    expect(notice.textContent).toContain("无法连接 Office Mac");
    expect(notice.textContent).toContain("127.0.0.1:6769");
    expect(notice.textContent).toContain("连接被拒绝");
    expect(notice.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6769");

    act(() => element("workspace-reconnect-retry").click());
    act(() => element("workspace-reconnect-manage-host").click());
    expect(onRetryHost).toHaveBeenCalledTimes(1);
    expect(onManageHost).toHaveBeenCalledTimes(1);

    act(() =>
      root.render(
        <>
          {renderWorkspaceReconnectNotice({
            state: { ...reconnectingState, hasHydratedWorkspaces: true },
            onRetryHost,
            onManageHost,
          })}
        </>,
      ),
    );
    expect(container.querySelector('[data-testid="workspace-reconnect-failure"]')).toBeNull();

    act(() =>
      root.render(
        <>
          {renderWorkspaceRouteGate({
            serverId: "host-test",
            state: {
              kind: "unreachable",
              hostName: "Office Mac",
              hostAddress: "127.0.0.1:6769",
              connectionStatus: "connecting",
              lastError: "connect ECONNREFUSED 127.0.0.1:6769",
            },
            actions,
          })}
        </>,
      ),
    );

    const unreachable = element("workspace-unreachable");
    expect(unreachable.textContent).toContain("Office Mac");
    expect(unreachable.textContent).toContain("127.0.0.1:6769");
    expect(unreachable.textContent).toContain("连接被拒绝");
    expect(unreachable.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6769");
    expect(element("workspace-unreachable-retry")).toBeDefined();

    act(() =>
      root.render(
        <>
          {renderWorkspaceReconnectNotice({
            state: { kind: "ready" },
            onRetryHost,
            onManageHost,
          })}
        </>,
      ),
    );
    expect(container.querySelector('[data-testid="workspace-reconnect-failure"]')).toBeNull();
  });
});
