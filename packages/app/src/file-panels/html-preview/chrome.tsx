import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowLeft, RotateCw, X } from "@/components/icons/app-icons";
import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import type { PreviewIssue, PreviewSubpage } from "./use-preview-document";

const ThemedArrowLeft = withUnistyles(ArrowLeft);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedAlertTriangle = withUnistyles(AlertTriangle);
const ThemedClose = withUnistyles(X);

const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const warningIcon = (theme: Theme) => ({ color: theme.colors.statusWarning });

function summarizeIssue(issue: PreviewIssue): string {
  if (issue.kind === "resource" && issue.source) {
    try {
      const parsed = new URL(issue.source);
      return parsed.host;
    } catch {
      return issue.source;
    }
  }
  return issue.message;
}

export function HtmlPreviewChrome({
  activeSubpage,
  canGoBack,
  issues,
  onGoBack,
  onResetToRoot,
  onReload,
  onDismissIssues,
}: {
  activeSubpage: PreviewSubpage | null;
  canGoBack: boolean;
  issues: readonly PreviewIssue[];
  onGoBack: () => void;
  onResetToRoot: () => void;
  onReload: () => void;
  onDismissIssues: () => void;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const hasNavBar = canGoBack && activeSubpage !== null;
  const hasIssues = issues.length > 0;
  if (!hasNavBar && !hasIssues) return null;

  const firstIssue = issues[0];
  const issueDetail = firstIssue ? summarizeIssue(firstIssue) : "";

  return (
    <View style={styles.root}>
      {hasNavBar ? (
        <View style={styles.navBar} testID="html-preview-subpage-bar">
          <ToolbarButton
            label={t("common.actions.back")}
            compact={isCompact}
            hitSlop={8}
            testID="html-preview-back"
            onPress={onGoBack}
          >
            <ThemedArrowLeft size={14} uniProps={mutedIcon} />
          </ToolbarButton>
          <Text style={styles.pathText} numberOfLines={1} ellipsizeMode="middle">
            {activeSubpage.displayPath}
          </Text>
          <Button
            variant="ghost"
            size="sm"
            onPress={onResetToRoot}
            testID="html-preview-reset-root"
          >
            {t("panels.file.htmlPreview.returnToFile")}
          </Button>
        </View>
      ) : null}
      {hasIssues && firstIssue ? (
        <View style={styles.issueBar} testID="html-preview-issue-banner" accessibilityRole="alert">
          <ThemedAlertTriangle size={14} uniProps={warningIcon} />
          <Text style={styles.issueText} numberOfLines={2}>
            {firstIssue.kind === "resource"
              ? t("panels.file.htmlPreview.resourceLoadFailed", { source: issueDetail })
              : issueDetail}
          </Text>
          <ToolbarButton
            label={t("common.actions.retry")}
            compact={isCompact}
            hitSlop={8}
            testID="html-preview-reload"
            onPress={onReload}
          >
            <ThemedRotateCw size={14} uniProps={mutedIcon} />
          </ToolbarButton>
          <ToolbarButton
            label={t("common.actions.close")}
            compact={isCompact}
            hitSlop={8}
            testID="html-preview-dismiss-issue"
            onPress={onDismissIssues}
          >
            <ThemedClose size={14} uniProps={mutedIcon} />
          </ToolbarButton>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flexShrink: 0,
  },
  navBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  issueBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  pathText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
  },
  issueText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
