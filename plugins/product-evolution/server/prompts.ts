import type {
  EvolutionCard,
  EvolutionRule,
  FeedbackEvent,
  RuleScope,
} from "../shared/contracts.js";
import { DISCARD_REASON_OPTIONS } from "../shared/contracts.js";

const MAX_INJECTION_CHARS = 4_000;

export function buildRuleInjectionBlock(rules: readonly EvolutionRule[]): string | null {
  const enabled = rules.filter((rule) => rule.enabled);
  if (enabled.length === 0) return null;

  const lines: string[] = ["[ClawMuse 自进化规则（高优先级，跨模型共享，请严格遵守）]"];
  let totalChars = lines[0]!.length;

  for (const rule of enabled) {
    const scope = rule.scope === "global" ? "全局" : "本项目";
    const line = `- [${scope}/${rule.category}] ${rule.title}：${rule.ruleText}`;
    if (totalChars + line.length + 1 > MAX_INJECTION_CHARS) break;
    lines.push(line);
    totalChars += line.length + 1;
  }

  return lines.length > 1 ? lines.join("\n") : null;
}

function discardLabel(tag: string | null): string {
  if (!tag) return "未分类";
  return DISCARD_REASON_OPTIONS.find((item) => item.value === tag)?.label ?? tag;
}

export function buildDogfoodPrompt(input: {
  projectName: string;
  projectRoot: string;
  focus?: string;
  journeys: string | null;
  packageScripts: string | null;
  agentsGuide: string | null;
  activeRules: readonly EvolutionRule[];
  recentDiscards: readonly FeedbackEvent[];
  openFindingTitles: readonly string[];
}): string {
  const sections: string[] = [
    `你是项目「${input.projectName}」的自主 Dogfooding 产品巡检官。你运行在只读巡检模式，**严禁修改任何代码、文件或 Git 状态**。`,
    "你的目标是代替产品负责人主动发现真实影响产品体验、功能完整性和可用性的高价值问题，而不是找鸡毛蒜皮的 TODO 或格式化问题。",
  ];

  if (input.focus?.trim()) {
    sections.push(`## 本次重点巡检方向\n${input.focus.trim()}`);
  }

  if (input.journeys) {
    sections.push(`## 项目核心用户旅程（.clawmuse/journeys.md）\n${input.journeys}`);
  }

  if (input.packageScripts) {
    sections.push(`## 可参考的项目脚本\n${input.packageScripts}`);
  }

  if (input.agentsGuide) {
    sections.push(`## 项目既有规范摘录\n${input.agentsGuide}`);
  }

  if (input.activeRules.length > 0) {
    const ruleLines = input.activeRules
      .slice(0, 15)
      .map((rule) => `- [${rule.category}] ${rule.title}：${rule.ruleText}`);
    sections.push(`## 主人已沉淀的进化规则（巡检重点核对是否被违背）\n${ruleLines.join("\n")}`);
  }

  if (input.recentDiscards.length > 0) {
    const discardLines = input.recentDiscards
      .slice(0, 12)
      .map((event) => `- (${discardLabel(event.reasonTag)}) ${event.text}`);
    sections.push(
      `## 主人近期丢弃过的提案方向（元进化反馈：请主动避开同类低价值或误判建议）\n${discardLines.join("\n")}`,
    );
  }

  if (input.openFindingTitles.length > 0) {
    const openLines = input.openFindingTitles.slice(0, 20).map((title) => `- ${title}`);
    sections.push(`## 收件箱中已存在的问题（请勿重复提交）\n${openLines.join("\n")}`);
  }

  sections.push(
    [
      "## 巡检方法",
      "1. 如果环境中有运行中的本地服务或浏览器工具，优先实测核心交互链路、窄屏响应式、空状态、错误态与控制台/网络异常。",
      "2. 同时检查真实路由入口、功能闭环、状态持久化、异常兜底和与文档/UI 承诺不一致的地方。",
      "3. 宁缺毋滥：最多提交 4 条扎实、有明确证据和可验证验收标准的高价值发现；每条都用简体中文书写。",
      "",
      "## 输出方式",
      "给产品负责人看的标题、摘要、每一步复现说明、建议改法和验收标准都用简体中文写，即使项目和界面是英文。命令、文件路径、网址、报错原文和产品名按原样引用。",
      "完成后优先调用工具 `evolution_submit_findings` 一次性提交所有发现。",
      "如果当前运行环境没有暴露该工具，请在最后一条回复末尾输出一个 ```json 代码块，格式为：",
      '```json\n{"findings":[{"title":"简短祈使句标题","severity":"blocker|high|medium|low","category":"ux|bug|performance|copy|architecture|missing_flow|quality","summary":"哪里有问题及影响","reproSteps":["步骤1"],"suggestedFix":"建议改法","acceptance":"可验证的完成标准","changedFiles":["涉及路径"],"previewUrl":null}]}\n```',
    ].join("\n"),
  );

  return sections.join("\n\n");
}

