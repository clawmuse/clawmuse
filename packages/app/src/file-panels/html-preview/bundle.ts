import { Parser } from "htmlparser2";
import { decodeUtf8 } from "@/utils/decode-utf8";
import {
  inferPreviewMimeType,
  previewDirectoryOf,
  resolveLocalPreviewAsset,
  type PreviewBoundary,
  type PreviewFileLocation,
} from "./paths";

export interface PreviewAssetReadResult {
  bytes: Uint8Array;
  mime?: string;
}

export interface PreviewAssetReader {
  readFile(cwd: string, path: string): Promise<PreviewAssetReadResult>;
}

export interface BundleHtmlPreviewInput {
  html: string;
  boundary: PreviewBoundary | null;
  reader: PreviewAssetReader | null;
  maxAssetBytes?: number;
  maxTotalInlinedBytes?: number;
  maxAssetCount?: number;
}

export interface BundleHtmlPreviewResult {
  html: string;
  /** Optional `<script type="importmap">` block when local ES modules were bundled without an existing importmap to merge into. */
  importMapTag: string | null;
  inlinedCount: number;
  missingAssets: string[];
}

const DEFAULT_MAX_ASSET_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_ASSET_COUNT = 128;

const VIRTUAL_MODULE_PREFIX = "https://paseo-preview.invalid/mod/";

const CLASSIC_JS_TYPES = new Set([
  "",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "application/x-javascript",
  "text/x-javascript",
]);

const ICON_REL_TOKENS = new Set(["icon", "shortcut", "apple-touch-icon", "mask-icon"]);

interface Replacement {
  start: number;
  end: number;
  value: string;
}

interface ParsedLinkTag {
  kind: "link";
  start: number;
  end: number;
  rawTag: string;
  attribs: Record<string, string>;
}

interface ParsedScriptTag {
  kind: "script";
  start: number;
  openEnd: number;
  end: number;
  bodyStart: number;
  bodyEnd: number;
  rawOpenTag: string;
  attribs: Record<string, string>;
  body: string;
}

interface ParsedStyleTag {
  kind: "style";
  bodyStart: number;
  bodyEnd: number;
  body: string;
}

interface ParsedAttrTag {
  kind: "attrTag";
  name: string;
  start: number;
  end: number;
  rawTag: string;
  attribs: Record<string, string>;
}

type ParsedNode = ParsedLinkTag | ParsedScriptTag | ParsedStyleTag | ParsedAttrTag;

const MEDIA_ATTR_BY_TAG: Readonly<Record<string, readonly string[]>> = {
  img: ["src", "srcset"],
  source: ["src", "srcset"],
  video: ["src", "poster"],
  audio: ["src"],
  image: ["href", "xlink:href"],
};

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function escapeScriptBody(code: string): string {
  return code.replace(/<(\/script)/gi, "<\\$1");
}

function escapeStyleBody(css: string): string {
  return css.replace(/<(\/style)/gi, "<\\$1");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatOpenTag(tagName: string, attribs: Record<string, string>): string {
  const parts: string[] = [tagName];
  for (const [key, value] of Object.entries(attribs)) {
    if (value === "") {
      parts.push(key);
    } else {
      parts.push(`${key}="${escapeHtmlAttr(value)}"`);
    }
  }
  return `<${parts.join(" ")}>`;
}

function omitAttribs(
  attribs: Record<string, string>,
  omit: readonly string[],
): Record<string, string> {
  const omitSet = new Set(omit.map((key) => key.toLowerCase()));
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(attribs)) {
    if (!omitSet.has(key.toLowerCase())) {
      next[key] = value;
    }
  }
  return next;
}

function hasBooleanAttr(attribs: Record<string, string>, name: string): boolean {
  return Object.keys(attribs).some((key) => key.toLowerCase() === name);
}

