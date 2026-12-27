import type {
  AudioCaptureStopOptions,
  AudioEngine,
  AudioEngineCallbacks,
  AudioEngineOptions,
  AudioPlaybackSource,
} from "./audio-engine-types";

import { i18n } from "@/i18n/i18next";
import { AudioCaptureStartError } from "./audio-engine-types";
import { createNativeEngineLease, type NativeEngineLease } from "./native-engine-lease";
import { createPlaybackQueue } from "./playback";
import { playPcm16, resamplePcm16 } from "./pcm";

interface NativeSubscription {
  remove(): void;
}

interface MicrophonePermission {
  granted: boolean;
}

export interface TwoWayAudioStopOptions {
  signal?: AbortSignal;
}

/** The surface of `@getpaseo/expo-two-way-audio` the engine drives. */
export interface TwoWayAudioModule {
  initialize(): Promise<boolean>;
  tearDown(): void;
  /** Starts conversation capture. Resolves `true` once the device is open. */
  startRecording(): boolean | Promise<boolean>;
  /** Rejects when the device cannot be opened; a rejection that is an `AudioCaptureStartError` keeps its reason. */
  startDictation(): boolean | Promise<boolean>;
  /** Stops capture and drains in-flight frames unless `options?.signal` aborts. */
  stopRecording(options?: TwoWayAudioStopOptions): Promise<void>;
  releaseAudioSession(): void;
  isRecording?(): boolean;
  playPCMData(data: Uint8Array): void;
  getMicrophonePermissionsAsync(): Promise<MicrophonePermission>;
  requestMicrophonePermissionsAsync(): Promise<MicrophonePermission>;
  addExpoTwoWayAudioEventListener(
    event: "onMicrophoneData",
    listener: (event: { data: Uint8Array }) => void,
  ): NativeSubscription;
  addExpoTwoWayAudioEventListener(
    event: "onInputVolumeLevelData",
    listener: (event: { data: number }) => void,
  ): NativeSubscription;
  addExpoTwoWayAudioEventListener(
    event: "onAudioInterruption",
    listener: (event: { data: string }) => void,
  ): NativeSubscription;
}

export interface NativeAudioEngineDeps {
  native: TwoWayAudioModule & Parameters<typeof playPcm16>[3];
  /** Plays encoded audio (wav, mp3, ...) through the platform player. */
  playEncodedAudio(
    bytes: Uint8Array,
    mimeType: string,
    signal: AbortSignal,
    context: { isCaptureActive(): boolean },
  ): Promise<number>;
}

type CaptureState =
  | { kind: "idle" }
  | { kind: "active" }
  | { kind: "stopping"; abort: AbortController; done: Promise<void> };

function createAbortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

// Voice mode and dictation each create an engine, but the native module holds a single engine
// per app. Every JS engine on the same module shares one lease, so one engine's teardown
// cannot free the native engine another still uses (#4147).
const leases = new WeakMap<TwoWayAudioModule, NativeEngineLease>();
const captures = new WeakMap<TwoWayAudioModule, Set<symbol>>();
const drains = new WeakMap<TwoWayAudioModule, Promise<void>>();

function leaseFor(native: TwoWayAudioModule): NativeEngineLease {
  let lease = leases.get(native);
  if (!lease) {
    lease = createNativeEngineLease(native);
    leases.set(native, lease);
  }
  return lease;
}

