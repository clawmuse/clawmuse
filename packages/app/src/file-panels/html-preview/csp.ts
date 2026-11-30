// A preview renders a local HTML file (including multi-file prototypes bundled from the
// workspace) inside an isolated opaque origin. Inline scripts/styles, workspace-bundled
// assets, and HTTPS CDN subresources (React/Babel/Tailwind/fonts/images) load by default
// so prototypes work without extra taps. Network egress via fetch/XHR/WebSocket/beacon,
// form posts, plugins, and nested frames remain blocked (`connect-src 'none'`); relative
// workspace `fetch()` / `XMLHttpRequest` calls are served through the host bridge instead.
//
// What CSP alone does NOT stop: the document navigating itself (`navigate-to` was dropped
// from CSP3, and `<meta http-equiv="refresh">` needs no script). The opaque origin bounds
// that surface: no access to Paseo's DOM, cookies, or real storage. Native narrows it
// further in `index.tsx` by refusing navigation after the initial load.
const POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data: https:",
  "style-src 'unsafe-inline' blob: data: https:",
  "img-src data: blob: https:",
  "font-src data: blob: https:",
  "media-src data: blob: https:",
  "worker-src blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "object-src 'none'",
].join("; ");

const CHARSET_META = `<meta charset="utf-8">`;
const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`;

// The policy must reach the parser before any markup the document declares, and it only
// counts if it lands in `<head>`. Prepending our doctype, UTF-8 charset (kept within the
// 1024-byte prescan window even when an inline runtime script follows), and CSP avoids
// reimplementing the HTML tokenizer's initial insertion mode. Any DOCTYPE in the source
// becomes a stray DOCTYPE token that the parser ignores while staying in standards mode.
const PROLOGUE = `<!doctype html>${CHARSET_META}${CSP_META}`;

// Left where it is, a BOM would sit mid-document and render as a zero-width space.
const BOM = "\uFEFF";

export interface PreviewCspOptions {
  /** Optional head elements (such as importmap and runtime bridge script) placed right after CSP. */
  headPrefix?: string;
}

export function withPreviewCsp(html: string, options?: PreviewCspOptions): string {
  const source = html.startsWith(BOM) ? html.slice(BOM.length) : html;
  const headPrefix = options?.headPrefix ?? "";
  return `${PROLOGUE}${headPrefix}${source}`;
}