function getAttr(attribs: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(attribs)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function replaceSingleTagAttribute(rawTag: string, attrName: string, nextValue: string): string {
  const escapedName = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(\\s${escapedName}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s"'=<>\\x60/]+)`,
    "i",
  );
  return rawTag.replace(pattern, `$1"${escapeHtmlAttr(nextValue)}"`);
}

function parseRelevantHtmlNodes(html: string): ParsedNode[] {
  const nodes: ParsedNode[] = [];
  let activeScript: {
    start: number;
    openEnd: number;
    rawOpenTag: string;
    attribs: Record<string, string>;
  } | null = null;
  let activeStyle: {
    openEnd: number;
  } | null = null;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const lower = name.toLowerCase();
        const start = parser.startIndex;
        const end = parser.endIndex;
        const rawTag = html.slice(start, end + 1);

        if (lower === "script") {
          activeScript = { start, openEnd: end, rawOpenTag: rawTag, attribs: { ...attribs } };
          return;
        }
        if (lower === "style") {
          activeStyle = { openEnd: end };
          return;
        }
        if (lower === "link") {
          nodes.push({ kind: "link", start, end: end + 1, rawTag, attribs: { ...attribs } });
          return;
        }

        const mediaAttrs = MEDIA_ATTR_BY_TAG[lower];
        const hasMediaAttr = mediaAttrs?.some((attr) => getAttr(attribs, attr) !== undefined);
        const inlineStyle = getAttr(attribs, "style");
        const hasStyleUrl = inlineStyle !== undefined && /url\s*\(/i.test(inlineStyle);
        if (hasMediaAttr || hasStyleUrl) {
          nodes.push({
            kind: "attrTag",
            name: lower,
            start,
            end: end + 1,
            rawTag,
            attribs: { ...attribs },
          });
        }
      },
      onclosetag(name, isImplied) {
        const lower = name.toLowerCase();
        if (lower === "script" && activeScript) {
          const bodyStart = activeScript.openEnd + 1;
          const bodyEnd = isImplied ? bodyStart : parser.startIndex;
          const end = isImplied ? activeScript.openEnd + 1 : parser.endIndex + 1;
          nodes.push({
            kind: "script",
            start: activeScript.start,
            openEnd: activeScript.openEnd,
            end,
            bodyStart,
            bodyEnd,
            rawOpenTag: activeScript.rawOpenTag,
            attribs: activeScript.attribs,
            body: html.slice(bodyStart, bodyEnd),
          });
          activeScript = null;
          return;
        }
        if (lower === "style" && activeStyle) {
          const bodyStart = activeStyle.openEnd + 1;
          const bodyEnd = isImplied ? bodyStart : parser.startIndex;
          if (bodyEnd > bodyStart) {
            nodes.push({
              kind: "style",
              bodyStart,
              bodyEnd,
              body: html.slice(bodyStart, bodyEnd),
            });
          }
          activeStyle = null;
        }
      },
    },
    { lowerCaseTags: false, lowerCaseAttributeNames: false },
  );
  parser.write(html);
  parser.end();

  return nodes;
}

