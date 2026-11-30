import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  RULE_CATEGORY_LABELS,
  type EvolutionMetrics,
  type EvolutionRevision,
  type EvolutionRule,
  type EvolutionSkillDraft,
  type ProjectSummary,
  type RuleScope,
} from "../shared/contracts.js";
import { ActionButton, QuietPill, formatTimeAgo, useEvolutionStyles } from "./styles.js";

function ProjectSelectPill({
  project,
  selected,
  theme,
  onSelect,
}: {
  project: ProjectSummary;
  selected: boolean;
  theme: PluginScreenProps["theme"];
  onSelect(key: string): void;
}) {
  const handlePress = useCallback(() => {
    onSelect(project.projectKey);
  }, [onSelect, project.projectKey]);
  return (
    <QuietPill
      theme={theme}
      label={project.projectName}
      selected={selected}
      onPress={handlePress}
    />
  );
}

function RuleRow({
  rule,
  isFirst,
  theme,
  compact,
  onToggle,
  onDelete,
}: {
  rule: EvolutionRule;
  isFirst: boolean;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onToggle(ruleId: string, enabled: boolean): void;
  onDelete(ruleId: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const handleToggle = useCallback(() => {
    onToggle(rule.id, !rule.enabled);
  }, [onToggle, rule.enabled, rule.id]);

  const handleAskDelete = useCallback(() => setConfirmingDelete(true), []);
  const handleCancelDelete = useCallback(() => setConfirmingDelete(false), []);
  const handleConfirmDelete = useCallback(() => {
    setConfirmingDelete(false);
    onDelete(rule.id);
  }, [onDelete, rule.id]);

  const scopeLabel = rule.scope === "global" ? "全部项目" : (rule.projectName ?? "本项目");
  const metaParts = [scopeLabel, RULE_CATEGORY_LABELS[rule.category]];
  if (rule.hitCount > 0) metaParts.push(`已自动带入 ${rule.hitCount} 次`);
  if (!rule.enabled) metaParts.push("已暂停");

  let rowStyle = s.groupedRow;
  if (!rule.enabled) {
    rowStyle = isFirst ? s.groupedRowDimmed : s.groupedRowDimmedBorder;
  } else if (!isFirst) {
    rowStyle = s.groupedRowBorder;
  }

  return (
    <View style={rowStyle}>
      <View style={s.rowBetween}>
        <Text style={s.rowTitleFlex}>{rule.title}</Text>
        <View style={s.rowCenterTight}>
          <ActionButton
            theme={theme}
            compact={compact}
            label={rule.enabled ? "已开启" : "已暂停"}
            variant={rule.enabled ? "secondary" : "outline"}
            size="sm"
            onPress={handleToggle}
          />
          {confirmingDelete ? (
            <>
              <ActionButton
                theme={theme}
                compact={compact}
                label="确认删除"
                variant="danger"
                size="sm"
                onPress={handleConfirmDelete}
              />
              <ActionButton
                theme={theme}
                compact={compact}
                label="取消"
                variant="ghost"
                size="sm"
                onPress={handleCancelDelete}
              />
            </>
          ) : (
            <ActionButton
              theme={theme}
              compact={compact}
              label="删除"
              variant="ghost"
              size="sm"
              onPress={handleAskDelete}
            />
          )}
        </View>
      </View>
      <Text style={s.bodySecondary}>{rule.ruleText}</Text>
      <Text style={s.meta}>{metaParts.join(" · ")}</Text>
    </View>
  );
}

export function RulesView({
  rules,
  projects,
  selectedProjectKey,
  theme,
  compact,
  composerFocused,
  compoundPending,
  syncPending,
  onAddRule,
  onToggleRule,
  onDeleteRule,
  onSyncProject,
}: {
  rules: readonly EvolutionRule[];
  projects: readonly ProjectSummary[];
  selectedProjectKey: string | null;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  composerFocused: boolean;
  compoundPending: boolean;
  syncPending: boolean;
  onAddRule(payload: { text: string; scope: RuleScope; projectKey?: string }): Promise<boolean>;
  onToggleRule(ruleId: string, enabled: boolean): void;
  onDeleteRule(ruleId: string): void;
  onSyncProject(projectKey: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [text, setText] = useState("");
  const [scope, setScope] = useState<RuleScope>("project");
  const [targetProjectKey, setTargetProjectKey] = useState<string>(
    selectedProjectKey ?? projects[0]?.projectKey ?? "",
  );

  const effectiveProjectKey =
    scope === "global"
      ? undefined
      : targetProjectKey || selectedProjectKey || projects[0]?.projectKey || undefined;

  const setProjectScope = useCallback(() => setScope("project"), []);
  const setGlobalScope = useCallback(() => setScope("global"), []);

  const handleSubmit = useCallback(async () => {
    if (!text.trim()) return;
    const ok = await onAddRule({
      text: text.trim(),
      scope,
      projectKey: effectiveProjectKey,
    });
    if (ok) setText("");
  }, [effectiveProjectKey, onAddRule, scope, text]);

  const handleSync = useCallback(() => {
    if (selectedProjectKey) onSyncProject(selectedProjectKey);
  }, [onSyncProject, selectedProjectKey]);

  return (
    <ScrollView style={s.flex1} contentContainerStyle={s.centeredPageContent}>
      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>
          记一条新要求（之后用 Claude、Codex 或其他模型都会自动带上）
        </Text>
        <View style={s.groupedCard}>
          <View style={s.groupedRowGap12}>
            <TextInput
              multiline
              autoFocus={composerFocused}
              value={text}
              onChangeText={setText}
              placeholder="用大白话写下你的要求，例如：列表为空时必须有中文引导，禁止一片空白…"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={s.inputMultiline}
            />
            <View style={s.rowWrapTight}>
              <QuietPill
                theme={theme}
                label="仅本项目"
                selected={scope === "project"}
                onPress={setProjectScope}
              />
              <QuietPill
                theme={theme}
                label="全部项目通用"
                selected={scope === "global"}
                onPress={setGlobalScope}
              />
            </View>
            {scope === "project" && projects.length > 0 ? (
              <View style={s.rowWrapTight}>
                {projects.slice(0, 8).map((project) => (
                  <ProjectSelectPill
                    key={project.projectKey}
                    project={project}
                    selected={project.projectKey === effectiveProjectKey}
                    theme={theme}
                    onSelect={setTargetProjectKey}
                  />
                ))}
              </View>
            ) : null}
            <View style={s.rowBetween}>
              <Text style={s.meta}>开启后新会话立即生效</Text>
              <ActionButton
                theme={theme}
                compact={compact}
                label={compoundPending ? "保存中…" : "记住并生效"}
                variant="primary"
                disabled={compoundPending || !text.trim()}
                onPress={handleSubmit}
              />
            </View>
          </View>
        </View>
      </View>

      <View style={s.colGap8}>
        <View style={s.rowBetween}>
          <Text style={s.sectionHeading}>已记住的要求（{rules.length}）</Text>
          {selectedProjectKey ? (
            <ActionButton
              theme={theme}
              compact={compact}
              label={syncPending ? "同步中…" : "写入项目文件"}
              icon="Download"
              variant="ghost"
              size="sm"
              disabled={syncPending}
              onPress={handleSync}
            />
          ) : null}
        </View>

        {rules.length === 0 ? (
          <View style={s.groupedCard}>
            <View style={s.groupedRow}>
              <Text style={s.rowTitle}>还没有记住任何要求</Text>
              <Text style={s.bodySecondary}>
                在上方写一条你常强调的产品规范，或者在任意会话里发 /evolve-rule，之后所有 AI
                都会自动遵守。
              </Text>
            </View>
          </View>
        ) : (
          <View style={s.groupedCard}>
            {rules.map((rule, index) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                isFirst={index === 0}
                theme={theme}
                compact={compact}
                onToggle={onToggleRule}
                onDelete={onDeleteRule}
              />
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

function PlaybookRow({
  skill,
  isFirst,
  theme,
  compact,
  exportPending,
  onExport,
}: {
  skill: EvolutionSkillDraft;
  isFirst: boolean;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  exportPending: boolean;
  onExport(skillId: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [expanded, setExpanded] = useState(false);

  const toggle = useCallback(() => setExpanded((prev) => !prev), []);
  const handleExport = useCallback(() => onExport(skill.id), [onExport, skill.id]);

  return (
    <View style={isFirst ? s.groupedRowGap8 : s.groupedRowGap8Border}>
      <View style={s.rowBetween}>
        <View style={s.flexColGap4}>
          <Text style={s.rowTitle}>{skill.title}</Text>
          <Text style={s.meta}>
            {skill.slug}
            {skill.exportedPath ? " · 已导出到项目" : " · 待导出"}
          </Text>
        </View>
        <ActionButton
          theme={theme}
          compact={compact}
          label={skill.exportedPath ? "重新导出" : "导出到项目"}
          icon="Download"
          variant={skill.exportedPath ? "outline" : "secondary"}
          size="sm"
          disabled={exportPending}
          onPress={handleExport}
        />
      </View>
      <Text style={s.bodySecondary}>{skill.description}</Text>
      <Pressable accessibilityRole="button" onPress={toggle} style={s.rowCenterTight}>
        <Text style={s.accentText}>{expanded ? "收起手册内容" : "预览手册内容"}</Text>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.accent} />
      </Pressable>
      {expanded ? <Text style={s.codeBlock}>{skill.content}</Text> : null}
    </View>
  );
}

function RevisionRow({
  revision,
  isFirst,
  theme,
  compact,
  rollbackPending,
  onRollback,
}: {
  revision: EvolutionRevision;
  isFirst: boolean;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  rollbackPending: boolean;
  onRollback(revisionId: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const handleRollback = useCallback(() => onRollback(revision.id), [onRollback, revision.id]);

  return (
    <View style={isFirst ? s.groupedRowInteractive : s.groupedRowInteractiveBorder}>
      <View style={s.flexColGap4}>
        <Text style={s.rowTitle} numberOfLines={1}>
          {revision.reason}
        </Text>
        <Text style={s.meta}>
          {formatTimeAgo(revision.createdAt)} · 当时共 {revision.ruleCount} 条要求
        </Text>
      </View>
      <ActionButton
        theme={theme}
        compact={compact}
        label="恢复"
        variant="outline"
        size="sm"
        disabled={rollbackPending}
        onPress={handleRollback}
      />
    </View>
  );
}

function RevisionHistoryBody({
  revisions,
  theme,
  compact,
  rollbackPending,
  onRollback,
}: {
  revisions: readonly EvolutionRevision[];
  theme: PluginScreenProps["theme"];
  compact: boolean;
  rollbackPending: boolean;
  onRollback(revisionId: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  if (revisions.length === 0) {
    return (
      <Text style={s.bodySecondary}>每次修改或整理要求前，系统会自动备份一版，方便随时还原。</Text>
    );
  }
  return (
    <View style={s.groupedCard}>
      {revisions.slice(0, 15).map((revision, index) => (
        <RevisionRow
          key={revision.id}
          revision={revision}
          isFirst={index === 0}
          theme={theme}
          compact={compact}
          rollbackPending={rollbackPending}
          onRollback={onRollback}
        />
      ))}
    </View>
  );
}

export function ReviewView({
  metrics,
  skills,
  revisions,
  theme,
  compact,
  exportPending,
  rollbackPending,
  onExportSkill,
  onRollbackRevision,
}: {
  metrics: EvolutionMetrics;
  skills: readonly EvolutionSkillDraft[];
  revisions: readonly EvolutionRevision[];
  theme: PluginScreenProps["theme"];
  compact: boolean;
  exportPending: boolean;
  rollbackPending: boolean;
  onExportSkill(skillId: string): void;
  onRollbackRevision(revisionId: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [showRevisions, setShowRevisions] = useState(false);

  const toggleRevisions = useCallback(() => setShowRevisions((prev) => !prev), []);

  return (
    <ScrollView style={s.flex1} contentContainerStyle={s.centeredPageContent}>
      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>近期效果</Text>
        <View style={s.groupedCard}>
          <View style={s.statsRow}>
            <View style={s.statCell}>
              <Text style={s.meta}>AI 复核通过率</Text>
              <Text style={s.statValue}>
                {metrics.criticPassRate === null ? "—" : `${metrics.criticPassRate}%`}
              </Text>
              <Text style={s.meta}>自动打回 {metrics.autoReworksTriggered} 次</Text>
            </View>
            <View style={s.statCellBorder}>
              <Text style={s.meta}>巡检采纳率</Text>
              <Text style={s.statValue}>
                {metrics.findingAcceptRate === null ? "—" : `${metrics.findingAcceptRate}%`}
              </Text>
              <Text style={s.meta}>
                采纳 {metrics.findingAcceptedCount} · 忽略 {metrics.findingDiscardedCount}
              </Text>
            </View>
            <View style={s.statCellBorder}>
              <Text style={s.meta}>要求自动生效</Text>
              <Text style={s.statValue}>{metrics.totalRuleInjections} 次</Text>
              <Text style={s.meta}>当前启用 {metrics.activeRuleCount} 条</Text>
            </View>
          </View>
        </View>
      </View>

      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>
          操作手册
          {metrics.lastDreamAt ? ` · 上次整理于 ${formatTimeAgo(metrics.lastDreamAt)}` : ""}
        </Text>

        {skills.length === 0 ? (
          <View style={s.groupedCard}>
            <View style={s.groupedRow}>
              <Text style={s.rowTitle}>把零散经验整理成团队手册</Text>
              <Text style={s.bodySecondary}>
                当一个项目攒够 3
                条以上要求后，点右上角「整理经验」，会自动合并重复要求并生成可导出的操作手册（.agents/skills/）。
              </Text>
            </View>
          </View>
        ) : (
          <View style={s.groupedCard}>
            {skills.map((skill, index) => (
              <PlaybookRow
                key={skill.id}
                skill={skill}
                isFirst={index === 0}
                theme={theme}
                compact={compact}
                exportPending={exportPending}
                onExport={onExportSkill}
              />
            ))}
          </View>
        )}
      </View>

      <View style={s.colGap8}>
        <Pressable accessibilityRole="button" onPress={toggleRevisions} style={s.rowBetween}>
          <Text style={s.sectionHeading}>历史版本回滚（{revisions.length}）</Text>
          <View style={s.rowCenterTight}>
            <Text style={s.meta}>{showRevisions ? "收起" : "展开"}</Text>
            <Icon
              name={showRevisions ? "ChevronUp" : "ChevronDown"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
          </View>
        </Pressable>

        {showRevisions ? (
          <RevisionHistoryBody
            revisions={revisions}
            theme={theme}
            compact={compact}
            rollbackPending={rollbackPending}
            onRollback={onRollbackRevision}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}
