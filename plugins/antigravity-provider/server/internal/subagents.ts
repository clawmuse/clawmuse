import { stat } from "node:fs/promises";
import path from "node:path";
import type { ProviderEvent } from "@getpaseo/plugin/server/provider";
import { resolveConversationTranscriptPath, unrefTimer } from "./data-dir.js";
import {
  extractBackgroundTaskKill,
  extractBackgroundTaskLaunch,
  extractBackgroundTaskListSnapshot,
  extractBackgroundTaskTerminalStatus,
  extractSubagentControlAction,
  extractSubagentLaunchInfo,
  extractSubagentListSnapshot,
  mapAcpToolCallTimeline,
  type SubagentControlAction,
  type SubagentLaunchInfo,
  type SubagentListEntry,
} from "./timeline.js";
import {
  cleanUserInputText,
  extractTranscriptToolResultOutput,
  isNonTerminalStepStatus,
  isWaitingStepStatus,
  JsonlTranscriptReader,
  parseSystemWakeupMessage,
  type SystemWakeupInfo,
  type TranscriptStep,
} from "./transcript.js";
import type { AcpToolCallPayload } from "./wire.js";

const POLL_INTERVAL_MS = 180;
export const MAX_SUBAGENT_DEPTH = 8;

interface PendingChildToolCall {
  payload: AcpToolCallPayload;
}

interface ChildSubagentState {
  id: string;
  parentSessionId: string;
  depth: number;
  toolCallId?: string;
  title?: string;
  description?: string;
  cwd: string;
  brainDir: string;
  reader: JsonlTranscriptReader;
  opened: boolean;
  closed: boolean;
  status: "running" | "completed" | "failed" | "canceled";
  activeTurnId: string | null;
  turnSeq: number;
  seenSteps: Set<number>;
  pendingToolCalls: PendingChildToolCall[];
  activeTasks: Map<string, { persistent: boolean; prompt?: string; timerCondition?: string }>;
  forcedTerminalState: "canceled" | "failed" | null;
  settledByListSnapshot: boolean;
  sawAnyTranscriptStep: boolean;
  pollPromise: Promise<void> | null;
}

export class SubagentManager {
  private readonly children = new Map<string, ChildSubagentState>();
  private readonly pendingReconciles = new Set<Promise<void>>();
  private deferOpens = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(
    private readonly rootSessionId: string,
    private readonly defaultCwd: string,
    private dataDir: string,
    private readonly emit: (event: ProviderEvent) => void,
  ) {}

  setDataDir(dataDir: string): void {
    this.dataDir = dataDir;
  }

  setDeferOpens(defer: boolean): void {
    this.deferOpens = defer;
  }

  hasRunning(): boolean {
    for (const child of this.children.values()) {
      if (child.status === "running") return true;
    }
    return false;
  }

  hasChild(sessionId: string): boolean {
    return this.children.has(sessionId);
  }

  private resolveLaunchDepth(parentSessionId: string): number | null {
    if (parentSessionId === this.rootSessionId) return 1;
    const parent = this.children.get(parentSessionId);
    if (!parent || parent.closed) return null;
    if (!this.deferOpens && parent.forcedTerminalState === "canceled") return null;
    if (parent.depth >= MAX_SUBAGENT_DEPTH) return null;
    return parent.depth + 1;
  }

  private createChildState(
    parentSessionId: string,
    depth: number,
    info: SubagentLaunchInfo,
  ): ChildSubagentState {
    const transcriptPath =
      info.logPath && info.logPath.endsWith(".jsonl")
        ? info.logPath
        : resolveConversationTranscriptPath(this.dataDir, info.childSessionId);
    return {
      id: info.childSessionId,
      parentSessionId,
      depth,
      ...(info.toolCallId ? { toolCallId: info.toolCallId } : {}),
      ...(info.title ? { title: info.title } : {}),
      ...(info.description ? { description: info.description } : {}),
      cwd: info.cwd || this.defaultCwd,
      brainDir: path.join(this.dataDir, "brain", info.childSessionId),
      reader: new JsonlTranscriptReader(transcriptPath),
      opened: false,
      closed: false,
      status: "running",
      activeTurnId: null,
      turnSeq: 0,
      seenSteps: new Set(),
      pendingToolCalls: [],
      activeTasks: new Map(),
      forcedTerminalState: null,
      settledByListSnapshot: false,
      sawAnyTranscriptStep: false,
      pollPromise: null,
    };
  }

