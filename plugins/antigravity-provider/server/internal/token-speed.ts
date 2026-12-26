import {
  AcpGenerationTiming,
  estimateWordTokens,
  type AcpRawTurnUsage,
  type AcpRequestUsage,
  type AcpToolCallStatus,
} from "@getpaseo/plugin/server/acp";
import type { ProviderTokenSpeed } from "@getpaseo/plugin/server/provider";

export const estimateDeltaTokens = estimateWordTokens;

/**
 * Tracks live and completed-turn output token speed for an Antigravity ACP turn using Cindy's
 * `AcpGenerationTiming` + `CalibratedTokenSpeedMeter` strategy:
 *
 * - Generation clock starts at the first streamed byte of each model request (TTFT waits, tool
 *   executions, and approval prompts never enter elapsed generation time);
 * - Streamed `agent_message_chunk` (visible) and `agent_thought_chunk` (thinking, treated as
 *   summarized thinking for Gemini / Claude / GPT-5+) feed calibrated 5s/30s sliding windows
 *   with backlog (300ms) and flush-burst (>=200 tok / 100ms, >10k tok/s) filtering;
 * - Intermediate tool-calling `PLANNER_RESPONSE` steps from `transcript.jsonl` settle each LLM
 *   request with real `output_tokens` and learn visible/thinking scale factors;
 * - At turn end, `PromptResponse.usage` settles the final step (including `thoughtTokens` when
 *   excluded from `outputTokens`), failing closed if unstreamed intermediate steps had no usage.
 */
export class AntigravityTokenSpeedObserver {
  private readonly timing: AcpGenerationTiming;

  constructor(
    options: {
      model?: string | null;
      now?: () => number;
      onInvalidated?: () => void;
    } = {},
  ) {
    this.timing = new AcpGenerationTiming(options);
  }

  get settledOutputTokens(): number {
    return this.timing.settledOutputTokens;
  }

  setModel(model: string | null | undefined): void {
    this.timing.setModel(model);
  }

  beginTurn(now?: number): void {
    this.timing.beginTurn(now);
  }

  invalidate(): void {
    this.timing.invalidate();
  }

  /** Returns true when a live `session.usage` refresh should be emitted immediately. */
  observeChunk(kind: "visible" | "thinking", text: string, now?: number): boolean {
    return this.timing.observeChunk(kind, text, now);
  }

  /** Returns true when pausing generation should publish a `streaming: false` status update. */
  observeToolCall(
    toolCallId: string,
    status: AcpToolCallStatus | undefined,
    now?: number,
  ): boolean {
    return this.timing.observeToolCall(toolCallId, status, now);
  }

  /** Returns true when pausing for an interactive prompt should publish a status update. */
  pauseInteraction(id: string, now?: number): boolean {
    return this.timing.pauseInteraction(id, now);
  }

  resumeInteraction(id: string, now?: number): void {
    this.timing.resumeInteraction(id, now);
  }

  resumeAllInteractions(now?: number): void {
    this.timing.resumeAllInteractions(now);
  }

  /** Settles one completed intermediate LLM request using real `output_tokens` from transcript. */
  observeRequestUsage(requestUsage: AcpRequestUsage, now?: number): boolean {
    return this.timing.observeRequestUsage(requestUsage, now);
  }

  finishTurn(rawUsage?: AcpRawTurnUsage | null, now?: number): ProviderTokenSpeed | undefined {
    return this.timing.finishTurn(rawUsage, now);
  }

  snapshot(now?: number): ProviderTokenSpeed | undefined {
    return this.timing.snapshot(now);
  }

  dispose(): void {
    this.timing.dispose();
  }
}
