import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PLUGIN_ID = "product-evolution";
export const ROLE_LABEL_KEY = "product-evolution.role";
export const RUN_ID_LABEL_KEY = "product-evolution.runId";
export const TARGET_CARD_LABEL_KEY = "product-evolution.cardId";

export const severitySchema = z.enum(["blocker", "high", "medium", "low"]);
export type EvolutionSeverity = z.output<typeof severitySchema>;

export const categorySchema = z.enum([
  "ux",
  "bug",
  "performance",
  "copy",
  "architecture",
  "missing_flow",
  "quality",
]);
export type EvolutionCategory = z.output<typeof categorySchema>;

export const cardKindSchema = z.enum(["review", "finding", "rule_proposal"]);
export type EvolutionCardKind = z.output<typeof cardKindSchema>;

export const cardStatusSchema = z.enum([
  "pending",
  "reworking",
  "accepted",
  "dispatched",
  "discarded",
]);
export type EvolutionCardStatus = z.output<typeof cardStatusSchema>;

export const discardReasonSchema = z.enum([
  "low_value",
  "misunderstood",
  "too_broad",
  "already_planned",
  "expected_behavior",
  "custom",
]);
export type DiscardReason = z.output<typeof discardReasonSchema>;

export const ruleScopeSchema = z.enum(["project", "global"]);
export type RuleScope = z.output<typeof ruleScopeSchema>;

export const ruleCategorySchema = z.enum([
  "ux",
  "architecture",
  "workflow",
  "guardrails",
  "copy",
  "testing",
]);
export type RuleCategory = z.output<typeof ruleCategorySchema>;

export const ruleSourceSchema = z.enum([
  "manual",
  "compound_feedback",
  "auto_dream",
  "critic_pattern",
]);
export type RuleSource = z.output<typeof ruleSourceSchema>;

export const evidenceCheckSchema = z.object({
  name: z.string(),
  result: z.enum(["passed", "failed", "not_run"]),
  detail: z.string().optional(),
});

export const evidenceArtifactSchema = z.object({
  label: z.string(),
  pathOrUrl: z.string(),
});

export const evidenceSchema = z.object({
  branch: z.string().nullable().default(null),
  commitSha: z.string().nullable().default(null),
  changedFiles: z.array(z.string()).default([]),
  diffStat: z.string().nullable().default(null),
  previewUrl: z.string().nullable().default(null),
  checks: z.array(evidenceCheckSchema).default([]),
  artifacts: z.array(evidenceArtifactSchema).default([]),
});
export type EvolutionEvidence = z.output<typeof evidenceSchema>;

export const criticIssueSchema = z.object({
  severity: severitySchema,
  file: z.string().optional(),
  message: z.string(),
  suggestion: z.string().optional(),
});
export type CriticIssue = z.output<typeof criticIssueSchema>;

export const criticVerdictSchema = z.enum(["pass", "needs_work", "needs_decision"]);
export type CriticVerdict = z.output<typeof criticVerdictSchema>;

export const criticResultSchema = z.object({
  verdict: criticVerdictSchema,
  score: z.number().min(0).max(100),
  summary: z.string(),
  issues: z.array(criticIssueSchema).default([]),
  reviewedAt: z.number(),
  criticAgentId: z.string().nullable().default(null),
  autoReworkCount: z.number().int().min(0).default(0),
});
export type CriticResult = z.output<typeof criticResultSchema>;

export const proposedRuleSchema = z.object({
  title: z.string().min(1),
  scope: ruleScopeSchema.default("project"),
  category: ruleCategorySchema.default("workflow"),
  ruleText: z.string().min(1),
  rationale: z.string().default(""),
});
export type ProposedRule = z.output<typeof proposedRuleSchema>;