  registerLaunch(parentSessionId: string, info: SubagentLaunchInfo): void {
    if (this.closed) return;
    if (info.childSessionId === this.rootSessionId) return;
    const depth = this.resolveLaunchDepth(parentSessionId);
    if (depth === null) return;
    let child = this.children.get(info.childSessionId);
    if (!child) {
      child = this.createChildState(parentSessionId, depth, info);
      this.children.set(info.childSessionId, child);
    } else {
      if (child.closed) return;
      child.forcedTerminalState = null;
      child.settledByListSnapshot = false;
      if (!child.title && info.title) child.title = info.title;
      if (!child.description && info.description) child.description = info.description;
      if (!child.toolCallId && info.toolCallId) child.toolCallId = info.toolCallId;
    }

    if (!this.deferOpens) {
      if (!this.ensureOpenedAndRunning(child)) return;
      this.ensurePollLoop();
      void this.pollChild(child, false);
    }
  }

  applyControlAction(action: SubagentControlAction): void {
    if (this.closed) return;
    if (action.kind === "send_message") {
      const child = this.children.get(action.recipientId);
      if (!child || child.closed || this.hasClosedAncestor(child)) return;
      child.forcedTerminalState = null;
      child.settledByListSnapshot = false;
      if (!this.deferOpens) {
        if (!this.ensureOpenedAndRunning(child)) return;
        this.ensurePollLoop();
        void this.pollChild(child, false);
      }
      return;
    }

    if (action.kind === "kill_all") {
      for (const child of this.children.values()) {
        this.markSubtreeCanceled(child);
      }
      return;
    }

    if (action.kind === "kill") {
      for (const id of action.conversationIds) {
        const child = this.children.get(id);
        if (child) this.markSubtreeCanceled(child);
      }
    }
  }

  reconcileActiveList(entries: readonly SubagentListEntry[]): Promise<void> {
    if (this.closed) return Promise.resolve();
    const runningIds = new Set(
      entries.filter((entry) => entry.state === "running").map((entry) => entry.conversationId),
    );
    if (this.deferOpens) {
      for (const child of this.children.values()) {
        if (!runningIds.has(child.id)) {
          child.settledByListSnapshot = true;
        }
      }
      return Promise.resolve();
    }

    const task = (async () => {
      for (const child of this.children.values()) {
        if (child.status !== "running" || runningIds.has(child.id)) continue;
        child.settledByListSnapshot = true;
        await this.pollChild(child, true);
        if (child.status !== "running" && child.forcedTerminalState !== null) continue;
        if (child.activeTurnId === null && child.status !== "running") continue;
        const finalState = child.forcedTerminalState ?? "completed";
        this.settlePendingChildTools(child, finalState === "completed" ? "completed" : "failed");
        child.activeTasks.clear();
        this.settleChild(child, finalState);
      }
    })();
    this.pendingReconciles.add(task);
    void task.finally(() => {
      this.pendingReconciles.delete(task);
    });
    return task;
  }

  settleAllRunning(state: "canceled" | "failed"): void {
    if (this.closed) return;
    for (const child of this.children.values()) {
      if (child.status !== "running") continue;
      child.forcedTerminalState = state;
      this.settlePendingChildTools(child, "failed");
      child.activeTasks.clear();
      this.settleChild(child, state);
    }
  }

