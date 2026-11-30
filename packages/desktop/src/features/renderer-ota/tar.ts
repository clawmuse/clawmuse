import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const TAR_BLOCK_SIZE = 512;
const MAX_DECOMPRESSED_BYTES = 150 * 1024 * 1024;
const MAX_EXTRACTED_FILES = 5_000;

function writeOctalField(buffer: Buffer, offset: number, length: number, value: number): void {
  const digits = Math.max(0, Math.floor(value)).toString(8);
  const padded = digits.padStart(length - 1, "0");
  if (padded.length > length - 1) {
    throw new Error(`TAR octal field overflow: ${value}`);
  }
  buffer.write(padded, offset, length - 1, "ascii");
  buffer[offset + length - 1] = 0;
}

function writeStringField(buffer: Buffer, offset: number, length: number, value: string): void {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.length > length) {
    throw new Error(`TAR string field overflow: ${value}`);
  }
  encoded.copy(buffer, offset);
}

function createTarHeader(input: {
  name: string;
  size: number;
  typeFlag: string;
  mode: number;
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0);
  writeStringField(header, 0, 100, input.name);
  writeOctalField(header, 100, 8, input.mode);
  writeOctalField(header, 108, 8, 0);
  writeOctalField(header, 116, 8, 0);
  writeOctalField(header, 124, 12, input.size);
  writeOctalField(header, 136, 12, 0);
  // Checksum field is filled with ASCII spaces while computing the sum.
  header.fill(0x20, 148, 156);
  header.write(input.typeFlag, 156, 1, "ascii");
  writeStringField(header, 257, 6, "ustar\0");
  writeStringField(header, 263, 2, "00");

  let checksum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i] ?? 0;
  }
  const octalSum = checksum.toString(8).padStart(6, "0");
  header.write(octalSum, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function padTarPayload(data: Buffer): Buffer {
  const remainder = data.length % TAR_BLOCK_SIZE;
  if (remainder === 0) return data;
  return Buffer.concat([data, Buffer.alloc(TAR_BLOCK_SIZE - remainder, 0)]);
}

function encodePaxPathRecord(relPath: string): Buffer {
  const suffix = ` path=${relPath}\n`;
  let totalLength = Buffer.byteLength(suffix, "utf8") + 1;
  while (true) {
    const candidate = `${totalLength}${suffix}`;
    const candidateBytes = Buffer.byteLength(candidate, "utf8");
    if (candidateBytes === totalLength) {
      return Buffer.from(candidate, "utf8");
    }
    totalLength = candidateBytes;
  }
}

function appendTarEntry(chunks: Buffer[], relPath: string, data: Buffer): void {
  const pathBytes = Buffer.byteLength(relPath, "utf8");
  let headerName = relPath;
  if (pathBytes > 100) {
    const paxData = encodePaxPathRecord(relPath);
    const paxName = `PaxHeaders/${relPath.slice(-80)}`;
    chunks.push(
      createTarHeader({
        name: paxName.slice(0, 100),
        size: paxData.length,
        typeFlag: "x",
        mode: 0o644,
      }),
    );
    chunks.push(padTarPayload(paxData));
    headerName = relPath.slice(-100);
  }
  chunks.push(
    createTarHeader({
      name: headerName,
      size: data.length,
      typeFlag: "0",
      mode: 0o644,
    }),
  );
  if (data.length > 0) {
    chunks.push(padTarPayload(data));
  }
}

async function collectSortedRelativeFiles(rootDir: string, currentRel = ""): Promise<string[]> {
  const fullDir = currentRel ? path.join(rootDir, currentRel) : rootDir;
  const entries = await readdir(fullDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"));

  const files: string[] = [];
  for (const entry of entries) {
    const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectSortedRelativeFiles(rootDir, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

export async function packDirectoryToTarGz(sourceDir: string): Promise<Buffer> {
  const rootStat = await stat(sourceDir);
  if (!rootStat.isDirectory()) {
    throw new Error(`Renderer bundle source is not a directory: ${sourceDir}`);
  }

  const relativeFiles = await collectSortedRelativeFiles(sourceDir);
  const chunks: Buffer[] = [];
  for (const relPath of relativeFiles) {
    const content = await readFile(path.join(sourceDir, relPath));
    appendTarEntry(chunks, relPath, content);
  }
  // End-of-archive marker: two 512-byte zero blocks.
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

function readCString(buffer: Buffer, offset: number, length: number): string {
  const slice = buffer.subarray(offset, offset + length);
  const nullIndex = slice.indexOf(0);
  const end = nullIndex === -1 ? slice.length : nullIndex;
  return slice.subarray(0, end).toString("utf8");
}

function readOctalField(buffer: Buffer, offset: number, length: number): number {
  const raw = readCString(buffer, offset, length).trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`Invalid TAR octal field: ${raw}`);
  }
  return Number.parseInt(raw, 8);
}

function isZeroBlock(buffer: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (buffer[offset + i] !== 0) return false;
  }
  return true;
}

function verifyHeaderChecksum(buffer: Buffer, offset: number): void {
  const expected = readOctalField(buffer, offset + 148, 8);
  let actual = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    actual += i >= 148 && i < 156 ? 0x20 : (buffer[offset + i] ?? 0);
  }
  if (actual !== expected) {
    throw new Error("Invalid TAR header checksum");
  }
}

function parsePaxPath(payload: Buffer): string | null {
  const text = payload.toString("utf8");
  let index = 0;
  while (index < text.length) {
    const space = text.indexOf(" ", index);
    if (space === -1) break;
    const len = Number.parseInt(text.slice(index, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, index + len).replace(/\n$/, "");
    if (record.startsWith("path=")) {
      return record.slice("path=".length);
    }
    index += len;
  }
  return null;
}

function resolveSafeEntryPath(destRoot: string, entryPath: string): string {
  const normalized = entryPath.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized) {
    throw new Error("Empty TAR entry path");
  }
  if (
    normalized.includes("\0") ||
    normalized.includes("\\") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized)
  ) {
    throw new Error(`Unsafe TAR entry path: ${entryPath}`);
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`Unsafe TAR entry path segment: ${entryPath}`);
  }
  const resolved = path.resolve(destRoot, normalized);
  const relative = path.relative(destRoot, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`TAR entry escapes destination directory: ${entryPath}`);
  }
  return resolved;
}

