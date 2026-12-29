import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ScheduleRun, ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import {
  AlertCircle,
  ArrowUpRight,
  Clock,
  History,
  Pencil,
  RefreshCcw,
} from "@/components/icons/app-icons";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostQuery } from "@/data/host-query";
import {
  formatScheduleRunDuration,
  formatScheduleRunTimestamp,
  MAX_VISIBLE_SCHEDULE_RUNS,
  readScheduleRuns,
  resolveScheduleHistoryCopy,
  resolveScheduleRunSessionTarget,
  scheduleRunsQueryKey,
  summarizeScheduleRunOutput,
  type ScheduleHistoryCopy,
} from "@/schedules/schedule-run-history";
import type { Theme } from "@/styles/theme";

const ThemedHistory = withUnistyles(History);
const ThemedClock = withUnistyles(Clock);
const ThemedAlertCircle = withUnistyles(AlertCircle);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const dangerColorMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });

const EMPTY_RUNS: ScheduleRun[] = [];

export interface ScheduleRunOpenSessionTarget {
  serverId: string;
  agentId: string;
  workspaceId: string | null;
}

export interface ScheduleRunHistoryPanelProps {
  serverId: string;
  schedule: ScheduleSummary;
  onEdit: () => void;
  onOpenSession: (target: ScheduleRunOpenSessionTarget) => void;
}

function runStatusBadge(
  status: ScheduleRun["status"],
  copy: ScheduleHistoryCopy,
): { label: string; variant: StatusBadgeVariant } {
  switch (status) {
    case "succeeded":
      return { label: copy.statusSucceeded, variant: "success" };
    case "failed":
      return { label: copy.statusFailed, variant: "error" };
    case "running":
      return { label: copy.statusRunning, variant: "running" };
  }
}