  async flushDeferredOpens(replayAtRest = false): Promise<void> {
    try {
      for (const child of this.children.values()) {
        const parent = this.children.get(child.parentSessionId);
        if (parent?.forcedTerminalState === "canceled") {
          child.forcedTerminalState = "canceled";
        }
        if (!this.ensureOpened(child)) continue;
        await this.pollChild(child, replayAtRest);
        this.finalizeReplayedChild(child, replayAtRest);
      }
    } finally {
      this.deferOpens = false;
    }
    if (this.hasRunning()) {
      this.ensurePollLoop();
    }
  }

  async replayFromRootTranscript(rootTranscriptPath: string): Promise<void> {
    const reader = new JsonlTranscriptReader(rootTranscriptPath);
    const steps = await reader.readNewSteps({
      allowTrailingWithoutNewline: true,
      advancePastUnfinished: true,
    });
    this.discoverSubagentsInSteps(this.rootSessionId, steps);
    await this.flushDeferredOpens(true);
  }

  async seedBaselineFromRootTranscript(rootTranscriptPath: string): Promise<void> {
    const prevDefer = this.deferOpens;
    this.deferOpens = true;
    try {
      const rootReader = new JsonlTranscriptReader(rootTranscriptPath);
      const rootSteps = await rootReader.readNewSteps({
        allowTrailingWithoutNewline: true,
        advancePastUnfinished: true,
      });
      await this.walkBaselineTranscripts(rootSteps);
      this.finalizeBaselineChildren();
    } finally {
      this.deferOpens = prevDefer;
    }
  }