export function createNativeAudioEngine(
  deps: NativeAudioEngineDeps,
  callbacks: AudioEngineCallbacks,
  options?: AudioEngineOptions,
): AudioEngine {
  const { native } = deps;
  const lease = leaseFor(native);
  const nativeOwner = Symbol();
  const captureUsers = captures.get(native) ?? new Set<symbol>();
  captures.set(native, captureUsers);

  const refs: {
    initialized: boolean;
    capture: CaptureState;
    muted: boolean;
    destroyed: boolean;
  } = {
    initialized: false,
    capture: { kind: "idle" },
    muted: false,
    destroyed: false,
  };

  const isCaptureActive = (): boolean =>
    captureUsers.size > 0 || drains.has(native) || native.isRecording?.() === true;
  const isCaptureRunning = (): boolean => refs.capture.kind === "active";

  const microphoneSubscription = native.addExpoTwoWayAudioEventListener(
    "onMicrophoneData",
    (event: { data: Uint8Array }) => {
      if (
        refs.destroyed ||
        refs.capture.kind === "idle" ||
        refs.muted ||
        (refs.capture.kind === "stopping" && refs.capture.abort.signal.aborted)
      ) {
        return;
      }
      callbacks.onCaptureData(event.data);
    },
  );
  const volumeSubscription = native.addExpoTwoWayAudioEventListener(
    "onInputVolumeLevelData",
    (event: { data: number }) => {
      if (refs.destroyed || refs.capture.kind !== "active") {
        return;
      }
      const level = refs.muted ? 0 : event.data;
      callbacks.onVolumeLevel(level);
    },
  );
  const interruptionSubscription = native.addExpoTwoWayAudioEventListener(
    "onAudioInterruption",
    (event: { data: string }) => {
      if (refs.destroyed) {
        return;
      }
      if (event.data === "capture_paused" || event.data === "capture_resumed") {
        if (refs.capture.kind === "active") {
          callbacks.onCaptureAvailabilityChange?.(event.data === "capture_resumed");
        }
        return;
      }
      if (event.data !== "blocked") {
        return;
      }
      captureUsers.delete(nativeOwner);
      const wasCaptureActive = refs.capture.kind === "active";
      if (refs.capture.kind === "stopping") {
        refs.capture.abort.abort();
      }
      refs.capture = { kind: "idle" };
      refs.muted = false;
      callbacks.onVolumeLevel(0);
      if (wasCaptureActive) {
        callbacks.onInterruption?.();
      }
    },
  );

  let initializing: Promise<void> | null = null;
  async function ensureInitialized(): Promise<void> {
    if (refs.destroyed) {
      throw new Error("Audio engine destroyed");
    }
    if (refs.initialized) {
      return;
    }
    initializing ??= (async () => {
      try {
        await lease.acquire();
        if (refs.destroyed) {
          releaseNativeEngine();
          throw new Error("Audio engine destroyed");
        }
        refs.initialized = true;
      } finally {
        initializing = null;
      }
    })();
    await initializing;
  }

  /**
   * Release the OS audio session as soon as we are neither capturing nor playing.
   * Holding it keeps the user's background music paused — on iOS the non-mixing
   * `.playAndRecord` category survives backgrounding and is re-asserted on every
   * foreground, so an unreleased session means their music never comes back.
   */
  function releaseSessionIfIdle(): void {
    if (!refs.initialized || refs.destroyed) {
      return;
    }
    if (isCaptureActive() || playback.isPlaying() || streamTimers.size > 0) {
      return;
    }
    // The wrapper no-ops on binaries whose native module predates this function.
    native.releaseAudioSession();
  }

  async function ensureMicrophonePermission(): Promise<void> {
    const permission = await native.getMicrophonePermissionsAsync().catch(() => null);
    if (permission?.granted) return;

    let cause: unknown;
    try {
      if ((await native.requestMicrophonePermissionsAsync()).granted) return;
    } catch (error) {
      cause = error;
    }
    throw new AudioCaptureStartError(
      "permissionDenied",
      i18n.t("common.errors.microphonePermissionDenied"),
      { cause },
    );
  }

  function releaseNativeEngine(): void {
    try {
      // Native keeps the session active while any wrapper is capturing or playing.
      native.releaseAudioSession();
    } finally {
      lease.release();
    }
  }

  async function waitForPendingStop(): Promise<void> {
    // The last owner's stop drains the same microphone a different engine may reopen.
    while (refs.capture.kind === "stopping" || drains.has(native)) {
      await (refs.capture.kind === "stopping" ? refs.capture.done : drains.get(native));
      if (refs.destroyed) {
        throw new Error("Audio engine destroyed");
      }
    }
  }

  async function playAudio(audio: AudioPlaybackSource, signal: AbortSignal): Promise<number> {
    const bytes = new Uint8Array(await audio.arrayBuffer());
    if (signal.aborted) throw new Error("Playback stopped");
    if (audio.type.startsWith("audio/pcm")) {
      await ensureInitialized();
      if (signal.aborted) throw new Error("Playback stopped");
      return playPcm16(bytes, audio.type, signal, native);
    }
    return deps.playEncodedAudio(bytes, audio.type, signal, {
      isCaptureActive,
    });
  }
  const playback = createPlaybackQueue(playAudio, releaseSessionIfIdle);
  let streamEnd = 0;
  const streamTimers = new Map<ReturnType<typeof setTimeout>, (error: Error) => void>();
  function stopStream(): void {
    const hadStream = streamTimers.size > 0;
    streamEnd = 0;
    for (const [timer, reject] of streamTimers) {
      clearTimeout(timer);
      reject(new Error("Playback stopped"));
    }
    streamTimers.clear();
    if (hadStream) native.stopPlayback();
  }
  function streamPcm(bytes: Uint8Array, sampleRate: number): Promise<void> {
    if (!refs.initialized || refs.destroyed)
      return Promise.reject(new Error("Audio engine is not initialized"));
    if (!bytes.byteLength || bytes.byteLength % 2)
      return Promise.reject(new Error("Invalid PCM16 chunk"));
    const now = Date.now();
    if (streamEnd - now > 15_000) return Promise.reject(new Error("Voice playback fell behind"));
    const pcm = resamplePcm16(bytes, sampleRate, 16000);
    streamEnd = Math.max(now, streamEnd) + pcm.length / 32;
    return new Promise<void>((resolve, reject) => {
      try {
        native.resumePlayback();
        native.playPCMData(pcm);
        const timer = setTimeout(
          () => {
            streamTimers.delete(timer);
            resolve();
          },
          Math.max(0, streamEnd - now),
        );
        streamTimers.set(timer, reject);
      } catch (error) {
        reject(error);
      }
    });
  }

  return {
    async initialize() {
      await ensureInitialized();
    },

    async destroy() {
      if (refs.destroyed) {
        return;
      }
      refs.destroyed = true;
      try {
        stopStream();
        playback.destroy();
        if (refs.capture.kind === "stopping") {
          refs.capture.abort.abort();
          await refs.capture.done;
        } else if (refs.capture.kind === "active") {
          refs.capture = { kind: "idle" };
          if (captureUsers.delete(nativeOwner) && captureUsers.size === 0) {
            await native.stopRecording({ signal: createAbortedSignal() });
          }
        }
        refs.muted = false;
        callbacks.onVolumeLevel(0);
      } finally {
        microphoneSubscription.remove();
        volumeSubscription.remove();
        interruptionSubscription.remove();
        if (refs.initialized) {
          refs.initialized = false;
          releaseNativeEngine();
        }
      }
    },

    async startCapture() {
      if (refs.destroyed) {
        throw new Error("Audio engine destroyed");
      }
      await waitForPendingStop();
      if (isCaptureRunning()) {
        return;
      }

      await ensureMicrophonePermission();
      await ensureInitialized();
      if (refs.destroyed) {
        throw new Error("Audio engine destroyed");
      }
      await waitForPendingStop();
      if (isCaptureRunning()) {
        return;
      }
      const isRecording = await (options?.captureMode === "dictation"
        ? native.startDictation()
        : native.startRecording());
      if (refs.destroyed) {
        // The device opened for an engine that no longer exists; give its capture back.
        if (captureUsers.size === 0 && !drains.has(native)) {
          await native.stopRecording({ signal: createAbortedSignal() });
        }
        throw new Error("Audio engine destroyed");
      }
      if (!isRecording) {
        releaseSessionIfIdle();
        throw new AudioCaptureStartError(
          "startFailed",
          i18n.t("common.errors.microphoneCaptureUnavailable"),
        );
      }
      refs.capture = { kind: "active" };
      captureUsers.add(nativeOwner);
    },

    async stopCapture(stopOptions?: AudioCaptureStopOptions) {
      const discard = stopOptions?.discard ?? false;
      if (refs.capture.kind === "stopping") {
        if (discard) {
          refs.capture.abort.abort();
        }
        await refs.capture.done;
        return;
      }
      if (refs.capture.kind !== "active") {
        refs.muted = false;
        callbacks.onVolumeLevel(0);
        callbacks.onCaptureAvailabilityChange?.(true);
        releaseSessionIfIdle();
        return;
      }

      const stopAbort = new AbortController();
      if (discard) {
        stopAbort.abort();
      }

      let finishStopping!: () => void;
      const done = new Promise<void>((resolve) => {
        finishStopping = resolve;
      });
      const stoppingState: CaptureState = { kind: "stopping", abort: stopAbort, done };
      // Publish the complete stopping state (controller + completion promise) before invoking
      // any external callbacks so a reentrant stopCapture/startCapture/destroy sees it atomically.
      refs.capture = stoppingState;
      const shouldStopNative = captureUsers.delete(nativeOwner) && captureUsers.size === 0;
      if (shouldStopNative) drains.set(native, done);

      try {
        callbacks.onVolumeLevel(0);
        callbacks.onCaptureAvailabilityChange?.(true);
        if (shouldStopNative) await native.stopRecording({ signal: stopAbort.signal });
      } finally {
        if (refs.capture === stoppingState) {
          refs.capture = { kind: "idle" };
        }
        refs.muted = false;
        if (drains.get(native) === done) drains.delete(native);
        finishStopping();
        releaseSessionIfIdle();
      }
    },

    toggleMute() {
      refs.muted = !refs.muted;
      if (refs.muted) {
        callbacks.onVolumeLevel(0);
      }
      return refs.muted;
    },

    isMuted() {
      return refs.muted;
    },

    play: playback.play,
    streamPcm,
    stop() {
      stopStream();
      playback.stop();
    },
    clearQueue: playback.clearQueue,
    isPlaying: () => streamTimers.size > 0 || playback.isPlaying(),
  };
}
