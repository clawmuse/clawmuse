import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { nextStripReset, resolveAgentUsageStrip } from "./strip";
import type { UsageReportEntry, UsageWindow } from "./types";

const NOW = Date.parse("2026-07-19T00:00:00.000Z");
const inHours = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

function report(input: {
  sourceId: string;
  sourceLabel: string;
  windows: UsageWindow[];
}): UsageReportEntry {
  return {
    id: `${input.sourceId}:default`,
    account: {},
    fetchedAt: "2026-07-18T23:57:00.000Z",
    sourceId: input.sourceId,
    sourceLabel: input.sourceLabel,
    report: { status: "available", windows: input.windows },
  };
}

const claude = report({
  sourceId: "claude",
  sourceLabel: "Claude",
  windows: [
    {
      id: "five_hour",
      label: "Session",
      shortLabel: "5h",
      summary: true,
      usedPct: 28,
      resetsAt: inHours(2.5),
    },
    {
      id: "weekly",
      label: "Weekly",
      shortLabel: "wk",
      summary: true,
      usedPct: 95,
      resetsAt: inHours(140),
    },
    { id: "weekly_opus", label: "Opus · Weekly", shortLabel: "Opus wk", usedPct: 10 },
  ],
});

describe("resolveAgentUsageStrip", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
  });

  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("shows the summary windows with what is left and when each resets", () => {
    expect(resolveAgentUsageStrip({ reports: [claude], displayAs: "remaining", now: NOW })).toEqual(
      [
        {
          key: "claude:default",
          sourceLabel: null,
          windows: [
            {
              key: "five_hour",
              name: "5小时",
              percentText: "剩余 72%",
              resetText: "2h 30m 后重置",
              tone: "default",
            },
            {
              key: "weekly",
              name: "周",
              percentText: "剩余 5%",
              resetText: "5d 20h 后重置",
              tone: "danger",
            },
          ],
        },
      ],
    );
  });

  it("drops expired five-hour values even on a failed refresh, keeping the weekly window", () => {
    if (claude.report.status !== "available") throw new Error("Expected a successful fixture");
    const failed: UsageReportEntry = {
      ...claude,
      report: { status: "error", error: "offline" },
      lastSuccessful: { fetchedAt: claude.fetchedAt, report: claude.report },
    };
    for (const entry of [claude, failed]) {
      const [account] = resolveAgentUsageStrip({
        reports: [entry],
        displayAs: "used",
        now: Date.parse(inHours(2.5)),
      });
      expect(account?.windows.map((window) => window.key)).toEqual(["weekly"]);
    }
  });

  it("dates manual readings, retains stale percentages in muted tone, and clears expired stops", () => {
    const agy: UsageReportEntry = {
      ...report({
        sourceId: "antigravity",
        sourceLabel: "Antigravity",
        windows: [
          {
            id: "gemini-weekly",
            label: "Gemini wk",
            summary: true,
            usedPct: 84.6,
            resetsAt: inHours(2),
          },
          {
            id: "3p-weekly",
            label: "Claude/GPT wk",
            summary: true,
            usedPct: 100,
            resetsAt: inHours(3),
          },
        ],
      }),
      refresh: "manual",
      successfulAt: inHours(0),
    };
    function strip(now: number, entry = agy) {
      return resolveAgentUsageStrip({ reports: [entry], displayAs: "used", now })[0];
    }
    expect(strip(NOW)?.windows[0]).toMatchObject({ percentText: "已用 85%", tone: "warning" });
    expect(strip(NOW + 5 * 60_000)?.manual?.updatedText).toBe("上次更新于 5分钟前");
    expect(strip(NOW + 5 * 60_000)?.windows.map((w) => [w.percentText, w.tone])).toEqual([
      ["已用 85%", "default"],
      ["已用 100%", "danger"],
    ]);
    expect(strip(Date.parse(inHours(3)))?.windows.map((w) => w.percentText)).toEqual(["已用 85%"]);
    expect(strip(NOW, { ...agy, report: { status: "not_fetched" } })?.manual).toBeDefined();
    if (agy.report.status !== "available") throw new Error("Expected a successful fixture");
    const failed: UsageReportEntry = {
      ...agy,
      fetchedAt: inHours(1),
      report: { status: "error", error: "offline" },
      lastSuccessful: { fetchedAt: inHours(0), report: agy.report },
    };
    expect(strip(Date.parse(inHours(1)), failed)?.windows[0]).toMatchObject({
      percentText: "已用 85%",
      tone: "default",
    });
    expect(nextStripReset([{ ...claude, refresh: "manual" }])).toBe(Infinity);
  });

  it("shows an exhausted manual short window even when the weekly summary has room", () => {
    const agy = report({
      sourceId: "antigravity",
      sourceLabel: "Antigravity",
      windows: [
        { id: "gemini-5h", label: "Gemini 5h", remainingPct: 0, resetsAt: inHours(1) },
        { id: "gemini-weekly", label: "Gemini wk", summary: true, usedPct: 65 },
      ],
    });
    const [account] = resolveAgentUsageStrip({
      reports: [{ ...agy, refresh: "manual" }],
      displayAs: "remaining",
      now: NOW,
    });
    expect(account?.windows.map((w) => w.percentText)).toEqual(["剩余 0%", "剩余 35%"]);
  });

  it("shows every measured window when the source marks no summary", () => {
    const codex = report({
      sourceId: "codex",
      sourceLabel: "Codex",
      windows: [
        { id: "unknown_primary", label: "Primary limit", shortLabel: "", usedPct: 40 },
        { id: "credits", label: "Credits" },
      ],
    });
    const [account] = resolveAgentUsageStrip({ reports: [codex], displayAs: "used", now: NOW });
    expect(account?.windows.map((window) => [window.name, window.percentText])).toEqual([
      ["Primary limit", "已用 40%"],
    ]);
  });

  it("keeps a failed poll's last successful numbers", () => {
    const failed: UsageReportEntry = {
      ...claude,
      fetchedAt: "2026-07-19T00:00:00.000Z",
      report: { status: "error", error: "HTTP 500" },
      lastSuccessful: { fetchedAt: "2026-07-18T22:00:00.000Z", report: claude.report as never },
    };
    const [account] = resolveAgentUsageStrip({
      reports: [failed],
      displayAs: "remaining",
      now: NOW,
    });
    const [lastSuccessful] = resolveAgentUsageStrip({
      reports: [claude],
      displayAs: "remaining",
      now: NOW,
    });
    expect(account?.windows).toEqual(lastSuccessful?.windows);
  });

  it("names the source only when the agent reports more than one account", () => {
    const other = report({
      sourceId: "zai",
      sourceLabel: "Z.AI",
      windows: [{ id: "five_hour", label: "Session", summary: true, usedPct: 1 }],
    });
    const accounts = resolveAgentUsageStrip({
      reports: [claude, other],
      displayAs: "remaining",
      now: NOW,
    });
    expect(accounts.map((account) => account.sourceLabel)).toEqual(["Claude", "Z.AI"]);
  });

  it("leaves out an account with nothing measured", () => {
    const empty: UsageReportEntry = { ...claude, report: { status: "error", error: "down" } };
    expect(resolveAgentUsageStrip({ reports: [empty], displayAs: "remaining", now: NOW })).toEqual(
      [],
    );
  });
});
