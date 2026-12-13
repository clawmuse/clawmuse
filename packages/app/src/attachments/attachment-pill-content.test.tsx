import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  getAgentAttachmentPillContent,
  getWorkspaceAttachmentPillContent,
} from "./attachment-pill-content";

describe("agent attachment pill content", () => {
  it("presents external resources with their provider identity", () => {
    const content = getAgentAttachmentPillContent(
      {
        type: "text",
        mimeType: "text/plain",
        title: "ENG-123 Plugin attachments",
        text: "Linear issue ENG-123: Plugin attachments",
        externalResource: {
          provider: "linear",
          providerLabel: "Linear issue",
          resourceType: "issue",
          id: "issue-uuid",
          identifier: "ENG-123",
          title: "Plugin attachments",
          url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
        },
      },
      i18n.t,
    );

    expect(content.title).toBe("Plugin attachments");
    expect(content.subtitle).toBe("Linear issue ENG-123");
  });

  it("localizes chat history attachments in Simplified Chinese for both new and legacy titles", async () => {
    await i18n.loadLanguages("zh-CN");
    const zhT = i18n.getFixedT("zh-CN");

    const untitledContent = getAgentAttachmentPillContent(
      {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        text: "<chat-history-summary>\nPrevious chat\n</chat-history-summary>",
      },
      zhT,
    );
    expect(untitledContent.title).toBe("历史对话");
    expect(untitledContent.subtitle).toBe("上一段对话");

    const legacyTitledContent = getAgentAttachmentPillContent(
      {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "<chat-history-summary>\nPrevious chat\n</chat-history-summary>",
      },
      zhT,
    );
    expect(legacyTitledContent.title).toBe("历史对话");
    expect(legacyTitledContent.subtitle).toBe("上一段对话");

    const workspaceContent = getWorkspaceAttachmentPillContent(
      {
        kind: "chat_history",
        id: "chat_history:draft-1",
        attachment: {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          title: "Chat history",
          text: "<chat-history-summary>\nPrevious chat\n</chat-history-summary>",
        },
        source: {
          serverId: "local",
          agentId: "agent-1",
        },
      },
      zhT,
    );
    expect(workspaceContent.title).toBe("历史对话");
    expect(workspaceContent.subtitle).toBe("上一段对话");
  });

  it("localizes pull request context attachment subtitles in Simplified Chinese", async () => {
    await i18n.loadLanguages("zh-CN");
    const zhT = i18n.getFixedT("zh-CN");

    expect(
      getWorkspaceAttachmentPillContent(
        {
          kind: "forge.change_request_check",
          id: "check-1",
          title: "CI / test",
          text: "logs",
        },
        zhT,
      ).subtitle,
    ).toBe("检查日志");

    expect(
      getWorkspaceAttachmentPillContent(
        {
          kind: "forge.change_request_comment",
          id: "comment-1",
          title: "alice",
          text: "comment",
        },
        zhT,
      ).subtitle,
    ).toBe("评论");

    expect(
      getWorkspaceAttachmentPillContent(
        {
          kind: "forge.change_request_review",
          id: "review-1",
          title: "bob",
          text: "review",
        },
        zhT,
      ).subtitle,
    ).toBe("审查");
  });
});
