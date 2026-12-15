import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalRendererOtaPayload,
  isDesktopVersionCompatibleWithRendererOta,
  resolveRendererOtaFeedBaseUrl,
  resolveRendererOtaManifestUrl,
  MAC_RENDERER_PUBLIC_KEY,
  verifyRendererOtaSignature,
  type RendererOtaManifest,
} from "./manifest.js";
import { createRendererOtaService } from "./service.js";
import { extractTarGzToDirectory, packDirectoryToTarGz } from "./tar.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function createRawTarEntry(name: string, content: Buffer, typeFlag = "0"): Buffer {
  const header = Buffer.alloc(512, 0);
  Buffer.from(name, "utf8").copy(header, 0);
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
  header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;

  const padLen = (512 - (content.length % 512)) % 512;
  return Buffer.concat([header, content, Buffer.alloc(padLen, 0), Buffer.alloc(1024, 0)]);
}

describe("renderer-ota tar", () => {
  it("packs and extracts nested assets including long PAX paths", async () => {
    const src = await makeTempDir("ota-tar-src-");
    const dst = await makeTempDir("ota-tar-dst-");
    const longPath =
      "assets/very/deep/nested/directory/structure/exceeding/one/hundred/characters/bundle-chunk-abcdef0123456789.js";
    await mkdir(path.dirname(path.join(src, longPath)), { recursive: true });
    await writeFile(path.join(src, "index.html"), "<!doctype html><h1>OTA</h1>", "utf8");
    await writeFile(path.join(src, longPath), "console.log('ok');", "utf8");

    const archive = await packDirectoryToTarGz(src);
    const extracted = await extractTarGzToDirectory(archive, dst);

    expect(extracted.fileCount).toBe(2);
    expect(await readFile(path.join(dst, "index.html"), "utf8")).toBe(
      "<!doctype html><h1>OTA</h1>",
    );
    expect(await readFile(path.join(dst, longPath), "utf8")).toBe("console.log('ok');");
  });

  it("rejects path traversal and symlink entries", async () => {
    const dst = await makeTempDir("ota-tar-unsafe-");
    const traversalTar = gzipSync(createRawTarEntry("../escape.txt", Buffer.from("nope")));
    await expect(extractTarGzToDirectory(traversalTar, dst)).rejects.toThrow(/Unsafe TAR entry/);

    const symlinkTar = gzipSync(createRawTarEntry("link.txt", Buffer.alloc(0), "2"));
    await expect(extractTarGzToDirectory(symlinkTar, dst)).rejects.toThrow(
      /Unsupported TAR entry type/,
    );
  });
});

describe("renderer-ota manifest", () => {
  it("validates desktop version compatibility bounds", () => {
    expect(
      isDesktopVersionCompatibleWithRendererOta({
        desktopVersion: "1.6.2-beta.5",
        minDesktopVersion: "1.6.2-beta.5",
      }),
    ).toBe(true);
    expect(
      isDesktopVersionCompatibleWithRendererOta({
        desktopVersion: "1.6.2-beta.4",
        minDesktopVersion: "1.6.2-beta.5",
      }),
    ).toBe(false);
    expect(
      isDesktopVersionCompatibleWithRendererOta({
        desktopVersion: "1.7.0",
        minDesktopVersion: "1.6.0",
        maxDesktopVersion: "1.6.9",
      }),
    ).toBe(false);
  });

  it("verifies Ed25519 manifest signatures when a public key is configured", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const manifest: RendererOtaManifest = {
      schemaVersion: 1,
      id: "1.6.2-beta.5-ui.1",
      channel: "beta",
      createdAt: "2026-11-30T12:00:00.000Z",
      minDesktopVersion: "1.6.2-beta.5",
      archiveUrl: "renderer-1.6.2-beta.5-ui.1.tar.gz",
      sha256: "a".repeat(64),
      size: 1234,
    };
    const signature = sign(
      null,
      Buffer.from(canonicalRendererOtaPayload(manifest), "utf8"),
      privateKey,
    ).toString("base64");

    expect(verifyRendererOtaSignature({ ...manifest, signature }, publicKeyPem)).toBe(true);
    expect(
      verifyRendererOtaSignature({ ...manifest, id: "tampered", signature }, publicKeyPem),
    ).toBe(false);
    expect(verifyRendererOtaSignature(manifest, publicKeyPem)).toBe(false);
    expect(verifyRendererOtaSignature({ ...manifest, signature }, MAC_RENDERER_PUBLIC_KEY)).toBe(
      false,
    );
  });

  it("isolates signed macOS renderer updates from the shared desktop feed", () => {
    const mac = resolveRendererOtaFeedBaseUrl(undefined, "darwin");
    expect(resolveRendererOtaManifestUrl(mac, "stable")).toBe(
      "https://agent-relay.clawmuse.com/updates/desktop/macos/renderer/stable.json",
    );
    expect(resolveRendererOtaManifestUrl(mac, "beta")).toBe(mac + "beta.json");
    for (const platform of ["linux", "win32"] as const) {
      expect(resolveRendererOtaFeedBaseUrl(undefined, platform)).toBe(
        "https://agent-relay.clawmuse.com/updates/desktop/renderer/",
      );
    }
    expect(resolveRendererOtaFeedBaseUrl("https://example.com/test", "darwin")).toBe(
      "https://example.com/test/",
    );
  });

  it("enforces HTTPS except for loopback hosts", () => {
    expect(resolveRendererOtaFeedBaseUrl("http://127.0.0.1:8787/ota")).toBe(
      "http://127.0.0.1:8787/ota/",
    );
    expect(() => resolveRendererOtaFeedBaseUrl("http://example.com/ota")).toThrow(/must use HTTPS/);
  });
});

