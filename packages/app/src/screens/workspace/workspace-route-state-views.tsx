import { useMemo } from "react";
import { Text, View } from "react-native";
import { AlertCircle, ArrowLeftToLine, RotateCw, Settings } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { LoadingState } from "@/components/ui/loading-state";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { savedHostFailureLabels } from "@/components/saved-host-connection-notice";
import { describeWelcomeHostFailure } from "@/components/welcome-host-failures";
import { HostRefusalEmptyState } from "@/hosts/host-refusal-alert";
import { formatConnectionStatus } from "@/utils/daemons";
import { useNativeSplashHold } from "@/native-splash";
import type {
  WorkspaceLoadingSource,
  WorkspaceRouteState,
} from "@/screens/workspace/workspace-route-state";
import type { Theme } from "@/styles/theme";

const ThemedAlertCircle = withUnistyles(AlertCircle);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const warningIconMapping = (theme: Theme) => ({
  color: theme.colors.statusWarning,
});

interface WorkspaceRouteStateActions {
  onRetryHost: () => void;
  onManageHost: () => void;
  onDismissMissingWorkspace: () => void;
  onRecoverWorkspace: () => void;
  onRetryRecoveryInspection: () => void;
}

export function renderWorkspaceRouteGate(input: {
  serverId: string;
  state: WorkspaceRouteState;
  actions: WorkspaceRouteStateActions;
}): React.ReactNode {
  switch (input.state.kind) {
    case "loading":
      return <WorkspaceLoading waitingFor={input.state.waitingFor} />;
    case "missing":
      return (
        <WorkspaceEmptyState
          titleKey="workspace.route.recovery.unavailableTitle"
          hostName={input.state.hostName}
          onDismiss={input.actions.onDismissMissingWorkspace}
        />
      );
    case "archived":
      return (
        <ArchivedWorkspaceRecovery
          state={input.state}
          onRecover={input.actions.onRecoverWorkspace}
        />
      );
    case "needsHostUpgrade":
      return (
        <WorkspaceEmptyState
          titleKey="workspace.route.needsHostUpgrade"
          hostName={input.state.hostName}
          onDismiss={input.actions.onDismissMissingWorkspace}
        />
      );
    case "unreachable":
      return (
        <WorkspaceUnreachable
          serverId={input.serverId}
          state={input.state}
          onRetry={input.actions.onRetryHost}
          onManageHost={input.actions.onManageHost}
        />
      );
    case "recoveryUnavailable":
      return (
        <WorkspaceEmptyState
          titleKey="workspace.route.recovery.unavailableTitle"
          description={input.state.message}
          onDismiss={input.actions.onDismissMissingWorkspace}
        />
      );
    case "recoveryInspectionFailed":
      return (
        <WorkspaceRecoveryInspectionFailed
          state={input.state}
          onRetry={input.actions.onRetryRecoveryInspection}
          onDismiss={input.actions.onDismissMissingWorkspace}
        />
      );
    case "ready":
    case "reconnecting":
      return null;
  }
}

export function renderWorkspaceReconnectNotice(input: {
  state: WorkspaceRouteState;
  onRetryHost: () => void;
  onManageHost: () => void;
  bottomInset?: number;
}): React.ReactNode {
  // Once a host has hydrated workspaces in this session, mid-session disconnects are owned by
  // non-shifting pane indicators/toasts so active timelines, tab bars, and retry actions stay stable.
  if (input.state.kind !== "reconnecting" || input.state.hasHydratedWorkspaces) {
    return null;
  }
  return (
    <WorkspaceReconnectNotice
      state={input.state}
      onRetry={input.onRetryHost}
      onManageHost={input.onManageHost}
      bottomInset={input.bottomInset}
    />
  );
}

function getWorkspaceHostStateTitle(
  state: Extract<WorkspaceRouteState, { kind: "unreachable" }>,
  t: ReturnType<typeof useTranslation>["t"],
  hasFailure: boolean,
): string {
  if (
    (state.connectionStatus === "connecting" || state.connectionStatus === "idle") &&
    !hasFailure
  ) {
    return t("workspace.route.connecting");
  }
  if (state.connectionStatus === "offline") {
    return t("workspace.route.hostOffline", { hostName: state.hostName });
  }
  return t("workspace.route.cannotReachHost", { hostName: state.hostName });
}

/**
 * The one loading state of a workspace, from the route waiting for its workspace to the content
 * waiting for its tabs. The launch splash stays up while the cache can still deliver; after that
 * the minimal spinner stays centered without text shifting it.
 */
