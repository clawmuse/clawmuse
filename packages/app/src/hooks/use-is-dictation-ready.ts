import { useCallback } from "react";

import { useVoiceInputPreference } from "@/voice/dictation-source";
import { useSessionStore } from "@/stores/session-store";
import { getVoiceReadinessState } from "@/utils/server-info-capabilities";

export function useIsDictationReady({ serverId }: { serverId: string }): boolean {
  const { isAppleLocalDictation } = useVoiceInputPreference();
  const dictationCapabilityEnabled = useSessionStore(
    useCallback(
      (state) => {
        const serverInfo = state.sessions[serverId]?.serverInfo ?? null;
        return (
          getVoiceReadinessState({
            serverInfo,
            mode: "dictation",
          })?.enabled ?? null
        );
      },
      [serverId],
    ),
  );

  // Offline local capture stays allowed unless host config explicitly disables dictation.
  return isAppleLocalDictation || dictationCapabilityEnabled !== false;
}
