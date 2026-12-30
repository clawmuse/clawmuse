import { describe, expect, it, vi } from "vitest";
import { MutableDaemonConfigSchema, type MutableGoalsConfig } from "@getpaseo/protocol/messages";
import { openGoalsExecutorForm } from "./goals-executor-form";

function makeConfig(goals?: Partial<MutableGoalsConfig>) {
  return MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    goals: {
      enabled: false,
      planner: "claude",
      executor: "claude",
      verifierAgent: null,
      isolation: "worktree",
      maxConcurrentRuns: 1,
      ...goals,
    },
  });
}

describe("goals executor host settings form", () => {
  it("normalizes defaults when goals config is omitted", () => {
    const form = openGoalsExecutorForm({
      initial: undefined,
      patch: vi.fn(async () => makeConfig()),
    });
    expect(form.getState()).toEqual({
      enabled: false,
      planner: "claude",
      executor: "claude",
      verifierAgent: null,
      isolation: "worktree",
      maxConcurrentRuns: 1,
      save: { status: "idle" },
    });
  });

  it("patches enabled, planner, executor, verifier, isolation, and maxConcurrentRuns live", async () => {
    let current = makeConfig();
    const patch = vi.fn(async (input: { goals?: Partial<MutableGoalsConfig> }) => {
      current = makeConfig({ ...current.goals, ...input.goals });
      return current;
    });
    const form = openGoalsExecutorForm({ initial: current.goals, patch });

    form.setEnabled(true);
    expect(form.getState().save.status).toBe("saving");
    expect(form.getState().enabled).toBe(true);
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { enabled: true } });
    expect(form.getState().save.status).toBe("idle");

    form.setPlanner("claude", "haiku");
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { planner: "claude/haiku" } });
    expect(form.getState().planner).toBe("claude/haiku");

    form.setExecutor("codex", "gpt-5.4");
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { executor: "codex/gpt-5.4" } });
    expect(form.getState().executor).toBe("codex/gpt-5.4");

    form.setVerifierAgent("antigravity", "");
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { verifierAgent: "antigravity" } });
    expect(form.getState().verifierAgent).toBe("antigravity");

    form.clearVerifierAgent();
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { verifierAgent: null } });
    expect(form.getState().verifierAgent).toBeNull();

    form.setIsolation("local");
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { isolation: "local" } });
    expect(form.getState().isolation).toBe("local");

    form.setMaxConcurrentRuns(4);
    await Promise.resolve();
    expect(patch).toHaveBeenLastCalledWith({ goals: { maxConcurrentRuns: 4 } });
    expect(form.getState().maxConcurrentRuns).toBe(4);
  });

  it("ignores out-of-range concurrency values and no-op writes", () => {
    const patch = vi.fn(async () => makeConfig());
    const form = openGoalsExecutorForm({
      initial: makeConfig({ maxConcurrentRuns: 2 }).goals,
      patch,
    });

    form.setMaxConcurrentRuns(0);
    form.setMaxConcurrentRuns(9);
    form.setMaxConcurrentRuns(2.5);
    form.setMaxConcurrentRuns(2);
    form.setEnabled(false);
    form.clearVerifierAgent();

    expect(patch).not.toHaveBeenCalled();
  });

  it("rolls back optimistic changes and exposes an error when saving fails or host disconnects", async () => {
    const failingPatch = vi.fn(async () => {
      throw new Error("Invalid provider target");
    });
    const form = openGoalsExecutorForm({
      initial: makeConfig({ enabled: false, maxConcurrentRuns: 1 }).goals,
      patch: failingPatch,
    });

    form.setEnabled(true);
    await Promise.resolve();
    expect(form.getState().enabled).toBe(false);
    expect(form.getState().save).toEqual({
      status: "error",
      message: "Invalid provider target",
    });

    const disconnectedForm = openGoalsExecutorForm({
      initial: makeConfig({ maxConcurrentRuns: 1 }).goals,
      patch: vi.fn(async () => undefined),
      disconnectedMessage: "Host offline",
    });
    disconnectedForm.setMaxConcurrentRuns(3);
    await Promise.resolve();
    expect(disconnectedForm.getState().maxConcurrentRuns).toBe(1);
    expect(disconnectedForm.getState().save).toEqual({
      status: "error",
      message: "Host offline",
    });
  });

  it("syncs external daemon config updates and stops notifying after close", () => {
    const listener = vi.fn();
    const form = openGoalsExecutorForm({
      initial: makeConfig().goals,
      patch: vi.fn(async () => makeConfig()),
    });
    form.subscribe(listener);

    form.applySettings({
      enabled: true,
      planner: "claude/haiku",
      executor: "codex/gpt-5.4",
      verifierAgent: "claude/sonnet",
      isolation: "local",
      maxConcurrentRuns: 5,
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(form.getState()).toMatchObject({
      enabled: true,
      planner: "claude/haiku",
      executor: "codex/gpt-5.4",
      verifierAgent: "claude/sonnet",
      isolation: "local",
      maxConcurrentRuns: 5,
    });

    form.close();
    form.applySettings({
      enabled: false,
      planner: "claude",
      executor: "claude",
      verifierAgent: null,
      isolation: "worktree",
      maxConcurrentRuns: 1,
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
