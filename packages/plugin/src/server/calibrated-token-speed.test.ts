import { describe, expect, it } from "vitest";
import {
  CalibratedTokenSpeedMeter,
  estimateStreamTokens,
  estimateWordTokens,
} from "./calibrated-token-speed.js";

describe("CalibratedTokenSpeedMeter", () => {
  it("measures steady streaming over the 5s/2s window and excludes the first 300ms backlog", () => {
    const meter = new CalibratedTokenSpeedMeter({
      estimate: estimateWordTokens,
      thinkingScale: 1,
      summarizedThinking: false,
      publishIntervalMs: 1_000,
    });
    // 10 tokens every 200ms = 50 tok/s over 3s.
    for (let t = 0; t <= 3_000; t += 200) {
      meter.recordDelta("a b c d e f g h i j", t, "visible");
    }
    const snap = meter.snapshot(3_000)!;
    expect(snap.streaming).toBe(true);
    expect(snap.rate).toBeCloseTo(50, 1);
    expect(snap.peak).toBeCloseTo(50, 1);
  });

  it("drops buffered flush bursts (>=200 tokens in 100ms) instead of reporting spikes", () => {
    const meter = new CalibratedTokenSpeedMeter({
      estimate: estimateWordTokens,
      thinkingScale: 1,
      summarizedThinking: false,
    });
    // Warm up with a steady 50 tok/s stream for 2.6s.
    for (let t = 0; t <= 2_600; t += 200) {
      meter.recordDelta("a b c d e f g h i j", t, "visible");
    }
    const steadyRate = meter.snapshot(2_600)!.rate;
    expect(steadyRate).toBeCloseTo(50, 1);

    // Flush 300 tokens in a single frame — must not spike rate or peak.
    const burst = Array.from({ length: 300 }, () => "tok").join(" ");
    meter.recordDelta(burst, 2_650, "visible");
    const afterBurst = meter.snapshot(2_650)!;
    expect(afterBurst.rate).toBeCloseTo(steadyRate, 1);
    expect(afterBurst.peak).toBeCloseTo(steadyRate, 1);
  });

  it("calibrates visible scale from real per-request usage and excludes paused time", () => {
    const meter = new CalibratedTokenSpeedMeter({
      estimate: estimateWordTokens,
      thinkingScale: 1,
      summarizedThinking: false,
    });
    // Request 1: stream 100 estimated tokens over 2s, provider actually billed 200 tokens.
    for (let t = 0; t <= 2_000; t += 200) {
      meter.recordDelta("a b c d e f g h i j", t, "visible");
    }
    meter.pause(2_000);
    // While paused, streaming is false and elapsedMs stays frozen across a 30s tool run.
    expect(meter.snapshot(32_000)?.streaming).toBe(false);
    expect(meter.snapshot(32_000)?.elapsedMs).toBe(2_000);

    const report = meter.settle(200, 2_000, undefined, 2_500);
    expect(report?.requestTokens).toBe(200);
    expect(report?.visibleScale).toBeGreaterThan(1);

    // Request 2 starts after 30s pause; pause duration never dilutes average.
    for (let t = 32_000; t <= 34_000; t += 200) {
      meter.recordDelta("a b c d e f g h i j", t, "visible");
    }
    meter.settle(400, 34_000, undefined, 2_500);
    meter.stop(400, 34_000);
    const final = meter.snapshot(40_000)!;
    expect(final.streaming).toBe(false);
    expect(final.tokens).toBe(400);
    expect(final.elapsedMs).toBeLessThan(6_000);
    expect(final.average).toBeGreaterThan(70);
  });

  it("keeps average at 0 under 1 second and withdraws everything after invalidate()", () => {
    const meter = new CalibratedTokenSpeedMeter({ estimate: estimateStreamTokens });
    meter.recordDelta("Hello world", 0, "visible");
    meter.settle(25, 200);
    meter.stop(25, 200);
    expect(meter.snapshot(200)).toMatchObject({
      streaming: false,
      tokens: 25,
      average: 0,
      rate: 0,
    });

    meter.invalidate();
    expect(meter.snapshot(200)).toBeUndefined();
    meter.reset();
    expect(meter.snapshot(200)).toBeUndefined();
  });
});
