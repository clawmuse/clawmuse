import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { WelcomeScreen } from "./welcome-screen";

const runtime = vi.hoisted(() => ({
  hosts: [] as Array<{
    serverId: string;
    label: string;
    preferredConnectionId: string | null;
    connections: Array<{ id: string; type: "directTcp"; endpoint: string }>;
  }>,
  snapshots: new Map<
    string,
    {
      connectionStatus: string;
      lastError: string | null;
      lastOnlineAt?: string | null;
      activeConnectionId: string | null;
      activeConnection: { type: "directTcp"; endpoint: string; display: string } | null;
      client: { lastError: string | null } | null;
    }
  >(),
  reconnectHost: vi.fn(async () => undefined),
  runProbeCycleNow: vi.fn(async () => undefined),
}));

const session = vi.hoisted(() => ({ signedIn: true }));
vi.mock("@/clawmuse/account-provider", () => ({
  useClawMuseAccount: () => ({
    state: { initialized: true, account: session.signedIn ? { id: "alice" } : null },
  }),
}));

const router = vi.hoisted(() => ({ replace: vi.fn() }));
const mockAccountPanelStyle = vi.hoisted(() => ({ height: 420 }));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    useRouter: () => ({ ...actual.useRouter(), ...router }),
  };
});

vi.mock("@/clawmuse/account-panel", () => ({
  ClawMuseAccountPanel: () => <div data-testid="clawmuse-account" style={mockAccountPanelStyle} />,
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    subscribeAll: () => () => undefined,
    getSnapshot: (serverId: string) => runtime.snapshots.get(serverId) ?? null,
    reconnectHost: runtime.reconnectHost,
    runProbeCycleNow: runtime.runProbeCycleNow,
  }),
  isHostRuntimeConnected: (snapshot: { connectionStatus?: string } | null) =>
    snapshot?.connectionStatus === "online",
  useEarliestOnlineHostServerId: () =>
    runtime.hosts.find(
      (host) => runtime.snapshots.get(host.serverId)?.connectionStatus === "online",
    )?.serverId ?? null,
  useHosts: () => runtime.hosts,
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("zh-CN");
  session.signedIn = true;
  runtime.hosts = [
    {
      serverId: "srv_office",
      label: "Office Mac",
      preferredConnectionId: "direct:127.0.0.1:6769",
      connections: [{ id: "direct:127.0.0.1:6769", type: "directTcp", endpoint: "127.0.0.1:6769" }],
    },
  ];
  runtime.snapshots = new Map([
    [
      "srv_office",
      {
        connectionStatus: "connecting",
        lastError: null,
        lastOnlineAt: null,
        activeConnectionId: "direct:127.0.0.1:6769",
        activeConnection: {
          type: "directTcp",
          endpoint: "127.0.0.1:6769",
          display: "127.0.0.1:6769",
        },
        client: { lastError: "connect ECONNREFUSED 127.0.0.1:6769" },
      },
    ],
  ]);
  runtime.reconnectHost.mockClear();
  runtime.runProbeCycleNow.mockClear();
  router.replace.mockClear();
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

it("shows the sign-in form without saved host failures for a guest", () => {
  session.signedIn = false;
  act(() => root.render(<WelcomeScreen />));
  expect(element("clawmuse-account")).toBeDefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("Office Mac");
});

it("shows the saved host, address, refusal, and retry without leaving the account form", () => {
  act(() => root.render(<WelcomeScreen />));
  const failure = element("welcome-host-failure-srv_office");
  expect(failure.textContent).toContain("无法连接 Office Mac");
  expect(failure.textContent).toContain("127.0.0.1:6769");
  expect(failure.textContent).toContain("连接被拒绝");
  expect(failure.textContent).toContain("connect ECONNREFUSED 127.0.0.1:6769");
  expect(failure.getAttribute("role")).toBe("alert");
  expect(element("clawmuse-account")).toBeDefined();
  expect(router.replace).not.toHaveBeenCalled();
  act(() => element("saved-host-retry-srv_office").click());
  expect(runtime.reconnectHost).toHaveBeenCalledWith("srv_office");
  expect(runtime.runProbeCycleNow).toHaveBeenCalledWith("srv_office");
});

it("enters the workspace once the saved host is online", () => {
  runtime.snapshots.set("srv_office", {
    connectionStatus: "online",
    lastError: null,
    lastOnlineAt: "2026-11-30T00:00:00.000Z",
    activeConnectionId: "direct:127.0.0.1:6769",
    activeConnection: {
      type: "directTcp",
      endpoint: "127.0.0.1:6769",
      display: "127.0.0.1:6769",
    },
    client: { lastError: null },
  });
  act(() => root.render(<WelcomeScreen />));
  expect(container.querySelector('[data-testid="welcome-host-failure-srv_office"]')).toBeNull();
  expect(router.replace).toHaveBeenCalledWith("/new");
});

it("aligns overflowed content to the top on short screens so the failure notice stays reachable", async () => {
  container.style.width = "320px";
  container.style.height = "460px";
  container.style.display = "flex";
  act(() => root.render(<WelcomeScreen />));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  const scroll = element("welcome-screen");
  const failure = element("welcome-host-failure-srv_office");
  const account = element("clawmuse-account");
  expect(failure.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    scroll.getBoundingClientRect().top,
  );
  expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
  expect(account).toBeDefined();
});
