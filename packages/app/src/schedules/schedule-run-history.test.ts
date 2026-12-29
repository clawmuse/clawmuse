import type { ScheduleRun, ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { describe, expect, it, vi } from "vitest";
import {
  formatScheduleRunDuration,
  readScheduleRuns,
  resolveScheduleHistoryCopy,
  resolveScheduleRunSessionTarget,
  sortScheduleRunsNewestFirst,
  summarizeScheduleRunOutput,
} from "./schedule-run-history";

const BASE_RUN: ScheduleRun = {
  id: "run-1",
  scheduledFor: "2026-12-29T08:00:00.000Z",
  startedAt: "2026-12-29T08:00:02.000Z",
  endedAt: "2026-12-29T08:00:18.000Z",
  status: "succeeded",
  agentId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "ws-1",
  output: "Checked repository status and pushed report.",
  error: null,
};

const NEW_AGENT_SCHEDULE: ScheduleSummary = {
  id: "sched-1",
  name: "Morning digest",
  prompt: "Summarize repo activity",
  cadence: { type: "cron", expression: "0 8 * * *" },
  target: {
    type: "new-agent",
    config: { provider: "claude", cwd: "/repo/clawmuse" },
  },
  status: "active",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: "2026-12-30T08:00:00.000Z",
  lastRunAt: "2026-12-29T08:00:02.000Z",
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};

const HEARTBEAT_SCHEDULE: ScheduleSummary = {
  ...NEW_AGENT_SCHEDULE,
  id: "sched-heartbeat",
  target: {
    type: "agent",
    agentId: "22222222-2222-4222-8222-222222222222",
  },
};

describe("schedule-run-history", () => {
  it("reads runs via scheduleLogs and sorts newest-first", async () => {
    const older: ScheduleRun = {
      ...BASE_RUN,
      id: "run-old",
      startedAt: "2026-12-28T08:00:00.000Z",
    };
    const newer: ScheduleRun = {
      ...BASE_RUN,
      id: "run-new",
      startedAt: "2026-12-29T09:30:00.000Z",
    };
    const scheduleLogs = vi.fn().mockResolvedValue({
      requestId: "req-1",
      runs: [older, newer],
      error: null,
    });
    const scheduleInspect = vi.fn();

    const runs = await readScheduleRuns({ scheduleLogs, scheduleInspect }, "sched-1");

    expect(scheduleLogs).toHaveBeenCalledWith({ id: "sched-1" });
    expect(scheduleInspect).not.toHaveBeenCalled();
    expect(runs.map((run) => run.id)).toEqual(["run-new", "run-old"]);
  });

  it("falls back to scheduleInspect when scheduleLogs fails", async () => {
    const scheduleLogs = vi.fn().mockRejectedValue(new Error("unsupported rpc"));
    const scheduleInspect = vi.fn().mockResolvedValue({
      requestId: "req-2",
      schedule: { ...NEW_AGENT_SCHEDULE, runs: [BASE_RUN] },
      error: null,
    });

    const runs = await readScheduleRuns({ scheduleLogs, scheduleInspect }, "sched-1");

    expect(scheduleLogs).toHaveBeenCalledWith({ id: "sched-1" });
    expect(scheduleInspect).toHaveBeenCalledWith({ id: "sched-1" });
    expect(runs).toEqual([BASE_RUN]);
  });

  it("throws the primary error when both scheduleLogs and scheduleInspect fail", async () => {
    const scheduleLogs = vi.fn().mockResolvedValue({
      requestId: "req-1",
      runs: [],
      error: "Schedule not found",
    });
    const scheduleInspect = vi.fn().mockResolvedValue({
      requestId: "req-2",
      schedule: null,
      error: "Not found",
    });

    await expect(readScheduleRuns({ scheduleLogs, scheduleInspect }, "missing")).rejects.toThrow(
      "Schedule not found",
    );
  });

  it("summarizes multiline run output and truncates overly long content", () => {
    expect(summarizeScheduleRunOutput(null)).toBeNull();
    expect(summarizeScheduleRunOutput("   \n\t  ")).toBeNull();
    expect(summarizeScheduleRunOutput("Line 1\n\n  Line 2\tLine 3")).toBe("Line 1 Line 2 Line 3");

    const longText = "a".repeat(300);
    const summary = summarizeScheduleRunOutput(longText, 24);
    expect(summary).toHaveLength(24);
    expect(summary?.endsWith("…")).toBe(true);
  });

  it("formats elapsed duration across sub-second, second, minute, and hour ranges", () => {
    expect(formatScheduleRunDuration("2026-12-29T08:00:00.000Z", null)).toBeNull();
    expect(formatScheduleRunDuration("2026-12-29T08:00:00.000Z", "2026-12-29T08:00:00.400Z")).toBe(
      "<1s",
    );
    expect(formatScheduleRunDuration("2026-12-29T08:00:00.000Z", "2026-12-29T08:00:42.000Z")).toBe(
      "42s",
    );
    expect(formatScheduleRunDuration("2026-12-29T08:00:00.000Z", "2026-12-29T08:03:05.000Z")).toBe(
      "3m 5s",
    );
    expect(formatScheduleRunDuration("2026-12-29T08:00:00.000Z", "2026-12-29T09:15:00.000Z")).toBe(
      "1h 15m",
    );
  });

  it("resolves session targets from run metadata or falls back to heartbeat target agent", () => {
    expect(resolveScheduleRunSessionTarget(BASE_RUN, NEW_AGENT_SCHEDULE)).toEqual({
      agentId: BASE_RUN.agentId,
      workspaceId: "ws-1",
    });

    expect(
      resolveScheduleRunSessionTarget({ agentId: null, workspaceId: null }, NEW_AGENT_SCHEDULE),
    ).toBeNull();

    expect(
      resolveScheduleRunSessionTarget(
        { agentId: null, workspaceId: "ws-heartbeat" },
        HEARTBEAT_SCHEDULE,
      ),
    ).toEqual({
      agentId: "22222222-2222-4222-8222-222222222222",
      workspaceId: "ws-heartbeat",
    });
  });

  it("sorts runs without mutating the input array and selects localized labels", () => {
    const input: ScheduleRun[] = [
      { ...BASE_RUN, id: "a", startedAt: "2026-12-27T00:00:00.000Z" },
      { ...BASE_RUN, id: "b", startedAt: "2026-12-29T00:00:00.000Z" },
    ];
    const sorted = sortScheduleRunsNewestFirst(input);
    expect(sorted.map((item) => item.id)).toEqual(["b", "a"]);
    expect(input.map((item) => item.id)).toEqual(["a", "b"]);

    expect(resolveScheduleHistoryCopy("zh-CN").openSession).toBe("查看会话");
    expect(resolveScheduleHistoryCopy("zh-TW").openSession).toBe("開啟會話");
    expect(resolveScheduleHistoryCopy("en-US").openSession).toBe("Open session");
  });
});
