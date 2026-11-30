import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { PaseoAgentHandle, PaseoAgentPermissionResponse, PaseoApi } from "@getpaseo/client";
import {
  defineAgentTool,
  type PluginHookEvents,
  type PluginHookRequests,
  type PluginServerContext,
  type PluginSettings,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  ROLE_LABEL_KEY,
  RUN_ID_LABEL_KEY,
  TARGET_CARD_LABEL_KEY,
  categorySchema,
  criticIssueSchema,
  criticVerdictSchema,
  evidenceCheckSchema,
  preferences,
  ruleCategorySchema,
  ruleScopeSchema,
  severitySchema,
  type ActiveEvolutionJob,
  type CriticResult,
  type DiscardReason,
  type EvolutionCard,
  type EvolutionPreferences,
  type EvolutionRule,
  type EvolutionSkillDraft,
  type EvolutionSnapshot,
  type RuleCategory,
  type RuleScope,
} from "../shared/contracts.js";
import {
  collectWorkspaceEvidence,
  deleteMergedLocalBranch,
  deliverWorktreeBranchToMain,
  detectProjectContext,
  exportSkillFile,
  resolveDefaultBranch,
  resolveProjectIdentity,
  sanitizeSkillSlug,
  syncProjectRulesFile,
} from "./git-evidence.js";
import {
  buildAutoDreamPrompt,
  buildAutoReworkInstruction,
  buildCompoundRulePrompt,
  buildCriticPrompt,
  buildDispatchFixPrompt,
  buildDogfoodPrompt,
  buildRuleInjectionBlock,
  buildTurnSummaryPrompt,
  extractJsonObject,
} from "./prompts.js";
import { EvolutionStore, type PersistedEvolutionState } from "./store.js";

const CORRECTION_PATTERNS = [
  /不对|不是这样|别这样|不要改|别动|不要用|改错了|漏了|没接上|还是有问题|重新改|以后都|记住|统一改成|不要再/,
  /\b(don't|do not|wrong|instead|remember to|always use|never use|broken|still failing)\b/i,
];

const PREFERRED_PROVIDERS = [
  "claude",
  "codex",
  "antigravity",
  "opencode",
  "copilot",
  "pi",
  "omp",
] as const;

const UNATTENDED_MODE_IDS = [
  "bypassPermissions",
  "full-access",
  "allow-all",
  "full",
  "yolo",
  "auto",
  "acceptEdits",
  "build",
] as const;

const WRITE_TOOL_PATTERN =
  /\b(write|edit|multiedit|notebookedit|apply_patch|patch|delete|remove|unlink|mkdir|rename)\b/i;

const SHELL_TOOL_PATTERN = /^(bash|shell|run_command|exec|terminal|command)/i;

const MUTATING_SHELL_PATTERN =
  /(^|[;&|]\s*)(rm|mv|cp|chmod|chown|truncate|dd|mkdir|rmdir|touch|tee|git\s+(commit|push|reset|checkout|clean|rebase|merge|cherry-pick|revert|stash|add|rm|mv)|npm\s+(install|i|uninstall|ci|publish|update)|pnpm\s+(add|install|remove)|yarn\s+(add|remove))(\s|$)|sed\s+-i|(^|[^2>])>{1,2}\s*[^&]/i;

const MAX_READONLY_PERMISSION_ROUNDS = 24;

interface PermissionLike {
  id: string;
  name: string;
  kind: string;
  description?: string;
  input?: Record<string, unknown>;
}

function extractCommandText(permission: PermissionLike): string {
  const raw = permission.input?.command ?? permission.input?.cmd ?? permission.description ?? "";
  return typeof raw === "string" ? raw : "";
}

export function evaluateReadOnlyPermission(
  permission: PermissionLike,
): PaseoAgentPermissionResponse {
  if (permission.kind !== "tool") {
    return {
      behavior: "deny",
      message: "只读后台巡检/审阅模式不支持交互提问或模式切换，请直接完成只读核验并输出结论。",
    };
  }
  if (WRITE_TOOL_PATTERN.test(permission.name)) {
    return {
      behavior: "deny",
      message: "只读后台巡检/审阅模式严禁修改工作区文件，请改用只读检查并直接提交结论。",
    };
  }
  if (SHELL_TOOL_PATTERN.test(permission.name)) {
    const command = extractCommandText(permission);
    if (MUTATING_SHELL_PATTERN.test(command)) {
      return {
        behavior: "deny",
        message: "只读后台巡检/审阅模式禁止执行写操作或破坏性命令，请仅运行只读验证并提交结论。",
      };
    }
  }
  return { behavior: "allow" };
}

async function waitForReadOnlyBackgroundRun(
  handle: Pick<PaseoAgentHandle, "waitForFinish" | "refresh" | "respondToPermission">,
  timeoutMs: number,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastMessage = "";

  for (let round = 0; round < MAX_READONLY_PERMISSION_ROUNDS; round += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    const result = await handle.waitForFinish(remaining);
    if (result.lastMessage) lastMessage = result.lastMessage;
    if (result.status !== "permission") return lastMessage;

    const pending =
      result.final?.pendingPermissions && result.final.pendingPermissions.length > 0
        ? result.final.pendingPermissions
        : ((await handle.refresh?.().catch(() => null))?.agent.pendingPermissions ?? []);
    if (pending.length === 0 || !handle.respondToPermission) break;

    for (const permission of pending) {
      await handle.respondToPermission({
        requestId: permission.id,
        response: evaluateReadOnlyPermission(permission),
      });
    }
  }

  return lastMessage;
}

const dogfoodFindingInputSchema = z.object({
  title: z.string().min(1),
  severity: severitySchema.default("medium"),
  category: categorySchema.default("ux"),
  summary: z.string().min(1),
  reproSteps: z.array(z.string()).default([]),
  suggestedFix: z.string().nullable().optional(),
  acceptance: z.string().nullable().optional(),
  changedFiles: z.array(z.string()).default([]),
  previewUrl: z.string().nullable().optional(),
});

const dogfoodSubmitInputSchema = z.object({
  findings: z.array(dogfoodFindingInputSchema).max(10),
});

type DogfoodSubmission = z.output<typeof dogfoodSubmitInputSchema>;

function findingLanguageError({ findings }: DogfoodSubmission): string | null {
  const fields: string[] = [];
  for (const [index, finding] of findings.entries()) {
    const check = (field: string, value?: string | null) => {
      if (value && !/\p{Script=Han}/u.test(value)) fields.push(`findings[${index}].${field}`);
    };
    check("title", finding.title);
    check("summary", finding.summary);
    finding.reproSteps.forEach((step, i) => check(`reproSteps[${i}]`, step));
    check("suggestedFix", finding.suggestedFix);
    check("acceptance", finding.acceptance);
  }
  return fields.length
    ? `请将以下字段写成简体中文：${fields.join("、")}。保留命令、路径、产品名及报错原文，重新提交同一批完整发现。`
    : null;
}

const criticSubmitInputSchema = z.object({
  verdict: criticVerdictSchema,
  score: z.number().min(0).max(100),
  summary: z.string().min(1),
  previewUrl: z.string().nullable().optional(),
  checks: z.array(evidenceCheckSchema).default([]),
  issues: z.array(criticIssueSchema).default([]),
});

const compoundModelOutputSchema = z.object({
  title: z.string().min(1),
  category: ruleCategorySchema.default("workflow"),
  ruleText: z.string().min(1),
  rationale: z.string().default(""),
});

const dreamModelOutputSchema = z.object({
  summary: z.string().min(1),
  disableRuleIds: z.array(z.string()).default([]),
  newRules: z
    .array(
      z.object({
        title: z.string().min(1),
        scope: ruleScopeSchema.default("project"),
        category: ruleCategorySchema.default("workflow"),
        ruleText: z.string().min(1),
        rationale: z.string().default(""),
      }),
    )
    .default([]),
  skillDraft: z
    .object({
      slug: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      content: z.string().min(1),
    })
    .nullable()
    .optional(),
});

const turnSummaryOutputSchema = z.object({
  title: z.string().min(1),
  summary: z.string().min(1),
  severity: severitySchema.default("medium"),
  category: categorySchema.default("quality"),
});

interface ActiveDogfoodRun {
  runId: string;
  projectKey: string;
  projectName: string;
  submitted: boolean;
  createdCards: EvolutionCard[];
}

interface ModelOverride {
  provider?: string;
  model?: string;
}

function severityWeight(severity: EvolutionCard["severity"]): number {
  switch (severity) {
    case "blocker":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    case "low":
      return 3;
  }
}

function resolveModelSelection(
  prefs: EvolutionPreferences,
  projectKey?: string,
  override?: ModelOverride,
): { provider: string; model: string } {
  const overrideProvider = override?.provider?.trim() ?? "";
  const overrideModel = override?.model?.trim() ?? "";
  if (overrideProvider && overrideModel) {
    return { provider: overrideProvider, model: overrideModel };
  }
  if (projectKey) {
    const projectCfg = prefs.projectConfigs[projectKey];
    const projProvider = projectCfg?.provider?.trim() ?? "";
    const projModel = projectCfg?.model?.trim() ?? "";
    if (projProvider && projModel) {
      return { provider: projProvider, model: projModel };
    }
  }
  return {
    provider: prefs.provider.trim(),
    model: prefs.model.trim(),
  };
}

interface ActiveCriticRun {
  runId: string;
  cardId: string;
  projectKey: string;
  projectName: string;
  sourceAgentId: string | null;
  workingCwd: string;
  autoDeliverOnPass: boolean;
  submitted: boolean;
}

function truncateText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1)}…`;
}

function stripLegacyFixedPrefix(title: string): string {
  const cleaned = title.replace(/^已修复\s*·\s*/, "").trim();
  return cleaned || title.trim();
}

function inferCategoryFromText(text: string): RuleCategory {
  if (/按钮|布局|窄屏|手机|弹窗|视觉|样式|交互|体验|ui|ux|responsive|mobile/i.test(text))
    return "ux";
  if (/文案|提示|标题|翻译|语言|copy|seo/i.test(text)) return "copy";
  if (/测试|验收|单测|e2e|lint|typecheck|test/i.test(text)) return "testing";
  if (/禁止|不要|严禁|安全|权限|密钥|token|guardrail|never/i.test(text)) return "guardrails";
  if (/架构|接口|协议|数据库|模块|重构|schema|api/i.test(text)) return "architecture";
  return "workflow";
}

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s，。！？、,.!?:;：；()（）【】[\]"`'_-]+/g, "")
    .trim();
}

function collectDuplicateRuleIds(
  rules: readonly EvolutionRule[],
  alreadyDisabled: ReadonlySet<string>,
): Set<string> {
  const disableIds = new Set(alreadyDisabled);
  const seen = new Map<string, string>();
  for (const rule of rules) {
    if (!rule.enabled || disableIds.has(rule.id)) continue;
    const normalized = normalizeForDedupe(
      `${rule.scope}:${rule.projectKey ?? ""}:${rule.ruleText}`,
    );
    if (seen.has(normalized)) {
      disableIds.add(rule.id);
    } else {
      seen.set(normalized, rule.id);
    }
  }
  return disableIds;
}

