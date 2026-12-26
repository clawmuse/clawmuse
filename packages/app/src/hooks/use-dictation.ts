import { Buffer } from "buffer";
import { accountRequest } from "@/clawmuse/transport";
import { subscribeAccountChange } from "@/clawmuse/account-activity";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AudioCaptureStartError, type AudioCaptureStartFailure } from "@/audio";
import { DictationStreamSender } from "@/dictation/dictation-stream-sender";
import { completeDictation } from "@/dictation/result";
import { useDictationAudioSource } from "@/hooks/use-dictation-audio-source";
import { generateMessageId } from "@/types/stream";
import { AttemptGuard } from "@/utils/attempt-guard";
import type { AppleDictationSession } from "@/voice/apple-dictation-session";
import { createAppleDictation } from "@/voice/apple-input";
import {
  resolveCurrentVoiceInputPreference,
  useVoiceInputPreference,
} from "@/voice/dictation-source";
import {
  DURATION_TICK_MS,
  PCM_DICTATION_FORMAT,
  toError,
  type DictationStatus,
  type UseDictationOptions,
  type UseDictationResult,
} from "./use-dictation.shared";

type ActiveDictationMode = "server" | "apple";

const IDLE: DictationStatus = { kind: "idle" };

export function awaitsDictationDecision(status: DictationStatus) {
  return status.kind === "failed" || status.kind === "empty";
}

function isDictationStartBlocked({
  statusKind,
  gate,
  isRecording,
  isProcessing,
  canStart,
}: {
  statusKind: DictationStatus["kind"];
  gate: { starting: boolean; confirming: boolean; cancelling: boolean };
  isRecording: boolean;
  isProcessing: boolean;
  canStart?: () => boolean;
}): boolean {
  if (
    statusKind === "empty" ||
    gate.starting ||
    gate.confirming ||
    gate.cancelling ||
    isRecording ||
    isProcessing
  ) {
    return true;
  }
  return canStart ? !canStart() : false;
}