export function buildCriticPrompt(input: {
  projectName: string;
  branch: string | null;
  diffStat: string | null;
  diffPreview: string;
  changedFiles: readonly string[];
  userIntent: string;
  assistantSummary: string;
  focus?: string;
  activeRules: readonly EvolutionRule[];
}): string {
  const sections: string[] = [
    `你是项目「${input.projectName}」的独立 L2 Critic 审阅官。你的职责是在成果进入主人收件箱之前，挑出真实的功能缺口、交互体验缺陷、边界漏判或规范违背。`,
    "**规则：只读审查，严禁修改工作区文件。**",
    `## 原始任务意图\n${input.userIntent || "（未提供明确指令，请结合改动判断）"}`,
    `## 执行者自报摘要\n${input.assistantSummary || "（无摘要）"}`,
  ];

  if (input.focus?.trim()) {
    sections.push(`## 本次重点核验项\n${input.focus.trim()}`);
  }

  if (input.activeRules.length > 0) {
    const ruleLines = input.activeRules
      .slice(0, 15)
      .map((rule) => `- [${rule.category}] ${rule.title}：${rule.ruleText}`);
    sections.push(`## 必须对照核验的进化规则\n${ruleLines.join("\n")}`);
  }

  const gitLines = [
    `分支：${input.branch ?? "未知"}`,
    `改动文件（${input.changedFiles.length}）：${input.changedFiles.slice(0, 20).join(", ") || "无"}`,
    input.diffStat ? `Diff 统计：\n${input.diffStat}` : "",
    input.diffPreview ? `Diff 节选：\n\`\`\`diff\n${input.diffPreview}\n\`\`\`` : "",
  ].filter(Boolean);
  sections.push(`## 当前工作区实际改动\n${gitLines.join("\n")}`);

  sections.push(
    [
      "## 审阅要求",
      "1. 重点审查：是否真的满足用户意图？主入口接上了吗？异常态/空态/移动端适配有漏吗？是否破坏已有接口或违背进化规则？",
      "2. 如可安全执行只读静态检查（如定向 typecheck/lint/单测），可核验并写入 checks；禁止执行破坏性或写操作。",
      "3. verdict 判定标准：",
      "   - `pass`：质量扎实，可直接交给主人验收（score >= 80 且无 blocker/high 缺陷）。",
      "   - `needs_work`：存在明确可修复的缺陷或漏项，建议自动打回执行者继续修。",
      "   - `needs_decision`：实现本身无硬伤，但涉及产品取舍或方案分歧，需要主人拍板。",
      "",
      "## 输出方式",
      "给产品负责人看的标题、摘要、每一步复现说明、建议改法和验收标准都用简体中文写，即使项目和界面是英文。命令、文件路径、网址、报错原文和产品名按原样引用。",
      "完成后优先调用工具 `evolution_submit_critic` 提交结果。",
      "如果当前运行环境没有暴露该工具，请在最后一条回复末尾输出一个 ```json 代码块：",
      '```json\n{"verdict":"pass|needs_work|needs_decision","score":85,"summary":"两句话以内结论","previewUrl":null,"checks":[{"name":"检查名","result":"passed|failed|not_run","detail":"简述"}],"issues":[{"severity":"blocker|high|medium|low","file":"相对路径","message":"具体问题","suggestion":"修复建议"}]}\n```',
    ].join("\n"),
  );

  return sections.join("\n\n");
}

export function buildDispatchFixPrompt(
  card: EvolutionCard,
  rules: readonly EvolutionRule[],
): string {
  const lines: string[] = [
    `请修复产品巡检发现的问题：${card.title}`,
    "",
    `## 问题描述\n${card.summary}`,
  ];
  if (card.reproSteps.length > 0) {
    lines.push(
      `## 复现与观察步骤\n${card.reproSteps.map((step, index) => `${index + 1}. ${step}`).join("\n")}`,
    );
  }
  if (card.evidence.changedFiles.length > 0) {
    lines.push(`## 相关文件\n${card.evidence.changedFiles.map((f) => `- ${f}`).join("\n")}`);
  }
  if (card.suggestedFix) {
    lines.push(`## 建议修复方向\n${card.suggestedFix}`);
  }
  if (card.acceptance) {
    lines.push(`## 验收标准\n${card.acceptance}`);
  }
  const rulesBlock = buildRuleInjectionBlock(rules);
  if (rulesBlock) {
    lines.push(`## 必须遵守的项目进化规则\n${rulesBlock}`);
  }
  lines.push(
    "请直接完成修复，不要向用户反问或等待确认。完成后运行必要的定向 typecheck / lint / 测试，在回复末尾用简洁中文总结改动与验证结果；不要自行合并主分支或 push，后续独立复核通过后将由系统自动合入并推送。",
  );
  return lines.join("\n\n");
}

