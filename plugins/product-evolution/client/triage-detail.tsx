import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  CARD_KIND_LABELS,
  CATEGORY_LABELS,
  DISCARD_REASON_OPTIONS,
  SEVERITY_LABELS,
  resolveCardStatusLabel,
  type CriticIssue,
  type CriticResult,
  type DiscardReason,
  type EvolutionCard,
  type EvolutionCardKind,
  type RuleScope,
} from "../shared/contracts.js";
import {
  ActionButton,
  QuietPill,
  ScoreBar,
  StatusDot,
  cardDotColor,
  checkResultLabel,
  checkResultTone,
  formatTimeAgo,
  severityTone,
  toneColor,
  useEvolutionStyles,
  verdictLabel,
  verdictTone,
} from "./styles.js";

export interface CardDecisionPayload {
  cardId: string;
  action: "accept" | "rework" | "dispatch" | "discard" | "resume";
  instruction?: string;
  discardReason?: DiscardReason;
  discardNote?: string;
  compoundRule?: boolean;
  ruleScope?: RuleScope;
}

function resolvePrimaryLabel(kind: EvolutionCardKind): string {
  if (kind === "finding") return "自动开分支修复";
  if (kind === "rule_proposal") return "启用这条要求";
  return "让 AI 继续修并合入";
}

function resolvePrimaryIcon(kind: EvolutionCardKind): string {
  if (kind === "finding") return "GitBranch";
  if (kind === "review") return "RefreshCw";
  return "Check";
}

function resolvePrimaryAction(kind: EvolutionCardKind): CardDecisionPayload["action"] {
  if (kind === "finding") return "dispatch";
  if (kind === "review") return "resume";
  return "accept";
}

function formatCardDisplayTitle(card: Pick<EvolutionCard, "kind" | "status" | "title">): string {
  if (card.kind === "review" && card.status !== "accepted") {
    return card.title.replace(/^已修复\s*·\s*/, "");
  }
  return card.title;
}

function TriageTrailingIndicator({
  card,
  compact,
  theme,
}: {
  card: EvolutionCard;
  compact: boolean;
  theme: PluginScreenProps["theme"];
}) {
  const scoreColor = card.critic ? toneColor(theme, verdictTone(card.critic.verdict)) : null;
  const scoreStyle = useMemo(
    () => ({
      color: scoreColor ?? theme.colors.foregroundMuted,
      fontSize: 12,
      fontWeight: "600" as const,
    }),
    [scoreColor, theme.colors.foregroundMuted],
  );
  if (card.critic) return <Text style={scoreStyle}>{card.critic.score}分</Text>;
  if (compact) return <Icon name="ChevronRight" size={15} color={theme.colors.foregroundMuted} />;
  return null;
}