export function WorkspaceLoading({ waitingFor }: { waitingFor: WorkspaceLoadingSource }) {
  const { t } = useTranslation();
  useNativeSplashHold(waitingFor === "cache");
  if (waitingFor === "cache") return <LoadingState testID="workspace-loading" />;
  return (
    <LoadingState
      testID="workspace-loading"
      accessibilityLabel={
        waitingFor === "connection" ? t("workspace.route.connecting") : t("workspace.route.loading")
      }
    />
  );
}

function ArchivedWorkspaceRecovery({
  state,
  onRecover,
}: {
  state: Extract<WorkspaceRouteState, { kind: "archived" }>;
  onRecover: () => void;
}) {
  const { t } = useTranslation();
  const { recovery } = state;
  const isRestoring = recovery.phase === "restoring";
  let actionLabel = t("workspace.route.recovery.unarchiveAction");
  if (recovery.recovery.action === "restore") {
    actionLabel = t("workspace.route.recovery.restoreAction");
  }
  if (recovery.phase === "failed") {
    actionLabel = t("common.actions.retry");
  }
  let description: string;
  if (recovery.recovery.action === "restore" && recovery.recovery.branch) {
    description = t("workspace.route.recovery.restoreDescription", {
      workspaceName: recovery.recovery.workspaceName,
      branch: recovery.recovery.branch,
    });
  } else if (recovery.recovery.action === "restore") {
    description = t("workspace.route.recovery.restoreWithoutBranchDescription", {
      workspaceName: recovery.recovery.workspaceName,
    });
  } else {
    description = t("workspace.route.recovery.unarchiveDescription", {
      workspaceName: recovery.recovery.workspaceName,
    });
  }

  return (
    <View style={styles.emptyState}>
      {isRestoring ? (
        <ThemedLoadingSpinner size="small" uniProps={foregroundMutedColorMapping} />
      ) : null}
      <View style={styles.textStack}>
        <Text style={styles.title}>
          {isRestoring
            ? t("workspace.route.recovery.restoringTitle")
            : t("workspace.route.recovery.archivedTitle")}
        </Text>
        <Text style={styles.description}>{description}</Text>
        {recovery.error ? (
          <Text style={styles.error} testID="workspace-recovery-error">
            {recovery.error}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button
          variant="default"
          leftIcon={isRestoring ? undefined : RotateCw}
          onPress={onRecover}
          disabled={isRestoring}
          testID="workspace-recovery-action"
        >
          {isRestoring ? t("workspace.route.recovery.restoringAction") : actionLabel}
        </Button>
      </View>
    </View>
  );
}

function WorkspaceRecoveryInspectionFailed({
  state,
  onRetry,
  onDismiss,
}: {
  state: Extract<WorkspaceRouteState, { kind: "recoveryInspectionFailed" }>;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.emptyState}>
      <View style={styles.textStack}>
        <Text style={styles.title}>{t("workspace.route.recovery.checkFailedTitle")}</Text>
        <Text style={styles.error}>{state.error}</Text>
      </View>
      <View style={styles.actions}>
        <Button variant="default" leftIcon={RotateCw} onPress={onRetry}>
          {t("common.actions.retry")}
        </Button>
        <Button variant="outline" leftIcon={ArrowLeftToLine} onPress={onDismiss}>
          {t("common.actions.back")}
        </Button>
      </View>
    </View>
  );
}

function WorkspaceReconnectNotice({
  state,
  onRetry,
  onManageHost,
  bottomInset = 0,
}: {
  state: Extract<WorkspaceRouteState, { kind: "reconnecting" }>;
  onRetry: () => void;
  onManageHost: () => void;
  bottomInset?: number;
}) {
  const { t } = useTranslation();
  const labels = useMemo(() => savedHostFailureLabels(t), [t]);
  const explained = describeWelcomeHostFailure({
    reason: state.lastError,
    status: state.connectionStatus,
    labels,
  });
  if (!explained) {
    return null;
  }
  const detail = [state.hostAddress, explained.summary, explained.raw]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  return (
    <View
      style={[styles.reconnectNotice, bottomInset > 0 ? { marginBottom: bottomInset } : null]}
      testID="workspace-reconnect-failure"
    >
      <View style={styles.reconnectCopy}>
        <View style={styles.reconnectTitleRow}>
          <ThemedAlertCircle size={14} uniProps={warningIconMapping} />
          <Text style={styles.reconnectTitle}>
            {t("onboarding.savedHost.failed", { hostName: state.hostName })}
          </Text>
        </View>
        <Text style={styles.reconnectDescription}>{detail}</Text>
      </View>
      <View style={styles.reconnectActions}>
        <Button
          size="sm"
          variant="outline"
          leftIcon={RotateCw}
          onPress={onRetry}
          testID="workspace-reconnect-retry"
        >
          {t("common.actions.retry")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          leftIcon={Settings}
          onPress={onManageHost}
          testID="workspace-reconnect-manage-host"
        >
          {t("workspace.route.manageHost")}
        </Button>
      </View>
    </View>
  );
}

function WorkspaceUnreachable({
  serverId,
  state,
  onRetry,
  onManageHost,
}: {
  serverId: string;
  state: Extract<WorkspaceRouteState, { kind: "unreachable" }>;
  onRetry: () => void;
  onManageHost: () => void;
}) {
  const { t } = useTranslation();

  const labels = useMemo(() => savedHostFailureLabels(t), [t]);
  if (state.helloRejection) {
    return (
      <HostRefusalEmptyState
        serverId={serverId}
        hostName={state.hostName}
        rejection={state.helloRejection}
        onManageHost={onManageHost}
        testID="workspace-unreachable-refusal"
        testIDPrefix="workspace-refusal"
      />
    );
  }

  const explained = describeWelcomeHostFailure({
    reason: state.lastError,
    status: state.connectionStatus,
    labels,
  });
  const hasFailure = explained !== null;
  const canRetry =
    state.connectionStatus === "offline" || state.connectionStatus === "error" || hasFailure;
  const showSpinner =
    (state.connectionStatus === "connecting" || state.connectionStatus === "idle") && !hasFailure;
  const description = [
    state.connectionStatus === "connecting" || state.connectionStatus === "idle"
      ? state.hostName
      : t("workspace.route.hostStatus", {
          status: formatConnectionStatus(state.connectionStatus),
        }),
    state.hostAddress,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
  const errorText = explained
    ? [explained.summary, explained.raw].filter((line): line is string => Boolean(line)).join("\n")
    : state.lastError;

  return (
    <View style={styles.emptyState} testID="workspace-unreachable">
      {showSpinner ? (
        <ThemedLoadingSpinner size="small" uniProps={foregroundMutedColorMapping} />
      ) : null}
      <View style={styles.textStack}>
        <Text style={styles.title}>{getWorkspaceHostStateTitle(state, t, hasFailure)}</Text>
        <Text style={styles.description}>{description}</Text>
        {errorText ? (
          <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
            <TooltipTrigger asChild>
              <Text style={styles.error} numberOfLines={4}>
                {errorText}
              </Text>
            </TooltipTrigger>
            <TooltipContent side="top" align="center" offset={8}>
              <Text style={styles.errorTooltip}>{errorText}</Text>
            </TooltipContent>
          </Tooltip>
        ) : null}
      </View>
      {canRetry ? (
        <View style={styles.actions}>
          <Button
            variant="default"
            leftIcon={RotateCw}
            onPress={onRetry}
            testID="workspace-unreachable-retry"
          >
            {t("common.actions.retry")}
          </Button>
          <Button
            variant="outline"
            leftIcon={Settings}
            onPress={onManageHost}
            testID="workspace-unreachable-manage-host"
          >
            {t("workspace.route.manageHost")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

function WorkspaceEmptyState({
  titleKey,
  hostName,
  description,
  onDismiss,
}: {
  titleKey: "workspace.route.needsHostUpgrade" | "workspace.route.recovery.unavailableTitle";
  hostName?: string;
  description?: string;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();

  return (
    <View style={styles.emptyState}>
      <View style={styles.textStack}>
        <Text style={styles.title}>{t(titleKey)}</Text>
        <Text style={styles.description}>{description ?? hostName}</Text>
      </View>
      <View style={styles.actions}>
        <Button variant="default" leftIcon={ArrowLeftToLine} onPress={onDismiss}>
          {t("common.actions.back")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
  },
  textStack: {
    alignItems: "center",
    gap: theme.spacing[2],
    maxWidth: 520,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    textAlign: "center",
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.4),
    textAlign: "center",
  },
  errorTooltip: {
    color: theme.colors.popoverForeground,
    fontSize: theme.fontSize.base,
    maxWidth: 420,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  reconnectNotice: {
    flexShrink: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    marginHorizontal: theme.spacing[3],
    marginVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  reconnectCopy: {
    flex: 1,
    minWidth: 180,
    gap: theme.spacing[1],
  },
  reconnectTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  reconnectTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  reconnectDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  reconnectActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
}));
