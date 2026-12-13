import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ROLE_LABEL_KEY,
  RUN_ID_LABEL_KEY,
  preferences,
  type EvolutionPreferences,
} from "../shared/contracts.js";
import { createEvolutionEngine, evaluateReadOnlyPermission } from "./engine.js";
import { collectWorkspaceEvidence, resolveProjectIdentity } from "./git-evidence.js";
import { buildRuleInjectionBlock, extractJsonObject } from "./prompts.js";
import { EvolutionStore } from "./store.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "config", "user.name", "Test User"]);
  execFileSync("git", ["-C", dir, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "main"]);
}

function createFakeSettings(
  overrides: Partial<EvolutionPreferences> = {},
): PluginSettings<typeof preferences.schema> {
  const values = preferences.schema.parse(overrides);
  return {
    async read() {
      return { status: "ready", revision: "rev-1", values };
    },
    subscribe() {
      return () => {};
    },
  };
}

function createMockPaseo(input: {
  cwd: string;
  projectName?: string;
  sentPrompts?: Array<{ agentId: string; text: string }>;
  createdAgents?: Array<Record<string, unknown>>;
  createdWorkspaces?: Array<Record<string, unknown>>;
  assistantReply?: string;
  correctedReply?: string;
}): PaseoApi {
  const sentPrompts = input.sentPrompts ?? [];
  const createdAgents = input.createdAgents ?? [];
  const createdWorkspaces = input.createdWorkspaces ?? [];
  const assistantReply = input.assistantReply ?? "已完成功能实现并验证通过。";

  const mock = {
    projects: {
      async list() {
        return {
          requestId: "req-1",
          projects: [
            {
              projectId: "proj-1",
              projectRootPath: input.cwd,
              projectDisplayName: input.projectName ?? path.basename(input.cwd),
              projectKind: "git",
            },
          ],
        };
      },
    },
    providers: {
      async listAvailable() {
        return {
          providers: [{ provider: "codex", available: true }],
        };
      },
      async listModels(provider: string) {
        return {
          provider,
          models: [{ provider, id: "gpt-5.4", label: "GPT-5.4", isDefault: true }],
        };
      },
    },
    workspaces: {
      ref(id: string) {
        return {
          id,
          async refresh() {
            return {
              id,
              workspaceDirectory: input.cwd,
              title: "测试工作区",
            };
          },
        };
      },
      async create(opts: Record<string, unknown>) {
        createdWorkspaces.push(opts);
        return {
          id: "ws-dispatched-1",
          agents: {
            async create(agentOpts: Record<string, unknown>) {
              createdAgents.push(agentOpts);
              return { id: "agent-dispatched-1" };
            },
          },
        };
      },
    },
    agents: {
      async list() {
        return {
          entries: [{ agent: { id: "agent-dispatched-1" } }],
        };
      },
      ref(agentId: string) {
        return {
          id: agentId,
          async refresh() {
            return {
              agent: {
                id: agentId,
                cwd: input.cwd,
                workspaceId: "ws-1",
                background: false,
              },
            };
          },
          async send(text: string) {
            sentPrompts.push({ agentId, text });
          },
          async archive() {
            return { archivedAt: new Date().toISOString() };
          },
          timeline: {
            async refetch() {
              return {
                entries: [
                  {
                    item: { type: "user_message", text: "优化移动端按钮布局" },
                  },
                  {
                    item: { type: "assistant_message", text: assistantReply },
                  },
                ],
              };
            },
          },
        };
      },
      async create(opts: Record<string, unknown>) {
        createdAgents.push(opts);
        return {
          id: `bg-agent-${createdAgents.length}`,
          workspaceId: "ws-bg",
          async send(text: string) {
            sentPrompts.push({ agentId: this.id, text });
          },
          async waitForFinish() {
            return {
              status: "completed",
              lastMessage: sentPrompts.length ? input.correctedReply : undefined,
            };
          },
        };
      },
    },
  };

  return mock as unknown as PaseoApi;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  );
});

describe("product-evolution git-evidence & prompts", () => {
  test("resolves main repo and git worktree to the same projectKey", async () => {
    const repoDir = await makeTempDir("evo-repo-");
    const worktreeParent = await makeTempDir("evo-wt-");
    const worktreeDir = path.join(worktreeParent, "feature-wt");

    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "README.md"), "# Demo\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);
    execFileSync("git", ["-C", repoDir, "worktree", "add", "-q", "-b", "feat/x", worktreeDir]);

    const mainId = await resolveProjectIdentity(repoDir);
    const wtId = await resolveProjectIdentity(worktreeDir);
    expect(mainId.isGit).toBe(true);
    expect(wtId.isGit).toBe(true);
    expect(wtId.projectKey).toBe(mainId.projectKey);

    await writeFile(path.join(worktreeDir, "README.md"), "# Updated\n", "utf8");
    const evidence = await collectWorkspaceEvidence(worktreeDir);
    expect(evidence.hasChanges).toBe(true);
    expect(evidence.evidence.branch).toBe("feat/x");
    expect(evidence.evidence.changedFiles).toContain("README.md");
  });

  test("extractJsonObject handles fenced blocks and raw JSON", () => {
    expect(extractJsonObject('说明文字\n```json\n{"verdict":"pass","score":92}\n```')).toEqual({
      verdict: "pass",
      score: 92,
    });
    expect(extractJsonObject('prefix {"title":"rule"} suffix')).toEqual({ title: "rule" });
    expect(extractJsonObject("not json")).toBeNull();
  });
});

