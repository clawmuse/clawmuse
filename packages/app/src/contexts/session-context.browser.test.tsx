import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/contexts/toast-context";
import { useSessionStore } from "@/stores/session-store";
import {
  createTimelineReplica,
  createViewedTimelineOwner,
  type ViewedTimelineOwnerPorts,
} from "@/timeline/viewed-timeline-sync";

const runtimeState = {
  connected: true,
};

const { mockCreateViewedTimelineOwner } = vi.hoisted(() => ({
  mockCreateViewedTimelineOwner: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  isHostRuntimeConnected: () => runtimeState.connected,
  useHostRuntimeClient: () => null,
  useHostRuntimeConnectionStatus: () => (runtimeState.connected ? "online" : "offline"),
  useHostRuntimeConnectionStatuses: (serverIds: readonly string[]) =>
    new Map(serverIds.map((serverId) => [serverId, runtimeState.connected ? "online" : "offline"])),
  useHostRuntimeIsConnected: () => runtimeState.connected,
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeStore: () => ({
    createViewedTimelineOwner: mockCreateViewedTimelineOwner,
    fetchAgentTimeline: vi.fn(),
    prepareAgentTimeline: vi.fn(async () => undefined),
  }),
  useHosts: () => [],
  getHostRuntimeStore: () => ({
    createViewedTimelineOwner: mockCreateViewedTimelineOwner,
    fetchAgentTimeline: vi.fn(),
    prepareAgentTimeline: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/push-notifications", () => ({
  startPushNotifications: () => () => undefined,
}));

vi.mock("@/subagents/provider-store", () => ({
  providerSubagentKey: (serverId: string, parentAgentId: string, subagentId: string) =>
    `${serverId}:${parentAgentId}:${subagentId}`,
  providerSubagentLifecycleStatus: () => "idle",
  refreshProviderSubagents: vi.fn(async () => undefined),
  resyncProviderSubagents: vi.fn(async () => undefined),
  observeProviderSubagentTimeline: () => () => undefined,
  useProviderSubagentStore: {
    getState: () => ({
      applyUpdate: vi.fn(),
    }),
  },
}));

import { SessionProvider } from "./session-context";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface FakeDaemonClient {
  client: DaemonClient;
  isConnected: boolean;
  observeTimelineCalls: Array<{
    agentIds: string[];
    cursors?: Record<string, { epoch: string; seq: number }>;
  }>;
  heartbeatCount: number;
}

function createFakeDaemonClient(): FakeDaemonClient {
  const state: FakeDaemonClient = {
    client: null as unknown as DaemonClient,
    isConnected: true,
    observeTimelineCalls: [],
    heartbeatCount: 0,
  };

  const client = {
    get isConnected() {
      return state.isConnected;
    },
    getConnectionState: () => ({
      status: state.isConnected ? "connected" : "disconnected",
    }),
    getLastServerInfoMessage: () => ({
      features: { timelineFreshnessCheck: true },
    }),
    subscribeConnectionStatus: (listener: (status: { status: string }) => void) => {
      listener({ status: state.isConnected ? "connected" : "disconnected" });
      return () => undefined;
    },
    sendHeartbeat: () => {
      state.heartbeatCount += 1;
    },
    observeTimeline: (
      agentIds: string[],
      options?: { cursors?: Record<string, { epoch: string; seq: number }> },
    ) => {
      state.observeTimelineCalls.push({ agentIds: [...agentIds], cursors: options?.cursors });
      const timelines: Record<string, "current"> = {};
      for (const agentId of agentIds) {
        timelines[agentId] = "current";
      }
      return {
        ready: Promise.resolve({ timelines }),
        subscribe: () => () => undefined,
        release: async () => undefined,
      };
    },
    observeEvents: () => ({
      ready: Promise.resolve(),
      subscribe: () => () => undefined,
      release: async () => undefined,
    }),
    on: () => () => undefined,
  };

  state.client = client as unknown as DaemonClient;
  return state;
}

function VisibleAgentBinder({ serverId, agentId }: { serverId: string; agentId: string }) {
  const viewedTimelineSync = useSessionStore(
    (state) => state.sessions[serverId]?.viewedTimelineSync ?? null,
  );
  useEffect(() => {
    if (!viewedTimelineSync) return;
    viewedTimelineSync.replaceVisibleAgentIds("workspace-1", [agentId]);
    return () => viewedTimelineSync.replaceVisibleAgentIds("workspace-1", []);
  }, [agentId, viewedTimelineSync]);
  return null;
}

describe("SessionProvider make-before-break client switch", () => {
  const serverId = "srv-local";
  const agentId = "agent-1";
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    runtimeState.connected = true;
    queryClient = new QueryClient();
    useSessionStore.getState().clearSession(serverId);
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().applyAgentTimelineResponseState(serverId, agentId, {
      items: [],
      head: [],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 5 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    const replica = createTimelineReplica({
      serverId,
      storage: {
        readTimeline: async () => undefined,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });
    mockCreateViewedTimelineOwner.mockImplementation(
      (targetServerId: string, ports: ViewedTimelineOwnerPorts) =>
        createViewedTimelineOwner({
          serverId: targetServerId,
          replica,
          replaceDemandedAgentIds: () => undefined,
          applyTurnLiveness: () => undefined,
          ports,
        }),
    );

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    queryClient.clear();
    useSessionStore.getState().clearSession(serverId);
    vi.clearAllMocks();
  });

  it("keeps timeline sync connected and routes heartbeats to the new client when client swaps while online", async () => {
    const relayClient = createFakeDaemonClient();
    const directClient = createFakeDaemonClient();

    let resolveDirectObserve: (() => void) | null = null;
    const originalDirectObserve = directClient.client.observeTimeline;
    directClient.client.observeTimeline = ((agentIds, options) => {
      const inner = originalDirectObserve(agentIds, options);
      return {
        ...inner,
        ready: new Promise((resolve) => {
          resolveDirectObserve = () => {
            void inner.ready.then(resolve);
          };
        }),
      };
    }) as DaemonClient["observeTimeline"];

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <SessionProvider serverId={serverId} client={relayClient.client}>
              <VisibleAgentBinder serverId={serverId} agentId={agentId} />
            </SessionProvider>
          </ToastProvider>
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const firstSync = useSessionStore.getState().sessions[serverId]?.viewedTimelineSync;
    expect(firstSync).not.toBeNull();
    expect(relayClient.observeTimelineCalls).toHaveLength(1);
    expect(firstSync?.getAgentTimelineStatus(agentId)).toBe("ready");
    expect(relayClient.heartbeatCount).toBeGreaterThanOrEqual(1);

    // Simulate switchToConnectionMakeBeforeBreak: old client is disposed and replaced
    // while host runtime connectionStatus stays continuously online (isConnected === true).
    relayClient.isConnected = false;
    const relayHeartbeatsBeforeSwitch = relayClient.heartbeatCount;

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <SessionProvider serverId={serverId} client={directClient.client}>
              <VisibleAgentBinder serverId={serverId} agentId={agentId} />
            </SessionProvider>
          </ToastProvider>
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const secondSync = useSessionStore.getState().sessions[serverId]?.viewedTimelineSync;
    expect(secondSync).not.toBeNull();
    expect(secondSync).not.toBe(firstSync);
    expect(secondSync?.getAgentTimelineStatus(agentId)).not.toBe("reattaching");
    expect(directClient.observeTimelineCalls).toEqual([
      {
        agentIds: [agentId],
        cursors: { [agentId]: { epoch: "epoch-1", seq: 5 } },
      },
    ]);

    await act(async () => {
      resolveDirectObserve?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(secondSync?.getAgentTimelineStatus(agentId)).toBe("ready");
    expect(directClient.heartbeatCount).toBeGreaterThanOrEqual(1);
    expect(relayClient.heartbeatCount).toBe(relayHeartbeatsBeforeSwitch);
  });
});
