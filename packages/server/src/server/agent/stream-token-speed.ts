import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { GenerationSuspendWatch } from "./generation-suspend-watch.js";
import {
  CalibratedTokenSpeedMeter,
  estimateWordTokens,
  type TokenSpeedSnapshot,
} from "./token-speed.js";

/** These providers measure output speed inside their adapters, from provider-level events. */
const PROVIDERS_WITH_OWN_TOKEN_SPEED = new Set(["claude", "codex", "antigravity"]);

export function providerMeasuresOwnTokenSpeed(provider: string): boolean {
  return PROVIDERS_WITH_OWN_TOKEN_SPEED.has(provider);
}

/**
 * Output speed for every other provider, estimated from streamed assistant and reasoning text
 * with Cindy's CalibratedTokenSpeedMeter (5s/2s window, backlog & burst filtering, first-byte
 * clock). Tool calls pause the clock; the next streamed text resumes it.
 *
 * The estimate is never snapped to provider usage at turn end, because providers disagree on
 * whether `outputTokens` covers the turn or the whole session, and a wrong snap is worse than
 * the estimate.
 */
export class StreamTokenSpeedEstimator {
  private readonly meter = new CalibratedTokenSpeedMeter({
    estimate: estimateWordTokens,
    thinkingScale: 1,
    summarizedThinking: false,
  });
  private readonly suspendWatch = new GenerationSuspendWatch(() => this.meter.invalidate());
  private readonly pendingToolIds = new Set<string>();
  private ended = false;
  private hadLiveRate = false;
  private published = false;

  /** Returns true when a live refresh is due. */
  observe(event: AgentStreamEvent): boolean {
    switch (event.type) {
      case "turn_started":
        this.reset();
        return false;
      case "timeline":
        return this.observeTimelineItem(event.item);
      case "turn_completed":
      case "turn_failed":
      case "turn_canceled":
        this.suspendWatch.stop();
        this.pendingToolIds.clear();
        this.meter.stop();
        this.ended = true;
        return false;
      default:
        return false;
    }
  }

  dispose(): void {
    this.suspendWatch.stop();
  }

  snapshot(): TokenSpeedSnapshot | undefined {
    const snap = this.meter.snapshot();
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

  private observeTimelineItem(item: Extract<AgentStreamEvent, { type: "timeline" }>["item"]) {
    if (item.type === "tool_call") {
      const terminal =
        item.status === "completed" || item.status === "failed" || item.status === "canceled";
      if (terminal) {
        this.pendingToolIds.delete(item.callId);
        return false;
      }
      const wasPaused = this.pendingToolIds.size > 0;
      this.pendingToolIds.add(item.callId);
      if (wasPaused) return false;
      this.suspendWatch.stop();
      this.meter.pause();
      return this.published;
    }
    if (item.type !== "assistant_message" && item.type !== "reasoning") {
      return false;
    }
    // Not every provider announces turn starts, so the first text after a turn ends starts over.
    if (this.ended) this.reset();
    this.pendingToolIds.clear();
    this.suspendWatch.start();
    const kind = item.type === "reasoning" ? "thinking" : "visible";
    const due = this.meter.recordDelta(item.text, Date.now(), kind);
    const firstLive = !this.hadLiveRate && this.meter.hasLiveRate;
    if (firstLive) this.hadLiveRate = true;
    if (!due && !firstLive) return false;
    if (!this.meter.snapshot()) return false;
    this.published = true;
    return true;
  }

  private reset(): void {
    this.suspendWatch.stop();
    this.pendingToolIds.clear();
    this.meter.reset();
    this.ended = false;
    this.hadLiveRate = false;
    this.published = false;
  }
}
