import { isAbsolutePath } from "@/utils/path";

export interface PreviewFileLocation {
  /** Confinement root passed as `cwd` to `client.readFile`. */
  cwd: string;
  /** Path relative to `cwd` passed as `path` to `client.readFile`. */
  path: string;
  /** Normalized POSIX-style absolute path for deduplication and display. */
  absolutePath: string;
  /** File path relative to the workspace root (or confinement root) with forward slashes. */
  displayPath: string;
}

export interface PreviewBoundary {
  boundaryRoot: string;
  currentDirectory: string;
  currentFilePath: string;
}

const NON_LOCAL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const EXTENSION_MIME: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  cjs: "text/javascript; charset=utf-8",
  jsx: "text/babel; charset=utf-8",
  ts: "text/typescript; charset=utf-8",
  tsx: "text/typescript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  webm: "video/webm",
  wasm: "application/wasm",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

function trimTrailingSeparators(value: string): string {
  if (value === "/" || /^[A-Za-z]:[\\/]?$/.test(value)) {
    return value.replace(/\\/g, "/");
  }
  return value.replace(/[\\/]+$/, "");
}

function normalizeSegments(value: string): string {
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

function normalizeAbsolutePath(value: string): string | null {
  const normalized = trimTrailingSeparators(value.replace(/\\/g, "/"));
  if (!isAbsolutePath(normalized)) return null;

  const drive = /^([A-Za-z]:)\/?(.*)$/.exec(normalized);
  if (drive) {
    const rest = normalizeSegments(drive[2] ?? "");
    return rest ? `${drive[1]}/${rest}` : `${drive[1]}/`;
  }

  const prefix = normalized.startsWith("//") ? "//" : "/";
  const rest = normalizeSegments(normalized.replace(/^\/+/, ""));
  return rest ? `${prefix}${rest}` : prefix;
}

function compareForm(path: string): string {
  const normalized = trimTrailingSeparators(path.replace(/\\/g, "/"));
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `${normalized.slice(0, 1).toUpperCase()}${normalized.slice(1)}`;
  }
  return normalized;
}

function isWithinRoot(candidatePath: string, rootPath: string): boolean {
  const candidate = compareForm(candidatePath);
  const root = compareForm(rootPath);
  if (!candidate || !root) return false;
  if (root === "/") return candidate.startsWith("/");
  if (root.endsWith("/")) return candidate.startsWith(root);
  return candidate === root || candidate.startsWith(`${root}/`);
}

function relativeToRoot(candidatePath: string, rootPath: string): string | null {
  if (!isWithinRoot(candidatePath, rootPath)) return null;
  const candidate = trimTrailingSeparators(candidatePath.replace(/\\/g, "/"));
  const root = trimTrailingSeparators(rootPath.replace(/\\/g, "/"));
  if (compareForm(candidate) === compareForm(root)) return "";
  const prefixLength = root.endsWith("/") ? root.length : root.length + 1;
  return candidate.slice(prefixLength);
}

function parentDirectory(absolutePath: string): string | null {
  const normalized = normalizeAbsolutePath(absolutePath);
  if (!normalized) return null;
  if (normalized === "/" || /^[A-Za-z]:\/$/.test(normalized)) return normalized;
  const index = normalized.lastIndexOf("/");
  if (index < 0) return null;
  if (index === 0) return "/";
  const parent = normalized.slice(0, index);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent;
}

function isFilesystemRoot(path: string): boolean {
  return path === "/" || /^[A-Za-z]:\/$/.test(path);
}

function safeDecodeUriPath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitReferencePath(reference: string): string | null {
  const trimmed = reference.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return null;
  if (NON_LOCAL_SCHEME.test(trimmed)) return null;
  const withoutFragmentAndQuery = trimmed.split(/[?#]/, 1)[0] ?? "";
  const decoded = safeDecodeUriPath(withoutFragmentAndQuery).trim();
  return decoded || null;
}

export function resolvePreviewBoundary(input: {
  filePath: string;
  workspaceRoot?: string;
}): PreviewBoundary | null {
  const rawFile = input.filePath.trim().replace(/\\/g, "/");
  if (!rawFile) return null;

  const rawRoot = input.workspaceRoot?.trim();
  const normalizedRoot = rawRoot ? normalizeAbsolutePath(rawRoot) : null;

  let currentFilePath: string | null;
  if (isAbsolutePath(rawFile)) {
    currentFilePath = normalizeAbsolutePath(rawFile);
  } else if (normalizedRoot) {
    currentFilePath = normalizeAbsolutePath(`${normalizedRoot}/${rawFile}`);
  } else {
    return null;
  }
  if (!currentFilePath) return null;

  const currentDirectory = parentDirectory(currentFilePath);
  if (!currentDirectory) return null;

  // Confine local asset reads to the workspace root when the opened file lives inside it;
  // otherwise confine to the opened file's own directory so stray paths cannot climb out.
  const boundaryRoot =
    normalizedRoot && isWithinRoot(currentFilePath, normalizedRoot)
      ? normalizedRoot
      : currentDirectory;

  return {
    boundaryRoot,
    currentDirectory,
    currentFilePath,
  };
}

export function resolveLocalPreviewAsset(input: {
  reference: string;
  boundary: PreviewBoundary;
  fromDirectory?: string;
}): PreviewFileLocation | null {
  const pathPart = splitReferencePath(input.reference);
  if (!pathPart) return null;

  const normalizedRef = pathPart.replace(/\\/g, "/");
  let candidate: string | null;
  if (normalizedRef.startsWith("/")) {
    if (isFilesystemRoot(input.boundary.boundaryRoot)) return null;
    candidate = normalizeAbsolutePath(`${input.boundary.boundaryRoot}${normalizedRef}`);
  } else {
    const baseDirectory = input.fromDirectory ?? input.boundary.currentDirectory;
    candidate = normalizeAbsolutePath(`${baseDirectory}/${normalizedRef}`);
  }
  if (!candidate) return null;

  const rel = relativeToRoot(candidate, input.boundary.boundaryRoot);
  if (rel === null || !rel) return null;

  return {
    cwd: input.boundary.boundaryRoot,
    path: rel,
    absolutePath: candidate,
    displayPath: rel,
  };
}

export function previewDirectoryOf(location: PreviewFileLocation): string {
  return parentDirectory(location.absolutePath) ?? location.cwd;
}

export function isHtmlFilePath(path: string): boolean {
  const clean = (path.split(/[?#]/, 1)[0] ?? "").toLowerCase();
  return clean.endsWith(".html") || clean.endsWith(".htm");
}

export function inferPreviewMimeType(path: string, reportedMime?: string): string {
  const normalizedReported = reportedMime?.split(";", 1)[0]?.trim().toLowerCase();
  const cleanPath = path.split(/[?#]/, 1)[0] ?? "";
  const fileName = cleanPath.slice(cleanPath.lastIndexOf("/") + 1);
  const dot = fileName.lastIndexOf(".");
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  if (ext && EXTENSION_MIME[ext]) {
    if (
      !normalizedReported ||
      normalizedReported === "application/octet-stream" ||
      normalizedReported === "text/plain"
    ) {
      return EXTENSION_MIME[ext];
    }
  }
  return reportedMime?.trim() || (ext && EXTENSION_MIME[ext]) || "application/octet-stream";
}
