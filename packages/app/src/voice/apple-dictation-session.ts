import { AttemptCancelledError } from "@/utils/attempt-guard";
import type { AppleSpeechEvent } from "@getpaseo/expo-two-way-audio";

export type AppleDictationBridge = Pick<
  typeof import("@getpaseo/expo-two-way-audio"),
  "startAppleSpeech" | "appendAppleSpeechAudio" | "stopAppleSpeech" | "subscribeAppleSpeech"
>;

export interface AppleDictationCallbacks {
  onPartial?: (text: string) => void;
  onError?: (error: Error) => void;
}

export interface AppleDictationSession {
  start(sessionId: string, locale: string, callbacks: AppleDictationCallbacks): Promise<void>;
  append(pcm16: Uint8Array): void;
  finish(): Promise<string>;
  retry(): Promise<string>;
  cancel(): Promise<void>;
  clearAll(): void;
  hasSegments(): boolean;
  dispose(): void;
}

// 10 ms of 16 kHz mono 16-bit PCM silence so AppleSpeechInput.append(_, endOfTurn: true)
// passes its non-empty even-byte guard and flushes SpeechAnalyzer immediately on confirm.
const FLUSH_SILENCE_PCM16 = new Uint8Array(320);
// Allow up to 60s of 16 kHz PCM16 buffering while SpeechAnalyzer prepares or downloads assets.
const MAX_PENDING_BYTES = 16000 * 2 * 60;
// Before VAD responds, only treat a rejected sub-400 ms tap as empty. Keep longer audio for retry.
const SHORT_TAP_BYTES = 16000 * 2 * 0.4;
const FINALIZE_TIMEOUT_MS = 15_000;