function buildDeterministicSkillDraft(input: {
  projectName: string | null;
  scopedRules: readonly EvolutionRule[];
  disableIds: ReadonlySet<string>;
  existingSkills: readonly EvolutionSkillDraft[];
}): z.output<typeof dreamModelOutputSchema>["skillDraft"] {
  const active = input.scopedRules
    .filter((rule) => rule.enabled && !input.disableIds.has(rule.id))
    .slice(0, 12);
  if (active.length < 3) return null;

  const slugBase = input.projectName
    ? `${input.projectName}-evolution-playbook`
    : "clawmuse-evolution-playbook";
  const slug = sanitizeSkillSlug(slugBase);
  if (input.existingSkills.some((skill) => skill.slug === slug)) return null;

  const bullets = active
    .map((rule) => `- **[${rule.category}] ${rule.title}**：${rule.ruleText}`)
    .join("\n");
  const scopeTitle = input.projectName ?? "跨项目";
  return {
    slug,
    title: `${scopeTitle} 验收操作手册`,
    description: `从 ${active.length} 条实战要求整理而成的可复用操作手册。`,
    content: [
      "---",
      `name: ${slug}`,
      `description: "${scopeTitle} 核心产品规范与常见避坑清单，编码与验收前优先核对。"`,
      "---",
      "",
      `# ${scopeTitle} 验收操作手册`,
      "",
      "在实现新功能或修改现有体验前，请逐项核对以下要求：",
      "",
      bullets,
    ].join("\n"),
  };
}

