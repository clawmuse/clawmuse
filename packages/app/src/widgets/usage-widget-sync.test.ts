import { describe, expect, it } from "vitest";
import type { UsageReportEntry } from "@/usage/types";
import {
  AUTO_USAGE_WIDGET_DEVICE_ID,
  buildHostUsageWidgetSnapshot,
  EMPTY_USAGE_WIDGET_STORE,
  mergeWidgetUsageHistories,
  mergeUsageWidgetState,
  reconcileUsageWidgetComputers,
  selectAutoUsageWidgetDeviceId,
  sortWidgetSourcesByReset,
  parseUsageWidgetStore,
  toWidgetUsageHistory,
} from "./usage-widget-sync";

describe("usage-widget-sync", () => {
  it("merges thinking effort variants when normalizing and merging host histories", () => {
    const single = toWidgetUsageHistory(
      {
        days: ["2026-11-26"],
        daily: [
          {
            money: [0, 0, 0, 0],
            paid: 0,
            tokens: [0, 0, 0, 9000],
            modelTokens: [5000, 3000, 1000, 0],
            modelInputTokens: [500, 300, 100, 0],
            modelCacheReadTokens: [4000, 2400, 800, 0],
            modelCacheWriteTokens: [0, 0, 0, 0],
            modelOutputTokens: [500, 300, 100, 0],
          },
        ],
        models: [
          { name: "Gemini 4 Neon (XHigh)", harness: "antigravity" },
          { name: "Gemini 4 Neon (High)", harness: "antigravity" },
          { name: "Gemini 4 Carbon (Medium)", harness: "antigravity" },
        ],
      },
      "local",
    );
    expect(single.models).toEqual([
      { name: "Gemini 4 Neon", harness: "antigravity" },
      { name: "Gemini 4 Carbon", harness: "antigravity" },
    ]);
    expect(single.daily[0]?.modelTokens).toEqual([8000, 1000, 0]);
    expect(single.daily[0]?.modelInputTokens).toEqual([800, 100, 0]);
    expect(single.daily[0]?.modelCacheReadTokens).toEqual([6400, 800, 0]);
    expect(single.daily[0]?.modelOutputTokens).toEqual([800, 100, 0]);

    const merged = mergeWidgetUsageHistories([
      single,
      {
        scope: "local",
        days: ["2026-11-26"],
        daily: [
          {
            money: [0, 0, 0, 0],
            paid: 0,
            tokens: [0, 0, 0, 2000],
            modelTokens: [2000, 0],
          },
        ],
        models: [{ name: "Gemini 4 Neon (Medium)", harness: "antigravity" }],
      },
    ]);
    expect(merged.models).toEqual([
      { name: "Gemini 4 Neon", harness: "antigravity" },
      { name: "Gemini 4 Carbon", harness: "antigravity" },
    ]);
    expect(merged.daily[0]?.modelTokens).toEqual([10_000, 1000, 0]);
  });

  it("keeps every model series when merging host histories", () => {
    const names = ["m7", "m6", "m5", "m4", "m3", "m2", "m1"];
    const merged = mergeWidgetUsageHistories([
      {
        scope: "local",
        days: ["2026-11-08"],
        daily: [
          {
            money: [0, 0, 0, 0],
            paid: 0,
            tokens: [28_000, 0, 0, 0],
            modelTokens: [7000, 6000, 5000, 4000, 3000, 2000, 1000, 0],
          },
        ],
        models: names.map((name) => ({ name, harness: "claude-code" as const })),
      },
    ]);
    expect(merged.models?.map((m) => m.name)).toEqual(names);
    expect(merged.daily[0]?.modelTokens).toEqual([7000, 6000, 5000, 4000, 3000, 2000, 1000, 0]);
  });

  it("rejects invalid cached snapshots", () => {
    expect(
      parseUsageWidgetStore('{"version":2,"computers":[],"states":{"bad":null}}').states,
    ).toEqual({});
  });

  it("projects subscription windows, single-source ring details, balances, and active provider emphasis", () => {
    const nowMs = Date.parse("2026-11-08T12:00:00Z");
    const reports: UsageReportEntry[] = [
      {
        id: "claude-main",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: { label: "Work Claude" },
        fetchedAt: new Date(nowMs - 30_000).toISOString(),
        successfulAt: new Date(nowMs - 30_000).toISOString(),
        report: {
          status: "available",
          planLabel: "Max",
          windows: [
            {
              id: "session",
              label: "5h session",
              usedPct: 38,
              remainingPct: 62,
              resetsAt: new Date(nowMs + 2 * 3600_000).toISOString(),
            },
            {
              id: "weekly",
              label: "7d weekly",
              usedPct: 22,
              remainingPct: 78,
              resetsAt: new Date(nowMs + 5 * 86_400_000).toISOString(),
            },
          ],
          balances: [
            {
              id: "extra",
              label: "Extra Credits",
              remaining: 42.5,
              used: 7.5,
              unit: "usd",
            },
          ],
        },
      },
    ];

    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports,
      agents: [
        {
          id: "agent-1",
          provider: "claude",
          model: "claude-sonnet-4-5-20250929",
          turnOpen: true,
          lastActivityAt: new Date(nowMs),
          updatedAt: new Date(nowMs),
          lastUsage: {
            inputTokens: 1_200_000,
            cachedInputTokens: 800_000,
            outputTokens: 300_000,
            totalCostUsd: 12.4,
          },
        },
      ],
      locale: "zh-Hans",
      nowMs,
    });

    expect(snapshot.sources).toHaveLength(2);
    const sub = snapshot.sources[0]!;
    expect(sub.kind).toBe("subscription");
    expect(sub.logo).toBe("claude");
    expect(sub.name).toBe("Work Claude");
    expect(sub.value).toBe("62");
    expect(sub.unit).toBe("%");
    expect(sub.emphasized).toBe(true);
    expect(sub.detail?.title).toBe("Work Claude");
    expect(sub.detail?.plan).toBe("Max");
    expect(sub.detail?.rings).toHaveLength(2);
    expect(sub.detail?.legend.map((l) => l.label.split(" ")[0])).toEqual(["5h", "7d"]);
    expect(sub.windows).toMatchObject([
      { period: "session", remainingPercent: 62, resetsAtMs: nowMs + 2 * 3_600_000 },
      { period: "weekly", remainingPercent: 78, resetsAtMs: nowMs + 5 * 86_400_000 },
    ]);

    const bal = snapshot.sources[1]!;
    expect(bal.kind).toBe("balance");
    expect(bal.value).toBe("42.5");
    expect(bal.unit).toBe("$");
  });

  it("keeps both standard quota windows ahead of scoped limits in the large widget", () => {
    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports: [
        {
          id: "account",
          sourceId: "codex",
          sourceLabel: "Codex",
          account: {},
          fetchedAt: "2026-11-08T12:00:00Z",
          report: {
            status: "available",
            windows: [
              {
                id: "review:weekly",
                label: "Review weekly",
                shortLabel: "Review wk",
                remainingPct: 11,
              },
              {
                id: "spark:weekly",
                label: "Spark weekly",
                shortLabel: "Spark wk",
                remainingPct: 22,
              },
              { id: "weekly", label: "Weekly", remainingPct: 78 },
              { id: "five_hour", label: "Session", remainingPct: 62 },
            ],
          },
        },
      ],
      agents: [],
      locale: "en",
    });
    expect(snapshot.sources[0]?.windows).toMatchObject([
      { period: "session", remainingPercent: 62 },
      { period: "weekly", remainingPercent: 78 },
      { label: "Review wk", remainingPercent: 11 },
    ]);
  });

  it("uses host history without opening agents and preserves a real zero day", () => {
    const nowMs = Date.parse("2026-11-09T12:00:00Z");
    const dailyUsage = {
      days: ["2026-11-08", "2026-11-09"],
      daily: [
        { money: [0, 0, 0], paid: 0, tokens: [1200, 4500, 0] },
        { money: [0, 0, 0], paid: 0, tokens: [0, 0, 0], costAvailable: true },
      ],
      models: [{ name: "GPT", harness: "codex" as const }],
    };
    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports: [],
      agents: [],
      dailyUsage,
      locale: "zh-CN",
      nowMs,
    });
    expect(snapshot.usage.days).toEqual(dailyUsage.days);
    expect(snapshot.usage.daily[0]?.tokens).toEqual([1200, 4500, 0]);
    expect(snapshot.usage.daily[0]?.costAvailable).toBe(false);
    expect(snapshot.usage.daily[1]?.costAvailable).toBe(true);
    expect(snapshot.usage.daily[1]?.tokens).toEqual([0, 0, 0]);
    expect(snapshot.usage.scope).toBe("local");
    expect(snapshot.strings.tokenUnit).toBe("总 token");
  });

  it("drops past quota and balances when the account reports no active plan or an unusable login", () => {
    const fetchedAt = "2026-11-09T12:00:00.000Z";
    const lastSuccessful: NonNullable<UsageReportEntry["lastSuccessful"]> = {
      fetchedAt: "2026-11-08T12:00:00.000Z",
      report: {
        status: "available",
        windows: [{ id: "weekly", label: "7d", remainingPct: 36 }],
        balances: [{ id: "credits", label: "Credits", unit: "usd", remaining: 42 }],
      },
    };
    const reports: UsageReportEntry[] = [
      {
        id: "no-plan",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: { label: "No active plan" },
        fetchedAt,
        report: { status: "unavailable", problem: { kind: "no_quota", detail: "No active plan" } },
        lastSuccessful,
      },
      {
        id: "rejected",
        sourceId: "grok",
        sourceLabel: "Grok",
        account: {},
        fetchedAt,
        report: { status: "unavailable", problem: { kind: "rejected", status: 401 } },
        lastSuccessful,
      },
      {
        id: "expired",
        sourceId: "codex",
        sourceLabel: "Codex",
        account: {},
        fetchedAt,
        report: {
          status: "unavailable",
          problem: { kind: "expired", expiresAt: lastSuccessful.fetchedAt },
        },
        lastSuccessful,
      },
      {
        id: "temporary",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: { label: "Temporary failure" },
        fetchedAt,
        report: { status: "error", error: "Usage fetch timed out" },
        lastSuccessful,
      },
    ];

    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports,
      agents: [],
      locale: "en",
      nowMs: Date.parse(fetchedAt),
    });
    expect(snapshot.sources.map(({ id, stale }) => ({ id, stale }))).toEqual([
      { id: "temporary", stale: true },
      { id: "temporary:balance:credits", stale: true },
    ]);
    expect(snapshot.updatedAtMs).toBe(Date.parse(lastSuccessful.fetchedAt));

    for (const entry of reports) {
      entry.report = { status: "error", error: "Usage fetch timed out" };
    }
    const next = buildHostUsageWidgetSnapshot({
      reports,
      previousSnapshot: snapshot,
      agents: [],
      locale: "en",
      nowMs: Date.parse(fetchedAt) + 60_000,
    });
    expect(next.snapshot.sources.map(({ id }) => id)).toEqual([
      "temporary",
      "temporary:balance:credits",
    ]);

    const removed = buildHostUsageWidgetSnapshot({
      reports: [],
      previousSnapshot: next.snapshot,
      agents: [],
      locale: "en",
      nowMs: Date.parse(fetchedAt) + 120_000,
    });
    expect(removed.snapshot.sources).toEqual([]);
    expect(removed.snapshot.updatedAtMs).toBeNull();
  });

  it("shows unavailable history instead of inventing thirty zero days", () => {
    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports: [],
      agents: [],
      locale: "en",
      nowMs: Date.parse("2026-11-09T12:00:00Z"),
    });
    expect(snapshot.usage.days).toEqual([]);
    expect(snapshot.usage.daily).toEqual([]);
  });

  it("merges quota sources and 30-day usage history across all computers for automatic mode", () => {
    const nowMs = Date.parse("2026-11-08T12:00:00Z");
    const { snapshot: ubuntuSnapshot } = buildHostUsageWidgetSnapshot({
      reports: [
        {
          id: "claude",
          sourceId: "claude",
          sourceLabel: "Claude",
          account: { label: "toqo@yksg.com" },
          fetchedAt: new Date(nowMs - 20_000).toISOString(),
          successfulAt: new Date(nowMs - 20_000).toISOString(),
          report: {
            status: "available",
            windows: [{ id: "session", label: "5h", usedPct: 55, remainingPct: 45 }],
          },
        },
        {
          id: "codex",
          sourceId: "codex",
          sourceLabel: "Codex",
          account: { label: "endtonet@gmail.com" },
          fetchedAt: new Date(nowMs - 20_000).toISOString(),
          successfulAt: new Date(nowMs - 20_000).toISOString(),
          report: {
            status: "available",
            windows: [{ id: "session", label: "5h", usedPct: 37, remainingPct: 63 }],
            balances: [{ id: "credits", label: "Credits", remaining: 0, unit: "credits" }],
          },
        },
      ],
      agents: [],
      locale: "zh-CN",
      nowMs,
    });

    const { snapshot: macSnapshot } = buildHostUsageWidgetSnapshot({
      reports: [
        {
          id: "codex",
          sourceId: "codex",
          sourceLabel: "Codex",
          account: { label: "qpbgcom@gmail.com" },
          fetchedAt: new Date(nowMs - 5_000).toISOString(),
          successfulAt: new Date(nowMs - 5_000).toISOString(),
          report: {
            status: "available",
            windows: [{ id: "session", label: "5h", usedPct: 16, remainingPct: 84 }],
            balances: [{ id: "credits", label: "Credits", remaining: 0, unit: "credits" }],
          },
        },
      ],
      agents: [],
      dailyUsage: {
        days: ["2026-11-08", "2026-11-09"],
        daily: [
          {
            money: [0, 0, 0],
            paid: 0,
            tokens: [1_000_000, 4_000_000, 0],
            modelTokens: [3_500_000, 1_000_000, 500_000],
          },
          {
            money: [0, 0, 0],
            paid: 0,
            tokens: [2_000_000, 18_000_000, 0],
            modelTokens: [15_000_000, 2_000_000, 3_000_000],
          },
        ],
        models: [
          { name: "swe-2", harness: "codex" },
          { name: "Claude Sonnet", harness: "claude-code" },
        ],
      },
      locale: "zh-CN",
      nowMs: nowMs + 1000,
    });

    let store = mergeUsageWidgetState(EMPTY_USAGE_WIDGET_STORE, {
      deviceId: "ubuntu-1",
      deviceName: "VM-0-13-ubuntu",
      nowMs,
      state: {
        kind: "snapshot",
        receivedAtMs: nowMs,
        deviceName: "VM-0-13-ubuntu",
        snapshot: ubuntuSnapshot,
      },
    });
    store = mergeUsageWidgetState(store, {
      deviceId: "mac-2",
      deviceName: "MacBook Pro",
      preferredDeviceId: "ubuntu-1",
      nowMs: nowMs + 1000,
      state: {
        kind: "snapshot",
        receivedAtMs: nowMs + 1000,
        deviceName: "MacBook Pro",
        snapshot: macSnapshot,
      },
    });

    expect(store.computers).toHaveLength(2);
    expect(selectAutoUsageWidgetDeviceId({ states: store.states })).toBe(
      AUTO_USAGE_WIDGET_DEVICE_ID,
    );
    expect(store.autoDeviceId).toBe(AUTO_USAGE_WIDGET_DEVICE_ID);

    const autoState = store.states[AUTO_USAGE_WIDGET_DEVICE_ID];
    expect(autoState?.kind).toBe("snapshot");
    if (autoState?.kind === "snapshot") {
      // Keeps distinct accounts across computers even when per-host report ids ("codex") collide,
      // orders subscriptions before balances, and deduplicates identical zero-credit balance tubes.
      expect(autoState.snapshot.sources.map((s) => `${s.kind}:${s.name}`)).toEqual([
        "subscription:toqo@yksg.com",
        "subscription:endtonet@gmail.com",
        "subscription:qpbgcom@gmail.com",
        "balance:Credits",
      ]);
      expect(new Set(autoState.snapshot.sources.map((s) => s.id)).size).toBe(4);
      expect(autoState.snapshot.usage.scope).toBe("all");
      expect(autoState.snapshot.usage.days).toEqual(["2026-11-08", "2026-11-09"]);
      expect(autoState.snapshot.usage.daily[1]?.tokens).toEqual([2_000_000, 18_000_000, 0]);
      expect(autoState.snapshot.usage.models?.map((m) => m.name)).toEqual([
        "swe-2",
        "Claude Sonnet",
      ]);
    }

    const reconciled = reconcileUsageWidgetComputers(store, {
      computers: [{ id: "ubuntu-1", name: "VM-0-13-ubuntu" }],
    });
    expect(reconciled.computers).toEqual([{ id: "ubuntu-1", name: "VM-0-13-ubuntu" }]);
    expect(reconciled.autoDeviceId).toBe(AUTO_USAGE_WIDGET_DEVICE_ID);
    const reconciledAuto = reconciled.states[AUTO_USAGE_WIDGET_DEVICE_ID];
    expect(reconciledAuto?.kind).toBe("snapshot");
    if (reconciledAuto?.kind === "snapshot") {
      expect(reconciledAuto.snapshot.sources.map((s) => s.name)).toEqual([
        "toqo@yksg.com",
        "endtonet@gmail.com",
        "Credits",
      ]);
      expect(reconciledAuto.snapshot.usage.days).toEqual([]);
    }
  });

  it("splits multi-group Antigravity quotas into Gemini and Claude/GPT rows with 5h before weekly and preserves both when merging hosts", () => {
    const nowMs = Date.parse("2026-12-13T07:00:00Z");
    const makeAntigravityReport = (
      id: string,
      accountLabel: string | undefined,
      geminiWeeklyRemaining: number,
      fetchedAtMs = nowMs - 10_000,
    ): UsageReportEntry => ({
      id,
      sourceId: "antigravity",
      sourceLabel: "Antigravity",
      account: accountLabel ? { label: accountLabel } : {},
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      successfulAt: new Date(fetchedAtMs).toISOString(),
      report: {
        status: "available",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            shortLabel: "Gemini wk",
            durationSeconds: 604_800,
            remainingPct: geminiWeeklyRemaining,
            resetsAt: new Date(nowMs + 68 * 3_600_000).toISOString(),
          },
          {
            id: "gemini-5h",
            label: "Gemini · 5h",
            shortLabel: "Gemini 5h",
            durationSeconds: 18_000,
            remainingPct: 93,
            resetsAt: new Date(nowMs + 3.4 * 3_600_000).toISOString(),
          },
          {
            id: "3p-weekly",
            label: "Claude and GPT · Weekly",
            shortLabel: "Claude and GPT wk",
            durationSeconds: 604_800,
            remainingPct: 75,
            resetsAt: new Date(nowMs + 81 * 3_600_000).toISOString(),
          },
          {
            id: "disabled",
            label: "Gemini · Weekly · Disabled",
            shortLabel: "Gemini wk",
            usedPct: null,
            remainingPct: null,
          },
        ],
      },
    });

    const { snapshot: macSnapshot } = buildHostUsageWidgetSnapshot({
      reports: [makeAntigravityReport("antigravity:mac", undefined, 35)],
      agents: [],
      locale: "zh-CN",
      nowMs,
    });

    expect(macSnapshot.sources).toHaveLength(2);
    expect(macSnapshot.sources[0]).toMatchObject({
      id: "antigravity:mac:group:gemini",
      logo: "antigravity",
      name: "Antigravity",
      sub: "Gemini",
      detail: { title: "Antigravity", plan: "Gemini" },
      windows: [
        { id: "gemini-5h", period: "session", label: "5h", remainingPercent: 93 },
        { id: "gemini-weekly", period: "weekly", label: "wk", remainingPercent: 35 },
      ],
    });
    expect(macSnapshot.sources[1]).toMatchObject({
      id: "antigravity:mac:group:claude-gpt",
      logo: "antigravity",
      name: "Antigravity",
      sub: "Claude/GPT",
      detail: { title: "Antigravity", plan: "Claude/GPT" },
      windows: [{ id: "3p-weekly", period: "weekly", label: "wk", remainingPercent: 75 }],
    });

    // A missing login label is not evidence that two computers share a Google account.
    const { snapshot: linuxSnapshot } = buildHostUsageWidgetSnapshot({
      reports: [makeAntigravityReport("antigravity:linux", undefined, 32, nowMs - 5_000)],
      agents: [],
      locale: "zh-CN",
      nowMs: nowMs + 5_000,
    });
    let store = mergeUsageWidgetState(EMPTY_USAGE_WIDGET_STORE, {
      deviceId: "mac",
      deviceName: "Mac",
      nowMs,
      state: { kind: "snapshot", receivedAtMs: nowMs, deviceName: "Mac", snapshot: macSnapshot },
    });
    store = mergeUsageWidgetState(store, {
      deviceId: "linux",
      deviceName: "Linux",
      nowMs: nowMs + 5_000,
      state: {
        kind: "snapshot",
        receivedAtMs: nowMs + 5_000,
        deviceName: "Linux",
        snapshot: linuxSnapshot,
      },
    });
    const merged = store.states[AUTO_USAGE_WIDGET_DEVICE_ID];
    expect(merged?.kind).toBe("snapshot");
    if (merged?.kind === "snapshot") {
      expect(merged.snapshot.sources.map((s) => [s.sub, s.hostNames])).toEqual([
        ["Gemini", ["Mac"]],
        ["Claude/GPT", ["Mac"]],
        ["Gemini", ["Linux"]],
        ["Claude/GPT", ["Linux"]],
      ]);
    }

    // A shared account still merges per pool and keeps the newest reading.
    for (const [deviceId, deviceName, remaining, age] of [
      ["mac", "Mac", 35, 10_000],
      ["linux", "Linux", 32, 5_000],
    ] as const) {
      const report = makeAntigravityReport(
        `antigravity:${deviceId}`,
        "shared@example.com",
        remaining,
        nowMs - age,
      );
      if (deviceId === "linux" && report.report.status === "available") {
        report.report.windows = report.report.windows.filter((window) =>
          window.id.startsWith("gemini-"),
        );
      }
      const { snapshot } = buildHostUsageWidgetSnapshot({
        reports: [report],
        agents: [],
        locale: "zh-CN",
        nowMs,
      });
      store = mergeUsageWidgetState(store, {
        deviceId,
        deviceName,
        nowMs,
        state: { kind: "snapshot", receivedAtMs: nowMs, deviceName, snapshot },
      });
    }
    const shared = store.states[AUTO_USAGE_WIDGET_DEVICE_ID];
    expect(shared?.kind).toBe("snapshot");
    if (shared?.kind === "snapshot") {
      expect(shared.snapshot.sources.map((s) => [s.sub, s.hostNames])).toEqual([
        ["Gemini", ["Mac", "Linux"]],
        ["Claude/GPT", ["Mac"]],
      ]);
      expect(shared.snapshot.sources[0]?.windows?.[1]?.remainingPercent).toBe(32);
    }
  });

  it("sorts widget overview sources by soonest weekly reset time with balances last", () => {
    const nowMs = Date.parse("2026-12-13T08:00:00Z");
    const hour = 3_600_000;
    const { snapshot } = buildHostUsageWidgetSnapshot({
      reports: [
        {
          id: "antigravity:endtoo",
          sourceId: "antigravity",
          sourceLabel: "Antigravity",
          account: { label: "endtoo@gmail.com" },
          fetchedAt: new Date(nowMs - 5_000).toISOString(),
          report: {
            status: "available",
            windows: [
              {
                id: "gemini-5h",
                label: "Gemini · 5h",
                shortLabel: "Gemini 5h",
                durationSeconds: 18_000,
                remainingPct: 96,
                resetsAt: new Date(nowMs + 2.8 * hour).toISOString(),
              },
              {
                id: "gemini-weekly",
                label: "Gemini · Weekly",
                shortLabel: "Gemini wk",
                durationSeconds: 604_800,
                remainingPct: 6,
                resetsAt: new Date(nowMs + 1.5 * hour).toISOString(),
              },
              {
                id: "3p-weekly",
                label: "Claude/GPT · Weekly",
                shortLabel: "Claude/GPT wk",
                durationSeconds: 604_800,
                remainingPct: 53,
                resetsAt: new Date(nowMs + 130 * hour).toISOString(),
              },
            ],
          },
        },
        {
          id: "codex:late",
          sourceId: "codex",
          sourceLabel: "Codex",
          account: { label: "endtonet@gmail.com" },
          fetchedAt: new Date(nowMs - 5_000).toISOString(),
          report: {
            status: "available",
            planLabel: "pro",
            windows: [
              {
                id: "weekly",
                label: "Weekly",
                remainingPct: 98,
                resetsAt: new Date(nowMs + 158 * hour).toISOString(),
              },
            ],
            balances: [{ id: "credits", label: "Credits", remaining: 7922, unit: "credits" }],
          },
        },
        {
          id: "claude:soon",
          sourceId: "claude",
          sourceLabel: "Claude",
          account: { label: "to@toclips.com" },
          fetchedAt: new Date(nowMs - 5_000).toISOString(),
          report: {
            status: "available",
            planLabel: "Pro",
            windows: [
              {
                id: "session",
                label: "5h",
                remainingPct: 0,
                resetsAt: new Date(nowMs + 2.6 * hour).toISOString(),
              },
              {
                id: "weekly",
                label: "Weekly",
                remainingPct: 61,
                resetsAt: new Date(nowMs + 16 * hour).toISOString(),
              },
            ],
          },
        },
      ],
      agents: [],
      deviceName: "Mac",
      locale: "zh-CN",
      nowMs,
    });

    expect(
      sortWidgetSourcesByReset(snapshot.sources, nowMs).map((s) => `${s.name}:${s.sub ?? ""}`),
    ).toEqual([
      "endtoo@gmail.com:Gemini",
      "to@toclips.com:Pro",
      "endtoo@gmail.com:Claude/GPT",
      "endtonet@gmail.com:pro",
      "Credits:pro",
    ]);
  });
});
