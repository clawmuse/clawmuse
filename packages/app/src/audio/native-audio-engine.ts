import type {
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

/** The surface of `@getpaseo/expo-two-way-audio` the engine drives. */
export interface TwoWayAudioModule {
  initialize(): Promise<boolean>;
  tearDown(): void;
  /** May return a promise: `true` settles once the device is open, `false` once it has closed. */
  toggleRecording(value: boolean): boolean | Promise<boolean>;
  /** Rejects when the device cannot be opened; a rejection that is an `AudioCaptureStartError` keeps its reason. */
  startDictation(): boolean | Promise<boolean>;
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

// Voice mode and dictation each create an engine, but the native module holds a single engine
// per app. Every JS engine on the same module shares one lease, so one engine's teardown
// cannot free the native engine another still uses (#4147).
const leases = new WeakMap<TwoWayAudioModule, NativeEngineLease>();
const captures = new WeakMap<TwoWayAudioModule, Set<symbol>>();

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
    captureActive: boolean;
    muted: boolean;
    destroyed: boolean;
  } = {
    initialized: false,
    captureActive: false,
    muted: false,
    destroyed: false,
  };

  const microphoneSubscription = native.addExpoTwoWayAudioEventListener(
    "onMicrophoneData",
    (event: { data: Uint8Array }) => {
      if (!refs.captureActive || refs.muted) {
        return;
      }
      const pcm = event.data;
      callbacks.onCaptureData(pcm);
    },
  );
  const volumeSubscription = native.addExpoTwoWayAudioEventListener(
    "onInputVolumeLevelData",
    (event: { data: number }) => {
      if (!refs.captureActive) {
        return;
      }
      const level = refs.muted ? 0 : event.data;
      callbacks.onVolumeLevel(level);
    },
  );
  const interruptionSubscription = native.addExpoTwoWayAudioEventListener(
    "onAudioInterruption",
    (event: { data: string }) => {
      if (event.data === "capture_paused" || event.data === "capture_resumed") {
        if (refs.captureActive) {
          callbacks.onCaptureAvailabilityChange?.(event.data === "capture_resumed");
        }
        return;
      }
      if (event.data !== "blocked") {
        return;
      }
      const wasCaptureActive = refs.captureActive;
      refs.captureActive = false;
      captureUsers.delete(nativeOwner);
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
    if (captureUsers.size > 0 || playback.isPlaying() || streamTimers.size > 0) {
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

  async function playAudio(audio: AudioPlaybackSource, signal: AbortSignal): Promise<number> {
    const bytes = new Uint8Array(await audio.arrayBuffer());
    if (signal.aborted) throw new Error("Playback stopped");
    if (audio.type.startsWith("audio/pcm")) {
      await ensureInitialized();
      if (signal.aborted) throw new Error("Playback stopped");
      return playPcm16(bytes, audio.type, signal, native);
    }
    return deps.playEncodedAudio(bytes, audio.type, signal, {
      isCaptureActive: () => native.isRecording?.() ?? captureUsers.size > 0,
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

  async function releaseCapture(): Promise<void> {
    refs.captureActive = false;
    if (captureUsers.delete(nativeOwner) && captureUsers.size === 0) {
      await native.toggleRecording(false);
    }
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
        await releaseCapture();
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
      if (refs.captureActive) {
        return;
      }

      await ensureMicrophonePermission();
      await ensureInitialized();
      if (refs.destroyed) {
        throw new Error("Audio engine destroyed");
      }
      if (refs.captureActive) {
        return;
      }
      const isRecording = await (options?.captureMode === "dictation"
        ? native.startDictation()
        : native.toggleRecording(true));
      if (refs.destroyed) {
        // The device opened for an engine that no longer exists; give its capture back.
        await native.toggleRecording(false);
        throw new Error("Audio engine destroyed");
      }
      if (!isRecording) {
        releaseSessionIfIdle();
        throw new AudioCaptureStartError(
          "startFailed",
          i18n.t("common.errors.microphoneCaptureUnavailable"),
        );
      }
      refs.captureActive = true;
      captureUsers.add(nativeOwner);
    },

    async stopCapture() {
      refs.captureActive = false;
      const shouldStopNative = captureUsers.delete(nativeOwner) && captureUsers.size === 0;
      refs.muted = false;
      callbacks.onVolumeLevel(0);
      callbacks.onCaptureAvailabilityChange?.(true);
      if (shouldStopNative) {
        await native.toggleRecording(false);
      }
      releaseSessionIfIdle();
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
