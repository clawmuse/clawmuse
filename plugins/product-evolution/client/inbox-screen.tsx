import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useRpc,
  useSettings,
  useSubscription,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  Modal,
  ModelSelector,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import {
  actCardRpc,
  compoundRuleRpc,
  deleteRuleRpc,
  exportSkillRpc,
  getStateRpc,
  isTriageOpenCard,
  preferences,
  rollbackRevisionRpc,
  runAutoDreamRpc,
  subscribeStateRpc,
  syncRulesToRepoRpc,
  toggleRuleRpc,
  triggerDogfoodRpc,
  type EvolutionCard,
  type EvolutionSnapshot,
  type ProjectSummary,
  type RuleScope,
} from "../shared/contracts.js";
import { AutopilotView, type EvolutionSettingsState } from "./autopilot-view.js";
import { applyOptimisticCardDecision, revertOptimisticCardDecision } from "./optimistic.js";
import { ReviewView, RulesView } from "./rules-and-review.js";
import { ActionButton, QuietPill, SegmentedTabs, StatusDot, useEvolutionStyles } from "./styles.js";
import { TriageDetailView, TriageListItem, type CardDecisionPayload } from "./triage-detail.js";

type MainTab = "triage" | "autopilot" | "memory";
type MemorySubTab = "rules" | "review";
type QueueFilter = "open" | "history";

const EMPTY_SUB_INPUT = {} as const;
const EMPTY_PROJECTS: readonly ProjectSummary[] = [];

function resolveAutopilotSummary(
  settings: EvolutionSettingsState,
  projects: readonly ProjectSummary[],
): { enabledCount: number; summaryText: string } {
  if (settings.status !== "ready") {
    return { enabledCount: 0, summaryText: "点击配置定时自动巡检与默认模型" };
  }
  const { autopilotEnabled, autopilotMode, autoDogfoodIntervalHours, projectConfigs, model } =
    settings.values;
  const enabledCount = projects.filter((p) => projectConfigs[p.projectKey]?.enabled).length;
  if (!autopilotEnabled) {
    return {
      enabledCount: 0,
      summaryText: model
        ? `当前暂停中（默认模型 ${model}）· 点这里随时开启`
        : "默认关闭不烧额度 · 点这里选模型并按项目开启",
    };
  }
  const modeText = autopilotMode === "auto_fix" ? "发现后自动开分支修" : "发现后推给你拍板";
  if (enabledCount === 0) {
    return { enabledCount: 0, summaryText: "总开关已开，点击勾选要巡检的项目" };
  }
  return {
    enabledCount,
    summaryText: `已开启 ${enabledCount} 个项目 · 每 ${autoDogfoodIntervalHours || 6} 小时巡检 · ${modeText}`,
  };
}

function ProjectStripTab({
  label,
  count,
  selected,
  theme,
  onPress,
}: {
  label: string;
  count?: number;
  selected: boolean;
  theme: PluginScreenProps["theme"];
  onPress(): void;
}) {
  const pillStyle = useMemo(
    () => ({
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: selected ? theme.colors.surface2 : "transparent",
    }),
    [selected, theme.colors.surface2],
  );
  const textStyle = useMemo(
    () => ({
      color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
      fontSize: 12,
      fontWeight: selected ? ("600" as const) : ("400" as const),
    }),
    [selected, theme.colors.foreground, theme.colors.foregroundMuted],
  );
  const countStyle = useMemo(
    () => ({
      color: theme.colors.foregroundMuted,
      fontSize: 11,
    }),
    [theme.colors.foregroundMuted],
  );
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={pillStyle}>
      <Text style={textStyle} numberOfLines={1}>
        {label}
      </Text>
      {count !== undefined && count > 0 ? <Text style={countStyle}>{count}</Text> : null}
    </Pressable>
  );
}

function ProjectFilterItem({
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
    <ProjectStripTab
      label={project.projectName}
      count={project.pendingCount}
      selected={selected}
      theme={theme}
      onPress={handlePress}
    />
  );
}

