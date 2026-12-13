import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import React from "react";
import {
  CircleDot,
  FileText,
  GitPullRequest,
  MessageSquareCode,
  MousePointer2,
} from "@/components/icons/app-icons";
import { withUnistyles } from "react-native-unistyles";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import { getFileTypeLabel } from "@/attachments/file-types";
import { isPullRequestContextAttachment } from "@/attachments/workspace-attachment-utils";
import { getForgePresentation } from "@/git/forge";
import { ICON_SIZE, type Theme } from "@/styles/theme";

export interface AttachmentPillContent {
  icon: ReactNode;
  title: string;
  subtitle: string;
}

const LEGACY_CHAT_HISTORY_TITLE = "Chat history";

function getReviewSubtitle(count: number, t: TFunction): string {
  return count === 1
    ? t("message.attachments.commentsOne")
    : t("message.attachments.commentsMany", { count });
}

function getPullRequestContextSubtitle(
  attachment: WorkspaceComposerAttachment,
  t: TFunction,
): string {
  if (
    attachment.kind === "forge.change_request_check" ||
    attachment.kind === "github.pull_request_check"
  ) {
    return t("message.attachments.checkLogs");
  }
  if (
    attachment.kind === "forge.change_request_comment" ||
    attachment.kind === "github.pull_request_comment"
  ) {
    return t("message.attachments.comment");
  }
  return t("message.attachments.review");
}

function isChatHistoryTextAttachment(
  attachment: Extract<AgentAttachment, { type: "text" }>,
): boolean {
  return (
    attachment.contextKind === "chat_history" ||
    (attachment.title?.trim() === LEGACY_CHAT_HISTORY_TITLE &&
      attachment.text.startsWith("<chat-history-summary>"))
  );
}

function getChatHistoryTitle(title: string | null | undefined, t: TFunction): string {
  const trimmedTitle = title?.trim();
  if (!trimmedTitle || trimmedTitle === LEGACY_CHAT_HISTORY_TITLE) {
    return t("message.attachments.chatHistory");
  }
  return trimmedTitle;
}

function getTextAttachmentTitle(
  attachment: Extract<AgentAttachment, { type: "text" }>,
  t: TFunction,
): string {
  if (isChatHistoryTextAttachment(attachment)) {
    return getChatHistoryTitle(attachment.title, t);
  }
  return attachment.title ?? t("message.attachments.textAttachment");
}

function getTextAttachmentSubtitle(
  attachment: Extract<AgentAttachment, { type: "text" }>,
  t: TFunction,
): string {
  if (isChatHistoryTextAttachment(attachment)) {
    return t("message.attachments.previousConversation");
  }
  return t("message.attachments.text");
}

export function getAgentAttachmentPillContent(
  attachment: AgentAttachment,
  t: TFunction,
): AttachmentPillContent {
  switch (attachment.type) {
    case "review":
      return {
        icon: attachmentReviewIcon,
        title: t("message.attachments.review"),
        subtitle: getReviewSubtitle(attachment.comments.length, t),
      };
    case "forge_change_request": {
      const presentation = getForgePresentation(attachment.forge ?? "github");
      return {
        icon: attachmentGithubPrIcon,
        title: attachment.title,
        subtitle: `${presentation.changeRequestAbbrev} ${presentation.numberPrefix}${attachment.number}`,
      };
    }
    case "github_pr":
      return {
        icon: attachmentGithubPrIcon,
        title: attachment.title,
        subtitle: `PR #${attachment.number}`,
      };
    case "forge_issue":
    case "github_issue":
      return {
        icon: attachmentGithubIssueIcon,
        title: attachment.title,
        subtitle: `Issue #${attachment.number}`,
      };
    case "text":
      if (attachment.externalResource) {
        return {
          icon: attachmentGithubIssueIcon,
          title: attachment.externalResource.title,
          subtitle: `${attachment.externalResource.providerLabel} ${attachment.externalResource.identifier}`,
        };
      }
      return {
        icon: attachmentFileIcon,
        title: getTextAttachmentTitle(attachment, t),
        subtitle: getTextAttachmentSubtitle(attachment, t),
      };
    case "uploaded_file":
      return {
        icon: attachmentFileIcon,
        title: attachment.fileName,
        subtitle: getFileTypeLabel(attachment.fileName) ?? t("message.attachments.file"),
      };
  }
}

export function getWorkspaceAttachmentPillContent(
  attachment: WorkspaceComposerAttachment,
  t: TFunction,
): AttachmentPillContent {
  if (attachment.kind === "browser_element") {
    return {
      icon: attachmentBrowserIcon,
      title: attachment.attachment.tag,
      subtitle: t("composer.attachments.element"),
    };
  }
  if (isPullRequestContextAttachment(attachment)) {
    return {
      icon: attachmentFileIcon,
      title: attachment.title,
      subtitle: getPullRequestContextSubtitle(attachment, t),
    };
  }
  if (attachment.kind === "chat_history") {
    return {
      icon: attachmentFileIcon,
      title: getChatHistoryTitle(attachment.attachment.title, t),
      subtitle: t("message.attachments.previousConversation"),
    };
  }
  return {
    icon: attachmentReviewIcon,
    title: t("message.attachments.review"),
    subtitle: getReviewSubtitle(attachment.commentCount, t),
  };
}

const ThemedAttachmentFileText = withUnistyles(FileText);
const ThemedAttachmentGitPullRequest = withUnistyles(GitPullRequest);
const ThemedAttachmentCircleDot = withUnistyles(CircleDot);
const ThemedAttachmentMessageSquareCode = withUnistyles(MessageSquareCode);
const ThemedAttachmentMousePointer = withUnistyles(MousePointer2);

const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const attachmentReviewIcon = (
  <ThemedAttachmentMessageSquareCode size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const attachmentGithubPrIcon = (
  <ThemedAttachmentGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const attachmentGithubIssueIcon = (
  <ThemedAttachmentCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const attachmentFileIcon = (
  <ThemedAttachmentFileText size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const attachmentBrowserIcon = (
  <ThemedAttachmentMousePointer size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
