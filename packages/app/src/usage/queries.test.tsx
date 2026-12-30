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
import {
  useAgentUsageStrip,
  useAutoRefreshManualUsageOnOpen,
  useHostsUsage,
  useReportRefresh,
} from "./queries";
import { forgetHostUsage, recordQuota } from "./saved-accounts";
import type { UsageReportEntry } from "./types";

it("persists distinct observations and starts a new series after a quota reset", () => {
  const at = Date.parse("2026-11-11T08:00:00Z");
  const make = (offset: number, usedPct: number, reset = 5): UsageReportEntry => ({
    sourceId: "codex",
    id: "a",
    account: {},
    sourceLabel: "Codex",
    fetchedAt: new Date(at + offset * 60_000).toISOString(),
    report: {
      status: "available",
      windows: [
        { id: "w", label: "5h", usedPct, resetsAt: new Date(at + reset * 3600_000).toISOString() },
      ],
    },
  });
  const entry = make(0, 10);
  const first = { ...entry, quotaHistory: recordQuota(entry) };
  expect(recordQuota(entry, first)).toHaveLength(1);
  const second = { ...entry, quotaHistory: recordQuota(make(10, 15), first) };
  expect(second.quotaHistory).toHaveLength(2);
  expect(recordQuota(make(20, 2, 6), second).map((row) => row.used)).toEqual([2]);
});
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

it("reopens fresh host quotas without a request and shows cached rows during a later read", async () => {
  vi.useFakeTimers();
  const queries = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = { serverId: "host", label: "Host", isConnected: true, supportsUsage: true };
  const entry: UsageReportEntry = {
    id: "antigravity:work",
    sourceId: "antigravity",
    sourceLabel: "Antigravity",
    account: { label: "work@example.com" },
    fetchedAt: new Date().toISOString(),
    report: {
      status: "available",
      windows: [{ id: "gemini-weekly", label: "Gemini", usedPct: 25 }],
    },
    refresh: "manual",
  };
  listUsageReports.mockReset().mockResolvedValue({ reports: [entry] });
  function Panel() {
    const { views, refresh } = useHostsUsage([host]);
    const view = views[0]!.view;
    const report = view.kind === "ready" ? view.reports[0] : undefined;
    return (
      <button type="button" onClick={refresh}>
        {report?.account.label} {report?.report.status}
      </button>
    );
  }
  async function show(open: boolean) {
    await act(async () =>
      root.render(<QueryClientProvider client={queries}>{open && <Panel />}</QueryClientProvider>),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  }
  try {
    await show(true);
    await show(false);
    await show(true);
    expect(container.textContent).toBe("work@example.com available");
    expect(listUsageReports).toHaveBeenCalledTimes(1);
    await act(async () => container.querySelector("button")!.click());
    expect(listUsageReports.mock.calls.map(([request]) => request.forceRefresh)).toEqual([
      false,
      true,
    ]);
    await show(false);
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    listUsageReports.mockImplementationOnce(() => new Promise(() => {}));
    await show(true);
    expect(container.textContent).toBe("work@example.com available");
    expect(listUsageReports).toHaveBeenCalledTimes(3);
    expect(listUsageReports.mock.lastCall?.[0].forceRefresh).toBe(false);
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    vi.useRealTimers();
  }
});

it("auto-refreshes unfetched or stale Antigravity reports on panel open without touching other manual plugins", async () => {
  vi.useFakeTimers();
  const start = Date.parse("2026-12-30T06:00:00Z");
  vi.setSystemTime(start);
  const queries = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = { serverId: "host", label: "Host", isConnected: true, supportsUsage: true };
  const unfetchedAgy: UsageReportEntry = {
    id: "antigravity:work",
    sourceId: "antigravity",
    sourceLabel: "Antigravity",
    account: { label: "work@example.com" },
    fetchedAt: new Date(start).toISOString(),
    refresh: "manual",
    report: { status: "not_fetched" },
  };
  const thirdPartyManual: UsageReportEntry = {
    id: "quota:account",
    sourceId: "quota",
    sourceLabel: "Quota",
    account: {},
    fetchedAt: new Date(start).toISOString(),
    refresh: "manual",
    report: { status: "not_fetched" },
  };
  const freshAgy = (at: number, usedPct: number): UsageReportEntry => ({
    ...unfetchedAgy,
    fetchedAt: new Date(at).toISOString(),
    successfulAt: new Date(at).toISOString(),
    report: {
      status: "available",
      windows: [{ id: "gemini-weekly", label: "Gemini", usedPct }],
    },
  });
  listUsageReports.mockReset().mockImplementation(async (req) => {
    if (req.forceRefresh && req.reportIds?.includes("antigravity:work")) {
      return { reports: [freshAgy(Date.now(), Date.now() === start ? 20 : 35)] };
    }
    const existing = queries.getQueryData<UsageReportEntry[]>(["usage", "host", "reports"]);
    return { reports: existing ?? [unfetchedAgy, thirdPartyManual] };
  });

  function Modal({ open }: { open: boolean }) {
    const { views } = useHostsUsage([host]);
    useAutoRefreshManualUsageOnOpen({ enabled: open, views });
    const view = views[0]!.view;
    const agy = view.kind === "ready" ? view.reports[0] : undefined;
    const pct = agy?.report.status === "available" ? agy.report.windows[0]?.usedPct : "none";
    return `${agy?.report.status}:${pct}`;
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Modal open />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(container.textContent).toBe("available:20");
    expect(listUsageReports.mock.calls.map(([req]) => req)).toEqual([
      { agentId: undefined, forceRefresh: false, requestId: undefined },
      { reportIds: ["antigravity:work"], forceRefresh: true },
    ]);

    // Closing and reopening within 5 minutes does not trigger another Antigravity refresh.
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Modal open={false} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Modal open />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(listUsageReports.mock.calls.filter(([req]) => req.forceRefresh === true)).toHaveLength(
      1,
    );

    // Reopening after 5 minutes refreshes the stale Antigravity reading automatically.
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Modal open={false} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * 60_000);
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Modal open />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(container.textContent).toBe("available:35");
    expect(listUsageReports.mock.calls.filter(([req]) => req.forceRefresh === true)).toHaveLength(
      2,
    );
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

it("restores every host account without history, unions partial replies and forgets only a removed host", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const entry = (id: string): UsageReportEntry => ({
    id,
    sourceId: "codex",
    sourceLabel: "Codex",
    account: { label: id + "@example.com" },
    fetchedAt: new Date().toISOString(),
    report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 25 }] },
  });
  const first = entry("first");
  const second: UsageReportEntry = {
    ...entry("second"),
    sourceId: "antigravity",
    sourceLabel: "Antigravity",
    refresh: "manual",
    report: { status: "not_fetched" },
  };
  function Panel({ serverId, online }: { serverId: string; online: boolean }) {
    const { views } = useHostsUsage([
      { serverId, label: serverId, supportsUsage: online, isConnected: online },
    ]);
    const view = views[0]!.view;
    return view.kind === "ready"
      ? view.reports
          .map((r) =>
            [r.account.label, r.savedOnly, r.lastSuccessful?.report.windows[0]?.usedPct].join(":"),
          )
          .sort()
          .join(",")
      : view.kind;
  }
  async function restart(serverId: string, online: boolean) {
    await act(async () => root.render(null));
    queries.clear();
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Panel serverId={serverId} online={online} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  }
  listUsageReports
    .mockReset()
    .mockImplementationOnce(async (_request, onReport) => {
      onReport(first);
      onReport(second);
      throw new Error("Connection lost after streaming accounts");
    })
    .mockResolvedValueOnce({ reports: [entry("other")] })
    .mockResolvedValueOnce({ reports: [{ ...first, account: {} }] })
    .mockResolvedValueOnce({ reports: [] });
  try {
    await restart("one", true);
    await restart("two", true);
    await restart("one", false);
    expect(container.textContent).toBe("first@example.com:true:25,second@example.com:true:");
    await restart("one", true);
    expect(container.textContent).toBe("first@example.com::,second@example.com:true:");
    await restart("one", true);
    expect(container.textContent).toBe("first@example.com:true:25,second@example.com:true:");
    await act(async () => root.render(null));
    await forgetHostUsage(queries, "one");
    await restart("one", false);
    expect(container.textContent).toBe("unavailable");
    await restart("two", false);
    expect(container.textContent).toBe("other@example.com:true:25");
    expect(listUsageReports).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    vi.useRealTimers();
  }
});

