import React, { act, useMemo, useState } from "react";
import { type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { within } from "@testing-library/dom";
import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRegistriesRoot } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import type { UsageDisplay } from "./display";
import { UsageHistoryCard } from "./history-card";
import type { UsageView } from "./types";
import { UsageSection } from "./usage-section";
import { UsageWidgetOverview } from "./widget-overview";

// Day 8 of the window (2026-10-20) is the spike under test: 180M tokens, a reported cost, and a
// model mix (67% sol / 33% opus) that differs from the 30-day aggregate (39% / 61%) so the day
// panel's rows cannot be mistaken for the month rows below the chart.
const SPIKE_DAY = "2026-10-20";
const DAY_AFTER_SPIKE = "2026-10-21";

function buildHistory(): UsageDailyHistory {
  const days: string[] = [];
  const daily: UsageDailyHistory["daily"] = [];
  const start = Date.parse("2026-10-13T00:00:00Z");
  for (let i = 0; i < 30; i += 1) {
    const key = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    const spike = key === SPIKE_DAY;
    const solTokens = spike ? 120_000_000 : 10_000_000;
    const opusTokens = spike ? 60_000_000 : 20_000_000;
    days.push(key);
    daily.push({
      money: spike ? [0, 1.25] : [0, 0],
      paid: 0,
      tokens: [opusTokens, solTokens, 0, 0],
      modelTokens: [solTokens, opusTokens, 0],
    });
  }
  return {
    days,
    daily,
    models: [
      { name: "GPT-6.1-SOL", harness: "codex" },
      { name: "Opus 5.5", harness: "claude-code" },
    ],
  };
}

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 10, 11, 12).getTime());
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRegistriesRoot(container);
});
afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  await i18n.changeLanguage("en");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount30dCard() {
  act(() => root.render(<UsageHistoryCard histories={[buildHistory()]} scope="local" />));
  const view = within(container);
  const click = async (element: HTMLElement) => {
    await act(async () => {
      element.click();
    });
  };
  await click(view.getByTestId("usage-history-range-30"));
  const bar = (date: string) => view.getByRole("button", { name: new RegExp(date) });
  const detail = () => view.getByTestId("usage-history-day-detail");
  const noDetail = () => expect(view.queryByTestId("usage-history-day-detail")).toBeNull();
  return { view, bar, detail, noDetail, click };
}

it("opens with 30 daily bars and selects yesterday by local calendar date", async () => {
  vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 9, 21, 0, 5).getTime());
  await i18n.changeLanguage("zh-CN");
  act(() => root.render(<UsageHistoryCard histories={[buildHistory()]} scope="local" />));
  const view = within(container);
  expect(view.getByTestId("usage-history-range-30").getAttribute("aria-selected")).toBe("true");
  expect(view.getAllByTestId("usage-history-bars")).toHaveLength(1);
  await act(async () => view.getByTestId("usage-history-range-yesterday").click());
  expect(view.getByTestId("usage-history-scope").textContent).toContain("昨天");
  expect(view.getByTestId("usage-history-today-tokens").textContent).toBe("180M");
  expect(view.getAllByTestId(/^usage-history-bar-/)).toHaveLength(1);
  await act(async () => view.getByTestId("usage-history-bar-" + SPIKE_DAY).click());
  expect(view.getByTestId("usage-history-day-detail").textContent).toContain(SPIKE_DAY);
  await act(async () => view.getByTestId("usage-history-range-1").click());
  expect(view.getByTestId("usage-history-today-tokens").textContent).toBe("30M");
  expect(view.getByTestId("usage-history-bar-" + DAY_AFTER_SPIKE)).toBeTruthy();
});

it("keeps an unreported yesterday empty across a month boundary", async () => {
  vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 11, 1, 0, 5).getTime());
  act(() => root.render(<UsageHistoryCard histories={[buildHistory()]} scope="local" />));
  const view = within(container);
  await act(async () => view.getByTestId("usage-history-range-yesterday").click());
  expect(view.getByText("Yesterday · 2026-11-30")).toBeTruthy();
  expect(view.getByTestId("usage-history-today-tokens").textContent).toBe("—");
  expect(view.queryAllByTestId(/^usage-history-bar-/)).toHaveLength(0);
});

it("opens a tapped day's tokens, cost, and model mix, then closes", async () => {
  const { view, bar, detail, noDetail, click } = await mount30dCard();
  noDetail();
  await click(bar(SPIKE_DAY));
  expect(detail().textContent).toContain(SPIKE_DAY);
  expect(view.getByTestId("usage-history-day-tokens").textContent).toContain("180M");
  expect(view.getByTestId("usage-history-day-cost").textContent).toContain("Reported cost $1.25");
  expect(detail().textContent).toContain("GPT-6.1-SOL");
  expect(detail().textContent).toContain("(67%)");
  await click(view.getByRole("button", { name: "Close" }));
  noDetail();
});

