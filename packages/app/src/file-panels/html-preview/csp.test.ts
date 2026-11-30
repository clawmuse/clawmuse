import { describe, expect, it } from "vitest";
import { withPreviewCsp } from "./csp";

describe("withPreviewCsp", () => {
  it("places UTF-8 charset and CSP before the complete source document", () => {
    const source =
      "\u00a0<!-- untrusted --!><!doctype html \"'><script>location='https://example.com'</script>";
    const output = withPreviewCsp(source);

    expect(output).toMatch(
      /^<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/,
    );
    expect(output.endsWith(source)).toBe(true);
    expect(output.indexOf("Content-Security-Policy")).toBeLessThan(output.indexOf("<script>"));
  });

  it("keeps the original document intact and injects optional head prefix after CSP", () => {
    const source = "<!doctype html><html><head></head><body><h1>Visual plan</h1></body></html>";
    const output = withPreviewCsp(source, { headPrefix: "<script>window.__boot=1;</script>" });

    expect(output).toContain(source);
    expect(output.indexOf("Content-Security-Policy")).toBeLessThan(
      output.indexOf("window.__boot=1;"),
    );
    expect(output.indexOf("window.__boot=1;")).toBeLessThan(output.indexOf(source));
  });

  it("drops a leading BOM before appending the source", () => {
    const output = withPreviewCsp("\uFEFF<!doctype html><h1>Plan</h1>");

    expect(output.includes("\uFEFF")).toBe(false);
    expect(output).toContain("<!doctype html><h1>Plan</h1>");
  });

  it("allows HTTPS CDN subresources while keeping fetch/XHR egress and frame escape blocked", () => {
    const document = withPreviewCsp("<h1>Plan</h1>");

    expect(document).toContain("default-src 'none'");
    expect(document).toContain("connect-src 'none'");
    expect(document).toContain("form-action 'none'");
    expect(document).toContain("base-uri 'none'");
    expect(document).toContain("frame-src 'none'");
    expect(document).toContain("object-src 'none'");
    expect(document).toContain("script-src 'unsafe-inline' 'unsafe-eval' blob: data: https:");
    expect(document).toContain("style-src 'unsafe-inline' blob: data: https:");
    expect(document).toContain("img-src data: blob: https:");
    expect(document).toContain("font-src data: blob: https:");
  });

  it("handles pathological source without parsing it", () => {
    const source = `${"<!--".repeat(10_000)}${'"'.repeat(10_000)}<html></html>`;

    expect(withPreviewCsp(source).endsWith(source)).toBe(true);
  });
});
