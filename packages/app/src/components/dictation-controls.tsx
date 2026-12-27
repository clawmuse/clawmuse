import type { ReactNode } from "react";
import { Text, View, type PointerEvent } from "react-native";
import { isWeb } from "@/constants/platform";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ArrowUp, RefreshCcw, X } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { TOOLBAR_CONTROL_GAP, toolbarSlot, bySizing } from "@/components/ui/control-geometry";
import { awaitsDictationDecision, type DictationStatus } from "@/hooks/use-dictation";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { Theme } from "@/styles/theme";

const ThemedSpinner = withUnistyles(LoadingSpinner);
const spinnerColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

interface DictationControlsProps {
  active: boolean;
  children: ReactNode;
  sendButton: ReactNode;
  duration: number;
  status: DictationStatus;
  onCancel: () => void;
  onAcceptAndSend: () => void;
  onRetry: () => void;
  onDiscard: () => void;
}

function keepSelection(event: PointerEvent) {
  if (isWeb) event.preventDefault();
}

export function DictationControls({
  active,
  children,
  sendButton,
  duration,
  status,
  onCancel,
  onAcceptAndSend,
  onRetry,
  onDiscard,
}: DictationControlsProps) {
  const { t } = useTranslation();
  const failed = awaitsDictationDecision(status);
  const isProcessing = status.kind === "uploading";
  let trailing = sendButton;
  if (isProcessing) {
    trailing = (
      <View style={styles.spinner}>
        <ThemedSpinner uniProps={spinnerColor} size="small" />
      </View>
    );
  } else if (failed) {
    trailing = (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={RefreshCcw}
        onPress={onRetry}
        accessibilityLabel={t("message.dictation.retry")}
        testID="dictation-retry"
        style={styles.iconButton}
      />
    );
  } else if (active) {
    trailing = (
      <Button
        variant="default"
        size="sm"
        leftIcon={ArrowUp}
        onPress={onAcceptAndSend}
        accessibilityLabel={t("message.dictation.insertAndSend")}
        testID="dictation-send"
        style={styles.iconButton}
      />
    );
  }
  return (
    <View
      style={styles.controls}
      testID={active ? "dictation-controls" : undefined}
      onPointerDown={active ? keepSelection : undefined}
    >
      {active && <Text style={styles.timer}>{formatDuration(duration)}</Text>}
      {active && (
        <Button
          variant="ghost"
          size="sm"
          leftIcon={X}
          onPress={failed ? onDiscard : onCancel}
          accessibilityLabel={t(failed ? "message.dictation.discard" : "message.dictation.cancel")}
          style={styles.iconButton}
        />
      )}
      {failed || isProcessing ? <View style={styles.iconButton} /> : children}
      <View style={styles.trailingDisc}>{trailing}</View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: { flexDirection: "row", alignItems: "center", gap: TOOLBAR_CONTROL_GAP },
  trailingDisc: { marginLeft: bySizing({ touch: theme.spacing[1.5], pointer: 0 }) },
  timer: {
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
    color: theme.colors.foregroundMuted,
  },
  spinner: { ...toolbarSlot(), alignItems: "center", justifyContent: "center" },
  iconButton: {
    ...toolbarSlot(),
    minWidth: 0,
    paddingHorizontal: 0,
    borderRadius: theme.borderRadius.full,
  },
}));
