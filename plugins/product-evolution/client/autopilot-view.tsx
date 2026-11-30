import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginScreenProps, SettingsState } from "@getpaseo/plugin/client";
import {
  Icon,
  ModelSelector,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import {
  AUTOPILOT_INTERVAL_OPTIONS,
  preferences,
  type ActiveEvolutionJob,
  type EvolutionPreferences,
  type ProjectAutopilotConfig,
  type ProjectSummary,
} from "../shared/contracts.js";
import {
  ActionButton,
  QuietPill,
  StatusDot,
  ToggleSwitch,
  formatTimeAgo,
  useEvolutionStyles,
} from "./styles.js";

export type EvolutionSettingsState = SettingsState<typeof preferences.schema>;
type ReadyEvolutionSettings = Extract<EvolutionSettingsState, { status: "ready" }>;

const AUTO_DISPATCH_LIMITS = [1, 2, 3] as const;

function getProjectConfig(prefs: EvolutionPreferences, projectKey: string): ProjectAutopilotConfig {
  return (
    prefs.projectConfigs[projectKey] ?? {
      enabled: false,
      provider: "",
      model: "",
      focus: "",
    }
  );
}

function formatModelBadge(provider: string, model: string): string {
  if (!provider && !model) return "";
  if (provider && model) return `${provider} / ${model}`;
  return model || provider;
}

function resolveProjectDotColor(
  theme: PluginScreenProps["theme"],
  running: boolean,
  enabled: boolean,
  masterEnabled: boolean,
): string {
  if (running) return theme.colors.statusWarning;
  if (enabled && masterEnabled) return theme.colors.statusSuccess;
  if (enabled) return theme.colors.accent;
  return theme.colors.foregroundMuted;
}

function resolveMasterSwitchHint(
  values: EvolutionPreferences,
  enabledProjectCount: number,
): string {
  if (!values.autopilotEnabled) {
    return "关闭时不会在后台自动运行，也不会消耗模型额度";
  }
  if (enabledProjectCount > 0) {
    return `运行中：已开启 ${enabledProjectCount} 个项目，每 ${values.autoDogfoodIntervalHours || 6} 小时巡检一次`;
  }
  return "已开启总开关，请在下方打开至少一个项目";
}

function resolveProjectStatusLine(
  project: ProjectSummary,
  running: boolean,
  enabled: boolean,
  masterEnabled: boolean,
): string {
  if (running) return "正在后台巡检中…";
  const parts: string[] = [];
  if (enabled && masterEnabled) parts.push("已开启自动找活");
  else if (enabled) parts.push("已选中（总开关已暂停）");
  else parts.push("未开启自动找活");

  if (project.lastDogfoodAt) {
    parts.push(`上次巡检 ${formatTimeAgo(project.lastDogfoodAt)}`);
  }
  if (project.pendingCount > 0) {
    parts.push(`${project.pendingCount} 项待拍板`);
  }
  return parts.join(" · ");
}

function IntervalPill({
  hours,
  label,
  selected,
  theme,
  onSelect,
}: {
  hours: number;
  label: string;
  selected: boolean;
  theme: PluginScreenProps["theme"];
  onSelect(hours: number): void;
}) {
  const handlePress = useCallback(() => onSelect(hours), [hours, onSelect]);
  return <QuietPill theme={theme} label={label} selected={selected} onPress={handlePress} />;
}

function DispatchCapPill({
  count,
  selected,
  theme,
  onSelect,
}: {
  count: number;
  selected: boolean;
  theme: PluginScreenProps["theme"];
  onSelect(count: number): void;
}) {
  const handlePress = useCallback(() => onSelect(count), [count, onSelect]);
  return (
    <QuietPill theme={theme} label={`最多 ${count} 项`} selected={selected} onPress={handlePress} />
  );
}

function ProjectAutopilotRow({
  project,
  config,
  masterEnabled,
  isFirst,
  running,
  saving,
  dogfoodPending,
  serverId,
  theme,
  compact,
  onToggleEnabled,
  onSaveProjectConfig,
  onRunInspect,
}: {
  project: ProjectSummary;
  config: ProjectAutopilotConfig;
  masterEnabled: boolean;
  isFirst: boolean;
  running: boolean;
  saving: boolean;
  dogfoodPending: boolean;
  serverId: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  onToggleEnabled(projectKey: string, projectName: string, next: boolean): void;
  onSaveProjectConfig(projectKey: string, patch: Partial<ProjectAutopilotConfig>): void;
  onRunInspect(input: {
    projectKey: string;
    projectName: string;
    focus?: string;
    provider?: string;
    model?: string;
  }): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const [expanded, setExpanded] = useState(false);
  const [focusDraft, setFocusDraft] = useState(config.focus);

  useEffect(() => {
    setFocusDraft(config.focus);
  }, [config.focus]);

  const dotColor = resolveProjectDotColor(theme, running, config.enabled, masterEnabled);
  const statusLine = resolveProjectStatusLine(project, running, config.enabled, masterEnabled);
  const customModel = formatModelBadge(config.provider, config.model);
  const modelValue = useMemo(
    () => ({ provider: config.provider, model: config.model }),
    [config.model, config.provider],
  );
  const focusDirty = focusDraft.trim() !== config.focus.trim();

  const handleToggle = useCallback(
    (next: boolean) => onToggleEnabled(project.projectKey, project.projectName, next),
    [onToggleEnabled, project.projectKey, project.projectName],
  );
  const handleToggleExpand = useCallback(() => setExpanded((prev) => !prev), []);
  const handleRunNow = useCallback(() => {
    onRunInspect({
      projectKey: project.projectKey,
      projectName: project.projectName,
      focus: focusDraft.trim() || undefined,
      provider: config.provider || undefined,
      model: config.model || undefined,
    });
  }, [
    config.model,
    config.provider,
    focusDraft,
    onRunInspect,
    project.projectKey,
    project.projectName,
  ]);

  const handleModelChange = useCallback(
    (value: { provider: string; model: string }) => {
      onSaveProjectConfig(project.projectKey, {
        provider: value.provider,
        model: value.model,
      });
    },
    [onSaveProjectConfig, project.projectKey],
  );

  const handleClearModel = useCallback(() => {
    onSaveProjectConfig(project.projectKey, { provider: "", model: "" });
  }, [onSaveProjectConfig, project.projectKey]);

  const handleSaveFocus = useCallback(() => {
    onSaveProjectConfig(project.projectKey, { focus: focusDraft.trim() });
  }, [focusDraft, onSaveProjectConfig, project.projectKey]);

  const dotWrap = useMemo(() => ({ paddingTop: compact ? 7 : 6 }), [compact]);
  const extraParts: string[] = [];
  if (customModel) extraParts.push(`专用模型：${customModel}`);
  if (config.focus.trim()) extraParts.push(`重点：${config.focus.trim()}`);

  return (
    <View style={isFirst ? s.groupedRowGap8 : s.groupedRowGap8Border}>
      <View style={s.rowBetween}>
        <View style={s.rowTopAlignFlex}>
          <View style={dotWrap}>
            <StatusDot color={dotColor} size={8} />
          </View>
          <View style={s.flexColGap4}>
            <Text style={s.rowTitle} numberOfLines={1}>
              {project.projectName}
            </Text>
            <Text style={s.meta} numberOfLines={1}>
              {statusLine}
            </Text>
          </View>
        </View>

        <View style={s.rowCenterTight}>
          <ActionButton
            theme={theme}
            compact={compact}
            label={running ? "巡检中" : "立即巡检"}
            variant="secondary"
            size="sm"
            disabled={running || dogfoodPending}
            onPress={handleRunNow}
          />
          <ToggleSwitch
            theme={theme}
            value={config.enabled}
            disabled={saving}
            accessibilityLabel={`开启 ${project.projectName} 自动找活`}
            onValueChange={handleToggle}
          />
        </View>
      </View>

      {extraParts.length > 0 && !expanded ? (
        <Text style={s.meta} numberOfLines={1}>
          {extraParts.join(" · ")}
        </Text>
      ) : null}

      <Pressable accessibilityRole="button" onPress={handleToggleExpand} style={s.rowCenterTight}>
        <Text style={s.meta}>{expanded ? "收起单独配置" : "单独选模型或巡检重点"}</Text>
        <Icon
          name={expanded ? "ChevronUp" : "ChevronDown"}
          size={13}
          color={theme.colors.foregroundMuted}
        />
      </Pressable>

      {expanded ? (
        <View style={s.colGap12}>
          <View style={s.colGap6}>
            <View style={s.rowBetween}>
              <Text style={s.metaMedium}>本项目专用模型（不选则沿用全局）</Text>
              {customModel ? (
                <ActionButton
                  theme={theme}
                  compact={compact}
                  label="沿用全局"
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onPress={handleClearModel}
                />
              ) : null}
            </View>
            <ModelSelector
              serverId={serverId}
              value={modelValue}
              disabled={saving}
              onChange={handleModelChange}
            />
          </View>

          <View style={s.colGap6}>
            <Text style={s.metaMedium}>默认重点检查方向（可选）</Text>
            <View style={s.rowBetween}>
              <View style={s.flex1}>
                <TextInput
                  value={focusDraft}
                  onChangeText={setFocusDraft}
                  placeholder="如：手机端交互、空状态、接口报错兜底"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={s.inputSingle}
                />
              </View>
              {focusDirty ? (
                <ActionButton
                  theme={theme}
                  compact={compact}
                  label="保存"
                  variant="primary"
                  size="sm"
                  disabled={saving}
                  onPress={handleSaveFocus}
                />
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function AutopilotReadyContent({
  settings,
  projects,
  activeJobs,
  serverId,
  theme,
  compact,
  dogfoodPending,
  onRunInspect,
  onNotify,
}: {
  settings: ReadyEvolutionSettings;
  projects: readonly ProjectSummary[];
  activeJobs: readonly ActiveEvolutionJob[];
  serverId: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  dogfoodPending: boolean;
  onRunInspect(input: {
    projectKey: string;
    projectName: string;
    focus?: string;
    provider?: string;
    model?: string;
  }): void;
  onNotify(message: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);
  const values = settings.values;

  const commit = useCallback(
    async (next: EvolutionPreferences, toastMessage?: string) => {
      const ok = await settings.save(next, settings.revision);
      if (ok && toastMessage) onNotify(toastMessage);
    },
    [onNotify, settings],
  );

  const globalModelValue = useMemo(
    () => ({ provider: values.provider, model: values.model }),
    [values.model, values.provider],
  );

  const handleToggleMaster = useCallback(
    (enabled: boolean) => {
      const nextInterval =
        enabled && values.autoDogfoodIntervalHours <= 0 ? 6 : values.autoDogfoodIntervalHours;
      void commit(
        { ...values, autopilotEnabled: enabled, autoDogfoodIntervalHours: nextInterval },
        enabled ? "已开启自动找活" : "已暂停自动找活",
      );
    },
    [commit, values],
  );

  const handleGlobalModelChange = useCallback(
    (selected: { provider: string; model: string }) => {
      void commit(
        { ...values, provider: selected.provider, model: selected.model },
        `已切换默认模型为 ${selected.model}`,
      );
    },
    [commit, values],
  );

  const handleClearGlobalModel = useCallback(() => {
    void commit({ ...values, provider: "", model: "" }, "已恢复自动选择模型");
  }, [commit, values]);

  const handleSelectProposeMode = useCallback(() => {
    if (values.autopilotMode === "propose") return;
    void commit({ ...values, autopilotMode: "propose" });
  }, [commit, values]);

  const handleSelectAutoFixMode = useCallback(() => {
    if (values.autopilotMode === "auto_fix") return;
    void commit({ ...values, autopilotMode: "auto_fix" });
  }, [commit, values]);

  const handleSelectDispatchCap = useCallback(
    (count: number) => {
      void commit({ ...values, maxAutoDispatchPerRun: count });
    },
    [commit, values],
  );

  const handleSelectInterval = useCallback(
    (hours: number) => {
      void commit({ ...values, autoDogfoodIntervalHours: hours });
    },
    [commit, values],
  );

  const handleToggleProject = useCallback(
    (projectKey: string, projectName: string, nextEnabled: boolean) => {
      const existing = getProjectConfig(values, projectKey);
      const nextConfigs = {
        ...values.projectConfigs,
        [projectKey]: { ...existing, enabled: nextEnabled },
      };
      const enableMaster = nextEnabled ? true : values.autopilotEnabled;
      const nextInterval =
        enableMaster && values.autoDogfoodIntervalHours <= 0 ? 6 : values.autoDogfoodIntervalHours;
      void commit(
        {
          ...values,
          autopilotEnabled: enableMaster,
          autoDogfoodIntervalHours: nextInterval,
          projectConfigs: nextConfigs,
        },
        nextEnabled
          ? `已开启「${projectName}」自动找活（每 ${nextInterval} 小时巡检一次）`
          : `已关闭「${projectName}」自动找活`,
      );
    },
    [commit, values],
  );

  const handleSaveProjectConfig = useCallback(
    (projectKey: string, patch: Partial<ProjectAutopilotConfig>) => {
      const existing = getProjectConfig(values, projectKey);
      void commit(
        {
          ...values,
          projectConfigs: {
            ...values.projectConfigs,
            [projectKey]: { ...existing, ...patch },
          },
        },
        "已更新项目配置",
      );
    },
    [commit, values],
  );

  const handleToggleCritic = useCallback(
    (next: boolean) => void commit({ ...values, autoCriticOnTurnEnd: next }),
    [commit, values],
  );
  const handleToggleAutoRework = useCallback(
    (next: boolean) => void commit({ ...values, autoReworkOnCriticFail: next }),
    [commit, values],
  );
  const handleToggleInjectRules = useCallback(
    (next: boolean) => void commit({ ...values, injectRulesOnOpen: next }),
    [commit, values],
  );
  const handleToggleCaptureTurns = useCallback(
    (next: boolean) => void commit({ ...values, autoCaptureTurns: next }),
    [commit, values],
  );

  const modeHint =
    values.autopilotMode === "auto_fix"
      ? "巡检发现高价值问题后，自动开独立分支修好，复核通过后自动合入主分支并推送；执行与交付记录留在「已处理」，不打扰「待拍板」。"
      : "只读巡检找问题并整理修复方案，推到「待拍板」等你拍板；确认后由 AI 自动修复、复核并合入推送。";

  const enabledProjectCount = projects.filter(
    (project) => getProjectConfig(values, project.projectKey).enabled,
  ).length;

  return (
    <ScrollView style={s.flex1} contentContainerStyle={s.centeredPageContent}>
      <View style={s.colGap8}>
        <Text style={s.heroTitle}>自动找活与模型</Text>
        <Text style={s.bodySecondary}>
          开启你想让 AI 盯着的项目并选好模型，它会按节奏自己查问题；随时可总开关暂停或单项目关闭。
        </Text>
      </View>

      <SettingsSection title="总开关与默认模型">
        <SettingsCard>
          <SettingsSwitch
            label="自动定时找活"
            hint={resolveMasterSwitchHint(values, enabledProjectCount)}
            value={values.autopilotEnabled}
            onValueChange={handleToggleMaster}
            disabled={settings.saving}
          />
          <SettingsRow
            label="默认使用的模型"
            hint="用于后台巡检、自动开分支修复与复核；不选则自动使用主机默认模型"
          >
            <ModelSelector
              serverId={serverId}
              value={globalModelValue}
              disabled={settings.saving}
              onChange={handleGlobalModelChange}
            />
          </SettingsRow>
          {values.provider || values.model ? (
            <SettingsAction
              label="恢复主机自动选模型"
              actionLabel="清除指定"
              disabled={settings.saving}
              onPress={handleClearGlobalModel}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>巡检方式与节奏</Text>
        <View style={s.groupedCard}>
          <View style={s.groupedRowGap8}>
            <Text style={s.rowTitle}>发现问题后怎么处理</Text>
            <View style={s.rowWrapTight}>
              <QuietPill
                theme={theme}
                label="先推给我拍板"
                selected={values.autopilotMode === "propose"}
                onPress={handleSelectProposeMode}
              />
              <QuietPill
                theme={theme}
                label="自动开分支修好"
                selected={values.autopilotMode === "auto_fix"}
                onPress={handleSelectAutoFixMode}
              />
            </View>
            <Text style={s.meta}>{modeHint}</Text>
          </View>

          {values.autopilotMode === "auto_fix" ? (
            <View style={s.groupedRowGap8Border}>
              <Text style={s.rowTitle}>每次巡检最多自动开分支修几项</Text>
              <View style={s.rowWrapTight}>
                {AUTO_DISPATCH_LIMITS.map((count) => (
                  <DispatchCapPill
                    key={count}
                    count={count}
                    selected={values.maxAutoDispatchPerRun === count}
                    theme={theme}
                    onSelect={handleSelectDispatchCap}
                  />
                ))}
              </View>
            </View>
          ) : null}

          <View style={s.groupedRowGap8Border}>
            <Text style={s.rowTitle}>自动巡检频率</Text>
            <View style={s.rowWrapTight}>
              {AUTOPILOT_INTERVAL_OPTIONS.map((option) => (
                <IntervalPill
                  key={option.hours}
                  hours={option.hours}
                  label={option.label}
                  selected={values.autoDogfoodIntervalHours === option.hours}
                  theme={theme}
                  onSelect={handleSelectInterval}
                />
              ))}
            </View>
          </View>
        </View>
      </View>

      <View style={s.colGap8}>
        <Text style={s.sectionHeading}>
          按项目开启（{enabledProjectCount}/{projects.length}）
        </Text>
        {projects.length === 0 ? (
          <View style={s.groupedCard}>
            <View style={s.groupedRow}>
              <Text style={s.rowTitle}>还没有识别到项目</Text>
              <Text style={s.bodySecondary}>
                在左侧打开任意项目工作区后，这里会自动列出项目，供你按项目开启自动找活和指定模型。
              </Text>
            </View>
          </View>
        ) : (
          <View style={s.groupedCard}>
            {projects.map((project, index) => {
              const running = activeJobs.some(
                (job) => job.kind === "dogfood" && job.projectKey === project.projectKey,
              );
              return (
                <ProjectAutopilotRow
                  key={project.projectKey}
                  project={project}
                  config={getProjectConfig(values, project.projectKey)}
                  masterEnabled={values.autopilotEnabled}
                  isFirst={index === 0}
                  running={running}
                  saving={settings.saving}
                  dogfoodPending={dogfoodPending}
                  serverId={serverId}
                  theme={theme}
                  compact={compact}
                  onToggleEnabled={handleToggleProject}
                  onSaveProjectConfig={handleSaveProjectConfig}
                  onRunInspect={onRunInspect}
                />
              );
            })}
          </View>
        )}
      </View>

      <SettingsSection title="自动把关与记忆">
        <SettingsCard>
          <SettingsSwitch
            label="修完后自动让另一个 AI 复核打分"
            hint="独立分支修完后自动跑检查并挑刺，会额外消耗模型额度"
            value={values.autoCriticOnTurnEnd}
            onValueChange={handleToggleCritic}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="复核不通过时自动打回返工"
            hint="发现明显问题先自动重改（最多 2 轮），通过或需决策时再推给你"
            value={values.autoReworkOnCriticFail}
            onValueChange={handleToggleAutoRework}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="新对话自动带上我的要求"
            hint="用 Claude、Codex 或其他模型开新对话时自动注入你记住的规则"
            value={values.injectRulesOnOpen}
            onValueChange={handleToggleInjectRules}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="日常聊天改代码也收进待拍板"
            hint="默认关闭，避免普通对话刷屏；开启后日常聊天有代码改动也会整理进待拍板"
            value={values.autoCaptureTurns}
            onValueChange={handleToggleCaptureTurns}
            disabled={settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      {settings.saveError ? (
        <Text accessibilityRole="alert" style={s.dangerText}>
          保存失败：{settings.saveError}
        </Text>
      ) : null}
    </ScrollView>
  );
}

export function AutopilotView({
  settings,
  projects,
  activeJobs,
  serverId,
  theme,
  compact,
  dogfoodPending,
  onRunInspect,
  onNotify,
}: {
  settings: EvolutionSettingsState;
  projects: readonly ProjectSummary[];
  activeJobs: readonly ActiveEvolutionJob[];
  serverId: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  dogfoodPending: boolean;
  onRunInspect(input: {
    projectKey: string;
    projectName: string;
    focus?: string;
    provider?: string;
    model?: string;
  }): void;
  onNotify(message: string): void;
}) {
  const s = useEvolutionStyles(theme, compact);

  if (settings.status === "loading") {
    return (
      <View style={s.centeredState}>
        <Text style={s.bodySecondary}>正在读取配置…</Text>
      </View>
    );
  }

  if (settings.status !== "ready") {
    return (
      <View style={s.centeredState}>
        <Text style={s.dangerText}>{settings.error}</Text>
        <View style={s.rowCenterTight}>
          <ActionButton
            theme={theme}
            compact={compact}
            label="重试"
            variant="secondary"
            onPress={settings.reload}
          />
          {settings.status === "invalid" ? (
            <ActionButton
              theme={theme}
              compact={compact}
              label="恢复默认"
              variant="outline"
              onPress={settings.reset}
            />
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <AutopilotReadyContent
      settings={settings}
      projects={projects}
      activeJobs={activeJobs}
      serverId={serverId}
      theme={theme}
      compact={compact}
      dogfoodPending={dogfoodPending}
      onRunInspect={onRunInspect}
      onNotify={onNotify}
    />
  );
}
