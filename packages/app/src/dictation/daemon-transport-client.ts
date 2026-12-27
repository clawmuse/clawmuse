import { accountRequest } from "@/clawmuse/transport";
import { i18n } from "@/i18n/i18next";
import { DictationStreamError } from "@getpaseo/client";
import { DaemonConnectionError, type DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { DictationTransportClient } from "./transcription-transport";

export type DaemonDictationClientSource = Pick<
  DaemonClient,
  | "isConnected"
  | "startDictationStream"
  | "sendDictationStreamChunk"
  | "finishDictationStream"
  | "cancelDictationStream"
  | "subscribeConnectionStatus"
  | "subscribeRawMessages"
> &
  Partial<Pick<DaemonClient, "getDaemonConfig" | "getLastServerInfoMessage">>;

async function getOfficialCredential(client: DaemonDictationClientSource) {
  const account = await accountRequest("/get-session").catch(() => null);
  if (account?.status !== 200 || !(account.data as { session?: unknown } | null)?.session)
    return undefined;
  const settings = await client.getDaemonConfig?.();
  if (settings?.config.speech?.dictation.service === "custom") return undefined;
  if (settings?.config.speech?.dictation.enabled === false)
    throw new DictationStreamError(i18n.t("speechSettings.dictationDisabled"), {
      retryable: false,
    });
  if (!client.getLastServerInfoMessage?.()?.features?.officialVoice)
    throw new DictationStreamError(i18n.t("speechSettings.officialHostUpdate"), {
      retryable: false,
    });
  const result = await accountRequest("/clawmuse/official/session", {});
  const credential = (result.data as { credential?: string } | null)?.credential;
  if (result.status !== 200 || !credential)
    throw new Error(i18n.t("speechSettings.officialUnavailable"));
  return credential;
}

function isDaemonConnectionLost(error: unknown): boolean {
  if (error instanceof DaemonConnectionError && error.code === "DAEMON_CONNECTION_LOST") {
    return true;
  }
  return error instanceof DictationStreamError && isDaemonConnectionLost(error.cause);
}

/**
 * Adapts a DaemonClient to DictationTransportClient, isolating raw wire-frame decoding
 * and SDK-specific disconnect error wrapping behind the transport port.
 */
export function createDaemonDictationTransportClient(
  client: DaemonDictationClientSource,
): DictationTransportClient {
  return {
    getOfficialCredential: client.getDaemonConfig ? () => getOfficialCredential(client) : undefined,
    get isConnected() {
      return client.isConnected;
    },
    startDictationStream(dictationId, format, options) {
      return client.startDictationStream(dictationId, format, options);
    },
    sendDictationStreamChunk(dictationId, seq, audio, format) {
      return client.sendDictationStreamChunk(dictationId, seq, audio, format);
    },
    finishDictationStream(dictationId, finalSeq) {
      return client.finishDictationStream(dictationId, finalSeq);
    },
    cancelDictationStream(dictationId) {
      client.cancelDictationStream(dictationId);
    },
    subscribeConnectionStatus(listener) {
      return client.subscribeConnectionStatus(listener);
    },
    subscribeStreamEvents(listener) {
      return client.subscribeRawMessages((message) => {
        if (message.type === "dictation_stream_ack") {
          listener({
            type: "ack",
            dictationId: message.payload.dictationId,
            ackSeq: message.payload.ackSeq,
          });
          return;
        }
        if (message.type === "dictation_stream_partial") {
          listener({
            type: "partial",
            dictationId: message.payload.dictationId,
            text: message.payload.text ?? "",
          });
          return;
        }
        if (message.type === "dictation_stream_error") {
          listener({
            type: "error",
            dictationId: message.payload.dictationId,
            error: new DictationStreamError(message.payload.error, message.payload),
          });
        }
      });
    },
    isDisconnectError: isDaemonConnectionLost,
  };
}
