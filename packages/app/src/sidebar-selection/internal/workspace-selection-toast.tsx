import X from "lucide-react-native/icons/x";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { CONTROL_HEIGHTS } from "@/components/ui/control-geometry";
import { DensityIcon } from "@/components/ui/density-icon";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import type { ShortcutKey } from "@/utils/format-shortcut";

const EXIT_SHORTCUT_CHORD: ShortcutKey[][] = [["Esc"]];

export function WorkspaceSelectionToast({
  selectedCount,
  isArchiving,
  onArchive,
  onExit,
}: {
  selectedCount: number;
  isArchiving: boolean;
  onArchive: () => void;
  onExit: () => void;
}) {
  const { t } = useTranslation();
  const exitLabel = t("sidebar.workspace.selection.exit");

  return (
    <View style={styles.row}>
      <Text style={styles.message} numberOfLines={1} testID="workspace-selection-count">
        {t("sidebar.workspace.selection.count", { count: selectedCount })}
      </Text>
      <View style={styles.actions}>
        <Button
          size="sm"
          onPress={onArchive}
          disabled={selectedCount === 0}
          loading={isArchiving}
          style={styles.archiveButton}
          testID="workspace-selection-archive"
        >
          {t("sidebar.workspace.actions.archive")}
        </Button>
        <ToolbarButton
          round
          tooltipSide="top"
          label={exitLabel}
          shortcut={EXIT_SHORTCUT_CHORD}
          onPress={onExit}
          disabled={isArchiving}
          style={styles.exitButton}
          testID="workspace-selection-exit"
        >
          <DensityIcon icon={X} size="sm" color="foregroundMuted" />
        </ToolbarButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: "100%",
    gap: theme.spacing[2],
  },
  message: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  archiveButton: {
    flexShrink: 1,
    minWidth: 0,
    paddingHorizontal: theme.spacing[2],
  },
  // Matches the Archive button's sm pill height so the circular hover fill sits concentrically
  // in the action toast's trailing corner.
  exitButton: {
    flexShrink: 0,
    width: CONTROL_HEIGHTS.sm,
    height: CONTROL_HEIGHTS.sm,
  },
}));
