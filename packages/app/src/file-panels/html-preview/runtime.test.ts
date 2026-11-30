import { describe, expect, it } from "vitest";
import {
  createHtmlPreviewRuntimeTag,
  HTML_PREVIEW_BRIDGE_CHANNEL,
  parseHtmlPreviewBridgeRequest,
  serializeHtmlPreviewBridgeReply,
} from "./runtime";

describe("html-preview runtime bridge", () => {
  it("parses valid bridge messages from objects and JSON strings", () => {
    expect(
      parseHtmlPreviewBridgeRequest({
        channel: HTML_PREVIEW_BRIDGE_CHANNEL,
        type: "readFile",
        requestId: "r1",
        href: "./data.json",
      }),
    ).toEqual({
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "readFile",
      requestId: "r1",
      href: "./data.json",
    });

    expect(
      parseHtmlPreviewBridgeRequest(
        JSON.stringify({
          channel: HTML_PREVIEW_BRIDGE_CHANNEL,
          type: "navigate",
          href: "sound-tactile/index.html",
        }),
      ),
    ).toEqual({
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "navigate",
      href: "sound-tactile/index.html",
    });

    expect(
      parseHtmlPreviewBridgeRequest({
        channel: HTML_PREVIEW_BRIDGE_CHANNEL,
        type: "runtimeIssue",
        kind: "resource",
        message: "Failed to load https://unpkg.com/react",
        source: "https://unpkg.com/react",
      }),
    ).toEqual({
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "runtimeIssue",
      kind: "resource",
      message: "Failed to load https://unpkg.com/react",
      source: "https://unpkg.com/react",
    });
  });

  it("ignores unrelated messages and malformed payloads", () => {
    expect(parseHtmlPreviewBridgeRequest("not-json")).toBeNull();
    expect(
      parseHtmlPreviewBridgeRequest({ type: "readFile", requestId: "r1", href: "a" }),
    ).toBeNull();
    expect(
      parseHtmlPreviewBridgeRequest({
        channel: HTML_PREVIEW_BRIDGE_CHANNEL,
        type: "unknown",
      }),
    ).toBeNull();
  });

  it("escapes script closings and line separators when serializing replies", () => {
    const serialized = serializeHtmlPreviewBridgeReply({
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "readFileResult",
      requestId: "r1",
      ok: false,
      status: 404,
      mime: "text/plain",
      error: "</script>\u2028\u2029",
    });
    expect(serialized).not.toContain("</script");
    expect(serialized).not.toContain("\u2028");
    expect(serialized).not.toContain("\u2029");
  });

  it("produces a syntactically valid inline runtime script tag", () => {
    const tag = createHtmlPreviewRuntimeTag({ currentFileName: "index.html" });
    expect(tag.startsWith("<script>")).toBe(true);
    expect(tag.endsWith("</script>")).toBe(true);
    const body = tag.slice("<script>".length, -"</script>".length);
    // Validate syntax via Function constructor without executing DOM hooks.
    expect(() => new Function(body)).not.toThrow();
  });
});
