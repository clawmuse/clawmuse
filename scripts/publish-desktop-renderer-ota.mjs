import { createHash, sign, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { isMainModule } from "./is-main-module.mjs";

const TAR_BLOCK_SIZE = 512;

function writeOctalField(buffer, offset, length, value) {
  const digits = Math.max(0, Math.floor(value)).toString(8);
  const padded = digits.padStart(length - 1, "0");
  if (padded.length > length - 1) {
    throw new Error(`TAR octal field overflow: ${value}`);
  }
  buffer.write(padded, offset, length - 1, "ascii");
  buffer[offset + length - 1] = 0;
}

function createTarHeader({ name, size, typeFlag, mode }) {
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0);
  const encodedName = Buffer.from(name, "utf8");
  if (encodedName.length > 100) {
    throw new Error(`TAR header name overflow: ${name}`);
  }
  encodedName.copy(header, 0);
  writeOctalField(header, 100, 8, mode);
  writeOctalField(header, 108, 8, 0);
  writeOctalField(header, 116, 8, 0);
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, 1, "ascii");
  Buffer.from("ustar\0", "ascii").copy(header, 257);
  Buffer.from("00", "ascii").copy(header, 263);

  let checksum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i] ?? 0;
  }
  header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function padTarPayload(data) {
  const remainder = data.length % TAR_BLOCK_SIZE;
  if (remainder === 0) return data;
  return Buffer.concat([data, Buffer.alloc(TAR_BLOCK_SIZE - remainder, 0)]);
}