export function TriageListItem({
  card,
  selected,
  compact,
  theme,
  onSelect,
}: {
  card: EvolutionCard;
  selected: boolean;
  compact: boolean;
  theme: PluginScreenProps["theme"];
  onSelect(cardId: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const dotColor = cardDotColor(theme, card);

  const handlePress = useCallback(() => {
    onSelect(card.id);
  }, [card.id, onSelect]);

  const rowStyle = useMemo(
    () => ({
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: compact ? 13 : 11,
      borderRadius: 10,
      backgroundColor: selected && !compact ? theme.colors.surface2 : "transparent",
    }),
    [compact, selected, theme.colors.surface2],
  );

  const dotWrap = useMemo(() => ({ paddingTop: compact ? 7 : 6 }), [compact]);
  const metaParts = [card.projectName, CARD_KIND_LABELS[card.kind], formatTimeAgo(card.updatedAt)];
  if (card.status !== "pending" || card.kind === "review") {
    metaParts.push(resolveCardStatusLabel(card));
  }
  const displayTitle = formatCardDisplayTitle(card);

  return (
    <Pressable accessibilityRole="button" onPress={handlePress} style={rowStyle}>
      <View style={dotWrap}>
        <StatusDot color={dotColor} size={8} />
      </View>
      <View style={s.flexColGap4}>
        <View style={s.rowBetween}>
          <Text style={s.rowTitleFlex} numberOfLines={1}>
            {displayTitle}
          </Text>
          <TriageTrailingIndicator card={card} compact={compact} theme={theme} />
        </View>
        <Text style={s.meta} numberOfLines={1}>
          {metaParts.join(" · ")}
        </Text>
        {compact ? (
          <Text style={s.bodySecondary} numberOfLines={1}>
            {card.summary}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function CriticIssueRow({
  issue,
  theme,
  compact,
}: {
  issue: CriticIssue;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const s = useEvolutionStyles(theme, compact);
  const dotColor = toneColor(theme, severityTone(issue.severity));
  const dotWrap = useMemo(() => ({ paddingTop: 6 }), []);

  return (
    <View style={s.rowTopAlign}>
      <View style={dotWrap}>
        <StatusDot color={dotColor} size={6} />
      </View>
      <View style={s.flexColGap4}>
        <Text style={s.body}>
          {issue.file ? `${issue.file} · ` : ""}
          {issue.message}
        </Text>
        {issue.suggestion ? <Text style={s.bodySecondary}>建议：{issue.suggestion}</Text> : null}
      </View>
    </View>
  );
}

function CriticSection({
  critic,
  theme,
  compact,
}: {
  critic: CriticResult;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const s = useEvolutionStyles(theme, compact);
  const criticColor = toneColor(theme, verdictTone(critic.verdict));
  const verdictTextStyle = useMemo(
    () => ({
      color: criticColor,
      fontSize: 13,
      fontWeight: "600" as const,
    }),
    [criticColor],
  );

  return (
    <View style={s.colGap12}>
      <View style={s.hairline} />
      <View style={s.colGap8}>
        <View style={s.rowBetween}>
          <Text style={verdictTextStyle}>AI 复核 · {verdictLabel(critic.verdict)}</Text>
          <Text style={verdictTextStyle}>{critic.score} / 100</Text>
        </View>
        <ScoreBar theme={theme} score={critic.score} verdict={critic.verdict} />
        <Text style={s.body}>{critic.summary}</Text>
        {critic.issues.length > 0 ? (
          <View style={s.colGap8}>
            {critic.issues.slice(0, 6).map((issue) => (
              <CriticIssueRow
                key={`${issue.severity}:${issue.file ?? ""}:${issue.message}`}
                issue={issue}
                theme={theme}
                compact={compact}
              />
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

function DiscardReasonOption({
  option,
  selected,
  theme,
  onSelect,
}: {
  option: { value: DiscardReason; label: string };
  selected: boolean;
  theme: PluginScreenProps["theme"];
  onSelect(value: DiscardReason): void;
}) {
  const handlePress = useCallback(() => {
    onSelect(option.value);
  }, [onSelect, option.value]);
  return <QuietPill theme={theme} label={option.label} selected={selected} onPress={handlePress} />;
}

function EvidenceDisclosure({
  card,
  theme,
  compact,
}: {
  card: EvolutionCard;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [expanded, setExpanded] = useState(false);

  const toggle = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const fileCount = card.evidence.changedFiles.length;
  const checkCount = card.evidence.checks.length;
  const hasEvidence =
    fileCount > 0 ||
    checkCount > 0 ||
    Boolean(card.evidence.branch) ||
    Boolean(card.evidence.diffStat);

  if (!hasEvidence) return null;

  const failedChecks = card.evidence.checks.filter((item) => item.result === "failed").length;
  const summaryParts: string[] = [];
  if (card.evidence.branch) summaryParts.push(`分支 ${card.evidence.branch}`);
  if (fileCount > 0) summaryParts.push(`${fileCount} 个改动文件`);
  if (failedChecks > 0) summaryParts.push(`${failedChecks} 项检查未通过`);
  else if (checkCount > 0) summaryParts.push(`${checkCount} 项检查`);

  return (
    <View style={s.colGap12}>
      <View style={s.hairline} />
      <Pressable accessibilityRole="button" onPress={toggle} style={s.rowBetween}>
        <View style={s.rowCenter}>
          <Icon name="FileCode" size={14} color={theme.colors.foregroundMuted} />
          <Text style={s.metaMedium}>{summaryParts.join(" · ") || "改动详情"}</Text>
        </View>
        <View style={s.rowCenterTight}>
          <Text style={s.meta}>{expanded ? "收起" : "查看详情"}</Text>
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        </View>
      </Pressable>

      {expanded ? (
        <View style={s.colGap12}>
          {checkCount > 0 ? (
            <View style={s.colGap6}>
              {card.evidence.checks.map((check) => (
                <View key={`${check.name}:${check.result}`} style={s.rowCenter}>
                  <StatusDot color={toneColor(theme, checkResultTone(check.result))} size={6} />
                  <Text style={s.bodySecondary}>
                    {check.name}：{checkResultLabel(check.result)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {fileCount > 0 ? (
            <Text style={s.mono}>
              {card.evidence.changedFiles.slice(0, 12).join("\n")}
              {fileCount > 12 ? `\n…等共 ${fileCount} 个文件` : ""}
            </Text>
          ) : null}
          {card.evidence.diffStat ? (
            <Text style={s.codeBlock}>{card.evidence.diffStat}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function InlineReworkComposer({
  theme,
  compact,
  busy,
  onCancel,
  onSubmit,
}: {
  theme: PluginScreenProps["theme"];
  compact: boolean;
  busy: boolean;
  onCancel(): void;
  onSubmit(payload: { instruction: string; compoundRule: boolean; ruleScope: RuleScope }): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [instruction, setInstruction] = useState("");
  const [compoundRule, setCompoundRule] = useState(true);
  const [ruleScope, setRuleScope] = useState<RuleScope>("project");

  const toggleCompound = useCallback(() => setCompoundRule((prev) => !prev), []);
  const setProjectScope = useCallback(() => setRuleScope("project"), []);
  const setGlobalScope = useCallback(() => setRuleScope("global"), []);
  const handleSubmit = useCallback(() => {
    if (!instruction.trim()) return;
    onSubmit({ instruction: instruction.trim(), compoundRule, ruleScope });
  }, [compoundRule, instruction, onSubmit, ruleScope]);

  return (
    <View style={s.inlineComposer}>
      <View style={s.rowBetween}>
        <Text style={s.rowTitle}>告诉 AI 要怎么改</Text>
        <ActionButton
          theme={theme}
          compact={compact}
          label="取消"
          variant="ghost"
          size="sm"
          onPress={onCancel}
        />
      </View>
      <TextInput
        multiline
        value={instruction}
        onChangeText={setInstruction}
        placeholder="直接写明哪里不对、改成什么样…"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={s.inputMultiline}
      />
      <Pressable accessibilityRole="checkbox" onPress={toggleCompound} style={s.rowCenter}>
        <Icon
          name={compoundRule ? "CheckSquare" : "Square"}
          size={16}
          color={compoundRule ? theme.colors.accent : theme.colors.foregroundMuted}
        />
        <Text style={s.bodySecondary}>同时记住这条要求，以后所有模型自动遵守</Text>
      </Pressable>
      {compoundRule ? (
        <View style={s.rowWrapTight}>
          <QuietPill
            theme={theme}
            label="仅对本项目生效"
            selected={ruleScope === "project"}
            onPress={setProjectScope}
          />
          <QuietPill
            theme={theme}
            label="对全部项目生效"
            selected={ruleScope === "global"}
            onPress={setGlobalScope}
          />
        </View>
      ) : null}
      <View style={s.rowWrap}>
        <ActionButton
          theme={theme}
          compact={compact}
          label={busy ? "发送中…" : "发送修改意见"}
          variant="primary"
          disabled={busy || !instruction.trim()}
          onPress={handleSubmit}
        />
      </View>
    </View>
  );
}

function InlineDiscardComposer({
  theme,
  compact,
  busy,
  onCancel,
  onSubmit,
}: {
  theme: PluginScreenProps["theme"];
  compact: boolean;
  busy: boolean;
  onCancel(): void;
  onSubmit(payload: { reason: DiscardReason; note: string; compoundRule: boolean }): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [reason, setReason] = useState<DiscardReason>("low_value");
  const [note, setNote] = useState("");
  const [compoundRule, setCompoundRule] = useState(false);

  const toggleCompound = useCallback(() => setCompoundRule((prev) => !prev), []);
  const handleSubmit = useCallback(() => {
    onSubmit({ reason, note: note.trim(), compoundRule });
  }, [compoundRule, note, onSubmit, reason]);

  return (
    <View style={s.inlineComposer}>
      <View style={s.rowBetween}>
        <Text style={s.rowTitle}>为什么不需要这项？</Text>
        <ActionButton
          theme={theme}
          compact={compact}
          label="取消"
          variant="ghost"
          size="sm"
          onPress={onCancel}
        />
      </View>
      <Text style={s.meta}>AI 会记住你的偏好，以后少推类似噪音。</Text>
      <View style={s.rowWrapTight}>
        {DISCARD_REASON_OPTIONS.map((option) => (
          <DiscardReasonOption
            key={option.value}
            option={option}
            selected={reason === option.value}
            theme={theme}
            onSelect={setReason}
          />
        ))}
      </View>
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder="可选补充一句，比如：这个阶段先不做视觉重构"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={s.inputSingle}
      />
      <Pressable accessibilityRole="checkbox" onPress={toggleCompound} style={s.rowCenter}>
        <Icon
          name={compoundRule ? "CheckSquare" : "Square"}
          size={16}
          color={compoundRule ? theme.colors.accent : theme.colors.foregroundMuted}
        />
        <Text style={s.bodySecondary}>把补充说明也记成项目禁忌</Text>
      </Pressable>
      <View style={s.rowWrap}>
        <ActionButton
          theme={theme}
          compact={compact}
          label={busy ? "处理中…" : "确认忽略"}
          variant="primary"
          disabled={busy}
          onPress={handleSubmit}
        />
      </View>
    </View>
  );
}

function DesktopFooterLinks({
  card,
  theme,
  navigation,
}: {
  card: EvolutionCard;
  theme: PluginScreenProps["theme"];
  navigation: PluginScreenProps["navigation"];
}) {
  const handleOpenWorkspace = useCallback(() => {
    if (card.workspaceId) navigation?.openWorkspace({ workspaceId: card.workspaceId });
  }, [card.workspaceId, navigation]);

  const handleOpenAgent = useCallback(() => {
    const targetId = card.dispatchedAgentId ?? card.sourceAgentId;
    if (targetId) navigation?.openAgent({ agentId: targetId });
  }, [card.dispatchedAgentId, card.sourceAgentId, navigation]);

  const hasAgent = Boolean(card.dispatchedAgentId || card.sourceAgentId);
  return (
    <>
      {card.workspaceId && navigation?.openWorkspace ? (
        <ActionButton
          theme={theme}
          compact={false}
          label="打开工作区"
          icon="FolderOpen"
          variant="ghost"
          onPress={handleOpenWorkspace}
        />
      ) : null}
      {hasAgent && navigation?.openAgent ? (
        <ActionButton
          theme={theme}
          compact={false}
          label="查看会话"
          icon="ExternalLink"
          variant="ghost"
          onPress={handleOpenAgent}
        />
      ) : null}
    </>
  );
}

function DetailDecisionFooter({
  card,
  theme,
  compact,
  navigation,
  actionPending,
  composerMode,
  onPrimary,
  onOpenRework,
  onOpenDiscard,
  onCloseComposer,
  onSubmitRework,
  onSubmitDiscard,
}: {
  card: EvolutionCard;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  navigation: PluginScreenProps["navigation"];
  actionPending: boolean;
  composerMode: "none" | "rework" | "discard";
  onPrimary(): void;
  onOpenRework(): void;
  onOpenDiscard(): void;
  onCloseComposer(): void;
  onSubmitRework(payload: {
    instruction: string;
    compoundRule: boolean;
    ruleScope: RuleScope;
  }): void;
  onSubmitDiscard(payload: { reason: DiscardReason; note: string; compoundRule: boolean }): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const isActionable = card.status === "pending";
  const isActionableReview = isActionable && card.kind === "review";

  return (
    <View style={s.detailFooter}>
      <View style={s.detailFooterInner}>
        {composerMode === "rework" ? (
          <InlineReworkComposer
            theme={theme}
            compact={compact}
            busy={actionPending}
            onCancel={onCloseComposer}
            onSubmit={onSubmitRework}
          />
        ) : null}
        {composerMode === "discard" ? (
          <InlineDiscardComposer
            theme={theme}
            compact={compact}
            busy={actionPending}
            onCancel={onCloseComposer}
            onSubmit={onSubmitDiscard}
          />
        ) : null}

        <View style={s.rowWrap}>
          {isActionable ? (
            <ActionButton
              theme={theme}
              compact={compact}
              label={resolvePrimaryLabel(card.kind)}
              icon={resolvePrimaryIcon(card.kind)}
              variant="primary"
              disabled={actionPending}
              onPress={onPrimary}
            />
          ) : null}

          {isActionableReview ? (
            <ActionButton
              theme={theme}
              compact={compact}
              label="补充说明再修"
              icon="RotateCcw"
              variant="secondary"
              disabled={actionPending}
              onPress={onOpenRework}
            />
          ) : null}

          {isActionable ? (
            <ActionButton
              theme={theme}
              compact={compact}
              label="不需要"
              variant="ghost"
              disabled={actionPending}
              onPress={onOpenDiscard}
            />
          ) : null}

          {!compact ? (
            <DesktopFooterLinks card={card} theme={theme} navigation={navigation} />
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function TriageDetailView({
  card,
  theme,
  compact,
  navigation,
  actionPending,
  onBack,
  onDecision,
}: {
  card: EvolutionCard;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  navigation: PluginScreenProps["navigation"];
  actionPending: boolean;
  onBack?: () => void;
  onDecision(payload: CardDecisionPayload): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [composerMode, setComposerMode] = useState<"none" | "rework" | "discard">("none");

  useEffect(() => {
    setComposerMode("none");
  }, [card.id]);

  const dotColor = cardDotColor(theme, card);

  const handlePrimaryAction = useCallback(() => {
    onDecision({
      cardId: card.id,
      action: resolvePrimaryAction(card.kind),
    });
  }, [card.id, card.kind, onDecision]);

  const handleOpenRework = useCallback(() => {
    setComposerMode((prev) => (prev === "rework" ? "none" : "rework"));
  }, []);

  const handleOpenDiscard = useCallback(() => {
    setComposerMode((prev) => (prev === "discard" ? "none" : "discard"));
  }, []);

  const handleCloseComposer = useCallback(() => setComposerMode("none"), []);

  const handleSubmitRework = useCallback(
    (payload: { instruction: string; compoundRule: boolean; ruleScope: RuleScope }) => {
      onDecision({
        cardId: card.id,
        action: "rework",
        instruction: payload.instruction,
        compoundRule: payload.compoundRule,
        ruleScope: payload.ruleScope,
      });
      setComposerMode("none");
    },
    [card.id, onDecision],
  );

  const handleSubmitDiscard = useCallback(
    (payload: { reason: DiscardReason; note: string; compoundRule: boolean }) => {
      onDecision({
        cardId: card.id,
        action: "discard",
        discardReason: payload.reason,
        discardNote: payload.note || undefined,
        compoundRule: payload.compoundRule,
      });
      setComposerMode("none");
    },
    [card.id, onDecision],
  );

  const metaParts = [
    card.projectName,
    CARD_KIND_LABELS[card.kind],
    SEVERITY_LABELS[card.severity],
    CATEGORY_LABELS[card.category],
    formatTimeAgo(card.updatedAt),
  ];
  if (card.kind === "review" || card.status !== "pending") {
    metaParts.push(resolveCardStatusLabel(card));
  }
  const metaLine = metaParts.join(" · ");
  const displayTitle = formatCardDisplayTitle(card);

  const handleOpenWorkspaceTop = useCallback(() => {
    if (card.workspaceId) navigation?.openWorkspace({ workspaceId: card.workspaceId });
  }, [card.workspaceId, navigation]);

  const handleOpenAgentTop = useCallback(() => {
    const targetId = card.dispatchedAgentId ?? card.sourceAgentId;
    if (targetId) navigation?.openAgent({ agentId: targetId });
  }, [card.dispatchedAgentId, card.sourceAgentId, navigation]);

  return (
    <View style={s.detailPane}>
      {compact && onBack ? (
        <View style={s.backBar}>
          <Pressable accessibilityRole="button" onPress={onBack} style={s.backButton}>
            <Icon name="ChevronLeft" size={18} color={theme.colors.foreground} />
            <Text style={s.rowTitle}>返回列表</Text>
          </Pressable>
          <View style={s.rowCenterTight}>
            {card.workspaceId && navigation?.openWorkspace ? (
              <ActionButton
                theme={theme}
                compact={compact}
                label="工作区"
                variant="ghost"
                size="sm"
                onPress={handleOpenWorkspaceTop}
              />
            ) : null}
            {(card.dispatchedAgentId || card.sourceAgentId) && navigation?.openAgent ? (
              <ActionButton
                theme={theme}
                compact={compact}
                label="会话"
                variant="ghost"
                size="sm"
                onPress={handleOpenAgentTop}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      <ScrollView style={s.flex1} contentContainerStyle={s.detailScrollContent}>
        <View style={s.colGap8}>
          <View style={s.rowCenter}>
            <StatusDot color={dotColor} size={8} />
            <Text style={s.meta}>{metaLine}</Text>
          </View>
          <Text style={s.detailTitle}>{displayTitle}</Text>
          <Text style={s.body}>{card.summary}</Text>
        </View>

        {card.proposedRule ? (
          <View style={s.colGap12}>
            <View style={s.hairline} />
            <View style={s.quoteBlock}>
              <Text style={s.metaMedium}>
                {card.proposedRule.scope === "global" ? "将对全部项目生效" : "将对本项目生效"}
              </Text>
              <Text style={s.body}>{card.proposedRule.ruleText}</Text>
            </View>
          </View>
        ) : null}

        {card.critic ? (
          <CriticSection critic={card.critic} theme={theme} compact={compact} />
        ) : null}

        {card.reproSteps.length > 0 ? (
          <View style={s.colGap12}>
            <View style={s.hairline} />
            <View style={s.colGap6}>
              <Text style={s.sectionHeading}>问题复现</Text>
              {card.reproSteps.map((step, idx) => (
                <Text key={step} style={s.body}>
                  {idx + 1}. {step}
                </Text>
              ))}
            </View>
          </View>
        ) : null}

        {card.suggestedFix ? (
          <View style={s.colGap12}>
            <View style={s.hairline} />
            <View style={s.colGap6}>
              <Text style={s.sectionHeading}>建议改法</Text>
              <Text style={s.body}>{card.suggestedFix}</Text>
            </View>
          </View>
        ) : null}

        <EvidenceDisclosure card={card} theme={theme} compact={compact} />
      </ScrollView>

      <DetailDecisionFooter
        card={card}
        theme={theme}
        compact={compact}
        navigation={navigation}
        actionPending={actionPending}
        composerMode={composerMode}
        onPrimary={handlePrimaryAction}
        onOpenRework={handleOpenRework}
        onOpenDiscard={handleOpenDiscard}
        onCloseComposer={handleCloseComposer}
        onSubmitRework={handleSubmitRework}
        onSubmitDiscard={handleSubmitDiscard}
      />
    </View>
  );
}