  private async walkBaselineTranscripts(rootSteps: TranscriptStep[]): Promise<void> {
    const queue: Array<{ ownerId: string; steps: TranscriptStep[] }> = [
      { ownerId: this.rootSessionId, steps: rootSteps },
    ];
    const visited = new Set<string>([this.rootSessionId]);
    while (queue.length > 0) {
      const current = queue.shift()!;
      this.discoverSubagentsInSteps(current.ownerId, current.steps, { markKilledClosed: true });
      for (const child of this.children.values()) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        const childSteps = await child.reader.readNewSteps({
          allowTrailingWithoutNewline: true,
          advancePastUnfinished: true,
        });
        for (const step of childSteps) child.seenSteps.add(step.stepIndex);
        if (childSteps.length > 0) {
          child.sawAnyTranscriptStep = true;
          queue.push({ ownerId: child.id, steps: childSteps });
        }
      }
    }
  }

  private finalizeBaselineChildren(): void {
    for (const child of this.children.values()) {
      if (this.hasClosedAncestor(child) || child.forcedTerminalState === "canceled") {
        child.closed = true;
        child.status = "canceled";
      } else if (child.status === "running") {
        child.status = "completed";
      }
    }
  }

  async handleParentWakeupSender(sender: string | undefined): Promise<void> {
    if (!sender) return;
    const child = this.children.get(sender);
    if (!child) return;
    await this.pollChild(child, true);
    if (
      child.status === "running" &&
      child.activeTasks.size === 0 &&
      child.pendingToolCalls.length === 0
    ) {
      this.settleChild(child, "completed");
    }
  }

  async settleSyntheticChildrenAfterForegroundTurn(): Promise<void> {
    if (this.pendingReconciles.size > 0) {
      await Promise.allSettled(this.pendingReconciles);
    }
    for (const child of this.children.values()) {
      if (child.status !== "running") continue;
      await this.pollChild(child, false);
      if (child.status !== "running") continue;
      if (!child.sawAnyTranscriptStep && !(await pathExists(child.brainDir))) {
        this.settleChild(child, "completed");
      }
    }
    this.stopPollLoopIfIdle();
  }

  async pollAll(allowTrailingWithoutNewline = false): Promise<void> {
    await Promise.all(
      [...this.children.values()].map((child) =>
        this.pollChild(child, allowTrailingWithoutNewline),
      ),
    );
    this.stopPollLoopIfIdle();
  }

  close(): void {
    this.closed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const closingOrder = [...this.children.values()].sort((a, b) => b.depth - a.depth);
    for (const child of closingOrder) {
      if (child.closed) continue;
      child.closed = true;
      if (child.opened) {
        this.emit({
          type: "session.closed",
          sessionId: child.id,
          ...(child.status === "failed"
            ? { error: { message: "Subagent failed", code: "PROCESS_FAILED" } }
            : {}),
        });
      }
    }
    this.children.clear();
  }

  private markSubtreeCanceled(
    target: ChildSubagentState,
    options?: { markKilledClosed?: boolean },
  ): void {
    for (const descendant of this.children.values()) {
      if (descendant.parentSessionId === target.id && descendant !== target) {
        this.markSubtreeCanceled(descendant, options);
      }
    }
    target.forcedTerminalState = "canceled";
    if (this.deferOpens) {
      if (options?.markKilledClosed) {
        target.closed = true;
        target.status = "canceled";
      }
      return;
    }
    if (target.closed) return;
    target.activeTasks.clear();
    if (target.opened) {
      this.settlePendingChildTools(target, "failed");
      this.settleChild(target, "canceled");
      target.closed = true;
      this.emit({ type: "session.closed", sessionId: target.id });
    } else {
      target.closed = true;
      target.status = "canceled";
    }
    this.stopPollLoopIfIdle();
  }

  private finalizeReplayedChild(child: ChildSubagentState, replayAtRest: boolean): void {
    if (child.forcedTerminalState !== null) {
      this.settlePendingChildTools(child, "failed");
      child.activeTasks.clear();
      this.settleChild(child, child.forcedTerminalState);
      return;
    }
    if (child.settledByListSnapshot && child.status === "running") {
      this.settlePendingChildTools(child, "completed");
      child.activeTasks.clear();
      this.settleChild(child, "completed");
      return;
    }
    if (replayAtRest && child.status === "running") {
      // A fresh agy ACP process has no live in-memory subagents from prior runs.
      const finalState = child.sawAnyTranscriptStep ? "canceled" : "completed";
      this.settlePendingChildTools(child, finalState === "canceled" ? "failed" : "completed");
      child.activeTasks.clear();
      this.settleChild(child, finalState);
    }
  }

  private emitChildToolTimeline(
    child: ChildSubagentState,
    payload: AcpToolCallPayload,
    timestamp?: string,
  ): void {
    if (!child.opened || child.closed || this.closed) return;
    for (const item of mapAcpToolCallTimeline(payload)) {
      this.emit({
        type: "timeline.item",
        sessionId: child.id,
        item,
        ...(timestamp ? { timestamp } : {}),
      });
    }
  }

  private settlePendingChildTools(
    child: ChildSubagentState,
    terminalStatus: "completed" | "failed",
  ): void {
    for (const pending of child.pendingToolCalls.splice(0)) {
      const settledPayload: AcpToolCallPayload = {
        ...pending.payload,
        status: terminalStatus,
      };
      this.emitChildToolTimeline(child, settledPayload);
    }
  }

  private hasClosedAncestor(child: ChildSubagentState): boolean {
    let parentId = child.parentSessionId;
    while (parentId !== this.rootSessionId) {
      const parent = this.children.get(parentId);
      if (!parent || parent.closed) return true;
      parentId = parent.parentSessionId;
    }
    return false;
  }

  private ensureOpened(child: ChildSubagentState): boolean {
    if (this.closed || child.closed) return false;
    if (child.opened) return true;
    if (child.parentSessionId !== this.rootSessionId) {
      const parent = this.children.get(child.parentSessionId);
      if (!parent || parent.closed || parent.depth >= MAX_SUBAGENT_DEPTH) return false;
      if (!parent.opened) {
        if (!this.deferOpens && parent.forcedTerminalState === "canceled") return false;
        if (!this.ensureOpened(parent)) return false;
      }
    }
    child.opened = true;
    this.emit({
      type: "session.opened",
      sessionId: child.id,
      parentSessionId: child.parentSessionId,
      ...(child.toolCallId ? { toolCallId: child.toolCallId } : {}),
      // Advertise subsession support below the nesting limit so the daemon accepts nested children.
      capabilities: child.depth < MAX_SUBAGENT_DEPTH ? ["session.subsession"] : [],
      restoration: "parent",
      ...(child.title ? { title: child.title } : {}),
      ...(child.description ? { description: child.description } : {}),
      cwd: child.cwd,
    });
    return true;
  }

  private ensureOpenedAndRunning(child: ChildSubagentState): boolean {
    if (!this.ensureOpened(child)) return false;
    if (!this.deferOpens && child.forcedTerminalState !== null) {
      return false;
    }
    if (child.activeTurnId === null && !this.closed && !child.closed) {
      const turnId = `subturn-${++child.turnSeq}`;
      child.activeTurnId = turnId;
      child.status = "running";
      this.emit({
        type: "session.turn",
        sessionId: child.id,
        turnId,
        state: "started",
      });
    }
    return true;
  }

  private settleChild(child: ChildSubagentState, state: "completed" | "failed" | "canceled"): void {
    if (this.closed || child.closed) return;
    if (!this.ensureOpened(child)) return;
    if (child.status === state && child.activeTurnId === null) return;
    const turnId = child.activeTurnId ?? `subturn-${++child.turnSeq}`;
    if (child.activeTurnId === null) {
      this.emit({
        type: "session.turn",
        sessionId: child.id,
        turnId,
        state: "started",
      });
    }
    child.activeTurnId = null;
    child.status = state;
    this.emit({
      type: "session.turn",
      sessionId: child.id,
      turnId,
      state,
    });
    this.stopPollLoopIfIdle();
  }

  private async pollChild(
    child: ChildSubagentState,
    allowTrailingWithoutNewline: boolean,
  ): Promise<void> {
    if (this.closed || child.closed || !child.opened) return;
    if (child.pollPromise) {
      await child.pollPromise;
      if (!allowTrailingWithoutNewline || this.closed || child.closed || !child.opened) return;
    }
    const run = (async () => {
      const steps = await child.reader.readNewSteps({ allowTrailingWithoutNewline });
      for (const step of steps) {
        if (this.closed || child.closed || !child.opened) break;
        if (!this.deferOpens && child.forcedTerminalState === "canceled") break;
        if (child.seenSteps.has(step.stepIndex)) continue;
        child.sawAnyTranscriptStep = true;
        if (shouldDeferChildTranscriptStep(step)) continue;
        child.seenSteps.add(step.stepIndex);
        this.applyChildStep(child, step);
      }
    })();
    child.pollPromise = run;
    try {
      await run;
    } finally {
      if (child.pollPromise === run) {
        child.pollPromise = null;
      }
    }
  }

  private applyChildStep(child: ChildSubagentState, step: TranscriptStep): void {
    if (step.type === "USER_INPUT") {
      this.applyChildUserStep(child, step);
      return;
    }
    const wakeup = parseSystemWakeupMessage(step);
    if (wakeup) {
      this.applyChildWakeupStep(child, step, wakeup);
      return;
    }
    if (step.type === "PLANNER_RESPONSE") {
      this.applyChildPlannerStep(child, step);
      return;
    }
    if (step.type === "GENERIC" && child.pendingToolCalls.length > 0) {
      this.applyChildGenericStep(child, step);
    }
  }

  private applyChildUserStep(child: ChildSubagentState, step: TranscriptStep): void {
    this.ensureOpenedAndRunning(child);
    const text = cleanUserInputText(step.content);
    if (!text) return;
    this.emit({
      type: "timeline.item",
      sessionId: child.id,
      item: {
        type: "user_message",
        id: `sub-user-${step.stepIndex}`,
        text,
      },
      ...(step.createdAt ? { timestamp: step.createdAt } : {}),
    });
  }

  private applyChildWakeupStep(
    child: ChildSubagentState,
    step: TranscriptStep,
    wakeup: SystemWakeupInfo,
  ): void {
    if (wakeup.allTasksAndSubagentsStopped) {
      child.activeTasks.clear();
      for (const descendant of this.children.values()) {
        if (descendant.parentSessionId === child.id && descendant !== child) {
          this.markSubtreeCanceled(descendant);
        }
      }
      return;
    }
    if (wakeup.finishedTaskId || wakeup.failedTaskId) {
      const taskId = wakeup.finishedTaskId ?? wakeup.failedTaskId!;
      const task = child.activeTasks.get(taskId);
      if (task && (!task.persistent || Boolean(wakeup.failedTaskId))) {
        child.activeTasks.delete(taskId);
      }
    } else if (wakeup.sender) {
      this.applyChildWakeupSender(child, step, wakeup.sender, wakeup.message);
    }
    this.clearChildConditionalTimers(child, wakeup);
    this.clearChildScheduleWakeupTask(child, wakeup);
    if (wakeup.sender && this.children.has(wakeup.sender)) {
      const nested = this.children.get(wakeup.sender)!;
      void this.settleNestedAfterWakeup(nested);
    }
    this.ensureOpenedAndRunning(child);
  }

  private clearChildConditionalTimers(child: ChildSubagentState, wakeup: SystemWakeupInfo): void {
    const matchedSenders = [wakeup.sender, wakeup.finishedTaskId, wakeup.failedTaskId].filter(
      (id): id is string => Boolean(id),
    );
    if (matchedSenders.length === 0) return;
    for (const [taskId, entry] of child.activeTasks) {
      if (entry.persistent || !entry.timerCondition) continue;
      if (entry.timerCondition === "any" || matchedSenders.includes(entry.timerCondition)) {
        child.activeTasks.delete(taskId);
      }
    }
  }

  private clearChildScheduleWakeupTask(child: ChildSubagentState, wakeup: SystemWakeupInfo): void {
    const isScheduleWakeup =
      wakeup.sender === "scheduler" ||
      Boolean(wakeup.sender?.includes("schedule")) ||
      (!wakeup.finishedTaskId && !wakeup.failedTaskId && !wakeup.sender);
    if (!isScheduleWakeup) return;
    let fallbackTaskId: string | null = null;
    for (const [taskId, entry] of child.activeTasks) {
      if (!taskId.startsWith("schedule:") || entry.persistent) continue;
      if (entry.prompt && wakeup.message.includes(entry.prompt)) {
        child.activeTasks.delete(taskId);
        return;
      }
      fallbackTaskId ??= taskId;
    }
    if (fallbackTaskId) {
      child.activeTasks.delete(fallbackTaskId);
    }
  }

  private applyChildWakeupSender(
    child: ChildSubagentState,
    step: TranscriptStep,
    sender: string,
    message: string,
  ): void {
    const task = child.activeTasks.get(sender);
    if (task && !task.persistent) {
      child.activeTasks.delete(sender);
      return;
    }
    if (!this.children.has(sender) && message) {
      this.ensureOpenedAndRunning(child);
      this.emit({
        type: "timeline.item",
        sessionId: child.id,
        item: {
          type: "user_message",
          id: `sub-msg-in-${step.stepIndex}`,
          text: message,
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
    }
  }

  private async settleNestedAfterWakeup(nested: ChildSubagentState): Promise<void> {
    await this.pollChild(nested, true);
    if (
      nested.status === "running" &&
      nested.activeTasks.size === 0 &&
      nested.pendingToolCalls.length === 0
    ) {
      this.settleChild(nested, "completed");
    }
  }

  private applyChildPlannerStep(child: ChildSubagentState, step: TranscriptStep): void {
    this.ensureOpenedAndRunning(child);
    if (child.pendingToolCalls.length > 0) {
      this.settlePendingChildTools(child, "failed");
    }
    this.emitChildPlannerText(child, step);

    if (step.toolCalls.length > 0) {
      this.enqueueChildToolCalls(child, step);
      return;
    }

    if (step.status === "ERROR") {
      this.emit({
        type: "timeline.item",
        sessionId: child.id,
        item: {
          type: "error",
          id: `sub-err-${step.stepIndex}`,
          message: step.error || "Subagent execution failed",
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
      this.settleChild(child, "failed");
      return;
    }

    if (
      step.status === "CANCELED" ||
      step.status === "CANCELLED" ||
      step.status === "INTERRUPTED"
    ) {
      this.settleChild(child, "canceled");
      return;
    }

    if (child.activeTasks.size === 0 && child.pendingToolCalls.length === 0) {
      this.settleChild(child, "completed");
    }
  }

  private emitChildPlannerText(child: ChildSubagentState, step: TranscriptStep): void {
    if (step.thinking?.trim()) {
      this.emit({
        type: "timeline.item",
        sessionId: child.id,
        item: {
          type: "reasoning",
          id: `sub-thought-${step.stepIndex}`,
          text: step.thinking,
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
    }
    if (step.content?.trim()) {
      this.emit({
        type: "timeline.item",
        sessionId: child.id,
        item: {
          type: "assistant_message",
          id: `sub-assistant-${step.stepIndex}`,
          text: step.content,
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
    }
  }

  private enqueueChildToolCalls(child: ChildSubagentState, step: TranscriptStep): void {
    step.toolCalls.forEach((call, index) => {
      const toolCallId = call.id ?? `sub-tool-${step.stepIndex}-${index}`;
      const payload: AcpToolCallPayload = {
        toolCallId,
        title: call.name,
        status: "in_progress",
        rawInput: call.args,
      };
      child.pendingToolCalls.push({ payload });
      this.emitChildToolTimeline(child, payload, step.createdAt);
      const action = extractSubagentControlAction(payload);
      if (action) this.applyControlAction(action);
    });
  }

  private applyChildGenericStep(child: ChildSubagentState, step: TranscriptStep): void {
    const next = child.pendingToolCalls.shift()!;
    const output = extractTranscriptToolResultOutput(step);
    const isFailed = step.status === "ERROR";
    const updatedPayload: AcpToolCallPayload = {
      ...next.payload,
      status: isFailed ? "failed" : "completed",
      ...(output !== undefined ? { rawOutput: isFailed ? { error: output } : { output } } : {}),
    };
    this.emitChildToolTimeline(child, updatedPayload, step.createdAt);

    const nestedLaunch = extractSubagentLaunchInfo(updatedPayload, child.cwd);
    if (nestedLaunch) {
      this.registerLaunch(child.id, nestedLaunch);
    }
    const listSnapshot = extractSubagentListSnapshot(updatedPayload);
    if (listSnapshot) {
      void this.reconcileActiveList(listSnapshot);
    }
    const bgLaunch = extractBackgroundTaskLaunch(updatedPayload);
    if (bgLaunch) {
      child.activeTasks.set(bgLaunch.taskId, {
        persistent: bgLaunch.persistent,
        ...(bgLaunch.prompt ? { prompt: bgLaunch.prompt } : {}),
        ...(bgLaunch.timerCondition ? { timerCondition: bgLaunch.timerCondition } : {}),
      });
    }
    const killedTask = extractBackgroundTaskKill(updatedPayload);
    if (killedTask) {
      child.activeTasks.delete(killedTask);
    }
    const terminalStatusTask = extractBackgroundTaskTerminalStatus(updatedPayload);
    if (terminalStatusTask) {
      child.activeTasks.delete(terminalStatusTask);
    }
    const taskListSnapshot = extractBackgroundTaskListSnapshot(updatedPayload);
    if (taskListSnapshot) {
      this.reconcileChildActiveTasks(child, taskListSnapshot);
    }
  }

  private reconcileChildActiveTasks(
    child: ChildSubagentState,
    runningTaskIds: readonly string[],
  ): void {
    const runningSet = new Set(runningTaskIds);
    for (const taskId of child.activeTasks.keys()) {
      if (runningSet.has(taskId)) continue;
      if (taskId.startsWith("schedule:") && runningSet.size > 0) continue;
      child.activeTasks.delete(taskId);
    }
  }

  private discoverSubagentsInSteps(
    parentSessionId: string,
    steps: TranscriptStep[],
    options?: { markKilledClosed?: boolean },
  ): void {
    const pending: AcpToolCallPayload[] = [];
    for (const step of steps) {
      if (shouldDeferChildTranscriptStep(step)) continue;
      if (step.type === "PLANNER_RESPONSE" && step.toolCalls.length > 0) {
        this.enqueueDiscoveryToolCalls(step, pending, options);
      } else if (step.type === "GENERIC" && pending.length > 0) {
        this.applyDiscoveryToolResult(parentSessionId, pending.shift()!, step);
      }
    }
  }

  private enqueueDiscoveryToolCalls(
    step: TranscriptStep,
    pending: AcpToolCallPayload[],
    options?: { markKilledClosed?: boolean },
  ): void {
    step.toolCalls.forEach((call, index) => {
      const payload: AcpToolCallPayload = {
        toolCallId: call.id ?? `replay-tool-${step.stepIndex}-${index}`,
        title: call.name,
        status: "in_progress",
        rawInput: call.args,
      };
      pending.push(payload);
      const control = extractSubagentControlAction(payload);
      if (control) this.applyDiscoveryControlAction(control, options);
    });
  }

  private applyDiscoveryControlAction(
    action: SubagentControlAction,
    options?: { markKilledClosed?: boolean },
  ): void {
    if (action.kind === "kill_all") {
      for (const child of this.children.values()) {
        this.markSubtreeCanceled(child, options);
      }
      return;
    }
    if (action.kind === "kill") {
      for (const id of action.conversationIds) {
        const child = this.children.get(id);
        if (child) this.markSubtreeCanceled(child, options);
      }
      return;
    }
    this.applyControlAction(action);
  }

  private applyDiscoveryToolResult(
    parentSessionId: string,
    prev: AcpToolCallPayload,
    step: TranscriptStep,
  ): void {
    const output = extractTranscriptToolResultOutput(step);
    const completed: AcpToolCallPayload = {
      ...prev,
      status: step.status === "ERROR" ? "failed" : "completed",
      ...(output !== undefined ? { rawOutput: { output } } : {}),
    };
    const launch = extractSubagentLaunchInfo(completed, this.defaultCwd);
    if (launch) {
      this.registerLaunch(parentSessionId, launch);
    }
    const listSnapshot = extractSubagentListSnapshot(completed);
    if (listSnapshot) {
      void this.reconcileActiveList(listSnapshot);
    }
  }

  private ensurePollLoop(): void {
    if (this.pollTimer || this.closed) return;
    const timer = setInterval(() => {
      void this.pollAll(false);
    }, POLL_INTERVAL_MS);
    unrefTimer(timer);
    this.pollTimer = timer;
  }

  private stopPollLoopIfIdle(): void {
    if (!this.hasRunning() && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

function shouldDeferChildTranscriptStep(step: TranscriptStep): boolean {
  if (step.type === "PLANNER_RESPONSE" && isNonTerminalStepStatus(step.status)) {
    return true;
  }
  if (step.type === "GENERIC" && isWaitingStepStatus(step.status)) {
    return true;
  }
  return false;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}