export function ScheduleRunHistoryPanel({
  serverId,
  schedule,
  onEdit,
  onOpenSession,
}: ScheduleRunHistoryPanelProps): ReactElement {
  const { t, i18n } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const copy = useMemo(
    () => resolveScheduleHistoryCopy(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage],
  );
  const queryKey = useMemo(
    () => scheduleRunsQueryKey(serverId, schedule.id),
    [serverId, schedule.id],
  );
  const readRuns = useCallback(
    (client: Parameters<typeof readScheduleRuns>[0]) => readScheduleRuns(client, schedule.id),
    [schedule.id],
  );
  const query = useHostQuery({
    serverId,
    queryKey,
    read: readRuns,
    dataShape: "value",
    staleTimeMs: 5_000,
    refetchOnMount: "always",
    retry: 1,
  });

  const handleRefresh = useCallback(() => {
    void query.refetch();
  }, [query]);

  const runs = query.data ?? EMPTY_RUNS;
  const visibleRuns = useMemo(() => runs.slice(0, MAX_VISIBLE_SCHEDULE_RUNS), [runs]);
  const locale = i18n.resolvedLanguage ?? i18n.language;

  const isInitialLoading = query.isPending && query.data === undefined;
  const showError = query.isError && query.data === undefined;

  let body: ReactElement;
  if (isInitialLoading) {
    body = (
      <View style={styles.stateContainer} testID={`schedule-history-loading-${schedule.id}`}>
        <LoadingSpinner size="small" color={styles.spinner.color} />
      </View>
    );
  } else if (showError) {
    body = (
      <View style={styles.stateContainer} testID={`schedule-history-error-${schedule.id}`}>
        <Text style={styles.errorStateText}>{copy.loadError}</Text>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={RefreshCcw}
          onPress={handleRefresh}
          testID={`schedule-history-retry-${schedule.id}`}
        >
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  } else if (visibleRuns.length === 0) {
    body = (
      <View style={styles.stateContainer} testID={`schedule-history-empty-${schedule.id}`}>
        <Text style={styles.emptyText}>{copy.empty}</Text>
      </View>
    );
  } else {
    body = (
      <View style={styles.runList} testID={`schedule-history-list-${schedule.id}`}>
        {visibleRuns.map((run, index) => (
          <ScheduleRunItem
            key={run.id}
            run={run}
            schedule={schedule}
            serverId={serverId}
            locale={locale}
            copy={copy}
            isFirst={index === 0}
            isCompact={isCompact}
            onOpenSession={onOpenSession}
          />
        ))}
        {runs.length > visibleRuns.length ? (
          <Text style={styles.truncationHint}>
            {copy.showingRecent(visibleRuns.length, runs.length)}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <View
      style={[styles.panel, isCompact ? styles.panelCompact : styles.panelWide]}
      testID={`schedule-history-panel-${schedule.id}`}
    >
      <View style={styles.header}>
        <View style={styles.headerTitleGroup}>
          <ThemedHistory size={14} uniProps={mutedColorMapping} />
          <Text style={styles.headerTitle}>{copy.title}</Text>
          {query.data !== undefined ? (
            <View style={styles.countBadge}>
              <Text style={styles.countBadgeText}>{runs.length}</Text>
            </View>
          ) : null}
        </View>
        <View style={styles.headerActions}>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={RefreshCcw}
            onPress={handleRefresh}
            disabled={query.isFetching}
            accessibilityLabel={copy.refreshLabel}
            testID={`schedule-history-refresh-${schedule.id}`}
          />
          <Button
            variant="outline"
            size="sm"
            leftIcon={Pencil}
            onPress={onEdit}
            accessibilityLabel={copy.editLabel}
            testID={`schedule-history-edit-${schedule.id}`}
          >
            {copy.editLabel}
          </Button>
        </View>
      </View>

      {body}
    </View>
  );
}

function ScheduleRunItem({
  run,
  schedule,
  serverId,
  locale,
  copy,
  isFirst,
  isCompact,
  onOpenSession,
}: {
  run: ScheduleRun;
  schedule: ScheduleSummary;
  serverId: string;
  locale?: string;
  copy: ScheduleHistoryCopy;
  isFirst: boolean;
  isCompact: boolean;
  onOpenSession: (target: ScheduleRunOpenSessionTarget) => void;
}): ReactElement {
  const badge = runStatusBadge(run.status, copy);
  const timestamp = formatScheduleRunTimestamp(run.startedAt || run.scheduledFor, locale);
  const duration = formatScheduleRunDuration(run.startedAt, run.endedAt);
  const outputSummary = summarizeScheduleRunOutput(run.output);
  const errorText = run.error?.trim() || null;
  const sessionTarget = resolveScheduleRunSessionTarget(run, schedule);

  const handleOpenSession = useCallback(() => {
    if (!sessionTarget) return;
    onOpenSession({
      serverId,
      agentId: sessionTarget.agentId,
      workspaceId: sessionTarget.workspaceId,
    });
  }, [onOpenSession, serverId, sessionTarget]);

  let detailContent: ReactElement | null = null;
  if (outputSummary) {
    detailContent = (
      <Text
        style={styles.outputSummary}
        numberOfLines={3}
        selectable
        testID={`schedule-run-output-${run.id}`}
      >
        {outputSummary}
      </Text>
    );
  } else if (run.status === "running" && !errorText) {
    detailContent = <Text style={styles.runningHint}>{copy.runningHint}</Text>;
  }

  return (
    <View
      style={[styles.runItem, !isFirst && styles.runItemDivider]}
      testID={`schedule-run-${run.id}`}
    >
      <View style={[styles.runTopRow, isCompact && styles.runTopRowCompact]}>
        <View style={styles.runMetaGroup}>
          <StatusBadge
            label={badge.label}
            variant={badge.variant}
            size="xs"
            testID={`schedule-run-status-${run.id}`}
          />
          <View style={styles.runTimeCluster}>
            <ThemedClock size={12} uniProps={mutedColorMapping} />
            <Text style={styles.runTimestamp} numberOfLines={1}>
              {timestamp}
            </Text>
            {duration ? (
              <Text style={styles.runDuration} numberOfLines={1}>
                · {duration}
              </Text>
            ) : null}
          </View>
        </View>

        {sessionTarget ? (
          <Button
            variant="secondary"
            size="sm"
            leftIcon={ArrowUpRight}
            onPress={handleOpenSession}
            accessibilityLabel={copy.openSession}
            testID={`schedule-run-open-session-${run.id}`}
          >
            {copy.openSession}
          </Button>
        ) : null}
      </View>

      {errorText ? (
        <View style={styles.errorBox} testID={`schedule-run-error-${run.id}`}>
          <View style={styles.errorBoxIcon}>
            <ThemedAlertCircle size={14} uniProps={dangerColorMapping} />
          </View>
          <Text style={styles.errorText} selectable>
            {errorText}
          </Text>
        </View>
      ) : null}

      {detailContent}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    gap: theme.spacing[2],
  },
  panelCompact: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
  },
  panelWide: {
    paddingLeft: theme.spacing[4] + 16 + theme.spacing[3],
    paddingRight: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  headerTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  headerTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  countBadge: {
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: 1,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  countBadgeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  stateContainer: {
    paddingVertical: theme.spacing[3],
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  errorStateText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  runList: {
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
  },
  runItem: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[2],
  },
  runItemDivider: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  runTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  runTopRowCompact: {
    alignItems: "flex-start",
  },
  runMetaGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexWrap: "wrap",
    flexShrink: 1,
  },
  runTimeCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 1,
  },
  runTimestamp: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  runDuration: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.base,
    backgroundColor: theme.colors.statusDangerTint,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  errorBoxIcon: {
    marginTop: 2,
  },
  errorText: {
    flex: 1,
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.4),
  },
  outputSummary: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.45),
  },
  runningHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  truncationHint: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