it("switches to another tapped bar and collapses when that bar is tapped again", async () => {
  const { bar, detail, noDetail, click } = await mount30dCard();
  await click(bar(SPIKE_DAY));
  expect(detail().textContent).toContain(SPIKE_DAY);
  await click(bar(DAY_AFTER_SPIKE));
  expect(detail().textContent).toContain(DAY_AFTER_SPIKE);
  await click(bar(DAY_AFTER_SPIKE));
  noDetail();
});

it("labels the today bar's detail like the summary column does", async () => {
  const { view, bar, detail, click } = await mount30dCard();
  await click(bar("2026-11-11"));
  expect(detail().textContent).toContain("Today · 2026-11-11");
  expect(view.getByTestId("usage-history-day-tokens").textContent).toBeTruthy();
});

it("lists every model in the 30-day breakdown instead of folding the tail into Other", () => {
  const names = ["M7", "M6", "M5", "M4", "M3", "M2", "M1"];
  act(() =>
    root.render(
      <UsageHistoryCard
        histories={[
          {
            days: ["2026-11-11"],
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
        ]}
        scope="local"
      />,
    ),
  );
  const breakdown = within(container).getByTestId("usage-history-models").textContent;
  for (const name of names) {
    expect(breakdown).toContain(name);
  }
  expect(breakdown).not.toContain("Other");
});

it("switches time ranges, filters by computer/model/tool, and displays token composition", async () => {
  const days: string[] = [];
  const start = Date.parse("2026-10-23T00:00:00Z");
  for (let i = 0; i < 30; i += 1) {
    days.push(new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  }
  const lastDay = days[days.length - 1]!;
  vi.spyOn(Date, "now").mockReturnValue(new Date(lastDay + "T12:00:00").getTime());
  const macHistory: UsageDailyHistory = {
    days,
    daily: days.map((d) =>
      d === lastDay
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
    ),
    models: [
      { name: "Gemini 4 Neon (XHigh)", harness: "antigravity" },
      { name: "Opus 5.5", harness: "claude-code" },
    ],
  };
  const winHistory: UsageDailyHistory = {
    days,
    daily: days.map((d) =>
      d === lastDay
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
    ),
    models: [{ name: "GPT-6.2-ASTRA", harness: "codex" }],
  };

  act(() =>
    root.render(
      <UsageHistoryCard
        hostHistories={[
          { serverId: "mac", label: "MacBook Pro", color: "blue", dailyUsage: macHistory },
          { serverId: "win", label: "Windows PC", color: "emerald", dailyUsage: winHistory },
        ]}
        scope="all"
      />,
    ),
  );
  const view = within(container);
  const click = async (element: HTMLElement) => {
    await act(async () => {
      element.click();
    });
  };

  await click(view.getByTestId("usage-history-range-1"));
  // The Today (1d) combined view shows composition strip, host sub-filter chips, and today's breakdown
  expect(view.getByTestId("usage-history-range-1").getAttribute("aria-selected")).toBe("true");
  expect(view.getByTestId("usage-history-composition").textContent).toContain("Cache read");
  expect(view.getByTestId("usage-history-bars")).toBeTruthy();
  expect(view.getByTestId("usage-history-models").textContent).toContain("Gemini 4 Neon");
  expect(view.getByTestId("usage-history-models").textContent).not.toContain("(XHigh)");
  expect(view.getByTestId("usage-history-host-chips").textContent).toContain("MacBook Pro");
  expect(view.getByTestId("usage-history-host-chips").textContent).toContain("Windows PC");
  expect(view.getByTestId("usage-history-today-tokens").textContent).toBe("80M");

  // Switch to 30d range to see multi-day chart and family legend
  await click(view.getByTestId("usage-history-range-30"));
  expect(view.getByTestId("usage-history-chart-legend").textContent).toContain("GPT");
  expect(view.getByTestId("usage-history-chart-legend").textContent).toContain("Gemini");
  expect(view.getByTestId("usage-history-chart-legend").textContent).toContain("Claude");

  // Switch to 7d range
  await click(view.getByTestId("usage-history-range-7"));
  expect(view.getByTestId("usage-history-month-tokens").textContent).toBe("86M");

  // Solo Windows PC via computer chip
  await click(view.getByTestId("usage-history-host-chip-win"));
  expect(view.getByTestId("usage-history-month-tokens").textContent).toBe("50M");
  expect(view.getByTestId("usage-history-models").textContent).toContain("GPT-6.2-ASTRA");
  expect(view.getByTestId("usage-history-models").textContent).not.toContain("Opus 5.5");

  // Return to All computers
  await click(view.getByTestId("usage-history-host-chip-all"));
  expect(view.getByTestId("usage-history-month-tokens").textContent).toBe("86M");

  // Switch to Computers tab
  await click(view.getByTestId("usage-history-tab-hosts"));
  expect(view.getByTestId("usage-history-hosts").textContent).toContain("MacBook Pro");
  expect(view.getByTestId("usage-history-hosts").textContent).toContain("Windows PC");

  // Switch to Tools tab and filter to Antigravity
  await click(view.getByTestId("usage-history-tab-harnesses"));
  await click(view.getByTestId("usage-history-harness-row-antigravity"));
  expect(view.getByTestId("usage-history-filter-badge").textContent).toContain("Antigravity");
  expect(view.getByTestId("usage-history-month-tokens").textContent).toBe("20M");

  // Clear filter restores full total
  await click(view.getByTestId("usage-history-clear-filter"));
  expect(view.getByTestId("usage-history-month-tokens").textContent).toBe("86M");
});

const noopRefresh = () => {};
const stubDisplay: UsageDisplay = {
  displayAs: "remaining",
  setDisplayAs: () => {},
  isPinned: () => false,
  togglePin: () => {},
  arrange: (reports) => [...reports],
  arrangeCards: () => {},
  isCardOn: () => true,
  setCardOn: () => {},
  showAccountEmail: true,
  setShowAccountEmail: () => {},
  showAntigravityGpt: false,
  setShowAntigravityGpt: () => {},
};
const readyQuotaView: UsageView = {
  kind: "ready",
  isRefreshing: false,
  refreshFailed: false,
  reports: [
    {
      id: "claude:default",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: {},
      fetchedAt: "2026-11-30T00:00:00Z",
      report: {
        status: "available",
        windows: [{ id: "five_hour", label: "Session", usedPct: 31 }],
      },
    },
  ],
};

it("splits quota cards and token usage into separate tabs", async () => {
  container.style.width = "340px";
  vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 10, 11, 12).getTime());
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="local"
          title="套餐用量"
          view={readyQuotaView}
          dailyUsage={buildHistory()}
          display={stubDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );

  const view = within(container);
  const overview = view.getByTestId("usage-widget-overview");
  expect(overview.textContent).toContain("69%");
  expect(within(overview).queryByTestId("usage-overview-range")).toBeNull();
  expect(overview.textContent).not.toContain("token");
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);
  expect(
    overview.compareDocumentPosition(view.getByTestId("usage-view-tabs")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const quotaTab = view.getByTestId("usage-view-tab-quota");
  const usageTab = view.getByTestId("usage-view-tab-usage");
  expect(quotaTab.textContent).toBe("额度");
  expect(usageTab.textContent).toBe("使用情况");
  expect(quotaTab.getAttribute("aria-selected")).toBe("true");
  expect(view.getByTestId("usage-report-claude:default")).toBeTruthy();
  expect(view.queryByTestId("usage-history-card")).toBeNull();
  expect(view.queryByTestId("usage-history-bars")).toBeNull();

  await act(async () => {
    usageTab.click();
  });
  expect(view.getByTestId("usage-widget-overview")).toBe(overview);
  expect(usageTab.getAttribute("aria-selected")).toBe("true");
  expect(view.queryByTestId("usage-report-claude:default")).toBeNull();
  expect(view.getByTestId("usage-history-card")).toBeTruthy();
  expect(view.getAllByTestId("usage-history-bars")).toHaveLength(1);
  expect(view.getByTestId("usage-history-range-30").getAttribute("aria-selected")).toBe("true");
});

it("drills from project to session and switches cost, heatmap and quota forecast views", async () => {
  const history = buildHistory();
  const day = history.days.at(-1)!;
  history.insights = {
    collectedAt: Date.now(),
    months: [{ month: day.slice(0, 7), tokens: 100, uncached: 25 }],
    activity: [
      {
        day,
        hour: 9,
        harness: "codex",
        name: "GPT-5.4",
        session: "abcdef01",
        project: "sample-repo",
        tokens: 100,
        calls: 1,
        parts: [15, 10, 75, 0],
      },
    ],
  };
  const client = new QueryClient();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <UsageSection
          serverId="local"
          title="Usage"
          view={emptyQuotaView}
          dailyUsage={history}
          display={stubDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );
  const view = within(container);
  const click = async (id: string) => act(async () => view.getByTestId(id).click());
  await click("usage-view-tab-usage");
  expect(view.getByTestId("usage-heatmap")).toBeTruthy();
  expect(view.getByTestId("usage-hourly").textContent).toContain("API estimate");
  await click("usage-view-tab-sessions");
  await click("usage-net");
  expect(view.getByTestId("usage-ranking").textContent).toContain("25 Token");
  await click("ranking-projects");
  await act(async () => view.getByText("1. sample-repo").click());
  expect(view.getByTestId("usage-ranking").textContent).toContain("#abcdef01");
  await click("usage-view-tab-forecast");
  expect(view.getByTestId("usage-forecast")).toBeTruthy();
});

const emptyQuotaView: UsageView = {
  kind: "ready",
  reports: [],
  isRefreshing: false,
  refreshFailed: false,
};

it("shows history in the usage tab without an empty quota overview", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="local"
          title="Usage"
          view={emptyQuotaView}
          dailyUsage={buildHistory()}
          display={stubDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );
  const view = within(container);
  expect(view.queryByTestId("usage-widget-overview")).toBeNull();
  await act(async () => view.getByTestId("usage-view-tab-usage").click());
  expect(view.getByTestId("usage-history-card")).toBeTruthy();
  expect(view.getAllByTestId("usage-history-bars")).toHaveLength(1);
  expect(view.queryByTestId("usage-widget-overview")).toBeNull();
});