function ModalProjectRow({
  project,
  selected,
  isFirst,
  theme,
  compact,
  onSelect,
}: {
  project: ProjectSummary;
  selected: boolean;
  isFirst: boolean;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onSelect(key: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const handlePress = useCallback(() => {
    onSelect(project.projectKey);
  }, [onSelect, project.projectKey]);
  return (
    <Pressable
      accessibilityRole="radio"
      onPress={handlePress}
      style={isFirst ? s.groupedRowInteractive : s.groupedRowInteractiveBorder}
    >
      <View style={s.flexColGap4}>
        <Text style={s.rowTitle} numberOfLines={1}>
          {project.projectName}
        </Text>
        {project.pendingCount > 0 || project.activeRuleCount > 0 ? (
          <Text style={s.meta}>
            {project.pendingCount > 0 ? `${project.pendingCount} 项待拍板` : "暂无待拍板"}
            {project.activeRuleCount > 0 ? ` · ${project.activeRuleCount} 条要求` : ""}
          </Text>
        ) : null}
      </View>
      <Icon
        name={selected ? "CheckCircle2" : "Circle"}
        size={18}
        color={selected ? theme.colors.accent : theme.colors.foregroundMuted}
      />
    </Pressable>
  );
}

function OnboardingProjectPill({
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

function OnboardingEmptyState({
  projects,
  selectedProjectKey,
  historyCount,
  activeRuleCount,
  autopilotSummary,
  theme,
  compact,
  dogfoodPending,
  onStartInspect,
  onJumpToAutopilot,
  onJumpToRules,
  onShowHistory,
}: {
  projects: readonly ProjectSummary[];
  selectedProjectKey: string | null;
  historyCount: number;
  activeRuleCount: number;
  autopilotSummary: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  dogfoodPending: boolean;
  onStartInspect(projectKey: string, focus: string): void;
  onJumpToAutopilot(): void;
  onJumpToRules(): void;
  onShowHistory(): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [pickedKey, setPickedKey] = useState<string>(
    selectedProjectKey ?? projects[0]?.projectKey ?? "",
  );
  const [focus, setFocus] = useState("");

  useEffect(() => {
    if (selectedProjectKey) setPickedKey(selectedProjectKey);
    else if (!pickedKey && projects[0]) setPickedKey(projects[0].projectKey);
  }, [pickedKey, projects, selectedProjectKey]);

  const activeProject = projects.find((p) => p.projectKey === pickedKey) ?? projects[0] ?? null;

  const handleInspect = useCallback(() => {
    if (!activeProject) return;
    onStartInspect(activeProject.projectKey, focus.trim());
    setFocus("");
  }, [activeProject, focus, onStartInspect]);

  return (
    <ScrollView style={s.flex1} contentContainerStyle={s.onboardingWrap}>
      <View style={s.colGap8}>
        <Text style={s.heroTitle}>
          {historyCount > 0 ? "待拍板已清空" : "让 AI 替你找问题，你只拍板要不要做"}
        </Text>
        <Text style={s.bodySecondary}>
          {historyCount > 0
            ? "当前没有需要你决定的事项。你可以立刻巡检项目、开启自动找活，或翻看已处理记录。"
            : "不再靠人工翻列表找毛病。先挑一个项目立刻巡检一次，或在「自动找活」里选好模型、按项目开启定时巡检。"}
        </Text>
      </View>

      <View style={s.groupedCard}>
        {activeProject ? (
          <View style={s.groupedRowGap12}>
            <Text style={s.sectionHeading}>立刻巡检一个项目</Text>
            <View style={s.rowWrapTight}>
              {projects.slice(0, 8).map((project) => (
                <OnboardingProjectPill
                  key={project.projectKey}
                  project={project}
                  selected={project.projectKey === activeProject.projectKey}
                  theme={theme}
                  onSelect={setPickedKey}
                />
              ))}
            </View>
            <TextInput
              value={focus}
              onChangeText={setFocus}
              placeholder="可选：想重点检查哪块？（如手机端布局、空状态、报错兜底）"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={s.inputSingle}
            />
            <View style={s.rowBetween}>
              <Text style={s.meta}>后台找问题，不改主分支代码</Text>
              <ActionButton
                theme={theme}
                compact={compact}
                label={dogfoodPending ? "启动中…" : `立即巡检 ${activeProject.projectName}`}
                icon="Radar"
                variant="primary"
                disabled={dogfoodPending}
                onPress={handleInspect}
              />
            </View>
          </View>
        ) : (
          <View style={s.groupedRow}>
            <Text style={s.rowTitle}>先打开任意项目工作区</Text>
            <Text style={s.bodySecondary}>
              打开项目后，这里会自动识别你的项目列表，随时可以一键发起后台巡检。
            </Text>
          </View>
        )}

        <Pressable
          accessibilityRole="button"
          onPress={onJumpToAutopilot}
          style={s.groupedRowInteractiveBorder}
        >
          <Icon name="SlidersHorizontal" size={18} color={theme.colors.accent} />
          <View style={s.flexColGap4}>
            <Text style={s.rowTitle}>开启自动找活与选模型</Text>
            <Text style={s.meta}>{autopilotSummary}</Text>
          </View>
          <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={onJumpToRules}
          style={s.groupedRowInteractiveBorder}
        >
          <Icon name="BookMarked" size={18} color={theme.colors.foregroundMuted} />
          <View style={s.flexColGap4}>
            <Text style={s.rowTitle}>
              {activeRuleCount > 0
                ? `管理我的要求（已启用 ${activeRuleCount} 条）`
                : "记住一条你的要求"}
            </Text>
            <Text style={s.meta}>写一次偏好或红线，之后 Claude、Codex 等模型都会自动遵守</Text>
          </View>
          <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>

        {historyCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={onShowHistory}
            style={s.groupedRowInteractiveBorder}
          >
            <Icon name="History" size={18} color={theme.colors.foregroundMuted} />
            <View style={s.flexColGap4}>
              <Text style={s.rowTitle}>查看已处理记录（{historyCount}）</Text>
              <Text style={s.meta}>回顾之前通过、派发修复或忽略的条目</Text>
            </View>
            <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
    </ScrollView>
  );
}

function TopBarAction({
  tab,
  memorySubTab,
  theme,
  compact,
  dogfoodPending,
  dreamPending,
  onOpenInspect,
  onRunDream,
}: {
  tab: MainTab;
  memorySubTab: MemorySubTab;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  dogfoodPending: boolean;
  dreamPending: boolean;
  onOpenInspect(): void;
  onRunDream(): void;
}) {
  if (tab === "triage") {
    return (
      <ActionButton
        theme={theme}
        compact={compact}
        label={compact ? "巡检" : "巡检项目"}
        icon="Radar"
        variant="primary"
        size="sm"
        disabled={dogfoodPending}
        onPress={onOpenInspect}
      />
    );
  }
  if (tab === "memory" && memorySubTab === "review") {
    return (
      <ActionButton
        theme={theme}
        compact={compact}
        label={dreamPending ? "整理中…" : "整理经验"}
        icon="Sparkles"
        variant="secondary"
        size="sm"
        disabled={dreamPending}
        onPress={onRunDream}
      />
    );
  }
  return null;
}

function TriageSplitContent({
  compact,
  theme,
  navigation,
  queueFilter,
  openCards,
  historyCards,
  visibleCards,
  selectedCardId,
  activeCard,
  projects,
  selectedProjectKey,
  activeRuleCount,
  autopilotSummary,
  actionPending,
  dogfoodPending,
  onSelectCard,
  onShowOpen,
  onShowHistory,
  onDecision,
  onStartInspect,
  onJumpToAutopilot,
  onJumpToRules,
}: {
  compact: boolean;
  theme: PluginScreenProps["theme"];
  navigation: PluginScreenProps["navigation"];
  queueFilter: QueueFilter;
  openCards: readonly EvolutionCard[];
  historyCards: readonly EvolutionCard[];
  visibleCards: readonly EvolutionCard[];
  selectedCardId: string | null;
  activeCard: EvolutionCard | null;
  projects: readonly ProjectSummary[];
  selectedProjectKey: string | null;
  activeRuleCount: number;
  autopilotSummary: string;
  actionPending: boolean;
  dogfoodPending: boolean;
  onSelectCard(cardId: string): void;
  onShowOpen(): void;
  onShowHistory(): void;
  onDecision(payload: CardDecisionPayload): void;
  onStartInspect(projectKey: string, focus: string): void;
  onJumpToAutopilot(): void;
  onJumpToRules(): void;
}) {
  const s = useEvolutionStyles(theme, compact);

  if (queueFilter === "open" && openCards.length === 0) {
    return (
      <OnboardingEmptyState
        projects={projects}
        selectedProjectKey={selectedProjectKey}
        historyCount={historyCards.length}
        activeRuleCount={activeRuleCount}
        autopilotSummary={autopilotSummary}
        theme={theme}
        compact={compact}
        dogfoodPending={dogfoodPending}
        onStartInspect={onStartInspect}
        onJumpToAutopilot={onJumpToAutopilot}
        onJumpToRules={onJumpToRules}
        onShowHistory={onShowHistory}
      />
    );
  }

  return (
    <View style={s.splitShell}>
      <View style={compact ? s.listRailFull : s.listRail}>
        <View style={s.listRailHeader}>
          <View style={s.rowCenter}>
            <Pressable accessibilityRole="button" onPress={onShowOpen}>
              <Text style={queueFilter === "open" ? s.metaMedium : s.meta}>
                待处理 ({openCards.length})
              </Text>
            </Pressable>
            <Text style={s.meta}>·</Text>
            <Pressable accessibilityRole="button" onPress={onShowHistory}>
              <Text style={queueFilter === "history" ? s.metaMedium : s.meta}>
                已处理 ({historyCards.length})
              </Text>
            </Pressable>
          </View>
        </View>

        <ScrollView style={s.flex1} contentContainerStyle={s.listScrollContent}>
          {visibleCards.length === 0 ? (
            <View style={s.pad16}>
              <Text style={s.bodySecondary}>暂无记录。</Text>
            </View>
          ) : (
            visibleCards.map((card) => (
              <TriageListItem
                key={card.id}
                card={card}
                selected={card.id === selectedCardId}
                compact={compact}
                theme={theme}
                onSelect={onSelectCard}
              />
            ))
          )}
        </ScrollView>
      </View>

      {!compact ? (
        <DesktopDetailSlot
          activeCard={activeCard}
          theme={theme}
          navigation={navigation}
          actionPending={actionPending}
          onDecision={onDecision}
        />
      ) : null}
    </View>
  );
}

function DesktopDetailSlot({
  activeCard,
  theme,
  navigation,
  actionPending,
  onDecision,
}: {
  activeCard: EvolutionCard | null;
  theme: PluginScreenProps["theme"];
  navigation: PluginScreenProps["navigation"];
  actionPending: boolean;
  onDecision(payload: CardDecisionPayload): void;
}) {
  const s = useEvolutionStyles(theme, false);
  if (!activeCard) {
    return (
      <View style={s.centeredState}>
        <Text style={s.bodySecondary}>点左侧任意一条即可查看详情并拍板</Text>
      </View>
    );
  }
  return (
    <TriageDetailView
      card={activeCard}
      theme={theme}
      compact={false}
      navigation={navigation}
      actionPending={actionPending}
      onDecision={onDecision}
    />
  );
}

function ProjectFilterStrip({
  projects,
  pendingCount,
  selectedProjectKey,
  theme,
  compact,
  onSelectAll,
  onSelectProject,
}: {
  projects: readonly ProjectSummary[];
  pendingCount: number;
  selectedProjectKey: string | null;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onSelectAll(): void;
  onSelectProject(key: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  if (projects.length <= 1) return null;
  return (
    <View style={s.projectStripWrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.projectStripContent}
      >
        <ProjectStripTab
          label="全部项目"
          count={pendingCount}
          selected={selectedProjectKey === null}
          theme={theme}
          onPress={onSelectAll}
        />
        {projects.map((project) => (
          <ProjectFilterItem
            key={project.projectKey}
            project={project}
            selected={selectedProjectKey === project.projectKey}
            theme={theme}
            onSelect={onSelectProject}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function InspectProjectModal({
  open,
  projects,
  selectedProjectKey,
  focus,
  modelValue,
  serverId,
  pending,
  theme,
  compact,
  onOpenChange,
  onSelectProject,
  onChangeFocus,
  onChangeModel,
  onClearModel,
  onSubmit,
}: {
  open: boolean;
  projects: readonly ProjectSummary[];
  selectedProjectKey: string;
  focus: string;
  modelValue: { provider: string; model: string };
  serverId: string;
  pending: boolean;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onOpenChange(open: boolean): void;
  onSelectProject(key: string): void;
  onChangeFocus(text: string): void;
  onChangeModel(value: { provider: string; model: string }): void;
  onClearModel(): void;
  onSubmit(): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const effectiveKey = selectedProjectKey || projects[0]?.projectKey || "";

  return (
    <Modal title="巡检项目找问题" open={open} onOpenChange={onOpenChange}>
      <Modal.Content>
        <View style={s.colGap16}>
          <Text style={s.bodySecondary}>
            派后台 AI 检查项目核心流程与体验缺口，不会修改主分支代码；完成后会把问题推到「待拍板」。
          </Text>
          {projects.length > 0 ? (
            <View style={s.groupedCard}>
              {projects.slice(0, 8).map((project, index) => (
                <ModalProjectRow
                  key={project.projectKey}
                  project={project}
                  selected={effectiveKey === project.projectKey}
                  isFirst={index === 0}
                  theme={theme}
                  compact={compact}
                  onSelect={onSelectProject}
                />
              ))}
            </View>
          ) : (
            <Text style={s.meta}>当前主机暂无已打开项目，请先打开任意项目工作区。</Text>
          )}
          <View style={s.colGap6}>
            <View style={s.rowBetween}>
              <Text style={s.metaMedium}>本次巡检模型（可选，不选沿用默认）</Text>
              {modelValue.model ? (
                <ActionButton
                  theme={theme}
                  compact={compact}
                  label="沿用默认"
                  variant="ghost"
                  size="sm"
                  onPress={onClearModel}
                />
              ) : null}
            </View>
            <ModelSelector
              serverId={serverId}
              value={modelValue}
              disabled={pending}
              onChange={onChangeModel}
            />
          </View>
          <TextInput
            multiline
            value={focus}
            onChangeText={onChangeFocus}
            placeholder="可选：想重点看哪里？（如手机端适配、登录流程、空状态）"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={s.inputMultiline}
          />
          <ActionButton
            theme={theme}
            compact={compact}
            label={pending ? "启动中…" : "开始后台巡检"}
            icon="Radar"
            variant="primary"
            disabled={pending || projects.length === 0}
            onPress={onSubmit}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}

function HostScopeStrip({
  hostLabel,
  theme,
  compact,
}: {
  hostLabel: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const s = useEvolutionStyles(theme, compact);
  const label = hostLabel.trim();
  if (!label) return null;
  return (
    <View style={s.hostStrip}>
      <View style={s.rowCenterTight}>
        <Icon name="Server" size={13} color={theme.colors.foregroundMuted} />
        <Text style={s.metaMedium} numberOfLines={1}>
          当前主机：{label}
        </Text>
      </View>
      {!compact ? <Text style={s.meta}>数据与规则按主机独立保存</Text> : null}
    </View>
  );
}

function ActiveJobStrip({
  jobs,
  theme,
  compact,
}: {
  jobs: readonly { label: string }[];
  theme: PluginScreenProps["theme"];
  compact: boolean;
}) {
  const s = useEvolutionStyles(theme, compact);
  if (jobs.length === 0) return null;
  const suffix = jobs.length > 1 ? ` 等 ${jobs.length} 项` : "";
  return (
    <View style={s.liveStrip}>
      <StatusDot color={theme.colors.accent} size={7} />
      <Text style={s.metaMediumFlex} numberOfLines={1}>
        AI 正在后台处理：{jobs[0]?.label}
        {suffix}…
      </Text>
    </View>
  );
}

function useSelectedCardSync(
  compact: boolean,
  visibleCards: readonly EvolutionCard[],
  selectedCardId: string | null,
  setSelectedCardId: (id: string | null) => void,
) {
  useEffect(() => {
    if (compact) setSelectedCardId(null);
  }, [compact, setSelectedCardId]);

  useEffect(() => {
    if (compact) {
      if (selectedCardId && !visibleCards.some((c) => c.id === selectedCardId)) {
        setSelectedCardId(null);
      }
      return;
    }
    if (visibleCards.length === 0) {
      if (selectedCardId !== null) setSelectedCardId(null);
      return;
    }
    if (!selectedCardId || !visibleCards.some((c) => c.id === selectedCardId)) {
      setSelectedCardId(visibleCards[0]?.id ?? null);
    }
  }, [compact, selectedCardId, setSelectedCardId, visibleCards]);
}

function MemorySubBar({
  subTab,
  activeRuleCount,
  theme,
  compact,
  onSelectRules,
  onSelectReview,
}: {
  subTab: MemorySubTab;
  activeRuleCount: number;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onSelectRules(): void;
  onSelectReview(): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  return (
    <View style={s.projectStripWrap}>
      <View style={s.projectStripContent}>
        <QuietPill
          theme={theme}
          label={activeRuleCount > 0 ? `我的要求 (${activeRuleCount})` : "我的要求"}
          selected={subTab === "rules"}
          onPress={onSelectRules}
        />
        <QuietPill
          theme={theme}
          label="复盘与回滚"
          selected={subTab === "review"}
          onPress={onSelectReview}
        />
      </View>
    </View>
  );
}

function MemoryTabContent({
  subTab,
  activeRuleCount,
  rules,
  projects,
  selectedProjectKey,
  metrics,
  skills,
  revisions,
  focusRuleInput,
  compoundPending,
  syncPending,
  exportPending,
  rollbackPending,
  theme,
  compact,
  onSelectRules,
  onSelectReview,
  onAddRule,
  onToggleRule,
  onDeleteRule,
  onSyncProject,
  onExportSkill,
  onRollbackRevision,
}: {
  subTab: MemorySubTab;
  activeRuleCount: number;
  rules: Parameters<typeof RulesView>[0]["rules"];
  projects: readonly ProjectSummary[];
  selectedProjectKey: string | null;
  metrics: Parameters<typeof ReviewView>[0]["metrics"];
  skills: Parameters<typeof ReviewView>[0]["skills"];
  revisions: Parameters<typeof ReviewView>[0]["revisions"];
  focusRuleInput: boolean;
  compoundPending: boolean;
  syncPending: boolean;
  exportPending: boolean;
  rollbackPending: boolean;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onSelectRules(): void;
  onSelectReview(): void;
  onAddRule: Parameters<typeof RulesView>[0]["onAddRule"];
  onToggleRule: Parameters<typeof RulesView>[0]["onToggleRule"];
  onDeleteRule: Parameters<typeof RulesView>[0]["onDeleteRule"];
  onSyncProject: Parameters<typeof RulesView>[0]["onSyncProject"];
  onExportSkill: Parameters<typeof ReviewView>[0]["onExportSkill"];
  onRollbackRevision: Parameters<typeof ReviewView>[0]["onRollbackRevision"];
}) {
  const s = useEvolutionStyles(theme, compact);
  return (
    <View style={s.flex1}>
      <MemorySubBar
        subTab={subTab}
        activeRuleCount={activeRuleCount}
        theme={theme}
        compact={compact}
        onSelectRules={onSelectRules}
        onSelectReview={onSelectReview}
      />
      {subTab === "rules" ? (
        <RulesView
          rules={rules}
          projects={projects}
          selectedProjectKey={selectedProjectKey}
          theme={theme}
          compact={compact}
          composerFocused={focusRuleInput}
          compoundPending={compoundPending}
          syncPending={syncPending}
          onAddRule={onAddRule}
          onToggleRule={onToggleRule}
          onDeleteRule={onDeleteRule}
          onSyncProject={onSyncProject}
        />
      ) : (
        <ReviewView
          metrics={metrics}
          skills={skills}
          revisions={revisions}
          theme={theme}
          compact={compact}
          exportPending={exportPending}
          rollbackPending={rollbackPending}
          onExportSkill={onExportSkill}
          onRollbackRevision={onRollbackRevision}
        />
      )}
    </View>
  );
}

function buildMainTabOptions(input: {
  openCount: number;
  autopilotCount: number;
  activeRuleCount: number;
  compact: boolean;
}) {
  return [
    { value: "triage" as const, label: "待拍板", count: input.openCount },
    { value: "autopilot" as const, label: "自动找活", count: input.autopilotCount },
    {
      value: "memory" as const,
      label: input.compact ? "规则" : "规则与复盘",
      count: input.activeRuleCount,
    },
  ] as const;
}

function resolveErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}

function resolveInspectDefaultModel(
  settings: EvolutionSettingsState,
  projectKey: string,
): { provider: string; model: string } {
  if (settings.status !== "ready") return { provider: "", model: "" };
  const projCfg = projectKey ? settings.values.projectConfigs[projectKey] : undefined;
  return {
    provider: projCfg?.provider || settings.values.provider,
    model: projCfg?.model || settings.values.model,
  };
}

function findCachedCard(
  cached: ReadonlyArray<[readonly unknown[], EvolutionSnapshot | undefined]>,
  cardId: string,
): EvolutionCard | null {
  for (const [, data] of cached) {
    const match = data?.cards.find((card) => card.id === cardId);
    if (match) return match;
  }
  return null;
}

function resolveOptimisticJobId(payload: CardDecisionPayload): string | null {
  if (payload.action === "dispatch") return `optimistic-dispatch-${payload.cardId}`;
  if (payload.action === "resume") return `optimistic-resume-${payload.cardId}`;
  return null;
}

function useCardDecisionAction({
  queryClient,
  compact,
  setSelectedCardId,
  toast,
  invalidate,
}: {
  queryClient: ReturnType<typeof useQueryClient>;
  compact: boolean;
  setSelectedCardId(id: string | null): void;
  toast: ReturnType<typeof useToast>;
  invalidate(): void;
}) {
  const actCard = useRpc(actCardRpc);
  const [pendingCardIds, setPendingCardIds] = useState<ReadonlySet<string>>(() => new Set());

  const mutation = useMutation({
    mutationFn: (payload: CardDecisionPayload) => actCard(payload),
    onMutate: (payload) => {
      void queryClient.cancelQueries({ queryKey: ["product-evolution", "state"] });
      const cached = queryClient.getQueriesData<EvolutionSnapshot>({
        queryKey: ["product-evolution", "state"],
      });
      const previousCard = findCachedCard(cached, payload.cardId);
      const optimisticJobId = resolveOptimisticJobId(payload);
      const now = Date.now();
      for (const [queryKey, data] of cached) {
        if (!data) continue;
        queryClient.setQueryData<EvolutionSnapshot>(
          queryKey,
          applyOptimisticCardDecision(data, payload, optimisticJobId, now),
        );
      }
      setPendingCardIds((prev) => {
        const next = new Set(prev);
        next.add(payload.cardId);
        return next;
      });
      if (compact) setSelectedCardId(null);
      return { previousCard, optimisticJobId };
    },
    onSuccess: (res) => {
      toast.show(res.message, { variant: "success" });
      invalidate();
    },
    onError: (err, _payload, context) => {
      if (context?.previousCard) {
        const cached = queryClient.getQueriesData<EvolutionSnapshot>({
          queryKey: ["product-evolution", "state"],
        });
        for (const [queryKey, data] of cached) {
          if (!data) continue;
          queryClient.setQueryData<EvolutionSnapshot>(
            queryKey,
            revertOptimisticCardDecision(data, context.previousCard, context.optimisticJobId),
          );
        }
      }
      toast.error(err.message);
      invalidate();
    },
    onSettled: (_data, _err, payload) => {
      setPendingCardIds((prev) => {
        if (!prev.has(payload.cardId)) return prev;
        const next = new Set(prev);
        next.delete(payload.cardId);
        return next;
      });
    },
  });

  const handleDecision = useCallback(
    (payload: CardDecisionPayload) => {
      if (pendingCardIds.has(payload.cardId)) return;
      mutation.mutate(payload);
    },
    [mutation, pendingCardIds],
  );

  return { pendingCardIds, handleDecision };
}

function partitionInboxCards(
  cards: readonly EvolutionCard[] | undefined,
  queueFilter: QueueFilter,
) {
  const openCards: EvolutionCard[] = [];
  const historyCards: EvolutionCard[] = [];
  for (const card of cards ?? []) {
    if (isTriageOpenCard(card)) {
      openCards.push(card);
    } else {
      historyCards.push(card);
    }
  }
  return {
    openCards,
    historyCards,
    visibleCards: queueFilter === "open" ? openCards : historyCards,
  };
}

export function EvolutionInboxScreen({ theme, host, layout, navigation }: PluginScreenProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const s = useEvolutionStyles(theme, layout.compact);
  const settings = useSettings(preferences);

  const fetchState = useRpc(getStateRpc);
  const triggerDogfood = useRpc(triggerDogfoodRpc);
  const compoundRule = useRpc(compoundRuleRpc);
  const toggleRule = useRpc(toggleRuleRpc);
  const deleteRule = useRpc(deleteRuleRpc);
  const syncRules = useRpc(syncRulesToRepoRpc);
  const runAutoDream = useRpc(runAutoDreamRpc);
  const exportSkill = useRpc(exportSkillRpc);
  const rollbackRevision = useRpc(rollbackRevisionRpc);

  const [tab, setTab] = useState<MainTab>("triage");
  const [memorySubTab, setMemorySubTab] = useState<MemorySubTab>("rules");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("open");
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [focusRuleInput, setFocusRuleInput] = useState(false);

  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectProjectKey, setInspectProjectKey] = useState("");
  const [inspectFocus, setInspectFocus] = useState("");
  const [inspectModel, setInspectModel] = useState({ provider: "", model: "" });

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["product-evolution", "state"] });
  }, [queryClient]);

  useSubscription(subscribeStateRpc, EMPTY_SUB_INPUT, invalidate);

  const stateQuery = useQuery({
    queryKey: ["product-evolution", "state", selectedProjectKey ?? "all"],
    queryFn: () => fetchState(selectedProjectKey ? { projectKey: selectedProjectKey } : {}),
  });

  const snapshot = stateQuery.data;
  const projects = snapshot?.projects ?? EMPTY_PROJECTS;

  const { openCards, historyCards, visibleCards } = useMemo(
    () => partitionInboxCards(snapshot?.cards, queueFilter),
    [queueFilter, snapshot?.cards],
  );

  useSelectedCardSync(layout.compact, visibleCards, selectedCardId, setSelectedCardId);

  const activeCard: EvolutionCard | null = useMemo(
    () => visibleCards.find((c) => c.id === selectedCardId) ?? null,
    [selectedCardId, visibleCards],
  );

  const { pendingCardIds, handleDecision } = useCardDecisionAction({
    queryClient,
    compact: layout.compact,
    setSelectedCardId,
    toast,
    invalidate,
  });

  const dogfoodMutation = useMutation({
    mutationFn: (input: {
      projectKey: string;
      projectName?: string;
      focus?: string;
      provider?: string;
      model?: string;
    }) => triggerDogfood(input),
    onSuccess: (res) => {
      toast.show(res.message, { variant: "info" });
      setInspectOpen(false);
      setInspectFocus("");
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const compoundMutation = useMutation({
    mutationFn: (input: { text: string; scope: RuleScope; projectKey?: string }) => {
      const project = projects.find((p) => p.projectKey === input.projectKey);
      return compoundRule({
        projectKey: input.scope === "global" ? undefined : input.projectKey,
        projectName: input.scope === "global" ? undefined : project?.projectName,
        text: input.text,
        scope: input.scope,
        autoApprove: true,
      });
    },
    onSuccess: (res) => {
      toast.show(res.message, { variant: "success" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const toggleRuleMutation = useMutation({
    mutationFn: (input: { ruleId: string; enabled: boolean }) => toggleRule(input),
    onSuccess: invalidate,
    onError: (err) => toast.error(err.message),
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (ruleId: string) => deleteRule({ ruleId }),
    onSuccess: () => {
      toast.show("已删除该要求", { variant: "default" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const syncMutation = useMutation({
    mutationFn: (projectKey: string) => syncRules({ projectKey }),
    onSuccess: (res) =>
      toast.show(`已同步 ${res.ruleCount} 条要求到项目文件`, { variant: "success" }),
    onError: (err) => toast.error(err.message),
  });

  const dreamMutation = useMutation({
    mutationFn: () => runAutoDream(selectedProjectKey ? { projectKey: selectedProjectKey } : {}),
    onSuccess: (res) => {
      toast.show(res.summary, { variant: "success" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const exportSkillMutation = useMutation({
    mutationFn: (skillId: string) =>
      exportSkill({ skillId, projectKey: selectedProjectKey ?? undefined }),
    onSuccess: (res) => {
      toast.show(`手册已导出到 ${res.filePath}`, { variant: "success" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: (revisionId: string) => rollbackRevision({ revisionId }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: "success" });
      invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const handleOpenInspect = useCallback(() => {
    const key = selectedProjectKey ?? projects[0]?.projectKey ?? "";
    setInspectProjectKey(key);
    setInspectModel(resolveInspectDefaultModel(settings, key));
    setInspectOpen(true);
  }, [projects, selectedProjectKey, settings]);

  const handleClearInspectModel = useCallback(() => {
    setInspectModel({ provider: "", model: "" });
  }, []);

  const handleStartInspectFromEmpty = useCallback(
    (projectKey: string, focus: string) => {
      const project = projects.find((p) => p.projectKey === projectKey);
      dogfoodMutation.mutate({
        projectKey,
        projectName: project?.projectName,
        focus: focus || undefined,
      });
    },
    [dogfoodMutation, projects],
  );

  const handleStartInspectFromAutopilot = useCallback(
    (input: {
      projectKey: string;
      projectName: string;
      focus?: string;
      provider?: string;
      model?: string;
    }) => {
      dogfoodMutation.mutate(input);
    },
    [dogfoodMutation],
  );

  const handleSubmitInspectModal = useCallback(() => {
    const key = inspectProjectKey || projects[0]?.projectKey;
    if (!key) {
      toast.error("请先打开至少一个项目工作区");
      return;
    }
    const project = projects.find((p) => p.projectKey === key);
    dogfoodMutation.mutate({
      projectKey: key,
      projectName: project?.projectName,
      focus: inspectFocus.trim() || undefined,
      provider: inspectModel.provider || undefined,
      model: inspectModel.model || undefined,
    });
  }, [
    dogfoodMutation,
    inspectFocus,
    inspectModel.model,
    inspectModel.provider,
    inspectProjectKey,
    projects,
    toast,
  ]);

  const handleJumpToAutopilot = useCallback(() => {
    setFocusRuleInput(false);
    setTab("autopilot");
  }, []);

  const handleJumpToRules = useCallback(() => {
    setFocusRuleInput(true);
    setMemorySubTab("rules");
    setTab("memory");
  }, []);

  const handleSelectRulesSubTab = useCallback(() => setMemorySubTab("rules"), []);
  const handleSelectReviewSubTab = useCallback(() => setMemorySubTab("review"), []);

  const handleNotifySuccess = useCallback(
    (message: string) => toast.show(message, { variant: "success" }),
    [toast],
  );

  const handleTabChange = useCallback((next: MainTab) => {
    setFocusRuleInput(false);
    setTab(next);
  }, []);

  const handleShowOpenQueue = useCallback(() => setQueueFilter("open"), []);
  const handleShowHistoryQueue = useCallback(() => setQueueFilter("history"), []);
  const handleSelectAllProjects = useCallback(() => setSelectedProjectKey(null), []);
  const handleBackToList = useCallback(() => setSelectedCardId(null), []);
  const handleRunDream = useCallback(() => dreamMutation.mutate(), [dreamMutation]);
  const handleAddRule = useCallback(
    async (payload: { text: string; scope: RuleScope; projectKey?: string }) => {
      try {
        await compoundMutation.mutateAsync(payload);
        return true;
      } catch {
        return false;
      }
    },
    [compoundMutation],
  );
  const handleToggleRule = useCallback(
    (ruleId: string, enabled: boolean) => toggleRuleMutation.mutate({ ruleId, enabled }),
    [toggleRuleMutation],
  );
  const handleDeleteRule = useCallback(
    (ruleId: string) => deleteRuleMutation.mutate(ruleId),
    [deleteRuleMutation],
  );
  const handleSyncProject = useCallback(
    (projectKey: string) => syncMutation.mutate(projectKey),
    [syncMutation],
  );
  const handleExportSkill = useCallback(
    (skillId: string) => exportSkillMutation.mutate(skillId),
    [exportSkillMutation],
  );
  const handleRollback = useCallback(
    (revisionId: string) => rollbackMutation.mutate(revisionId),
    [rollbackMutation],
  );
  const handleRefetch = useCallback(() => {
    void stateQuery.refetch();
  }, [stateQuery]);

  const autopilotInfo = useMemo(
    () => resolveAutopilotSummary(settings, projects),
    [projects, settings],
  );
  const activeRuleCount = snapshot?.rules.filter((r) => r.enabled).length ?? 0;

  const tabOptions = useMemo(
    () =>
      buildMainTabOptions({
        openCount: openCards.length,
        autopilotCount: autopilotInfo.enabledCount,
        activeRuleCount,
        compact: layout.compact,
      }),
    [activeRuleCount, autopilotInfo.enabledCount, layout.compact, openCards.length],
  );

  if (stateQuery.isLoading && !snapshot) {
    return (
      <View style={s.screen}>
        <Loading />
      </View>
    );
  }

  if (stateQuery.isError || !snapshot) {
    return (
      <View style={s.centeredState}>
        <Text style={s.dangerText}>加载失败：{resolveErrorMessage(stateQuery.error)}</Text>
        <ActionButton
          theme={theme}
          compact={layout.compact}
          label="重试"
          variant="secondary"
          onPress={handleRefetch}
        />
      </View>
    );
  }

  const activeCardActionPending = activeCard ? pendingCardIds.has(activeCard.id) : false;

  if (layout.compact && tab === "triage" && activeCard) {
    return (
      <View style={s.screen}>
        <TriageDetailView
          card={activeCard}
          theme={theme}
          compact={layout.compact}
          navigation={navigation}
          actionPending={activeCardActionPending}
          onBack={handleBackToList}
          onDecision={handleDecision}
        />
      </View>
    );
  }

  return (
    <View style={s.screen}>
      <View style={s.topBar}>
        <SegmentedTabs
          theme={theme}
          compact={layout.compact}
          value={tab}
          options={tabOptions}
          onChange={handleTabChange}
        />
        <TopBarAction
          tab={tab}
          memorySubTab={memorySubTab}
          theme={theme}
          compact={layout.compact}
          dogfoodPending={dogfoodMutation.isPending}
          dreamPending={dreamMutation.isPending}
          onOpenInspect={handleOpenInspect}
          onRunDream={handleRunDream}
        />
      </View>

      <HostScopeStrip hostLabel={host.label} theme={theme} compact={layout.compact} />

      {tab !== "autopilot" ? (
        <ProjectFilterStrip
          projects={projects}
          pendingCount={snapshot.metrics.pendingCount}
          selectedProjectKey={selectedProjectKey}
          theme={theme}
          compact={layout.compact}
          onSelectAll={handleSelectAllProjects}
          onSelectProject={setSelectedProjectKey}
        />
      ) : null}

      <ActiveJobStrip jobs={snapshot.activeJobs} theme={theme} compact={layout.compact} />

      {tab === "triage" ? (
        <TriageSplitContent
          compact={layout.compact}
          theme={theme}
          navigation={navigation}
          queueFilter={queueFilter}
          openCards={openCards}
          historyCards={historyCards}
          visibleCards={visibleCards}
          selectedCardId={selectedCardId}
          activeCard={activeCard}
          projects={projects}
          selectedProjectKey={selectedProjectKey}
          activeRuleCount={snapshot.metrics.activeRuleCount}
          autopilotSummary={autopilotInfo.summaryText}
          actionPending={activeCardActionPending}
          dogfoodPending={dogfoodMutation.isPending}
          onSelectCard={setSelectedCardId}
          onShowOpen={handleShowOpenQueue}
          onShowHistory={handleShowHistoryQueue}
          onDecision={handleDecision}
          onStartInspect={handleStartInspectFromEmpty}
          onJumpToAutopilot={handleJumpToAutopilot}
          onJumpToRules={handleJumpToRules}
        />
      ) : null}

      {tab === "autopilot" ? (
        <AutopilotView
          settings={settings}
          projects={projects}
          activeJobs={snapshot.activeJobs}
          serverId={host.id}
          theme={theme}
          compact={layout.compact}
          dogfoodPending={dogfoodMutation.isPending}
          onRunInspect={handleStartInspectFromAutopilot}
          onNotify={handleNotifySuccess}
        />
      ) : null}

      {tab === "memory" ? (
        <MemoryTabContent
          subTab={memorySubTab}
          activeRuleCount={activeRuleCount}
          rules={snapshot.rules}
          projects={projects}
          selectedProjectKey={selectedProjectKey}
          metrics={snapshot.metrics}
          skills={snapshot.skills}
          revisions={snapshot.revisions}
          focusRuleInput={focusRuleInput}
          compoundPending={compoundMutation.isPending}
          syncPending={syncMutation.isPending}
          exportPending={exportSkillMutation.isPending}
          rollbackPending={rollbackMutation.isPending}
          theme={theme}
          compact={layout.compact}
          onSelectRules={handleSelectRulesSubTab}
          onSelectReview={handleSelectReviewSubTab}
          onAddRule={handleAddRule}
          onToggleRule={handleToggleRule}
          onDeleteRule={handleDeleteRule}
          onSyncProject={handleSyncProject}
          onExportSkill={handleExportSkill}
          onRollbackRevision={handleRollback}
        />
      ) : null}

      <InspectProjectModal
        open={inspectOpen}
        projects={projects}
        selectedProjectKey={inspectProjectKey}
        focus={inspectFocus}
        modelValue={inspectModel}
        serverId={host.id}
        pending={dogfoodMutation.isPending}
        theme={theme}
        compact={layout.compact}
        onOpenChange={setInspectOpen}
        onSelectProject={setInspectProjectKey}
        onChangeFocus={setInspectFocus}
        onChangeModel={setInspectModel}
        onClearModel={handleClearInspectModel}
        onSubmit={handleSubmitInspectModal}
      />
    </View>
  );
}
