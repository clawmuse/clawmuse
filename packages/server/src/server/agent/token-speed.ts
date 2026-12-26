/*
 * Ported from Cindy (https://github.com/makecindy/cindy, Apache-2.0):
 * - CalibratedTokenSpeedMeter (shared via @getpaseo/plugin/internal/token-speed)
 * - TokenSpeedMeter (with burst guard, sub-second floor, peak tracking, paused streaming state)
 * - UsageTokenSpeedMeter (with paired source deltas, unpaired zero-duration guard, peak tracking)
 *
 * Paseo change: PUBLISH_INTERVAL_MS is 1s instead of 250ms. Each refresh is a `usage_updated`
 * event, which re-broadcasts the whole agent state to every client.
 */
export {
  CalibratedTokenSpeedMeter,
  CLAUDE_SUMMARY_LEAD_TOKENS,
  CLAUDE_THINKING_SUMMARY_SCALE,
  CLAUDE_TOOL_CALL_OVERHEAD_TOKENS,
  estimateStreamTokens,
  estimateWordTokens,
  type CalibratedTokenSpeedSnapshot,
  type SpeedCalibrationReport,
  type SpeedDeltaKind,
  type TokenSpeedMeterOptions,
} from "@getpaseo/plugin/internal/token-speed";

const WINDOW_MS = 1_000;
const MIN_SPAN_MS = 100;
const MAX_VALID_TPS = 10_000;
const MIN_VALID_DURATION_MS = 1_000;
const MIN_WINDOW_TOKENS = 5;
const COMPACTION_THRESHOLD = 5_000;
const PUBLISH_INTERVAL_MS = 1_000;
const TOKEN_REGEX = /\w+|[^\s\w]/g;

export interface TokenSpeedSnapshot {
  /** Sliding-window rate while streaming; final average once paused or stopped. */
  rate: number;
  /** Tokens / elapsed generation time (0 under 1s). */
  average: number;
  tokens: number;
  /** Generation time excluding tool pauses. */
  elapsedMs: number;
  streaming: boolean;
  /** Highest measured live or per-request reading of the turn. */
  peak?: number;
}

export function estimateDeltaTokens(text: string): number {
  return text ? (text.match(TOKEN_REGEX)?.length ?? 0) : 0;
}

export class TokenSpeedMeter {
  private started = false;
  private streaming = false;
  private paused = false;
  private tokenCount = 0;
  private startTime = 0;
  private endTime = 0;
  private startPause = 0;
  private pausedMs = 0;
  private resumedAt = 0;
  private tps = 0;
  private peak = 0;
  private events: { time: number; tokens: number }[] = [];
  private windowStartIndex = 0;
  private lastPublishAt = -Infinity;
  private invalid = false;

  reset(): void {
    this.started = false;
    this.streaming = false;
    this.paused = false;
    this.tokenCount = 0;
    this.startTime = 0;
    this.endTime = 0;
    this.pausedMs = 0;
    this.resumedAt = 0;
    this.tps = 0;
    this.peak = 0;
    this.events = [];
    this.windowStartIndex = 0;
    this.lastPublishAt = -Infinity;
    this.invalid = false;
  }

  invalidate(): void {
    this.invalid = true;
  }

  start(now = Date.now()): void {
    if (this.started) {
      this.resume(now);
      return;
    }
    this.started = true;
    this.streaming = true;
    this.startTime = now;
    this.endTime = now;
    this.resumedAt = now;
  }

  recordDelta(text: string, now = Date.now()): boolean {
    this.start(now);
    if (!this.streaming) return false;
    const tokens = estimateDeltaTokens(text);
    if (tokens <= 0) return false;
    this.tokenCount += tokens;

    const lastTime =
      this.events.length > 0 ? this.events[this.events.length - 1].time : this.startTime;
    const deltaSpan = Math.max(0, now - Math.max(lastTime, this.resumedAt));
    let arrivalSpan = 1;
    if (deltaSpan > 0) {
      arrivalSpan = deltaSpan;
    } else if (tokens < MIN_WINDOW_TOKENS) {
      arrivalSpan = MIN_SPAN_MS;
    }
    if ((tokens * 1_000) / arrivalSpan > MAX_VALID_TPS) {
      this.windowStartIndex = this.events.length;
      this.resumedAt = now;
      if (now - this.lastPublishAt < PUBLISH_INTERVAL_MS) return false;
      this.lastPublishAt = now;
      return true;
    }

    this.events.push({ time: now, tokens });
    if (this.windowStartIndex >= COMPACTION_THRESHOLD) {
      this.events.splice(0, this.windowStartIndex - 1);
      this.windowStartIndex = 1;
    }
    const tps = this.windowTps(now);
    if (tps !== undefined) {
      this.tps = tps;
      this.peak = Math.max(this.peak, tps);
    }
    if (now - this.lastPublishAt < PUBLISH_INTERVAL_MS) return false;
    this.lastPublishAt = now;
    return true;
  }

  pause(now = Date.now()): void {
    if (!this.streaming || this.paused) return;
    this.paused = true;
    this.startPause = now;
  }

  private resume(now: number): void {
    if (!this.streaming || !this.paused) return;
    this.paused = false;
    this.pausedMs += now - this.startPause;
    this.resumedAt = now;
    this.windowStartIndex = this.events.length;
  }

  stop(realOutputTokens?: number, now = Date.now()): void {
    if (this.streaming) {
      this.streaming = false;
      this.endTime = this.paused ? this.startPause : now;
      this.events = [];
      this.windowStartIndex = 0;
    }
    if (
      realOutputTokens !== undefined &&
      Number.isFinite(realOutputTokens) &&
      realOutputTokens > 0
    ) {
      this.tokenCount = realOutputTokens;
    }
  }

