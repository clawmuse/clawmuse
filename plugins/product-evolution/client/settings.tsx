import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useSettings, type PluginSurfaceProps, type SettingsState } from "@getpaseo/plugin/client";
import {
  ModelSelector,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { preferences, preferencesSchema } from "../shared/contracts.js";

type ReadySettings = Extract<SettingsState<typeof preferences.schema>, { status: "ready" }>;

function SettingsControls({
  settings,
  theme,
  serverId,
}: {
  settings: ReadySettings;
  theme: PluginSurfaceProps["theme"];
  serverId: string;
}) {
  const toast = useToast();
  const [provider, setProvider] = useState(settings.values.provider);
  const [model, setModel] = useState(settings.values.model);
  const [autopilotEnabled, setAutopilotEnabled] = useState(settings.values.autopilotEnabled);
  const [autoCaptureTurns, setAutoCaptureTurns] = useState(settings.values.autoCaptureTurns);
  const [autoCriticOnTurnEnd, setAutoCriticOnTurnEnd] = useState(
    settings.values.autoCriticOnTurnEnd,
  );
  const [autoReworkOnCriticFail, setAutoReworkOnCriticFail] = useState(
    settings.values.autoReworkOnCriticFail,
  );
  const [maxAutoReworkRounds, setMaxAutoReworkRounds] = useState(
    String(settings.values.maxAutoReworkRounds),
  );
  const [injectRulesOnOpen, setInjectRulesOnOpen] = useState(settings.values.injectRulesOnOpen);
  const [maxInjectedRules, setMaxInjectedRules] = useState(
    String(settings.values.maxInjectedRules),
  );
  const [autoDogfoodIntervalHours, setAutoDogfoodIntervalHours] = useState(
    String(settings.values.autoDogfoodIntervalHours),
  );
  const [autoDreamThreshold, setAutoDreamThreshold] = useState(
    String(settings.values.autoDreamThreshold),
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const styles = useMemo(
    () => ({
      stack: { gap: 4 },
      error: { color: theme.colors.statusDanger, fontSize: 12 },
    }),
    [theme],
  );

  const modelValue = useMemo(() => ({ provider, model }), [provider, model]);

  const onModelChange = useCallback((value: { provider: string; model: string }) => {
    setProvider(value.provider);
    setModel(value.model);
  }, []);

  const clearModel = useCallback(() => {
    setProvider("");
    setModel("");
  }, []);

  const save = useCallback(async () => {
    const parsed = preferencesSchema.safeParse({
      ...settings.values,
      provider,
      model,
      autopilotEnabled,
      autoCaptureTurns,
      autoCriticOnTurnEnd,
      autoReworkOnCriticFail,
      maxAutoReworkRounds: Number(maxAutoReworkRounds),
      injectRulesOnOpen,
      maxInjectedRules: Number(maxInjectedRules),
      autoDogfoodIntervalHours: Number(autoDogfoodIntervalHours),
      autoDreamThreshold: Number(autoDreamThreshold),
    });
    if (!parsed.success) {
      setValidationError(parsed.error.issues[0]?.message ?? "参数格式无效，请检查数字范围");
      return;
    }
    setValidationError(null);
    if (await settings.save(parsed.data, settings.revision)) {
      toast.show("已保存设置", { variant: "success" });
    }
  }, [
    provider,
    model,
    autopilotEnabled,
    autoCaptureTurns,
    autoCriticOnTurnEnd,
    autoReworkOnCriticFail,
    maxAutoReworkRounds,
    injectRulesOnOpen,
    maxInjectedRules,
    autoDogfoodIntervalHours,
    autoDreamThreshold,
    settings,
    toast,
  ]);

  return (
    <View style={styles.stack}>
      <SettingsSection title="巡检与复核模型">
        <SettingsCard>
          <SettingsRow
            label="默认使用的模型（可选）"
            hint="不选会自动使用主机上可用的默认模型，用于后台巡检找问题与先替你复核改动"
          >
            <ModelSelector
              serverId={serverId}
              value={modelValue}
              disabled={settings.saving}
              onChange={onModelChange}
            />
          </SettingsRow>
          {provider || model ? (
            <SettingsAction
              label="改回自动选择模型"
              actionLabel="清除"
              disabled={settings.saving}
              onPress={clearModel}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="自动找活与把关">
        <SettingsCard>
          <SettingsSwitch
            label="开启自动定时找活"
            hint="也可直接在左侧「AI 助理 → 自动找活」页面按项目单独开关和选模型"
            value={autopilotEnabled}
            onValueChange={setAutopilotEnabled}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="日常聊天改代码也自动收进待拍板"
            hint="默认关闭，避免普通聊天刷屏；开启后日常对话改动文件也会整理成待验收条目"
            value={autoCaptureTurns}
            onValueChange={setAutoCaptureTurns}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="改完后自动让另一个 AI 先复核"
            hint="开启后会在后台自动打分挑刺，会消耗对应模型额度"
            value={autoCriticOnTurnEnd}
            onValueChange={setAutoCriticOnTurnEnd}
            disabled={settings.saving}
          />
          <SettingsSwitch
            label="复核发现明显问题时自动打回重做"
            hint="自动让原会话先修完明显毛病，需要做决定时再推给你"
            value={autoReworkOnCriticFail}
            onValueChange={setAutoReworkOnCriticFail}
            disabled={settings.saving}
          />
          <SettingsInput
            label="最多自动返工几轮（1–5）"
            initialValue={maxAutoReworkRounds}
            onChangeText={setMaxAutoReworkRounds}
            disabled={settings.saving}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="跨模型记忆与定期巡检">
        <SettingsCard>
          <SettingsSwitch
            label="新对话自动带上我的要求"
            hint="开启后用 Claude、Codex 或其他模型开新会话时，自动注入对应项目和全局要求"
            value={injectRulesOnOpen}
            onValueChange={setInjectRulesOnOpen}
            disabled={settings.saving}
          />
          <SettingsInput
            label="每次最多带入几条要求（1–50）"
            initialValue={maxInjectedRules}
            onChangeText={setMaxInjectedRules}
            disabled={settings.saving}
          />
          <SettingsInput
            label="每隔几小时自动巡检一次（0 = 仅手动）"
            initialValue={autoDogfoodIntervalHours}
            onChangeText={setAutoDogfoodIntervalHours}
            disabled={settings.saving}
          />
          <SettingsInput
            label="累积几次反馈后自动整理经验库（0 = 仅手动）"
            initialValue={autoDreamThreshold}
            onChangeText={setAutoDreamThreshold}
            disabled={settings.saving}
          />
          <SettingsAction
            label="保存以上改动"
            actionLabel={settings.saving ? "保存中…" : "保存"}
            disabled={settings.saving}
            onPress={save}
          />
        </SettingsCard>
      </SettingsSection>

      {validationError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {validationError}
        </Text>
      ) : null}
      {settings.saveError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {settings.saveError}
        </Text>
      ) : null}
    </View>
  );
}

export function EvolutionSettings({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
  const textStyle = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  const errorStyle = useMemo(() => ({ color: theme.colors.statusDanger }), [theme]);

  if (settings.status === "loading") return <Text style={textStyle}>正在加载设置…</Text>;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="AI 产品助理">
        <Text accessibilityRole="alert" style={errorStyle}>
          {settings.error}
        </Text>
        <SettingsAction label="重新加载" actionLabel="重试" onPress={settings.reload} />
        {settings.status === "invalid" ? (
          <SettingsAction label="恢复默认设置" actionLabel="重置" onPress={settings.reset} />
        ) : null}
      </SettingsSection>
    );
  }
  return (
    <SettingsControls
      key={settings.revision}
      settings={settings}
      theme={theme}
      serverId={host.id}
    />
  );
}