export function useDictation(options: UseDictationOptions): UseDictationResult {
  const { t } = useTranslation();
  const {
    targetKey,
    client,
    onTranscript,
    onPartialTranscript,
    onError,
    onPermanentFailure,
    canStart,
    canConfirm,
    enableDuration = false,
    appleDictation,
  } = options;

  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [startError, setStartError] = useState<AudioCaptureStartFailure | null>(null);
  const clearStartError = useCallback(() => setStartError(null), []);
  const [status, setStatus] = useState<DictationStatus>(IDLE);
  const latestPartialTranscriptRef = useRef("");

  const voicePreference = useVoiceInputPreference();
  const voicePreferenceRef = useRef(voicePreference);
  voicePreferenceRef.current = voicePreference;

  const [activeSource, setActiveSource] = useState<ActiveDictationMode | null>(null);
  const activeModeRef = useRef<ActiveDictationMode>("server");
  const failedModeRef = useRef<ActiveDictationMode | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const onPartialTranscriptRef = useRef(onPartialTranscript);
  useEffect(() => {
    onPartialTranscriptRef.current = onPartialTranscript;
  }, [onPartialTranscript]);

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const onPermanentFailureRef = useRef(onPermanentFailure);
  useEffect(() => {
    onPermanentFailureRef.current = onPermanentFailure;
  }, [onPermanentFailure]);

  const isRecordingRef = useRef(isRecording);
  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);
  const isRecordingActive = useCallback(() => isRecordingRef.current, []);

  const isProcessingRef = useRef(isProcessing);
  useEffect(() => {
    isProcessingRef.current = isProcessing;
  }, [isProcessing]);

  const durationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptGuardRef = useRef(new AttemptGuard());
  // Cancelled when the target changes. Separate from transcription: cancelling that keeps a start.
  const startGuardRef = useRef(new AttemptGuard());
  // These guard the one microphone, so they stay held across a target change until it lets go.
  const actionGateRef = useRef({ starting: false, cancelling: false });
  // A confirm waits on the host, so each target gets a gate of its own.
  const confirmGateRef = useRef({ busy: false });
  // A recorder hands over its last audio as it stops, after the stream was already cancelled.
  const discardsAudioRef = useRef(false);

  const appleSessionRef = useRef<AppleDictationSession | null | undefined>(undefined);
  if (appleDictation !== undefined) {
    appleSessionRef.current = appleDictation;
  } else if (appleSessionRef.current === undefined) {
    appleSessionRef.current = createAppleDictation() ?? null;
  }

  const officialClientRef = useRef(client);
  officialClientRef.current = client;
  const senderRef = useRef<DictationStreamSender | null>(null);
  if (!senderRef.current) {
    senderRef.current = new DictationStreamSender({
      getOfficialCredential: async () => {
        const account = await accountRequest("/get-session").catch(() => ({
          status: 0,
          data: null,
        }));
        if (account.status !== 200 || !(account.data as { session?: unknown } | null)?.session)
          return undefined;
        const settings =
          typeof officialClientRef.current?.getDaemonConfig === "function"
            ? await officialClientRef.current.getDaemonConfig()
            : undefined;
        if (settings?.config.speech?.dictation.service === "custom") return undefined;
        if (settings?.config.speech?.dictation.enabled === false)
          throw new Error(t("speechSettings.dictationDisabled"));
        if (!officialClientRef.current?.getLastServerInfoMessage()?.features?.officialVoice)
          throw new Error(t("speechSettings.officialHostUpdate"));
        const result = await accountRequest("/clawmuse/official/session", {});
        const credential = (result.data as { credential?: string }).credential;
        if (result.status !== 200 || !credential)
          throw new Error(t("speechSettings.officialUnavailable"));
        return credential;
      },
      client,
      format: PCM_DICTATION_FORMAT,
      createDictationId: generateMessageId,
    });
  }
  useEffect(() => {
    senderRef.current?.setClient(client);
  }, [client]);

  const stopDurationTracking = useCallback(() => {
    if (durationIntervalRef.current) {
      clearInterval(durationIntervalRef.current);
      durationIntervalRef.current = null;
    }
  }, []);

  const startDurationTracking = useCallback(() => {
    if (!enableDuration || durationIntervalRef.current) {
      return;
    }
    durationIntervalRef.current = setInterval(() => {
      setDuration((prev) => prev + 1);
    }, DURATION_TICK_MS);
  }, [enableDuration]);

  useEffect(() => {
    if (!enableDuration) {
      stopDurationTracking();
      setDuration(0);
    }
  }, [enableDuration, stopDurationTracking]);

  const reportError = useCallback(
    (err: unknown, context?: string) => {
      const original = toError(err);
      const normalized =
        activeModeRef.current === "apple" && original.message === "RecogRejected"
          ? new Error(t("speechSettings.assistantPhase.recognition_failed"))
          : original;
      if (normalized.name === "AttemptCancelledError") {
        return;
      }
      if (context) {
        console.error(`[useDictation] ${context}`, normalized);
      } else {
        console.error("[useDictation]", normalized);
      }
      setError(normalized.message);
      onErrorRef.current?.(normalized);
    },
    [t],
  );

  const publishPartialTranscript = useCallback((next: string) => {
    latestPartialTranscriptRef.current = next;
    setPartialTranscript(next);
    onPartialTranscriptRef.current?.(next, { requestId: generateMessageId() });
  }, []);

  const clearTranscriptState = useCallback(() => {
    latestPartialTranscriptRef.current = "";
    setPartialTranscript("");
  }, []);

  const clearStreamingState = useCallback(() => {
    senderRef.current?.clearAll();
    appleSessionRef.current?.clearAll();
    failedModeRef.current = null;
    clearTranscriptState();
  }, [clearTranscriptState]);

  const startNewStream = useCallback(
    async (reason: string) => {
      if (!client) throw new Error(t("privacy.unavailable"));
      await senderRef.current?.restartStream(reason);
    },
    [client, t],
  );

  const ensureFinalTranscript = useCallback(async (finalSeq: number): Promise<string> => {
    const result = await senderRef.current!.finish(finalSeq);
    return result.text;
  }, []);

  useEffect(() => {
    if (!client) {
      return;
    }
    return client.subscribeConnectionStatus((next) => {
      if (
        next.status !== "connected" ||
        !isRecordingRef.current ||
        activeModeRef.current === "apple"
      ) {
        return;
      }
      void startNewStream("reconnect").catch((err) => {
        reportError(err, "Failed to restart dictation stream after reconnect");
      });
    });
  }, [client, reportError, startNewStream]);

  useEffect(() => {
    if (!client) {
      return;
    }
    return client.on("dictation_stream_partial", (message) => {
      if (message.type !== "dictation_stream_partial" || activeModeRef.current === "apple") {
        return;
      }
      const activeDictationId = senderRef.current?.getDictationId();
      if (!activeDictationId || message.payload.dictationId !== activeDictationId) {
        return;
      }
      publishPartialTranscript(message.payload.text ?? "");
    });
  }, [client, publishPartialTranscript]);

  const handleStreamingTranscriptionSuccess = useCallback(
    (text: string, requestId: string) => {
      setIsProcessing(false);
      isProcessingRef.current = false;
      const recording =
        activeModeRef.current === "apple"
          ? {
              getSegmentCount: () => (appleSessionRef.current?.hasSegments() ? 1 : 0),
              clearAll: () => appleSessionRef.current?.clearAll(),
            }
          : senderRef.current!;
      const result = completeDictation({
        finalText: text,
        partialText: latestPartialTranscriptRef.current,
        recording,
      });
      if (result.kind === "empty") {
        failedModeRef.current = activeModeRef.current;
        setStatus(result);
        return;
      }
      setDuration(0);
      setStatus(IDLE);
      clearTranscriptState();
      onTranscriptRef.current?.(result.text, { requestId });
    },
    [clearTranscriptState],
  );

  const hasCapturedSegments = useCallback((mode: ActiveDictationMode): boolean => {
    if (mode === "apple") {
      return Boolean(appleSessionRef.current?.hasSegments());
    }
    return Boolean(senderRef.current?.hasSegments());
  }, []);

  const handleDictationFailure = useCallback(
    (failure: unknown) => {
      const normalized = toError(failure);
      const failureId = generateMessageId();
      stopDurationTracking();
      setIsProcessing(false);
      isProcessingRef.current = false;
      isRecordingRef.current = false;
      setIsRecording(false);

      const mode = activeModeRef.current;
      if (hasCapturedSegments(mode)) {
        failedModeRef.current = mode;
        setStatus({ kind: "failed" });
        onPermanentFailureRef.current?.(normalized, { requestId: failureId });
      } else {
        failedModeRef.current = null;
        setStatus(IDLE);
      }

      reportError(normalized, "Failed to complete dictation");
    },
    [hasCapturedSegments, reportError, stopDurationTracking],
  );

  const audio = useDictationAudioSource({
    onPcmSegment: (audioData, pcmBytes) => {
      if (discardsAudioRef.current) {
        return;
      }
      if (activeModeRef.current === "apple") {
        const bytes = pcmBytes ?? Uint8Array.from(Buffer.from(audioData, "base64"));
        appleSessionRef.current?.append(bytes);
        return;
      }
      senderRef.current?.enqueueSegment(audioData);
    },
    onError: (err) => {
      onErrorRef.current?.(err);
    },
    onInterruption: () => {
      if (activeModeRef.current === "apple") {
        void appleSessionRef.current?.cancel().catch(() => undefined);
      } else {
        try {
          senderRef.current?.cancel();
        } catch {
          // no-op
        }
      }
      handleDictationFailure(new Error("Dictation was interrupted by another audio source."));
    },
  });
  const audioStopRef = useRef(audio.stop);
  useEffect(() => {
    audioStopRef.current = audio.stop;
  }, [audio.stop]);

  const handleAppleRecognitionError = useCallback(
    (failure: Error) => {
      // Confirmation and replay await the session result and report it exactly once.
      if (isProcessingRef.current) return;
      void audioStopRef.current().catch(() => undefined);
      handleDictationFailure(failure);
    },
    [handleDictationFailure],
  );

  const startActiveRecognition = useCallback(
    async (mode: ActiveDictationMode, locale: string) => {
      if (mode === "apple") {
        const appleSession = appleSessionRef.current;
        if (!appleSession) {
          throw new Error(t("speechSettings.appleUnavailable"));
        }
        await appleSession.start(generateMessageId(), locale, {
          onPartial: publishPartialTranscript,
          onError: handleAppleRecognitionError,
        });
        return;
      }
      if (client?.isConnected) {
        await startNewStream("start");
      }
    },
    [client, handleAppleRecognitionError, publishPartialTranscript, startNewStream, t],
  );

  const startDictation = useCallback(async () => {
    if (
      isDictationStartBlocked({
        statusKind: status.kind,
        gate: {
          starting: actionGateRef.current.starting,
          confirming: confirmGateRef.current.busy,
          cancelling: actionGateRef.current.cancelling,
        },
        isRecording: isRecordingRef.current,
        isProcessing: isProcessingRef.current,
        canStart,
      })
    ) {
      return;
    }

    actionGateRef.current.starting = true;
    const startId = startGuardRef.current.next();
    setError(null);
    setStartError(null);
    setPartialTranscript("");
    setDuration(0);
    setIsProcessing(false);
    setActiveSource(null);
    setStatus({ kind: "recording" });
    clearStreamingState();

    let captureStarted = false;
    try {
      const preference = await resolveCurrentVoiceInputPreference(voicePreferenceRef.current);
      const mode: ActiveDictationMode = preference.isAppleLocalDictation ? "apple" : "server";
      activeModeRef.current = mode;
      setActiveSource(mode);

      if (mode === "server" && !client) {
        throw new Error(t("privacy.unavailable"));
      }
      if (mode === "apple" && !appleSessionRef.current) {
        throw new Error(t("speechSettings.appleUnavailable"));
      }

      await audio.start();
      if (!startGuardRef.current.isCurrent(startId)) {
        await audio.stop();
        return;
      }
      captureStarted = true;
      discardsAudioRef.current = false;
      const recognitionStart = startActiveRecognition(mode, preference.appleSpeechLocale);
      isRecordingRef.current = true;
      setIsRecording(true);
      if (enableDuration) {
        startDurationTracking();
      }
      await recognitionStart;
    } catch (err) {
      if (err instanceof Error && err.name === "AttemptCancelledError") return;
      await audio.stop().catch(() => undefined);
      await appleSessionRef.current?.cancel().catch(() => undefined);
      if (!startGuardRef.current.isCurrent(startId)) {
        return;
      }
      stopDurationTracking();
      isRecordingRef.current = false;
      setIsRecording(false);
      setStatus(IDLE);
      if (captureStarted) {
        reportError(err, "Failed to start dictation stream");
      } else {
        console.error("[useDictation] Failed to start dictation capture", err);
        setStartError(err instanceof AudioCaptureStartError ? err.reason : "startFailed");
      }
    } finally {
      actionGateRef.current.starting = false;
    }
  }, [
    status,
    audio,
    canStart,
    clearStreamingState,
    client,
    enableDuration,
    reportError,
    startActiveRecognition,
    startDurationTracking,
    stopDurationTracking,
    t,
  ]);

  const cancelDictation = useCallback(async () => {
    attemptGuardRef.current.cancel();
    if (actionGateRef.current.cancelling) {
      return;
    }
    if (!isRecordingRef.current && !isProcessingRef.current) {
      return;
    }
    actionGateRef.current.cancelling = true;
    stopDurationTracking();
    setDuration(0);
    setError(null);

    try {
      if (activeModeRef.current === "apple") {
        await appleSessionRef.current?.cancel().catch(() => undefined);
      } else {
        try {
          senderRef.current?.cancel();
        } catch {
          // no-op
        }
      }
      await audio.stop();
    } catch (err) {
      reportError(err, "Failed to cancel dictation");
    } finally {
      isRecordingRef.current = false;
      setIsRecording(false);
      setIsProcessing(false);
      isProcessingRef.current = false;
      setStatus(IDLE);
      clearStreamingState();
      actionGateRef.current.cancelling = false;
    }
  }, [audio, clearStreamingState, reportError, stopDurationTracking]);

  const finalizeTranscriptForMode = useCallback(
    async (mode: ActiveDictationMode): Promise<string | null> => {
      if (mode === "apple") {
        return appleSessionRef.current?.finish() ?? null;
      }
      const finalSeq = senderRef.current?.getFinalSeq() ?? -1;
      if (finalSeq < 0) {
        return null;
      }
      return ensureFinalTranscript(finalSeq);
    },
    [ensureFinalTranscript],
  );

  const confirmDictation = useCallback(async () => {
    const gate = confirmGateRef.current;
    if (gate.busy || actionGateRef.current.cancelling) {
      return;
    }
    if (!isRecordingRef.current || isProcessingRef.current) {
      return;
    }
    const confirmAllowed = canConfirm ? canConfirm() : true;
    if (!confirmAllowed) {
      return;
    }

    gate.busy = true;
    setError(null);
    stopDurationTracking();
    setIsProcessing(true);
    isProcessingRef.current = true;

    const attemptId = attemptGuardRef.current.next();

    try {
      await audio.stop();
      attemptGuardRef.current.assertCurrent(attemptId);

      setStatus({ kind: "uploading" });
      isRecordingRef.current = false;
      setIsRecording(false);

      const transcriptText = await finalizeTranscriptForMode(activeModeRef.current);
      if (transcriptText === null) {
        handleStreamingTranscriptionSuccess("", generateMessageId());
        return;
      }
      attemptGuardRef.current.assertCurrent(attemptId);
      handleStreamingTranscriptionSuccess(transcriptText, generateMessageId());
    } catch (err) {
      if (!attemptGuardRef.current.isCurrent(attemptId)) {
        return;
      }
      handleDictationFailure(err);
    } finally {
      gate.busy = false;
    }
  }, [
    audio,
    canConfirm,
    finalizeTranscriptForMode,
    handleDictationFailure,
    handleStreamingTranscriptionSuccess,
    stopDurationTracking,
  ]);

  const retryFailedDictation = useCallback(async () => {
    const mode = failedModeRef.current;
    if (!mode || isProcessingRef.current || !hasCapturedSegments(mode)) {
      return;
    }
    activeModeRef.current = mode;
    setError(null);
    setStatus({ kind: "uploading" });
    setIsProcessing(true);
    isProcessingRef.current = true;

    const attemptId = attemptGuardRef.current.next();

    try {
      let text: string;
      if (mode === "apple") {
        text = await appleSessionRef.current!.retry();
      } else {
        if (!client?.isConnected) {
          throw new Error(t("common.errors.daemonClientDisconnected"));
        }
        senderRef.current!.resetStreamForReplay();
        const finalSeq = senderRef.current!.getFinalSeq();
        text = await ensureFinalTranscript(finalSeq);
      }
      attemptGuardRef.current.assertCurrent(attemptId);
      handleStreamingTranscriptionSuccess(text, generateMessageId());
    } catch (err) {
      if (!attemptGuardRef.current.isCurrent(attemptId)) {
        return;
      }
      handleDictationFailure(err);
    }
  }, [
    client,
    ensureFinalTranscript,
    handleDictationFailure,
    handleStreamingTranscriptionSuccess,
    hasCapturedSegments,
    t,
  ]);

  const discardFailedDictation = useCallback(() => {
    setIsProcessing(false);
    isProcessingRef.current = false;
    setDuration(0);
    setStatus(IDLE);
    setError(null);
    clearStreamingState();
  }, [clearStreamingState]);

  const reset = useCallback(() => {
    setIsRecording(false);
    isRecordingRef.current = false;
    setIsProcessing(false);
    isProcessingRef.current = false;
    stopDurationTracking();
    setDuration(0);
    setError(null);
    setStartError(null);
    setStatus(IDLE);
    void appleSessionRef.current?.cancel().catch(() => undefined);
    clearStreamingState();
  }, [clearStreamingState, stopDurationTracking]);

  // A transcript belongs to the conversation it was spoken to, so a target change drops the
  // recording, any upload in flight and whatever it had to say.
  const abandon = useCallback(() => {
    startGuardRef.current.cancel();
    attemptGuardRef.current.cancel();
    confirmGateRef.current = { busy: false };
    discardsAudioRef.current = true;
    senderRef.current?.cancel();
    if (isRecordingRef.current) {
      void audioStopRef.current().catch(() => undefined);
    }
    reset();
  }, [reset]);

  useLayoutEffect(() => abandon, [abandon, targetKey]);

  // The cleanup above drops the recording on unmount too, and the audio source stops itself.
  // Only the sender and Apple session are left to release.
  useEffect(
    () => () => {
      appleSessionRef.current?.dispose();
      senderRef.current?.dispose();
    },
    [],
  );

  useEffect(
    () =>
      subscribeAccountChange(() => {
        attemptGuardRef.current.cancel();
        stopDurationTracking();
        setDuration(0);
        isProcessingRef.current = false;
        setIsProcessing(false);
        senderRef.current?.cancel();
        void appleSessionRef.current?.cancel().catch(() => undefined);
        isRecordingRef.current = false;
        setIsRecording(false);
        setStatus({ kind: "idle" });
        void audio.stop().catch(console.error);
      }),
    [audio, stopDurationTracking],
  );

  return {
    isRecording,
    isRecordingActive,
    isProcessing,
    partialTranscript,
    volume: audio.volume,
    activeSource: status.kind === "idle" ? null : activeSource,
    duration,
    error,
    startError,
    clearStartError,
    status: status.kind === "recording" && audio.isPaused ? { kind: "paused" } : status,
    startDictation,
    cancelDictation,
    confirmDictation,
    retryFailedDictation,
    discardFailedDictation,
    reset,
  };
}

export type {
  DictationStatus,
  UseDictationOptions,
  UseDictationResult,
} from "./use-dictation.shared";
