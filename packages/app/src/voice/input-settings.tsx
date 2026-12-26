import { useCallback, useMemo } from "react";
import { Platform, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { StyleSheet } from "react-native-unistyles";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { Field } from "@/components/ui/form-field";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { useAppSettings } from "@/hooks/use-settings";
import { useVoiceOptional } from "@/contexts/voice-context";
import { settingsStyles } from "@/styles/settings";
import type { AppLanguage } from "@/i18n/locales";
import { APPLE_SPEECH_PRESETS } from "./apple-speech-locale";
import { isAppleInputAvailable } from "./apple-input";

export function VoiceInputSettings() {
  if (Platform.OS !== "ios") return null;
  return <AppleVoiceInputSettings />;
}

function AppleVoiceInputSettings() {
  const { t } = useTranslation();
  const { settings, updateSettings, isLoading } = useAppSettings();
  const voice = useVoiceOptional();
  const available = useFetchQuery({
    queryKey: ["apple-speech-available"],
    queryFn: isAppleInputAvailable,
    dataShape: "value",
    staleTimeMs: 60000,
  });
  const save = useMutation({ mutationFn: updateSettings });
  const { mutate } = save;
  const source = settings.voiceInputSource;
  const disabled =
    isLoading || save.isPending || Boolean(voice?.isVoiceMode || voice?.isVoiceSwitching);
  const hostLabel = t("speechSettings.hostRecognition");
  const selectServer = useCallback(() => mutate({ voiceInputSource: "server" }), [mutate]);
  const selectApple = useCallback(() => mutate({ voiceInputSource: "apple" }), [mutate]);
  const changeLocale = useCallback(
    (appleSpeechLocale: string) => {
      mutate({ appleSpeechLocale });
    },
    [mutate],
  );
  return (
    <SettingsSection title={t("speechSettings.realtimeInput")} testID="voice-input-settings">
      <SettingsCard>
        <View style={styles.fields}>
          <Field label={t("speechSettings.provider")}>
            <DropdownMenu>
              <DropdownTrigger
                disabled={disabled}
                accessibilityLabel={t("speechSettings.realtimeInput")}
                testID="voice-input-source"
              >
                {source === "apple" ? t("speechSettings.appleLocal") : hostLabel}
              </DropdownTrigger>
              <DropdownMenuContent side="bottom" align="start" width={280}>
                <DropdownMenuItem selected={source === "server"} onSelect={selectServer}>
                  {hostLabel}
                </DropdownMenuItem>
                <DropdownMenuItem
                  selected={source === "apple"}
                  onSelect={selectApple}
                  disabled={!available.data}
                >
                  {t("speechSettings.appleLocal")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </Field>
          <Text style={settingsStyles.rowHint}>{t("speechSettings.appleHint")}</Text>
          {available.data === false ? (
            <Text style={settingsStyles.rowHint}>{t("speechSettings.appleUnavailable")}</Text>
          ) : null}
          {source === "apple" ? (
            <AppleSpeechLanguageField
              language={settings.language}
              value={settings.appleSpeechLocale}
              disabled={disabled}
              onChange={changeLocale}
            />
          ) : null}
          {save.error || available.error ? (
            <Text style={settingsStyles.rowError}>{String(save.error ?? available.error)}</Text>
          ) : null}
          {save.isSuccess ? (
            <Text style={settingsStyles.rowHint}>{t("speechSettings.deviceSaved")}</Text>
          ) : null}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

export function AppleSpeechLanguageField({
  language,
  value,
  disabled,
  onChange,
}: {
  language: AppLanguage;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const automatic =
    language === "system"
      ? t("speechSettings.appleFollowDevice")
      : t("speechSettings.appleFollowApp", { language: APPLE_SPEECH_PRESETS[language].label });
  const selected = value.trim();
  const options = useMemo(() => {
    const presets = [{ value: "", label: automatic }, ...Object.values(APPLE_SPEECH_PRESETS)];
    // Preserve language tags saved before the picker was introduced.
    if (!presets.some((preset) => preset.value === selected)) {
      presets.splice(1, 0, { value: selected, label: selected });
    }
    return presets.map((preset) => ({
      value: preset.value,
      label: preset.label,
      onSelect: () => onChange(preset.value),
    }));
  }, [automatic, selected, onChange]);
  const label = options.find((option) => option.value === selected)?.label ?? selected;
  const accessibilityValue = useMemo(() => ({ text: label }), [label]);
  return (
    <Field label={t("speechSettings.language")}>
      <DropdownMenu compactMode="sheet">
        <DropdownTrigger
          disabled={disabled}
          accessibilityLabel={t("speechSettings.language")}
          accessibilityValue={accessibilityValue}
          testID="apple-speech-locale"
        >
          {label}
        </DropdownTrigger>
        <DropdownMenuContent
          side="bottom"
          align="start"
          width={320}
          sheetTitle={t("speechSettings.language")}
        >
          {options.map((option) => (
            <DropdownMenuItem
              key={option.value}
              selected={option.value === selected}
              onSelect={option.onSelect}
            >
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { padding: theme.spacing[4], gap: theme.spacing[4] },
}));
