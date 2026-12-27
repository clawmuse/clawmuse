import { useContext, useMemo } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useLocalQuery } from "@/data/query";
import { queryClient as appQueryClient } from "@/data/query-client";
import { loadAppSettingsFromStorage } from "@/hooks/use-settings";
import {
  APP_SETTINGS_QUERY_KEY,
  normalizeAppSettings,
  type AppSettings,
} from "@/hooks/use-settings/storage";
import { resolveAppleSpeechLocale } from "./apple-speech-locale";
import { isAppleVoiceInputSelected } from "./apple-input";

export interface VoiceInputPreference {
  voiceInputSource: "server" | "apple";
  appleSpeechLocale: string;
  isAppleLocalDictation: boolean;
  isLoaded: boolean;
}

export function useVoiceInputPreference(): VoiceInputPreference {
  const contextClient = useContext(QueryClientContext);
  const client = contextClient ?? appQueryClient;
  const { data } = useLocalQuery<AppSettings>(
    {
      queryKey: APP_SETTINGS_QUERY_KEY,
      queryFn: () => loadAppSettingsFromStorage(),
      dataShape: "value",
      staleTimeMs: "untilInvalidated",
      refetchOnMount: false,
      gcTime: Infinity,
    },
    client,
  );
  return useMemo(() => {
    const normalized = normalizeAppSettings(data);
    return {
      voiceInputSource: normalized.voiceInputSource,
      appleSpeechLocale: resolveAppleSpeechLocale(normalized),
      isAppleLocalDictation: isAppleVoiceInputSelected(normalized.voiceInputSource),
      isLoaded: data !== undefined,
    };
  }, [data]);
}

export async function resolveCurrentVoiceInputPreference(current: VoiceInputPreference): Promise<{
  voiceInputSource: "server" | "apple";
  appleSpeechLocale: string;
  isAppleLocalDictation: boolean;
}> {
  if (current.isLoaded) {
    return {
      voiceInputSource: current.voiceInputSource,
      appleSpeechLocale: current.appleSpeechLocale,
      isAppleLocalDictation: current.isAppleLocalDictation,
    };
  }
  const stored = await loadAppSettingsFromStorage();
  return {
    voiceInputSource: stored.voiceInputSource,
    appleSpeechLocale: resolveAppleSpeechLocale(stored),
    isAppleLocalDictation: isAppleVoiceInputSelected(stored.voiceInputSource),
  };
}
