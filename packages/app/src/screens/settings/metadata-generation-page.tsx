import { settingsStyles } from "@/styles/settings";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { X } from "@/components/icons/app-icons";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { FormTextInput } from "@/components/ui/form-field";
import { useHostFeature } from "@/runtime/host-features";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  SettingsCard,
  SettingsDetailRow,
  SettingsRow,
  SettingsSwitch,
  SettingsSection,
} from "@/components/settings";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useSessionStore } from "@/stores/session-store";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { AiArchiveModelConfigCard } from "@/components/ai-archive/model-config-panel";
import { openAuxiliaryModelForm, type AuxiliaryModelFormState } from "./auxiliary-model-form";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const ThemedX = withUnistyles(X, (theme: Theme) => ({ color: theme.colors.foregroundMuted }));
const ThemedSpinner = withUnistyles(LoadingSpinner, (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
}));

function MetadataInstructionsSheet({
  initialInstructions,
  isOffline,
  patchConfig,
  onClose,
}: {
  initialInstructions: string;
  isOffline: boolean;
  patchConfig: (patch: MutableDaemonConfigPatch) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initialInstructions);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.metadataGeneration.instructions"),
      subtitle: (
        <Text style={styles.sheetSubtitle}>
          {t("settings.metadataGeneration.instructionsHint")}
        </Text>
      ),
    }),
    [t],
  );

  const normalizedDraft = draft.trim();
  const canSave = !isOffline && normalizedDraft !== initialInstructions && !isSaving;

  const handleChangeText = useCallback((nextText: string) => {
    setDraft(nextText);
    setError(null);
  }, []);

  const handleClose = useCallback(() => {
    if (isSaving) return;
    onClose();
  }, [isSaving, onClose]);

  const handleSave = useCallback(async () => {
    if (isOffline || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      const updated = await patchConfig({
        metadataGeneration: { instructions: normalizedDraft },
      });
      if (!updated) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  }, [isOffline, isSaving, normalizedDraft, onClose, patchConfig, t]);

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={handleClose}
      testID="metadata-generation-instructions-sheet"
      desktopMaxWidth={560}
    >
      <FormTextInput
        initialValue={initialInstructions}
        onChangeText={handleChangeText}
        placeholder={t("settings.metadataGeneration.instructionsPlaceholder")}
        accessibilityLabel={t("settings.metadataGeneration.instructions")}
        multiline
        numberOfLines={4}
        textAlignVertical="top"
        autoFocus
        editable={!isSaving}
        invalid={error !== null}
        style={styles.instructionsInput}
        testID="metadata-generation-instructions-input"
      />
      {isOffline ? (
        <InlineAlert
          size="sm"
          variant="warning"
          title={t("workspace.terminal.hostDisconnected")}
          testID="metadata-generation-instructions-offline"
        />
      ) : null}
      {error ? (
        <Text
          accessibilityRole="alert"
          style={settingsStyles.rowError}
          testID="metadata-generation-instructions-error"
        >
          {error}
        </Text>
      ) : null}
      <View style={styles.sheetActions}>
        <Button variant="ghost" onPress={handleClose} disabled={isSaving}>
          {t("common.actions.cancel")}
        </Button>
        <Button
          variant="default"
          onPress={handleSave}
          disabled={!canSave}
          loading={isSaving}
          testID="metadata-generation-instructions-save"
        >
          {t("common.actions.save")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

function MetadataInstructionsRow({
  savedInstructions,
  isOffline,
  patchConfig,
}: {
  savedInstructions: string;
  isOffline: boolean;
  patchConfig: (patch: MutableDaemonConfigPatch) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [isEditing, setIsEditing] = useState(false);
  const summary = savedInstructions ? savedInstructions.replace(/\s+/g, " ") : undefined;

  const handleOpen = useCallback(() => setIsEditing(true), []);
  const handleClose = useCallback(() => setIsEditing(false), []);

  return (
    <>
      <SettingsDetailRow
        label={t("settings.metadataGeneration.instructions")}
        hint={t("settings.metadataGeneration.instructionsHint")}
        summary={summary}
        disabled={isOffline}
        onPress={handleOpen}
        testID="metadata-generation-instructions-row"
      />
      {isEditing ? (
        <MetadataInstructionsSheet
          initialInstructions={savedInstructions}
          isOffline={isOffline}
          patchConfig={patchConfig}
          onClose={handleClose}
        />
      ) : null}
    </>
  );
}

interface ModelRowProps {
  selected: AuxiliaryModelFormState["models"][number];
  index: number;
  model: ReturnType<typeof openAuxiliaryModelForm>;
  snapshot: ReturnType<typeof useProvidersSnapshot>;
  providers: ReturnType<typeof buildSelectableProviderSelectorProviders>;
  saving: boolean;
  serverId: string;
}

function AuxiliaryModelRow({
  selected,
  index,
  model,
  snapshot,
  providers,
  saving,
  serverId,
}: ModelRowProps) {
  const { t } = useTranslation();
  const select = useCallback(
    (provider: string, selectedModel: string) => model.selectModel(index, provider, selectedModel),
    [index, model],
  );
  const open = useCallback(
    () => snapshot.refetchIfStale(selected.provider),
    [selected.provider, snapshot],
  );
  const retry = useCallback((provider: string) => snapshot.refresh([provider]), [snapshot]);
  const remove = useCallback(() => model.removeModel(index), [index, model]);
  const label =
    index === 0
      ? t("settings.metadataGeneration.model")
      : t("settings.metadataGeneration.fallbackModel", { number: index + 1 });
  return (
    <SettingsRow label={label}>
      <View style={styles.model}>
        <CombinedModelSelector
          providers={providers}
          selectedProvider={selected.provider}
          selectedModel={selected.model ?? ""}
          onSelect={select}
          isLoading={snapshot.isLoading || snapshot.isFetching}
          onOpen={open}
          onRetryProvider={retry}
          isRetryingProvider={snapshot.isRefreshing}
          disabled={saving}
          serverId={serverId}
          desktopPlacement="bottom-start"
        />
        {index > 0 ? (
          <ToolbarButton
            onPress={remove}
            label={t("settings.metadataGeneration.removeModel")}
            disabled={saving}
          >
            <ThemedX size={ICON_SIZE.sm} />
          </ToolbarButton>
        ) : null}
      </View>
    </SettingsRow>
  );
}

export function MetadataGenerationPage({ serverId }: { serverId: string }) {
  const { config, isLoading, patchConfig } = useDaemonConfig(serverId);
  if (isLoading || !config)
    return (
      <View style={styles.loading}>
        <ThemedSpinner size="large" />
      </View>
    );
  return (
    <AuxiliaryModelSettings
      key={serverId}
      serverId={serverId}
      config={config}
      patchConfig={patchConfig}
    />
  );
}

interface SettingsProps {
  serverId: string;
  config: MutableDaemonConfig;
  patchConfig: ReturnType<typeof useDaemonConfig>["patchConfig"];
}

function AuxiliaryModelSettings({ serverId, config, patchConfig }: SettingsProps) {
  const { t } = useTranslation();
  const snapshot = useProvidersSnapshot(serverId);
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(snapshot.entries),
    [snapshot.entries],
  );
  const [model] = useState(() =>
    openAuxiliaryModelForm({ initial: config.metadataGeneration, patch: patchConfig }),
  );
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const supportsInstructions = useHostFeature(serverId, "metadataGenerationInstructions");
  const predictionsSupported = useSessionStore(
    (store) => store.sessions[serverId]?.serverInfo?.features?.promptPredictions === true,
  );
  const aiArchiveModelConfigSupported = useSessionStore(
    (store) => store.sessions[serverId]?.serverInfo?.features?.aiArchiveModelConfig === true,
  );
  useEffect(
    () => model.applySettings(config.metadataGeneration),
    [config.metadataGeneration, model],
  );
  useEffect(() => () => model.close(), [model]);
  const isOffline = !useHostRuntimeIsConnected(serverId);
  const saving = isOffline || state.save.status === "saving";
  const error = state.save.status === "error" ? state.save.message : undefined;
  return (
    <>
      <SettingsSection
        title={t("settings.metadataGeneration.title")}
        info={t("settings.metadataGeneration.description")}
        testID="metadata-generation-settings"
      >
        <SettingsCard>
          <SettingsRow label={t("settings.metadataGeneration.selection")} error={error}>
            <SegmentedControl
              options={[
                {
                  value: "automatic" as const,
                  label: t("settings.metadataGeneration.automatic"),
                  disabled: saving,
                },
                {
                  value: "preferred" as const,
                  label: t("settings.metadataGeneration.preferred"),
                  disabled: saving,
                },
              ]}
              value={state.mode}
              onValueChange={model.setMode}
              testID="metadata-generation-mode"
            />
          </SettingsRow>
          {state.mode === "preferred"
            ? state.models.map((selected, index) => (
                <AuxiliaryModelRow
                  key={selected.key}
                  selected={selected}
                  index={index}
                  model={model}
                  snapshot={snapshot}
                  providers={providers}
                  saving={saving}
                  serverId={serverId}
                />
              ))
            : null}
          {state.mode === "preferred" && state.models.length < 3 ? (
            <SettingsRow label={t("settings.metadataGeneration.fallbacks")}>
              <Button
                variant="ghost"
                size="sm"
                onPress={model.addModel}
                disabled={saving || state.models.some((entry) => !entry.provider)}
              >
                {t("settings.metadataGeneration.addFallback")}
              </Button>
            </SettingsRow>
          ) : null}
          {supportsInstructions ? (
            <MetadataInstructionsRow
              isOffline={isOffline}
              key={serverId}
              savedInstructions={config.metadataGeneration.instructions ?? ""}
              patchConfig={patchConfig}
            />
          ) : null}
          {predictionsSupported ? (
            <SettingsSwitch
              label={t("settings.metadataGeneration.predictions")}
              hint={t("settings.metadataGeneration.predictionsHint")}
              value={state.promptPredictions}
              onValueChange={model.setPromptPredictions}
              disabled={saving}
              testID="prompt-prediction-settings"
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      {aiArchiveModelConfigSupported ? (
        <SettingsSection
          title={t("aiArchive.modelConfig.title")}
          info={t("aiArchive.modelConfig.description")}
          testID="ai-archive-model-settings-section"
        >
          <AiArchiveModelConfigCard serverId={serverId} />
        </SettingsSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  loading: { alignItems: "center", justifyContent: "center", minHeight: 180 },
  model: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  sheetSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  instructionsInput: {
    minHeight: 112,
  },
  sheetActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
