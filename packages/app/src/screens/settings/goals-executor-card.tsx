import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { splitGoalAgent } from "@/clawmuse-status/goals/target";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { X } from "@/components/icons/app-icons";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  SelectField,
  SelectFieldTrigger,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  GOALS_MAX_CONCURRENT_RUNS,
  GOALS_MIN_CONCURRENT_RUNS,
  openGoalsExecutorForm,
} from "./goals-executor-form";

const ThemedX = withUnistyles(X, (theme: Theme) => ({ color: theme.colors.foregroundMuted }));
const ThemedSpinner = withUnistyles(LoadingSpinner, (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
}));

const CONCURRENT_COUNTS = Array.from(
  { length: GOALS_MAX_CONCURRENT_RUNS - GOALS_MIN_CONCURRENT_RUNS + 1 },
  (_, index) => GOALS_MIN_CONCURRENT_RUNS + index,
);

interface TargetModelRowProps {
  label: string;
  hint: string;
  target: string | null;
  placeholder?: string;
  providers: ReturnType<typeof buildSelectableProviderSelectorProviders>;
  snapshot: ReturnType<typeof useProvidersSnapshot>;
  disabled: boolean;
  serverId: string;
  testID: string;
  onSelect: (provider: AgentProvider, model: string) => void;
  onClear?: () => void;
  clearLabel?: string;
}

function TargetModelRow({
  label,
  hint,
  target,
  placeholder,
  providers,
  snapshot,
  disabled,
  serverId,
  testID,
  onSelect,
  onClear,
  clearLabel,
}: TargetModelRowProps) {
  const { provider: selectedProvider, model: selectedModel } = splitGoalAgent(target);
  const handleOpen = useCallback(
    () => snapshot.refetchIfStale(selectedProvider || null),
    [selectedProvider, snapshot],
  );
  const handleRetry = useCallback(
    (provider: AgentProvider) => void snapshot.refresh([provider]),
    [snapshot],
  );

  const renderPlaceholderTrigger = useCallback(
    ({
      selectedModelLabel,
      disabled: triggerDisabled,
      isOpen,
      hovered,
      pressed,
    }: {
      selectedModelLabel: string;
      onPress: () => void;
      disabled: boolean;
      isOpen: boolean;
      hovered: boolean;
      pressed: boolean;
    }) => {
      const displayLabel = target ? selectedModelLabel || target : (placeholder ?? "");
      return (
        <SelectFieldTrigger
          label={displayLabel}
          isPlaceholder={!target}
          placeholder={placeholder ?? ""}
          disabled={triggerDisabled}
          active={hovered || pressed || isOpen}
          testID={`${testID}-trigger`}
        />
      );
    },
    [placeholder, target, testID],
  );

  return (
    <SettingsRow label={label} hint={hint} testID={testID}>
      <View style={styles.modelControl}>
        <CombinedModelSelector
          providers={providers}
          selectedProvider={selectedProvider}
          selectedModel={selectedModel}
          onSelect={onSelect}
          isLoading={snapshot.isLoading || snapshot.isFetching}
          onOpen={handleOpen}
          onRetryProvider={handleRetry}
          isRetryingProvider={snapshot.isRefreshing}
          disabled={disabled}
          serverId={serverId}
          desktopPlacement="bottom-start"
          renderTrigger={placeholder ? renderPlaceholderTrigger : undefined}
        />
        {onClear && target ? (
          <ToolbarButton
            onPress={onClear}
            label={clearLabel ?? label}
            disabled={disabled}
            testID={`${testID}-clear`}
          >
            <ThemedX size={ICON_SIZE.sm} />
          </ToolbarButton>
        ) : null}
      </View>
    </SettingsRow>
  );
}

interface GoalsExecutorCardContentProps {
  serverId: string;
  config: MutableDaemonConfig;
  patchConfig: ReturnType<typeof useDaemonConfig>["patchConfig"];
}

