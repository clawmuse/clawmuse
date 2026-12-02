import { open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ProviderPersistence, ProviderTimelineItem } from "@getpaseo/plugin/server/provider";
import { resolveConversationTranscriptPath } from "./data-dir.js";
import { cleanUserInputText, parseStepLine, type TranscriptStep } from "./transcript.js";
import { AntigravityError, persistenceSchema } from "./wire.js";

type ConversationMessage = Extract<
  ProviderTimelineItem,
  { type: "user_message" | "assistant_message" }
>;
const truncatedBytes = /\n<truncated (\d+) bytes>\n/;

function transcriptId(persistence: ProviderPersistence | undefined): string {
  const data = persistenceSchema.parse(persistence?.data);
  const id = data.conversationId ?? data.sessionId;
  if (
    persistence?.version !== 1 ||
    !id ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
  ) {
    throw new Error("Invalid Antigravity transcript identity");
  }
  return id;
}

function terminalReply(step: TranscriptStep): ConversationMessage | undefined {
  if (
    step.type === "PLANNER_RESPONSE" &&
    step.source === "MODEL" &&
    step.status === "DONE" &&
    !step.error &&
    !step.toolCalls.length &&
    step.content?.trim()
  ) {
    return { type: "assistant_message", id: `reply-${step.stepIndex}`, text: step.content };
  }
  return undefined;
}

async function openTranscript(path: string): Promise<FileHandle | null> {
  try {
    return await open(path, "r");
  } catch (error) {
    // Older CLI versions may have a loadable ACP session but no local JSONL transcript.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function followsPreviousStep(index: number, previous: number | undefined): boolean {
  // agy can omit internal steps between turns, including in transcript_full.jsonl.
  return Number.isSafeInteger(index) && (previous === undefined ? index === 0 : index > previous);
}

async function readSnapshot(path: string, lastUserMessageAt?: string) {
  const file = await openTranscript(path);
  if (!file) return null;
  try {
    const start = await file.stat();
    const messages: ConversationMessage[] = [];
    let response: ConversationMessage | undefined;
    let userTime = Number.NaN;
    let lastStepIndex: number | undefined;
    let previousLine: string | undefined;
    for await (const line of file.readLines({ autoClose: false })) {
      if (!line.trim()) continue;
      // agy can append the exact same event twice in succession.
      if (line === previousLine) continue;
      previousLine = line;
      const step = parseStepLine(line, () => -1);
      if (!step || !followsPreviousStep(step.stepIndex, lastStepIndex)) {
        throw new Error("Incomplete Antigravity transcript");
      }
      lastStepIndex = step.stepIndex;
      if (step.type === "USER_INPUT") {
        const text = step.content;
        userTime = Date.parse(step.createdAt ?? "");
        if (
          step.source !== "USER_EXPLICIT" ||
          step.status !== "DONE" ||
          !Number.isFinite(userTime) ||
          !text
        ) {
          throw new Error("Unrecognized Antigravity user turn");
        }
        if (response) messages.push(response);
        messages.push({ type: "user_message", id: `user-${step.stepIndex}`, text });
      }
      // A tool, partial response or later system step invalidates a progress message.
      response = terminalReply(step);
    }
    const end = await file.stat();
    if (start.size !== end.size || start.mtimeMs !== end.mtimeMs) {
      throw new Error("Antigravity transcript is incomplete or changed during review");
    }
    verifyUserTime(userTime, lastUserMessageAt);
    if (response) messages.push(response);
    return { messages, lastStepIndex, userTime };
  } finally {
    await file.close();
  }
}

function verifyUserTime(userTime: number, lastUserMessageAt?: string): void {
  if (!lastUserMessageAt) return;
  const admittedAt = Date.parse(lastUserMessageAt);
  // agy records whole seconds; the host owns the exact message admission and delivery receipt.
  if (userTime >= Math.floor(admittedAt / 1000) * 1000) return;
  if (admittedAt === userTime + 1000) {
    throw new AntigravityError(
      "Latest user message needs its delivery receipt",
      "ACTIVITY_USER_TIME_BOUNDARY",
    );
  }
  throw new Error("Antigravity transcript predates the latest user message");
}

function matchesFullText(compact: string, full: string): boolean {
  const marker = truncatedBytes.exec(compact);
  if (!marker) return compact === full;
  const before = compact.slice(0, marker.index);
  const after = compact.slice(marker.index + marker[0].length);
  return (
    full.startsWith(before) &&
    full.endsWith(after) &&
    Buffer.byteLength(full) ===
      Buffer.byteLength(before) + Number(marker[1]) + Buffer.byteLength(after)
  );
}

/** Read user turns and their terminal replies without starting an ACP runtime. */
export async function readReviewActivity(
  dataDir: string,
  persistence: ProviderPersistence | undefined,
  lastUserMessageAt?: string,
): Promise<ProviderTimelineItem[] | null> {
  const path = resolveConversationTranscriptPath(dataDir, transcriptId(persistence));
  const compact = await readSnapshot(path, lastUserMessageAt);
  let messages = compact?.messages;
  if (!messages || messages.some((item) => truncatedBytes.test(item.text))) {
    const full = await readSnapshot(
      join(dirname(path), "transcript_full.jsonl"),
      lastUserMessageAt,
    );
    if (!compact && !full) return null;
    if (
      !full ||
      full.messages.some((item) => truncatedBytes.test(item.text)) ||
      (compact && !matchesFullSnapshot(compact, full))
    ) {
      throw new Error(
        "Complete Antigravity conversation is unavailable; keep this task for review",
      );
    }
    messages = full.messages;
  }
  for (const item of messages) {
    if (item.type !== "user_message") continue;
    item.text = cleanUserInputText(item.text);
    if (!item.text) throw new Error("Unrecognized Antigravity user turn");
  }
  return messages;
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof readSnapshot>>>;

function matchesFullSnapshot(compact: Snapshot, full: Snapshot): boolean {
  return (
    full.lastStepIndex === compact.lastStepIndex &&
    full.userTime === compact.userTime &&
    full.messages.length === compact.messages.length &&
    compact.messages.every((item, i) => {
      const original = full.messages[i];
      return (
        original &&
        original.id === item.id &&
        original.type === item.type &&
        matchesFullText(item.text, original.text)
      );
    })
  );
}
