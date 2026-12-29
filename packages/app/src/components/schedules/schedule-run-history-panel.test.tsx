/**
 * @vitest-environment jsdom
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleRowView } from "./schedules-table";

const { useHostQueryMock, useIsCompactMock, useScheduleMutationsMock, currentLanguageRef } =
  vi.hoisted(() => ({
    useHostQueryMock: vi.fn(),
    useIsCompactMock: vi.fn(() => false),
    useScheduleMutationsMock: vi.fn((..._args: unknown[]) => ({
      pauseSchedule: vi.fn(),
      resumeSchedule: vi.fn(),
      runScheduleNow: vi.fn(),
      deleteSchedule: vi.fn(),
    })),
    currentLanguageRef: { current: "zh-CN" },
  }));

vi.mock("react-native", () => {
  const ReactLib = require("react");
  const filterProps = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "testID") {
        next["data-testid"] = value;
      } else if (key === "accessibilityLabel") {
        next["aria-label"] = value;
      } else if (key === "accessibilityRole") {
        next.role = value;
      } else if (key === "accessibilityState" && value && typeof value === "object") {
        const state = value as { expanded?: boolean };
        if (typeof state.expanded === "boolean") {
          next["aria-expanded"] = state.expanded;
        }
      } else if (
        key === "style" ||
        key === "numberOfLines" ||
        key === "selectable" ||
        key === "pointerEvents" ||
        key === "hitSlop" ||
        key === "onPointerEnter" ||
        key === "onPointerLeave"
      ) {
        continue;
      } else if (key === "onPress") {
        next.onClick = value;
      } else {
        next[key] = value;
      }
    }
    return next;
  };

  return {
    View: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) =>
      ReactLib.createElement("div", filterProps(props), children),
    Text: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) =>
      ReactLib.createElement("span", filterProps(props), children),
    Pressable: ({
      children,
      disabled,
      ...props
    }: {
      children?:
        | React.ReactNode
        | ((state: { pressed: boolean; hovered?: boolean }) => React.ReactNode);
      disabled?: boolean;
      [key: string]: unknown;
    }) => {
      const resolved =
        typeof children === "function" ? children({ pressed: false, hovered: false }) : children;
      const filtered = filterProps(props);
      return ReactLib.createElement(
        "div",
        {
          role: "button",
          tabIndex: disabled ? -1 : 0,
          "aria-disabled": Boolean(disabled),
          ...filtered,
          onClick: disabled ? undefined : filtered.onClick,
        },
        resolved,
      );
    },
    Platform: { OS: "web", select: (map: Record<string, unknown>) => map.web ?? map.default },
  };
});

vi.mock("react-native-unistyles", async () => {
  const { lightTheme } = await vi.importActual<typeof import("@/styles/theme")>("@/styles/theme");
  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(lightTheme) : factory),
    },
    withUnistyles: <T,>(Component: T) => Component,
  };
});

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, params?: Record<string, unknown>) => {
        if (key === "common.actions.retry") return "重试";
        if (key === "schedules.status.active") return "运行中";
        if (key === "schedules.meta.created") return `创建于 ${String(params?.time ?? "")}`;
        if (key === "schedules.meta.neverRun") return "尚未运行";
        if (key === "schedules.meta.lastRun") return `上次运行 ${String(params?.time ?? "")}`;
        if (key === "schedules.meta.nextRun") return `下次运行 ${String(params?.time ?? "")}`;
        return key;
      },
      i18n: {
        language: currentLanguageRef.current,
        resolvedLanguage: currentLanguageRef.current,
      },
    }),
  };
});

vi.mock("@/constants/platform", () => ({
  isWeb: true,
  isNative: false,
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => useIsCompactMock(),
}));

vi.mock("@/data/host-query", () => ({
  useHostQuery: (...args: unknown[]) => useHostQueryMock(...args),
}));

vi.mock("@/hooks/use-schedule-mutations", () => ({
  useScheduleMutations: (...args: unknown[]) => useScheduleMutationsMock(...args),
}));

vi.mock("@/hooks/use-time-ago", () => ({
  useTimeAgo: () => "刚刚",
}));

vi.mock("@/components/provider-icons", () => ({
  useProviderIcon: () => () => React.createElement("span", { "data-testid": "provider-icon" }),
}));

vi.mock("@/components/icons/app-icons", () => {
  const makeIcon = (name: string) => () => React.createElement("span", { "data-icon": name });
  return {
    AlertCircle: makeIcon("alert-circle"),
    ArrowUpRight: makeIcon("arrow-up-right"),
    ChevronDown: makeIcon("chevron-down"),
    ChevronRight: makeIcon("chevron-right"),
    Clock: makeIcon("clock"),
    History: makeIcon("history"),
    MoreVertical: makeIcon("more-vertical"),
    Pause: makeIcon("pause"),
    Pencil: makeIcon("pencil"),
    Play: makeIcon("play"),
    RefreshCcw: makeIcon("refresh-ccw"),
    RotateCw: makeIcon("rotate-cw"),
    Trash2: makeIcon("trash"),
  };
});

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "dropdown-menu" }, children),
  DropdownMenuTrigger: ({
    children,
    testID,
  }: {
    children?: React.ReactNode | ((s: { hovered?: boolean }) => React.ReactNode);
    testID?: string;
  }) =>
    React.createElement(
      "div",
      { "data-testid": testID },
      typeof children === "function" ? children({ hovered: false }) : children,
    ),
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", "data-testid": testID, onClick: onSelect },
      children,
    ),
  DropdownMenuSeparator: () => React.createElement("hr"),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "loading-spinner" }),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", "data-testid": testID, onClick: onPress },
      children,
    ),
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: vi.fn(async () => true),
}));

import { SchedulesTable } from "./schedules-table";

const SAMPLE_ROW: ScheduleRowView = {
  schedule: {
    id: "sched-daily",
    serverId: "srv-1",
    serverName: "MacBook Pro",
    name: "每日代码巡检",
    prompt: "检查仓库状态并汇报异常",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: {
      type: "new-agent",
      config: { provider: "claude", cwd: "/repo/clawmuse" },
    },
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: "2026-12-30T09:00:00.000Z",
    lastRunAt: "2026-12-29T09:00:00.000Z",
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  },
  targetLabel: "clawmuse",
  provider: "claude",
  state: "active",
  serverName: "MacBook Pro",
  singleHost: true,
};

const SAMPLE_RUNS: ScheduleRun[] = [
  {
    id: "run-ok",
    scheduledFor: "2026-12-29T09:00:00.000Z",
    startedAt: "2026-12-29T09:00:01.000Z",
    endedAt: "2026-12-29T09:00:25.000Z",
    status: "succeeded",
    agentId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "ws-clawmuse",
    output: "已完成 12 个包检查，无失败单测。",
    error: null,
  },
  {
    id: "run-fail",
    scheduledFor: "2026-12-28T09:00:00.000Z",
    startedAt: "2026-12-28T09:00:01.000Z",
    endedAt: "2026-12-28T09:00:08.000Z",
    status: "failed",
    agentId: "22222222-2222-4222-8222-222222222222",
    workspaceId: null,
    output: null,
    error: "Provider rate limit exceeded",
  },
];

function renderWithQueryClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(React.createElement(QueryClientProvider, { client }, ui));
}

describe("SchedulesTable execution history & session jump", () => {
  beforeEach(() => {
    currentLanguageRef.current = "zh-CN";
    useIsCompactMock.mockReturnValue(false);
    useHostQueryMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("expands run history on row click, renders status/error/summary, and jumps to Agent session", async () => {
    const refetch = vi.fn();
    useHostQueryMock.mockReturnValue({
      data: SAMPLE_RUNS,
      isPending: false,
      isFetching: false,
      isError: false,
      refetch,
    });

    const onEditSchedule = vi.fn();
    const onOpenSession = vi.fn();

    const view = renderWithQueryClient(
      React.createElement(SchedulesTable, {
        rows: [SAMPLE_ROW],
        onEditSchedule,
        onOpenSession,
      }),
    );

    expect(view.queryByTestId("schedule-history-panel-sched-daily")).toBeNull();

    fireEvent.click(view.getByTestId("schedule-row-sched-daily"));

    await waitFor(() => {
      expect(view.getByTestId("schedule-history-panel-sched-daily")).not.toBeNull();
    });
    expect(onEditSchedule).not.toHaveBeenCalled();

    expect(view.getByTestId("schedule-run-status-run-ok").textContent).toBe("成功");
    expect(view.getByTestId("schedule-run-output-run-ok").textContent).toContain(
      "已完成 12 个包检查",
    );
    expect(view.getByTestId("schedule-run-status-run-fail").textContent).toBe("失败");
    expect(view.getByTestId("schedule-run-error-run-fail").textContent).toContain(
      "Provider rate limit exceeded",
    );

    fireEvent.click(view.getByTestId("schedule-run-open-session-run-ok"));
    expect(onOpenSession).toHaveBeenCalledWith({
      serverId: "srv-1",
      agentId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "ws-clawmuse",
    });

    fireEvent.click(view.getByTestId("schedule-history-edit-sched-daily"));
    expect(onEditSchedule).toHaveBeenCalledWith(SAMPLE_ROW.schedule);

    fireEvent.click(view.getByTestId("schedule-row-sched-daily"));
    expect(view.queryByTestId("schedule-history-panel-sched-daily")).toBeNull();
  });

  it("shows empty state and supports error retry in compact mobile layout", () => {
    useIsCompactMock.mockReturnValue(true);
    const refetch = vi.fn();
    useHostQueryMock.mockReturnValue({
      data: undefined,
      isPending: false,
      isFetching: false,
      isError: true,
      refetch,
    });

    const view = renderWithQueryClient(
      React.createElement(SchedulesTable, {
        rows: [SAMPLE_ROW],
        onEditSchedule: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    );

    fireEvent.click(view.getByTestId("schedule-row-sched-daily"));
    expect(view.getByTestId("schedule-history-error-sched-daily")).not.toBeNull();

    fireEvent.click(view.getByTestId("schedule-history-retry-sched-daily"));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("renders empty copy when a schedule has no execution runs yet", () => {
    currentLanguageRef.current = "en";
    useHostQueryMock.mockReturnValue({
      data: [],
      isPending: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    });

    const view = renderWithQueryClient(
      React.createElement(SchedulesTable, {
        rows: [SAMPLE_ROW],
        onEditSchedule: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    );

    fireEvent.click(view.getByTestId("schedule-row-sched-daily"));
    expect(view.getByTestId("schedule-history-empty-sched-daily").textContent).toBe("No runs yet");
  });
});