function makeMobileHost(modelTokens: number[]): UsageDailyHistory {
  return {
    days: ["2026-11-30"],
    daily: [
      {
        money: [0, 0, 0, 0],
        paid: 0,
        costAvailable: false,
        tokens: [0, modelTokens[1] ?? 0, 0, (modelTokens[0] ?? 0) + (modelTokens[2] ?? 0)],
        modelTokens: [...modelTokens, 0],
      },
    ],
    models: [
      { name: "Gemini 4 Carbon", harness: "antigravity" },
      { name: "GPT-6.2-ASTRA", harness: "codex" },
      { name: "Claude Opus 5.5", harness: "antigravity" },
    ],
  };
}

const mobileHostHistories = [
  {
    serverId: "mac",
    label: "Mac",
    dailyUsage: makeMobileHost([50_000_000, 20_000_000, 10_000_000]),
  },
  {
    serverId: "gd32",
    label: "GD32",
    dailyUsage: makeMobileHost([49_050_000, 25_000_000, 5_450_000]),
  },
  { serverId: "sg", label: "SG", dailyUsage: makeMobileHost([0, 10_000_000, 0]) },
  { serverId: "gdzz", label: "gdzz", dailyUsage: makeMobileHost([0, 10_290_000, 0]) },
];

it("displays full model names, tool badges, host lists, and Chinese unit hints without truncation on a 340px mobile card", async () => {
  vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 10, 30, 12).getTime());
  await i18n.changeLanguage("zh-CN");
  container.style.width = "340px";

  act(() =>
    root.render(
      <UsageHistoryCard hostHistories={mobileHostHistories} scope="all" showHostChips={false} />,
    ),
  );

  const modelsContainer = within(container).getByTestId("usage-history-models");
  expect(modelsContainer.textContent).toContain("Gemini 4 Carbon");
  expect(modelsContainer.textContent).toContain("Claude Opus 5.5");
  expect(modelsContainer.textContent).toContain("9905万");
  expect(modelsContainer.textContent).toContain("6529万");
  expect(modelsContainer.textContent).toContain("Mac, GD32, SG, gdzz");

  // Every text leaf inside the mobile model rows fits without CSS ellipsis clipping.
  const clippedNodes = Array.from(modelsContainer.querySelectorAll("*")).filter(
    (node) => node.childElementCount === 0 && node.scrollWidth > node.clientWidth + 1,
  );
  expect(clippedNodes).toEqual([]);
});

