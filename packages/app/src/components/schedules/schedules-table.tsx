import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useCallback, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ScheduleRow, type ScheduleRowPending } from "@/components/schedules/schedule-row";
import {
  ScheduleRunHistoryPanel,
  type ScheduleRunOpenSessionTarget,
} from "@/components/schedules/schedule-run-history-panel";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import type { AggregatedSchedule } from "@/hooks/use-schedules";
import type { ScheduleDerivedState } from "@/schedules/schedule-derivation";
import { scheduleRunsQueryKey } from "@/schedules/schedule-run-history";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { resolveScheduleTitle } from "@/utils/schedule-format";

/** A schedule plus the client-derived fields the row renders. */
export interface ScheduleRowView {
  schedule: AggregatedSchedule;
  targetLabel: string;
  provider: string | null;
  state: ScheduleDerivedState;
  serverName: string;
  /** True when only one host exists, so the host name is redundant in rows. */
  singleHost: boolean;
}

interface SchedulesTableProps {
  rows: ScheduleRowView[];
  /**
   * The form sheet is owned by the screen (it serves both create and edit and
   * shares the screen's "New schedule" button), so the table delegates edit
   * upward rather than mounting a second sheet here.
   */
  onEditSchedule: (schedule: AggregatedSchedule) => void;
  /** Opens the Agent session associated with a schedule execution run. */
  onOpenSession: (target: ScheduleRunOpenSessionTarget) => void;
}

/**
 * The schedules list: a single settings-style card of rows across every
 * connected host, in a full-width list matching the History screen. Rows own
 * their host-scoped mutations (pause/resume/run/delete via the mutations hook +
 * a destructive confirm), expand inline to display execution history, and
 * delegate editing and session navigation upward.
 */
export function SchedulesTable({
  rows,
  onEditSchedule,
  onOpenSession,
}: SchedulesTableProps): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleExpanded = useCallback((rowKey: string) => {
    setExpandedKeys((current) => {
      const next = new Set(current);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return next;
    });
  }, []);

  return (
    <View
      style={isCompact ? styles.listContentCompact : styles.listContentWide}
      testID="schedules-table"
    >
      <View style={settingsStyles.card}>
        {rows.map((row, index) => {
          const rowKey = `${row.schedule.serverId}:${row.schedule.id}`;
          return (
            <SchedulesTableRow
              key={rowKey}
              rowKey={rowKey}
              row={row}
              isFirst={index === 0}
              expanded={expandedKeys.has(rowKey)}
              onToggleExpand={toggleExpanded}
              onEditSchedule={onEditSchedule}
              onOpenSession={onOpenSession}
            />
          );
        })}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Per-row wrapper owns local in-flight state and binds mutations to this
// schedule's host. Local state keeps pending precise to the acting row even
// when several rows are acted on at once (the mutations hook exposes only a
// single global pending flag per action).
// ---------------------------------------------------------------------------

const NO_PENDING: ScheduleRowPending = {};

function SchedulesTableRow({
  rowKey,
  row,
  isFirst,
  expanded,
  onToggleExpand,
  onEditSchedule,
  onOpenSession,
}: {
  rowKey: string;
  row: ScheduleRowView;
  isFirst: boolean;
  expanded: boolean;
  onToggleExpand: (rowKey: string) => void;
  onEditSchedule: (schedule: AggregatedSchedule) => void;
  onOpenSession: (target: ScheduleRunOpenSessionTarget) => void;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { schedule } = row;
  const { id, serverId } = schedule;
  const mutations = useScheduleMutations({ serverId });
  const [pending, setPending] = useState<ScheduleRowPending>(NO_PENDING);

  const runAction = useCallback(
    async (key: keyof ScheduleRowPending, action: () => Promise<void>): Promise<void> => {
      setPending((current) => ({ ...current, [key]: true }));
      try {
        await action();
      } catch {
        // Mutations roll back their own optimistic cache writes on error and
        // re-fetch on settle; surfacing per-row toasts here is out of scope.
      } finally {
        setPending((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    },
    [],
  );

  const handleEdit = useCallback(() => {
    onEditSchedule(schedule);
  }, [onEditSchedule, schedule]);

  const handlePause = useCallback(() => {
    void runAction("pause", () => mutations.pauseSchedule(id));
  }, [runAction, mutations, id]);

  const handleResume = useCallback(() => {
    void runAction("resume", () => mutations.resumeSchedule(id));
  }, [runAction, mutations, id]);

  const handleRunNow = useCallback(() => {
    void runAction("runNow", async () => {
      await mutations.runScheduleNow(id);
      void queryClient.invalidateQueries({ queryKey: scheduleRunsQueryKey(serverId, id) });
    });
  }, [runAction, mutations, id, queryClient, serverId]);

  const handleToggleExpand = useCallback(() => {
    onToggleExpand(rowKey);
  }, [onToggleExpand, rowKey]);

  const handleDelete = useCallback(() => {
    void (async () => {
      const deleteTitle =
        schedule.target.type === "agent"
          ? t("schedules.actions.deleteHeartbeat")
          : t("schedules.actions.deleteSchedule");
      const confirmed = await confirmDialog({
        title: deleteTitle,
        message: t("schedules.actions.deleteMessage", { title: resolveScheduleTitle(schedule, t) }),
        confirmLabel: t("schedules.actions.delete"),
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
      await runAction("delete", () => mutations.deleteSchedule(id));
    })();
  }, [runAction, mutations, id, schedule, t]);

  return (
    <View>
      <ScheduleRow
        serverId={row.schedule.serverId}
        schedule={schedule}
        targetLabel={row.targetLabel}
        provider={row.provider}
        state={row.state}
        serverName={row.serverName}
        singleHost={row.singleHost}
        isFirst={isFirst}
        expanded={expanded}
        pending={pending}
        onToggleExpand={handleToggleExpand}
        onEdit={handleEdit}
        onPause={handlePause}
        onResume={handleResume}
        onRunNow={handleRunNow}
        onDelete={handleDelete}
      />
      {expanded ? (
        <ScheduleRunHistoryPanel
          serverId={serverId}
          schedule={schedule}
          onEdit={handleEdit}
          onOpenSession={onOpenSession}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Full-width list padding matching the History screen.
  listContentCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  listContentWide: {
    paddingHorizontal: theme.spacing[6],
  },
}));
