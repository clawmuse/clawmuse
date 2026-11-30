import { describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import {
  createTimelinePrefetch,
  MAX_PREFETCH_AGENTS,
  PREFETCH_INITIAL_RETRY_MS,
  PREFETCH_SCHEDULE_DELAY_MS,
  RUNNING_PREFETCH_REFRESH_MS,
  selectTimelinePrefetchCandidates,
} from "./prefetch";

const BASE_MS = Date.parse("2026-11-26T09:15:00.000Z");

function makeAgent(id: string, overrides: Partial<Agent> = {}): Agent {
  const at = new Date(BASE_MS);
  return {
    serverId: "server-1",
    id,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: at,
    lastActivityAt: at,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: id,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    requiresAttention: false,
    archivedAt: null,
    background: false,
    ...overrides,
  };
}

describe("selectTimelinePrefetchCandidates", () => {
  it("orders running, attention, loaded idle, and recent closed chats while skipping ineligible rows", () => {
    const agents = new Map<string, Agent>([
      [
        "closed-old",
        makeAgent("closed-old", {
          status: "closed",
          updatedAt: new Date(BASE_MS - 4 * 24 * 60 * 60 * 1_000),
          lastActivityAt: new Date(BASE_MS - 4 * 24 * 60 * 60 * 1_000),
          lastUserMessageAt: null,
        }),
      ],
      [
        "closed-recent",
        makeAgent("closed-recent", {
          status: "closed",
          updatedAt: new Date(BASE_MS - 60_000),
          lastActivityAt: new Date(BASE_MS - 60_000),
        }),
      ],
      [
        "idle-loaded",
        makeAgent("idle-loaded", {
          status: "idle",
          updatedAt: new Date(BASE_MS - 120_000),
          lastActivityAt: new Date(BASE_MS - 120_000),
        }),
      ],
      [
        "unread-finished",
        makeAgent("unread-finished", {
          status: "closed",
          requiresAttention: true,
          updatedAt: new Date(BASE_MS - 180_000),
          lastActivityAt: new Date(BASE_MS - 180_000),
        }),
      ],
      [
        "running-now",
        makeAgent("running-now", {
          status: "running",
          turn: {
            phase: "open",
            turnId: "t1",
            startedAt: new Date(BASE_MS - 10_000),
            cancellationRequestId: null,
          },
        }),
      ],
      ["archived", makeAgent("archived", { archivedAt: new Date(BASE_MS) })],
      ["background", makeAgent("background", { background: true, status: "running" })],
      ["subagent", makeAgent("subagent", { parentAgentId: "running-now", status: "running" })],
    ]);

    const selected = selectTimelinePrefetchCandidates({ agents, nowMs: BASE_MS });

    expect(selected.map((agent) => agent.id)).toEqual([
      "running-now",
      "unread-finished",
      "idle-loaded",
      "closed-recent",
    ]);
    expect(selected.length).toBeLessThanOrEqual(MAX_PREFETCH_AGENTS);
  });
});

describe("createTimelinePrefetch", () => {
  it("prefetches undemanded chats after visible catch-up settles and skips unchanged repeats", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = BASE_MS;
      let visibleBusy = true;
      const demanded = new Set<string>(["visible-chat"]);
      const prepared: string[] = [];
      const prefetched: string[] = [];
      const agents = new Map<string, Agent>([
        ["visible-chat", makeAgent("visible-chat", { status: "running" })],
        [
          "attention-chat",
          makeAgent("attention-chat", { status: "closed", requiresAttention: true }),
        ],
        ["closed-cached", makeAgent("closed-cached", { status: "closed" })],
      ]);

      const controller = createTimelinePrefetch({
        now: () => nowMs,
        readAgents: () => ({ hasHydrated: true, agents }),
        isAgentDemanded: (agentId) => demanded.has(agentId),
        hasPendingVisibleCatchUp: () => visibleBusy,
        prepare: async (agentId) => {
          prepared.push(agentId);
        },
        isClosedAgentCacheCurrent: (agent) => agent.id === "closed-cached",
        prefetch: async (agentId) => {
          prefetched.push(agentId);
        },
      });

      controller.setConnected(true);
      controller.notifyDirectoryChanged();
      await vi.advanceTimersByTimeAsync(PREFETCH_SCHEDULE_DELAY_MS * 2);

      // Paused while the visible chat is still catching up.
      expect(prepared).toEqual([]);
      expect(prefetched).toEqual([]);

      visibleBusy = false;
      controller.notifySyncChanged();
      await vi.advanceTimersByTimeAsync(PREFETCH_SCHEDULE_DELAY_MS);

      // Attention chat is fetched; closed chat with a current SQLite cache only warms RAM via prepare().
      expect(prepared).toEqual(["attention-chat", "closed-cached"]);
      expect(prefetched).toEqual(["attention-chat"]);

      // Unchanged directory updates do not refetch.
      controller.notifyDirectoryChanged();
      await vi.advanceTimersByTimeAsync(PREFETCH_SCHEDULE_DELAY_MS * 2);
      expect(prefetched).toEqual(["attention-chat"]);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes a running chat periodically and immediately once its turn finishes", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = BASE_MS;
      const prefetched: string[] = [];
      const agents = new Map<string, Agent>([
        [
          "runner",
          makeAgent("runner", {
            status: "running",
            turn: {
              phase: "open",
              turnId: "turn-1",
              startedAt: new Date(BASE_MS),
              cancellationRequestId: null,
            },
          }),
        ],
      ]);

      const controller = createTimelinePrefetch({
        now: () => nowMs,
        readAgents: () => ({ hasHydrated: true, agents }),
        isAgentDemanded: () => false,
        hasPendingVisibleCatchUp: () => false,
        prepare: async () => undefined,
        isClosedAgentCacheCurrent: () => false,
        prefetch: async (agentId) => {
          prefetched.push(agentId);
        },
      });

      controller.setConnected(true);
      controller.notifyDirectoryChanged();
      await vi.advanceTimersByTimeAsync(PREFETCH_SCHEDULE_DELAY_MS);
      expect(prefetched).toEqual(["runner"]);

      // Refreshes again once RUNNING_PREFETCH_REFRESH_MS elapses while still running.
      nowMs += RUNNING_PREFETCH_REFRESH_MS;
      await vi.advanceTimersByTimeAsync(RUNNING_PREFETCH_REFRESH_MS);
      expect(prefetched).toEqual(["runner", "runner"]);

      // Immediately fetches final messages when the turn settles to idle.
      nowMs += 1_000;
      agents.set(
        "runner",
        makeAgent("runner", {
          status: "idle",
          turn: { phase: "idle", cancellationRequestId: null },
          updatedAt: new Date(nowMs),
          lastActivityAt: new Date(nowMs),
          requiresAttention: true,
        }),
      );
      controller.notifyDirectoryChanged();
      await vi.advanceTimersByTimeAsync(PREFETCH_SCHEDULE_DELAY_MS);
      expect(prefetched).toEqual(["runner", "runner", "runner"]);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs off on failure and retries after the delay", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = BASE_MS;
      let shouldFail = true;
      let attempts = 0;
      const agents = new Map<string, Agent>([["flaky", makeAgent("flaky", { status: "idle" })]]);

      const controller = createTimelinePrefetch({
        now: () => nowMs,
        readAgents: () => ({ hasHydrated: true, agents }),
        isAgentDemanded: () => false,
        hasPendingVisibleCatchUp: () => false,
        prepare: async () => undefined,
        isClosedAgentCacheCurrent: () => false,
        prefetch: async () => {
          attempts += 1;
          if (shouldFail) throw new Error("transient failure");
        },
      });

      controller.setConnected(true);
      controller.notifyDirectoryChanged();
      await vi.advanceTimersByTimeAsync(PREFETCH_SCHEDULE_DELAY_MS);
      expect(attempts).toBe(1);

      shouldFail = false;
      nowMs += PREFETCH_INITIAL_RETRY_MS - 100;
      await vi.advanceTimersByTimeAsync(PREFETCH_INITIAL_RETRY_MS - 100);
      expect(attempts).toBe(1);

      nowMs += 100;
      await vi.advanceTimersByTimeAsync(100);
      expect(attempts).toBe(2);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
