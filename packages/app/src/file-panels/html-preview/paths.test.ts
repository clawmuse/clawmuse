import { describe, expect, it } from "vitest";
import {
  inferPreviewMimeType,
  isHtmlFilePath,
  previewDirectoryOf,
  resolveLocalPreviewAsset,
  resolvePreviewBoundary,
} from "./paths";

describe("html-preview paths", () => {
  it("resolves workspace-relative assets and confines traversal to the workspace root", () => {
    const boundary = resolvePreviewBoundary({
      filePath: "docs/design-reference/sound-tactile/index.html",
      workspaceRoot: "/repo/qo",
    });
    expect(boundary).toEqual({
      boundaryRoot: "/repo/qo",
      currentDirectory: "/repo/qo/docs/design-reference/sound-tactile",
      currentFilePath: "/repo/qo/docs/design-reference/sound-tactile/index.html",
    });

    expect(
      resolveLocalPreviewAsset({ reference: "preview/sound-tactile.jsx", boundary: boundary! }),
    ).toEqual({
      cwd: "/repo/qo",
      path: "docs/design-reference/sound-tactile/preview/sound-tactile.jsx",
      absolutePath: "/repo/qo/docs/design-reference/sound-tactile/preview/sound-tactile.jsx",
      displayPath: "docs/design-reference/sound-tactile/preview/sound-tactile.jsx",
    });

    expect(
      resolveLocalPreviewAsset({
        reference: "../ai-talk-v3/preview/QO%20%E9%B8%A5%E8%AF%AD%20v3.dc.html?v=1#top",
        boundary: boundary!,
      }),
    ).toEqual({
      cwd: "/repo/qo",
      path: "docs/design-reference/ai-talk-v3/preview/QO 鸥语 v3.dc.html",
      absolutePath: "/repo/qo/docs/design-reference/ai-talk-v3/preview/QO 鸥语 v3.dc.html",
      displayPath: "docs/design-reference/ai-talk-v3/preview/QO 鸥语 v3.dc.html",
    });

    // Root-relative resolves inside workspaceRoot, never filesystem root.
    expect(
      resolveLocalPreviewAsset({ reference: "/assets/logo.png", boundary: boundary! }),
    ).toEqual({
      cwd: "/repo/qo",
      path: "assets/logo.png",
      absolutePath: "/repo/qo/assets/logo.png",
      displayPath: "assets/logo.png",
    });

    // Escaping above workspaceRoot is rejected.
    expect(
      resolveLocalPreviewAsset({ reference: "../../../../etc/passwd", boundary: boundary! }),
    ).toBeNull();
  });

  it("confines files outside the workspace to their own directory", () => {
    const boundary = resolvePreviewBoundary({
      filePath: "/tmp/proto/index.html",
      workspaceRoot: "/repo/qo",
    });
    expect(boundary?.boundaryRoot).toBe("/tmp/proto");
    expect(resolveLocalPreviewAsset({ reference: "./app.js", boundary: boundary! })?.path).toBe(
      "app.js",
    );
    expect(
      resolveLocalPreviewAsset({ reference: "../secret.txt", boundary: boundary! }),
    ).toBeNull();
  });

  it("ignores remote URLs, fragments, data URLs, and special schemes", () => {
    const boundary = resolvePreviewBoundary({
      filePath: "index.html",
      workspaceRoot: "/repo/qo",
    })!;
    for (const ref of [
      "",
      "#section",
      "https://unpkg.com/react@18.3.1/umd/react.development.js",
      "http://example.com/a.js",
      "//cdn.example.com/a.js",
      "data:image/png;base64,abc",
      "blob:https://example.com/123",
      "mailto:test@example.com",
      "javascript:void(0)",
    ]) {
      expect(resolveLocalPreviewAsset({ reference: ref, boundary })).toBeNull();
    }
  });

  it("resolves nested assets relative to an explicit stylesheet or module directory", () => {
    const boundary = resolvePreviewBoundary({
      filePath: "docs/index.html",
      workspaceRoot: "/repo/qo",
    })!;
    const cssLocation = resolveLocalPreviewAsset({ reference: "styles/main.css", boundary })!;
    const fontLocation = resolveLocalPreviewAsset({
      reference: "../fonts/nunito.woff2",
      boundary,
      fromDirectory: previewDirectoryOf(cssLocation),
    });
    expect(fontLocation?.path).toBe("docs/fonts/nunito.woff2");
  });

  it("identifies HTML file paths and infers MIME types for prototype extensions", () => {
    expect(isHtmlFilePath("sound-tactile/index.html#demo")).toBe(true);
    expect(isHtmlFilePath("page.HTM?dark=1")).toBe(true);
    expect(isHtmlFilePath("preview/sound-tactile.jsx")).toBe(false);

    expect(inferPreviewMimeType("preview/sound-tactile.jsx", "application/octet-stream")).toBe(
      "text/babel; charset=utf-8",
    );
    expect(inferPreviewMimeType("styles.css", "text/plain")).toBe("text/css; charset=utf-8");
    expect(inferPreviewMimeType("assets/icon.svg")).toBe("image/svg+xml");
    expect(inferPreviewMimeType("photo.png", "image/png")).toBe("image/png");
  });
});