export const evolutionCardSchema = z.object({
  id: z.string(),
  kind: cardKindSchema,
  status: cardStatusSchema,
  severity: severitySchema,
  category: categorySchema,
  projectKey: z.string(),
  projectName: z.string(),
  workspaceId: z.string().nullable().default(null),
  sourceAgentId: z.string().nullable().default(null),
  dispatchedAgentId: z.string().nullable().default(null),
  title: z.string(),
  summary: z.string(),
  reproSteps: z.array(z.string()).default([]),
  suggestedFix: z.string().nullable().default(null),
  acceptance: z.string().nullable().default(null),
  discardReason: discardReasonSchema.nullable().default(null),
  discardNote: z.string().nullable().default(null),
  evidence: evidenceSchema.default({
    branch: null,
    commitSha: null,
    changedFiles: [],
    diffStat: null,
    previewUrl: null,
    checks: [],
    artifacts: [],
  }),
  critic: criticResultSchema.nullable().default(null),
  proposedRule: proposedRuleSchema.nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type EvolutionCard = z.output<typeof evolutionCardSchema>;

export const evolutionRuleSchema = z.object({
  id: z.string(),
  scope: ruleScopeSchema,
  projectKey: z.string().nullable().default(null),
  projectName: z.string().nullable().default(null),
  category: ruleCategorySchema,
  title: z.string().min(1),
  ruleText: z.string().min(1),
  rationale: z.string().default(""),
  source: ruleSourceSchema.default("manual"),
  enabled: z.boolean().default(true),
  hitCount: z.number().int().min(0).default(0),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type EvolutionRule = z.output<typeof evolutionRuleSchema>;

export const evolutionSkillDraftSchema = z.object({
  id: z.string(),
  slug: z.string(),
  projectKey: z.string().nullable().default(null),
  projectName: z.string().nullable().default(null),
  title: z.string(),
  description: z.string(),
  content: z.string(),
  exportedPath: z.string().nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type EvolutionSkillDraft = z.output<typeof evolutionSkillDraftSchema>;

export const evolutionRevisionSchema = z.object({
  id: z.string(),
  reason: z.string(),
  createdAt: z.number(),
  ruleCount: z.number().int().min(0),
  rulesSnapshot: z.array(evolutionRuleSchema),
});
export type EvolutionRevision = z.output<typeof evolutionRevisionSchema>;

export const feedbackEventSchema = z.object({
  id: z.string(),
  projectKey: z.string(),
  projectName: z.string(),
  kind: z.enum([
    "correction",
    "discard_finding",
    "rework_instruction",
    "accept_finding",
    "critic_fail",
    "critic_pass",
  ]),
  reasonTag: z.string().nullable().default(null),
  text: z.string(),
  createdAt: z.number(),
});
export type FeedbackEvent = z.output<typeof feedbackEventSchema>;

export const activeJobSchema = z.object({
  id: z.string(),
  kind: z.enum(["dogfood", "critic", "dream", "compound", "dispatch", "deliver"]),
  label: z.string(),
  projectKey: z.string(),
  startedAt: z.number(),
});
export type ActiveEvolutionJob = z.output<typeof activeJobSchema>;

export const projectSummarySchema = z.object({
  projectKey: z.string(),
  projectName: z.string(),
  rootPath: z.string(),
  pendingCount: z.number().int().min(0),
  activeRuleCount: z.number().int().min(0),
  lastDogfoodAt: z.number().nullable().default(null),
});
export type ProjectSummary = z.output<typeof projectSummarySchema>;

export const evolutionMetricsSchema = z.object({
  pendingCount: z.number().int().min(0),
  reworkingCount: z.number().int().min(0),
  activeRuleCount: z.number().int().min(0),
  totalRuleInjections: z.number().int().min(0),
  criticPassCount: z.number().int().min(0),
  criticFailCount: z.number().int().min(0),
  criticPassRate: z.number().nullable(),
  findingAcceptedCount: z.number().int().min(0),
  findingDiscardedCount: z.number().int().min(0),
  findingAcceptRate: z.number().nullable(),
  autoReworksTriggered: z.number().int().min(0),
  lastDreamAt: z.number().nullable(),
});
export type EvolutionMetrics = z.output<typeof evolutionMetricsSchema>;

export const evolutionSnapshotSchema = z.object({
  revision: z.number().int().min(0),
  cards: z.array(evolutionCardSchema),
  rules: z.array(evolutionRuleSchema),
  skills: z.array(evolutionSkillDraftSchema),
  revisions: z.array(evolutionRevisionSchema),
  metrics: evolutionMetricsSchema,
  projects: z.array(projectSummarySchema),
  activeJobs: z.array(activeJobSchema),
});
export type EvolutionSnapshot = z.output<typeof evolutionSnapshotSchema>;

export const autopilotModeSchema = z.enum(["propose", "auto_fix"]);
export type AutopilotMode = z.output<typeof autopilotModeSchema>;

export const projectAutopilotConfigSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.string().trim().default(""),
  model: z.string().trim().default(""),
  focus: z.string().trim().default(""),
});
export type ProjectAutopilotConfig = z.output<typeof projectAutopilotConfigSchema>;

export const preferencesSchema = z.object({
  provider: z.string().trim().default(""),
  model: z.string().trim().default(""),
  autopilotEnabled: z.boolean().default(false),
  autopilotMode: autopilotModeSchema.default("propose"),
  maxAutoDispatchPerRun: z.number().int().min(1).max(3).default(1),
  autoCaptureTurns: z.boolean().default(false),
  autoCriticOnTurnEnd: z.boolean().default(false),
  autoReworkOnCriticFail: z.boolean().default(false),
  maxAutoReworkRounds: z.number().int().min(1).max(5).default(3),
  injectRulesOnOpen: z.boolean().default(true),
  maxInjectedRules: z.number().int().min(1).max(50).default(20),
  autoDogfoodIntervalHours: z.number().int().min(0).max(168).default(6),
  autoDreamThreshold: z.number().int().min(0).max(100).default(0),
  projectConfigs: z.record(z.string(), projectAutopilotConfigSchema).default({}),
});
export type EvolutionPreferences = z.output<typeof preferencesSchema>;

export const AUTOPILOT_INTERVAL_OPTIONS: readonly { hours: number; label: string }[] = [
  { hours: 2, label: "每 2 小时" },
  { hours: 6, label: "每 6 小时" },
  { hours: 12, label: "每 12 小时" },
  { hours: 24, label: "每天一次" },
];

export const preferences = defineSettings({
  id: "evolution",
  scope: "host",
  version: 1,
  schema: preferencesSchema,
});

export const getStateRpc = defineRpc({
  name: "evolution.state.get",
  input: z.object({
    projectKey: z.string().optional(),
  }),
  output: evolutionSnapshotSchema,
});

export const subscribeStateRpc = defineSubscription({
  name: "evolution.state.subscribe",
  input: z.object({}),
  event: z.object({
    revision: z.number().int().min(0),
    pendingCount: z.number().int().min(0),
    activeJobs: z.number().int().min(0),
  }),
});

export const actCardRpc = defineRpc({
  name: "evolution.card.act",
  input: z.object({
    cardId: z.string().min(1),
    action: z.enum(["accept", "discard", "rework", "dispatch", "run_critic", "resume"]),
    instruction: z.string().optional(),
    discardReason: discardReasonSchema.optional(),
    compoundRule: z.boolean().optional(),
    ruleScope: ruleScopeSchema.optional(),
  }),
  output: z.object({
    card: evolutionCardSchema,
    createdRule: evolutionRuleSchema.nullable().default(null),
    dispatchedAgentId: z.string().nullable().default(null),
    message: z.string(),
  }),
});

export const triggerDogfoodRpc = defineRpc({
  name: "evolution.dogfood.run",
  input: z.object({
    projectKey: z.string().min(1),
    projectName: z.string().optional(),
    focus: z.string().optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    autoFix: z.boolean().optional(),
  }),
  output: z.object({
    jobId: z.string(),
    started: z.boolean(),
    message: z.string(),
  }),
});

export const triggerCriticRpc = defineRpc({
  name: "evolution.critic.run",
  input: z.object({
    cardId: z.string().optional(),
    workspaceId: z.string().optional(),
    agentId: z.string().optional(),
    cwd: z.string().optional(),
    focus: z.string().optional(),
  }),
  output: z.object({
    jobId: z.string(),
    started: z.boolean(),
    message: z.string(),
  }),
});

export const compoundRuleRpc = defineRpc({
  name: "evolution.rule.compound",
  input: z.object({
    projectKey: z.string().optional(),
    projectName: z.string().optional(),
    cwd: z.string().optional(),
    agentId: z.string().optional(),
    text: z.string().optional(),
    scope: ruleScopeSchema.default("project"),
    autoApprove: z.boolean().default(false),
  }),
  output: z.object({
    rule: evolutionRuleSchema.nullable(),
    card: evolutionCardSchema.nullable(),
    message: z.string(),
  }),
});

export const upsertRuleRpc = defineRpc({
  name: "evolution.rule.upsert",
  input: z.object({
    id: z.string().optional(),
    scope: ruleScopeSchema,
    projectKey: z.string().nullable().optional(),
    projectName: z.string().nullable().optional(),
    category: ruleCategorySchema,
    title: z.string().min(1),
    ruleText: z.string().min(1),
    rationale: z.string().optional(),
    enabled: z.boolean().optional(),
  }),
  output: z.object({
    rule: evolutionRuleSchema,
  }),
});

export const toggleRuleRpc = defineRpc({
  name: "evolution.rule.toggle",
  input: z.object({
    ruleId: z.string().min(1),
    enabled: z.boolean(),
  }),
  output: z.object({
    rule: evolutionRuleSchema,
  }),
});

export const deleteRuleRpc = defineRpc({
  name: "evolution.rule.delete",
  input: z.object({
    ruleId: z.string().min(1),
  }),
  output: z.object({
    deleted: z.boolean(),
  }),
});

export const syncRulesToRepoRpc = defineRpc({
  name: "evolution.rules.sync_repo",
  input: z.object({
    projectKey: z.string().min(1),
  }),
  output: z.object({
    filePath: z.string(),
    ruleCount: z.number().int().min(0),
  }),
});

export const runAutoDreamRpc = defineRpc({
  name: "evolution.dream.run",
  input: z.object({
    projectKey: z.string().optional(),
  }),
  output: z.object({
    mergedRules: z.number().int().min(0),
    createdRules: z.number().int().min(0),
    createdSkills: z.number().int().min(0),
    summary: z.string(),
  }),
});

export const exportSkillRpc = defineRpc({
  name: "evolution.skill.export",
  input: z.object({
    skillId: z.string().min(1),
    projectKey: z.string().optional(),
  }),
  output: z.object({
    filePath: z.string(),
    skill: evolutionSkillDraftSchema,
  }),
});

export const rollbackRevisionRpc = defineRpc({
  name: "evolution.revision.rollback",
  input: z.object({
    revisionId: z.string().min(1),
  }),
  output: z.object({
    restoredRuleCount: z.number().int().min(0),
    message: z.string(),
  }),
});

export const captureWorkspaceRpc = defineRpc({
  name: "evolution.workspace.capture",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
    note: z.string().optional(),
  }),
  output: z.object({
    card: evolutionCardSchema,
  }),
});

export const SEVERITY_LABELS: Record<EvolutionSeverity, string> = {
  blocker: "紧急",
  high: "重要",
  medium: "一般",
  low: "轻微",
};

export const CATEGORY_LABELS: Record<EvolutionCategory, string> = {
  ux: "交互体验",
  bug: "功能缺陷",
  performance: "性能",
  copy: "文案",
  architecture: "结构",
  missing_flow: "流程缺口",
  quality: "代码质量",
};

export const RULE_CATEGORY_LABELS: Record<RuleCategory, string> = {
  ux: "交互体验",
  architecture: "架构",
  workflow: "协作流程",
  guardrails: "底线红线",
  copy: "文案",
  testing: "验收标准",
};

export const DISCARD_REASON_OPTIONS: readonly { value: DiscardReason; label: string }[] = [
  { value: "low_value", label: "优先级低" },
  { value: "misunderstood", label: "理解有偏差" },
  { value: "too_broad", label: "改动太大" },
  { value: "already_planned", label: "已有计划" },
  { value: "expected_behavior", label: "本来就该这样" },
];

export const CARD_KIND_LABELS: Record<EvolutionCardKind, string> = {
  review: "自动修复记录",
  finding: "AI 巡检发现",
  rule_proposal: "新要求建议",
};

export const CARD_STATUS_LABELS: Record<EvolutionCardStatus, string> = {
  pending: "待拍板",
  reworking: "自动处理中",
  accepted: "已通过",
  dispatched: "已派发修复",
  discarded: "已忽略",
};

/**
 * 「待拍板」只收需要主人决定「要不要做」的提案（巡检发现 / 新要求建议）。
 * 自动修复后的执行与交付记录（review）统一留在「已处理」，不再把代码验收推回待拍板。
 */
export function isTriageOpenCard(card: Pick<EvolutionCard, "kind" | "status">): boolean {
  return card.status === "pending" && card.kind !== "review";
}

export function resolveCardStatusLabel(card: Pick<EvolutionCard, "kind" | "status">): string {
  if (card.kind === "review") {
    switch (card.status) {
      case "accepted":
        return "已合入推送";
      case "reworking":
        return "自动复核/合入中";
      case "pending":
        return "自动交付未完成";
      case "discarded":
        return "已取消";
      case "dispatched":
        return "已派发修复";
    }
  }
  return CARD_STATUS_LABELS[card.status];
}
