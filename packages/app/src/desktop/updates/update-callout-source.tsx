import { Gift } from "@/components/icons/app-icons";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  type SidebarCalloutAction,
  SidebarCalloutDescriptionText,
} from "@/components/sidebar-callout";
import { useSidebarCallouts } from "@/contexts/sidebar-callout-context";
import { useDesktopSettings } from "@/desktop/settings/desktop-settings";
import {
  DESKTOP_IDLE_POLL_INTERVAL_MS,
  getDesktopSystemIdleTimeMs,
  hasActiveBusyAgents,
  resolveDesktopUpdateCheckIntervalMs,
  shouldAutoRestartForDesktopUpdate,
} from "@/desktop/updates/idle-auto-restart";
import {
  resolveRendererOtaCheckIntervalMs,
  shouldAutoApplyRendererOta,
} from "@/desktop/updates/renderer-ota";
import {
  resolveUpdateCalloutDescriptor,
  type UpdateCalloutActionDescriptor,
  type UpdateCalloutBody,
} from "@/desktop/updates/resolve-update-callout";
import { useDesktopAppUpdater } from "@/desktop/updates/use-desktop-app-updater";
import { useDesktopRendererOta } from "@/desktop/updates/use-desktop-renderer-ota";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useSessionStore } from "@/stores/session-store";

function renderBody(body: UpdateCalloutBody, t: ReturnType<typeof useTranslation>["t"]): ReactNode {
  if (body.kind === "downloading") {
    return (
      <UpdateDownloadingDescription
        versionLabel={body.versionLabel ?? undefined}
        percent={body.percent}
        t={t}
      />
    );
  }
  if (body.kind === "installing") return t("desktop.updates.callout.installingDescription");
  if (body.kind === "error") return body.message;
  return (
    <UpdateAvailableDescription
      versionLabel={body.versionLabel ?? undefined}
      readyToInstall={body.readyToInstall !== false}
      t={t}
    />
  );
}

function materializeActions(
  actions: readonly UpdateCalloutActionDescriptor[],
  handlers: { install: () => void; retry: () => void },
): SidebarCalloutAction[] {
  return actions.map((action) => ({
    label: action.label,
    onPress: handlers[action.role],
    variant: action.variant,
    disabled: action.disabled,
  }));
}

