import type { AppleDictationSession } from "./apple-dictation-session";
import type { LocalVoiceInput } from "./local-input";

export function isAppleInputAvailable(): Promise<boolean>;
export function isAppleVoiceInputSelected(voiceInputSource: "server" | "apple"): boolean;
export function createAppleInput(): LocalVoiceInput | undefined;
export function createAppleDictation(): AppleDictationSession | undefined;
