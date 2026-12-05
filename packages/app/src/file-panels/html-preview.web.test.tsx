// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FileHtmlPreview } from "./html-preview/index.web";

describe("FileHtmlPreview on web", () => {
  afterEach(cleanup);

  it("loads a changed document in a new frame", async () => {
    const view = render(
      <FileHtmlPreview
        html="<h1>First plan</h1>"
        filePath="/workspace/plan.html"
        workspaceRoot="/workspace"
        client={null}
        testID="preview"
      />,
    );
    const firstFrame = await view.findByTestId("preview");

    view.rerender(
      <FileHtmlPreview
        html="<h1>Changed plan</h1>"
        filePath="/workspace/plan.html"
        workspaceRoot="/workspace"
        client={null}
        testID="preview"
      />,
    );
    await waitFor(() => {
      const changedFrame = view.getByTestId("preview");
      expect(changedFrame).not.toBe(firstFrame);
      expect(decodeURIComponent(changedFrame.getAttribute("src") ?? "")).toContain("Changed plan");
    });
  });

  it("uses a sandboxed blob URL when the encoded preview exceeds the data URL limit", () => {
    // Percent encoding puts this document over the limit even though its source is smaller.
    const html = `<h1>Slides</h1><!--${" ".repeat(750_000)}-->`;
    const view = render(<FileHtmlPreview html={html} testID="preview" />);

    const blobFrame = view.getByTestId("preview");
    expect(blobFrame.getAttribute("src")).toMatch(/^blob:/);
    expect(blobFrame.getAttribute("sandbox")).toBe("allow-scripts");

    view.rerender(<FileHtmlPreview html="<h1>Slides</h1>" testID="preview" />);
    const dataFrame = view.getByTestId("preview");
    expect(dataFrame.getAttribute("src")).toMatch(/^data:text\/html/);
    expect(dataFrame.getAttribute("sandbox")).toBe("allow-scripts");
  });
});
