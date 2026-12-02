import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { within } from "@testing-library/dom";
import type { UsageDailyHistory } from "@getpaseo/protocol/messages";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { UsageDisplay } from "./display";
import { UsageHistoryCard } from "./history-card";
import type { UsageView } from "./types";
import { UsageSection } from "./usage-section";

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
  await i18n.changeLanguage("en");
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

it("defaults to Today without rendering a single-bar chart, and switches to 30d", async () => {
  await i18n.changeLanguage("zh-CN");
  act(() => root.render(<UsageHistoryCard histories={[buildHistory()]} scope="local" />));
  const view = within(container);
  expect(view.getByTestId("usage-history-range-1").getAttribute("aria-selected")).toBe("true");
  expect(view.getByTestId("usage-history-scope").textContent).toContain("今天");
  expect(view.getByTestId("usage-history-today-tokens").textContent).toBe("30M");
  expect(view.queryByTestId("usage-history-bars")).toBeNull();
  expect(view.queryByTestId("usage-history-month-tokens")).toBeNull();

  await act(async () => {
    view.getByTestId("usage-history-range-30").click();
  });
  expect(view.getByTestId("usage-history-range-30").getAttribute("aria-selected")).toBe("true");
  expect(view.getByTestId("usage-history-bars")).toBeTruthy();
  expect(view.getByTestId("usage-history-month-tokens").textContent).toBeTruthy();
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

  // Initial Today (1d) combined view shows composition strip, host sub-filter chips, and today's breakdown
  expect(view.getByTestId("usage-history-range-1").getAttribute("aria-selected")).toBe("true");
  expect(view.getByTestId("usage-history-composition").textContent).toContain("Cache read");
  expect(view.queryByTestId("usage-history-bars")).toBeNull();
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
  displayAs: "used",
  setDisplayAs: () => {},
  isPinned: () => false,
  togglePin: () => {},
  arrange: (reports) => [...reports],
  arrangeCards: () => {},
  isCardOn: () => true,
  setCardOn: () => {},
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
  const quotaTab = view.getByTestId("usage-view-tab-quota");
  const usageTab = view.getByTestId("usage-view-tab-usage");
  expect(quotaTab.textContent).toBe("额度");
  expect(usageTab.textContent).toBe("使用情况");
  expect(quotaTab.getAttribute("aria-selected")).toBe("true");
  expect(view.getByTestId("usage-report-claude:default")).toBeTruthy();
  expect(view.queryByTestId("usage-history-card")).toBeNull();

  await act(async () => {
    usageTab.click();
  });
  expect(usageTab.getAttribute("aria-selected")).toBe("true");
  expect(view.queryByTestId("usage-report-claude:default")).toBeNull();
  expect(view.getByTestId("usage-history-card")).toBeTruthy();
  expect(view.getByTestId("usage-history-range-1").getAttribute("aria-selected")).toBe("true");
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
