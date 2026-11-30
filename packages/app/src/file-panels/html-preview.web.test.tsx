// @vitest-environment jsdom

import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FileHtmlPreview } from "./html-preview/index.web";

describe("FileHtmlPreview on web", () => {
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
});