function virtualModuleSpecifier(location: PreviewFileLocation): string {
  const encodedPath = location.displayPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${VIRTUAL_MODULE_PREFIX}${encodedPath}`;
}

interface CachedAssetRead {
  status: "ok" | "missing" | "budget";
  bytes?: Uint8Array;
  mime?: string;
}

class AssetLoader {
  private readonly cache = new Map<string, Promise<CachedAssetRead>>();
  private totalBytes = 0;
  private count = 0;
  readonly missing = new Set<string>();

  constructor(
    private readonly reader: PreviewAssetReader,
    private readonly maxAssetBytes: number,
    private readonly maxTotalBytes: number,
    private readonly maxCount: number,
  ) {}

  get inlinedCount(): number {
    return this.count;
  }

  read(location: PreviewFileLocation): Promise<CachedAssetRead> {
    const existing = this.cache.get(location.absolutePath);
    if (existing) return existing;

    const task = this.fetch(location);
    this.cache.set(location.absolutePath, task);
    return task;
  }

  private async fetch(location: PreviewFileLocation): Promise<CachedAssetRead> {
    if (this.count >= this.maxCount) {
      return { status: "budget" };
    }
    try {
      const result = await this.reader.readFile(location.cwd, location.path);
      if (
        result.bytes.byteLength > this.maxAssetBytes ||
        this.totalBytes + result.bytes.byteLength > this.maxTotalBytes
      ) {
        return { status: "budget" };
      }
      this.count += 1;
      this.totalBytes += result.bytes.byteLength;
      return {
        status: "ok",
        bytes: result.bytes,
        mime: inferPreviewMimeType(location.path, result.mime),
      };
    } catch {
      this.missing.add(location.displayPath);
      return { status: "missing" };
    }
  }
}

async function assetToDataUrl(
  location: PreviewFileLocation,
  loader: AssetLoader,
): Promise<string | null> {
  const loaded = await loader.read(location);
  if (loaded.status !== "ok" || !loaded.bytes) return null;
  const mime = loaded.mime ?? inferPreviewMimeType(location.path);
  return `data:${mime};base64,${bytesToBase64(loaded.bytes)}`;
}

async function rewriteCssUrls(input: {
  css: string;
  boundary: PreviewBoundary;
  fromDirectory: string;
  loader: AssetLoader;
}): Promise<string> {
  const { css, boundary, fromDirectory, loader } = input;
  if (!/url\s*\(/i.test(css)) return css;

  const pattern = /\/\*[\s\S]*?\*\/|url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
  const matches: Array<{ start: number; end: number; rawRef: string }> = [];

  for (const match of css.matchAll(pattern)) {
    if (match[0].startsWith("/*")) continue;
    const rawRef = match[1] ?? match[2] ?? match[3];
    if (!rawRef) continue;
    const start = match.index ?? 0;
    matches.push({ start, end: start + match[0].length, rawRef });
  }
  if (matches.length === 0) return css;

  const replacements = await Promise.all(
    matches.map(async (item) => {
      const location = resolveLocalPreviewAsset({
        reference: item.rawRef,
        boundary,
        fromDirectory,
      });
      if (!location) return null;
      const dataUrl = await assetToDataUrl(location, loader);
      if (!dataUrl) return null;
      return { start: item.start, end: item.end, value: `url("${dataUrl}")` };
    }),
  );

  return applyReplacements(
    css,
    replacements.filter((item): item is Replacement => item !== null),
  );
}

async function inlineCss(input: {
  css: string;
  boundary: PreviewBoundary;
  fromDirectory: string;
  loader: AssetLoader;
  visited: Set<string>;
}): Promise<string> {
  const { css, boundary, fromDirectory, loader, visited } = input;

  // Resolve `@import` rules first while ignoring CSS comments.
  const importPattern =
    /\/\*[\s\S]*?\*\/|@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)|"([^"]*)"|'([^']*)')([^;]*);/gi;
  const importMatches: Array<{
    start: number;
    end: number;
    href: string;
    media: string;
  }> = [];

  for (const match of css.matchAll(importPattern)) {
    if (match[0].startsWith("/*")) continue;
    const href = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
    if (!href) continue;
    const start = match.index ?? 0;
    importMatches.push({
      start,
      end: start + match[0].length,
      href,
      media: (match[6] ?? "").trim(),
    });
  }

  let withImports = css;
  if (importMatches.length > 0) {
    const replacements = await Promise.all(
      importMatches.map(async (item): Promise<Replacement | null> => {
        const location = resolveLocalPreviewAsset({
          reference: item.href,
          boundary,
          fromDirectory,
        });
        if (!location) return null;
        if (visited.has(location.absolutePath)) {
          return { start: item.start, end: item.end, value: "" };
        }
        const loaded = await loader.read(location);
        if (loaded.status !== "ok" || !loaded.bytes) return null;
        const nextVisited = new Set(visited);
        nextVisited.add(location.absolutePath);
        const childCss = await inlineCss({
          css: decodeUtf8(loaded.bytes),
          boundary,
          fromDirectory: previewDirectoryOf(location),
          loader,
          visited: nextVisited,
        });
        const wrapped = item.media ? `@media ${item.media} {\n${childCss}\n}` : childCss;
        return { start: item.start, end: item.end, value: wrapped };
      }),
    );
    withImports = applyReplacements(
      css,
      replacements.filter((item): item is Replacement => item !== null),
    );
  }

  return rewriteCssUrls({ css: withImports, boundary, fromDirectory, loader });
}

async function rewriteSrcset(input: {
  srcset: string;
  boundary: PreviewBoundary;
  loader: AssetLoader;
}): Promise<string | null> {
  const candidates = input.srcset
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (candidates.length === 0) return null;

  let changed = false;
  const rewritten = await Promise.all(
    candidates.map(async (entry) => {
      const match = /^(\S+)([\s\S]*)$/.exec(entry);
      if (!match) return entry;
      const url = match[1] ?? "";
      const descriptor = match[2] ?? "";
      const location = resolveLocalPreviewAsset({ reference: url, boundary: input.boundary });
      if (!location) return entry;
      const dataUrl = await assetToDataUrl(location, input.loader);
      if (!dataUrl) return entry;
      changed = true;
      return `${dataUrl}${descriptor}`;
    }),
  );
  return changed ? rewritten.join(", ") : null;
}

interface ModuleSpecifierOccurrence {
  /** Start index of the specifier text inside its quotes. */
  start: number;
  /** End index of the specifier text inside its quotes. */
  end: number;
  specifier: string;
}

/**
 * Scans ES module source for static import/export specifiers and static-literal dynamic `import()`
 * calls while skipping comments, strings, and template literals.
 */
function findModuleSpecifiers(code: string): ModuleSpecifierOccurrence[] {
  const occurrences: ModuleSpecifierOccurrence[] = [];
  const length = code.length;
  let index = 0;

  function skipLineComment(): void {
    index += 2;
    while (index < length && code[index] !== "\n") index += 1;
  }

  function skipBlockComment(): void {
    index += 2;
    while (index + 1 < length && !(code[index] === "*" && code[index + 1] === "/")) index += 1;
    index = Math.min(length, index + 2);
  }

  function readQuotedString(): { start: number; end: number; value: string } | null {
    const quote = code[index];
    if (quote !== '"' && quote !== "'") return null;
    const contentStart = index + 1;
    index += 1;
    while (index < length) {
      const ch = code[index];
      if (ch === "\\") {
        index += 2;
        continue;
      }
      if (ch === quote) {
        const contentEnd = index;
        index += 1;
        return {
          start: contentStart,
          end: contentEnd,
          value: code.slice(contentStart, contentEnd),
        };
      }
      index += 1;
    }
    return null;
  }

  function skipTemplateLiteral(): void {
    index += 1;
    while (index < length) {
      const ch = code[index];
      if (ch === "\\") {
        index += 2;
        continue;
      }
      if (ch === "`") {
        index += 1;
        return;
      }
      if (ch === "$" && code[index + 1] === "{") {
        index += 2;
        let depth = 1;
        while (index < length && depth > 0) {
          if (code[index] === "/" && code[index + 1] === "/") skipLineComment();
          else if (code[index] === "/" && code[index + 1] === "*") skipBlockComment();
          else if (code[index] === '"' || code[index] === "'") readQuotedString();
          else if (code[index] === "`") skipTemplateLiteral();
          else if (code[index] === "{") {
            depth += 1;
            index += 1;
          } else if (code[index] === "}") {
            depth -= 1;
            index += 1;
          } else {
            index += 1;
          }
        }
        continue;
      }
      index += 1;
    }
  }

  function skipWhitespaceAndComments(): void {
    while (index < length) {
      const ch = code[index];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        index += 1;
        continue;
      }
      if (ch === "/" && code[index + 1] === "/") {
        skipLineComment();
        continue;
      }
      if (ch === "/" && code[index + 1] === "*") {
        skipBlockComment();
        continue;
      }
      break;
    }
  }

  function isIdentChar(ch: string | undefined): boolean {
    return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
  }

  function matchKeyword(keyword: string): boolean {
    if (!code.startsWith(keyword, index)) return false;
    const before = index > 0 ? code[index - 1] : undefined;
    const after = code[index + keyword.length];
    if (before === "." || isIdentChar(before) || isIdentChar(after)) return false;
    return true;
  }

  function pushQuotedSpecifier(): void {
    const str = readQuotedString();
    if (str) occurrences.push({ start: str.start, end: str.end, specifier: str.value });
  }

  function skipTrivialToken(): boolean {
    const ch = code[index];
    if (ch === "/" && code[index + 1] === "/") {
      skipLineComment();
      return true;
    }
    if (ch === "/" && code[index + 1] === "*") {
      skipBlockComment();
      return true;
    }
    if (ch === '"' || ch === "'") {
      readQuotedString();
      return true;
    }
    if (ch === "`") {
      skipTemplateLiteral();
      return true;
    }
    return false;
  }

  while (index < length) {
    if (skipTrivialToken()) continue;

    if (matchKeyword("import")) {
      index += 6;
      skipWhitespaceAndComments();
      if (code[index] === "(") {
        index += 1;
        skipWhitespaceAndComments();
      }
      pushQuotedSpecifier();
      continue;
    }

    if (matchKeyword("from")) {
      index += 4;
      skipWhitespaceAndComments();
      pushQuotedSpecifier();
      continue;
    }

    index += 1;
  }

  return occurrences;
}

