import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
  DefaultClawMuseDaemonFeedUpdater,
  resolveDaemonUpdateArchiveUrl,
  resolveDaemonUpdateChannel,
  resolveDaemonUpdateFeedBaseUrl,
  resolveStandaloneInstallTarget,
} from "./clawmuse-daemon-feed.js";

function createDaemonBundleTarGz(input: {
  workDir: string;
  version: string;
  marker?: string;
  serverVersion?: string;
  cliVersion?: string;
  omitWorkerEntry?: boolean;
}): { archivePath: string; sha256: string; size: number } {
  const stageDir = path.join(input.workDir, `bundle-src-${input.version}`);
  const serverDir = path.join(stageDir, "node_modules", "@getpaseo", "server");
  const cliDir = path.join(stageDir, "node_modules", "@getpaseo", "cli");
  mkdirSync(path.join(serverDir, "dist", "server", "server"), { recursive: true });
  mkdirSync(path.join(cliDir, "bin"), { recursive: true });
  writeFileSync(
    path.join(serverDir, "package.json"),
    JSON.stringify({ name: "@getpaseo/server", version: input.serverVersion ?? input.version }),
  );
  if (!input.omitWorkerEntry) {
    writeFileSync(
      path.join(serverDir, "dist", "server", "server", "daemon-worker.js"),
      `export const marker = ${JSON.stringify(input.marker ?? input.version)};\n`,
    );
  }
  writeFileSync(
    path.join(cliDir, "package.json"),
    JSON.stringify({ name: "@getpaseo/cli", version: input.cliVersion ?? input.version }),
  );
  writeFileSync(path.join(cliDir, "bin", "paseo"), "#!/usr/bin/env node\n");

  const archivePath = path.join(input.workDir, `clawmuse-daemon-${input.version}.tar.gz`);
  const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";
  execFileSync(tarCmd, ["-czf", archivePath, "-C", stageDir, "node_modules"]);
  const bytes = readFileSync(archivePath);
  return {
    archivePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
}

async function startFeedServer(routes: Record<string, { contentType: string; body: Buffer }>) {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const match = routes[pathname];
    if (!match) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": match.contentType });
    res.end(match.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/updates/daemon/`;
}

describe("clawmuse-daemon-feed", () => {
  test("resolves default feed URL, channels, and enforces HTTPS outside loopback", () => {
    expect(resolveDaemonUpdateFeedBaseUrl()).toBe(DEFAULT_DAEMON_UPDATE_FEED_BASE_URL);
    expect(resolveDaemonUpdateFeedBaseUrl("https://updates.example.com/daemon")).toBe(
      "https://updates.example.com/daemon/",
    );
    expect(resolveDaemonUpdateFeedBaseUrl("http://127.0.0.1:8787/daemon")).toBe(
      "http://127.0.0.1:8787/daemon/",
    );
    expect(() => resolveDaemonUpdateFeedBaseUrl("http://updates.example.com/daemon")).toThrow(
      /must use HTTPS/,
    );

    expect(resolveDaemonUpdateChannel("1.6.2-beta.15")).toBe("beta");
    expect(resolveDaemonUpdateChannel("1.6.2")).toBe("latest");
    expect(resolveDaemonUpdateChannel(null)).toBe("latest");
    expect(resolveDaemonUpdateChannel("1.6.2", "beta")).toBe("beta");
    expect(resolveDaemonUpdateChannel("1.6.2-beta.15", "stable")).toBe("latest");
    expect(() => resolveDaemonUpdateChannel("1.6.2", "nightly")).toThrow(
      /Invalid CLAWMUSE_DAEMON_UPDATE_CHANNEL/,
    );

    expect(
      resolveDaemonUpdateArchiveUrl(
        DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
        "releases/1.6.2/clawmuse-daemon-1.6.2-linux-x64.tar.gz",
      ),
    ).toBe(
      "https://agent-relay.clawmuse.com/updates/daemon/releases/1.6.2/clawmuse-daemon-1.6.2-linux-x64.tar.gz",
    );
    expect(() =>
      resolveDaemonUpdateArchiveUrl(
        DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
        "http://evil.example.com/bundle.tar.gz",
      ),
    ).toThrow(/must use HTTPS/);
  });

  test("rejects desktop asar bundles, source checkouts, shared npm prefixes, and symlinks", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "cm-target-"));
    onTestFinished(() => rmSync(tempDir, { recursive: true, force: true }));

    await expect(
      resolveStandaloneInstallTarget(
        "/opt/ClawMuse/resources/app.asar/node_modules/@getpaseo/server",
        { feedBaseUrl: DEFAULT_DAEMON_UPDATE_FEED_BASE_URL },
      ),
    ).rejects.toThrow(/ClawMuse Desktop bundle/);

    await expect(
      resolveStandaloneInstallTarget("/repo/packages/server", {
        feedBaseUrl: DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
      }),
    ).rejects.toThrow(/not running from a standalone ClawMuse daemon install/);

    const sharedNodeDir = path.join(tempDir, "node-prefix", "lib", "node_modules");
    const sharedServer = path.join(sharedNodeDir, "@getpaseo", "server");
    mkdirSync(sharedServer, { recursive: true });
    mkdirSync(path.join(sharedNodeDir, "npm"), { recursive: true });
    await expect(
      resolveStandaloneInstallTarget(sharedServer, {
        feedBaseUrl: DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
      }),
    ).rejects.toThrow(/shared global node_modules/);

    if (process.platform !== "win32") {
      const realServer = path.join(tempDir, "real-server");
      mkdirSync(realServer, { recursive: true });
      const linkedScope = path.join(tempDir, "linked-app", "node_modules", "@getpaseo");
      mkdirSync(linkedScope, { recursive: true });
      const linkedServer = path.join(linkedScope, "server");
      symlinkSync(realServer, linkedServer);
      await expect(
        resolveStandaloneInstallTarget(linkedServer, {
          feedBaseUrl: DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
        }),
      ).rejects.toThrow(/symlinked/);
    }

    await expect(
      resolveStandaloneInstallTarget(null, {
        feedBaseUrl: DEFAULT_DAEMON_UPDATE_FEED_BASE_URL,
        targetDirOverride: tempDir,
      }),
    ).rejects.toThrow(/only allowed with a loopback/);
  });

  test("downloads, verifies SHA-256, atomically swaps standalone node_modules, and writes metadata", async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), "cm-feed-ok-"));
    onTestFinished(() => rmSync(workDir, { recursive: true, force: true }));

    const appDir = path.join(workDir, "app");
    const oldServerDir = path.join(appDir, "node_modules", "@getpaseo", "server");
    mkdirSync(oldServerDir, { recursive: true });
    writeFileSync(
      path.join(oldServerDir, "package.json"),
      JSON.stringify({ name: "@getpaseo/server", version: "1.6.2-beta.15" }),
    );
    writeFileSync(path.join(appDir, "node_modules", "stale-marker.txt"), "old");

    const bundle = createDaemonBundleTarGz({
      workDir,
      version: "1.6.2-beta.16",
      marker: "updated-worker",
    });
    const targetKey = `${process.platform}-${process.arch}`;
    const manifest = {
      schemaVersion: 1,
      channel: "beta",
      version: "1.6.2-beta.16",
      publishedAt: "2026-12-11T08:00:00.000Z",
      commit: "1234567890abcdef",
      targets: {
        [targetKey]: {
          url: `releases/1.6.2-beta.16/clawmuse-daemon-1.6.2-beta.16-${targetKey}.tar.gz`,
          sha256: bundle.sha256,
          size: bundle.size,
          nodeMajor: Number.parseInt(process.versions.node.split(".")[0] ?? "22", 10),
        },
      },
    };
    const feedBaseUrl = await startFeedServer({
      "/updates/daemon/beta.json": {
        contentType: "application/json",
        body: Buffer.from(JSON.stringify(manifest)),
      },
      [`/updates/daemon/releases/1.6.2-beta.16/clawmuse-daemon-1.6.2-beta.16-${targetKey}.tar.gz`]:
        {
          contentType: "application/gzip",
          body: readFileSync(bundle.archivePath),
        },
    });

    const updater = new DefaultClawMuseDaemonFeedUpdater({
      env: { CLAWMUSE_DAEMON_UPDATE_URL: feedBaseUrl },
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.versions.node,
      fetch: globalThis.fetch,
      extractTarGz: async (archivePath, destinationDir) => {
        mkdirSync(destinationDir, { recursive: true });
        const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";
        execFileSync(tarCmd, ["-xzf", archivePath, "-C", destinationDir]);
      },
    });

    const installTarget = await updater.resolveInstallTarget(oldServerDir);
    const fetched = await updater.fetchManifest("1.6.2-beta.15");
    expect(fetched.channel).toBe("beta");
    expect(fetched.manifest.version).toBe("1.6.2-beta.16");

    const phases: string[] = [];
    const result = await updater.downloadAndInstall({
      installTarget,
      manifest: fetched.manifest,
      target: fetched.target,
      archiveUrl: fetched.archiveUrl,
      onProgress: (phase) => phases.push(phase),
    });

    expect(result).toEqual({ newVersion: "1.6.2-beta.16" });
    expect(phases).toEqual(["downloading", "installing"]);
    expect(existsSync(path.join(appDir, "node_modules", "stale-marker.txt"))).toBe(false);
    expect(
      readFileSync(
        path.join(
          appDir,
          "node_modules",
          "@getpaseo",
          "server",
          "dist",
          "server",
          "server",
          "daemon-worker.js",
        ),
        "utf8",
      ),
    ).toContain("updated-worker");
    const metadata = JSON.parse(readFileSync(path.join(appDir, "package.json"), "utf8")) as {
      version: string;
      commit: string;
    };
    expect(metadata.version).toBe("1.6.2-beta.16");
    expect(metadata.commit).toBe("1234567890abcdef");
  });

  test("rejects SHA-256 mismatch without touching the existing install", async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), "cm-feed-badsha-"));
    onTestFinished(() => rmSync(workDir, { recursive: true, force: true }));

    const appDir = path.join(workDir, "app");
    const oldServerDir = path.join(appDir, "node_modules", "@getpaseo", "server");
    mkdirSync(oldServerDir, { recursive: true });
    writeFileSync(path.join(appDir, "node_modules", "keep.txt"), "original");

    const bundle = createDaemonBundleTarGz({ workDir, version: "1.6.2-beta.16" });
    const targetKey = `${process.platform}-${process.arch}`;
    const feedBaseUrl = await startFeedServer({
      "/updates/daemon/beta.json": {
        contentType: "application/json",
        body: Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            channel: "beta",
            version: "1.6.2-beta.16",
            publishedAt: "2026-12-11T08:00:00.000Z",
            targets: {
              [targetKey]: {
                url: "releases/1.6.2-beta.16/bundle.tar.gz",
                sha256: "0".repeat(64),
                size: bundle.size,
              },
            },
          }),
        ),
      },
      "/updates/daemon/releases/1.6.2-beta.16/bundle.tar.gz": {
        contentType: "application/gzip",
        body: readFileSync(bundle.archivePath),
      },
    });

    const updater = new DefaultClawMuseDaemonFeedUpdater({
      env: { CLAWMUSE_DAEMON_UPDATE_URL: feedBaseUrl },
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.versions.node,
      fetch: globalThis.fetch,
      extractTarGz: async () => {
        throw new Error("extract should not run on bad sha256");
      },
    });

    const installTarget = await updater.resolveInstallTarget(oldServerDir);
    const fetched = await updater.fetchManifest("1.6.2-beta.15");
    await expect(
      updater.downloadAndInstall({
        installTarget,
        manifest: fetched.manifest,
        target: fetched.target,
        archiveUrl: fetched.archiveUrl,
      }),
    ).rejects.toThrow(/SHA-256 mismatch/);
    expect(readFileSync(path.join(appDir, "node_modules", "keep.txt"), "utf8")).toBe("original");
  });

  test("rejects incompatible Node major version in manifest before downloading", async () => {
    const targetKey = `${process.platform}-${process.arch}`;
    const feedBaseUrl = await startFeedServer({
      "/updates/daemon/beta.json": {
        contentType: "application/json",
        body: Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            channel: "beta",
            version: "1.6.2-beta.16",
            publishedAt: "2026-12-11T08:00:00.000Z",
            targets: {
              [targetKey]: {
                url: "releases/1.6.2-beta.16/bundle.tar.gz",
                sha256: "a".repeat(64),
                size: 1234,
                nodeMajor: 99,
              },
            },
          }),
        ),
      },
    });

    const updater = new DefaultClawMuseDaemonFeedUpdater({
      env: { CLAWMUSE_DAEMON_UPDATE_URL: feedBaseUrl },
      platform: process.platform,
      arch: process.arch,
      nodeVersion: "22.24.0",
      fetch: globalThis.fetch,
      extractTarGz: async () => {},
    });

    await expect(updater.fetchManifest("1.6.2-beta.15")).rejects.toThrow(
      /requires Node 99, but this host is running Node 22/,
    );
  });
});
