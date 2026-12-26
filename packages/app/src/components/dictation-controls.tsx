import type { ReactNode } from "react";
import { View, type PointerEvent } from "react-native";
import { isWeb } from "@/constants/platform";
import { StyleSheet } from "react-native-unistyles";
import { ArrowUp, RefreshCcw, X } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { TOOLBAR_CONTROL_GAP, toolbarSlot, bySizing } from "@/components/ui/control-geometry";
import type { DictationStatus } from "@/hooks/use-dictation";

interface DictationControlsProps {
  active: boolean;
  children: ReactNode;
  sendButton: ReactNode;
  isProcessing: boolean;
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
  isProcessing,
  status,
  onCancel,
  onAcceptAndSend,
  onRetry,
  onDiscard,
}: DictationControlsProps) {
  const { t } = useTranslation();
  const failed = status.kind === "failed" || status.kind === "empty";
  return (
    <View
      style={styles.controls}
      testID={active ? "dictation-controls" : undefined}
      onPointerDown={active ? keepSelection : undefined}
    >
      {active && (
        <Button
          variant="ghost"
          size="sm"
          leftIcon={X}
          disabled={isProcessing}
          onPress={failed ? onDiscard : onCancel}
          accessibilityLabel={t("message.dictation.cancel")}
          style={styles.iconButton}
        />
      )}
      {failed ? (
        <Button
          variant="ghost"
          size="sm"
          leftIcon={RefreshCcw}
          onPress={onRetry}
          accessibilityLabel={t("message.dictation.retry")}
          testID="dictation-retry"
          style={styles.iconButton}
        />
      ) : (
        children
      )}
      <View style={styles.trailingDisc}>
        {active ? (
          <Button
            variant="default"
            size="sm"
            leftIcon={ArrowUp}
            onPress={onAcceptAndSend}
            disabled={isProcessing || failed}
            accessibilityLabel={t("message.dictation.insertAndSend")}
            testID="dictation-send"
            style={styles.iconButton}
          />
        ) : (
          sendButton
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: { flexDirection: "row", alignItems: "center", gap: TOOLBAR_CONTROL_GAP },
  trailingDisc: { marginLeft: bySizing({ touch: theme.spacing[1.5], pointer: 0 }) },
  iconButton: {
    ...toolbarSlot(),
    minWidth: 0,
    paddingHorizontal: 0,
    borderRadius: theme.borderRadius.full,
  },
}));
