import { describe, expect, test } from "vitest";
import type { EvolutionCard, EvolutionSnapshot } from "../shared/contracts.js";
import { applyOptimisticCardDecision, revertOptimisticCardDecision } from "./optimistic.js";

function makeCard(overrides: Partial<EvolutionCard> = {}): EvolutionCard {
  return {
    id: "card-1",
    kind: "finding",
    status: "pending",
    severity: "high",
    category: "ux",
    projectKey: "/repo/a",
    projectName: "Repo A",
    workspaceId: null,
    sourceAgentId: null,
    dispatchedAgentId: null,
    title: "点击修复按钮后卡顿",
    summary: "需要立即返回并在后台处理",
    reproSteps: [],
    suggestedFix: null,
    acceptance: null,
    discardReason: null,
    discardNote: null,
    evidence: {
      branch: null,
      commitSha: null,
      changedFiles: [],
      diffStat: null,
      previewUrl: null,
      checks: [],
      artifacts: [],
    },
    critic: null,
    proposedRule: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

function makeSnapshot(cards: EvolutionCard[]): EvolutionSnapshot {
  return {
    revision: 1,
    cards,
    rules: [],
    skills: [],
    revisions: [],
    metrics: {
      pendingCount: 3,
      reworkingCount: 0,
      activeRuleCount: 0,
      totalRuleInjections: 0,
      criticPassCount: 0,
      criticFailCount: 0,
      criticPassRate: null,
      findingAcceptedCount: 0,
      findingDiscardedCount: 0,
      findingAcceptRate: null,
      autoReworksTriggered: 0,
      lastDreamAt: null,
    },
    projects: [
      {
        projectKey: "/repo/a",
        projectName: "Repo A",
        rootPath: "/repo/a",
        pendingCount: 1,
        activeRuleCount: 0,
        lastDogfoodAt: null,
      },
      {
        projectKey: "/repo/b",
        projectName: "Repo B",
        rootPath: "/repo/b",
        pendingCount: 2,
        activeRuleCount: 0,
        lastDogfoodAt: null,
      },
    ],
    activeJobs: [],
  };
}

describe("product-evolution optimistic card decisions", () => {
  test("dispatch updates status, counts, and adds an optimistic background job without touching other projects", () => {
    const cardA = makeCard();
    const snapshot = makeSnapshot([cardA]);

    const next = applyOptimisticCardDecision(
      snapshot,
      { cardId: "card-1", action: "dispatch" },
      "optimistic-dispatch-card-1",
      2_000,
    );

    expect(next.cards[0]?.status).toBe("dispatched");
    expect(next.metrics.pendingCount).toBe(2);
    expect(next.projects[0]?.pendingCount).toBe(0);
    expect(next.projects[1]?.pendingCount).toBe(2);
    expect(next.activeJobs).toHaveLength(1);
    expect(next.activeJobs[0]).toMatchObject({
      id: "optimistic-dispatch-card-1",
      kind: "dispatch",
      projectKey: "/repo/a",
    });

    const reverted = revertOptimisticCardDecision(next, cardA, "optimistic-dispatch-card-1");
    expect(reverted.cards[0]).toEqual(cardA);
    expect(reverted.metrics.pendingCount).toBe(3);
    expect(reverted.projects[0]?.pendingCount).toBe(1);
    expect(reverted.projects[1]?.pendingCount).toBe(2);
    expect(reverted.activeJobs).toHaveLength(0);
  });

  test("resume and rework on review cards update reworkingCount without changing triage pendingCount", () => {
    const cardA = makeCard({ id: "card-1", kind: "review", title: "已修复 · 修间距" });
    const cardB = makeCard({ id: "card-2", projectKey: "/repo/b", projectName: "Repo B" });
    const snapshot = makeSnapshot([cardA, cardB]);

    const afterResume = applyOptimisticCardDecision(
      snapshot,
      { cardId: "card-1", action: "resume" },
      "optimistic-resume-card-1",
      2_000,
    );
    expect(afterResume.cards[0]?.status).toBe("reworking");
    expect(afterResume.metrics.pendingCount).toBe(3);
    expect(afterResume.projects[0]?.pendingCount).toBe(1);
    expect(afterResume.metrics.reworkingCount).toBe(1);
    expect(afterResume.activeJobs[0]).toMatchObject({
      id: "optimistic-resume-card-1",
      kind: "deliver",
      label: "继续修并合入 · 修间距",
    });

    const afterDispatchB = applyOptimisticCardDecision(
      afterResume,
      { cardId: "card-2", action: "dispatch" },
      "optimistic-dispatch-card-2",
      3_000,
    );
    expect(afterDispatchB.metrics.pendingCount).toBe(2);

    // Reverting only card-1 keeps card-2 dispatched and does not corrupt triage pendingCount
    const revertedA = revertOptimisticCardDecision(
      afterDispatchB,
      cardA,
      "optimistic-resume-card-1",
    );
    expect(revertedA.cards[0]?.status).toBe("pending");
    expect(revertedA.cards[1]?.status).toBe("dispatched");
    expect(revertedA.metrics.pendingCount).toBe(2);
    expect(revertedA.metrics.reworkingCount).toBe(0);
    expect(revertedA.activeJobs.map((job) => job.id)).toEqual(["optimistic-dispatch-card-2"]);
  });
});