async function bundleEsModuleGraph(input: {
  code: string;
  boundary: PreviewBoundary;
  fromDirectory: string;
  loader: AssetLoader;
  moduleImports: Map<string, string>;
  visitedModules: Set<string>;
}): Promise<string> {
  const { code, boundary, fromDirectory, loader, moduleImports, visitedModules } = input;
  const occurrences = findModuleSpecifiers(code);
  if (occurrences.length === 0) return code;

  const replacements: Replacement[] = [];
  const childTasks: Promise<void>[] = [];

  for (const occurrence of occurrences) {
    const location = resolveLocalPreviewAsset({
      reference: occurrence.specifier,
      boundary,
      fromDirectory,
    });
    if (!location) continue;

    const virtualKey = virtualModuleSpecifier(location);
    replacements.push({ start: occurrence.start, end: occurrence.end, value: virtualKey });

    if (visitedModules.has(location.absolutePath)) continue;
    visitedModules.add(location.absolutePath);

    childTasks.push(
      (async () => {
        const loaded = await loader.read(location);
        if (loaded.status !== "ok" || !loaded.bytes) return;
        const childSource = decodeUtf8(loaded.bytes);
        const rewrittenChild = await bundleEsModuleGraph({
          code: childSource,
          boundary,
          fromDirectory: previewDirectoryOf(location),
          loader,
          moduleImports,
          visitedModules,
        });
        moduleImports.set(
          virtualKey,
          `data:text/javascript;base64,${utf8ToBase64(rewrittenChild)}`,
        );
      })(),
    );
  }

  await Promise.all(childTasks);
  return applyReplacements(code, replacements);
}

