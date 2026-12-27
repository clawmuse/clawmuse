import { DictationStreamError } from "@getpaseo/client";
import { i18n } from "@/i18n/i18next";
import type { AppleDictationSession } from "@/voice/apple-dictation-session";
import type {
  DictationTransportClient,
  DictationTransportStreamEvent,
} from "./transcription-transport";

function recognitionError(error: unknown): DictationStreamError {
  const message = error instanceof Error ? error.message : String(error);
  return new DictationStreamError(
    message === "RecogRejected"
      ? i18n.t("speechSettings.assistantPhase.recognition_failed")
      : message,
    { retryable: false, cause: error },
  );
}

/** This adapter receives only the selected local session. Host connectivity cannot redirect a replay. */
export function createAppleDictationTransportClient(
  session: AppleDictationSession,
  locale: string,
): DictationTransportClient {
  let activeId: string | null = null;
  let emit: ((event: DictationTransportStreamEvent) => void) | undefined;
  return {
    isConnected: true,
    isDisconnectError: () => false,
    subscribeConnectionStatus(listener) {
      listener({ status: "connected" });
      return () => {};
    },
    subscribeStreamEvents(listener) {
      emit = listener;
      return () => {
        emit = undefined;
        activeId = null;
        session.dispose();
      };
    },
    async startDictationStream(dictationId) {
      activeId = dictationId;
      try {
        await session.start(dictationId, locale, {
          onPartial: (text) => emit?.({ type: "partial", dictationId, text }),
          // AppleDictationSession holds recognition errors until finish, including
          // the normal rejection of a silent tap as capture stops.
        });
      } catch (error) {
        throw recognitionError(error);
      }
    },
    async appendPcm16(pcm16) {
      session.append(pcm16);
    },
    async sendDictationStreamChunk() {
      throw new Error("Apple dictation requires local PCM");
    },
    async finishDictationStream(dictationId) {
      try {
        const text = await session.finish();
        // A silent result from the local VAD overrides any tentative text.
        return { dictationId, text, authoritative: true };
      } catch (error) {
        throw recognitionError(error);
      } finally {
        if (activeId === dictationId) {
          activeId = null;
          session.clearAll();
        }
      }
    },
    cancelDictationStream(dictationId) {
      if (activeId !== dictationId) return;
      activeId = null;
      void session.cancel();
      session.clearAll();
    },
  };
}