interface FinishWaiter {
  resolve: (text: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function trimEvenPcm16(pcm16: Uint8Array): Uint8Array | null {
  const evenLength = pcm16.byteLength - (pcm16.byteLength % 2);
  if (evenLength <= 0) return null;
  return evenLength === pcm16.byteLength ? pcm16.slice() : pcm16.slice(0, evenLength);
}

export function createAppleDictationSession(
  native: AppleDictationBridge,
  checkAvailable: () => Promise<boolean>,
  unavailableMessage: () => string,
): AppleDictationSession {
  let subscription: { remove(): void } | null = null;
  let sessionId: string | null = null;
  let lastLocale = "";
  let callbacks: AppleDictationCallbacks = {};
  let generation = 0;
  let ready = false;
  let finishing = false;
  let startPromise: Promise<void> | null = null;
  let lastError: Error | null = null;
  let stopping: Promise<void> = Promise.resolve();
  let finishWaiter: FinishWaiter | null = null;

  let segments: Uint8Array[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let latestText = "";
  let detectedSpeech: boolean | null = null;
  let pendingPartial: string | null = null;

  function clearFinishWaiter(
    action: { kind: "resolve"; text: string } | { kind: "reject"; error: Error },
  ): void {
    const waiter = finishWaiter;
    if (!waiter) return;
    finishWaiter = null;
    clearTimeout(waiter.timer);
    if (action.kind === "resolve") waiter.resolve(action.text);
    else if (action.kind === "reject") waiter.reject(action.error);
  }

  function clearSessionBuffers(): void {
    pending = [];
    pendingBytes = 0;
    latestText = "";
    detectedSpeech = null;
    pendingPartial = null;
  }

  function stopNative(id: string | null): Promise<void> {
    if (id) {
      stopping = stopping
        .then(() => native.stopAppleSpeech(id))
        .catch((error: unknown) => {
          console.error("[AppleDictation] Failed to stop native session", error);
        });
    }
    return stopping;
  }

  function failSession(error: Error): void {
    if (lastError) return;
    lastError = error;
    ready = false;
    finishing = false;
    pending = [];
    pendingBytes = 0;
    const id = sessionId;
    sessionId = null;
    subscription?.remove();
    subscription = null;
    void stopNative(id);
    if (finishWaiter) {
      clearFinishWaiter({ kind: "reject", error });
      return;
    }
    callbacks.onError?.(error);
  }

  function handleReady(): void {
    ready = true;
    finishing = false;
    const buffered = pending;
    pending = [];
    pendingBytes = 0;
    const activeId = sessionId;
    if (!activeId) return;
    for (const chunk of buffered) {
      native.appendAppleSpeechAudio(activeId, chunk, false);
    }
  }

  function handleActivity(speechDetected: boolean): void {
    detectedSpeech = detectedSpeech === true || speechDetected;
    if (detectedSpeech && pendingPartial !== null) {
      const partial = pendingPartial;
      pendingPartial = null;
      latestText = partial;
      callbacks.onPartial?.(partial);
    }
  }

  function handlePartial(text: string): void {
    if (detectedSpeech === false) {
      pendingPartial = text;
      return;
    }
    latestText = text;
    callbacks.onPartial?.(text);
  }

  function resolveFinalText(finalText?: string): void {
    const id = sessionId;
    sessionId = null;
    ready = false;
    finishing = false;
    subscription?.remove();
    subscription = null;
    void stopNative(id);
    const candidate =
      finalText && finalText.trim().length > 0 ? finalText.trim() : latestText.trim();
    const resolved = detectedSpeech === false ? "" : candidate;
    latestText = resolved;
    clearFinishWaiter({ kind: "resolve", text: resolved });
  }

  function canUseFinalPartial(message: string): boolean {
    if (message !== "RecogRejected") return false;
    if (latestText.trim() || detectedSpeech === false) return true;
    if (detectedSpeech === true) return false;
    return segments.reduce((bytes, segment) => bytes + segment.byteLength, 0) <= SHORT_TAP_BYTES;
  }

  function receive(event: AppleSpeechEvent): void {
    if (!sessionId || event.sessionId !== sessionId) return;
    if (event.type === "error") {
      // SpeechAnalyzer can reject a flushed clip before the VAD has emitted any activity.
      // Keep a visible partial, or finish an empty tap without offering to replay silence.
      if (finishing && canUseFinalPartial(event.message)) {
        resolveFinalText();
        return;
      }
      failSession(new Error(event.message));
      return;
    }
    if (event.type === "ready") {
      handleReady();
      return;
    }
    if (!ready && !finishing && event.type !== "preparing") return;
    if (event.type === "activity") {
      handleActivity(event.speechDetected);
      return;
    }
    if (event.type === "partial") {
      handlePartial(event.text);
      return;
    }
    if (event.type === "final") {
      resolveFinalText(event.text);
      return;
    }
    if (event.type === "idle" && finishing) {
      resolveFinalText("");
    }
  }

  async function openNativeSession(
    nextId: string,
    locale: string,
    nextCallbacks: AppleDictationCallbacks,
    preserveSegments: boolean,
  ): Promise<void> {
    const token = ++generation;
    const previousId = sessionId;
    sessionId = nextId;
    lastLocale = locale;
    callbacks = nextCallbacks;
    ready = false;
    finishing = false;
    lastError = null;
    clearFinishWaiter({ kind: "reject", error: new AttemptCancelledError() });
    clearSessionBuffers();
    if (!preserveSegments) segments = [];

    subscription?.remove();
    subscription = native.subscribeAppleSpeech(receive);
    const run = (async () => {
      await stopNative(previousId);
      if (!(await checkAvailable())) {
        throw new Error(unavailableMessage());
      }
      if (token !== generation) {
        throw new AttemptCancelledError();
      }
      await native.startAppleSpeech(nextId, locale);
      if (token !== generation) {
        await stopNative(nextId);
        throw new AttemptCancelledError();
      }
    })();

    startPromise = run;
    try {
      await run;
    } catch (error) {
      if (token === generation) {
        sessionId = null;
        ready = false;
        subscription?.remove();
        subscription = null;
      }
      if (token !== generation) throw new AttemptCancelledError();
      throw error;
    } finally {
      if (startPromise === run) startPromise = null;
    }
  }

  function appendChunkToNative(chunk: Uint8Array): void {
    if (!sessionId || lastError || finishing) return;
    if (!ready) {
      if (pendingBytes + chunk.byteLength > MAX_PENDING_BYTES) {
        failSession(
          new Error("Apple transcription could not keep up with audio. Try shorter dictation."),
        );
        return;
      }
      pending.push(chunk);
      pendingBytes += chunk.byteLength;
      return;
    }
    native.appendAppleSpeechAudio(sessionId, chunk, false);
  }

  async function finalizeActiveSession(token: number): Promise<string> {
    if (startPromise) {
      await startPromise;
    }
    if (token !== generation) {
      const cancelled = new Error("Dictation canceled");
      cancelled.name = "AttemptCancelledError";
      throw cancelled;
    }
    if (lastError && !canUseFinalPartial(lastError.message)) throw lastError;
    const activeId = sessionId;
    if (!activeId) return detectedSpeech === false ? "" : latestText.trim();

    if (ready) {
      const buffered = pending;
      pending = [];
      pendingBytes = 0;
      for (const chunk of buffered) {
        native.appendAppleSpeechAudio(activeId, chunk, false);
      }
    }

    finishing = true;
    ready = false;
    const waitPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!finishWaiter) return;
        finishWaiter = null;
        const id = sessionId;
        sessionId = null;
        finishing = false;
        subscription?.remove();
        subscription = null;
        void stopNative(id);
        reject(new Error("Timed out finalizing Apple local transcription"));
      }, FINALIZE_TIMEOUT_MS);
      finishWaiter = { resolve, reject, timer };
    });

    native.appendAppleSpeechAudio(activeId, FLUSH_SILENCE_PCM16, true);
    return waitPromise;
  }

  return {
    async start(nextId, locale, nextCallbacks) {
      await openNativeSession(nextId, locale, nextCallbacks, false);
    },

    append(pcm16) {
      const chunk = trimEvenPcm16(pcm16);
      if (!chunk) return;
      segments.push(chunk);
      appendChunkToNative(chunk);
    },

    async finish() {
      if (segments.length === 0) {
        await this.cancel();
        return "";
      }
      return finalizeActiveSession(generation);
    },

    async retry() {
      if (segments.length === 0) return "";
      const replayChunks = segments.slice();
      const retryId = `apple-retry-${generation + 1}`;
      await openNativeSession(retryId, lastLocale, callbacks, true);
      for (const chunk of replayChunks) {
        appendChunkToNative(chunk);
      }
      return finalizeActiveSession(generation);
    },

    async cancel() {
      generation += 1;
      const id = sessionId;
      sessionId = null;
      ready = false;
      finishing = false;
      lastError = null;
      startPromise = null;
      const cancelled = new Error("Dictation canceled");
      cancelled.name = "AttemptCancelledError";
      clearFinishWaiter({ kind: "reject", error: cancelled });
      clearSessionBuffers();
      subscription?.remove();
      subscription = null;
      await stopNative(id);
    },

    clearAll() {
      segments = [];
      lastError = null;
      clearSessionBuffers();
    },

    hasSegments() {
      return segments.length > 0;
    },

    dispose() {
      void this.cancel();
      segments = [];
    },
  };
}