function applyReplacements(source: string, replacements: readonly Replacement[]): string {
  if (replacements.length === 0) return source;
  const sorted = [...replacements].sort((a, b) => a.start - b.start);
  let output = "";
  let cursor = 0;
  for (const replacement of sorted) {
    if (replacement.start < cursor) continue;
    output += source.slice(cursor, replacement.start);
    output += replacement.value;
    cursor = replacement.end;
  }
  return output + source.slice(cursor);
}

function buildImportMapJson(
  existingJson: string | null,
  localImports: ReadonlyMap<string, string>,
): string {
  let parsed: Record<string, unknown> = {};
  if (existingJson) {
    try {
      const value: unknown = JSON.parse(existingJson);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        parsed = { ...(value as Record<string, unknown>) };
      }
    } catch {
      parsed = {};
    }
  }
  const existingImports =
    typeof parsed.imports === "object" && parsed.imports !== null && !Array.isArray(parsed.imports)
      ? { ...(parsed.imports as Record<string, unknown>) }
      : {};
  for (const [key, value] of localImports) {
    if (!(key in existingImports)) {
      existingImports[key] = value;
    }
  }
  parsed.imports = existingImports;
  return JSON.stringify(parsed).replace(/<(\/script)/gi, "<\\$1");
}

interface BundleContext {
  boundary: PreviewBoundary;
  loader: AssetLoader;
  moduleImports: Map<string, string>;
  visitedModules: Set<string>;
  replacements: Replacement[];
  recordImportMap: (node: ParsedScriptTag) => void;
}

