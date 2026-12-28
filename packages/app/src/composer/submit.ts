import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { i18n } from "@/i18n/i18next";
import { isDaemonConnectionLostError } from "@/utils/daemon-connection-error";

export type AgentInputSubmitResult = "noop" | "queued" | "submitted" | "failed";

function collectManagedAttachmentIds(attachments: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const attachment of attachments) {
    if (typeof attachment !== "object" || attachment === null || !("kind" in attachment)) {
      continue;
    }
    if (
      attachment.kind === "image" &&
      "metadata" in attachment &&
      typeof attachment.metadata === "object" &&
      attachment.metadata !== null &&
      "id" in attachment.metadata &&
      typeof attachment.metadata.id === "string"
    ) {
      ids.push(attachment.metadata.id);
      continue;
    }
    if (
      attachment.kind === "browser_element" &&
      "attachment" in attachment &&
      typeof attachment.attachment === "object" &&
      attachment.attachment !== null &&
      "screenshot" in attachment.attachment &&
      typeof attachment.attachment.screenshot === "object" &&
      attachment.attachment.screenshot !== null &&
      "id" in attachment.attachment.screenshot &&
      typeof attachment.attachment.screenshot.id === "string"
    ) {
      ids.push(attachment.attachment.screenshot.id);
    }
  }
  return ids;
}

export interface AgentInputSubmitActionInput<TAttachment> {
  message: string;
  attachments: TAttachment[];
  preparedAttachments?: () => TAttachment[];
  hasExternalContent?: boolean;
  allowEmptySubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  forceSend?: boolean;
  isAgentRunning: boolean;
  /** Existing conversations publish a local row and remain editable throughout delivery. */
  background?: boolean;
  canSubmit: boolean;
  /** Resolves once the host has the message in its queue. */
  queueMessage: (input: { message: string; attachments: TAttachment[] }) => Promise<void>;
  submitMessage: (input: { message: string; attachments: TAttachment[] }) => Promise<void>;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  setUserInput: (text: string) => void;
  setAttachments: (attachments: TAttachment[]) => void;
  restoreDraftOnError?: (failed: { message: string; attachments: TAttachment[] }) => void;
  getDraftRevision: () => number;
  setSendError: (message: string | null) => void;
  setIsProcessing: (isProcessing: boolean) => void;
  onSubmitError?: (error: unknown) => void;
  failedToSendMessage?: string;
}

export async function submitAgentInput<TAttachment>(
  input: AgentInputSubmitActionInput<TAttachment>,
): Promise<AgentInputSubmitResult> {
  const trimmedMessage = input.message.trim();
  const attachments = input.attachments;
  const shouldClearOnSubmit = input.submitBehavior !== "preserve-and-lock";

  if (
    !trimmedMessage &&
    attachments.length === 0 &&
    !input.hasExternalContent &&
    !input.allowEmptySubmit
  ) {
    return "noop";
  }

  if (!input.canSubmit) {
    return "noop";
  }

  const shouldQueue = input.isAgentRunning && !input.forceSend;

  // Retain local attachment files before clearing the draft so scheduled GC cannot
  // delete them while delivery is in flight (especially queued sends that add no
  // timeline row) or before a failed send restores them to the composer.
  const releaseAttachments = collectManagedAttachmentIds(attachments).map((id) =>
    retainAttachmentForGarbageCollection(id),
  );

  try {
    // Clear immediately so the submitted timeline row and composer state stay in sync,
    // and so new attachments or text added while sending are not wiped when the send settles.
    if (shouldClearOnSubmit) {
      input.setUserInput("");
      input.setAttachments([]);
      if (!shouldQueue) input.clearDraft("sent");
    }
    const submittedRevision = shouldClearOnSubmit ? input.getDraftRevision() : null;
    input.setSendError(null);
    if (!input.background) input.setIsProcessing(true);

    try {
      const deliver = shouldQueue ? input.queueMessage : input.submitMessage;
      await deliver({ message: trimmedMessage, attachments });
      if (
        shouldClearSettledDraft(
          shouldClearOnSubmit,
          shouldQueue,
          input.getDraftRevision,
          submittedRevision,
        )
      ) {
        input.clearDraft("sent");
      }
      return shouldQueue ? "queued" : "submitted";
    } catch (error) {
      input.onSubmitError?.(error);
      if (submittedRevision !== null)
        restoreRejectedDraft(input, trimmedMessage, submittedRevision);
      if (!(error instanceof SubmitErrorShownByCaller)) {
        input.setSendError(describeSendError(error, input.failedToSendMessage));
      }
      return "failed";
    } finally {
      if (!input.background) input.setIsProcessing(false);
    }
  } finally {
    for (const release of releaseAttachments) {
      release();
    }
  }
}

function restoreRejectedDraft<T>(
  input: AgentInputSubmitActionInput<T>,
  message: string,
  revision: number,
) {
  const attachments = [...input.attachments, ...(input.preparedAttachments?.() ?? [])];
  if (input.restoreDraftOnError) {
    input.restoreDraftOnError({ message, attachments });
  } else if (input.getDraftRevision() === revision) {
    input.setUserInput(message);
    input.setAttachments(attachments);
  }
}

function shouldClearSettledDraft(
  clearedComposer: boolean,
  queued: boolean,
  getDraftRevision: () => number,
  submittedRevision: number | null,
): boolean {
  return !clearedComposer || (queued && getDraftRevision() === submittedRevision);
}

/**
 * A rejection whose message the caller already shows through the composer's `error` prop. The
 * composer restores the draft and keeps no copy of the message.
 */
export class SubmitErrorShownByCaller extends Error {}

function describeSendError(error: unknown, fallback?: string): string {
  if (isDaemonConnectionLostError(error)) {
    return i18n.t("composer.errors.sendConnectionLost");
  }
  return error instanceof Error
    ? error.message
    : (fallback ?? i18n.t("composer.errors.failedToSend"));
}