const multiWindowNowMs = new Date(2026, 11, 13, 15, 0).getTime();

const multiWindowView: UsageView = {
  kind: "ready",
  isRefreshing: false,
  refreshFailed: false,
  reports: [
    {
      id: "antigravity:default",
      sourceId: "antigravity",
      sourceLabel: "Antigravity",
      account: {},
      fetchedAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      successfulAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      report: {
        status: "available",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            shortLabel: "Gemini wk",
            durationSeconds: 604_800,
            remainingPct: 35,
            resetsAt: new Date(multiWindowNowMs + 68 * 3_600_000).toISOString(),
          },
          {
            id: "gemini-5h",
            label: "Gemini · 5h",
            shortLabel: "Gemini 5h",
            durationSeconds: 18_000,
            remainingPct: 93,
            resetsAt: new Date(multiWindowNowMs + 3.4 * 3_600_000).toISOString(),
          },
          {
            id: "3p-weekly",
            label: "Claude and GPT · Weekly",
            shortLabel: "Claude and GPT wk",
            durationSeconds: 604_800,
            remainingPct: 75,
            resetsAt: new Date(multiWindowNowMs + 81 * 3_600_000).toISOString(),
          },
        ],
      },
    },
    {
      id: "codex:default",
      sourceId: "codex",
      sourceLabel: "Codex",
      account: { label: "dev@example.com" },
      fetchedAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      successfulAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      report: {
        status: "available",
        planLabel: "pro",
        windows: [
          { id: "five_hour", label: "Session", remainingPct: 62 },
          { id: "weekly", label: "Weekly", remainingPct: 78 },
          {
            id: "review:weekly",
            label: "Review weekly",
            shortLabel: "Review wk",
            remainingPct: 11,
          },
        ],
      },
    },
  ],
};

