/** @vitest-environment jsdom */
import React, { act, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import {
  formatChineseTokenHint,
  formatHistoryModelTokens,
  formatHistoryTokenUnit,
} from "./history-card";
import { useAgentUsageStrip, useHostsUsage, useReportRefresh } from "./queries";
import type { UsageReportEntry } from "./types";

const { listUsageReports, feed } = vi.hoisted(() => ({
  listUsageReports: vi.fn(),
  feed: { subscribe: vi.fn(), release: vi.fn(async () => {}) },
}));
vi.mock("@react-native-async-storage/async-storage", () => {
  const values = new Map<string, string>();
  return {
    default: {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => values.set(key, value),
      removeItem: async (key: string) => values.delete(key),
    },
  };
});
// Only host transport/settings are adapters; React and Query cache/observers run unchanged.
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: (ids: string[]) => new Map(ids.map((id) => [id, "online"])),
  useHostRuntimeStore: () => ({
    getClient: () => ({ listUsageReports }),
    getSnapshot: () => ({ connectionStatus: "online" }),
  }),
  useHostRuntimeClient: () => ({ observeEvents: () => feed }),
  getHostRuntimeStore: () => ({ getClient: () => ({ listUsageReports }) }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        host: {
          agents: new Map(),
          serverInfo: { features: { usageSources: true, usageReportUpdates: true } },
        },
      },
    }),
}));
vi.mock("./setting", () => ({
  useUsageSettings: () => [true],
  useUsageSetting: () => ({ enabled: true }),
}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("React", React);

it("bypasses the daemon cache at five-hour reset without looping on a stale response", async () => {
  vi.useFakeTimers();
  const queries = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const resetsAt = new Date(Date.now() + 10_000).toISOString();
  const report = {
    id: "claude:default",
    sourceId: "claude",
    sourceLabel: "Claude",
    account: {},
    fetchedAt: new Date().toISOString(),
    report: {
      status: "available",
      windows: [{ id: "five_hour", label: "Session", usedPct: 36, resetsAt }],
    },
  };
  listUsageReports.mockReset().mockResolvedValue({ reports: [report] });
  function Strip() {
    useAgentUsageStrip("host", "agent");
    return null;
  }
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Strip />
        </QueryClientProvider>,
      ),
    );
    await advance(1);
    await advance(9_998);
    expect(listUsageReports.mock.calls.map(([request]) => request.forceRefresh)).toEqual([false]);
    await advance(1);
    await advance(5_000);
    expect(listUsageReports.mock.calls.map(([request]) => request.forceRefresh)).toEqual([
      false,
      true,
    ]);
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    vi.useRealTimers();
  }
});