export function buildAutoReworkInstruction(card: EvolutionCard, round: number): string {
  const critic = card.critic;
  if (!critic) return "独立 Critic 审阅未通过，请复查改动并补齐缺失项。";
  const issueLines = critic.issues.map((issue, index) => {
    const filePart = issue.file ? ` (${issue.file})` : "";
    const fixPart = issue.suggestion ? ` → 建议：${issue.suggestion}` : "";
    return `${index + 1}. [${issue.severity}]${filePart} ${issue.message}${fixPart}`;
  });
  return [
    `[产品自进化引擎 · 第 ${round} 轮独立 Critic 自动打回]`,
    `评分：${critic.score}/100。摘要：${critic.summary}`,
    issueLines.length > 0 ? `请逐项修复以下问题后再回复：\n${issueLines.join("\n")}` : "",
    "只修复列出的问题，不要引入无关重构；修完后重新跑相关检查。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildCompoundRulePrompt(input: {
  projectName: string;
  scope: RuleScope;
  feedbackText: string;
  conversationContext: string;
}): string {
  return [
    "你是软件工程与产品体验的 Compound 规则提炼器。",
    "请把下面的人工纠偏/吐槽提炼成一条**通用、简洁、可执行、可直接注入未来所有 Coding Agent 的持久规则**。",
    `目标项目：${input.projectName}（预期范围：${input.scope === "global" ? "全局通用" : "当前项目"}）`,
    `人工反馈原文：\n${input.feedbackText}`,
    input.conversationContext ? `相关上下文：\n${input.conversationContext}` : "",
    "",
    "仅输出一个严格合法的 JSON 对象（不要多余解释）：",
    '{"title":"18字以内祈使句规则名","category":"ux|architecture|workflow|guardrails|copy|testing","ruleText":"1-2句具体可执行约束","rationale":"为什么需要这条规则（简短）"}',
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function buildAutoDreamPrompt(input: {
  projectName: string | null;
  rules: readonly EvolutionRule[];
  recentFeedback: readonly FeedbackEvent[];
}): string {
  const ruleLines = input.rules.map(
    (rule) =>
      `- id=${rule.id} [${rule.scope}/${rule.category}] (hits=${rule.hitCount}, enabled=${rule.enabled}) ${rule.title}: ${rule.ruleText}`,
  );
  const feedbackLines = input.recentFeedback
    .slice(0, 30)
    .map(
      (event) =>
        `- [${event.kind}${event.reasonTag ? `/${event.reasonTag}` : ""}] (${event.projectName}) ${event.text}`,
    );

  return [
    "你是 ClawMuse 的 Auto-Dream 后台记忆整理器。",
    `整理范围：${input.projectName ?? "全部项目"}`,
    "请审查当前规则库与近期反馈轨迹，完成三件事：",
    "1. 找出语义重复或冲突的规则 ID（放进 `disableRuleIds`，保留更清晰的那条）；",
    "2. 从近期重复出现的纠偏或 Critic 失败模式中，提炼 0-2 条新的高价值通用规则（`newRules`）；",
    "3. 如果某个工作流/验收步骤反复出现，提炼 0-1 个可复用的 Skill 草案（`skillDraft`，带完整 SKILL.md 正文，含 YAML frontmatter）。",
    "",
    `## 当前规则（${input.rules.length}）\n${ruleLines.join("\n") || "（暂无）"}`,
    "",
    `## 近期反馈与审阅轨迹（${feedbackLines.length}）\n${feedbackLines.join("\n") || "（暂无）"}`,
    "",
    "仅输出一个严格合法的 JSON 对象：",
    '{"summary":"整理结论一句话","disableRuleIds":[],"newRules":[{"title":"","scope":"project|global","category":"ux|architecture|workflow|guardrails|copy|testing","ruleText":"","rationale":""}],"skillDraft":null}',
  ].join("\n");
}

export function buildTurnSummaryPrompt(input: {
  projectName: string;
  userPrompt: string;
  assistantReply: string;
  changedFiles: readonly string[];
  failed: boolean;
}): string {
  return [
    `请为项目「${input.projectName}」的一轮编码结果生成极简决策摘要，供产品负责人在手机收件箱里 5 秒拍板。`,
    `状态：${input.failed ? "执行失败" : "执行完成"}`,
    `变动文件：${input.changedFiles.slice(0, 15).join(", ") || "无"}`,
    `用户目标：${input.userPrompt.slice(0, 600)}`,
    `Agent 回复：${input.assistantReply.slice(0, 1200)}`,
    "",
    "仅输出 JSON：",
    '{"title":"25字以内成果标题","summary":"2句以内：改了什么 + 最需要主人留意的风险或待决点","severity":"blocker|high|medium|low","category":"ux|bug|performance|copy|architecture|missing_flow|quality"}',
  ].join("\n");
}

/**
 * Extracts the last valid JSON object from either a fenced ```json block or raw text.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const fencedMatches = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let index = fencedMatches.length - 1; index >= 0; index -= 1) {
    const candidate = fencedMatches[index]?.[1]?.trim();
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Keep scanning
    }
  }
  const trimmed = text.trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}