  snapshot(now = Date.now()): TokenSpeedSnapshot | undefined {
    if (!this.started || this.invalid || this.tokenCount <= 0) return undefined;
    const elapsedMs = this.elapsedMs(now);
    const average = elapsedMs >= MIN_VALID_DURATION_MS ? (this.tokenCount * 1_000) / elapsedMs : 0;
    const isStreaming = this.streaming && !this.paused;
    return {
      rate: isStreaming ? this.tps : average,
      average,
      tokens: Math.round(this.tokenCount),
      elapsedMs,
      streaming: isStreaming,
      ...(this.peak > 0 ? { peak: this.peak } : {}),
    };
  }

  private elapsedMs(now: number): number {
    if (!this.started) return 0;
    let end = now;
    if (!this.streaming) end = this.endTime;
    else if (this.paused) end = this.startPause;
    return Math.max(0, end - this.startTime - this.pausedMs);
  }

  private windowTps(now: number): number | undefined {
    const windowStart = now - WINDOW_MS;
    while (
      this.windowStartIndex < this.events.length &&
      this.events[this.windowStartIndex].time < windowStart
    ) {
      this.windowStartIndex += 1;
    }
    if (this.windowStartIndex >= this.events.length) return undefined;
    let windowTokens = 0;
    for (let i = this.windowStartIndex; i < this.events.length; i += 1) {
      windowTokens += this.events[i].tokens;
    }
    if (windowTokens < MIN_WINDOW_TOKENS) return undefined;
    const previous =
      this.windowStartIndex > 0 ? this.events[this.windowStartIndex - 1].time : this.startTime;
    const spanStart = Math.max(previous, this.resumedAt);
    const span = now - spanStart;
    if ((1_000 * windowTokens) / Math.max(span, 1) > MAX_VALID_TPS) {
      this.windowStartIndex = this.events.length;
      this.resumedAt = now;
      return undefined;
    }
    if (span < MIN_SPAN_MS) return undefined;
    return (1_000 * windowTokens) / span;
  }
}

/**
 * Codex streams reasoning summaries, not all generated tokens. Measure accepted
 * provider usage against its paired generation clock instead of counting text.
 * Smooth the last three intervals by time, never by averaging their rates.
 */
export class UsageTokenSpeedMeter {
  private tokens = 0;
  private elapsedMs = 0;
  private peak = 0;
  private source = { tokens: 0, elapsedMs: 0 };
  private baseline = { tokens: 0, elapsedMs: 0 };
  private intervals: { tokens: number; elapsedMs: number }[] = [];
  private streaming = true;
  private invalid = false;
  private paired = true;
  private observed = false;

  reset(): void {
    this.tokens = 0;
    this.elapsedMs = 0;
    this.peak = 0;
    this.intervals = [];
    this.source = { tokens: 0, elapsedMs: 0 };
    this.baseline = { tokens: 0, elapsedMs: 0 };
    this.streaming = true;
    this.invalid = false;
    this.paired = true;
    this.observed = false;
  }

  invalidate(): void {
    this.invalid = true;
  }

  recordUsage(tokens: number, elapsedMs: number): void {
    if (this.invalid || !this.streaming) return;
    if (
      !Number.isFinite(tokens) ||
      !Number.isFinite(elapsedMs) ||
      tokens < this.source.tokens ||
      elapsedMs < this.source.elapsedMs
    ) {
      this.invalidate();
      return;
    }
    if (tokens === this.source.tokens) return;
    const tokenDelta = tokens - this.source.tokens;
    const durationDelta = elapsedMs - this.source.elapsedMs;
    this.source = { tokens, elapsedMs };
    if (durationDelta === 0) {
      this.paired = false;
      this.intervals = [];
      this.baseline = { tokens: this.tokens, elapsedMs: this.elapsedMs };
      return;
    }
    this.paired = true;
    this.observed = true;
    this.tokens += tokenDelta;
    this.elapsedMs += durationDelta;
    const duration = this.elapsedMs - this.baseline.elapsedMs;
    if (duration < 1_000) return;
    this.intervals.push({ tokens: this.tokens - this.baseline.tokens, elapsedMs: duration });
    this.intervals = this.intervals.slice(-3);
    this.baseline = { tokens: this.tokens, elapsedMs: this.elapsedMs };
    const total = this.recentTotal();
    if (total.elapsedMs > 0) {
      this.peak = Math.max(this.peak, (total.tokens * 1_000) / total.elapsedMs);
    }
  }

  stop(): void {
    this.streaming = false;
  }

  private recentTotal(): { tokens: number; elapsedMs: number } {
    return this.intervals.reduce(
      (sum, interval) => ({
        tokens: sum.tokens + interval.tokens,
        elapsedMs: sum.elapsedMs + interval.elapsedMs,
      }),
      { tokens: 0, elapsedMs: 0 },
    );
  }

  snapshot(): TokenSpeedSnapshot | undefined {
    if (this.invalid || !this.paired || !this.observed || this.tokens <= 0 || this.elapsedMs <= 0) {
      return undefined;
    }
    const total = this.recentTotal();
    const average = (this.tokens * 1_000) / this.elapsedMs;
    const recent = total.elapsedMs > 0 ? (total.tokens * 1_000) / total.elapsedMs : 0;
    return {
      rate: this.streaming ? recent : average,
      average,
      tokens: this.tokens,
      elapsedMs: this.elapsedMs,
      streaming: this.streaming,
      ...(this.peak > 0 ? { peak: this.peak } : {}),
    };
  }
}
