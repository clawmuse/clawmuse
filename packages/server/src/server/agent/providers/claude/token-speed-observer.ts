import { GenerationSuspendWatch } from "../../generation-suspend-watch.js";
import {
  CalibratedTokenSpeedMeter,
  CLAUDE_SUMMARY_LEAD_TOKENS,
  CLAUDE_THINKING_SUMMARY_SCALE,
  type TokenSpeedSnapshot,
} from "../../token-speed.js";

/*
 * Feeds Claude's main-thread stream events into Cindy's CalibratedTokenSpeedMeter:
 * - clock starts at the first streamed delta of each request (never on content_block_start);
 * - text & tool-argument deltas feed visible scale, thinking deltas feed summarized-thinking
 *   scale with Cindy's summary lead and 30s/10s window;
 * - each request's `message_delta` output_tokens settles that request and calibrates scales.
 */
export class ClaudeTokenSpeedObserver {
  private readonly meter = new CalibratedTokenSpeedMeter({
    summaryLeadTokens: CLAUDE_SUMMARY_LEAD_TOKENS,
    thinkingScale: CLAUDE_THINKING_SUMMARY_SCALE,
    summarizedThinking: true,
  });
  /** Content block indexes of the current message that are tool calls. */
  private readonly toolBlockIndexes = new Set<number>();
  private readonly suspendWatch = new GenerationSuspendWatch(() => this.meter.invalidate());
  private hadLiveRate = false;
  private published = false;
  private sawDelta = false;

  reset(): void {
    this.suspendWatch.stop();
    this.meter.reset();
    this.toolBlockIndexes.clear();
    this.hadLiveRate = false;
    this.published = false;
    this.sawDelta = false;
  }

  /** Returns true when a usage refresh is due. Subagent frames must not reach this. */
  observe(event: Record<string, unknown>, now = Date.now()): boolean {
    const index = typeof event.index === "number" ? event.index : 0;
    switch (event.type) {
      case "message_start":
        this.toolBlockIndexes.clear();
        return false;
      case "content_block_start": {
        const block = event.content_block as { type?: unknown } | undefined;
        if (block?.type === "tool_use") this.toolBlockIndexes.add(index);
        return false;
      }
      case "content_block_delta":
        return this.observeContentBlockDelta(event.delta, index, now);
      case "content_block_stop":
        if (this.toolBlockIndexes.has(index)) {
          this.pause(now);
          return this.published;
        }
        return false;
      default:
        return false;
    }
  }

  /** Settles a finished main-thread request with cumulative main-thread output tokens so far. */
  settleRequest(turnOutputTokens: number, now = Date.now()): void {
    this.suspendWatch.stop();
    if (!this.sawDelta) return;
    this.meter.settle(turnOutputTokens, now);
  }

  /** A tool call or an API retry backoff is not generation time; the next delta resumes. */
  pause(now = Date.now()): void {
    this.suspendWatch.stop();
    this.meter.pause(now);
  }

  /** Turn end. `realOutputTokens` replaces the text estimate when Claude reported it. */
  stop(realOutputTokens: number | undefined, now = Date.now()): void {
    this.suspendWatch.stop();
    if (!this.sawDelta) return;
    this.meter.stop(realOutputTokens, now);
  }

  snapshot(now = Date.now()): TokenSpeedSnapshot | undefined {
    const snap = this.meter.snapshot(now);
    if (!snap) return undefined;
    return {
      rate: snap.rate,
      average: snap.average,
      tokens: snap.tokens,
      elapsedMs: snap.elapsedMs,
      streaming: snap.streaming,
      ...(snap.peak !== undefined ? { peak: snap.peak } : {}),
    };
  }

  private observeContentBlockDelta(rawDelta: unknown, index: number, now: number): boolean {
    const delta = rawDelta as
      | { type?: unknown; text?: unknown; thinking?: unknown; partial_json?: unknown }
      | undefined;
    const text = this.extractDeltaText(delta, index);
    if (!text) return false;
    const isThinking = delta?.type === "thinking_delta" || typeof delta?.thinking === "string";
    this.sawDelta = true;
    this.suspendWatch.start();
    const due = this.meter.recordDelta(text, now, isThinking ? "thinking" : "visible");
    const firstLive = !this.hadLiveRate && this.meter.hasLiveRate;
    if (firstLive) this.hadLiveRate = true;
    if (!due && !firstLive) return false;
    if (!this.meter.snapshot(now)) return false;
    this.published = true;
    return true;
  }

  private extractDeltaText(
    delta:
      | { type?: unknown; text?: unknown; thinking?: unknown; partial_json?: unknown }
      | undefined,
    index: number,
  ): string | null {
    let raw: unknown;
    if (delta?.type === "input_json_delta") {
      raw = this.toolBlockIndexes.has(index) ? delta.partial_json : undefined;
    } else {
      raw = delta?.text ?? delta?.thinking;
    }
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  }
}