describe("product-evolution engine lifecycle & self-evolution loop", () => {
  test("captures git-dirty turns, compounds rules, injects into agent.open.before, consolidates in Auto-Dream, and rolls back safely", async () => {
    const repoDir = await makeTempDir("evo-engine-repo-");
    const stateDir = await makeTempDir("evo-state-");
    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "app.ts"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);
    await writeFile(path.join(repoDir, "app.ts"), "export const a = 2;\n", "utf8");

    const store = new EvolutionStore(path.join(stateDir, "state.json"));
    const sentPrompts: Array<{ agentId: string; text: string }> = [];
    const createdWorkspaces: Array<Record<string, unknown>> = [];
    const paseo = createMockPaseo({ cwd: repoDir, sentPrompts, createdWorkspaces });

    const engine = createEvolutionEngine({
      store,
      settings: createFakeSettings({ autoCaptureTurns: true, injectRulesOnOpen: true }),
      generateText: vi.fn(),
    });

    try {
      // 1. Capture completed turn with git diff into Triage Inbox
      await engine.handleAgentTurnAfter(
        {
          agent: {
            id: "agent-1",
            workspaceId: "ws-1",
            parentAgentId: null,
            provider: "claude",
            cwd: repoDir,
            title: "重构按钮",
            background: false,
            metadata: {},
          },
          turnId: "turn-1",
          outcome: { kind: "completed" },
        },
        paseo,
      );

      let snapshot = await engine.getSnapshot(paseo);
      expect(snapshot.cards).toHaveLength(1);
      expect(snapshot.cards[0]?.kind).toBe("review");
      expect(snapshot.cards[0]?.evidence.changedFiles).toContain("app.ts");

      // 2. Rework card + Compound rule simultaneously
      const reworkRes = await engine.actCard(paseo, {
        cardId: snapshot.cards[0]!.id,
        action: "rework",
        instruction: "移动端窄屏下底部操作栏不要被键盘遮挡",
        compoundRule: true,
        ruleScope: "project",
      });
      expect(sentPrompts).toHaveLength(1);
      expect(sentPrompts[0]?.agentId).toBe("agent-1");
      expect(reworkRes.createdRule).not.toBeNull();
      expect(reworkRes.card.status).toBe("reworking");

      // 3. agent.open.before injects the active rule across any provider
      const openResult = await engine.handleAgentOpenBefore({
        agentId: "agent-next",
        workspaceId: "ws-2",
        provider: "codex",
        cwd: repoDir,
        reason: "create",
        purpose: "interactive",
        title: "新任务",
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      });
      expect(openResult?.appendSystemPrompt?.join("\n")).toContain("移动端窄屏下底部操作栏");

      // 4. Sync rules to repo file
      const syncResult = await engine.syncRulesToRepo(repoDir);
      expect(syncResult.ruleCount).toBe(1);
      const syncedFile = await readFile(syncResult.filePath, "utf8");
      expect(syncedFile).toContain("移动端窄屏下底部操作栏");

      // 5. Add duplicate + additional rules and run Auto-Dream consolidation + Skill export
      await engine.upsertRule({
        scope: "project",
        projectKey: (await resolveProjectIdentity(repoDir)).projectKey,
        category: "ux",
        title: "重复规则测试",
        ruleText: reworkRes.createdRule!.ruleText,
      });
      await engine.upsertRule({
        scope: "project",
        projectKey: (await resolveProjectIdentity(repoDir)).projectKey,
        category: "testing",
        title: "改动后跑定向测试",
        ruleText: "每次改动完成后只跑受影响的定向 vitest 测试，禁止跑全量套件。",
      });
      await engine.upsertRule({
        scope: "global",
        category: "guardrails",
        title: "禁止擅自合并主分支",
        ruleText: "所有改动保留在特性分支供主人审查，不自动执行合并或推送主分支。",
      });

      const dreamRes = await engine.runAutoDream({
        projectKey: (await resolveProjectIdentity(repoDir)).projectKey,
      });
      expect(dreamRes.mergedRules).toBeGreaterThanOrEqual(1);
      expect(dreamRes.createdSkills).toBe(1);

      snapshot = await engine.getSnapshot(paseo);
      expect(snapshot.skills).toHaveLength(1);
      const exported = await engine.exportSkill(
        snapshot.skills[0]!.id,
        (await resolveProjectIdentity(repoDir)).projectKey,
      );
      const skillFile = await readFile(exported.filePath, "utf8");
      expect(skillFile).toContain("# ");

      // 6. Rollback to an earlier revision cleanly
      const oldestRevision = snapshot.revisions.at(-1)!;
      const rollback = await engine.rollbackRevision(oldestRevision.id);
      expect(rollback.restoredRuleCount).toBe(oldestRevision.ruleCount);
    } finally {
      engine.dispose();
    }
  });

  test("attaches dogfood/critic tools only to matching role agents and auto-reworks on Critic needs_work", async () => {
    const repoDir = await makeTempDir("evo-critic-repo-");
    const stateDir = await makeTempDir("evo-critic-state-");
    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "index.ts"), "export const ok = true;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);

    const store = new EvolutionStore(path.join(stateDir, "state.json"));
    const sentPrompts: Array<{ agentId: string; text: string }> = [];
    const createdAgents: Array<Record<string, unknown>> = [];

    const criticJsonReply =
      '评审完成。\n```json\n{"verdict":"needs_work","score":62,"summary":"移动端缺少空状态引导","checks":[{"name":"typecheck","result":"passed"}],"issues":[{"severity":"high","file":"index.ts","message":"列表为空时直接白屏","suggestion":"增加空状态占位与引导按钮"}]}\n```';

    const paseo = createMockPaseo({
      cwd: repoDir,
      sentPrompts,
      createdAgents,
      assistantReply: criticJsonReply,
    });

    const engine = createEvolutionEngine({
      store,
      settings: createFakeSettings({
        autoReworkOnCriticFail: true,
        maxAutoReworkRounds: 2,
      }),
      generateText: vi.fn(),
    });

    try {
      // Tool attachment isolation check
      const dogfoodOpen = await engine.handleAgentOpenBefore({
        agentId: "dogfood-1",
        workspaceId: "ws-1",
        provider: "codex",
        cwd: repoDir,
        reason: "create",
        purpose: "interactive",
        title: "Dogfood",
        background: true,
        labels: { [ROLE_LABEL_KEY]: "dogfood", [RUN_ID_LABEL_KEY]: "run-d" },
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      });
      expect(dogfoodOpen?.tools.map((tool) => tool.name)).toEqual(["evolution_submit_findings"]);

      const criticOpen = await engine.handleAgentOpenBefore({
        agentId: "critic-1",
        workspaceId: "ws-1",
        provider: "codex",
        cwd: repoDir,
        reason: "create",
        purpose: "interactive",
        title: "Critic",
        background: true,
        labels: { [ROLE_LABEL_KEY]: "critic", [RUN_ID_LABEL_KEY]: "run-c" },
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      });
      expect(criticOpen?.tools.map((tool) => tool.name)).toEqual(["evolution_submit_critic"]);

      // Create a review card and trigger Critic (JSON fallback path triggers auto-rework!)
      const card = await engine.captureWorkspace(paseo, {
        workspaceId: "ws-1",
        agentId: "source-agent-9",
        note: "检查空状态",
      });
      await engine.runCritic(paseo, { cardId: card.id });

      // Wait briefly for detached background promise to finish
      await vi.waitFor(async () => {
        const snap = await engine.getSnapshot(paseo);
        expect(snap.cards[0]?.critic?.verdict).toBe("needs_work");
        expect(sentPrompts).toHaveLength(1);
      });

      const snap = await engine.getSnapshot(paseo);
      expect(snap.cards[0]?.critic?.score).toBe(62);
      expect(snap.cards[0]?.status).toBe("reworking");
      expect(snap.metrics.autoReworksTriggered).toBe(1);
      expect(sentPrompts[0]?.agentId).toBe("source-agent-9");
      expect(sentPrompts[0]?.text).toContain("列表为空时直接白屏");
      expect(createdAgents[0]?.config).toMatchObject({ provider: "codex/gpt-5.4" });

      // buildRuleInjectionBlock returns null when no enabled rules
      expect(buildRuleInjectionBlock([])).toBeNull();

      // Internal/unscoped sessions (workspaceId: null) do not receive rule injection
      const internalOpen = await engine.handleAgentOpenBefore({
        agentId: "internal-namer",
        workspaceId: null,
        provider: "opencode",
        cwd: repoDir,
        reason: "create",
        purpose: "interactive",
        title: "Branch name generator",
        background: false,
        labels: {},
        metadata: {},
        tools: [],
        env: {},
        mcpServers: {},
      });
      expect(internalOpen).toBeUndefined();
    } finally {
      engine.dispose();
    }
  });

  test.each([true, false])(
    "retries English finding fields before saving (corrected=%s)",
    async (corrected) => {
      const cwd = await makeTempDir("evo-language-");
      initGitRepo(cwd);
      const store = new EvolutionStore(path.join(cwd, "state.json"));
      const finding = {
        title: "显示连接错误",
        summary: "连接 127.0.0.1:6767 失败",
        reproSteps: ["Open ClawMuse"],
        changedFiles: ["src/Login.tsx"],
      };
      const reply = JSON.stringify({ findings: [finding] });
      const sentPrompts: Array<{ agentId: string; text: string }> = [];
      const paseo = createMockPaseo({
        cwd,
        assistantReply: reply,
        sentPrompts,
        correctedReply: corrected
          ? JSON.stringify({ findings: [{ ...finding, reproSteps: ["打开 ClawMuse"] }] })
          : reply,
      });
      const reportError = vi.fn();
      const engine = createEvolutionEngine({
        store,
        settings: createFakeSettings({}),
        generateText: vi.fn(),
        reportError,
      });
      try {
        await engine.runDogfood(paseo, { projectKey: cwd });
        await vi.waitFor(async () =>
          expect((await engine.getSnapshot(paseo)).activeJobs).toHaveLength(0),
        );
        expect(sentPrompts).toHaveLength(1);
        expect(sentPrompts[0]?.text).toContain("reproSteps");
        const cards = (await store.getState()).cards;
        if (corrected) {
          expect(cards).toHaveLength(1);
          expect(cards[0]).toMatchObject({
            title: finding.title,
            summary: finding.summary,
            reproSteps: ["打开 ClawMuse"],
            evidence: { changedFiles: finding.changedFiles },
          });
        } else {
          expect(cards).toHaveLength(0);
          expect(reportError).toHaveBeenCalled();
        }
      } finally {
        engine.dispose();
      }
    },
  );

  test("read-only permission gate allows inspection commands and denies mutating tools", () => {
    expect(
      evaluateReadOnlyPermission({
        id: "p1",
        name: "Bash",
        kind: "tool",
        input: { command: "node -e 'console.log(1)'" },
      }),
    ).toEqual({ behavior: "allow" });

    expect(
      evaluateReadOnlyPermission({
        id: "p2",
        name: "Write",
        kind: "tool",
        input: { path: "index.js" },
      }),
    ).toMatchObject({ behavior: "deny" });

    expect(
      evaluateReadOnlyPermission({
        id: "p3",
        name: "Bash",
        kind: "tool",
        input: { command: "rm -rf /tmp/x" },
      }),
    ).toMatchObject({ behavior: "deny" });

    expect(
      evaluateReadOnlyPermission({
        id: "p4",
        name: "AskUserQuestion",
        kind: "question",
      }),
    ).toMatchObject({ behavior: "deny" });
  });

  test("ignores ordinary chats by default, honors per-project model overrides, auto-dispatches findings in auto_fix mode, and captures fix completions", async () => {
    const repoDir = await makeTempDir("evo-autopilot-repo-");
    const stateDir = await makeTempDir("evo-autopilot-state-");
    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);
    await writeFile(path.join(repoDir, "app.ts"), "export const v = 2;\n", "utf8");

    const identity = await resolveProjectIdentity(repoDir);
    const store = new EvolutionStore(path.join(stateDir, "state.json"));
    const createdAgents: Array<Record<string, unknown>> = [];
    const createdWorkspaces: Array<Record<string, unknown>> = [];
    const dogfoodJsonReply =
      '巡检完成。\n```json\n{"findings":[{"title":"移动端顶部按钮溢出","severity":"high","category":"ux","summary":"窄屏下操作按钮会被裁切","reproSteps":["打开 390px 宽度页面"],"suggestedFix":"精简顶部按钮数量","acceptance":"390px 下无水平溢出","changedFiles":["app.ts"],"previewUrl":null},{"title":"补充注释","severity":"low","category":"quality","summary":"次要注释优化","reproSteps":[],"suggestedFix":null,"acceptance":null,"changedFiles":[],"previewUrl":null}]}\n```';

    const paseo = createMockPaseo({
      cwd: repoDir,
      createdAgents,
      createdWorkspaces,
      assistantReply: dogfoodJsonReply,
    });

    const engine = createEvolutionEngine({
      store,
      settings: createFakeSettings({
        autopilotEnabled: true,
        autopilotMode: "auto_fix",
        maxAutoDispatchPerRun: 1,
        projectConfigs: {
          [identity.projectKey]: {
            enabled: true,
            provider: "claude",
            model: "claude-opus-4-6",
            focus: "检查窄屏排版",
          },
        },
      }),
      generateText: vi.fn(),
    });

    try {
      // 1. Ordinary interactive chat turn is NOT captured when autoCaptureTurns defaults to false
      await engine.handleAgentTurnAfter(
        {
          agent: {
            id: "chat-agent-1",
            workspaceId: "ws-chat",
            parentAgentId: null,
            provider: "claude",
            cwd: repoDir,
            title: "随便问个问题",
            background: false,
            metadata: {},
          },
          turnId: "turn-chat-1",
          outcome: { kind: "completed" },
        },
        paseo,
      );
      let snap = await engine.getSnapshot(paseo);
      expect(snap.cards).toHaveLength(0);

      // 2. Dogfood patrol uses per-project model override and auto-dispatches top high-severity finding
      await engine.runDogfood(paseo, { projectKey: repoDir });
      await vi.waitFor(async () => {
        const nextSnap = await engine.getSnapshot(paseo);
        let foundDispatched = false;
        for (const card of nextSnap.cards) {
          if (card.status === "dispatched" && card.dispatchedAgentId) foundDispatched = true;
        }
        expect(foundDispatched).toBe(true);
      });

      expect(createdAgents[0]?.config).toMatchObject({ provider: "claude/claude-opus-4-6" });
      expect(createdWorkspaces).toHaveLength(1);
      expect(createdAgents[1]?.config).toMatchObject({ provider: "claude/claude-opus-4-6" });

      snap = await engine.getSnapshot(paseo);
      const dispatchedFinding = snap.cards.find((card) => card.status === "dispatched")!;
      expect(dispatchedFinding.title).toBe("移动端顶部按钮溢出");

      // 3. When the plugin-dispatched fix agent completes, it IS captured for review even while autoCaptureTurns is false
      await engine.handleAgentTurnAfter(
        {
          agent: {
            id: "agent-dispatched-1",
            workspaceId: "ws-dispatched-1",
            parentAgentId: null,
            provider: "claude",
            cwd: repoDir,
            title: dispatchedFinding.title,
            background: false,
            metadata: {
              [ROLE_LABEL_KEY]: "fix",
              "product-evolution.cardId": dispatchedFinding.id,
            },
          },
          turnId: "turn-fix-1",
          outcome: { kind: "completed" },
        },
        paseo,
      );

      snap = await engine.getSnapshot(paseo);
      const reviewCard = snap.cards.find((card) => card.kind === "review");
      expect(reviewCard).toBeDefined();
      expect(reviewCard?.title).toBe(dispatchedFinding.title);
      expect(snap.metrics.pendingCount).toBe(1); // Only the undispatched low-severity finding remains in triage
    } finally {
      engine.dispose();
    }
  });

  test("actCard(dispatch) returns immediately before slow worktree creation completes and rolls back on failure", async () => {
    const repoDir = await makeTempDir("evo-async-dispatch-repo-");
    const stateDir = await makeTempDir("evo-async-dispatch-state-");
    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "app.ts"), "export const x = 1;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);

    const identity = await resolveProjectIdentity(repoDir);
    const store = new EvolutionStore(path.join(stateDir, "state.json"));
    const { created } = await store.addFindings(identity.projectKey, identity.projectName, [
      {
        severity: "high",
        category: "ux",
        workspaceId: null,
        sourceAgentId: null,
        title: "点击修复按钮后卡顿",
        summary: "需要异步开分支修复",
        reproSteps: [],
        suggestedFix: null,
        acceptance: null,
        evidence: {
          branch: null,
          commitSha: null,
          changedFiles: [],
          diffStat: null,
          previewUrl: null,
          checks: [],
          artifacts: [],
        },
      },
      {
        severity: "medium",
        category: "bug",
        workspaceId: null,
        sourceAgentId: null,
        title: "失败时回滚待拍板",
        summary: "后台创建分支失败后不应丢失卡片",
        reproSteps: [],
        suggestedFix: null,
        acceptance: null,
        evidence: {
          branch: null,
          commitSha: null,
          changedFiles: [],
          diffStat: null,
          previewUrl: null,
          checks: [],
          artifacts: [],
        },
      },
    ]);
    const okCard = created[0]!;
    const failCard = created[1]!;

    let releaseWorktree!: () => void;
    const worktreeGate = new Promise<void>((resolve) => {
      releaseWorktree = resolve;
    });
    let worktreeCalls = 0;

    const basePaseo = createMockPaseo({ cwd: repoDir });
    const paseo = {
      ...basePaseo,
      workspaces: {
        ...basePaseo.workspaces,
        async create(opts: Record<string, unknown>) {
          worktreeCalls += 1;
          if (String(opts.title).includes("失败时回滚")) {
            throw new Error("worktree creation failed");
          }
          await worktreeGate;
          return {
            id: "ws-async-1",
            agents: {
              async create() {
                return { id: "agent-async-1" };
              },
            },
          };
        },
      },
    } as unknown as PaseoApi;

    const reportError = vi.fn();
    const engine = createEvolutionEngine({
      store,
      settings: createFakeSettings({}),
      generateText: vi.fn(),
      reportError,
    });

    try {
      // 1. Returns immediately even while workspaces.create is still blocked
      const res = await engine.actCard(paseo, { cardId: okCard.id, action: "dispatch" });
      expect(res.card.status).toBe("dispatched");
      expect(res.dispatchedAgentId).toBeNull();

      // Active dispatch job is visible immediately and duplicate click does not double-spawn
      const duringSnap = await engine.getSnapshot(paseo);
      expect(duringSnap.activeJobs.some((job) => job.kind === "dispatch")).toBe(true);
      await engine.actCard(paseo, { cardId: okCard.id, action: "dispatch" });

      // Release slow worktree creation and verify final state
      releaseWorktree();
      await vi.waitFor(async () => {
        const afterSnap = await engine.getSnapshot(paseo);
        let card = null;
        for (const entry of afterSnap.cards) {
          if (entry.id === okCard.id) card = entry;
        }
        expect(card?.dispatchedAgentId).toBe("agent-async-1");
        expect(card?.workspaceId).toBe("ws-async-1");
        expect(afterSnap.activeJobs).toHaveLength(0);
      });
      expect(worktreeCalls).toBe(1);

      // 2. Background failure reverts card status back to pending
      const failRes = await engine.actCard(paseo, { cardId: failCard.id, action: "dispatch" });
      expect(failRes.card.status).toBe("dispatched");
      await vi.waitFor(async () => {
        const afterFail = await engine.getSnapshot(paseo);
        let card = null;
        for (const entry of afterFail.cards) {
          if (entry.id === failCard.id) card = entry;
        }
        expect(card?.status).toBe("pending");
        expect(afterFail.activeJobs).toHaveLength(0);
      });
      expect(reportError).toHaveBeenCalled();
    } finally {
      engine.dispose();
    }
  });

  test("dispatches fix agents in unattended mode and auto-approves runtime tool permissions", async () => {
    const repoDir = await makeTempDir("evo-unattended-repo-");
    const stateDir = await makeTempDir("evo-unattended-state-");
    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);

    const identity = await resolveProjectIdentity(repoDir);
    const store = new EvolutionStore(path.join(stateDir, "state.json"));
    const { created } = await store.addFindings(identity.projectKey, identity.projectName, [
      {
        severity: "high",
        category: "bug",
        workspaceId: null,
        sourceAgentId: null,
        title: "修复后自动执行不弹窗确认",
        summary: "派发的修复任务应自动以无确认模式运行",
        reproSteps: [],
        suggestedFix: null,
        acceptance: null,
        evidence: {
          branch: null,
          commitSha: null,
          changedFiles: [],
          diffStat: null,
          previewUrl: null,
          checks: [],
          artifacts: [],
        },
      },
    ]);
    const finding = created[0]!;

    const createdAgentConfigs: Array<Record<string, unknown>> = [];
    const permissionResponses: Array<{ requestId: string; response: unknown }> = [];
    let emitAgentUpdate: ((update: unknown) => void) | null = null;

    const basePaseo = createMockPaseo({ cwd: repoDir });
    const paseo = {
      ...basePaseo,
      providers: {
        ...basePaseo.providers,
        async listModes() {
          return {
            modes: [
              { id: "default", label: "Always Ask" },
              { id: "full-access", label: "Full Access", isUnattended: true },
            ],
          };
        },
      },
      workspaces: {
        ...basePaseo.workspaces,
        async create() {
          return {
            id: "ws-unattended-1",
            agents: {
              async create(opts: Record<string, unknown>) {
                createdAgentConfigs.push(opts.config as Record<string, unknown>);
                return {
                  id: "agent-unattended-1",
                  pendingPermissions: [],
                  subscribe(handler: (update: unknown) => void) {
                    emitAgentUpdate = handler;
                    return () => {
                      emitAgentUpdate = null;
                    };
                  },
                  async respondToPermission(input: { requestId: string; response: unknown }) {
                    permissionResponses.push(input);
                  },
                };
              },
            },
          };
        },
      },
    } as unknown as PaseoApi;

    const engine = createEvolutionEngine({
      store,
      settings: createFakeSettings({}),
      generateText: vi.fn(),
    });

    try {
      await engine.actCard(paseo, { cardId: finding.id, action: "dispatch" });
      await vi.waitFor(() => expect(createdAgentConfigs).toHaveLength(1));
      expect(createdAgentConfigs[0]).toMatchObject({
        provider: "codex/gpt-5.4",
        modeId: "full-access",
      });

      emitAgentUpdate?.({
        kind: "upsert",
        agent: {
          id: "agent-unattended-1",
          archivedAt: null,
          pendingPermissions: [{ id: "perm-1", name: "Bash", kind: "tool" }],
        },
      });
      await vi.waitFor(() => expect(permissionResponses).toHaveLength(1));
      expect(permissionResponses[0]).toEqual({
        requestId: "perm-1",
        response: { behavior: "allow" },
      });
    } finally {
      engine.dispose();
    }
  });

  test("auto-verifies, merges to main, pushes to remote, and archives worktree after fix completes; escalates when main is dirty", async () => {
    const bareRemote = await makeTempDir("evo-bare-remote-");
    const repoDir = await makeTempDir("evo-deliver-repo-");
    const wtParent = await makeTempDir("evo-deliver-wt-");
    const stateDir = await makeTempDir("evo-deliver-state-");
    const worktreeDir = path.join(wtParent, "fix-branch-1");

    execFileSync("git", ["init", "-q", "--bare", bareRemote]);
    initGitRepo(repoDir);
    await writeFile(path.join(repoDir, "app.ts"), "export const fixed = false;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-qm", "init"]);
    execFileSync("git", ["-C", repoDir, "remote", "add", "origin", bareRemote]);
    execFileSync("git", ["-C", repoDir, "push", "-q", "-u", "origin", "main"]);
    execFileSync("git", ["-C", repoDir, "worktree", "add", "-q", "-b", "fix/demo", worktreeDir]);

    // Fix agent edits a file in the worktree
    await writeFile(path.join(worktreeDir, "app.ts"), "export const fixed = true;\n", "utf8");

    const identity = await resolveProjectIdentity(repoDir);
    const store = new EvolutionStore(path.join(stateDir, "state.json"));
    const { created } = await store.addFindings(identity.projectKey, identity.projectName, [
      {
        severity: "high",
        category: "bug",
        workspaceId: "ws-fix-1",
        sourceAgentId: null,
        title: "修复按钮无响应",
        summary: "点击按钮应立即生效",
        reproSteps: [],
        suggestedFix: null,
        acceptance: "fixed 变为 true",
        evidence: {
          branch: null,
          commitSha: null,
          changedFiles: [],
          diffStat: null,
          previewUrl: null,
          checks: [],
          artifacts: [],
        },
      },
    ]);
    const finding = created[0]!;
    await store.mutate((state) => {
      for (const card of state.cards) {
        if (card.id === finding.id) card.status = "dispatched";
      }
    });

    const archivedWorkspaces: string[] = [];
    const criticPassReply =
      '复核通过。\n```json\n{"verdict":"pass","score":95,"summary":"改动准确且无回归风险","checks":[{"name":"typecheck","result":"passed"}],"issues":[]}\n```';
    const basePaseo = createMockPaseo({
      cwd: worktreeDir,
      assistantReply: criticPassReply,
    });
    const paseo = {
      ...basePaseo,
      workspaces: {
        ...basePaseo.workspaces,
        ref(id: string) {
          return {
            id,
            async refresh() {
              return { id, workspaceDirectory: worktreeDir, title: "fix-demo" };
            },
            async archive() {
              archivedWorkspaces.push(id);
              execFileSync("git", ["-C", repoDir, "worktree", "remove", "--force", worktreeDir]);
              return { archivedAt: new Date().toISOString() };
            },
          };
        },
      },
    } as unknown as PaseoApi;

    const engine = createEvolutionEngine({
      store,
      settings: createFakeSettings({}),
      generateText: vi.fn(),
    });

    try {
      await engine.handleAgentTurnAfter(
        {
          agent: {
            id: "agent-fix-1",
            workspaceId: "ws-fix-1",
            parentAgentId: null,
            provider: "codex",
            cwd: worktreeDir,
            title: finding.title,
            background: false,
            metadata: {
              [ROLE_LABEL_KEY]: "fix",
              "product-evolution.cardId": finding.id,
            },
          },
          turnId: "turn-fix-1",
          outcome: { kind: "completed" },
        },
        paseo,
      );

      await vi.waitFor(async () => {
        const snap = await engine.getSnapshot(paseo);
        let delivered = null;
        for (const entry of snap.cards) {
          if (entry.kind === "review" && entry.status === "accepted") delivered = entry;
        }
        expect(delivered).not.toBeNull();
        expect(snap.activeJobs).toHaveLength(0);
      });

      const snap = await engine.getSnapshot(paseo);
      expect(snap.metrics.pendingCount).toBe(0);
      expect(archivedWorkspaces).toEqual(["ws-fix-1"]);
      const mainContent = await readFile(path.join(repoDir, "app.ts"), "utf8");
      expect(mainContent).toContain("fixed = true");
      const remoteLog = execFileSync(
        "git",
        ["-C", bareRemote, "log", "-1", "--pretty=%s", "main"],
        {
          encoding: "utf8",
        },
      ).trim();
      expect(remoteLog).toContain("修复按钮无响应");

      // Second scenario: main repo has uncommitted dirty file WITH remote -> delivers via temp worktree without touching dirty file
      const worktreeDir2 = path.join(wtParent, "fix-branch-2");
      execFileSync("git", [
        "-C",
        repoDir,
        "worktree",
        "add",
        "-q",
        "-b",
        "fix/demo-2",
        worktreeDir2,
      ]);
      await writeFile(path.join(worktreeDir2, "app.ts"), "export const fixed = 'v2';\n", "utf8");
      await writeFile(path.join(repoDir, "dirty.txt"), "uncommitted local work\n", "utf8");

      const paseo2 = {
        ...createMockPaseo({ cwd: worktreeDir2, assistantReply: criticPassReply }),
        workspaces: {
          ...basePaseo.workspaces,
          ref(id: string) {
            return {
              id,
              async refresh() {
                return { id, workspaceDirectory: worktreeDir2, title: "fix-demo-2" };
              },
              async archive() {
                execFileSync("git", ["-C", repoDir, "worktree", "remove", "--force", worktreeDir2]);
                return { archivedAt: new Date().toISOString() };
              },
            };
          },
        },
      } as unknown as PaseoApi;

      await engine.handleAgentTurnAfter(
        {
          agent: {
            id: "agent-fix-2",
            workspaceId: "ws-fix-2",
            parentAgentId: null,
            provider: "codex",
            cwd: worktreeDir2,
            title: "主工作区有改动时仍可推送远端",
            background: false,
            metadata: { [ROLE_LABEL_KEY]: "fix" },
          },
          turnId: "turn-fix-2",
          outcome: { kind: "completed" },
        },
        paseo2,
      );

      await vi.waitFor(async () => {
        const nextSnap = await engine.getSnapshot(paseo2);
        let delivered2 = null;
        for (const entry of nextSnap.cards) {
          if (entry.sourceAgentId === "agent-fix-2") delivered2 = entry;
        }
        expect(delivered2?.status).toBe("accepted");
        expect(delivered2?.summary).toContain("已自动合入并推送到远端 main");
      });
      const dirtyStillIntact = await readFile(path.join(repoDir, "dirty.txt"), "utf8");
      expect(dirtyStillIntact).toBe("uncommitted local work\n");
      const remoteLog2 = execFileSync(
        "git",
        ["-C", bareRemote, "log", "-1", "--pretty=%s", "main"],
        { encoding: "utf8" },
      ).trim();
      expect(remoteLog2).toContain("主工作区有改动时仍可推送远端");

      // Third scenario: dirty main WITHOUT remote -> blocked review card stays out of triage pendingCount and can be resumed once clean
      execFileSync("git", ["-C", repoDir, "remote", "remove", "origin"]);
      const worktreeDir3 = path.join(wtParent, "fix-branch-3");
      execFileSync("git", [
        "-C",
        repoDir,
        "worktree",
        "add",
        "-q",
        "-b",
        "fix/demo-3",
        worktreeDir3,
      ]);
      await writeFile(path.join(worktreeDir3, "extra.ts"), "export const extra = 1;\n", "utf8");

      const paseo3 = {
        ...createMockPaseo({ cwd: worktreeDir3, assistantReply: criticPassReply }),
        workspaces: {
          ...basePaseo.workspaces,
          ref(id: string) {
            return {
              id,
              async refresh() {
                return { id, workspaceDirectory: worktreeDir3, title: "fix-demo-3" };
              },
              async archive() {
                execFileSync("git", ["-C", repoDir, "worktree", "remove", "--force", worktreeDir3]);
                return { archivedAt: new Date().toISOString() };
              },
            };
          },
        },
      } as unknown as PaseoApi;

      await engine.handleAgentTurnAfter(
        {
          agent: {
            id: "agent-fix-3",
            workspaceId: "ws-fix-3",
            parentAgentId: null,
            provider: "codex",
            cwd: worktreeDir3,
            title: "无远端且主工作区脏时记录受阻不入待拍板",
            background: false,
            metadata: { [ROLE_LABEL_KEY]: "fix" },
          },
          turnId: "turn-fix-3",
          outcome: { kind: "completed" },
        },
        paseo3,
      );

      let blockedCardId = "";
      await vi.waitFor(async () => {
        const nextSnap = await engine.getSnapshot(paseo3);
        let blocked = null;
        for (const entry of nextSnap.cards) {
          if (entry.sourceAgentId === "agent-fix-3") blocked = entry;
        }
        expect(blocked?.status).toBe("pending");
        expect(blocked?.summary).toContain("自动合入/推送受阻");
        expect(nextSnap.metrics.pendingCount).toBe(0);
        blockedCardId = blocked?.id ?? "";
      });

      // Clean main repo and resume the blocked review card via actCard(resume)
      execFileSync("rm", ["-f", path.join(repoDir, "dirty.txt")]);
      const resumeRes = await engine.actCard(paseo3, { cardId: blockedCardId, action: "resume" });
      expect(resumeRes.message).toContain("重新发起自动合入");
      await vi.waitFor(async () => {
        const afterResume = await engine.getSnapshot(paseo3);
        let resumed = null;
        for (const entry of afterResume.cards) {
          if (entry.id === blockedCardId) resumed = entry;
        }
        expect(resumed?.status).toBe("accepted");
      });
    } finally {
      engine.dispose();
    }
  });
});