export async function extractTarGzToDirectory(
  archiveBytes: Buffer,
  destDir: string,
): Promise<{ fileCount: number; totalBytes: number }> {
  const tarBuffer = gunzipSync(archiveBytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  const destRoot = path.resolve(destDir);
  await mkdir(destRoot, { recursive: true });

  let offset = 0;
  let fileCount = 0;
  let totalBytes = 0;
  let nextPaxPath: string | null = null;

  while (offset + TAR_BLOCK_SIZE <= tarBuffer.length) {
    if (isZeroBlock(tarBuffer, offset)) {
      break;
    }
    verifyHeaderChecksum(tarBuffer, offset);

    const rawName = readCString(tarBuffer, offset, 100);
    const prefix = readCString(tarBuffer, offset + 345, 155);
    const size = readOctalField(tarBuffer, offset + 124, 12);
    const typeFlag = String.fromCharCode(tarBuffer[offset + 156] ?? 0);
    const dataStart = offset + TAR_BLOCK_SIZE;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBuffer.length) {
      throw new Error("Truncated TAR entry payload");
    }

    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    offset = dataStart + paddedSize;

    if (typeFlag === "x") {
      nextPaxPath = parsePaxPath(tarBuffer.subarray(dataStart, dataEnd));
      continue;
    }
    if (typeFlag === "g") {
      continue;
    }

    const combinedName = nextPaxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
    nextPaxPath = null;

    if (typeFlag === "5") {
      if (combinedName === "." || combinedName === "./") continue;
      const dirPath = resolveSafeEntryPath(destRoot, combinedName);
      await mkdir(dirPath, { recursive: true });
      continue;
    }

    if (typeFlag !== "0" && typeFlag !== "\0") {
      throw new Error(`Unsupported TAR entry type: ${typeFlag}`);
    }

    fileCount += 1;
    totalBytes += size;
    if (fileCount > MAX_EXTRACTED_FILES || totalBytes > MAX_DECOMPRESSED_BYTES) {
      throw new Error("Renderer OTA archive exceeds extraction safety limits");
    }

    const filePath = resolveSafeEntryPath(destRoot, combinedName);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, tarBuffer.subarray(dataStart, dataEnd));
  }

  return { fileCount, totalBytes };
}