describe("renderer-ota service", () => {
  async function createSampleBundle(html: string): Promise<{
    archive: Buffer;
    sha256: string;
  }> {
    const src = await makeTempDir("ota-bundle-src-");
    await writeFile(path.join(src, "index.html"), html, "utf8");
    const archive = await packDirectoryToTarGz(src);
    const sha256 = createHash("sha256").update(archive).digest("hex");
    return { archive, sha256 };
  }

  it("stages, applies, confirms boot, rolls back on crash loop, and invalidates on binary upgrade", async () => {
    const storageDir = await makeTempDir("ota-storage-");
    const bundledDistDir = await makeTempDir("ota-bundled-");
    await writeFile(path.join(bundledDistDir, "index.html"), "<h1>Bundled</h1>", "utf8");

    const bundle = await createSampleBundle("<h1>Hot UI v1</h1>");
    const manifest: RendererOtaManifest = {
      schemaVersion: 1,
      id: "1.6.2-beta.5-ui.1",
      channel: "beta",
      createdAt: "2026-11-30T12:00:00.000Z",
      minDesktopVersion: "1.6.2-beta.5",
      archiveUrl: "renderer-1.6.2-beta.5-ui.1.tar.gz",
      sha256: bundle.sha256,
      size: bundle.archive.length,
      notes: "Fix sidebar edge rail",
    };

    let desktopVersion = "1.6.2-beta.5";
    const onReloadWindows = vi.fn();
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/beta.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.endsWith(manifest.archiveUrl)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          arrayBuffer: async () =>
            bundle.archive.buffer.slice(
              bundle.archive.byteOffset,
              bundle.archive.byteOffset + bundle.archive.byteLength,
            ),
        };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    });

    const createService = () =>
      createRendererOtaService({
        storageDir,
        bundledDistDir,
        currentDesktopVersion: () => desktopVersion,
        isSupported: () => true,
        feedBaseUrl: () => "https://agent-relay.clawmuse.com/updates/desktop/renderer/",
        fetchImpl,
        onReloadWindows,
      });

    const service = createService();
    await service.prepareBoot();
    expect(service.getActiveDistDir()).toBe(bundledDistDir);

    // 1. Check stages the update without interrupting current view
    const checked = await service.checkForUpdate({ releaseChannel: "beta", intent: "automatic" });
    expect(checked.pendingId).toBe(manifest.id);
    expect(checked.activeId).toBeNull();
    expect(service.getActiveDistDir()).toBe(bundledDistDir);

    // 2. Apply promotes to active and reloads windows
    const applied = await service.applyPendingUpdate();
    expect(applied.activeId).toBe(manifest.id);
    expect(applied.pendingId).toBeNull();
    expect(onReloadWindows).toHaveBeenCalledTimes(1);
    expect(await readFile(path.join(service.getActiveDistDir(), "index.html"), "utf8")).toBe(
      "<h1>Hot UI v1</h1>",
    );

    // 3. Confirming boot keeps the OTA active across restarts
    await service.confirmBoot();
    const restarted = createService();
    await restarted.prepareBoot();
    expect(restarted.getStatus().activeId).toBe(manifest.id);

    // 4. Two unconfirmed boots trigger automatic rollback and block re-staging that bad ID
    const crash1 = createService();
    await crash1.prepareBoot(); // unconfirmedBootCount -> 2
    const crash2 = createService();
    await crash2.prepareBoot(); // >= 2 -> rollback!
    expect(crash2.getStatus().activeId).toBeNull();
    expect(crash2.getActiveDistDir()).toBe(bundledDistDir);

    const afterRollbackCheck = await crash2.checkForUpdate({
      releaseChannel: "beta",
      intent: "automatic",
    });
    expect(afterRollbackCheck.pendingId).toBeNull();

    // 5. Desktop binary upgrade clears stale OTA state cleanly
    const bundle2 = await createSampleBundle("<h1>Hot UI v2</h1>");
    manifest.id = "1.6.2-beta.5-ui.2";
    manifest.archiveUrl = "renderer-1.6.2-beta.5-ui.2.tar.gz";
    manifest.sha256 = bundle2.sha256;
    manifest.size = bundle2.archive.length;
    fetchImpl.mockImplementation(async (url: string) => {
      if (url.endsWith("/beta.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () =>
          bundle2.archive.buffer.slice(
            bundle2.archive.byteOffset,
            bundle2.archive.byteOffset + bundle2.archive.byteLength,
          ),
      };
    });

    await crash2.checkForUpdate({ releaseChannel: "beta", intent: "manual" });
    await crash2.applyPendingUpdate();
    await crash2.confirmBoot();
    expect(crash2.getStatus().activeId).toBe("1.6.2-beta.5-ui.2");

    desktopVersion = "1.6.2-beta.6";
    const upgraded = createService();
    await upgraded.prepareBoot();
    expect(upgraded.getStatus().activeId).toBeNull();
    expect(upgraded.getActiveDistDir()).toBe(bundledDistDir);
  });

  it("treats 404 manifest quietly without setting an error", async () => {
    const storageDir = await makeTempDir("ota-404-storage-");
    const bundledDistDir = await makeTempDir("ota-404-bundled-");
    await writeFile(path.join(bundledDistDir, "index.html"), "<h1>Bundled</h1>", "utf8");

    const service = createRendererOtaService({
      storageDir,
      bundledDistDir,
      currentDesktopVersion: () => "1.6.2-beta.5",
      isSupported: () => true,
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      }),
    });

    await service.prepareBoot();
    const result = await service.checkForUpdate({ releaseChannel: "stable", intent: "automatic" });
    expect(result.errorMessage).toBeNull();
    expect(result.pendingId).toBeNull();
  });
});
