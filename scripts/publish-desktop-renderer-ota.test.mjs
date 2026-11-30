import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildRendererOtaArtifacts,
  canonicalManifestPayload,
} from "./publish-desktop-renderer-ota.mjs";

test("buildRendererOtaArtifacts creates verified signed manifest and tar.gz bundle", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "publish-renderer-ota-"));
  const distDir = path.join(root, "dist");
  const outDir = path.join(root, "out");
  try {
    await mkdir(path.join(distDir, "assets"), { recursive: true });
    await writeFile(path.join(distDir, "index.html"), "<!doctype html><div id='root'></div>");
    await writeFile(path.join(distDir, "assets", "app.js"), "console.log('ota');");

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const signingKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();

    const { archivePath, manifestPath, manifest } = await buildRendererOtaArtifacts({
      distDir,
      outDir,
      channel: "beta",
      id: "1.6.2-beta.5-ui.1",
      minDesktopVersion: "1.6.2-beta.5",
      notes: "Sidebar edge rail fix",
      signingKeyPem,
      publicKeyPem,
    });

    const savedManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const savedArchive = await readFile(archivePath);

    assert.equal(savedManifest.id, "1.6.2-beta.5-ui.1");
    assert.equal(savedManifest.channel, "beta");
    assert.equal(savedManifest.size, savedArchive.length);
    assert.equal(savedManifest.notes, "Sidebar edge rail fix");
    assert.ok(typeof savedManifest.signature === "string" && savedManifest.signature.length > 0);
    assert.equal(
      verify(
        null,
        Buffer.from(canonicalManifestPayload(manifest), "utf8"),
        publicKeyPem,
        Buffer.from(savedManifest.signature, "base64"),
      ),
      true,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
