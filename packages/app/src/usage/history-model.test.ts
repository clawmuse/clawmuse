import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import { analyzeActivity, estimateCost, excludeCacheReads } from "./insights";
import { describe, expect, it } from "vitest";
import {
  buildUsageHistoryViewModel,
  formatHistoryTokens,
  formatSharePercent,
  type HostDailyHistoryEntry,
} from "./history-model";

function makeHostHistory(
  days: string[],
  points: UsageDailyHistory["daily"],
  models: UsageDailyHistory["models"],
): UsageDailyHistory {
  return { days, daily: points, models };
}

describe("history-model", () => {
  it("counts cache once and ranks sessions within their hosts without assigning unknown prices", () => {
    const day = "2026-12-14";
    const history: UsageDailyHistory = {
      days: [day],
      models: [{ name: "GPT-5.4", harness: "codex" }],
      daily: [
        {
          tokens: [0, 100, 0, 0],
          modelTokens: [100, 0],
          cacheReadTokens: 80,
          modelCacheReadTokens: [80, 0],
          money: [],
          paid: 0,
        },
      ],
      insights: {
        collectedAt: 0,
        months: [{ month: "2026-12", tokens: 100, uncached: 20 }],
        activity: [
          {
            session: "one",
            day,
            hour: 8,
            name: "GPT-5.4",
            harness: "codex",
            project: "repo",
            agentId: "agent",
            tokens: 100,
            calls: 2,
            parts: [10, 10, 80, 0],
          },
          {
            session: "two",
            day,
            hour: 9,
            name: "future",
            harness: "pi",
            tokens: 5,
            calls: 1,
            parts: [5, 0, 0, 0],
          },
          {
            session: "two",
            day,
            hour: 10,
            name: "GPT-5.4",
            harness: "pi",
            tokens: 5,
            calls: 1,
            parts: [5, 0, 0, 0],
            reported: 0.5,
          },
        ],
      },
    };
    const hosts = ["A", "B"].map((serverId) => ({
      serverId,
      label: serverId,
      dailyUsage: history,
    }));
    const result = analyzeActivity(hosts, { days: [day], uncached: true });
    expect(result.sessions).toHaveLength(4);
    expect(result.sessions[0]).toMatchObject({ agentId: "agent", calls: 2, tokens: 20 });
    expect(result.total).toBe(60);
    expect(result.heat[0]?.[8]).toBe(40);
    expect(result.months).toEqual([["2026-12", 40]]);
    expect(result.unpriced).toEqual(["future"]);
    expect(result.reported).toBe(1);
    expect(result.estimated).toBeCloseTo(390 / 1e6, 8);
    expect(result.saved).toBeCloseTo(360 / 1e6, 8);
    expect(estimateCost({ ...history.insights!.activity[0]!, name: "GPT-5.4-new" })).toBeNull();
    expect(excludeCacheReads(history).daily[0]?.tokens).toEqual([0, 20, 0, 0]);
    expect(analyzeActivity(hosts, { days: [day], uncached: false, harness: "codex" }).total).toBe(
      200,
    );
    expect(analyzeActivity(hosts, { days: [], uncached: false }).total).toBe(0);
  });
  it("counts an offline host once, only on recorded days in the current calendar window", () => {
    const saved = {
      serverId: "mac",
      label: "Mac",
      offline: true,
      dailyUsage: makeHostHistory(
        ["2026-12-05", "2026-12-06", "2026-12-10"],
        [700, 100, 50].map((tokens) => ({ money: [], paid: 0, tokens: [0, tokens, 0, 0] })),
        [],
      ),
    };
    const input = {
      scope: "all",
      rangeDays: 7,
      selectedHostIds: [],
      selectedHarness: "all",
      selectedModelKey: null,
      activeTab: "hosts",
      selectedDay: "2026-12-10",
      locale: "en",
      nowMs: new Date(2026, 11, 12, 12).getTime(),
    } as const;
    const cached = buildUsageHistoryViewModel({ ...input, hosts: [saved, saved] });
    expect(cached.rangeTotalTokens).toBe(150);
    expect(cached.todayCaption).toBe("Today \u00b7 2026-12-12");
    expect(cached.chartDays.at(-1)?.reported).toBe(false);
    expect(cached.selectedDayDetail?.caption).toBe("2026-12-10");
    const live = {
      serverId: "mac",
      label: "Mac",
      dailyUsage: makeHostHistory(
        ["2026-12-12"],
        [{ money: [], paid: 0, tokens: [0, 250, 0, 0] }],
        [],
      ),
    };
    for (const hosts of [
      [saved, live],
      [live, saved],
    ]) {
      expect(buildUsageHistoryViewModel({ ...input, hosts }).rangeTotalTokens).toBe(250);
    }
    expect(
      buildUsageHistoryViewModel({ ...input, hosts: [saved, { ...live, serverId: "win" }] })
        .rangeTotalTokens,
    ).toBe(400);
  });

  it("formats token numbers with smart precision without 1000K/1000M artifacts", () => {
    expect(formatHistoryTokens(0)).toBe("0");
    expect(formatHistoryTokens(950)).toBe("950");
    expect(formatHistoryTokens(1_450)).toBe("1.5K");
    expect(formatHistoryTokens(999_600)).toBe("1M");
    expect(formatHistoryTokens(1_450_000)).toBe("1.5M");
    expect(formatHistoryTokens(180_000_000)).toBe("180M");
    expect(formatHistoryTokens(296_000_000)).toBe("296M");
    expect(formatHistoryTokens(999_600_000)).toBe("1B");
    expect(formatHistoryTokens(1_250_000_000)).toBe("1.3B");
  });

  it("formats tiny non-zero shares honestly as <1% instead of inflating to 1%", () => {
    expect(formatSharePercent(100, 1_000_000)).toEqual({ percent: 0, label: "<1%" });
    expect(formatSharePercent(500, 1000)).toEqual({ percent: 50, label: "50%" });
    expect(formatSharePercent(0, 1000)).toEqual({ percent: 0, label: "0%" });
  });

  it("slices multi-host histories by computer, range, harness, and model with token breakdown and day detail", () => {
    const days = [
      "2026-11-12",
      "2026-11-13",
      "2026-11-14",
      "2026-11-15",
      "2026-11-16",
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
    ];
    const macPoints: UsageDailyHistory["daily"] = days.map((d) =>
      d === "2026-11-21"
        ? {
            money: [0, 0, 0, 0],
            paid: 0,
            costAvailable: false,
            tokens: [10_000_000, 0, 0, 20_000_000],
            modelTokens: [20_000_000, 10_000_000, 0],
            inputTokens: 1_000_000,
            cacheReadTokens: 27_000_000,
            cacheWriteTokens: 1_000_000,
            outputTokens: 1_000_000,
            modelInputTokens: [500_000, 500_000, 0],
            modelCacheReadTokens: [19_000_000, 8_000_000, 0],
            modelCacheWriteTokens: [0, 1_000_000, 0],
            modelOutputTokens: [500_000, 500_000, 0],
          }
        : {
            money: [0, 0, 0, 0],
            paid: 0,
            costAvailable: false,
            tokens: [1_000_000, 0, 0, 0],
            modelTokens: [0, 1_000_000, 0],
            inputTokens: 100_000,
            cacheReadTokens: 800_000,
            cacheWriteTokens: 50_000,
            outputTokens: 50_000,
            modelInputTokens: [0, 100_000, 0],
            modelCacheReadTokens: [0, 800_000, 0],
            modelCacheWriteTokens: [0, 50_000, 0],
            modelOutputTokens: [0, 50_000, 0],
          },
    );

    const winPoints: UsageDailyHistory["daily"] = days.map((d) =>
      d === "2026-11-21"
        ? {
            money: [0, 0, 0, 0],
            paid: 0,
            costAvailable: false,
            tokens: [0, 50_000_000, 0, 0],
            modelTokens: [50_000_000, 0],
            inputTokens: 2_000_000,
            cacheReadTokens: 47_000_000,
            cacheWriteTokens: 0,
            outputTokens: 1_000_000,
            modelInputTokens: [2_000_000, 0],
            modelCacheReadTokens: [47_000_000, 0],
            modelCacheWriteTokens: [0, 0],
            modelOutputTokens: [1_000_000, 0],
          }
        : {
            money: [0, 0, 0, 0],
            paid: 0,
            costAvailable: false,
            tokens: [0, 0, 0, 0],
            modelTokens: [0, 0],
          },
    );

    const hosts: HostDailyHistoryEntry[] = [
      {
        serverId: "mac",
        label: "MacBook Pro",
        color: "blue",
        dailyUsage: makeHostHistory(days, macPoints, [
          { name: "Gemini 4 Neon (XHigh)", harness: "antigravity" },
          { name: "Opus 5.5", harness: "claude-code" },
        ]),
      },
      {
        serverId: "win",
        label: "Windows PC",
        color: "emerald",
        dailyUsage: makeHostHistory(days, winPoints, [{ name: "GPT-6.2-ASTRA", harness: "codex" }]),
      },
    ];

    const nowMs = new Date(2026, 10, 21, 15, 0).getTime();

    // Today-only (1-day) all-hosts view excludes earlier days from totals and breakdowns
    const todayOnly = buildUsageHistoryViewModel({
      hosts,
      scope: "all",
      rangeDays: 1,
      selectedHostIds: [],
      selectedHarness: "all",
      selectedModelKey: null,
      activeTab: "models",
      selectedDay: null,
      locale: "zh-CN",
      nowMs,
    });
    expect(todayOnly.windowDaysCount).toBe(1);
    expect(todayOnly.rangeCaption).toBe("今天");
    expect(todayOnly.scopeCaption).toBe("今天 · 全部设备 (2)");
    expect(todayOnly.todayTokens).toBe(80_000_000);
    expect(todayOnly.rangeTotalTokens).toBe(80_000_000);
    expect(todayOnly.hosts.map((h) => [h.label, h.tokens])).toEqual([
      ["Windows PC", 50_000_000],
      ["MacBook Pro", 30_000_000],
    ]);
    expect(todayOnly.models.map((m) => [m.name, m.tokens])).toEqual([
      ["GPT-6.2-ASTRA", 50_000_000],
      ["Gemini 4 Neon", 20_000_000],
      ["Opus 5.5", 10_000_000],
    ]);

    // 7-day all-hosts view with day detail on today
    const all7 = buildUsageHistoryViewModel({
      hosts,
      scope: "all",
      rangeDays: 7,
      selectedHostIds: [],
      selectedHarness: "all",
      selectedModelKey: null,
      activeTab: "hosts",
      selectedDay: "2026-11-21",
      locale: "zh-CN",
      nowMs,
    });

    expect(all7.windowDaysCount).toBe(7);
    expect(all7.lastDateIsActualToday).toBe(true);
    expect(all7.todayTokens).toBe(80_000_000);
    // 6 previous days * 1M (Mac) + 80M today = 86M
    expect(all7.rangeTotalTokens).toBe(86_000_000);
    expect(all7.hosts.map((h) => [h.label, h.tokens])).toEqual([
      ["Windows PC", 50_000_000],
      ["MacBook Pro", 36_000_000],
    ]);
    expect(all7.rangeComposition.available).toBe(true);
    expect(all7.rangeComposition.outputTokens).toBe(2_300_000);
    expect(all7.selectedDayDetail?.hosts.map((h) => [h.label, h.tokens])).toEqual([
      ["Windows PC", 50_000_000],
      ["MacBook Pro", 30_000_000],
    ]);

    // Filter to a single computer (Mac) + harness (antigravity)
    const macAgy = buildUsageHistoryViewModel({
      hosts,
      scope: "all",
      rangeDays: 7,
      selectedHostIds: ["mac"],
      selectedHarness: "antigravity",
      selectedModelKey: null,
      activeTab: "models",
      selectedDay: null,
      locale: "zh-CN",
      nowMs,
    });
    expect(macAgy.rangeTotalTokens).toBe(20_000_000);
    expect(macAgy.models.map((m) => m.name)).toEqual(["Gemini 4 Neon"]);
    expect(macAgy.activeFilterLabel).toBe("Antigravity");

    // Filter to a specific model keeps sibling models visible in the list for one-tap switching
    const modelFiltered = buildUsageHistoryViewModel({
      hosts,
      scope: "all",
      rangeDays: 7,
      selectedHostIds: [],
      selectedHarness: "all",
      selectedModelKey: "model:codex:GPT-6.2-ASTRA",
      activeTab: "models",
      selectedDay: null,
      locale: "en",
      nowMs,
    });
    expect(modelFiltered.rangeTotalTokens).toBe(50_000_000);
    expect(modelFiltered.models).toHaveLength(3);
    expect(modelFiltered.activeFilterLabel).toBe("GPT-6.2-ASTRA");
    expect(modelFiltered.chartLegend.map((item) => item.label)).toEqual(["GPT"]);
  });

  it("merges thinking effort levels, colors models by family, and never emits gray tail segments", () => {
    const days = ["2026-11-25", "2026-11-26"];
    const models: NonNullable<UsageDailyHistory["models"]> = [
      { name: "Gemini 4 Neon (XHigh)", harness: "antigravity" },
      { name: "Gemini 4 Neon (High)", harness: "antigravity" },
      { name: "Gemini 4 Carbon (Medium)", harness: "antigravity" },
      { name: "Gemini Flash Worker", harness: "antigravity" },
      { name: "Orchestrator (Neon)", harness: "antigravity" },
      { name: "GPT-6.2-ASTRA", harness: "codex" },
      { name: "GPT-6.2-SOL", harness: "codex" },
      { name: "Claude Opus 5.5 (High)", harness: "antigravity" },
      { name: "Claude Opus 5.5 (Medium)", harness: "antigravity" },
      { name: "Opus 4.8", harness: "claude-code" },
    ];
    const daily: UsageDailyHistory["daily"] = [
      {
        money: [0, 0, 0, 0],
        paid: 0,
        costAvailable: false,
        tokens: [100, 300, 0, 1000],
        modelTokens: [400, 200, 200, 100, 100, 200, 100, 0, 0, 100, 0],
      },
      {
        money: [0, 0, 0, 0],
        paid: 0,
        costAvailable: false,
        tokens: [0, 200, 0, 900],
        modelTokens: [300, 300, 100, 0, 0, 150, 50, 150, 50, 0, 0],
      },
    ];

    const vm = buildUsageHistoryViewModel({
      hosts: [
        {
          serverId: "gd32",
          label: "GD32",
          dailyUsage: makeHostHistory(days, daily, models),
        },
      ],
      scope: "local",
      rangeDays: 30,
      selectedHostIds: [],
      selectedHarness: "all",
      selectedModelKey: null,
      activeTab: "models",
      selectedDay: "2026-11-26",
      locale: "zh-CN",
      nowMs: new Date(2026, 10, 26, 22, 0).getTime(),
    });

    // Effort variants merge into single model rows (10 raw entries -> 8 merged rows).
    expect(vm.models.map((m) => [m.name, m.tokens])).toEqual([
      ["Gemini 4 Neon", 1200],
      ["GPT-6.2-ASTRA", 350],
      ["Gemini 4 Carbon", 300],
      ["Claude Opus 5.5", 200],
      ["GPT-6.2-SOL", 150],
      ["Gemini Flash Worker", 100],
      ["Orchestrator (Neon)", 100],
      ["Opus 4.8", 100],
    ]);

    // Same-family models share one color across variants and harnesses.
    const colorOf = (name: string) => vm.models.find((m) => m.name === name)?.color;
    expect(colorOf("Gemini 4 Neon")).toBe(colorOf("Gemini 4 Carbon"));
    expect(colorOf("Gemini 4 Neon")).toBe(colorOf("Gemini Flash Worker"));
    expect(colorOf("Gemini 4 Neon")).toBe(colorOf("Orchestrator (Neon)"));
    expect(colorOf("GPT-6.2-ASTRA")).toBe(colorOf("GPT-6.2-SOL"));
    expect(colorOf("Claude Opus 5.5")).toBe(colorOf("Opus 4.8"));
    expect(
      new Set([colorOf("Gemini 4 Neon"), colorOf("GPT-6.2-ASTRA"), colorOf("Opus 4.8")]).size,
    ).toBe(3);

    // Chart stacks by family with zero gray tail segments even when > 5 models exist.
    expect(vm.chartLegend.map((item) => item.label)).toEqual(["Gemini", "GPT", "Claude"]);
    for (const day of vm.chartDays) {
      expect(day.segments.every((seg) => seg.key !== "tail" && typeof seg.color === "string")).toBe(
        true,
      );
    }
    expect(vm.chartDays).toHaveLength(30);
    expect(vm.chartDays.filter((day) => day.reported).map((day) => day.date)).toEqual(days);
    expect(vm.chartDays.find((day) => day.date === "2026-11-26")?.segments).toEqual([
      {
        key: "family:gemini",
        tokens: 700,
        color: "#4285F4",
        gradient: ["#1BA1E3", "#4285F4", "#9B72CB", "#F06292"],
      },
      { key: "family:gpt", tokens: 200, color: "#10A37F" },
      { key: "family:claude", tokens: 200, color: "#D97757" },
    ]);
    expect(vm.selectedDayDetail?.hosts[0]?.topModel).toBe("Gemini 4 Neon");
  });
});