it("drops a saved account once a live report of the same source claims its provider instances", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const personal: UsageReportEntry = {
    id: "claude:personal",
    sourceId: "claude",
    sourceLabel: "Claude",
    account: { label: "personal@example.com" },
    providerInstances: [{ id: "Claude", label: "Claude" }],
    fetchedAt: new Date().toISOString(),
    report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }] },
  };
  const work: UsageReportEntry = {
    id: "claude:work",
    sourceId: "claude",
    sourceLabel: "Claude",
    account: { label: "work@example.com" },
    providerInstances: [{ id: "Claude (Work)", label: "Claude (Work)" }],
    fetchedAt: new Date().toISOString(),
    report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 30 }] },
  };
  const merged: UsageReportEntry = {
    ...personal,
    providerInstances: [
      { id: "Claude", label: "Claude" },
      { id: "Claude (Work)", label: "Claude (Work)" },
    ],
  };
  function Panel() {
    const { views } = useHostsUsage([
      { serverId: "merged-host", label: "merged-host", supportsUsage: true, isConnected: true },
    ]);
    const view = views[0]!.view;
    return view.kind === "ready"
      ? view.reports
          .map((r) => r.id)
          .sort()
          .join(",")
      : view.kind;
  }
  async function reload() {
    await act(async () => root.render(null));
    queries.clear();
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Panel />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
  }
  listUsageReports
    .mockReset()
    .mockResolvedValueOnce({ reports: [personal, work] })
    .mockResolvedValueOnce({ reports: [merged] })
    .mockResolvedValueOnce({ reports: [merged] });
  try {
    await reload();
    expect(container.textContent).toBe("claude:personal,claude:work");
    await reload();
    expect(container.textContent).toBe("claude:personal");
    await reload();
    expect(container.textContent).toBe("claude:personal");
    await forgetHostUsage(queries, "merged-host");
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
