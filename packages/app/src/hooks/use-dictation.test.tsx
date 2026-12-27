/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppleSpeechEvent } from "@getpaseo/expo-two-way-audio";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { createAppleDictationSession } from "@/voice/apple-dictation-session";
import { useDictation, type UseDictationResult } from "./use-dictation";
import { useIsDictationReady } from "./use-is-dictation-ready";

const mocked = vi.hoisted(() => ({
  isIos: true,
  accountRequest: vi.fn(),
  audioStart: vi.fn<() => Promise<void>>(),
  audioStop: vi.fn<() => Promise<void>>(),
  emitPcm: null as ((pcm16Bytes: Uint8Array) => void) | null,
}));

vi.mock("@/clawmuse/transport", () => ({
  accountRequest: (...args: unknown[]) => mocked.accountRequest(...args),
}));

vi.mock("@/voice/apple-input", () => ({
  isAppleInputAvailable: async () => mocked.isIos,
  isAppleVoiceInputSelected: (source: "server" | "apple") => mocked.isIos && source === "apple",
  createAppleInput: () => undefined,
  createAppleDictation: () => undefined,
}));

vi.mock("@/hooks/use-dictation-audio-source", () => ({
  useDictationAudioSource: (config: { onPcmSegment: (pcm16Bytes: Uint8Array) => void }) => {
    mocked.emitPcm = config.onPcmSegment;
    return {
      start: mocked.audioStart,
      stop: mocked.audioStop,
      volume: 0,
      isPaused: false,
    };
  },
}));

function makePcm(samples = 160): Uint8Array {
  const bytes = new Uint8Array(samples * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, 1200, true);
  }
  return bytes;
}

function createMockAppleBridge() {
  let listener: ((event: AppleSpeechEvent) => void) | null = null;
  const bridge = {
    startAppleSpeech: vi.fn().mockResolvedValue(undefined),
    appendAppleSpeechAudio: vi.fn(),
    stopAppleSpeech: vi.fn().mockResolvedValue(undefined),
    subscribeAppleSpeech: vi.fn((cb: (event: AppleSpeechEvent) => void) => {
      listener = cb;
      return {
        remove: () => {
          if (listener === cb) listener = null;
        },
      };
    }),
    emit(event: AppleSpeechEvent) {
      listener?.(event);
    },
  };
  return bridge;
}

function createMockDaemonClient() {
  let rawHandler: ((message: unknown) => void) | null = null;
  const client = {
    isConnected: true,
    getDaemonConfig: vi.fn().mockResolvedValue({
      config: { speech: { dictation: { enabled: true, service: "custom" } } },
    }),
    getLastServerInfoMessage: vi.fn().mockReturnValue({ features: { officialVoice: true } }),
    startDictationStream: vi.fn().mockResolvedValue(undefined),
    sendDictationStreamChunk: vi.fn((dictationId: string, seq: number) => {
      rawHandler?.({
        type: "dictation_stream_ack",
        payload: { dictationId, ackSeq: seq },
      });
    }),
    finishDictationStream: vi.fn(async (dictationId: string) => ({
      dictationId,
      text: "来自阶跃服务端识别",
    })),
    cancelDictationStream: vi.fn(),
    subscribeRawMessages: vi.fn((cb: (message: unknown) => void) => {
      rawHandler = cb;
      return () => {
        rawHandler = null;
      };
    }),
    subscribeConnectionStatus: vi.fn(() => () => {}),
    on: vi.fn(() => () => {}),
  };
  return client;
}