function GoalsExecutorCardContent({
  serverId,
  config,
  patchConfig,
}: GoalsExecutorCardContentProps) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const snapshot = useProvidersSnapshot(serverId);
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(snapshot.entries),
    [snapshot.entries],
  );
  const [form] = useState(() =>
    openGoalsExecutorForm({
      initial: config.goals,
      patch: patchConfig,
      disconnectedMessage: t("goalsSettings.hostDisconnected"),
    }),
  );
  const state = useSyncExternalStore(form.subscribe, form.getState, form.getState);

  useEffect(() => form.applySettings(config.goals), [config.goals, form]);
  useEffect(() => () => form.close(), [form]);

  const isSaving = state.save.status === "saving";
  const controlsDisabled = !isConnected || isSaving;
  const error = state.save.status === "error" ? state.save.message : undefined;

  const isolationOptions = useMemo(
    () => [
      {
        value: "worktree" as const,
        label: t("goalsSettings.isolationWorktree"),
        disabled: controlsDisabled,
      },
      {
        value: "local" as const,
        label: t("goalsSettings.isolationLocal"),
        disabled: controlsDisabled,
      },
    ],
    [controlsDisabled, t],
  );

  const concurrentOptions = useMemo<SelectFieldOption<number>[]>(
    () =>
      CONCURRENT_COUNTS.map((count) => ({
        id: String(count),
        value: count,
        label: t("goalsSettings.maxConcurrentOption", { count }),
        testID: `host-page-goals-concurrent-option-${count}`,
      })),
    [t],
  );

  const selectedConcurrentDisplay = useMemo<SelectFieldDisplay>(
    () => ({
      label: t("goalsSettings.maxConcurrentOption", { count: state.maxConcurrentRuns }),
    }),
    [state.maxConcurrentRuns, t],
  );

  const handleToggleEnabled = useCallback((next: boolean) => form.setEnabled(next), [form]);
  const handleSelectPlanner = useCallback(
    (provider: AgentProvider, model: string) => form.setPlanner(provider, model),
    [form],
  );
  const handleSelectExecutor = useCallback(
    (provider: AgentProvider, model: string) => form.setExecutor(provider, model),
    [form],
  );
  const handleSelectVerifier = useCallback(
    (provider: AgentProvider, model: string) => form.setVerifierAgent(provider, model),
    [form],
  );
  const handleClearVerifier = useCallback(() => form.clearVerifierAgent(), [form]);
  const handleSelectIsolation = useCallback(
    (next: "local" | "worktree") => form.setIsolation(next),
    [form],
  );
  const handleSelectConcurrent = useCallback(
    (next: number) => form.setMaxConcurrentRuns(next),
    [form],
  );

  return (
    <SettingsSection
      title={t("goalsSettings.sectionTitle")}
      info={t("goalsSettings.sectionInfo")}
      testID="host-page-goals-section"
    >
      <SettingsCard testID="host-page-goals-card">
        <SettingsRow
          label={t("goalsSettings.enabledLabel")}
          hint={t("goalsSettings.enabledHint")}
          error={error}
          errorTestID="host-page-goals-error"
          testID="host-page-goals-enabled-row"
        >
          <View style={styles.switchTrailing}>
            {isSaving ? <ThemedSpinner size={14} /> : null}
            <Switch
              value={state.enabled}
              onValueChange={handleToggleEnabled}
              disabled={controlsDisabled}
              accessibilityLabel={t("goalsSettings.enabledLabel")}
              testID="host-page-goals-enabled-switch"
            />
          </View>
        </SettingsRow>

        <TargetModelRow
          label={t("goalsSettings.plannerLabel")}
          hint={t("goalsSettings.plannerHint")}
          target={state.planner}
          providers={providers}
          snapshot={snapshot}
          disabled={controlsDisabled}
          serverId={serverId}
          testID="host-page-goals-planner-row"
          onSelect={handleSelectPlanner}
        />

        <TargetModelRow
          label={t("goalsSettings.executorLabel")}
          hint={t("goalsSettings.executorHint")}
          target={state.executor}
          providers={providers}
          snapshot={snapshot}
          disabled={controlsDisabled}
          serverId={serverId}
          testID="host-page-goals-executor-row"
          onSelect={handleSelectExecutor}
        />

        <TargetModelRow
          label={t("goalsSettings.verifierLabel")}
          hint={t("goalsSettings.verifierHint")}
          target={state.verifierAgent}
          placeholder={t("goalsSettings.verifierUnset")}
          providers={providers}
          snapshot={snapshot}
          disabled={controlsDisabled}
          serverId={serverId}
          testID="host-page-goals-verifier-row"
          onSelect={handleSelectVerifier}
          onClear={handleClearVerifier}
          clearLabel={t("goalsSettings.clearVerifier")}
        />

        <SettingsRow
          label={t("goalsSettings.isolationLabel")}
          hint={t("goalsSettings.isolationHint")}
          testID="host-page-goals-isolation-row"
        >
          <SegmentedControl
            size="sm"
            options={isolationOptions}
            value={state.isolation}
            onValueChange={handleSelectIsolation}
            testID="host-page-goals-isolation"
          />
        </SettingsRow>

        <SettingsRow
          label={t("goalsSettings.maxConcurrentLabel")}
          hint={t("goalsSettings.maxConcurrentHint")}
          testID="host-page-goals-concurrent-row"
        >
          <View style={styles.concurrentSelect}>
            <SelectField
              field={false}
              searchable={false}
              size="sm"
              label={t("goalsSettings.maxConcurrentLabel")}
              value={state.maxConcurrentRuns}
              selectedDisplay={selectedConcurrentDisplay}
              options={concurrentOptions}
              onChange={handleSelectConcurrent}
              placeholder={selectedConcurrentDisplay.label}
              emptyText={t("goalsSettings.maxConcurrentEmpty")}
              disabled={controlsDisabled}
              triggerTestID="host-page-goals-concurrent-trigger"
            />
          </View>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

// COMPAT(goalsConfig): added in v1.6.5, remove gate after 2027-06-30.
export function HostGoalsExecutorSection({ serverId }: { serverId: string }) {
  const supportsGoalsConfig = useHostFeature(serverId, "goalsConfig");
  const { config, patchConfig } = useDaemonConfig(serverId);

  if (!supportsGoalsConfig || !config) {
    return null;
  }

  return (
    <GoalsExecutorCardContent
      key={serverId}
      serverId={serverId}
      config={config}
      patchConfig={patchConfig}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  switchTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  modelControl: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  concurrentSelect: {
    minWidth: 120,
  },
}));
