/*
 * Ported from Cindy (https://github.com/makecindy/cindy, Apache-2.0):
 * packages/maker-core/src/agents/acp/generation-timing.ts and the usage normalization helpers
 * from packages/maker-core/src/agents/acp/protocol.ts.
 */
import type { ProviderTokenSpeed } from "./provider.js";
import {
  CalibratedTokenSpeedMeter,
  CLAUDE_SUMMARY_LEAD_TOKENS,
  CLAUDE_THINKING_SUMMARY_SCALE,
  estimateWordTokens,
  type CalibratedTokenSpeedSnapshot,
} from "./calibrated-token-speed.js";

const ACP_GENERATION_HEARTBEAT_MS = 5_000;
const ACP_GENERATION_SUSPEND_GAP_MS = 30_000;
const ACP_SAME_STEP_TOOL_CONTINUATION_GAP_MS = 500;

export interface AcpRequestUsage {
  outputTokens: number;
  thoughtTokens?: number;
  durationMs?: number;
}

export interface AcpRawTurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

export interface AcpNormalizedTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  thoughtTokens?: number;
}

export type AcpToolCallStatus = "pending" | "in_progress" | "completed" | "failed";

export function isAcpSummarizedThinkingModel(model?: string | null): boolean {
  if (!model) return false;
  return (
    /claude/i.test(model) ||
    /gemini/i.test(model) ||
    /(?:^|\/)(?:gpt-(?!image)[56]|codex-gpt|o[134](?:-|$))/i.test(model)
  );
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function classifyAcpUsageAccounting(raw: AcpRawTurnUsage): {
  input: number;
  output: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  thought: number | null;
  inputIncludesCache: boolean;
  outputExcludesThought: boolean;
} | null {
  const output = tokenCount(raw.outputTokens);
  if (output === null) return null;
  const input = tokenCount(raw.inputTokens) ?? 0;
  const cacheReadTokens =
    tokenCount(raw.cachedReadTokens) ?? tokenCount(raw.cachedInputTokens) ?? 0;
  const cacheCreationTokens = tokenCount(raw.cachedWriteTokens) ?? 0;
  const cached = cacheReadTokens + cacheCreationTokens;
  const thought = tokenCount(raw.thoughtTokens) ?? tokenCount(raw.reasoningTokens);
  const thoughtTokens = thought ?? 0;
  const totalTokens = tokenCount(raw.totalTokens);
  const base = input + output;
  const includesReasoning = (withoutThought: number) =>
    thoughtTokens <= output && totalTokens === withoutThought;
  const excludesReasoning = (withoutThought: number) =>
    thoughtTokens > 0 && totalTokens === withoutThought + thoughtTokens;
  const cacheCanBeIncluded = cached > 0 && cached <= input;
  const separateCacheMatches = includesReasoning(base + cached) || excludesReasoning(base + cached);
  const inputIncludesCache =
    cacheCanBeIncluded &&
    !separateCacheMatches &&
    (includesReasoning(base) || excludesReasoning(base));
  const outputExcludesThought =
    excludesReasoning(inputIncludesCache ? base : base + cached) &&
    !includesReasoning(base + cached) &&
    !(cacheCanBeIncluded && includesReasoning(base));
  return {
    input,
    output,
    cacheReadTokens,
    cacheCreationTokens,
    thought,
    inputIncludesCache,
    outputExcludesThought,
  };
}

/**
 * Classifies whether an ACP `PromptResponse.usage` block already includes cached tokens inside
 * `inputTokens` and whether `outputTokens` excludes `thoughtTokens` / `reasoningTokens` (checked
 * against `totalTokens` when present).
 */
export function normalizeAcpTurnUsage(
  raw: AcpRawTurnUsage | undefined,
): AcpNormalizedTurnUsage | undefined {
  if (!raw) return undefined;
  const classified = classifyAcpUsageAccounting(raw);
  if (!classified) return undefined;
  const cached = classified.cacheReadTokens + classified.cacheCreationTokens;
  const thoughtTokens = classified.thought ?? 0;
  const effectiveOutput = classified.outputExcludesThought
    ? classified.output + thoughtTokens
    : classified.output;
  return {
    inputTokens: classified.inputIncludesCache
      ? Math.max(0, classified.input - cached)
      : classified.input,
    outputTokens: effectiveOutput,
    cacheReadTokens: classified.cacheReadTokens,
    cacheCreationTokens: classified.cacheCreationTokens,
    ...(classified.thought !== null
      ? { thoughtTokens: Math.min(effectiveOutput, classified.thought) }
      : {}),
  };
}

function createAcpSpeedMeter(
  model?: string | null,
  publishIntervalMs?: number,
): CalibratedTokenSpeedMeter {
  const summarized = isAcpSummarizedThinkingModel(model);
  const isClaude = Boolean(model && /claude/i.test(model));
  const base = {
    estimate: estimateWordTokens,
    ...(publishIntervalMs !== undefined ? { publishIntervalMs } : {}),
  };
  if (isClaude) {
    return new CalibratedTokenSpeedMeter({
      ...base,
      summaryLeadTokens: CLAUDE_SUMMARY_LEAD_TOKENS,
      thinkingScale: CLAUDE_THINKING_SUMMARY_SCALE,
      summarizedThinking: true,
    });
  }
  if (summarized) {
    return new CalibratedTokenSpeedMeter({ ...base, summarizedThinking: true });
  }
  return new CalibratedTokenSpeedMeter({
    ...base,
    thinkingScale: 1,
    summarizedThinking: false,
  });
}

function toProviderTokenSpeed(
  snapshot: CalibratedTokenSpeedSnapshot | undefined,
): ProviderTokenSpeed | undefined {
  if (!snapshot) return undefined;
  return {
    rate: snapshot.rate,
    average: snapshot.average,
    tokens: snapshot.tokens,
    elapsedMs: snapshot.elapsedMs,
    streaming: snapshot.streaming,
    ...(snapshot.peak !== undefined ? { peak: snapshot.peak } : {}),
  };
}

export class AcpGenerationTiming {
  private readonly now: () => number;
  private readonly onInvalidated: () => void;
  private readonly publishIntervalMs: number | undefined;
  private model: string;
  private meter: CalibratedTokenSpeedMeter;

  private active = false;
  private reliable = true;
  private requestStartedAt = 0;
  private unsettledActiveWallMs = 0;
  private pauseStartedAt: number | null = null;
  private settledRequestOutput = 0;
  private settledRequestCount = 0;
  private settledRequestThoughtTokens = 0;
  private allSettledRequestsReportedThought = true;
  private stepStreamed = false;
  private stepSettledByRequestUsage = false;
  private stepPairedByContinuation = false;
  private currentStepUnstreamed = false;
  private unpairedSteps = 0;
  private lastToolBoundaryAt: number | null = null;
  private lastToolStepPaired = false;
  private interactionContinuedToolBatch = false;
  private lastUnpairedStep: { wallEnd: number; requestWallMs: number } | null = null;
  private publishedSpeed = false;
  private hadLiveRate = false;

  private readonly pendingToolIds = new Set<string>();
  private readonly settledToolIds = new Set<string>();
  private readonly pendingInteractionIds = new Set<string>();

  private heartbeatAt: number | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    options: {
      model?: string | null;
      now?: () => number;
      onInvalidated?: () => void;
      publishIntervalMs?: number;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.onInvalidated = options.onInvalidated ?? (() => {});
    this.publishIntervalMs = options.publishIntervalMs;
    this.model = options.model ?? "";
    this.meter = createAcpSpeedMeter(this.model, this.publishIntervalMs);
  }

  get settledOutputTokens(): number {
    return this.settledRequestOutput;
  }

  setModel(model: string | null | undefined): void {
    const normalized = model ?? "";
    if (normalized === this.model) return;
    this.model = normalized;
    if (!this.active) {
      this.meter = createAcpSpeedMeter(normalized, this.publishIntervalMs);
      return;
    }
    const summarized = isAcpSummarizedThinkingModel(normalized);
    if (normalized && /claude/i.test(normalized)) {
      this.meter.assumeThinkingSummaryScale(CLAUDE_THINKING_SUMMARY_SCALE, true);
    } else if (summarized) {
      this.meter.setSummarizedThinking(true);
    } else {
      this.meter.assumeThinkingSummaryScale(1, false);
    }
  }

  beginTurn(now = this.now()): void {
    this.stopHeartbeat();
    this.meter.reset();
    this.active = true;
    this.reliable = true;
    this.requestStartedAt = now;
    this.unsettledActiveWallMs = 0;
    this.pauseStartedAt = null;
    this.settledRequestOutput = 0;
    this.settledRequestCount = 0;
    this.settledRequestThoughtTokens = 0;
    this.allSettledRequestsReportedThought = true;
    this.stepStreamed = false;
    this.stepSettledByRequestUsage = false;
    this.stepPairedByContinuation = false;
    this.currentStepUnstreamed = false;
    this.unpairedSteps = 0;
    this.lastToolBoundaryAt = null;
    this.lastToolStepPaired = false;
    this.interactionContinuedToolBatch = false;
    this.lastUnpairedStep = null;
    this.publishedSpeed = false;
    this.hadLiveRate = false;
    this.pendingToolIds.clear();
    this.settledToolIds.clear();
    this.pendingInteractionIds.clear();
    this.startHeartbeat(now);
  }

  invalidate(): void {
    this.reliable = false;
    this.meter.invalidate();
    this.stopHeartbeat();
  }

  observeChunk(kind: "visible" | "thinking", text: string, now = this.now()): boolean {
    if (!this.active || !text) return false;
    this.sampleClock(now);
    if (!this.reliable) return false;
    if (this.pendingInteractionIds.size > 0) return false;
    if (this.pendingToolIds.size > 0) {
      for (const toolId of this.pendingToolIds) this.settledToolIds.add(toolId);
      this.pendingToolIds.clear();
      this.closeToolPauseBoundary(now, false);
    }
    this.ensureHeartbeat(now);
    this.lastToolBoundaryAt = null;
    this.lastToolStepPaired = false;
    this.lastUnpairedStep = null;
    this.stepStreamed = true;
    this.stepSettledByRequestUsage = false;
    this.stepPairedByContinuation = false;
    this.currentStepUnstreamed = false;
    const due = this.meter.recordDelta(text, now, kind);
    const firstLive = !this.hadLiveRate && this.meter.hasLiveRate;
    if (firstLive) this.hadLiveRate = true;
    if (!due && !firstLive) return false;
    const snapshot = this.meter.snapshot(now);
    if (!snapshot) return false;
    this.publishedSpeed = true;
    return true;
  }

  observeToolCall(
    toolCallId: string,
    status: AcpToolCallStatus | undefined,
    now = this.now(),
  ): boolean {
    if (!this.active || !toolCallId) return false;
    this.sampleClock(now);
    const terminal = status === "completed" || status === "failed";
    if (terminal) {
      const wasPending = this.pendingToolIds.delete(toolCallId);
      this.settledToolIds.add(toolCallId);
      if (wasPending && !this.isPaused()) {
        this.closeToolPauseBoundary(now, true);
        this.startHeartbeat(now);
      }
      return false;
    }
    if (this.pendingToolIds.has(toolCallId) || this.settledToolIds.has(toolCallId)) return false;
    if (!this.isPaused()) {
      const continuation = this.isWithinSameStepToolGap(now);
      if (!continuation) {
        this.lastUnpairedStep = null;
        if (!this.stepSettledByRequestUsage) {
          this.unsettledActiveWallMs += Math.max(0, now - this.requestStartedAt);
        }
      }
      this.lastToolBoundaryAt = null;
      if (!this.stepStreamed && !this.stepSettledByRequestUsage) {
        if (continuation) {
          this.stepPairedByContinuation = true;
        } else {
          this.lastToolStepPaired = false;
          this.currentStepUnstreamed = true;
        }
      } else {
        this.lastToolStepPaired = false;
      }
      this.meter.pause(now);
      this.pauseStartedAt = now;
      this.stopHeartbeat();
      this.pendingToolIds.add(toolCallId);
      return this.publishedSpeed && this.reliable;
    }
    this.pendingToolIds.add(toolCallId);
    return false;
  }

  pauseInteraction(id: string, now = this.now()): boolean {
    if (!this.active || !id || this.pendingInteractionIds.has(id)) return false;
    this.sampleClock(now);
    const wasIdle = !this.isPaused();
    this.pendingInteractionIds.add(id);
    if (!wasIdle) return false;
    this.interactionContinuedToolBatch = this.isWithinSameStepToolGap(now);
    if (!this.interactionContinuedToolBatch) {
      this.unsettledActiveWallMs += Math.max(0, now - this.requestStartedAt);
    }
    this.meter.pause(now);
    this.pauseStartedAt = now;
    this.stopHeartbeat();
    return this.publishedSpeed && this.reliable;
  }

  resumeInteraction(id: string, now = this.now()): void {
    if (!this.active || !this.pendingInteractionIds.delete(id)) return;
    if (!this.isPaused()) {
      this.pauseStartedAt = null;
      this.requestStartedAt = now;
      if (this.interactionContinuedToolBatch) {
        this.lastToolBoundaryAt = now;
        this.interactionContinuedToolBatch = false;
      }
      this.startHeartbeat(now);
    }
  }

  resumeAllInteractions(now = this.now()): void {
    if (!this.active || this.pendingInteractionIds.size === 0) return;
    for (const id of Array.from(this.pendingInteractionIds)) {
      this.resumeInteraction(id, now);
    }
  }

  observeRequestUsage(requestUsage: AcpRequestUsage, now = this.now()): boolean {
    if (!this.active) return false;
    this.sampleClock(now);
    if (!this.reliable) return false;
    if (!Number.isFinite(requestUsage.outputTokens) || requestUsage.outputTokens <= 0) return false;
    const outputTokens = Math.floor(requestUsage.outputTokens);
    const settlingLastUnpaired = this.isSettlingLastUnpairedStep();
    const nextTotal = this.settledRequestOutput + outputTokens;
    const wallEnd = settlingLastUnpaired
      ? this.lastUnpairedStep!.wallEnd
      : (this.pauseStartedAt ?? now);
    const requestWallMs = this.resolveRequestWallMs(settlingLastUnpaired, wallEnd);
    const server =
      requestUsage.durationMs !== undefined
        ? { tokens: outputTokens, ms: requestUsage.durationMs }
        : undefined;
    this.meter.settle(nextTotal, wallEnd, requestUsage.thoughtTokens, requestWallMs, server);
    this.recordSettledRequestCounters(nextTotal, requestUsage.thoughtTokens);
    this.updateStepStateAfterRequestUsage(settlingLastUnpaired, now);
    const snapshot = this.meter.snapshot(now);
    if (!snapshot) return false;
    this.publishedSpeed = true;
    return true;
  }

  private isSettlingLastUnpairedStep(): boolean {
    return (
      !this.stepStreamed &&
      !this.stepSettledByRequestUsage &&
      this.lastUnpairedStep !== null &&
      (!this.isPaused() || this.stepPairedByContinuation)
    );
  }

  private resolveRequestWallMs(settlingLastUnpaired: boolean, wallEnd: number): number {
    if (settlingLastUnpaired) return this.lastUnpairedStep!.requestWallMs;
    const openMs = this.isPaused() ? 0 : Math.max(0, wallEnd - this.requestStartedAt);
    return this.unsettledActiveWallMs + openMs;
  }

  private recordSettledRequestCounters(nextTotal: number, thoughtTokens: number | undefined): void {
    this.settledRequestOutput = nextTotal;
    this.settledRequestCount += 1;
    if (thoughtTokens !== undefined) {
      this.settledRequestThoughtTokens += thoughtTokens;
    } else {
      this.allSettledRequestsReportedThought = false;
    }
  }

  private updateStepStateAfterRequestUsage(settlingLastUnpaired: boolean, now: number): void {
    if (settlingLastUnpaired) {
      this.unsettledActiveWallMs = Math.max(
        0,
        this.unsettledActiveWallMs - this.lastUnpairedStep!.requestWallMs,
      );
      this.unpairedSteps = Math.max(0, this.unpairedSteps - 1);
      this.lastUnpairedStep = null;
      this.lastToolStepPaired = true;
      if (this.isPaused()) {
        this.stepSettledByRequestUsage = true;
        this.currentStepUnstreamed = false;
      }
      return;
    }
    if (this.stepSettledByRequestUsage && this.unpairedSteps > 0) {
      this.unpairedSteps -= 1;
    }
    this.unsettledActiveWallMs = 0;
    this.lastUnpairedStep = null;
    this.lastToolBoundaryAt = null;
    this.lastToolStepPaired = false;
    this.stepSettledByRequestUsage = true;
    this.stepPairedByContinuation = false;
    this.currentStepUnstreamed = false;
    this.stepStreamed = false;
    if (!this.isPaused()) {
      this.requestStartedAt = now;
    }
  }

  finishTurn(rawUsage?: AcpRawTurnUsage | null, now = this.now()): ProviderTokenSpeed | undefined {
    const wasActive = this.active;
    this.sampleClock(now);
    this.stopHeartbeat();
    const hadUnpaired = this.hasUnpairedSteps();

    if (!wasActive || !this.reliable) {
      this.meter.invalidate();
      this.active = false;
      return undefined;
    }

    const normalized = rawUsage ? normalizeAcpTurnUsage(rawUsage) : undefined;
    const finalOutput = normalized?.outputTokens;
    const thoughtTokens = normalized?.thoughtTokens;

    if (finalOutput !== undefined && finalOutput > this.settledRequestOutput && !hadUnpaired) {
      const stepThought = this.resolveFinalThoughtTokens(thoughtTokens);
      const requestWallMs =
        this.unsettledActiveWallMs +
        (this.isPaused() ? 0 : Math.max(0, now - this.requestStartedAt));
      this.meter.settle(finalOutput, now, stepThought, requestWallMs);
      this.unsettledActiveWallMs = 0;
      this.settledRequestOutput = finalOutput;
    } else if (this.settledRequestCount > 0 && this.stepStreamed) {
      this.meter.finishUnreportedRequest(now);
    }

    this.meter.stop(hadUnpaired ? undefined : finalOutput, now);
    this.active = false;
    return this.snapshot(now);
  }

  snapshot(now = this.now()): ProviderTokenSpeed | undefined {
    if (!this.reliable) return undefined;
    return toProviderTokenSpeed(this.meter.snapshot(now));
  }

  dispose(): void {
    this.stopHeartbeat();
    this.active = false;
  }

  private isPaused(): boolean {
    return this.pendingToolIds.size > 0 || this.pendingInteractionIds.size > 0;
  }

  private currentStepIsUnpaired(): boolean {
    return (
      this.currentStepUnstreamed &&
      !this.stepSettledByRequestUsage &&
      !this.stepPairedByContinuation
    );
  }

  private hasUnpairedSteps(): boolean {
    return this.unpairedSteps > 0 || this.currentStepIsUnpaired();
  }

  private isWithinSameStepToolGap(now: number): boolean {
    return (
      !this.stepStreamed &&
      !this.stepSettledByRequestUsage &&
      this.lastToolBoundaryAt !== null &&
      now >= this.lastToolBoundaryAt &&
      now - this.lastToolBoundaryAt < ACP_SAME_STEP_TOOL_CONTINUATION_GAP_MS
    );
  }

  private closeToolPauseBoundary(now: number, allowContinuation: boolean): void {
    const wasUnpaired = this.currentStepIsUnpaired();
    if (wasUnpaired) {
      this.unpairedSteps += 1;
      this.lastUnpairedStep = {
        wallEnd: this.pauseStartedAt ?? now,
        requestWallMs: this.unsettledActiveWallMs,
      };
    } else if (!this.stepPairedByContinuation || this.stepSettledByRequestUsage) {
      this.lastUnpairedStep = null;
    }
    const stepPaired = this.stepPairedByContinuation
      ? this.lastToolStepPaired || this.stepSettledByRequestUsage
      : !wasUnpaired;
    this.lastToolStepPaired = allowContinuation && stepPaired;
    this.lastToolBoundaryAt = allowContinuation ? now : null;
    this.interactionContinuedToolBatch = false;
    this.stepStreamed = false;
    this.stepSettledByRequestUsage = false;
    this.stepPairedByContinuation = false;
    this.currentStepUnstreamed = false;
    this.pauseStartedAt = null;
    this.requestStartedAt = now;
  }

  private resolveFinalThoughtTokens(turnThoughtTokens: number | undefined): number | undefined {
    if (turnThoughtTokens === undefined) return undefined;
    if (this.settledRequestCount === 0) return turnThoughtTokens;
    if (this.allSettledRequestsReportedThought) {
      return Math.max(0, turnThoughtTokens - this.settledRequestThoughtTokens);
    }
    return undefined;
  }

  private sampleClock(now: number): void {
    if (!this.reliable) return;
    if (this.heartbeatAt !== null) {
      if (
        now < this.heartbeatAt ||
        now - this.heartbeatAt > ACP_GENERATION_HEARTBEAT_MS + ACP_GENERATION_SUSPEND_GAP_MS
      ) {
        this.reliable = false;
        this.meter.invalidate();
        this.stopHeartbeat();
        if (this.active && this.publishedSpeed) this.onInvalidated();
        return;
      }
      this.heartbeatAt = now;
    }
  }

  private ensureHeartbeat(now: number): void {
    if (this.heartbeatTimer !== null || !this.reliable) return;
    this.startHeartbeat(now);
  }

  private startHeartbeat(now: number): void {
    this.stopHeartbeat();
    if (!this.reliable) return;
    this.heartbeatAt = now;
    const timer = setInterval(() => this.sampleClock(this.now()), ACP_GENERATION_HEARTBEAT_MS);
    timer.unref?.();
    this.heartbeatTimer = timer;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.heartbeatAt = null;
  }
}