describe("createAppleDictationSession", () => {
  it("buffers early audio until ready, streams across pauses, and finalizes on confirm", async () => {
    const bridge = createMockAppleBridge();
    const partials: string[] = [];
    const session = createAppleDictationSession(
      bridge,
      async () => true,
      () => "unavailable",
    );

    const earlyChunk = makePcm(80);
    const startPromise = session.start("dict-1", "zh-CN", {
      onPartial: (text) => partials.push(text),
    });
    session.append(earlyChunk);
    await startPromise;

    expect(bridge.appendAppleSpeechAudio).not.toHaveBeenCalled();
    bridge.emit({ type: "ready", sessionId: "dict-1" });
    expect(bridge.appendAppleSpeechAudio).toHaveBeenCalledWith("dict-1", earlyChunk, false);

    bridge.emit({ type: "activity", sessionId: "dict-1", speechDetected: true });
    bridge.emit({ type: "partial", sessionId: "dict-1", text: "第一句" });
    // Even long pauses during dictation keep endOfTurn = false until the user confirms.
    const secondChunk = makePcm(320);
    session.append(secondChunk);
    expect(bridge.appendAppleSpeechAudio).toHaveBeenLastCalledWith("dict-1", secondChunk, false);
    bridge.emit({ type: "partial", sessionId: "dict-1", text: "第一句，继续说第二句" });

    const finishPromise = session.finish();
    expect(bridge.appendAppleSpeechAudio).toHaveBeenLastCalledWith(
      "dict-1",
      expect.any(Uint8Array),
      true,
    );
    bridge.emit({
      type: "final",
      sessionId: "dict-1",
      text: "第一句，继续说第二句。",
      finalizationMs: 12,
    });

    await expect(finishPromise).resolves.toBe("第一句，继续说第二句。");
    expect(partials).toEqual(["第一句", "第一句，继续说第二句"]);
    expect(bridge.stopAppleSpeech).toHaveBeenCalledWith("dict-1");
  });

  it("finishes a rejected empty tap and waits for its teardown before reopening the mic", async () => {
    const bridge = createMockAppleBridge();
    let stopped!: () => void;
    bridge.stopAppleSpeech.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stopped = resolve;
        }),
    );
    const session = createAppleDictationSession(
      bridge,
      async () => true,
      () => "unavailable",
    );
    const onError = vi.fn();
    await session.start("first", "zh-CN", { onError });
    bridge.emit({ type: "ready", sessionId: "first" });
    session.append(new Uint8Array(320));
    const finish = session.finish();
    bridge.emit({ type: "error", sessionId: "first", message: "RecogRejected" });
    await expect(finish).resolves.toBe("");
    const next = session.start("next", "zh-CN", { onError });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(bridge.startAppleSpeech).toHaveBeenCalledTimes(1);
    stopped();
    await next;
    expect(bridge.startAppleSpeech).toHaveBeenCalledTimes(2);
    bridge.emit({ type: "error", sessionId: "first", message: "RecogRejected" });
    await expect(session.finish()).resolves.toBe("");
    expect(bridge.stopAppleSpeech).toHaveBeenCalledWith("next");
    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps a live partial on final rejection, and keeps genuine speech with no transcript retryable", async () => {
    const bridge = createMockAppleBridge();
    const session = createAppleDictationSession(
      bridge,
      async () => true,
      () => "unavailable",
    );
    for (const [id, partial] of [
      ["spoken", "中文 test"],
      ["unintelligible", ""],
    ]) {
      await session.start(id, "zh-CN", {});
      bridge.emit({ type: "ready", sessionId: id });
      session.append(makePcm());
      bridge.emit({ type: "activity", sessionId: id, speechDetected: true });
      bridge.emit({ type: "partial", sessionId: id, text: partial });
      const finish = session.finish();
      bridge.emit({ type: "error", sessionId: id, message: "RecogRejected" });
      if (partial) await expect(finish).resolves.toBe(partial);
      else await expect(finish).rejects.toThrow("RecogRejected");
    }
  });

  it("filters pure background noise and replays captured segments on retry", async () => {
    const bridge = createMockAppleBridge();
    const session = createAppleDictationSession(
      bridge,
      async () => true,
      () => "unavailable",
    );

    await session.start("dict-noise", "zh-CN", {});
    bridge.emit({ type: "ready", sessionId: "dict-noise" });
    session.append(makePcm(100));
    bridge.emit({ type: "activity", sessionId: "dict-noise", speechDetected: false });
    bridge.emit({ type: "partial", sessionId: "dict-noise", text: "环境杂音" });

    const noiseFinish = session.finish();
    bridge.emit({
      type: "final",
      sessionId: "dict-noise",
      text: "环境杂音",
      finalizationMs: 8,
    });
    await expect(noiseFinish).resolves.toBe("");

    await session.start("dict-err", "zh-CN", {});
    bridge.emit({ type: "ready", sessionId: "dict-err" });
    session.append(makePcm(100));
    const failedFinish = session.finish();
    bridge.emit({ type: "error", sessionId: "dict-err", message: "Analyzer interrupted" });
    await expect(failedFinish).rejects.toThrow("Analyzer interrupted");
    expect(session.hasSegments()).toBe(true);

    bridge.startAppleSpeech.mockImplementationOnce(async (retryId: string) => {
      bridge.emit({ type: "ready", sessionId: retryId });
    });
    bridge.appendAppleSpeechAudio.mockImplementation(
      (id: string, _pcm: Uint8Array, endOfTurn: boolean) => {
        if (endOfTurn) {
          bridge.emit({
            type: "final",
            sessionId: id,
            text: "重试成功文本",
            finalizationMs: 9,
          });
        }
      },
    );
    await expect(session.retry()).resolves.toBe("重试成功文本");
  });
});

