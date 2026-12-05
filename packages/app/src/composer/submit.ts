import { i18n } from "@/i18n/i18next";

export type AgentInputSubmitResult = "noop" | "queued" | "submitted" | "failed";

export interface AgentInputSubmitActionInput<TAttachment> {
  message: string;
  attachments: TAttachment[];
  hasExternalContent?: boolean;
  allowEmptySubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  forceSend?: boolean;
  isAgentRunning: boolean;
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

  // Clear immediately so the submitted timeline row and composer state stay in sync,
  // and so new attachments or text added while sending are not wiped when the send settles.
  if (shouldClearOnSubmit) {
    input.setUserInput("");
    input.setAttachments([]);
    if (!shouldQueue) input.clearDraft("sent");
  }
  const submittedRevision = shouldClearOnSubmit ? input.getDraftRevision() : null;
  input.setSendError(null);
  input.setIsProcessing(true);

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
    input.setIsProcessing(false);
    return shouldQueue ? "queued" : "submitted";
  } catch (error) {
    input.onSubmitError?.(error);
    if (shouldClearOnSubmit) {
      if (input.restoreDraftOnError) {
        input.restoreDraftOnError({ message: trimmedMessage, attachments });
      } else if (input.getDraftRevision() === submittedRevision) {
        input.setUserInput(trimmedMessage);
        input.setAttachments(attachments);
      }
    }
    input.setSendError(
      error instanceof Error
        ? error.message
        : (input.failedToSendMessage ?? i18n.t("composer.errors.failedToSend")),
    );
    input.setIsProcessing(false);
    return "failed";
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
