import { describe, expect, it } from "vitest";
import { accountForecasts } from "./forecast";
import { usagePace } from "./pace";
import type { UsageWindow } from "./types";

const day = "2026-11-20T";
const reading = (time: string) => `${day}${time}:00.000Z`;
const window: UsageWindow = {
  id: "five_hour",
  label: "Session",
  durationSeconds: 18_000,
  usedPct: 65,
  resetsAt: reading("15:00"),
};

describe("usage pace", () => {
  it("uses recent readings within one reset and never recommends cached, offline or depleted accounts", () => {
    const now = Date.parse(reading("12:00"));
    const row = (id: string, usedPct: number) => ({
      id,
      account: { label: id + "@test" },
      sourceId: "codex",
      sourceLabel: "Codex",
      fetchedAt: reading("12:00"),
      quotaHistory: [{ at: now - 1800000, reset: window.resetsAt!, id: window.id, used: 0 }],
      report: { status: "available" as const, windows: [{ ...window, usedPct }] },
    });
    const live = {
      host: { serverId: "a", isConnected: true, supportsUsage: true, label: "Host" },
      view: {
        kind: "ready" as const,
        refreshFailed: false,
        isRefreshing: false,
        reports: [
          row("safe", 3),
          row("fast", 20),
          row("stop", 100),
          { ...row("old", 1), savedOnly: true as const },
        ],
      },
    };
    const results = accountForecasts(
      [
        live,
        {
          host: { ...live.host, isConnected: false, serverId: "b" },
          view: { ...live.view, reports: [row("offline", 1), row("safe", 1)] },
        },
      ],
      now,
    );
    expect(results).toHaveLength(5);
    expect(results.filter((r) => r.recommended).map((r) => r.entry.id)).toEqual(["safe"]);
    expect(results.find((r) => r.entry.id === "fast")?.windows[0]?.pace).toEqual({
      kind: "runsOut",
      at: reading("14:00"),
    });
    expect(accountForecasts([live], now + 3600000).every((r) => !r.recommended)).toBe(true);
  });
  it("projects the limit from the sample time and keeps it fixed between readings", () => {
    const sampledAt = reading("12:00");
    const estimate = { kind: "runsOut", at: `${day}13:04:36.923Z` };
    expect(usagePace(window, sampledAt, Date.parse(sampledAt))).toEqual(estimate);
    expect(usagePace(window, sampledAt, Date.parse(reading("12:30")))).toEqual(estimate);
  });

  it("updates after a later reading and works with a remaining percentage", () => {
    const close = reading("13:30");
    const safe = reading("14:00");
    expect(usagePace(window, close, Date.parse(close))).toEqual({ kind: "tight" });
    expect(
      usagePace({ ...window, usedPct: undefined, remainingPct: 35 }, safe, Date.parse(safe)),
    ).toEqual({ kind: "onTrack" });
  });

  it("projects a weekly window after 100 minutes when 6% is already used", () => {
    const sampledAt = "2026-11-21T10:28:17.000Z";
    const weekly: UsageWindow = {
      id: "gemini-weekly",
      label: "Gemini · Weekly",
      durationSeconds: 604_800,
      usedPct: 6,
      resetsAt: "2026-11-28T08:48:17.000Z",
    };
    expect(usagePace(weekly, sampledAt, Date.parse("2026-11-21T10:33:03Z"))).toEqual({
      kind: "runsOut",
      at: "2026-11-22T12:34:57.000Z",
    });
  });

  it("only forecasts with timing and an active, usable reading", () => {
    const sampledAt = reading("12:00");
    const now = Date.parse(sampledAt);
    expect(usagePace({ ...window, durationSeconds: undefined }, sampledAt, now)).toEqual({
      kind: "unknown",
    });
    expect(usagePace(window, null, now)).toEqual({ kind: "unknown" });
    expect(usagePace(window, reading("10:01"), now)).toEqual({ kind: "unknown" });
    expect(usagePace(window, sampledAt, Date.parse(window.resetsAt!))).toEqual({ kind: "unknown" });
    expect(usagePace({ ...window, usedPct: 100 }, sampledAt, now)).toEqual({ kind: "reached" });
  });
});