function useDesktopIdleAutoRestartEffect(input: {
  isDesktopApp: boolean;
  updateMode: "automatic" | "notify" | "off";
  autoRestartWhenIdle: boolean;
  isInstalling: boolean;
  status: string;
  readyToInstall: boolean;
  latestVersion: string | null;
  onInstall: () => void;
}): void {
  const attemptedVersionRef = useRef<string | null>(null);
  const {
    isDesktopApp,
    updateMode,
    autoRestartWhenIdle,
    isInstalling,
    status,
    readyToInstall,
    latestVersion,
    onInstall,
  } = input;

  useEffect(() => {
    if (!isDesktopApp || updateMode !== "automatic" || !autoRestartWhenIdle) return undefined;
    if (status !== "available" || !readyToInstall || !latestVersion || isInstalling) {
      return undefined;
    }

    let cancelled = false;
    const probe = async () => {
      const systemIdleMs = await getDesktopSystemIdleTimeMs();
      if (cancelled) return;
      const busy = hasActiveBusyAgents(useSessionStore.getState().sessions);
      if (
        shouldAutoRestartForDesktopUpdate({
          isDesktopApp,
          updateMode,
          autoRestartWhenIdle,
          isInstalling,
          status,
          readyToInstall,
          latestVersion,
          lastAttemptedVersion: attemptedVersionRef.current,
          hasBusyAgents: busy,
          systemIdleMs,
        })
      ) {
        attemptedVersionRef.current = latestVersion;
        onInstall();
      }
    };

    void probe();
    const intervalId = setInterval(() => {
      void probe();
    }, DESKTOP_IDLE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [
    autoRestartWhenIdle,
    isDesktopApp,
    isInstalling,
    latestVersion,
    onInstall,
    readyToInstall,
    status,
    updateMode,
  ]);
}

function useDesktopRendererOtaOrchestration(): void {
  const { t } = useTranslation();
  const callouts = useSidebarCallouts();
  const { theme } = useUnistyles();
  const { settings: desktopSettings, isLoading: isLoadingSettings } = useDesktopSettings();
  const { isDesktopApp, status, isApplying, checkForUpdate, applyUpdate } = useDesktopRendererOta();
  const attemptedOtaIdRef = useRef<string | null>(null);

  const releaseChannel = desktopSettings.releaseChannel;
  const updateMode = desktopSettings.updates.mode;
  const rendererOtaEnabled = desktopSettings.updates.rendererOtaEnabled;
  const rendererOtaAutoApply = desktopSettings.updates.rendererOtaAutoApply;

  const applyPending = useStableEvent(() => {
    void applyUpdate();
  });

  useEffect(() => {
    if (!isDesktopApp || isLoadingSettings || updateMode === "off" || !rendererOtaEnabled) {
      return undefined;
    }
    if (!status.supported) return undefined;

    void checkForUpdate({ intent: "automatic" });
    const intervalMs = resolveRendererOtaCheckIntervalMs(releaseChannel);
    const intervalId = setInterval(() => {
      void checkForUpdate({ intent: "automatic" });
    }, intervalMs);

    return () => {
      clearInterval(intervalId);
    };
  }, [
    checkForUpdate,
    isDesktopApp,
    isLoadingSettings,
    releaseChannel,
    rendererOtaEnabled,
    status.supported,
    updateMode,
  ]);

  useEffect(() => {
    if (!isDesktopApp || !status.supported || !status.pendingId) return undefined;
    if (updateMode === "off" || !rendererOtaEnabled || !rendererOtaAutoApply || isApplying) {
      return undefined;
    }

    let cancelled = false;
    const probe = async () => {
      const systemIdleMs = await getDesktopSystemIdleTimeMs();
      if (cancelled) return;
      if (
        shouldAutoApplyRendererOta({
          isDesktopApp,
          supported: status.supported,
          updateMode,
          rendererOtaEnabled,
          rendererOtaAutoApply,
          isApplying,
          pendingId: status.pendingId,
          lastAttemptedId: attemptedOtaIdRef.current,
          systemIdleMs,
        })
      ) {
        attemptedOtaIdRef.current = status.pendingId;
        applyPending();
      }
    };

    void probe();
    const intervalId = setInterval(() => {
      void probe();
    }, DESKTOP_IDLE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [
    applyPending,
    isApplying,
    isDesktopApp,
    rendererOtaAutoApply,
    rendererOtaEnabled,
    status.pendingId,
    status.supported,
    updateMode,
  ]);

  useEffect(() => {
    if (!isDesktopApp || !status.supported || !status.pendingId) return undefined;

    const description = (
      <>
        <SidebarCalloutDescriptionText>
          {status.pendingNotes ??
            t("desktop.updates.rendererOta.calloutDescription", { id: status.pendingId })}
        </SidebarCalloutDescriptionText>
        <SidebarCalloutDescriptionText>
          {t("desktop.updates.rendererOta.calloutNoInterrupt")}
        </SidebarCalloutDescriptionText>
      </>
    );

    return callouts.show({
      id: "desktop-renderer-ota",
      dismissalKey: `desktop-renderer-ota:${status.pendingId}`,
      priority: 210,
      title: t("desktop.updates.rendererOta.calloutTitle"),
      description,
      icon: <Gift size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />,
      variant: "default",
      actions: [
        {
          label: isApplying
            ? t("desktop.updates.rendererOta.reloadingAction")
            : t("desktop.updates.rendererOta.reloadAction"),
          onPress: applyPending,
          variant: "primary",
          disabled: isApplying,
        },
      ],
      testID: "renderer-ota-callout",
    });
  }, [
    applyPending,
    callouts,
    isApplying,
    isDesktopApp,
    status.pendingId,
    status.pendingNotes,
    status.supported,
    t,
    theme.colors.foregroundMuted,
    theme.iconSize.sm,
  ]);
}

export function UpdateCalloutSource() {
  const { t } = useTranslation();
  const callouts = useSidebarCallouts();
  const { theme } = useUnistyles();
  const { settings: desktopSettings } = useDesktopSettings();
  const {
    isDesktopApp,
    updateMode,
    isLoadingSettings,
    status,
    availableUpdate,
    downloadProgress,
    errorMessage,
    checkForUpdates,
    installUpdate,
    isInstalling,
  } = useDesktopAppUpdater();
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const install = useStableEvent(() => {
    void installUpdate();
  });
  const retry = useStableEvent(() => {
    void checkForUpdates();
  });

  useEffect(() => {
    if (!isDesktopApp || isLoadingSettings || updateMode === "off") return;

    void checkForUpdates({ intent: "automatic", silent: true });

    const intervalMs = resolveDesktopUpdateCheckIntervalMs(desktopSettings.releaseChannel);
    intervalRef.current = setInterval(() => {
      void checkForUpdates({ intent: "automatic", silent: true });
    }, intervalMs);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [
    isDesktopApp,
    isLoadingSettings,
    updateMode,
    desktopSettings.releaseChannel,
    checkForUpdates,
  ]);

  useDesktopIdleAutoRestartEffect({
    isDesktopApp,
    updateMode,
    autoRestartWhenIdle: desktopSettings.updates.autoRestartWhenIdle,
    isInstalling,
    status,
    readyToInstall: availableUpdate?.readyToInstall === true,
    latestVersion: availableUpdate?.latestVersion ?? null,
    onInstall: install,
  });

  useDesktopRendererOtaOrchestration();

  useEffect(() => {
    const descriptor = resolveUpdateCalloutDescriptor({
      isDesktopApp,
      status,
      isInstalling,
      availableUpdate,
      downloadProgress,
      errorMessage,
    });
    if (!descriptor) return;

    return callouts.show({
      id: descriptor.id,
      dismissalKey: descriptor.dismissalKey,
      priority: descriptor.priority,
      title: descriptor.title,
      description: renderBody(descriptor.body, t),
      icon: descriptor.showGiftIcon ? (
        <Gift size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
      ) : undefined,
      variant: descriptor.variant,
      actions: materializeActions(descriptor.actions, {
        install,
        retry,
      }),
      testID: descriptor.testID,
    });
  }, [
    availableUpdate,
    callouts,
    downloadProgress,
    errorMessage,
    install,
    isDesktopApp,
    isInstalling,
    retry,
    status,
    theme.colors.foregroundMuted,
    theme.iconSize.sm,
    t,
  ]);

  return null;
}

function formatAvailableSummary(
  t: ReturnType<typeof useTranslation>["t"],
  versionLabel: string | undefined,
  readyToInstall: boolean,
): string {
  if (readyToInstall) {
    return versionLabel
      ? t("desktop.updates.callout.versionReady", { version: versionLabel })
      : t("desktop.updates.callout.newVersionReady");
  }
  return versionLabel
    ? t("desktop.updates.callout.versionAvailable", { version: versionLabel })
    : t("desktop.updates.callout.newVersionAvailable");
}

function UpdateAvailableDescription({
  versionLabel,
  readyToInstall,
  t,
}: {
  versionLabel?: string;
  readyToInstall: boolean;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const summary = formatAvailableSummary(t, versionLabel, readyToInstall);

  return (
    <>
      <SidebarCalloutDescriptionText>{summary}</SidebarCalloutDescriptionText>
      <SidebarCalloutDescriptionText>
        {t("desktop.updates.callout.restartWarning")}
      </SidebarCalloutDescriptionText>
    </>
  );
}

function UpdateDownloadingDescription({
  versionLabel,
  percent,
  t,
}: {
  versionLabel?: string;
  percent: number;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const clampedPercent = Math.max(0, Math.min(100, percent));
  const accessibilityValue = useMemo(
    () => ({ min: 0, max: 100, now: clampedPercent }),
    [clampedPercent],
  );
  const progressFillStyle = useMemo(
    () => [styles.progressFill, { width: `${clampedPercent}%` as const }],
    [clampedPercent],
  );
  return (
    <View style={styles.progressContainer}>
      <SidebarCalloutDescriptionText>
        {versionLabel
          ? t("desktop.updates.callout.downloadingVersionDescription", {
              version: versionLabel,
              percent: clampedPercent,
            })
          : t("desktop.updates.callout.downloadingDescription", { percent: clampedPercent })}
      </SidebarCalloutDescriptionText>
      <View
        style={styles.progressTrack}
        accessibilityRole="progressbar"
        accessibilityValue={accessibilityValue}
      >
        <View style={progressFillStyle} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  progressContainer: {
    gap: theme.spacing[2],
  },
  progressTrack: {
    height: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
}));
