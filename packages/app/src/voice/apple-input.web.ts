import type { AppleDictationSession } from "./apple-dictation-session";
import type { LocalVoiceInput } from "./local-input";

export async function isAppleInputAvailable(): Promise<boolean> {
  return false;
}

export function isAppleVoiceInputSelected(_voiceInputSource: "server" | "apple"): boolean {
  return false;
}

export function createAppleInput(): LocalVoiceInput | undefined {
  return undefined;
}

export function createAppleDictation(): AppleDictationSession | undefined {
  return undefined;
}