const showGptDisplay: UsageDisplay = { ...stubDisplay, showAntigravityGpt: true };

it("splits Antigravity pools into two rows with 5h before weekly and renders bars for every window on a 340px card", async () => {
  container.style.width = "340px";
  vi.spyOn(Date, "now").mockReturnValue(multiWindowNowMs);
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="local"
          title="套餐用量"
          view={multiWindowView}
          dailyUsage={buildHistory()}
          display={showGptDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );

  const overview = within(container).getByTestId("usage-widget-overview");
  const text = overview.textContent ?? "";
  expect(text).toContain("Gemini");
  expect(text).toContain("Claude/GPT");
  expect(text).not.toContain("Claude and GPT");
  expect(text.indexOf("5h 93%")).toBeGreaterThan(-1);
  expect(text.indexOf("7d 35%")).toBeGreaterThan(text.indexOf("5h 93%"));
  expect(text).toContain("7d 75%");
  expect(text).toContain("3h 24m");
  expect(text).toContain("2d 20h");
  expect(text).not.toContain("会话");
  expect(text).not.toContain("每周");
  expect(text).not.toMatch(/\d+[天时分]/);
  expect(text).toContain("Review wk 11%");
  const bars = within(overview).getAllByTestId("usage-overview-bar");
  expect(bars).toHaveLength(6);
  const markers = within(overview).getAllByTestId("usage-overview-time");
  expect(markers).toHaveLength(3);
  const track = bars[0]!.getBoundingClientRect();
  const marker = markers[0]!.getBoundingClientRect();
  expect(track.width).toBeGreaterThan(32);
  expect(marker.height).toBeGreaterThan(track.height);
  expect((marker.left - track.left) / (track.width - marker.width)).toBeCloseTo(0.32, 1);
  const fill = within(bars[0]!).getByTestId("usage-overview-fill").getBoundingClientRect();
  expect(fill.width / track.width).toBeCloseTo(0.93, 1);
  expect(fill.right).toBeCloseTo(track.right, 0);
  const review = within(overview).getByText("Review wk 11%");
  expect(review.scrollWidth).toBeLessThanOrEqual(review.clientWidth + 1);
  // Server names are displayed alongside each row's metadata.
  expect(text).toContain("Gemini · local");
  expect(text).toContain("Claude/GPT · local");
  expect(text).toContain("pro · local");
  expect(text).toContain("dev@example.com");
  const weekly = within(overview).getByText("7d 35%").getBoundingClientRect();
  const session = within(overview).getByText("5h 93%").getBoundingClientRect();
  expect(weekly.top).toBeGreaterThanOrEqual(session.bottom);
  expect(weekly.left).toBeCloseTo(session.left, 0);
  expect(bars[2]!.getBoundingClientRect().left).toBeCloseTo(track.left, 0);
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);
});

const usedDisplay: UsageDisplay = { ...stubDisplay, displayAs: "used" };

it("fills the overview from the left when showing used quota", async () => {
  container.style.width = "612px";
  vi.spyOn(Date, "now").mockReturnValue(multiWindowNowMs);
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="local"
          title="套餐用量"
          view={multiWindowView}
          dailyUsage={buildHistory()}
          display={usedDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );
  const overview = within(container).getByTestId("usage-widget-overview");
  expect(overview.textContent).toContain("已使用");
  expect(overview.textContent).toContain("7d 65%");
  const bar = within(overview).getAllByTestId("usage-overview-bar")[1]!;
  const track = bar.getBoundingClientRect();
  const fill = within(bar).getByTestId("usage-overview-fill").getBoundingClientRect();
  expect(fill.width / track.width).toBeCloseTo(0.65, 1);
  expect(fill.left).toBeCloseTo(track.left, 0);
});