it("updates a standalone strip from a quota push and manual refresh without background fetches", async () => {
  const queries = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  feed.subscribe.mockClear();
  const history = { days: [] };
  queries.setQueryData(["usage", "host", "dailyHistory"], history);
  const entry: UsageReportEntry = {
    id: "antigravity:default",
    sourceId: "antigravity",
    sourceLabel: "Antigravity",
    account: {},
    refresh: "manual",
    fetchedAt: "2026-12-23T01:33:22Z",
    report: {
      status: "available",
      windows: [{ id: "gemini-weekly", label: "Gemini wk", usedPct: 65 }],
    },
  };
  const refreshed = {
    ...entry,
    fetchedAt: "2026-12-23T03:39:54Z",
    report: {
      status: "available",
      windows: [{ id: "gemini-weekly", label: "Gemini wk", usedPct: 0 }],
    },
  };
  listUsageReports
    .mockReset()
    .mockResolvedValueOnce({ reports: [entry] })
    .mockResolvedValueOnce({ reports: [refreshed] });
  function Strip() {
    const view = useAgentUsageStrip("host", "agent");
    const { refresh } = useReportRefresh("host", entry, "agent");
    const report = view.kind === "ready" ? view.reports[0]?.report : null;
    return (
      <button type="button" onClick={refresh}>
        {report?.status === "available" && report.windows[0]?.usedPct}
      </button>
    );
  }
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Strip />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(container.textContent).toBe("65");
    const listener = feed.subscribe.mock.calls.at(-1)?.[0];
    expect(listener).toBeDefined();
    await act(async () => {
      listener.update({
        type: "status",
        payload: {
          status: "usage_report_changed",
          report: {
            ...refreshed,
            fetchedAt: "2026-12-23T02:48:21Z",
            report: {
              status: "available",
              windows: [{ id: "gemini-weekly", label: "Gemini wk", usedPct: 100 }],
            },
          },
        },
      });
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(container.textContent).toBe("100");
    expect(queries.getQueryData(["usage", "host", "dailyHistory"])).toBe(history);
    expect(listUsageReports).toHaveBeenCalledTimes(1);
    await act(async () => container.querySelector("button")!.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(container.textContent).toBe("0");
    expect(listUsageReports.mock.calls.map(([request]) => request.forceRefresh)).toEqual([
      false,
      true,
    ]);
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    vi.useRealTimers();
  }
});

it("refreshes history with unchanged quota, clears unsupported history, and scopes hosts", async () => {
  vi.useFakeTimers();
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  const root = createRoot(container);
  const history = (tokens: number): UsageDailyHistory => ({
    days: ["2026-11-09"],
    daily: [{ money: [0, 0, 0], paid: 0, tokens: [0, tokens, 0] }],
  });
  let resolveRequest: (value: { reports: []; dailyUsage?: UsageDailyHistory }) => void = () => {};
  listUsageReports.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
  );
  function Reading({ serverId }: { serverId: string }) {
    const { views, refreshHost } = useHostsUsage([
      { serverId, label: serverId, isConnected: true, supportsUsage: true },
    ]);
    const refresh = useCallback(() => refreshHost(serverId), [refreshHost, serverId]);
    return (
      <button type="button" onClick={refresh}>
        {views[0]?.dailyUsage?.daily[0]?.tokens[1] ?? "unavailable"}
      </button>
    );
  }
  const render = async (serverId: string) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Reading serverId={serverId} />
        </QueryClientProvider>,
      ),
    );
  };
  const finish = async (dailyUsage?: UsageDailyHistory) => {
    await act(async () => {
      resolveRequest({ reports: [], dailyUsage });
      await vi.advanceTimersByTimeAsync(1);
    });
  };
  const refresh = async () => {
    await act(async () => container.querySelector("button")!.click());
  };
  try {
    await render("host-a");
    await finish(history(100));
    expect(container.textContent).toBe("100");
    await refresh();
    await finish(history(250));
    expect(container.textContent).toBe("250");
    await render("host-b");
    expect(container.textContent).toBe("unavailable");
    await finish(history(900));
    expect(container.textContent).toBe("900");
    await refresh();
    await finish();
    expect(container.textContent).toBe("unavailable");
    expect(queries.getQueryData(["usage", "host-a", "dailyHistory"])).toEqual(history(250));
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    vi.useRealTimers();
  }
});

it("restores each offline computer after restart and replaces its history on reconnect", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  const queries = new QueryClient();
  const history = (tokens: number) => ({
    days: ["2026-12-11"],
    daily: [{ money: [], paid: 0, tokens: [0, tokens, 0, 0] }],
  });
  listUsageReports.mockReset();
  function Reading({ online }: { online: boolean }) {
    const { views } = useHostsUsage([
      { serverId: "win", label: "Win", isConnected: online, supportsUsage: online },
      { serverId: "mac", label: "Mac", isConnected: false, supportsUsage: false },
    ]);
    return <>{views.map(({ dailyUsage }) => dailyUsage?.daily[0]?.tokens[1] ?? "-").join(",")}</>;
  }
  async function render(online: boolean) {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Reading online={online} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  }
  try {
    listUsageReports.mockResolvedValueOnce({ reports: [], dailyUsage: history(100) });
    await render(true);
    expect(container.textContent).toBe("100,-");
    await act(async () => root.render(null));
    queries.clear();
    await render(false);
    expect(container.textContent).toBe("100,-");
    expect(listUsageReports).toHaveBeenCalledTimes(1);
    listUsageReports.mockResolvedValueOnce({ reports: [], dailyUsage: history(125) });
    await render(true);
    expect(container.textContent).toBe("125,-");
    await render(false);
    expect(container.textContent).toBe("125,-");
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    vi.useRealTimers();
  }
});

it("formats Chinese token hints in 万 and 亿 for zh locale", () => {
  expect(formatChineseTokenHint(9500)).toBeNull();
  expect(formatChineseTokenHint(8_194_961)).toBe("819万");
  expect(formatChineseTokenHint(32_590_243)).toBe("3259万");
  expect(formatChineseTokenHint(977_707_294)).toBe("9.8亿");
  expect(formatChineseTokenHint(1_575_224_227)).toBe("15.8亿");

  expect(formatHistoryTokenUnit(8_194_961, "总 token", true)).toBe("总 token（819万）");
  expect(formatHistoryTokenUnit(977_707_294, "总 token", true)).toBe("总 token（9.8亿）");
  expect(formatHistoryTokenUnit(977_707_294, "tokens", false)).toBe("tokens");

  expect(formatHistoryModelTokens(296_000_000, true)).toBe("296M（3亿）");
  expect(formatHistoryModelTokens(296_000_000, false)).toBe("296M");
});