async function rewriteLinkNode(node: ParsedLinkTag, ctx: BundleContext): Promise<void> {
  const relTokens = (getAttr(node.attribs, "rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const href = getAttr(node.attribs, "href");
  if (!href) return;

  if (relTokens.includes("stylesheet")) {
    const location = resolveLocalPreviewAsset({ reference: href, boundary: ctx.boundary });
    if (!location) return;
    const loaded = await ctx.loader.read(location);
    if (loaded.status !== "ok" || !loaded.bytes) return;
    const inlined = await inlineCss({
      css: decodeUtf8(loaded.bytes),
      boundary: ctx.boundary,
      fromDirectory: previewDirectoryOf(location),
      loader: ctx.loader,
      visited: new Set<string>([location.absolutePath]),
    });
    const media = getAttr(node.attribs, "media");
    const styleAttribs: Record<string, string> = { "data-paseo-href": href };
    if (media) styleAttribs.media = media;
    ctx.replacements.push({
      start: node.start,
      end: node.end,
      value: `${formatOpenTag("style", styleAttribs)}\n${escapeStyleBody(inlined)}\n</style>`,
    });
    return;
  }

  if (!relTokens.some((token) => ICON_REL_TOKENS.has(token))) return;
  const location = resolveLocalPreviewAsset({ reference: href, boundary: ctx.boundary });
  if (!location) return;
  const dataUrl = await assetToDataUrl(location, ctx.loader);
  if (!dataUrl) return;
  ctx.replacements.push({
    start: node.start,
    end: node.end,
    value: replaceSingleTagAttribute(node.rawTag, "href", dataUrl),
  });
}

async function rewriteStyleNode(node: ParsedStyleTag, ctx: BundleContext): Promise<void> {
  if (!/@import|url\s*\(/i.test(node.body)) return;
  const rewritten = await inlineCss({
    css: node.body,
    boundary: ctx.boundary,
    fromDirectory: ctx.boundary.currentDirectory,
    loader: ctx.loader,
    visited: new Set<string>(),
  });
  if (rewritten === node.body) return;
  ctx.replacements.push({
    start: node.bodyStart,
    end: node.bodyEnd,
    value: escapeStyleBody(rewritten),
  });
}

async function registerExternalEsModule(
  location: PreviewFileLocation,
  virtualKey: string,
  ctx: BundleContext,
): Promise<boolean> {
  if (ctx.visitedModules.has(location.absolutePath)) return true;
  ctx.visitedModules.add(location.absolutePath);
  const loaded = await ctx.loader.read(location);
  if (loaded.status !== "ok" || !loaded.bytes) return false;
  const rewritten = await bundleEsModuleGraph({
    code: decodeUtf8(loaded.bytes),
    boundary: ctx.boundary,
    fromDirectory: previewDirectoryOf(location),
    loader: ctx.loader,
    moduleImports: ctx.moduleImports,
    visitedModules: ctx.visitedModules,
  });
  ctx.moduleImports.set(virtualKey, `data:text/javascript;base64,${utf8ToBase64(rewritten)}`);
  return true;
}

async function rewriteModuleScriptNode(
  node: ParsedScriptTag,
  src: string | undefined,
  ctx: BundleContext,
): Promise<void> {
  if (src) {
    const location = resolveLocalPreviewAsset({ reference: src, boundary: ctx.boundary });
    if (!location) return;
    const virtualKey = virtualModuleSpecifier(location);
    const registered = await registerExternalEsModule(location, virtualKey, ctx);
    if (!registered) return;
    const nextAttribs = omitAttribs(node.attribs, ["src", "integrity"]);
    nextAttribs["data-paseo-src"] = src;
    ctx.replacements.push({
      start: node.start,
      end: node.end,
      value: `${formatOpenTag("script", nextAttribs)}import ${JSON.stringify(virtualKey)};</script>`,
    });
    return;
  }

  const rewrittenBody = await bundleEsModuleGraph({
    code: node.body,
    boundary: ctx.boundary,
    fromDirectory: ctx.boundary.currentDirectory,
    loader: ctx.loader,
    moduleImports: ctx.moduleImports,
    visitedModules: ctx.visitedModules,
  });
  if (rewrittenBody === node.body) return;
  ctx.replacements.push({
    start: node.bodyStart,
    end: node.bodyEnd,
    value: escapeScriptBody(rewrittenBody),
  });
}

async function rewriteScriptNode(node: ParsedScriptTag, ctx: BundleContext): Promise<void> {
  const scriptType = (getAttr(node.attribs, "type") ?? "").trim().toLowerCase();
  const src = getAttr(node.attribs, "src");

  if (scriptType === "importmap" && !src) {
    ctx.recordImportMap(node);
    return;
  }
  if (scriptType === "module") {
    await rewriteModuleScriptNode(node, src, ctx);
    return;
  }
  if (!src) return;

  const location = resolveLocalPreviewAsset({ reference: src, boundary: ctx.boundary });
  if (!location) return;
  const loaded = await ctx.loader.read(location);
  if (loaded.status !== "ok" || !loaded.bytes) return;
  const code = decodeUtf8(loaded.bytes);
  const isClassicJs = CLASSIC_JS_TYPES.has(scriptType);
  const isDeferred = hasBooleanAttr(node.attribs, "defer") || hasBooleanAttr(node.attribs, "async");

  const nextAttribs = omitAttribs(node.attribs, ["src", "integrity"]);
  nextAttribs["data-paseo-src"] = src;

  if (isClassicJs && isDeferred) {
    // HTML ignores `defer` on inline scripts, so deferred classic scripts keep a `data:`
    // `src` attribute to preserve post-parse execution order before DOMContentLoaded.
    nextAttribs.src = `data:text/javascript;base64,${utf8ToBase64(code)}`;
    ctx.replacements.push({
      start: node.start,
      end: node.end,
      value: `${formatOpenTag("script", nextAttribs)}</script>`,
    });
    return;
  }

  ctx.replacements.push({
    start: node.start,
    end: node.end,
    value: `${formatOpenTag("script", nextAttribs)}\n${escapeScriptBody(code)}\n</script>`,
  });
}

async function rewriteAttrNode(node: ParsedAttrTag, ctx: BundleContext): Promise<void> {
  let nextTag = node.rawTag;
  let changed = false;

  for (const attr of MEDIA_ATTR_BY_TAG[node.name] ?? []) {
    const rawValue = getAttr(node.attribs, attr);
    if (!rawValue) continue;
    if (attr === "srcset") {
      const nextSrcset = await rewriteSrcset({
        srcset: rawValue,
        boundary: ctx.boundary,
        loader: ctx.loader,
      });
      if (nextSrcset !== null) {
        nextTag = replaceSingleTagAttribute(nextTag, attr, nextSrcset);
        changed = true;
      }
      continue;
    }
    const location = resolveLocalPreviewAsset({ reference: rawValue, boundary: ctx.boundary });
    if (!location) continue;
    const dataUrl = await assetToDataUrl(location, ctx.loader);
    if (!dataUrl) continue;
    nextTag = replaceSingleTagAttribute(nextTag, attr, dataUrl);
    changed = true;
  }

  const inlineStyle = getAttr(node.attribs, "style");
  if (inlineStyle && /url\s*\(/i.test(inlineStyle)) {
    const rewrittenStyle = await rewriteCssUrls({
      css: inlineStyle,
      boundary: ctx.boundary,
      fromDirectory: ctx.boundary.currentDirectory,
      loader: ctx.loader,
    });
    if (rewrittenStyle !== inlineStyle) {
      nextTag = replaceSingleTagAttribute(nextTag, "style", rewrittenStyle);
      changed = true;
    }
  }

  if (changed) {
    ctx.replacements.push({ start: node.start, end: node.end, value: nextTag });
  }
}

export async function bundleHtmlPreview(
  input: BundleHtmlPreviewInput,
): Promise<BundleHtmlPreviewResult> {
  const { html, boundary, reader } = input;
  if (!boundary || !reader) {
    return { html, importMapTag: null, inlinedCount: 0, missingAssets: [] };
  }

  const nodes = parseRelevantHtmlNodes(html);
  if (nodes.length === 0) {
    return { html, importMapTag: null, inlinedCount: 0, missingAssets: [] };
  }

  const loader = new AssetLoader(
    reader,
    input.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES,
    input.maxTotalInlinedBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    input.maxAssetCount ?? DEFAULT_MAX_ASSET_COUNT,
  );
  const moduleImports = new Map<string, string>();
  const visitedModules = new Set<string>();
  const replacements: Replacement[] = [];
  let existingImportMap: ParsedScriptTag | null = null;

  const ctx: BundleContext = {
    boundary,
    loader,
    moduleImports,
    visitedModules,
    replacements,
    recordImportMap(node) {
      existingImportMap ??= node;
    },
  };

  await Promise.all(
    nodes.map((node) => {
      if (node.kind === "link") return rewriteLinkNode(node, ctx);
      if (node.kind === "style") return rewriteStyleNode(node, ctx);
      if (node.kind === "script") return rewriteScriptNode(node, ctx);
      return rewriteAttrNode(node, ctx);
    }),
  );

  let importMapTag: string | null = null;
  if (moduleImports.size > 0) {
    if (existingImportMap) {
      const target = existingImportMap as ParsedScriptTag;
      replacements.push({
        start: target.bodyStart,
        end: target.bodyEnd,
        value: buildImportMapJson(target.body, moduleImports),
      });
    } else {
      importMapTag = `<script type="importmap">${buildImportMapJson(null, moduleImports)}</script>`;
    }
  }

  return {
    html: applyReplacements(html, replacements),
    importMapTag,
    inlinedCount: loader.inlinedCount,
    missingAssets: [...loader.missing],
  };
}