function encodePaxPathRecord(relPath) {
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

async function collectSortedFiles(rootDir, currentRel = "") {
  const fullDir = currentRel ? path.join(rootDir, currentRel) : rootDir;
  const entries = await readdir(fullDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, "en"));

  const files = [];
  for (const entry of entries) {
    const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectSortedFiles(rootDir, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

export async function packRendererDist(distDir) {
  const info = await stat(distDir);
  if (!info.isDirectory()) {
    throw new Error(`Renderer dist path is not a directory: ${distDir}`);
  }
  if (!existsSync(path.join(distDir, "index.html"))) {
    throw new Error(`Renderer dist directory is missing index.html: ${distDir}`);
  }

  const files = await collectSortedFiles(distDir);
  const chunks = [];
  for (const relPath of files) {
    const content = await readFile(path.join(distDir, relPath));
    let headerName = relPath;
    if (Buffer.byteLength(relPath, "utf8") > 100) {
      const paxData = encodePaxPathRecord(relPath);
      chunks.push(
        createTarHeader({
          name: `PaxHeaders/${relPath.slice(-80)}`.slice(0, 100),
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
        size: content.length,
        typeFlag: "0",
        mode: 0o644,
      }),
    );
    if (content.length > 0) {
      chunks.push(padTarPayload(content));
    }
  }
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

export function canonicalManifestPayload(manifest) {
  return JSON.stringify({
    schemaVersion: manifest.schemaVersion,
    id: manifest.id,
    channel: manifest.channel,
    createdAt: manifest.createdAt,
    minDesktopVersion: manifest.minDesktopVersion,
    maxDesktopVersion: manifest.maxDesktopVersion ?? null,
    archiveUrl: manifest.archiveUrl,
    sha256: manifest.sha256,
    size: manifest.size,
  });
}

export async function buildRendererOtaArtifacts({
  distDir,
  outDir,
  channel,
  id,
  minDesktopVersion,
  maxDesktopVersion,
  notes,
  signingKeyPem,
  publicKeyPem,
}) {
  if (channel !== "stable" && channel !== "beta") {
    throw new Error(`Invalid channel: ${channel}. Expected "stable" or "beta".`);
  }
  const archiveBuffer = await packRendererDist(distDir);
  const sha256 = createHash("sha256").update(archiveBuffer).digest("hex");
  const archiveFilename = `renderer-${id}.tar.gz`;
  const manifest = {
    schemaVersion: 1,
    id,
    channel,
    createdAt: new Date().toISOString(),
    minDesktopVersion,
    ...(maxDesktopVersion ? { maxDesktopVersion } : {}),
    archiveUrl: archiveFilename,
    sha256,
    size: archiveBuffer.length,
    ...(notes ? { notes } : {}),
  };

  if (signingKeyPem?.trim()) {
    const signature = sign(
      null,
      Buffer.from(canonicalManifestPayload(manifest), "utf8"),
      signingKeyPem.trim(),
    ).toString("base64");
    manifest.signature = signature;

    if (publicKeyPem?.trim()) {
      const ok = verify(
        null,
        Buffer.from(canonicalManifestPayload(manifest), "utf8"),
        publicKeyPem.trim(),
        Buffer.from(signature, "base64"),
      );
      if (!ok) {
        throw new Error("Generated Ed25519 signature failed self-verification");
      }
    }
  }

  await mkdir(outDir, { recursive: true });
  const archivePath = path.join(outDir, archiveFilename);
  const manifestPath = path.join(outDir, `${channel}.json`);
  await writeFile(archivePath, archiveBuffer);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  // Quick gzip integrity verification
  const roundTrip = gunzipSync(await readFile(archivePath));
  if (roundTrip.length < TAR_BLOCK_SIZE * 2) {
    throw new Error("Generated renderer archive failed decompression check");
  }

  return { archivePath, manifestPath, manifest };
}

function parseArgs(argv) {
  const args = {
    distDir: path.resolve("packages/app/dist"),
    outDir: path.resolve(".release-artifacts/renderer-ota"),
    channel: "beta",
    id: "",
    minDesktopVersion: "",
    maxDesktopVersion: "",
    notes: "",
    signingKeyFile: "",
    publicKeyFile: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--dist-dir" && next) {
      args.distDir = path.resolve(next);
      i += 1;
    } else if (flag === "--out-dir" && next) {
      args.outDir = path.resolve(next);
      i += 1;
    } else if (flag === "--channel" && next) {
      args.channel = next;
      i += 1;
    } else if (flag === "--id" && next) {
      args.id = next;
      i += 1;
    } else if (flag === "--min-desktop-version" && next) {
      args.minDesktopVersion = next;
      i += 1;
    } else if (flag === "--max-desktop-version" && next) {
      args.maxDesktopVersion = next;
      i += 1;
    } else if (flag === "--notes" && next) {
      args.notes = next;
      i += 1;
    } else if (flag === "--signing-key-file" && next) {
      args.signingKeyFile = path.resolve(next);
      i += 1;
    } else if (flag === "--public-key-file" && next) {
      args.publicKeyFile = path.resolve(next);
      i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rootPkg = JSON.parse(await readFile(path.resolve("package.json"), "utf8"));
  const minDesktopVersion = args.minDesktopVersion || rootPkg.version;
  const timestamp = new Date()
    .toISOString()
    .replace(/[-:T.]/g, "")
    .slice(0, 14);
  const id = args.id || `${minDesktopVersion}-ui.${timestamp}`;
  const signingKeyPem = args.signingKeyFile
    ? await readFile(args.signingKeyFile, "utf8")
    : (process.env.CLAWMUSE_RENDERER_OTA_SIGNING_KEY ?? "");
  const publicKeyPem = args.publicKeyFile
    ? await readFile(args.publicKeyFile, "utf8")
    : (process.env.CLAWMUSE_RENDERER_OTA_PUBLIC_KEY ?? "");

  const result = await buildRendererOtaArtifacts({
    distDir: args.distDir,
    outDir: args.outDir,
    channel: args.channel,
    id,
    minDesktopVersion,
    maxDesktopVersion: args.maxDesktopVersion || undefined,
    notes: args.notes || undefined,
    signingKeyPem: signingKeyPem || undefined,
    publicKeyPem: publicKeyPem || undefined,
  });

  process.stdout.write(
    `${JSON.stringify(
      {
        manifestPath: result.manifestPath,
        archivePath: result.archivePath,
        id: result.manifest.id,
        channel: result.manifest.channel,
        size: result.manifest.size,
        sha256: result.manifest.sha256,
        signed: Boolean(result.manifest.signature),
      },
      null,
      2,
    )}\n`,
  );
}

if (isMainModule(import.meta.url)) {
  void main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