it("toggles account email visibility from the overview button while preserving server names", async () => {
  container.style.width = "340px";
  vi.spyOn(Date, "now").mockReturnValue(multiWindowNowMs);
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  function InteractiveOverview() {
    const [showAccountEmail, setShowAccountEmail] = useState(true);
    const display = useMemo<UsageDisplay>(
      () => ({
        ...stubDisplay,
        showAccountEmail,
        setShowAccountEmail,
      }),
      [showAccountEmail],
    );
    return (
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="mac-studio"
          title="套餐用量"
          view={multiWindowView}
          dailyUsage={buildHistory()}
          display={display}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>
    );
  }

  act(() => root.render(<InteractiveOverview />));
  const view = within(container);
  const overview = view.getByTestId("usage-widget-overview");
  const toggle = within(overview).getByTestId("usage-overview-email-toggle");

  // Default state shows emails and offers the hide-email button.
  expect(toggle.textContent).toContain("隐藏邮箱");
  expect(overview.textContent).toContain("dev@example.com");
  expect(overview.textContent).toContain("pro · mac-studio");
  expect(view.getByTestId("usage-report-codex:default").textContent).toContain("dev@example.com");

  await act(async () => {
    toggle.click();
  });
  expect(toggle.textContent).toContain("显示邮箱");
  expect(overview.textContent).not.toContain("dev@example.com");
  expect(overview.textContent).toContain("Codex");
  expect(overview.textContent).toContain("pro · mac-studio");
  expect(view.getByTestId("usage-report-codex:default").textContent).not.toContain(
    "dev@example.com",
  );
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);
});

it("keeps Antigravity accounts in the all-host overview when a manual reading expires or only GPT remains", async () => {
  container.style.width = "340px";
  const queryClient = new QueryClient();
  const account = (id: string, email: string, windowId?: string): UsageView => ({
    ...emptyQuotaView,
    reports: [
      {
        id: `antigravity:${id}`,
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: { label: email },
        refresh: "manual",
        fetchedAt: new Date(Date.now()).toISOString(),
        report: windowId
          ? { status: "available", windows: [{ id: windowId, label: windowId, usedPct: 100 }] }
          : { status: "not_fetched" },
      },
    ],
  });
  const views = [
    { host: { serverId: "a", label: "Mac" }, view: account("a", "shared@example.com") },
    {
      host: { serverId: "b", label: "Win" },
      view: account("b", "shared@example.com", "gemini-weekly"),
    },
    { host: { serverId: "c", label: "Linux" }, view: account("c", "expired@example.com") },
    {
      host: { serverId: "d", label: "Work" },
      view: account("d", "limited@example.com", "3p-weekly"),
    },
  ];
  const render = (display: UsageDisplay) =>
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <UsageWidgetOverview allHosts views={views} display={display} />
        </QueryClientProvider>,
      ),
    );
  render(stubDisplay);
  const overview = within(container).getByTestId("usage-widget-overview");
  expect(within(overview).getAllByText("shared@example.com")).toHaveLength(1);
  expect(within(overview).getByText("expired@example.com")).toBeTruthy();
  expect(within(overview).getByText("limited@example.com")).toBeTruthy();
  expect(within(overview).getAllByTestId("usage-overview-refresh-account")).toHaveLength(2);
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);
  render({ ...stubDisplay, showAntigravityGpt: true, showAccountEmail: false });
  expect(overview.textContent).not.toContain("@");
  expect(within(overview).getAllByTestId("usage-overview-refresh-account")).toHaveLength(1);
  await act(async () => within(overview).getByTestId("usage-overview-filter-chatgpt").click());
  expect(within(overview).queryByTestId("usage-overview-refresh-account")).toBeNull();
});

it("keeps stale Antigravity readings dimmed with their update timestamp instead of reverting to a button", async () => {
  await i18n.changeLanguage("zh-CN");
  const nowMs = Date.parse("2026-12-30T06:20:00Z");
  vi.spyOn(Date, "now").mockReturnValue(nowMs);
  const queryClient = new QueryClient();
  const staleFetchedAt = new Date(nowMs - 12 * 60_000).toISOString();
  const views = [
    {
      host: { serverId: "mac", label: "Mac" },
      view: {
        ...emptyQuotaView,
        reports: [
          {
            id: "antigravity:mac",
            sourceId: "antigravity",
            sourceLabel: "Antigravity",
            account: { label: "etqyucn@gmail.com" },
            refresh: "manual" as const,
            fetchedAt: staleFetchedAt,
            successfulAt: staleFetchedAt,
            report: {
              status: "available" as const,
              windows: [
                {
                  id: "gemini-5h",
                  label: "Gemini · 5h",
                  shortLabel: "Gemini 5h",
                  durationSeconds: 18_000,
                  remainingPct: 80,
                  resetsAt: new Date(nowMs + 2 * 3_600_000).toISOString(),
                },
                {
                  id: "gemini-weekly",
                  label: "Gemini · Weekly",
                  shortLabel: "Gemini wk",
                  durationSeconds: 604_800,
                  remainingPct: 65,
                  resetsAt: new Date(nowMs + 4 * 86_400_000).toISOString(),
                },
              ],
            },
          },
        ],
      },
    },
  ];
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageWidgetOverview
          allHosts
          views={views}
          display={stubDisplay}
          providerFilter="antigravity"
        />
      </QueryClientProvider>,
    ),
  );
  const overview = within(container).getByTestId("usage-widget-overview");
  expect(within(overview).queryByTestId("usage-overview-refresh-account")).toBeNull();
  expect(within(overview).getAllByTestId("usage-overview-bar")).toHaveLength(2);
  expect(overview.textContent).toContain("etqyucn@gmail.com");
  expect(overview.textContent).toContain("Gemini · Mac · 更新于 12分钟前");
});

