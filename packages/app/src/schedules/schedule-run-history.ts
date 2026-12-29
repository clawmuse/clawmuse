import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ScheduleRun, ScheduleSummary } from "@getpaseo/protocol/schedule/types";

export const scheduleRunsQueryBaseKey = ["schedule-runs"] as const;

export const MAX_VISIBLE_SCHEDULE_RUNS = 20;
export const DEFAULT_RUN_OUTPUT_SUMMARY_MAX_LENGTH = 240;

export function scheduleRunsQueryKey(serverId: string, scheduleId: string) {
  return [...scheduleRunsQueryBaseKey, serverId, scheduleId] as const;
}

export type ScheduleRunsClient = Partial<Pick<DaemonClient, "scheduleLogs" | "scheduleInspect">>;

/**
 * Reads execution history for a schedule via `schedule/logs`, falling back to
 * `schedule/inspect` when the daemon client or older host does not expose logs.
 */
export async function readScheduleRuns(
  client: ScheduleRunsClient,
  scheduleId: string,
): Promise<ScheduleRun[]> {
  if (typeof client.scheduleLogs === "function") {
    try {
      const payload = await client.scheduleLogs({ id: scheduleId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return sortScheduleRunsNewestFirst(payload.runs);
    } catch (error) {
      if (typeof client.scheduleInspect !== "function") {
        throw error;
      }
      try {
        const inspectPayload = await client.scheduleInspect({ id: scheduleId });
        if (inspectPayload.error) {
          throw new Error(inspectPayload.error, { cause: error });
        }
        return sortScheduleRunsNewestFirst(inspectPayload.schedule?.runs ?? []);
      } catch {
        throw error;
      }
    }
  }

  if (typeof client.scheduleInspect === "function") {
    const inspectPayload = await client.scheduleInspect({ id: scheduleId });
    if (inspectPayload.error) {
      throw new Error(inspectPayload.error);
    }
    return sortScheduleRunsNewestFirst(inspectPayload.schedule?.runs ?? []);
  }

  throw new Error("Schedule logs API unavailable");
}

function parseRunTimestamp(run: ScheduleRun): number {
  const started = Date.parse(run.startedAt);
  if (Number.isFinite(started)) return started;
  const scheduled = Date.parse(run.scheduledFor);
  if (Number.isFinite(scheduled)) return scheduled;
  return 0;
}

/** Returns a new array of schedule runs ordered newest-first. */
export function sortScheduleRunsNewestFirst(runs: readonly ScheduleRun[]): ScheduleRun[] {
  return [...runs].sort((a, b) => parseRunTimestamp(b) - parseRunTimestamp(a));
}

/** Normalizes multiline output into a concise summary line for the history card. */
export function summarizeScheduleRunOutput(
  output: string | null | undefined,
  maxLength = DEFAULT_RUN_OUTPUT_SUMMARY_MAX_LENGTH,
): string | null {
  if (!output) return null;
  const normalized = output.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/** Formats elapsed run duration, or returns null if timestamps are incomplete. */
export function formatScheduleRunDuration(
  startedAt: string,
  endedAt: string | null,
): string | null {
  if (!endedAt) return null;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return null;
  }
  const totalSeconds = Math.floor((endMs - startMs) / 1000);
  if (totalSeconds < 1) return "<1s";
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const remainSeconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return remainSeconds > 0 ? `${totalMinutes}m ${remainSeconds}s` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remainMinutes = totalMinutes % 60;
  return remainMinutes > 0 ? `${hours}h ${remainMinutes}m` : `${hours}h`;
}

/** Formats a compact clock/date timestamp suitable for Web, iOS, and Android. */
export function formatScheduleRunTimestamp(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(locale || undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export interface ScheduleRunSessionTarget {
  agentId: string;
  workspaceId: string | null;
}

/**
 * Resolves the Agent session target for a schedule run. Prefers the run's own
 * `agentId` / `workspaceId`, and falls back to the target agent for heartbeat schedules.
 */
export function resolveScheduleRunSessionTarget(
  run: Pick<ScheduleRun, "agentId" | "workspaceId">,
  schedule: Pick<ScheduleSummary, "target">,
): ScheduleRunSessionTarget | null {
  const runAgentId = run.agentId?.trim();
  if (runAgentId) {
    return {
      agentId: runAgentId,
      workspaceId: run.workspaceId?.trim() || null,
    };
  }
  if (schedule.target.type === "agent" && schedule.target.agentId.trim()) {
    return {
      agentId: schedule.target.agentId.trim(),
      workspaceId: run.workspaceId?.trim() || null,
    };
  }
  return null;
}

export interface ScheduleHistoryCopy {
  title: string;
  empty: string;
  loadError: string;
  refreshLabel: string;
  editLabel: string;
  openSession: string;
  expandLabel: (title: string) => string;
  collapseLabel: (title: string) => string;
  statusSucceeded: string;
  statusFailed: string;
  statusRunning: string;
  runningHint: string;
  showingRecent: (shown: number, total: number) => string;
}

const EN_COPY: ScheduleHistoryCopy = {
  title: "Recent runs",
  empty: "No runs yet",
  loadError: "Unable to load execution history",
  refreshLabel: "Refresh history",
  editLabel: "Edit",
  openSession: "Open session",
  expandLabel: (title) => `Show run history for ${title}`,
  collapseLabel: (title) => `Hide run history for ${title}`,
  statusSucceeded: "Succeeded",
  statusFailed: "Failed",
  statusRunning: "Running",
  runningHint: "Run in progress…",
  showingRecent: (shown, total) => `Showing latest ${shown} of ${total} runs`,
};

const ZH_CN_COPY: ScheduleHistoryCopy = {
  title: "执行历史",
  empty: "暂无执行记录",
  loadError: "无法加载执行历史",
  refreshLabel: "刷新执行历史",
  editLabel: "编辑",
  openSession: "查看会话",
  expandLabel: (title) => `展开「${title}」的执行历史`,
  collapseLabel: (title) => `收起「${title}」的执行历史`,
  statusSucceeded: "成功",
  statusFailed: "失败",
  statusRunning: "运行中",
  runningHint: "正在执行中…",
  showingRecent: (shown, total) => `仅展示最近 ${shown} / ${total} 次执行记录`,
};

const ZH_TW_COPY: ScheduleHistoryCopy = {
  title: "執行歷史",
  empty: "尚無執行記錄",
  loadError: "無法載入執行歷史",
  refreshLabel: "重新整理執行歷史",
  editLabel: "編輯",
  openSession: "開啟會話",
  expandLabel: (title) => `展開「${title}」的執行歷史`,
  collapseLabel: (title) => `收合「${title}」的執行歷史`,
  statusSucceeded: "成功",
  statusFailed: "失敗",
  statusRunning: "執行中",
  runningHint: "正在執行中…",
  showingRecent: (shown, total) => `僅顯示最近 ${shown} / ${total} 次執行記錄`,
};

const JA_COPY: ScheduleHistoryCopy = {
  title: "実行履歴",
  empty: "実行履歴はまだありません",
  loadError: "実行履歴を読み込めませんでした",
  refreshLabel: "履歴を更新",
  editLabel: "編集",
  openSession: "セッションを開く",
  expandLabel: (title) => `${title} の実行履歴を表示`,
  collapseLabel: (title) => `${title} の実行履歴を隠す`,
  statusSucceeded: "成功",
  statusFailed: "失敗",
  statusRunning: "実行中",
  runningHint: "実行中…",
  showingRecent: (shown, total) => `最新 ${shown} / ${total} 件を表示`,
};

const KO_COPY: ScheduleHistoryCopy = {
  title: "실행 기록",
  empty: "아직 실행 기록이 없습니다",
  loadError: "실행 기록을 불러올 수 없습니다",
  refreshLabel: "기록 새로고침",
  editLabel: "편집",
  openSession: "세션 열기",
  expandLabel: (title) => `${title} 실행 기록 펼치기`,
  collapseLabel: (title) => `${title} 실행 기록 접기`,
  statusSucceeded: "성공",
  statusFailed: "실패",
  statusRunning: "실행 중",
  runningHint: "실행 중…",
  showingRecent: (shown, total) => `최근 ${shown} / ${total}건 표시`,
};

export function resolveScheduleHistoryCopy(language?: string | null): ScheduleHistoryCopy {
  const normalized = (language ?? "").toLowerCase();
  if (
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk") ||
    normalized.includes("hant")
  ) {
    return ZH_TW_COPY;
  }
  if (normalized.startsWith("zh")) {
    return ZH_CN_COPY;
  }
  if (normalized.startsWith("ja")) {
    return JA_COPY;
  }
  if (normalized.startsWith("ko")) {
    return KO_COPY;
  }
  return EN_COPY;
}
