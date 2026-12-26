import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AcpGenerationTiming,
  isAcpSummarizedThinkingModel,
  normalizeAcpTurnUsage,
} from "./acp-generation-timing.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("ACP usage normalization & model classification", () => {
  it("classifies summarized-thinking models (Gemini, Claude, GPT-5+) vs verbatim models", () => {
    expect(isAcpSummarizedThinkingModel("gemini-3.8-flash")).toBe(true);
    expect(isAcpSummarizedThinkingModel("claude-opus-4-6")).toBe(true);
    expect(isAcpSummarizedThinkingModel("openai/gpt-5.2")).toBe(true);
    expect(isAcpSummarizedThinkingModel("deepseek-r1")).toBe(false);
    expect(isAcpSummarizedThinkingModel("")).toBe(false);
  });

  it("adds thoughtTokens into effective output when totalTokens proves outputTokens excluded them", () => {
    expect(
      normalizeAcpTurnUsage({
        inputTokens: 1_000,
        cachedReadTokens: 500,
        outputTokens: 300,
        thoughtTokens: 700,
        totalTokens: 2_500,
      }),
    ).toEqual({
      inputTokens: 1_000,
      outputTokens: 1_000,
      cacheReadTokens: 500,
      cacheCreationTokens: 0,
      thoughtTokens: 700,
    });

    // When totalTokens already equals input + cached + output, do not double-count thoughtTokens.
    expect(
      normalizeAcpTurnUsage({
        inputTokens: 1_000,
        cachedReadTokens: 500,
        outputTokens: 1_000,
        thoughtTokens: 700,
        totalTokens: 2_500,
      }),
    ).toEqual({
      inputTokens: 1_000,
      outputTokens: 1_000,
      cacheReadTokens: 500,
      cacheCreationTokens: 0,
      thoughtTokens: 700,
    });
  });
});

describe("AcpGenerationTiming", () => {
  it("excludes TTFT waits, tool execution, and permission prompts from elapsed generation time", () => {
    vi.useFakeTimers();
    let now = 0;
    const timing = new AcpGenerationTiming({ model: "gemini-3.8-flash", now: () => now });
    timing.beginTurn(now);

    // 10 seconds TTFT wait before first byte — must not enter generation clock.
    now = 10_000;
    for (let step = 0; step <= 2_400; step += 200) {
      now = 10_000 + step;
      timing.observeChunk("visible", "one two three four five six seven eight nine ten", now);
    }
    const live = timing.snapshot(now)!;
    expect(live.streaming).toBe(true);
    expect(live.rate).toBeCloseTo(50, 1);

    // Tool call pauses generation and requests a UI refresh so stale live rate clears.
    expect(timing.observeToolCall("tool-1", "in_progress", now)).toBe(true);
    expect(timing.snapshot(now + 60_000)?.streaming).toBe(false);

    // Intermediate PLANNER_RESPONSE reports real output_tokens for step 1.
    timing.observeRequestUsage({ outputTokens: 200 }, now + 100);

    // 5 minutes of tool execution + permission wait.
    now += 300_000;
    timing.observeToolCall("tool-1", "completed", now);
    timing.pauseInteraction("perm-1", now + 100);
    now += 60_000;
    timing.resumeInteraction("perm-1", now);

    // 15 seconds TTFT before step 2 streams.
    now += 15_000;
    for (let step = 0; step <= 2_400; step += 200) {
      now += 200;
      timing.observeChunk("visible", "a b c d e f g h i j", now);
    }

    // Final PromptResponse.usage reports cumulative output (200 from step 1 + 250 from step 2).
    const final = timing.finishTurn(
      {
        inputTokens: 10_000,
        outputTokens: 450,
        thoughtTokens: 100,
        totalTokens: 10_450,
      },
      now,
    )!;
    expect(final.streaming).toBe(false);
    expect(final.tokens).toBe(450);
    // Total elapsed must stay around ~5s of generation, never ~6.5 minutes of waits.
    expect(final.elapsedMs).toBeLessThan(8_000);
    expect(final.average).toBeGreaterThan(55);
    timing.dispose();
  });

  it("handles silent tool-calling steps when per-request transcript usage settles them", () => {
    vi.useFakeTimers();
    let now = 0;
    const timing = new AcpGenerationTiming({ model: "gemini-3.8-flash", now: () => now });
    timing.beginTurn(now);

    // Step 1: silent tool call (0 streamed chunks), then transcript reports 300 output tokens.
    now = 3_000;
    timing.observeToolCall("silent-tool", "in_progress", now);
    timing.observeRequestUsage({ outputTokens: 300 }, now + 50);
    now = 10_000;
    timing.observeToolCall("silent-tool", "completed", now);

    // Step 2: visible reply streams for 3s.
    now = 12_000;
    for (let step = 0; step <= 3_000; step += 200) {
      now = 12_000 + step;
      timing.observeChunk("visible", "w1 w2 w3 w4 w5 w6 w7 w8 w9 w10", now);
    }

    const final = timing.finishTurn({ inputTokens: 2_000, outputTokens: 500 }, now)!;
    expect(final.streaming).toBe(false);
    expect(final.tokens).toBe(500);
    expect(final.average).toBeGreaterThan(40);
    timing.dispose();
  });

  it("invalidates speed when host sleep causes a suspend clock gap", () => {
    vi.useFakeTimers();
    let now = 0;
    let invalidated = false;
    const timing = new AcpGenerationTiming({
      model: "gemini-3.8-flash",
      now: () => now,
      onInvalidated: () => {
        invalidated = true;
      },
    });
    timing.beginTurn(now);
    for (let step = 0; step <= 2_400; step += 200) {
      now = step;
      timing.observeChunk("visible", "a b c d e f g h i j", now);
    }
    expect(timing.snapshot(now)).toBeDefined();

    // Host sleeps for 60s mid-generation.
    now += 60_000;
    timing.observeChunk("visible", "after sleep", now);
    expect(invalidated).toBe(true);
    expect(timing.snapshot(now)).toBeUndefined();
    expect(timing.finishTurn({ outputTokens: 500 }, now)).toBeUndefined();
    timing.dispose();
  });
});