it("lists offline and unavailable accounts across providers without inventing quotas", async () => {
  await i18n.changeLanguage("zh-CN");
  const client = new QueryClient();
  const base = {
    fetchedAt: new Date(Date.now()).toISOString(),
    report: { status: "not_fetched" as const },
    savedOnly: true as const,
  };
  const view: UsageView = {
    ...emptyQuotaView,
    reports: [
      {
        ...base,
        id: "claude:a",
        sourceId: "claude",
        sourceLabel: "Claude",
        account: { label: "claude@example.com" },
        lastSuccessful: {
          fetchedAt: base.fetchedAt,
          report: {
            status: "available",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 25 }],
          },
        },
      },
      {
        ...base,
        id: "codex:b",
        sourceId: "codex",
        sourceLabel: "Codex",
        account: { label: "codex@example.com" },
      },
      {
        ...base,
        id: "antigravity:c",
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        account: { label: "agy@example.com" },
        report: { status: "unavailable", problem: { kind: "rejected", status: 401 } },
      },
    ],
  };
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <UsageWidgetOverview
          allHosts
          views={[{ host: { serverId: "desk", label: "Desk", isConnected: false }, view }]}
          display={stubDisplay}
        />
      </QueryClientProvider>,
    ),
  );
  const overview = within(container).getByTestId("usage-widget-overview");
  for (const name of ["claude", "codex", "agy"])
    expect(overview.textContent).toContain(name + "@example.com");
  expect(overview.textContent).toContain("离线");
  expect(within(overview).getAllByTestId("usage-overview-bar")).toHaveLength(1);
  expect(within(overview).queryByTestId("usage-overview-refresh-account")).toBeNull();
  await act(async () => within(overview).getByTestId("usage-overview-filter-chatgpt").click());
  expect(overview.textContent).toContain("codex@example.com");
  expect(overview.textContent).not.toContain("claude@example.com");
});

it("hides Antigravity Claude/GPT quota by default and toggles visibility from the overview button", async () => {
  container.style.width = "340px";
  vi.spyOn(Date, "now").mockReturnValue(multiWindowNowMs);
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  function InteractiveOverview() {
    const [showAntigravityGpt, setShowAntigravityGpt] = useState(false);
    const display = useMemo<UsageDisplay>(
      () => ({
        ...stubDisplay,
        showAntigravityGpt,
        setShowAntigravityGpt,
      }),
      [showAntigravityGpt],
    );
    return (
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="GD"
          title="套餐用量"
          view={multiWindowView}
          dailyUsage={buildHistory()}
          display={display}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>
    );
  }

  act(() => root.render(<InteractiveOverview />));
  const view = within(container);
  const overview = view.getByTestId("usage-widget-overview");
  const toggle = within(overview).getByTestId("usage-overview-gpt-toggle");

  // Default state hides Antigravity Claude/GPT quota in both overview and card.
  expect(toggle.textContent).toContain("显示 GPT");
  expect(overview.textContent).toContain("Gemini · GD");
  expect(overview.textContent).not.toContain("Claude/GPT");
  expect(view.getByTestId("usage-report-antigravity:default").textContent).not.toContain(
    "Claude and GPT",
  );
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);

  await act(async () => {
    toggle.click();
  });
  expect(toggle.textContent).toContain("隐藏 GPT");
  expect(overview.textContent).toContain("Claude/GPT · GD");
  expect(view.getByTestId("usage-report-antigravity:default").textContent).toContain(
    "Claude and GPT",
  );
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);

  await act(async () => {
    toggle.click();
  });
  expect(toggle.textContent).toContain("显示 GPT");
  expect(overview.textContent).not.toContain("Claude/GPT");
});