describe("useDictation local vs host switching", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("React", React);
    mocked.isIos = true;
    mocked.accountRequest.mockReset();
    mocked.audioStart.mockReset().mockResolvedValue(undefined);
    mocked.audioStop.mockReset().mockResolvedValue(undefined);
    mocked.emitPcm = null;
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
    vi.restoreAllMocks();
  });

  it("uses pure on-device Apple dictation with zero network when Apple local is selected, and switches to host recognition when setting changes", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
      ...DEFAULT_CLIENT_SETTINGS,
      voiceInputSource: "apple" as const,
      appleSpeechLocale: "zh-CN",
    });

    const bridge = createMockAppleBridge();
    let activeAppleId = "";
    bridge.startAppleSpeech.mockImplementation(async (id: string) => {
      activeAppleId = id;
      bridge.emit({ type: "ready", sessionId: id });
    });
    const appleSession = createAppleDictationSession(
      bridge,
      async () => true,
      () => "unavailable",
    );
    const daemonClient = createMockDaemonClient();
    const transcripts: string[] = [];
    const partials: string[] = [];
    const problems: unknown[] = [];

    let latestDictation: UseDictationResult | null = null;
    let latestReady = false;

    function Harness({ client }: { client: DaemonClient | null }) {
      latestReady = useIsDictationReady({
        serverId: "srv-1",
      });
      latestDictation = useDictation({
        client,
        targetKey: "test:apple-dictation",
        appleDictation: appleSession,
        onProblem: (problem) => problems.push(problem),
        onTranscript: (text) => transcripts.push(text),
        onPartialTranscript: (text) => partials.push(text),
      });
      return null;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    // 1. Offline (client = null) with voiceInputSource = "apple": works purely on device!
    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <Harness client={null} />
        </QueryClientProvider>,
      );
    });
    expect(latestReady).toBe(true);

    // A quick stop can finish before SpeechAnalyzer.start() returns its rejection.
    let notifyStarting!: () => void;
    const preparing = new Promise<void>((resolve) => {
      notifyStarting = resolve;
    });
    let rejectStart!: (error: Error) => void;
    const pendingStart = new Promise<void>((_resolve, reject) => {
      rejectStart = reject;
    });
    bridge.startAppleSpeech.mockImplementationOnce(() => {
      notifyStarting();
      return pendingStart;
    });
    let starting!: Promise<void>;
    await act(async () => {
      starting = latestDictation!.startDictation();
      await preparing;
    });
    await act(async () => {
      await latestDictation!.confirmDictation();
      rejectStart(new Error("RecogRejected"));
      await starting;
    });
    expect(latestDictation!.status.kind).toBe("idle");
    expect(problems.pop()).toEqual({ kind: "empty", reason: "no-audio" });
    act(() => {
      latestDictation!.discardFailedDictation();
    });

    // End before the first PCM chunk, and then just as the recognizer rejects a silent chunk.
    for (const captured of [false, true]) {
      await act(async () => {
        await latestDictation!.startDictation();
      });
      if (captured) {
        const silence = new Uint8Array(320);
        act(() => mocked.emitPcm?.(silence));
        mocked.audioStop.mockImplementationOnce(async () => {
          bridge.emit({ type: "error", sessionId: activeAppleId, message: "RecogRejected" });
        });
      }
      await act(async () => {
        await Promise.all([
          latestDictation!.confirmDictation(),
          latestDictation!.confirmDictation(),
        ]);
      });
      expect(bridge.stopAppleSpeech).toHaveBeenCalledWith(activeAppleId);
      expect(latestDictation!.status.kind).toBe(captured ? "empty" : "idle");
      expect(problems.pop()).toEqual({
        kind: "empty",
        reason: captured ? "no-transcript" : "no-audio",
      });
      expect(transcripts).toEqual([]);
      act(() => {
        latestDictation!.discardFailedDictation();
      });
    }

    await act(async () => {
      await latestDictation!.startDictation();
    });
    expect(latestDictation!.activeSource).toBe("apple");
    expect(bridge.startAppleSpeech).toHaveBeenCalledWith(expect.any(String), "zh-CN");
    expect(mocked.accountRequest).not.toHaveBeenCalled();
    expect(daemonClient.startDictationStream).not.toHaveBeenCalled();

    const chunk = makePcm(160);
    act(() => {
      mocked.emitPcm?.(chunk);
      bridge.emit({ type: "partial", sessionId: activeAppleId, text: "纯本地语音输入" });
    });
    expect(partials).toEqual(["纯本地语音输入"]);

    let confirmPromise!: Promise<void>;
    act(() => {
      confirmPromise = latestDictation!.confirmDictation();
    });
    const expectFlush = () =>
      expect(bridge.appendAppleSpeechAudio).toHaveBeenCalledWith(
        activeAppleId,
        expect.any(Uint8Array),
        true,
      );
    await act(async () => {
      await vi.waitFor(expectFlush);
      bridge.emit({
        type: "final",
        sessionId: activeAppleId,
        text: "纯本地语音输入。",
        finalizationMs: 10,
      });
      await confirmPromise;
    });

    expect(latestDictation!.activeSource).toBeNull();
    expect(transcripts).toEqual(["纯本地语音输入。"]);
    expect(mocked.accountRequest).not.toHaveBeenCalled();
    expect(daemonClient.startDictationStream).not.toHaveBeenCalled();
    expect(daemonClient.sendDictationStreamChunk).not.toHaveBeenCalled();

    // Clear the override: the next recording follows the UI without remounting the input.
    for (const [language, appleSpeechLocale, expected] of [
      ["zh-TW", "", "zh-TW"],
      ["zh-CN", "", "zh-CN"],
      ["en", "", "en-US"],
      ["system", "", ""],
      ["zh-CN", "zh-TW", "zh-TW"],
      ["zh-TW", "en-AU", "en-AU"],
    ] as const) {
      act(() => {
        queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
          ...DEFAULT_CLIENT_SETTINGS,
          voiceInputSource: "apple",
          language,
          appleSpeechLocale,
        });
        root?.render(
          <QueryClientProvider client={queryClient}>
            <Harness client={null} />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await latestDictation!.startDictation();
      });
      expect(bridge.startAppleSpeech).toHaveBeenLastCalledWith(expect.any(String), expected);
      await act(async () => {
        await latestDictation!.cancelDictation();
      });
    }

    // 2. Switch setting to "server": same mounted input now uses host / StepFun recognition!
    act(() => {
      queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
        ...DEFAULT_CLIENT_SETTINGS,
        voiceInputSource: "server" as const,
        appleSpeechLocale: "zh-CN",
      });
      root?.render(
        <QueryClientProvider client={queryClient}>
          <Harness client={daemonClient as unknown as DaemonClient} />
        </QueryClientProvider>,
      );
    });
    expect(latestReady).toBe(true);

    mocked.accountRequest.mockResolvedValue({ status: 200, data: { session: null } });
    bridge.startAppleSpeech.mockClear();

    await act(async () => {
      await latestDictation!.startDictation();
    });
    expect(latestDictation!.activeSource).toBe("server");
    expect(bridge.startAppleSpeech).not.toHaveBeenCalled();
    expect(daemonClient.startDictationStream).toHaveBeenCalledTimes(1);

    act(() => {
      mocked.emitPcm?.(chunk);
    });
    expect(daemonClient.sendDictationStreamChunk).toHaveBeenCalledTimes(1);

    await act(async () => {
      await latestDictation!.confirmDictation();
    });
    expect(daemonClient.finishDictationStream).toHaveBeenCalledTimes(1);
    expect(transcripts).toEqual(["纯本地语音输入。", "来自阶跃服务端识别"]);
  });
});
