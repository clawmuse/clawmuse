import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { Cloud } from "@/components/icons/app-icons";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { densityText } from "@/styles/density";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE } from "@/styles/theme";
import { buildHostRootRoute } from "@/utils/host-routes";
import { useClawMuseAccount } from "./account-provider";
import type { CloudSpace } from "./cloud-schema";

const ThemedCloud = withUnistyles(Cloud);

function resolveCloudBadgeVariant(state: CloudSpace["state"] | undefined): StatusBadgeVariant {
  if (state === "running") return "success";
  if (state === "starting" || state === "stopping" || state === "pending_configuration") {
    return "warning";
  }
  if (state === "error") return "error";
  return "muted";
}

function canStartCloudSpace(cloud: CloudSpace | null | undefined): boolean {
  if (!cloud) return false;
  return !["starting", "stopping", "running", "deleted", "pending_configuration"].includes(
    cloud.state,
  );
}

export function CloudSpacePanel() {
  const { model, state } = useClawMuseAccount();
  const { t } = useTranslation();
  const router = useRouter();
  const isCompact = useIsCompactFormFactor();
  const cloud = state.cloud;
  const isRunning = cloud?.state === "running";
  const serverId = isRunning ? cloud?.offer?.serverId : undefined;
  const open = useCallback(() => {
    if (serverId) router.push(buildHostRootRoute(serverId));
  }, [router, serverId]);
  if (!state.cloudEnabled) return null;
  const pending = cloud?.state === "pending_configuration";
  const statusLabel = cloud ? t(`cloudSpace.${cloud.state}`) : t("cloudSpace.loading");
  const statusVariant = resolveCloudBadgeVariant(cloud?.state);
  const canStart = canStartCloudSpace(cloud);
  const hasError = Boolean(state.cloudError);
  const showActions = !pending && (isRunning || canStart || hasError);

  return (
    <View style={styles.section} testID="clawmuse-cloud-space">
      <Text
        style={[
          settingsStyles.sectionHeaderTitle,
          isCompact ? settingsStyles.sectionHeaderTitleCompact : null,
          styles.sectionHeader,
        ]}
      >
        {t("cloudSpace.title")}
      </Text>
      <View style={[settingsStyles.card, styles.card]}>
        <View style={styles.headerRow}>
          <View style={styles.titleRow}>
            <ThemedCloud size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
            <Text style={settingsStyles.rowTitle}>{t("cloudSpace.title")}</Text>
          </View>
          <View accessibilityLiveRegion="polite" testID="clawmuse-cloud-status">
            <StatusBadge size="xs" variant={statusVariant} label={statusLabel} />
          </View>
        </View>
        <Text style={styles.hint}>{t("cloudSpace.intro")}</Text>
        {pending ? <Text style={styles.hint}>{t("cloudSpace.pendingHint")}</Text> : null}
        <CloudSpaceDetails />
        {state.cloudError ? (
          <Text style={styles.error} accessibilityRole="alert" testID="clawmuse-cloud-error">
            {state.cloudError}
          </Text>
        ) : null}
        {showActions ? (
          <CloudSpaceActions
            serverId={serverId}
            isRunning={isRunning}
            canStart={canStart}
            hasError={hasError}
            busy={state.busy}
            pendingAction={state.pendingAction}
            onOpen={open}
            onPause={model.pauseCloud}
            onStart={model.startCloud}
            onRetry={model.refresh}
          />
        ) : null}
      </View>
    </View>
  );
}

function CloudSpaceActions({
  serverId,
  isRunning,
  canStart,
  hasError,
  busy,
  pendingAction,
  onOpen,
  onPause,
  onStart,
  onRetry,
}: {
  serverId: string | undefined;
  isRunning: boolean;
  canStart: boolean;
  hasError: boolean;
  busy: boolean;
  pendingAction: string | null;
  onOpen: () => void;
  onPause: () => void;
  onStart: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.actions}>
      {serverId ? (
        <Button size="sm" variant="default" onPress={onOpen} testID="clawmuse-cloud-open">
          {t("cloudSpace.open")}
        </Button>
      ) : null}
      {isRunning ? (
        <Button
          size="sm"
          variant="outline"
          onPress={onPause}
          disabled={busy}
          loading={pendingAction === "pauseCloud"}
          testID="clawmuse-cloud-pause"
        >
          {t("cloudSpace.pause")}
        </Button>
      ) : null}
      {canStart ? (
        <Button
          size="sm"
          variant="outline"
          onPress={onStart}
          disabled={busy}
          loading={pendingAction === "startCloud"}
          testID="clawmuse-cloud-start"
        >
          {t("cloudSpace.start")}
        </Button>
      ) : null}
      {hasError ? (
        <Button size="sm" variant="outline" onPress={onRetry} disabled={busy}>
          {t("cloudSpace.retry")}
        </Button>
      ) : null}
    </View>
  );
}

function CloudSpaceDetails() {
  const {
    state: { cloud },
  } = useClawMuseAccount();
  const { t } = useTranslation();
  return (
    <>
      {cloud?.models.length ? (
        <Text style={styles.hint}>
          {cloud.models
            .map((m) => `${m.tool === "codex" ? "Codex" : "Claude Code"} · ${m.label}`)
            .join("\n")}
        </Text>
      ) : null}
      {cloud?.balance ? (
        <Text style={styles.hint}>
          {t("cloudSpace.balance", {
            amount: (cloud.balance.availableMicros / 1_000_000).toFixed(2),
          })}
        </Text>
      ) : null}
      {cloud?.balance && cloud.balance.reservedMicros > 0 ? (
        <Text style={styles.hint}>
          {t("cloudSpace.reserved", {
            amount: (cloud.balance.reservedMicros / 1_000_000).toFixed(4),
          })}
        </Text>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    gap: theme.spacing[2],
    width: "100%",
  },
  sectionHeader: {
    marginLeft: theme.spacing[1],
  },
  card: {
    padding: theme.spacing[4],
    gap: theme.spacing[2],
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    ...densityText(theme, "footnote"),
  },
  error: {
    color: theme.colors.statusDanger,
    ...densityText(theme, "footnote"),
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
}));
