import { describe, expect, it } from "vitest";
import { bundleHtmlPreview, type PreviewAssetReader } from "./bundle";
import { resolvePreviewBoundary } from "./paths";

function createMemoryReader(files: Record<string, string | Uint8Array>): {
  reader: PreviewAssetReader;
  reads: string[];
} {
  const reads: string[] = [];
  const encoder = new TextEncoder();
  return {
    reads,
    reader: {
      async readFile(cwd, path) {
        const key = `${cwd.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
        reads.push(key);
        const value = files[key];
        if (value === undefined) throw new Error(`ENOENT: ${key}`);
        return {
          bytes: typeof value === "string" ? encoder.encode(value) : value,
        };
      },
    },
  };
}

describe("bundleHtmlPreview", () => {
  it("makes zero file reads for self-contained HTML without local assets", async () => {
    const html = "<!doctype html><html><body><h1>Visual plan</h1></body></html>";
    const { reader, reads } = createMemoryReader({});
    const boundary = resolvePreviewBoundary({ filePath: "plan.html", workspaceRoot: "/repo" });

    const result = await bundleHtmlPreview({ html, boundary, reader });
    expect(result).toEqual({
      html,
      importMapTag: null,
      inlinedCount: 0,
      missingAssets: [],
    });
    expect(reads).toEqual([]);
  });

  it("inlines Babel JSX prototypes while leaving HTTPS CDN scripts untouched", async () => {
    const html = `<!DOCTYPE html>
<html>
<head>
<script src="https://unpkg.com/react@18.3.1/umd/react.development.js" crossorigin="anonymous"></script>
</head>
<body>
<div id="root"></div>
<script type="text/babel" src="preview/sound-tactile.jsx"></script>
</body>
</html>`;
    const { reader } = createMemoryReader({
      "/repo/docs/sound-tactile/preview/sound-tactile.jsx":
        "const App = () => <div>Hello </script> world</div>;",
    });
    const boundary = resolvePreviewBoundary({
      filePath: "docs/sound-tactile/index.html",
      workspaceRoot: "/repo",
    });

    const result = await bundleHtmlPreview({ html, boundary, reader });
    expect(result.inlinedCount).toBe(1);
    expect(result.missingAssets).toEqual([]);
    expect(result.html).toContain('src="https://unpkg.com/react@18.3.1/umd/react.development.js"');
    expect(result.html).toContain(
      '<script type="text/babel" data-paseo-src="preview/sound-tactile.jsx">',
    );
    expect(result.html).toContain("const App = () => <div>Hello <\\/script> world</div>;");
    expect(result.html).not.toMatch(/\ssrc="preview\/sound-tactile\.jsx"/);
  });

  it("preserves defer timing for local classic scripts via data URLs", async () => {
    const html = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="prototype.css">
  <script src="prototype.js" defer></script>
</head>
<body><div id="app"></div></body>
</html>`;
    const { reader } = createMemoryReader({
      "/repo/proto/prototype.css": "body { color: navy; }",
      "/repo/proto/prototype.js": 'document.getElementById("app").textContent = "ready";',
    });
    const boundary = resolvePreviewBoundary({
      filePath: "proto/index.html",
      workspaceRoot: "/repo",
    });

    const result = await bundleHtmlPreview({ html, boundary, reader });
    expect(result.inlinedCount).toBe(2);
    expect(result.html).toContain('<style data-paseo-href="prototype.css">');
    expect(result.html).toContain("body { color: navy; }");
    expect(result.html).toContain('data-paseo-src="prototype.js"');
    expect(result.html).toMatch(
      /<script defer[^>]*src="data:text\/javascript;base64,[^"]+"><\/script>/,
    );
  });

  it("inlines nested CSS @import, CSS url(), images, and inline style backgrounds", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const html = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="css/main.css">
  <style>.inline-bg { background: url("assets/logo.png"); }</style>
</head>
<body>
  <img src="assets/logo.png" alt="logo">
  <div style="background-image: url('assets/logo.png')"></div>
</body>
</html>`;
    const { reader, reads } = createMemoryReader({
      "/repo/css/main.css":
        '@import "./tokens.css";\n.hero { background: url(../assets/logo.png); }',
      "/repo/css/tokens.css": ":root { --ink: #111; }",
      "/repo/assets/logo.png": pngBytes,
    });
    const boundary = resolvePreviewBoundary({ filePath: "index.html", workspaceRoot: "/repo" });

    const result = await bundleHtmlPreview({ html, boundary, reader });
    expect(result.html).toContain(":root { --ink: #111; }");
    expect(result.html).toContain("data:image/png;base64,iVBORw==");
    // Shared logo.png is deduplicated across CSS, <style>, <img>, and inline style.
    expect(reads.filter((item) => item === "/repo/assets/logo.png")).toHaveLength(1);
  });

  it("bundles local ES modules (including cyclic imports) via importmap", async () => {
    const html = `<!doctype html>
<html><body>
<script type="module" src="./main.js"></script>
</body></html>`;
    const { reader } = createMemoryReader({
      "/repo/app/main.js": 'import { greet } from "./a.js"; console.log(greet());',
      "/repo/app/a.js":
        'import { suffix } from "./b.js"; export const greet = () => "hi" + suffix;',
      "/repo/app/b.js": 'import "./a.js"; export const suffix = "!";',
    });
    const boundary = resolvePreviewBoundary({ filePath: "app/index.html", workspaceRoot: "/repo" });

    const result = await bundleHtmlPreview({ html, boundary, reader });
    expect(result.importMapTag).not.toBeNull();
    expect(result.importMapTag).toContain('<script type="importmap">');
    expect(result.importMapTag).toContain("https://paseo-preview.invalid/mod/app/main.js");
    expect(result.importMapTag).toContain("https://paseo-preview.invalid/mod/app/a.js");
    expect(result.importMapTag).toContain("https://paseo-preview.invalid/mod/app/b.js");
    expect(result.html).toContain('import "https://paseo-preview.invalid/mod/app/main.js";');
  });

  it("records missing local assets and refuses path traversal outside the workspace", async () => {
    const html = `<script src="./missing.js"></script><script src="../../etc/passwd"></script>`;
    const { reader, reads } = createMemoryReader({});
    const boundary = resolvePreviewBoundary({ filePath: "index.html", workspaceRoot: "/repo" });

    const result = await bundleHtmlPreview({ html, boundary, reader });
    expect(result.missingAssets).toEqual(["missing.js"]);
    expect(reads).toEqual(["/repo/missing.js"]);
  });
});