function applyDreamMutations(input: {
  store: EvolutionStore;
  state: PersistedEvolutionState;
  disableIds: ReadonlySet<string>;
  newRulesToCreate: readonly z.output<typeof dreamModelOutputSchema>["newRules"][number][];
  skillDraftToCreate: z.output<typeof dreamModelOutputSchema>["skillDraft"];
  filterKey: string | null;
  projectName: string | null;
}): { mergedRules: number; createdRules: number; createdSkills: number } {
  const { store, state, disableIds, newRulesToCreate, skillDraftToCreate, filterKey, projectName } =
    input;
  const now = Date.now();
  let mergedRules = 0;
  let createdRules = 0;
  let createdSkills = 0;

  if (disableIds.size > 0 || newRulesToCreate.length > 0) {
    store.recordRevisionLocked(
      state,
      `Auto-Dream 整理（停用 ${disableIds.size} 条重复/过时，新增 ${newRulesToCreate.length} 条）`,
    );
  }

  for (const rule of state.rules) {
    if (disableIds.has(rule.id) && rule.enabled) {
      rule.enabled = false;
      rule.updatedAt = now;
      mergedRules += 1;
    }
  }

  for (const candidate of newRulesToCreate) {
    const dupKey = normalizeForDedupe(candidate.ruleText);
    const exists = state.rules.some(
      (existing) => existing.enabled && normalizeForDedupe(existing.ruleText) === dupKey,
    );
    if (exists) continue;
    state.rules.unshift({
      id: randomUUID(),
      scope: candidate.scope,
      projectKey: candidate.scope === "global" ? null : filterKey,
      projectName: candidate.scope === "global" ? null : projectName,
      category: candidate.category,
      title: truncateText(candidate.title, 48),
      ruleText: truncateText(candidate.ruleText, 360),
      rationale: truncateText(candidate.rationale || "Auto-Dream 自动归纳", 200),
      source: "auto_dream",
      enabled: true,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    createdRules += 1;
  }

  if (skillDraftToCreate) {
    const slug = sanitizeSkillSlug(skillDraftToCreate.slug);
    const existing = state.skills.find((item) => item.slug === slug);
    if (existing) {
      existing.title = skillDraftToCreate.title;
      existing.description = skillDraftToCreate.description;
      existing.content = skillDraftToCreate.content;
      existing.updatedAt = now;
    } else {
      state.skills.unshift({
        id: randomUUID(),
        slug,
        projectKey: filterKey,
        projectName,
        title: skillDraftToCreate.title,
        description: skillDraftToCreate.description,
        content: skillDraftToCreate.content,
        exportedPath: null,
        createdAt: now,
        updatedAt: now,
      });
      createdSkills += 1;
    }
  }

  state.lastDreamAt = now;
  state.eventsSinceLastDream = 0;
  return { mergedRules, createdRules, createdSkills };
}

export interface EvolutionEngineDeps {
  store: EvolutionStore;
  settings: PluginSettings<typeof preferences.schema>;
  generateText: PluginServerContext["generateText"];
  reportError?: (error: unknown) => void;
}

export function createEvolutionEngine(deps: EvolutionEngineDeps) {
  const { store, settings, generateText } = deps;
  const reportError =
    deps.reportError ?? ((error: unknown) => console.error("[product-evolution]", error));

  let latestPaseo: PaseoApi | null = null;
  const activeJobs = new Map<string, ActiveEvolutionJob>();
  const activeDogfoodRuns = new Map<string, ActiveDogfoodRun>();
  const activeCriticRuns = new Map<string, ActiveCriticRun>();
  const activeDispatchCardIds = new Set<string>();
  const deliveryQueues = new Map<string, Promise<void>>();
  const fixPermissionCleanups = new Map<string, () => void>();
  const jobListeners = new Set<() => void>();
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  function notifyJobChange(): void {
    for (const listener of jobListeners) {
      try {
        listener();
      } catch {
        // Listener isolation
      }
    }
  }

  function startJob(job: ActiveEvolutionJob): () => void {
    activeJobs.set(job.id, job);
    notifyJobChange();
    return () => {
      if (activeJobs.delete(job.id)) {
        notifyJobChange();
      }
    };
  }

  async function readPrefs(): Promise<EvolutionPreferences> {
    const state = await settings.read();
    if (state.status === "ready") return state.values;
    return preferences.schema.parse({});
  }

  async function tryGenerateText(
    prompt: string,
    prefs: EvolutionPreferences,
    sessionKey: string,
    timeoutMs = 18_000,
  ): Promise<string | null> {
    if (!prefs.provider.trim() || !prefs.model.trim()) return null;
    try {
      return await generateText(
        {
          provider: prefs.provider.trim(),
          model: prefs.model.trim(),
          prompt,
          sessionKey,
        },
        { signal: AbortSignal.timeout(timeoutMs) },
      );
    } catch (error) {
      reportError(error);
      return null;
    }
  }

  async function pickDefaultModelForProvider(
    paseo: PaseoApi,
    provider: string,
    cwd?: string,
  ): Promise<string | null> {
    try {
      const result = await paseo.providers.listModels(provider as never, cwd ? { cwd } : undefined);
      const models = (result.models ?? []).filter((entry) => entry.isSelectable !== false);
      const preferred = models.find((entry) => entry.isDefault) ?? models[0];
      return preferred?.id ?? null;
    } catch {
      return null;
    }
  }

  async function resolveSpawnProvider(
    paseo: PaseoApi,
    prefs: EvolutionPreferences,
    cwd?: string,
    projectKey?: string,
    override?: ModelOverride,
  ): Promise<string> {
    const selected = resolveModelSelection(prefs, projectKey, override);
    if (selected.provider && selected.model) {
      return `${selected.provider}/${selected.model}`;
    }

    const candidates: string[] = [];
    if (selected.provider) {
      candidates.push(selected.provider);
    } else {
      const available = await paseo.providers.listAvailable();
      const ready = available.providers
        .filter((entry) => entry.available)
        .map((entry) => entry.provider);
      for (const candidate of PREFERRED_PROVIDERS) {
        if (ready.includes(candidate)) candidates.push(candidate);
      }
      for (const provider of ready) {
        if (!candidates.includes(provider)) candidates.push(provider);
      }
    }

    for (const provider of candidates) {
      const modelId = await pickDefaultModelForProvider(paseo, provider, cwd);
      if (modelId) return `${provider}/${modelId}`;
    }

    throw new Error("未能自动解析可用模型，请在「AI 助理 → 自动找活」中手动选择一个模型");
  }

  async function resolveUnattendedModeId(
    paseo: PaseoApi,
    providerTarget: string,
    cwd?: string,
  ): Promise<string | undefined> {
    const providerId = providerTarget.split("/")[0]?.trim();
    if (!providerId || typeof paseo.providers.listModes !== "function") return undefined;
    try {
      const result = await paseo.providers.listModes(
        providerId as never,
        cwd ? { cwd } : undefined,
      );
      const modes = (result.modes ?? []) as ReadonlyArray<{ id: string; isUnattended?: boolean }>;
      const unattended = modes.find((mode) => mode.isUnattended);
      if (unattended) return unattended.id;
      for (const candidate of UNATTENDED_MODE_IDS) {
        if (modes.some((mode) => mode.id === candidate)) return candidate;
      }
    } catch {
      // Best-effort mode selection; runtime permission watcher acts as fallback.
    }
    return undefined;
  }

  function stopWatchingFixPermissions(agentId: string): void {
    const stop = fixPermissionCleanups.get(agentId);
    if (stop) {
      fixPermissionCleanups.delete(agentId);
      stop();
    }
  }

  function watchAutoFixPermissions(handle: PaseoAgentHandle): void {
    if (
      typeof handle.subscribe !== "function" ||
      typeof handle.respondToPermission !== "function"
    ) {
      return;
    }
    stopWatchingFixPermissions(handle.id);
    const answeredIds = new Set<string>();
    const respond = (permissions: readonly PermissionLike[] | null | undefined) => {
      if (!permissions?.length) return;
      for (const permission of permissions) {
        if (answeredIds.has(permission.id)) continue;
        answeredIds.add(permission.id);
        const response: PaseoAgentPermissionResponse =
          permission.kind === "tool"
            ? { behavior: "allow" }
            : {
                behavior: "deny",
                message: "自动修复模式无需人工确认，请直接按需求和项目规范完成实现与验证。",
              };
        void handle.respondToPermission({ requestId: permission.id, response }).catch(reportError);
      }
    };
    respond(handle.pendingPermissions as readonly PermissionLike[] | null | undefined);
    const unsubscribe = handle.subscribe((update) => {
      if (update.kind === "remove") {
        stopWatchingFixPermissions(handle.id);
        return;
      }
      if (update.kind === "upsert") {
        respond(update.agent.pendingPermissions as readonly PermissionLike[] | undefined);
        if (update.agent.archivedAt) stopWatchingFixPermissions(handle.id);
      }
    });
    fixPermissionCleanups.set(handle.id, unsubscribe);
  }

  async function extractAssistantMessages(paseo: PaseoApi, agentId: string): Promise<string[]> {
    try {
      const page = await paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 30 });
      const texts: string[] = [];
      for (const entry of page.entries.toReversed()) {
        if (entry.item.type === "assistant_message" && entry.item.text.trim()) {
          texts.push(entry.item.text);
        }
      }
      return texts;
    } catch {
      return [];
    }
  }

  async function extractStructuredFallback<T>(
    paseo: PaseoApi,
    agentId: string,
    lastMessage: string,
    schema: z.ZodType<T>,
  ): Promise<{ parsed: T | null; latestText: string }> {
    const candidates: string[] = [];
    if (lastMessage.trim()) candidates.push(lastMessage);
    const timelineTexts = await extractAssistantMessages(paseo, agentId);
    for (const text of timelineTexts) {
      if (!candidates.includes(text)) candidates.push(text);
    }
    for (const text of candidates) {
      const attempt = schema.safeParse(extractJsonObject(text));
      if (attempt.success) return { parsed: attempt.data, latestText: text };
    }
    return { parsed: null, latestText: candidates[0] ?? "" };
  }

  async function findWorkspaceIdForProject(
    paseo: PaseoApi,
    projectKey: string,
  ): Promise<string | undefined> {
    try {
      const list = await paseo.workspaces.list();
      for (const ws of list.entries) {
        if (ws.background || !ws.workspaceDirectory) continue;
        const wsIdentity = await resolveProjectIdentity(ws.workspaceDirectory);
        if (wsIdentity.projectKey === projectKey) return ws.id;
      }
    } catch {
      // Best-effort lookup
    }
    return undefined;
  }

  async function extractLastTurnTexts(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<{ userText: string; assistantText: string }> {
    try {
      const page = await paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 24 });
      let userText = "";
      let assistantText = "";
      for (const entry of page.entries.toReversed()) {
        if (!assistantText && entry.item.type === "assistant_message") {
          assistantText = entry.item.text;
        } else if (!userText && entry.item.type === "user_message") {
          userText = entry.item.text;
        }
        if (userText && assistantText) break;
      }
      return { userText, assistantText };
    } catch {
      return { userText: "", assistantText: "" };
    }
  }

  function enqueueProjectDelivery(projectKey: string, task: () => Promise<void>): Promise<void> {
    const previous = deliveryQueues.get(projectKey) ?? Promise.resolve();
    const run = previous.then(task, task);
    const cleanup = () => {
      if (deliveryQueues.get(projectKey) === settled) deliveryQueues.delete(projectKey);
      return undefined;
    };
    const settled = run.then(cleanup, cleanup);
    deliveryQueues.set(projectKey, settled);
    return run;
  }

  async function sendOrRespawnFixAgent(
    paseo: PaseoApi,
    card: EvolutionCard,
    instruction: string,
  ): Promise<string> {
    if (card.sourceAgentId) {
      try {
        await paseo.agents.ref(card.sourceAgentId).send(instruction, {
          activeTurnBehavior: "steer",
        });
        return card.sourceAgentId;
      } catch {
        // Fall through and spawn a fresh unattended agent in the existing worktree/repo.
      }
    }

    const prefs = await readPrefs();
    const lookedUp = await lookupCwdFromHandles(paseo, card.workspaceId, card.sourceAgentId);
    const workingCwd = lookedUp.cwd ?? card.projectKey;
    const providerTarget = await resolveSpawnProvider(paseo, prefs, workingCwd, card.projectKey);
    const modeId = await resolveUnattendedModeId(paseo, providerTarget, workingCwd);
    const fixLabels = {
      [ROLE_LABEL_KEY]: "fix",
      [TARGET_CARD_LABEL_KEY]: card.id,
    };
    const created = await paseo.agents.create({
      config: { provider: providerTarget, ...(modeId ? { modeId } : {}) },
      cwd: workingCwd,
      ...(lookedUp.workspaceId ? { workspaceId: lookedUp.workspaceId } : {}),
      title: truncateText(stripLegacyFixedPrefix(card.title), 60),
      prompt: instruction,
      labels: fixLabels,
      metadata: fixLabels,
    });
    watchAutoFixPermissions(created);
    await store.mutate((state) => {
      const found = state.cards.find((candidate) => candidate.id === card.id);
      if (!found) return;
      found.sourceAgentId = created.id;
      if (created.workspaceId && !found.workspaceId) found.workspaceId = created.workspaceId;
      found.updatedAt = Date.now();
    });
    return created.id;
  }

  async function autoDeliverFixBranch(
    paseo: PaseoApi,
    card: EvolutionCard,
    workingCwd: string,
  ): Promise<void> {
    return enqueueProjectDelivery(card.projectKey, async () => {
      const cleanTitle = stripLegacyFixedPrefix(card.title);
      const stopJob = startJob({
        id: randomUUID(),
        kind: "deliver",
        label: `自动合入并推送 · ${truncateText(cleanTitle, 26)}`,
        projectKey: card.projectKey,
        startedAt: Date.now(),
      });
      try {
        const result = await deliverWorktreeBranchToMain({
          projectRoot: card.projectKey,
          worktreeDir: workingCwd,
          commitTitle: cleanTitle,
        });

        if (!result.ok) {
          await store.mutate((state) => {
            const found = state.cards.find((candidate) => candidate.id === card.id);
            if (!found) return;
            found.title = cleanTitle;
            found.status = "pending";
            found.summary = `自动合入/推送受阻：${result.error}。\n${found.summary}`;
            found.updatedAt = Date.now();
          });
          return;
        }

        if (card.sourceAgentId) stopWatchingFixPermissions(card.sourceAgentId);
        if (result.mergedFromWorktree && card.workspaceId) {
          await paseo.workspaces
            .ref(card.workspaceId)
            .archive()
            .catch(() => {});
          await deleteMergedLocalBranch(card.projectKey, result.sourceBranch, {
            force: Boolean(result.mergedViaTempWorktree),
          }).catch(() => {});
        }

        const shortSha = result.commitSha ? result.commitSha.slice(0, 7) : "";
        let deliveryNote: string;
        if (result.pushed && result.mergedViaTempWorktree) {
          deliveryNote = `已自动合入并推送到远端 ${result.targetBranch}${shortSha ? `（${shortSha}）` : ""}（主工作区有未提交改动，未改动本地文件）。`;
        } else if (result.pushed) {
          deliveryNote = `已自动合入 ${result.targetBranch} 并推送${shortSha ? `（${shortSha}）` : ""}。`;
        } else {
          deliveryNote = `已自动合入本地 ${result.targetBranch}${shortSha ? `（${shortSha}）` : ""}（未配置远端仓库）。`;
        }

        await store.mutate((state) => {
          const found = state.cards.find((candidate) => candidate.id === card.id);
          if (!found) return;
          found.title = cleanTitle;
          found.status = "accepted";
          found.evidence.branch = result.targetBranch;
          if (result.commitSha) found.evidence.commitSha = result.commitSha;
          found.summary = `${deliveryNote}\n${found.summary}`;
          found.updatedAt = Date.now();
        });
      } catch (error) {
        reportError(error);
        const reason = error instanceof Error ? error.message : String(error);
        await store
          .mutate((state) => {
            const found = state.cards.find((candidate) => candidate.id === card.id);
            if (!found) return;
            found.title = cleanTitle;
            found.status = "pending";
            found.summary = `自动合入/推送异常：${reason}。\n${found.summary}`;
            found.updatedAt = Date.now();
          })
          .catch(reportError);
      } finally {
        stopJob();
      }
    });
  }

  async function applyCriticSubmission(
    run: ActiveCriticRun,
    input: z.output<typeof criticSubmitInputSchema>,
    criticAgentId: string | null,
    paseo: PaseoApi | null,
  ): Promise<void> {
    run.submitted = true;
    const prefs = await readPrefs();

    let shouldTriggerRework = false;
    let shouldAutoDeliver = false;
    let cardForNextStep: EvolutionCard | null = null;
    let reworkRound = 0;

    await store.mutate((state) => {
      const card = state.cards.find((candidate) => candidate.id === run.cardId);
      if (!card) return;

      const priorReworks = card.critic?.autoReworkCount ?? 0;
      const allowAutoRework = run.autoDeliverOnPass || prefs.autoReworkOnCriticFail;
      const canAutoRework =
        input.verdict === "needs_work" &&
        allowAutoRework &&
        Boolean(card.sourceAgentId) &&
        priorReworks < prefs.maxAutoReworkRounds;

      const nextCritic: CriticResult = {
        verdict: input.verdict,
        score: Math.round(input.score),
        summary: truncateText(input.summary, 600),
        issues: input.issues.slice(0, 12),
        reviewedAt: Date.now(),
        criticAgentId,
        autoReworkCount: canAutoRework ? priorReworks + 1 : priorReworks,
      };

      card.critic = nextCritic;
      card.updatedAt = Date.now();
      if (input.previewUrl) card.evidence.previewUrl = input.previewUrl;
      if (input.checks.length > 0) card.evidence.checks = input.checks.slice(0, 12);

      if (input.verdict !== "pass") {
        const rank = { blocker: 0, high: 1, medium: 2, low: 3 };
        card.severity = input.issues.reduce<EvolutionCard["severity"]>(
          (current, issue) => (rank[issue.severity] < rank[current] ? issue.severity : current),
          "medium",
        );
      }

      store.recordFeedbackLocked(state, {
        projectKey: run.projectKey,
        projectName: run.projectName,
        kind: input.verdict === "pass" ? "critic_pass" : "critic_fail",
        reasonTag: input.verdict,
        text: `${card.title}: ${input.summary}${
          input.issues[0] ? ` (${input.issues[0].message})` : ""
        }`,
      });

      if (canAutoRework) {
        card.status = "reworking";
        state.autoReworksTriggered += 1;
        shouldTriggerRework = true;
        cardForNextStep = { ...card };
        reworkRound = nextCritic.autoReworkCount;
      } else if (run.autoDeliverOnPass && input.verdict === "pass") {
        card.status = "reworking";
        shouldAutoDeliver = true;
        cardForNextStep = { ...card };
      } else if (card.status === "reworking") {
        card.status = "pending";
      }
    });

    if (shouldTriggerRework && cardForNextStep && paseo) {
      const instruction = buildAutoReworkInstruction(cardForNextStep, reworkRound);
      try {
        await sendOrRespawnFixAgent(paseo, cardForNextStep, instruction);
      } catch (error) {
        reportError(error);
        await store.mutate((state) => {
          const card = state.cards.find((candidate) => candidate.id === run.cardId);
          if (card && card.status === "reworking") {
            card.status = "pending";
            card.updatedAt = Date.now();
          }
        });
      }
      return;
    }

    if (shouldAutoDeliver && cardForNextStep && paseo) {
      await autoDeliverFixBranch(paseo, cardForNextStep, run.workingCwd);
    }
  }

  async function submitFindings(
    run: ActiveDogfoodRun,
    input: DogfoodSubmission,
    sourceAgentId: string,
    workspaceId: string | null,
  ): Promise<{ text: string; isError?: boolean }> {
    const error = findingLanguageError(input);
    if (error) return { isError: true, text: error };
    const result = await store.addFindings(
      run.projectKey,
      run.projectName,
      input.findings.map((finding) => ({
        severity: finding.severity,
        category: finding.category,
        workspaceId,
        sourceAgentId,
        title: truncateText(finding.title, 100),
        summary: truncateText(finding.summary, 1200),
        reproSteps: finding.reproSteps.slice(0, 8),
        suggestedFix: finding.suggestedFix ? truncateText(finding.suggestedFix, 800) : null,
        acceptance: finding.acceptance ? truncateText(finding.acceptance, 600) : null,
        evidence: {
          branch: null,
          commitSha: null,
          changedFiles: finding.changedFiles.slice(0, 20),
          diffStat: null,
          previewUrl: finding.previewUrl ?? null,
          checks: [],
          artifacts: [],
        },
      })),
    );
    run.submitted = true;
    run.createdCards.push(...result.created);
    return {
      text: `已记录 ${result.created.length} 条新发现，跳过 ${result.skipped} 条重复项。`,
    };
  }

  const submitFindingsTool = defineAgentTool({
    name: "evolution_submit_findings",
    title: "提交产品巡检发现",
    description:
      "将巡检发现提交到进化收件箱。标题、摘要、复现步骤、改法和验收标准均用简体中文，技术标识保留原文。",
    input: dogfoodSubmitInputSchema,
    async execute(input, { agent }) {
      const runId =
        typeof agent.metadata[RUN_ID_LABEL_KEY] === "string"
          ? agent.metadata[RUN_ID_LABEL_KEY]
          : "";
      const run = activeDogfoodRuns.get(runId);
      if (!run) return { isError: true, text: "未找到对应的巡检任务上下文。" };
      return submitFindings(run, input, agent.id, agent.workspaceId);
    },
  });

  const submitCriticTool = defineAgentTool({
    name: "evolution_submit_critic",
    title: "提交独立 Critic 审阅结论",
    description: "提交独立 Critic 的评分、结论、核验检查和缺陷列表。",
    input: criticSubmitInputSchema,
    async execute(input, { agent, paseo }) {
      const runId =
        typeof agent.metadata[RUN_ID_LABEL_KEY] === "string"
          ? agent.metadata[RUN_ID_LABEL_KEY]
          : "";
      const run = activeCriticRuns.get(runId);
      if (!run) return { isError: true, text: "未找到对应的 Critic 审阅任务上下文。" };
      await applyCriticSubmission(run, input, agent.id, paseo);
      return { text: `已提交独立 Critic 结论：${input.verdict} (${Math.round(input.score)}/100)` };
    },
  });

  async function maybeScheduleAutoDream(projectKey?: string): Promise<void> {
    const prefs = await readPrefs();
    if (prefs.autoDreamThreshold <= 0) return;
    const state = await store.getState();
    if (state.eventsSinceLastDream < prefs.autoDreamThreshold) return;
    if ([...activeJobs.values()].some((job) => job.kind === "dream")) return;
    void runAutoDream({ projectKey }).catch(reportError);
  }

  async function handleAgentOpenBefore(
    request: PluginHookRequests["agent.open.before"],
  ): Promise<PluginHookRequests["agent.open.before"] | undefined> {
    if (request.purpose !== "interactive") return undefined;

    const role = request.labels[ROLE_LABEL_KEY];
    if (role === "dogfood") return { ...request, tools: [...request.tools, submitFindingsTool] };
    if (role === "critic") return { ...request, tools: [...request.tools, submitCriticTool] };
    if (request.background || !request.workspaceId) return undefined;

    const prefs = await readPrefs();
    if (!prefs.injectRulesOnOpen) return undefined;

    const identity = await resolveProjectIdentity(request.cwd);
    const rules = await store.getActiveRulesForProject(identity.projectKey, prefs.maxInjectedRules);
    const block = buildRuleInjectionBlock(rules);
    if (!block) return undefined;

    void store.incrementRuleHits(rules.map((rule) => rule.id)).catch(reportError);
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), block],
    };
  }

  function handleAgentPromptBefore(
    request: PluginHookRequests["agent.prompt.before"],
    paseo: PaseoApi,
  ): PluginHookRequests["agent.prompt.before"] {
    latestPaseo = paseo;
    const trimmed = request.text.trim();
    if (trimmed.length >= 6 && CORRECTION_PATTERNS.some((pattern) => pattern.test(trimmed))) {
      void (async () => {
        try {
          const snapshot = await paseo.agents.ref(request.agentId).refresh();
          if (!snapshot || snapshot.agent.background) return;
          const identity = await resolveProjectIdentity(snapshot.agent.cwd);
          await store.mutate((state) => {
            store.recordFeedbackLocked(state, {
              projectKey: identity.projectKey,
              projectName: identity.projectName,
              kind: "correction",
              reasonTag: inferCategoryFromText(trimmed),
              text: truncateText(trimmed, 400),
            });
          });
          await maybeScheduleAutoDream(identity.projectKey);
        } catch (error) {
          reportError(error);
        }
      })();
    }
    return request;
  }

  async function summarizeTurnOutcome(input: {
    agentId: string;
    agentTitle: string | null;
    projectName: string;
    userText: string;
    assistantText: string;
    changedFiles: readonly string[];
    failed: boolean;
    errorMessage: string | null;
    prefs: EvolutionPreferences;
  }): Promise<{
    title: string;
    summary: string;
    severity: EvolutionCard["severity"];
    category: EvolutionCard["category"];
  }> {
    const defaultSummary = input.failed
      ? `执行失败：${input.errorMessage ?? "未知错误"}`
      : truncateText(
          input.assistantText ||
            (input.changedFiles.length > 0
              ? `改动 ${input.changedFiles.length} 个文件，待验收。`
              : "本轮已完成，待验收。"),
          400,
        );
    const fallback = {
      title:
        input.agentTitle?.trim() ||
        truncateText(input.userText, 48) ||
        `${input.projectName} 改动待验收`,
      summary: defaultSummary,
      severity: (input.failed ? "high" : "medium") as EvolutionCard["severity"],
      category: (input.failed ? "bug" : "quality") as EvolutionCard["category"],
    };

    const aiRaw = await tryGenerateText(
      buildTurnSummaryPrompt({
        projectName: input.projectName,
        userPrompt: input.userText,
        assistantReply: input.assistantText,
        changedFiles: input.changedFiles,
        failed: input.failed,
      }),
      input.prefs,
      `turn-summary-${input.agentId}`,
      12_000,
    );
    if (!aiRaw) return fallback;
    const parsed = turnSummaryOutputSchema.safeParse(extractJsonObject(aiRaw));
    if (!parsed.success) return fallback;
    return {
      title: truncateText(parsed.data.title, 80),
      summary: truncateText(parsed.data.summary, 500),
      severity: parsed.data.severity,
      category: parsed.data.category,
    };
  }

  async function resolveTurnSourceFinding(
    metadata: Record<string, unknown>,
  ): Promise<EvolutionCard | null> {
    const targetCardId =
      typeof metadata[TARGET_CARD_LABEL_KEY] === "string" ? metadata[TARGET_CARD_LABEL_KEY] : null;
    if (!targetCardId) return null;
    const state = await store.getState();
    return state.cards.find((card) => card.id === targetCardId) ?? null;
  }

  function extractRoleLabel(metadata: Record<string, unknown>): string | null {
    return typeof metadata[ROLE_LABEL_KEY] === "string" ? metadata[ROLE_LABEL_KEY] : null;
  }

  function buildReviewCardFromTurn(input: {
    event: PluginHookEvents["agent.turn.after"];
    identity: { projectKey: string; projectName: string };
    gitSnapshot: Awaited<ReturnType<typeof collectWorkspaceEvidence>>;
    turnTexts: { userText: string; assistantText: string };
    sourceFinding: EvolutionCard | null;
    status: EvolutionCard["status"];
    meta: {
      title: string;
      summary: string;
      severity: EvolutionCard["severity"];
      category: EvolutionCard["category"];
    };
  }) {
    const { event, identity, gitSnapshot, turnTexts, sourceFinding, status, meta } = input;
    const fallbackAcceptance = turnTexts.userText ? truncateText(turnTexts.userText, 400) : null;
    return {
      kind: "review" as const,
      status,
      severity: sourceFinding?.severity ?? meta.severity,
      category: sourceFinding?.category ?? meta.category,
      projectKey: identity.projectKey,
      projectName: identity.projectName,
      workspaceId: event.agent.workspaceId,
      sourceAgentId: event.agent.id,
      dispatchedAgentId: null,
      title: sourceFinding ? stripLegacyFixedPrefix(sourceFinding.title) : meta.title,
      summary: meta.summary,
      reproSteps: sourceFinding?.reproSteps ?? [],
      suggestedFix: null,
      acceptance: sourceFinding?.acceptance ?? fallbackAcceptance,
      discardReason: null,
      discardNote: null,
      evidence: gitSnapshot.evidence,
      critic: null,
      proposedRule: null,
    };
  }

  function shouldIgnoreTurnEvent(
    event: PluginHookEvents["agent.turn.after"],
    role: string | null,
  ): boolean {
    if (event.agent.background || role === "dogfood" || role === "critic") return true;
    return event.outcome.kind === "canceled";
  }

  function schedulePostTurnCritic(
    paseo: PaseoApi,
    cardId: string,
    cwd: string,
    options: {
      autoDeliver: boolean;
      autoCriticEnabled: boolean;
      failed: boolean;
      hasChanges: boolean;
    },
  ): void {
    if (options.autoDeliver) {
      void runCritic(paseo, { cardId, cwd, autoDeliverOnPass: true }).catch(reportError);
      return;
    }
    if (!options.failed && options.autoCriticEnabled && options.hasChanges) {
      void runCritic(paseo, { cardId }).catch(reportError);
    }
  }

  async function handleAgentTurnAfter(
    event: PluginHookEvents["agent.turn.after"],
    paseo: PaseoApi,
  ): Promise<void> {
    latestPaseo = paseo;
    const role = extractRoleLabel(event.agent.metadata);
    if (shouldIgnoreTurnEvent(event, role)) return;

    const prefs = await readPrefs();
    const isFixTurn = role === "fix";
    if (!isFixTurn && !prefs.autoCaptureTurns) return;

    const failed = event.outcome.kind === "failed";
    const identity = await resolveProjectIdentity(event.agent.cwd);
    const baseBranch = identity.isGit ? await resolveDefaultBranch(identity.projectKey) : null;
    const [gitSnapshot, turnTexts, sourceFinding] = await Promise.all([
      collectWorkspaceEvidence(event.agent.cwd, { baseBranch }),
      extractLastTurnTexts(paseo, event.agent.id),
      resolveTurnSourceFinding(event.agent.metadata),
    ]);
    if (!isFixTurn && !failed && !gitSnapshot.hasChanges) return;

    const meta = await summarizeTurnOutcome({
      agentId: event.agent.id,
      agentTitle: sourceFinding ? stripLegacyFixedPrefix(sourceFinding.title) : event.agent.title,
      projectName: identity.projectName,
      userText: sourceFinding?.title || turnTexts.userText,
      assistantText: turnTexts.assistantText,
      changedFiles: gitSnapshot.evidence.changedFiles,
      failed,
      errorMessage: event.outcome.kind === "failed" ? event.outcome.error.message : null,
      prefs,
    });

    const autoDeliver = isFixTurn && !failed && gitSnapshot.hasChanges;
    const effectiveSummary =
      isFixTurn && !failed && !gitSnapshot.hasChanges
        ? `修复任务已结束，但未产生代码改动：${meta.summary}`
        : meta.summary;

    const card = await store.upsertReviewCard(
      buildReviewCardFromTurn({
        event,
        identity,
        gitSnapshot,
        turnTexts,
        sourceFinding,
        status: autoDeliver ? "reworking" : "pending",
        meta: { ...meta, summary: effectiveSummary },
      }),
    );

    schedulePostTurnCritic(paseo, card.id, event.agent.cwd, {
      autoDeliver,
      autoCriticEnabled: prefs.autoCriticOnTurnEnd,
      failed,
      hasChanges: gitSnapshot.hasChanges,
    });
  }

  async function autoDispatchTopFindings(
    paseo: PaseoApi,
    cards: readonly EvolutionCard[],
    maxDispatch: number,
  ): Promise<void> {
    const candidates = [...cards]
      .filter((card) => card.severity !== "low")
      .sort((a, b) => severityWeight(a.severity) - severityWeight(b.severity))
      .slice(0, Math.max(1, Math.min(3, maxDispatch)));
    for (const candidate of candidates) {
      try {
        const { backgroundTask } = await startDispatchCard(paseo, candidate);
        await backgroundTask;
      } catch (error) {
        reportError(error);
      }
    }
  }

  async function runDogfood(
    paseo: PaseoApi,
    input: {
      projectKey: string;
      projectName?: string;
      focus?: string;
      provider?: string;
      model?: string;
      autoFix?: boolean;
    },
  ): Promise<{ jobId: string; started: boolean; message: string }> {
    latestPaseo = paseo;
    const identity = await resolveProjectIdentity(input.projectKey);
    const projectName = input.projectName?.trim() || identity.projectName;

    const alreadyRunning = [...activeJobs.values()].find(
      (job) => job.kind === "dogfood" && job.projectKey === identity.projectKey,
    );
    if (alreadyRunning) {
      return {
        jobId: alreadyRunning.id,
        started: false,
        message: `项目「${projectName}」已有正在运行的巡检任务`,
      };
    }

    const prefs = await readPrefs();
    const projectCfg = prefs.projectConfigs[identity.projectKey];
    const effectiveFocus = input.focus?.trim() || projectCfg?.focus?.trim() || undefined;
    const shouldAutoFix =
      input.autoFix ?? (prefs.autopilotEnabled && prefs.autopilotMode === "auto_fix");
    const providerTarget = await resolveSpawnProvider(
      paseo,
      prefs,
      identity.projectKey,
      identity.projectKey,
      {
        provider: input.provider,
        model: input.model,
      },
    );
    const runId = randomUUID();
    const stopJob = startJob({
      id: runId,
      kind: "dogfood",
      label: `后台巡检 · ${projectName}`,
      projectKey: identity.projectKey,
      startedAt: Date.now(),
    });

    const runState: ActiveDogfoodRun = {
      runId,
      projectKey: identity.projectKey,
      projectName,
      submitted: false,
      createdCards: [],
    };
    activeDogfoodRuns.set(runId, runState);

    void (async () => {
      let agentId: string | null = null;
      try {
        const [context, activeRules, fullState] = await Promise.all([
          detectProjectContext(identity.projectKey),
          store.getActiveRulesForProject(identity.projectKey, 15),
          store.getState(),
        ]);

        const recentDiscards = fullState.feedbackEvents.filter(
          (event) => event.projectKey === identity.projectKey && event.kind === "discard_finding",
        );
        const openFindingTitles = fullState.cards
          .filter(
            (card) =>
              card.projectKey === identity.projectKey &&
              card.kind === "finding" &&
              card.status !== "discarded",
          )
          .map((card) => card.title);

        const prompt = buildDogfoodPrompt({
          projectName,
          projectRoot: identity.projectKey,
          focus: effectiveFocus,
          journeys: context.journeys,
          packageScripts: context.packageScripts,
          agentsGuide: context.agentsGuide,
          activeRules,
          recentDiscards,
          openFindingTitles,
        });

        const existingWorkspaceId = await findWorkspaceIdForProject(paseo, identity.projectKey);
        const handle = await paseo.agents.create({
          config: { provider: providerTarget },
          cwd: identity.projectKey,
          ...(existingWorkspaceId ? { workspaceId: existingWorkspaceId } : {}),
          title: `后台巡检 · ${projectName}`,
          prompt,
          background: true,
          labels: {
            [ROLE_LABEL_KEY]: "dogfood",
            [RUN_ID_LABEL_KEY]: runId,
          },
          metadata: {
            [ROLE_LABEL_KEY]: "dogfood",
            [RUN_ID_LABEL_KEY]: runId,
          },
        });
        agentId = handle.id;
        let lastMessage = await waitForReadOnlyBackgroundRun(handle, 10 * 60_000);
        for (let attempt = 0; !runState.submitted; attempt++) {
          const { parsed } = await extractStructuredFallback(
            paseo,
            handle.id,
            lastMessage,
            dogfoodSubmitInputSchema,
          );
          if (!parsed?.findings.length) {
            if (attempt > 0) throw new Error("巡检未返回修正后的中文工单。");
            await store.mutate((state) => {
              state.lastDogfoodByProject[identity.projectKey] = Date.now();
            });
            break;
          }
          const result = await submitFindings(runState, parsed, handle.id, handle.workspaceId);
          if (!result.isError) break;
          if (attempt > 0) throw new Error(result.text);
          await handle.send(result.text + " 如无法调用提交工具，请按原有 JSON 格式回复。");
          lastMessage = await waitForReadOnlyBackgroundRun(handle, 2 * 60_000);
        }

        if (shouldAutoFix && runState.createdCards.length > 0) {
          await autoDispatchTopFindings(paseo, runState.createdCards, prefs.maxAutoDispatchPerRun);
        }
      } catch (error) {
        reportError(error);
      } finally {
        activeDogfoodRuns.delete(runId);
        stopJob();
        if (agentId)
          await paseo.agents
            .ref(agentId)
            .archive()
            .catch(() => {});
      }
    })();

    return {
      jobId: runId,
      started: true,
      message: shouldAutoFix
        ? `已启动「${projectName}」后台巡检（${providerTarget}），发现高价值问题将自动开分支修复`
        : `已启动「${projectName}」后台巡检（${providerTarget}），完成后会推送到待拍板`,
    };
  }

  async function lookupCwdFromHandles(
    paseo: PaseoApi,
    workspaceId: string | null,
    sourceAgentId: string | null,
  ): Promise<{ cwd: string | null; workspaceId: string | null }> {
    if (workspaceId) {
      const ws = await paseo.workspaces
        .ref(workspaceId)
        .refresh()
        .catch(() => null);
      if (ws?.workspaceDirectory) return { cwd: ws.workspaceDirectory, workspaceId };
    }
    if (sourceAgentId) {
      const ag = await paseo.agents
        .ref(sourceAgentId)
        .refresh()
        .catch(() => null);
      if (ag?.agent.cwd) {
        return { cwd: ag.agent.cwd, workspaceId: workspaceId ?? ag.agent.workspaceId ?? null };
      }
    }
    return { cwd: null, workspaceId };
  }

  async function resolveCriticTarget(
    paseo: PaseoApi,
    input: { cardId?: string; workspaceId?: string; agentId?: string; cwd?: string },
  ): Promise<{
    existingCard: EvolutionCard | null;
    workingCwd: string;
    workspaceId: string | null;
    sourceAgentId: string | null;
  }> {
    const state = await store.getState();
    let existingCard: EvolutionCard | null = null;
    if (input.cardId) {
      existingCard = state.cards.find((card) => card.id === input.cardId) ?? null;
    }
    if (!existingCard && input.workspaceId) {
      existingCard =
        state.cards.find(
          (card) =>
            card.kind === "review" &&
            card.workspaceId === input.workspaceId &&
            (card.status === "pending" || card.status === "reworking"),
        ) ?? null;
    }
    let workingCwd = input.cwd ?? null;
    let workspaceId = input.workspaceId ?? existingCard?.workspaceId ?? null;
    const sourceAgentId = input.agentId ?? existingCard?.sourceAgentId ?? null;

    if (!workingCwd) {
      const lookedUp = await lookupCwdFromHandles(paseo, workspaceId, sourceAgentId);
      workingCwd = lookedUp.cwd ?? existingCard?.projectKey ?? null;
      workspaceId = lookedUp.workspaceId;
    }
    if (!workingCwd) throw new Error("无法定位待审阅的工作区目录");

    return { existingCard, workingCwd, workspaceId, sourceAgentId };
  }

  async function runCritic(
    paseo: PaseoApi,
    input: {
      cardId?: string;
      workspaceId?: string;
      agentId?: string;
      cwd?: string;
      focus?: string;
      autoDeliverOnPass?: boolean;
    },
  ): Promise<{ jobId: string; started: boolean; message: string }> {
    latestPaseo = paseo;
    const resolved = await resolveCriticTarget(paseo, input);
    const identity = await resolveProjectIdentity(resolved.workingCwd);
    const baseBranch = identity.isGit ? await resolveDefaultBranch(identity.projectKey) : null;
    const gitSnapshot = await collectWorkspaceEvidence(resolved.workingCwd, { baseBranch });

    const targetCard =
      resolved.existingCard ??
      (await store.upsertReviewCard({
        kind: "review",
        status: "pending",
        severity: "medium",
        category: "quality",
        projectKey: identity.projectKey,
        projectName: identity.projectName,
        workspaceId: resolved.workspaceId,
        sourceAgentId: resolved.sourceAgentId,
        dispatchedAgentId: null,
        title: `${identity.projectName} · 独立 Critic 核验`,
        summary: gitSnapshot.hasChanges
          ? `正在核验 ${gitSnapshot.evidence.changedFiles.length} 个改动文件。`
          : "正在核验当前工作区状态。",
        reproSteps: [],
        suggestedFix: null,
        acceptance: input.focus?.trim() || null,
        discardReason: null,
        discardNote: null,
        evidence: gitSnapshot.evidence,
        critic: null,
        proposedRule: null,
      }));

    const alreadyRunning = [...activeCriticRuns.values()].find(
      (run) => run.cardId === targetCard.id,
    );
    if (alreadyRunning) {
      return {
        jobId: alreadyRunning.runId,
        started: false,
        message: "该成果已在独立 Critic 核验中",
      };
    }

    const prefs = await readPrefs();
    const providerTarget = await resolveSpawnProvider(
      paseo,
      prefs,
      resolved.workingCwd,
      identity.projectKey,
    );
    const runId = randomUUID();
    const stopJob = startJob({
      id: runId,
      kind: "critic",
      label: `独立复核 · ${targetCard.title}`,
      projectKey: identity.projectKey,
      startedAt: Date.now(),
    });

    const runState: ActiveCriticRun = {
      runId,
      cardId: targetCard.id,
      projectKey: identity.projectKey,
      projectName: identity.projectName,
      sourceAgentId: resolved.sourceAgentId,
      workingCwd: resolved.workingCwd,
      autoDeliverOnPass: Boolean(input.autoDeliverOnPass),
      submitted: false,
    };
    activeCriticRuns.set(runId, runState);

    void (async () => {
      let criticAgentId: string | null = null;
      try {
        const [activeRules, turnTexts] = await Promise.all([
          store.getActiveRulesForProject(identity.projectKey, 15),
          resolved.sourceAgentId
            ? extractLastTurnTexts(paseo, resolved.sourceAgentId)
            : Promise.resolve({ userText: "", assistantText: "" }),
        ]);

        const prompt = buildCriticPrompt({
          projectName: identity.projectName,
          branch: gitSnapshot.evidence.branch,
          diffStat: gitSnapshot.evidence.diffStat,
          diffPreview: gitSnapshot.diffPreview,
          changedFiles: gitSnapshot.evidence.changedFiles,
          userIntent: targetCard.acceptance || turnTexts.userText || targetCard.title,
          assistantSummary: turnTexts.assistantText || targetCard.summary,
          focus: input.focus,
          activeRules,
        });

        const handle = await paseo.agents.create({
          config: { provider: providerTarget },
          cwd: resolved.workingCwd,
          ...(resolved.workspaceId ? { workspaceId: resolved.workspaceId } : {}),
          title: `独立 Critic · ${identity.projectName}`,
          prompt,
          background: true,
          labels: {
            [ROLE_LABEL_KEY]: "critic",
            [RUN_ID_LABEL_KEY]: runId,
            [TARGET_CARD_LABEL_KEY]: targetCard.id,
          },
          metadata: {
            [ROLE_LABEL_KEY]: "critic",
            [RUN_ID_LABEL_KEY]: runId,
            [TARGET_CARD_LABEL_KEY]: targetCard.id,
          },
        });
        criticAgentId = handle.id;
        const lastMessage = await waitForReadOnlyBackgroundRun(handle, 8 * 60_000);

        if (!runState.submitted) {
          const { parsed, latestText } = await extractStructuredFallback(
            paseo,
            handle.id,
            lastMessage,
            criticSubmitInputSchema,
          );
          const fallbackPayload = parsed ?? {
            verdict: "needs_decision" as const,
            score: 70,
            summary:
              truncateText(latestText, 300) || "独立 Critic 未返回结构化评分，请主人快速确认。",
            checks: [],
            issues: [],
          };
          await applyCriticSubmission(runState, fallbackPayload, handle.id, paseo);
        }
      } catch (error) {
        reportError(error);
        if (runState.autoDeliverOnPass) {
          await store
            .mutate((state) => {
              const card = state.cards.find((candidate) => candidate.id === runState.cardId);
              if (card && card.status === "reworking") {
                card.status = "pending";
                card.updatedAt = Date.now();
              }
            })
            .catch(reportError);
        }
      } finally {
        activeCriticRuns.delete(runId);
        stopJob();
        if (criticAgentId)
          await paseo.agents
            .ref(criticAgentId)
            .archive()
            .catch(() => {});
      }
    })();

    return {
      jobId: runId,
      started: true,
      message: `已启动独立 Critic 核验「${targetCard.title}」`,
    };
  }

  async function resolveCompoundContext(
    paseo: PaseoApi,
    input: { projectKey?: string; projectName?: string; cwd?: string; agentId?: string },
  ): Promise<{ projectKey: string; projectName: string; conversationContext: string }> {
    let projectKey = input.projectKey?.trim() || "";
    let projectName = input.projectName?.trim() || "";
    let conversationContext = "";

    if (input.agentId) {
      const [snapshot, turns] = await Promise.all([
        paseo.agents
          .ref(input.agentId)
          .refresh()
          .catch(() => null),
        extractLastTurnTexts(paseo, input.agentId),
      ]);
      if (snapshot?.agent.cwd && !projectKey) {
        const identity = await resolveProjectIdentity(snapshot.agent.cwd);
        projectKey = identity.projectKey;
        projectName = projectName || identity.projectName;
      }
      conversationContext = [
        turns.userText ? `用户最近输入：${truncateText(turns.userText, 500)}` : "",
        turns.assistantText ? `Agent 最近回复：${truncateText(turns.assistantText, 700)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    } else if (input.cwd && !projectKey) {
      const identity = await resolveProjectIdentity(input.cwd);
      projectKey = identity.projectKey;
      projectName = projectName || identity.projectName;
    }

    if (projectKey) {
      const identity = await resolveProjectIdentity(projectKey);
      projectKey = identity.projectKey;
      if (!projectName) projectName = identity.projectName;
    }
    return {
      projectKey,
      projectName: projectName || "全局规范",
      conversationContext,
    };
  }

  async function compoundRule(
    paseo: PaseoApi,
    input: {
      projectKey?: string;
      projectName?: string;
      cwd?: string;
      agentId?: string;
      text?: string;
      scope: RuleScope;
      autoApprove: boolean;
    },
  ): Promise<{ rule: EvolutionRule | null; card: EvolutionCard | null; message: string }> {
    latestPaseo = paseo;
    const ctx = await resolveCompoundContext(paseo, input);
    const rawFeedback =
      input.text?.trim() || ctx.conversationContext || "请补充更具体的产品规范或研发约束。";

    const prefs = await readPrefs();
    const stopJob = startJob({
      id: randomUUID(),
      kind: "compound",
      label: `提炼进化规则 · ${ctx.projectName}`,
      projectKey: ctx.projectKey || "global",
      startedAt: Date.now(),
    });

    try {
      let title = truncateText(rawFeedback.split(/[。\n!?！？]/)[0] || rawFeedback, 24);
      let category: RuleCategory = inferCategoryFromText(rawFeedback);
      let ruleText = truncateText(rawFeedback, 280);
      let rationale = "来自人工反馈沉淀（Compound）";

      const aiRaw = await tryGenerateText(
        buildCompoundRulePrompt({
          projectName: ctx.projectName,
          scope: input.scope,
          feedbackText: rawFeedback,
          conversationContext: ctx.conversationContext,
        }),
        prefs,
        "compound-rule",
      );
      if (aiRaw) {
        const parsed = compoundModelOutputSchema.safeParse(extractJsonObject(aiRaw));
        if (parsed.success) {
          title = truncateText(parsed.data.title, 40);
          category = parsed.data.category;
          ruleText = truncateText(parsed.data.ruleText, 360);
          rationale = truncateText(parsed.data.rationale || rationale, 200);
        }
      }

      if (input.autoApprove) {
        const rule = await store.mutate((state) => {
          store.recordRevisionLocked(state, `Compound 新增规则：${title}`);
          const now = Date.now();
          const created: EvolutionRule = {
            id: randomUUID(),
            scope: input.scope,
            projectKey: input.scope === "global" ? null : ctx.projectKey || null,
            projectName: input.scope === "global" ? null : ctx.projectName,
            category,
            title,
            ruleText,
            rationale,
            source: "compound_feedback",
            enabled: true,
            hitCount: 0,
            createdAt: now,
            updatedAt: now,
          };
          state.rules.unshift(created);
          return created;
        });
        return {
          rule,
          card: null,
          message: `已沉淀并启用规则「${rule.title}」，后续新会话将跨模型自动生效`,
        };
      }

      const card = await store.mutate((state) => {
        const now = Date.now();
        const created: EvolutionCard = {
          id: randomUUID(),
          kind: "rule_proposal",
          status: "pending",
          severity: "medium",
          category: "quality",
          projectKey: ctx.projectKey || "global",
          projectName: ctx.projectName,
          workspaceId: null,
          sourceAgentId: input.agentId ?? null,
          dispatchedAgentId: null,
          title: `提炼规则：${title}`,
          summary: ruleText,
          reproSteps: [],
          suggestedFix: null,
          acceptance: rationale,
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
          proposedRule: { title, scope: input.scope, category, ruleText, rationale },
          createdAt: now,
          updatedAt: now,
        };
        state.cards.unshift(created);
        return created;
      });
      return {
        rule: null,
        card,
        message: `已生成待审进化规则「${title}」，可在进化收件箱一键启用`,
      };
    } finally {
      stopJob();
    }
  }

  async function acceptCard(cardId: string) {
    let createdRule: EvolutionRule | null = null;
    let message = "已确认验收";
    const card = await store.mutate((state) => {
      const target = state.cards.find((c) => c.id === cardId);
      if (!target) throw new Error("收件箱卡片不存在");
      target.status = "accepted";
      target.updatedAt = Date.now();
      if (target.kind === "rule_proposal" && target.proposedRule) {
        store.recordRevisionLocked(state, `启用规则：${target.proposedRule.title}`);
        const now = Date.now();
        createdRule = {
          id: randomUUID(),
          scope: target.proposedRule.scope,
          projectKey: target.proposedRule.scope === "global" ? null : target.projectKey,
          projectName: target.proposedRule.scope === "global" ? null : target.projectName,
          category: target.proposedRule.category,
          title: target.proposedRule.title,
          ruleText: target.proposedRule.ruleText,
          rationale: target.proposedRule.rationale,
          source: "compound_feedback",
          enabled: true,
          hitCount: 0,
          createdAt: now,
          updatedAt: now,
        };
        state.rules.unshift(createdRule);
        message = `已启用规则「${createdRule.title}」`;
      } else if (target.kind === "finding") {
        store.recordFeedbackLocked(state, {
          projectKey: target.projectKey,
          projectName: target.projectName,
          kind: "accept_finding",
          reasonTag: target.category,
          text: target.title,
        });
        message = "已采纳该发现";
      }
      return { ...target };
    });
    return { card, createdRule, dispatchedAgentId: null, message };
  }

  async function discardCard(
    paseo: PaseoApi,
    target: EvolutionCard,
    input: {
      discardReason?: DiscardReason;
      instruction?: string;
      compoundRule?: boolean;
      ruleScope?: RuleScope;
    },
  ) {
    const reason = input.discardReason ?? "low_value";
    const note = input.instruction?.trim() || null;
    const card = await store.mutate((state) => {
      const found = state.cards.find((c) => c.id === target.id);
      if (!found) throw new Error("收件箱卡片不存在");
      found.status = "discarded";
      found.discardReason = reason;
      found.discardNote = note;
      found.updatedAt = Date.now();
      store.recordFeedbackLocked(state, {
        projectKey: found.projectKey,
        projectName: found.projectName,
        kind: "discard_finding",
        reasonTag: reason,
        text: `${found.title}${note ? `（${note}）` : ""}`,
      });
      return { ...found };
    });

    let createdRule: EvolutionRule | null = null;
    if (input.compoundRule && note) {
      const compounded = await compoundRule(paseo, {
        projectKey: target.projectKey,
        projectName: target.projectName,
        text: `避免此类问题或建议（${target.title}）：${note}`,
        scope: input.ruleScope ?? "project",
        autoApprove: true,
      });
      createdRule = compounded.rule;
    }

    await maybeScheduleAutoDream(target.projectKey);
    return {
      card,
      createdRule,
      dispatchedAgentId: null,
      message: createdRule
        ? `已丢弃并沉淀规则「${createdRule.title}」，后续巡检将自动避开此类方向`
        : "已丢弃并记录偏好，后续巡检将自动避开同类噪音",
    };
  }

  async function reworkCard(
    paseo: PaseoApi,
    target: EvolutionCard,
    input: { instruction?: string; compoundRule?: boolean; ruleScope?: RuleScope },
  ) {
    const instruction = input.instruction?.trim();
    if (!instruction) throw new Error("请输入具体修改意见后再打回");

    let dispatchedAgentId: string | null = null;
    if (target.sourceAgentId) {
      await paseo.agents.ref(target.sourceAgentId).send(instruction, {
        activeTurnBehavior: "steer",
      });
    } else {
      const prefs = await readPrefs();
      const providerTarget = await resolveSpawnProvider(
        paseo,
        prefs,
        target.projectKey,
        target.projectKey,
      );
      const modeId = await resolveUnattendedModeId(paseo, providerTarget, target.projectKey);
      const created = await paseo.agents.create({
        config: { provider: providerTarget, ...(modeId ? { modeId } : {}) },
        cwd: target.projectKey,
        title: `返工修改 · ${target.title}`,
        prompt: `针对「${target.title}」的修改要求：\n${instruction}`,
      });
      watchAutoFixPermissions(created);
      dispatchedAgentId = created.id;
    }

    const card = await store.mutate((state) => {
      const found = state.cards.find((c) => c.id === target.id);
      if (!found) throw new Error("收件箱卡片不存在");
      found.status = "reworking";
      if (dispatchedAgentId) found.sourceAgentId = dispatchedAgentId;
      found.updatedAt = Date.now();
      store.recordFeedbackLocked(state, {
        projectKey: found.projectKey,
        projectName: found.projectName,
        kind: "rework_instruction",
        reasonTag: found.category,
        text: `${found.title} → ${instruction}`,
      });
      return { ...found };
    });

    let createdRule: EvolutionRule | null = null;
    if (input.compoundRule) {
      const compounded = await compoundRule(paseo, {
        projectKey: target.projectKey,
        projectName: target.projectName,
        agentId: target.sourceAgentId ?? undefined,
        text: instruction,
        scope: input.ruleScope ?? "project",
        autoApprove: true,
      });
      createdRule = compounded.rule;
    }

    await maybeScheduleAutoDream(target.projectKey);
    return {
      card,
      createdRule,
      dispatchedAgentId,
      message: createdRule
        ? `已打回修改，并沉淀规则「${createdRule.title}」`
        : "已将修改意见发回执行 Agent",
    };
  }

  async function runDispatchFixInBackground(paseo: PaseoApi, target: EvolutionCard): Promise<void> {
    if (disposed) return;
    const prefs = await readPrefs();
    const [providerTarget, activeRules, identity] = await Promise.all([
      resolveSpawnProvider(paseo, prefs, target.projectKey, target.projectKey),
      store.getActiveRulesForProject(target.projectKey, prefs.maxInjectedRules),
      resolveProjectIdentity(target.projectKey),
    ]);
    const modeId = await resolveUnattendedModeId(paseo, providerTarget, identity.projectKey);
    const agentConfig = { provider: providerTarget, ...(modeId ? { modeId } : {}) };
    const prompt = buildDispatchFixPrompt(target, activeRules);
    const fixLabels = {
      [ROLE_LABEL_KEY]: "fix",
      [TARGET_CARD_LABEL_KEY]: target.id,
    };

    let spawnedAgentId: string;
    let spawnedWorkspaceId: string | null = null;

    if (identity.isGit) {
      const workspace = await paseo.workspaces.create({
        title: truncateText(target.title, 48),
        source: { kind: "worktree", cwd: identity.projectKey, action: "branch-off" },
      });
      spawnedWorkspaceId = workspace.id;
      const created = await workspace.agents.create({
        config: agentConfig,
        title: truncateText(target.title, 60),
        prompt,
        labels: fixLabels,
        metadata: fixLabels,
      });
      watchAutoFixPermissions(created);
      spawnedAgentId = created.id;
    } else {
      const created = await paseo.agents.create({
        config: agentConfig,
        cwd: identity.projectKey,
        title: truncateText(target.title, 60),
        prompt,
        labels: fixLabels,
        metadata: fixLabels,
      });
      watchAutoFixPermissions(created);
      spawnedAgentId = created.id;
      spawnedWorkspaceId = created.workspaceId;
    }

    const dispatchedAgentId = spawnedAgentId || null;
    await store.mutate((state) => {
      const found = state.cards.find((c) => c.id === target.id);
      if (!found) return;
      found.status = "dispatched";
      found.dispatchedAgentId = dispatchedAgentId;
      if (spawnedWorkspaceId) found.workspaceId = spawnedWorkspaceId;
      found.updatedAt = Date.now();
      store.recordFeedbackLocked(state, {
        projectKey: found.projectKey,
        projectName: found.projectName,
        kind: "accept_finding",
        reasonTag: found.category,
        text: found.title,
      });
    });
  }

  async function startDispatchCard(paseo: PaseoApi, target: EvolutionCard) {
    if (activeDispatchCardIds.has(target.id) || target.status === "dispatched") {
      return {
        result: {
          card: target,
          createdRule: null,
          dispatchedAgentId: target.dispatchedAgentId,
          message: target.dispatchedAgentId
            ? "该问题已派发修复 Agent"
            : "已在后台创建分支并启动修复",
        },
        backgroundTask: Promise.resolve(),
      };
    }

    let alreadyDispatched = false;
    const card = await store.mutate((state) => {
      const found = state.cards.find((c) => c.id === target.id);
      if (!found) throw new Error("收件箱卡片不存在");
      if (found.status === "dispatched" || activeDispatchCardIds.has(found.id)) {
        alreadyDispatched = true;
        return { ...found };
      }
      found.status = "dispatched";
      found.updatedAt = Date.now();
      return { ...found };
    });

    if (alreadyDispatched) {
      return {
        result: {
          card,
          createdRule: null,
          dispatchedAgentId: card.dispatchedAgentId,
          message: card.dispatchedAgentId ? "该问题已派发修复 Agent" : "已在后台创建分支并启动修复",
        },
        backgroundTask: Promise.resolve(),
      };
    }

    activeDispatchCardIds.add(target.id);
    const stopJob = startJob({
      id: randomUUID(),
      kind: "dispatch",
      label: `开分支修复 · ${truncateText(target.title, 28)}`,
      projectKey: target.projectKey,
      startedAt: Date.now(),
    });

    const backgroundTask = (async () => {
      try {
        await runDispatchFixInBackground(paseo, target);
      } catch (error) {
        reportError(error);
        await store
          .mutate((state) => {
            const found = state.cards.find((c) => c.id === target.id);
            if (found && found.status === "dispatched" && !found.dispatchedAgentId) {
              found.status = "pending";
              found.updatedAt = Date.now();
            }
          })
          .catch(reportError);
      } finally {
        activeDispatchCardIds.delete(target.id);
        stopJob();
      }
    })();

    return {
      result: {
        card,
        createdRule: null,
        dispatchedAgentId: null,
        message: "已开始后台开分支修复",
      },
      backgroundTask,
    };
  }

  async function dispatchCard(paseo: PaseoApi, target: EvolutionCard) {
    const { result, backgroundTask } = await startDispatchCard(paseo, target);
    void backgroundTask;
    return result;
  }

  async function resumeReviewCard(paseo: PaseoApi, target: EvolutionCard) {
    const lookedUp = await lookupCwdFromHandles(paseo, target.workspaceId, target.sourceAgentId);
    const workingCwd = lookedUp.cwd ?? target.projectKey;
    const identity = await resolveProjectIdentity(workingCwd);
    const baseBranch = identity.isGit ? await resolveDefaultBranch(identity.projectKey) : null;
    const gitSnapshot = await collectWorkspaceEvidence(workingCwd, { baseBranch });
    const cleanTitle = stripLegacyFixedPrefix(target.title);

    if (!gitSnapshot.hasChanges && target.critic?.verdict !== "needs_work") {
      const card = await store.mutate((state) => {
        const found = state.cards.find((c) => c.id === target.id);
        if (!found) throw new Error("收件箱卡片不存在");
        found.title = cleanTitle;
        found.status = "discarded";
        found.summary = `该修复分支已无未合入改动或工作区已清理。\n${found.summary}`;
        found.updatedAt = Date.now();
        return { ...found };
      });
      return {
        card,
        createdRule: null,
        dispatchedAgentId: null,
        message: "该修复分支已无未合入改动或工作区已清理，已归档记录",
      };
    }

    const updatedCard = await store.mutate((state) => {
      const found = state.cards.find((c) => c.id === target.id);
      if (!found) throw new Error("收件箱卡片不存在");
      found.title = cleanTitle;
      found.status = "reworking";
      found.evidence = { ...found.evidence, ...gitSnapshot.evidence };
      if (found.critic?.verdict === "needs_work") {
        found.critic = { ...found.critic, autoReworkCount: 0 };
      }
      found.updatedAt = Date.now();
      return { ...found };
    });

    if (target.critic?.verdict === "pass" && gitSnapshot.hasChanges) {
      void autoDeliverFixBranch(paseo, updatedCard, workingCwd).catch(reportError);
      return {
        card: updatedCard,
        createdRule: null,
        dispatchedAgentId: updatedCard.sourceAgentId,
        message: "已重新发起自动合入并推送",
      };
    }

    if (target.critic?.verdict === "needs_work") {
      const instruction = buildAutoReworkInstruction(updatedCard, 1);
      void sendOrRespawnFixAgent(paseo, updatedCard, instruction).catch((error) => {
        reportError(error);
        void store
          .mutate((state) => {
            const found = state.cards.find((c) => c.id === target.id);
            if (found && found.status === "reworking") {
              found.status = "pending";
              found.updatedAt = Date.now();
            }
          })
          .catch(reportError);
      });
      return {
        card: updatedCard,
        createdRule: null,
        dispatchedAgentId: updatedCard.sourceAgentId,
        message: "已让 AI 按复核意见继续修复，通过后自动合入推送",
      };
    }

    void runCritic(paseo, {
      cardId: updatedCard.id,
      cwd: workingCwd,
      autoDeliverOnPass: true,
    }).catch(reportError);
    return {
      card: updatedCard,
      createdRule: null,
      dispatchedAgentId: updatedCard.sourceAgentId,
      message: "已启动独立复核，通过后自动合入推送",
    };
  }

  async function actCard(
    paseo: PaseoApi,
    input: {
      cardId: string;
      action: "accept" | "discard" | "rework" | "dispatch" | "run_critic" | "resume";
      instruction?: string;
      discardReason?: DiscardReason;
      compoundRule?: boolean;
      ruleScope?: RuleScope;
    },
  ): Promise<{
    card: EvolutionCard;
    createdRule: EvolutionRule | null;
    dispatchedAgentId: string | null;
    message: string;
  }> {
    latestPaseo = paseo;
    const initialState = await store.getState();
    const target = initialState.cards.find((card) => card.id === input.cardId);
    if (!target) throw new Error("收件箱卡片不存在");

    switch (input.action) {
      case "run_critic": {
        const criticRes = await runCritic(paseo, { cardId: target.id, focus: input.instruction });
        return {
          card: target,
          createdRule: null,
          dispatchedAgentId: null,
          message: criticRes.message,
        };
      }
      case "resume":
        return target.kind === "review"
          ? resumeReviewCard(paseo, target)
          : dispatchCard(paseo, target);
      case "accept":
        return target.kind === "review"
          ? resumeReviewCard(paseo, target)
          : acceptCard(input.cardId);
      case "discard":
        return discardCard(paseo, target, input);
      case "rework":
        return reworkCard(paseo, target, input);
      case "dispatch":
        return dispatchCard(paseo, target);
    }
  }

  async function runAutoDream(input: { projectKey?: string }): Promise<{
    mergedRules: number;
    createdRules: number;
    createdSkills: number;
    summary: string;
  }> {
    const prefs = await readPrefs();
    const filterKey = input.projectKey?.trim()
      ? (await resolveProjectIdentity(input.projectKey)).projectKey
      : null;
    const stopJob = startJob({
      id: randomUUID(),
      kind: "dream",
      label: filterKey ? `Auto-Dream 整理 · ${basename(filterKey)}` : "Auto-Dream 全局记忆整理",
      projectKey: filterKey ?? "global",
      startedAt: Date.now(),
    });

    try {
      const current = await store.getState();
      const scopedRules = filterKey
        ? current.rules.filter((rule) => rule.scope === "global" || rule.projectKey === filterKey)
        : current.rules;
      const scopedFeedback = filterKey
        ? current.feedbackEvents.filter((event) => event.projectKey === filterKey)
        : current.feedbackEvents;
      const projectName = filterKey
        ? (current.cards.find((card) => card.projectKey === filterKey)?.projectName ??
          basename(filterKey))
        : null;

      let aiDisableIds = new Set<string>();
      const newRulesToCreate: z.output<typeof dreamModelOutputSchema>["newRules"] = [];
      let skillDraftToCreate: z.output<typeof dreamModelOutputSchema>["skillDraft"] = null;
      let summary = "";

      const aiRaw = await tryGenerateText(
        buildAutoDreamPrompt({ projectName, rules: scopedRules, recentFeedback: scopedFeedback }),
        prefs,
        "auto-dream",
        20_000,
      );
      if (aiRaw) {
        const parsed = dreamModelOutputSchema.safeParse(extractJsonObject(aiRaw));
        if (parsed.success) {
          summary = parsed.data.summary;
          aiDisableIds = new Set(parsed.data.disableRuleIds);
          newRulesToCreate.push(...parsed.data.newRules.slice(0, 3));
          skillDraftToCreate = parsed.data.skillDraft ?? null;
        }
      }

      const disableIds = collectDuplicateRuleIds(scopedRules, aiDisableIds);
      if (!skillDraftToCreate) {
        skillDraftToCreate = buildDeterministicSkillDraft({
          projectName,
          scopedRules,
          disableIds,
          existingSkills: current.skills,
        });
      }

      const counts = await store.mutate((state) =>
        applyDreamMutations({
          store,
          state,
          disableIds,
          newRulesToCreate,
          skillDraftToCreate,
          filterKey,
          projectName,
        }),
      );

      return {
        ...counts,
        summary:
          summary ||
          `整理完成：归并/停用 ${counts.mergedRules} 条重复规则，新增 ${counts.createdRules} 条规则，生成 ${counts.createdSkills} 份 Skill 草案。`,
      };
    } finally {
      stopJob();
    }
  }

  async function getSnapshot(paseo: PaseoApi, projectKey?: string): Promise<EvolutionSnapshot> {
    latestPaseo = paseo;
    const normalizedFilter = projectKey?.trim()
      ? (await resolveProjectIdentity(projectKey)).projectKey
      : undefined;

    let knownProjects: { projectKey: string; projectName: string; rootPath: string }[] = [];
    try {
      const list = await paseo.projects.list();
      knownProjects = await Promise.all(
        list.projects.map(async (entry) => {
          const identity = await resolveProjectIdentity(entry.projectRootPath);
          return {
            projectKey: identity.projectKey,
            projectName: entry.projectCustomName?.trim() || entry.projectDisplayName,
            rootPath: identity.projectKey,
          };
        }),
      );
    } catch {
      knownProjects = [];
    }
    return store.buildSnapshot({
      projectKey: normalizedFilter,
      knownProjects,
      activeJobs: [...activeJobs.values()],
    });
  }

  async function upsertRule(input: {
    id?: string;
    scope: RuleScope;
    projectKey?: string | null;
    projectName?: string | null;
    category: RuleCategory;
    title: string;
    ruleText: string;
    rationale?: string;
    enabled?: boolean;
  }): Promise<EvolutionRule> {
    const normalizedKey =
      input.scope === "global" || !input.projectKey
        ? null
        : (await resolveProjectIdentity(input.projectKey)).projectKey;

    return store.mutate((state) => {
      const now = Date.now();
      const existing = input.id ? state.rules.find((rule) => rule.id === input.id) : undefined;
      store.recordRevisionLocked(
        state,
        existing ? `更新规则：${input.title}` : `新增规则：${input.title}`,
      );
      if (existing) {
        existing.scope = input.scope;
        existing.projectKey =
          input.scope === "global" ? null : (normalizedKey ?? existing.projectKey);
        existing.projectName =
          input.scope === "global" ? null : (input.projectName ?? existing.projectName);
        existing.category = input.category;
        existing.title = truncateText(input.title, 60);
        existing.ruleText = truncateText(input.ruleText, 500);
        existing.rationale = truncateText(input.rationale ?? existing.rationale, 240);
        if (input.enabled !== undefined) existing.enabled = input.enabled;
        existing.updatedAt = now;
        return { ...existing };
      }
      const created: EvolutionRule = {
        id: randomUUID(),
        scope: input.scope,
        projectKey: normalizedKey,
        projectName:
          input.scope === "global"
            ? null
            : (input.projectName ?? (normalizedKey ? basename(normalizedKey) : null)),
        category: input.category,
        title: truncateText(input.title, 60),
        ruleText: truncateText(input.ruleText, 500),
        rationale: truncateText(input.rationale ?? "", 240),
        source: "manual",
        enabled: input.enabled ?? true,
        hitCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      state.rules.unshift(created);
      return { ...created };
    });
  }

  async function toggleRule(ruleId: string, enabled: boolean): Promise<EvolutionRule> {
    return store.mutate((state) => {
      const rule = state.rules.find((item) => item.id === ruleId);
      if (!rule) throw new Error("规则不存在");
      store.recordRevisionLocked(state, `${enabled ? "启用" : "停用"}规则：${rule.title}`);
      rule.enabled = enabled;
      rule.updatedAt = Date.now();
      return { ...rule };
    });
  }

  async function deleteRule(ruleId: string): Promise<boolean> {
    return store.mutate((state) => {
      const index = state.rules.findIndex((item) => item.id === ruleId);
      if (index === -1) return false;
      const target = state.rules[index]!;
      store.recordRevisionLocked(state, `删除规则：${target.title}`);
      state.rules.splice(index, 1);
      return true;
    });
  }

  async function syncRulesToRepo(
    projectKey: string,
  ): Promise<{ filePath: string; ruleCount: number }> {
    const identity = await resolveProjectIdentity(projectKey);
    const rules = await store.getActiveRulesForProject(identity.projectKey, 100);
    return syncProjectRulesFile(identity.projectKey, rules);
  }

  async function exportSkill(
    skillId: string,
    projectKeyOverride?: string,
  ): Promise<{ filePath: string; skill: EvolutionSkillDraft }> {
    const current = await store.getState();
    const skill = current.skills.find((item) => item.id === skillId);
    if (!skill) throw new Error("Skill 草案不存在");
    const targetRoot = projectKeyOverride?.trim() || skill.projectKey;
    if (!targetRoot) throw new Error("请先指定要导出到的目标项目");
    const identity = await resolveProjectIdentity(targetRoot);
    const filePath = await exportSkillFile(identity.projectKey, skill);
    const updated = await store.mutate((state) => {
      const entry = state.skills.find((item) => item.id === skillId);
      if (!entry) throw new Error("Skill 草案不存在");
      entry.exportedPath = filePath;
      entry.updatedAt = Date.now();
      return { ...entry };
    });
    return { filePath, skill: updated };
  }

  async function rollbackRevision(
    revisionId: string,
  ): Promise<{ restoredRuleCount: number; message: string }> {
    return store.mutate((state) => {
      const target = state.revisions.find((item) => item.id === revisionId);
      if (!target) throw new Error("指定的修订快照不存在");
      store.recordRevisionLocked(state, `回滚前自动备份（目标：${target.reason}）`);
      state.rules = target.rulesSnapshot.map((rule) => ({ ...rule }));
      return {
        restoredRuleCount: state.rules.length,
        message: `已回滚规则库至「${target.reason}」（共 ${state.rules.length} 条规则）`,
      };
    });
  }

  async function captureWorkspace(
    paseo: PaseoApi,
    input: { workspaceId: string; agentId?: string; note?: string },
  ): Promise<EvolutionCard> {
    latestPaseo = paseo;
    const ws = await paseo.workspaces.ref(input.workspaceId).refresh();
    if (!ws?.workspaceDirectory) throw new Error("当前工作区不可用");
    const [identity, gitSnapshot] = await Promise.all([
      resolveProjectIdentity(ws.workspaceDirectory),
      collectWorkspaceEvidence(ws.workspaceDirectory),
    ]);
    return store.upsertReviewCard({
      kind: "review",
      status: "pending",
      severity: "medium",
      category: "quality",
      projectKey: identity.projectKey,
      projectName: identity.projectName,
      workspaceId: input.workspaceId,
      sourceAgentId: input.agentId ?? null,
      dispatchedAgentId: null,
      title: input.note?.trim() || ws.title || `${identity.projectName} · 手动采集待审`,
      summary:
        gitSnapshot.evidence.changedFiles.length > 0
          ? `共改动 ${gitSnapshot.evidence.changedFiles.length} 个文件（分支 ${gitSnapshot.evidence.branch ?? "当前"}），已收入进化收件箱。`
          : "当前工作区无未提交 diff，已收入进化收件箱以便发起巡检或 Critic。",
      reproSteps: [],
      suggestedFix: null,
      acceptance: input.note?.trim() || null,
      discardReason: null,
      discardNote: null,
      evidence: gitSnapshot.evidence,
      critic: null,
      proposedRule: null,
    });
  }

  function startPeriodicLoop(): void {
    if (periodicTimer) return;
    periodicTimer = setInterval(
      () => {
        if (disposed || !latestPaseo) return;
        void (async () => {
          const prefs = await readPrefs();
          if (!prefs.autopilotEnabled || prefs.autoDogfoodIntervalHours <= 0) return;
          const intervalMs = prefs.autoDogfoodIntervalHours * 60 * 60 * 1000;
          const current = await store.getState();
          const projects = await latestPaseo!.projects.list().catch(() => null);
          if (!projects) return;
          const now = Date.now();
          for (const project of projects.projects) {
            const identity = await resolveProjectIdentity(project.projectRootPath);
            const projectCfg = prefs.projectConfigs[identity.projectKey];
            if (!projectCfg?.enabled) continue;
            const lastAt = current.lastDogfoodByProject[identity.projectKey] ?? 0;
            if (now - lastAt >= intervalMs) {
              await runDogfood(latestPaseo!, {
                projectKey: identity.projectKey,
                projectName: project.projectCustomName?.trim() || project.projectDisplayName,
                focus: projectCfg.focus || undefined,
                provider: projectCfg.provider || undefined,
                model: projectCfg.model || undefined,
                autoFix: prefs.autopilotMode === "auto_fix",
              });
              break;
            }
          }
        })().catch(reportError);
      },
      5 * 60 * 1000,
    );
    if (typeof periodicTimer === "object" && periodicTimer !== null && "unref" in periodicTimer) {
      (periodicTimer as { unref(): void }).unref();
    }
  }

  function subscribeLiveUpdates(
    onChange: (payload: { revision: number; pendingCount: number; activeJobs: number }) => void,
  ): () => void {
    const pushCurrent = () => {
      void (async () => {
        const state = await store.getState();
        onChange({
          revision: state.revision,
          pendingCount: state.cards.filter((card) => card.status === "pending").length,
          activeJobs: activeJobs.size,
        });
      })().catch(reportError);
    };
    const offStore = store.subscribe((change) => {
      onChange({
        revision: change.revision,
        pendingCount: change.pendingCount,
        activeJobs: activeJobs.size,
      });
    });
    jobListeners.add(pushCurrent);
    return () => {
      offStore();
      jobListeners.delete(pushCurrent);
    };
  }

  function dispose(): void {
    disposed = true;
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
    for (const stop of fixPermissionCleanups.values()) stop();
    fixPermissionCleanups.clear();
    jobListeners.clear();
  }

  startPeriodicLoop();

  return {
    handleAgentOpenBefore,
    handleAgentPromptBefore,
    handleAgentTurnAfter,
    getSnapshot,
    actCard,
    runDogfood,
    runCritic,
    compoundRule,
    upsertRule,
    toggleRule,
    deleteRule,
    syncRulesToRepo,
    runAutoDream,
    exportSkill,
    rollbackRevision,
    captureWorkspace,
    subscribeLiveUpdates,
    dispose,
  };
}