const resetOrderView: UsageView = {
  kind: "ready",
  isRefreshing: false,
  refreshFailed: false,
  reports: [
    {
      id: "codex:late",
      sourceId: "codex",
      sourceLabel: "Codex",
      account: { label: "late@example.com" },
      fetchedAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      successfulAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      report: {
        status: "available",
        planLabel: "pro",
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            remainingPct: 98,
            resetsAt: new Date(multiWindowNowMs + 158 * 3_600_000).toISOString(),
          },
        ],
      },
    },
    {
      id: "claude:soon",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "soon@example.com" },
      fetchedAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      successfulAt: new Date(multiWindowNowMs - 30_000).toISOString(),
      report: {
        status: "available",
        planLabel: "Pro",
        windows: [
          {
            id: "five_hour",
            label: "Session",
            remainingPct: 0,
            resetsAt: new Date(multiWindowNowMs + 2.5 * 3_600_000).toISOString(),
          },
          {
            id: "weekly",
            label: "Weekly",
            remainingPct: 61,
            resetsAt: new Date(multiWindowNowMs + 16 * 3_600_000).toISOString(),
          },
        ],
      },
    },
  ],
};

it("sorts the quota overview by soonest weekly reset time by default", async () => {
  container.style.width = "340px";
  vi.spyOn(Date, "now").mockReturnValue(multiWindowNowMs);
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="mac"
          title="套餐用量"
          view={resetOrderView}
          dailyUsage={buildHistory()}
          display={stubDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );

  const overview = within(container).getByTestId("usage-widget-overview");
  expect(within(overview).queryByTestId("usage-overview-gpt-toggle")).toBeNull();
  const text = overview.textContent ?? "";
  expect(text.indexOf("soon@example.com")).toBeGreaterThan(-1);
  expect(text.indexOf("late@example.com")).toBeGreaterThan(text.indexOf("soon@example.com"));
});

const threeGroupView: UsageView = {
  kind: "ready",
  isRefreshing: false,
  refreshFailed: false,
  reports: [
    ...(multiWindowView.kind === "ready" ? multiWindowView.reports : []),
    ...(resetOrderView.kind === "ready" ? [resetOrderView.reports[1]!] : []),
  ],
};

it("filters quota overview and cards by Antigravity, ChatGPT, and Claude groups", async () => {
  container.style.width = "340px";
  vi.spyOn(Date, "now").mockReturnValue(multiWindowNowMs);
  await i18n.changeLanguage("zh-CN");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <UsageSection
          serverId="GD"
          title="套餐用量"
          view={threeGroupView}
          dailyUsage={buildHistory()}
          display={stubDisplay}
          onRefresh={noopRefresh}
        />
      </QueryClientProvider>,
    ),
  );

  const view = within(container);
  const overview = view.getByTestId("usage-widget-overview");

  // All group shows Antigravity, ChatGPT (Codex), and Claude.
  expect(overview.textContent).toContain("Antigravity");
  expect(overview.textContent).toContain("dev@example.com");
  expect(overview.textContent).toContain("soon@example.com");

  // Filter to Antigravity.
  await act(async () => {
    within(overview).getByTestId("usage-overview-filter-antigravity").click();
  });
  expect(overview.textContent).toContain("Gemini · GD");
  expect(overview.textContent).not.toContain("dev@example.com");
  expect(overview.textContent).not.toContain("soon@example.com");
  expect(view.queryByTestId("usage-report-antigravity:default")).not.toBeNull();
  expect(view.queryByTestId("usage-report-codex:default")).toBeNull();
  expect(view.queryByTestId("usage-report-claude:soon")).toBeNull();

  // Filter to ChatGPT (Codex).
  await act(async () => {
    within(overview).getByTestId("usage-overview-filter-chatgpt").click();
  });
  expect(overview.textContent).toContain("dev@example.com");
  expect(overview.textContent).not.toContain("Gemini · GD");
  expect(overview.textContent).not.toContain("soon@example.com");
  expect(within(overview).queryByTestId("usage-overview-gpt-toggle")).toBeNull();
  expect(view.queryByTestId("usage-report-codex:default")).not.toBeNull();
  expect(view.queryByTestId("usage-report-antigravity:default")).toBeNull();

  // Filter to Claude.
  await act(async () => {
    within(overview).getByTestId("usage-overview-filter-claude").click();
  });
  expect(overview.textContent).toContain("soon@example.com");
  expect(overview.textContent).not.toContain("dev@example.com");
  expect(overview.textContent).not.toContain("Gemini · GD");
  expect(view.queryByTestId("usage-report-claude:soon")).not.toBeNull();
  expect(view.queryByTestId("usage-report-codex:default")).toBeNull();

  // Reset to All.
  await act(async () => {
    within(overview).getByTestId("usage-overview-filter-all").click();
  });
  expect(overview.textContent).toContain("Gemini · GD");
  expect(overview.textContent).toContain("dev@example.com");
  expect(overview.textContent).toContain("soon@example.com");
  expect(overview.scrollWidth).toBeLessThanOrEqual(overview.clientWidth);
});
