import { createHash } from "node:crypto";
import { constants as fsConstants, createWriteStream } from "node:fs";
import { access, chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import { z } from "zod";
import { execCommand } from "../../../utils/spawn.js";

export const DEFAULT_DAEMON_UPDATE_FEED_BASE_URL =
  "https://agent-relay.clawmuse.com/updates/daemon/";

const VERSION_PATTERN = /^[0-9][A-Za-z0-9._+-]{0,127}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MANIFEST_FETCH_TIMEOUT_MS = 30_000;
const ARCHIVE_DOWNLOAD_TIMEOUT_MS = 300_000;
const ARCHIVE_EXTRACT_TIMEOUT_MS = 120_000;
const TAR_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

export type DaemonUpdateChannel = "latest" | "beta";

const DaemonUpdateTargetSchema = z.object({
  url: z.string().min(1),
  sha256: z.string().regex(SHA256_PATTERN, "Invalid SHA-256 digest"),
  size: z.number().int().positive().max(MAX_ARCHIVE_BYTES),
  nodeMajor: z.number().int().positive().optional(),
});

export const DaemonUpdateManifestSchema = z.object({
  schemaVersion: z.literal(1),
  channel: z.enum(["latest", "beta"]),
  version: z.string().regex(VERSION_PATTERN, "Invalid daemon version"),
  publishedAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), {
    message: "Invalid publishedAt timestamp",
  }),
  commit: z.string().min(7).max(64).optional(),
  targets: z.record(z.string(), DaemonUpdateTargetSchema),
});

export type DaemonUpdateTarget = z.output<typeof DaemonUpdateTargetSchema>;
export type DaemonUpdateManifest = z.output<typeof DaemonUpdateManifestSchema>;

const PackageJsonVersionSchema = z
  .object({
    name: z.string().optional(),
    version: z.string().optional(),
  })
  .passthrough();

export interface StandaloneDaemonInstallTarget {
  parentDir: string;
  nodeModulesDir: string;
}

export interface ClawMuseDaemonFeedRuntime {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  fetch: typeof globalThis.fetch;
  extractTarGz(archivePath: string, destinationDir: string): Promise<void>;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return isLoopbackHost(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
}

export function resolveDaemonUpdateFeedBaseUrl(override?: string | null): string {
  const raw = override?.trim() || DEFAULT_DAEMON_UPDATE_FEED_BASE_URL;
  const normalized = raw.endsWith("/") ? raw : `${raw}/`;
  const parsed = new URL(normalized);
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
  ) {
    throw new Error(`Daemon update feed URL must use HTTPS: ${normalized}`);
  }
  return parsed.toString();
}

export function resolveDaemonUpdateChannel(
  daemonVersion: string | null,
  override?: string | null,
): DaemonUpdateChannel {
  const normalized = override?.trim().toLowerCase();
  if (normalized) {
    if (normalized === "latest" || normalized === "stable") return "latest";
    if (normalized === "beta") return "beta";
    throw new Error(
      `Invalid CLAWMUSE_DAEMON_UPDATE_CHANNEL "${override}". Expected "latest" or "beta".`,
    );
  }
  return daemonVersion?.includes("-") ? "beta" : "latest";
}

export function resolveDaemonUpdateManifestUrl(
  feedBaseUrl: string,
  channel: DaemonUpdateChannel,
): string {
  return new URL(`${channel}.json`, feedBaseUrl).toString();
}

export function resolveDaemonUpdateArchiveUrl(feedBaseUrl: string, archiveUrl: string): string {
  const resolved = new URL(archiveUrl, feedBaseUrl);
  if (
    resolved.protocol !== "https:" &&
    !(resolved.protocol === "http:" && isLoopbackHost(resolved.hostname))
  ) {
    throw new Error(`Daemon update archive URL must use HTTPS: ${resolved.toString()}`);
  }
  return resolved.toString();
}

export function parseDaemonUpdateManifest(raw: unknown): DaemonUpdateManifest {
  return DaemonUpdateManifestSchema.parse(raw);
}

export async function resolveStandaloneInstallTarget(
  currentServerPackageRoot: string | null,
  options: {
    feedBaseUrl: string;
    targetDirOverride?: string | null;
  },
): Promise<StandaloneDaemonInstallTarget> {
  const override = options.targetDirOverride?.trim();
  if (override) {
    if (!isLoopbackUrl(options.feedBaseUrl)) {
      throw new Error(
        "CLAWMUSE_DAEMON_UPDATE_TARGET_DIR is only allowed with a loopback daemon update feed.",
      );
    }
    const parentDir = path.resolve(override);
    const nodeModulesDir = path.join(parentDir, "node_modules");
    await assertWritableStandaloneDirs(parentDir, nodeModulesDir, {
      requireExistingNodeModules: false,
    });
    return { parentDir, nodeModulesDir };
  }

  if (!currentServerPackageRoot) {
    throw new Error("Unable to determine the running ClawMuse daemon installation directory.");
  }

  const normalizedRoot = path.resolve(currentServerPackageRoot);
  if (normalizedRoot.includes(".asar")) {
    throw new Error(
      "This daemon is running from a ClawMuse Desktop bundle. Switch this host to the standalone ClawMuse daemon or update ClawMuse Desktop.",
    );
  }

  const scopeDir = path.dirname(normalizedRoot);
  const nodeModulesDir = path.dirname(scopeDir);
  if (
    path.basename(normalizedRoot) !== "server" ||
    path.basename(scopeDir) !== "@getpaseo" ||
    path.basename(nodeModulesDir) !== "node_modules"
  ) {
    throw new Error(
      "This daemon is not running from a standalone ClawMuse daemon install and cannot self-update.",
    );
  }

  if (!(await pathExists(normalizedRoot))) {
    throw new Error(`ClawMuse daemon package directory does not exist: ${normalizedRoot}`);
  }

  const [rootStat, nodeModulesStat] = await Promise.all([
    lstat(normalizedRoot),
    lstat(nodeModulesDir),
  ]);
  if (rootStat.isSymbolicLink() || nodeModulesStat.isSymbolicLink()) {
    throw new Error(
      "This ClawMuse daemon install is symlinked; self-update only supports standalone installs.",
    );
  }

  if (await pathExists(path.join(nodeModulesDir, "npm"))) {
    throw new Error(
      "This daemon is installed inside Node's shared global node_modules directory. Reinstall into a dedicated standalone ClawMuse daemon directory (such as /opt/clawmuse-daemon/app) to enable in-app self-update.",
    );
  }

  const parentDir = path.dirname(nodeModulesDir);
  await assertWritableStandaloneDirs(parentDir, nodeModulesDir, {
    requireExistingNodeModules: true,
  });

  return { parentDir, nodeModulesDir };
}

async function assertWritableStandaloneDirs(
  parentDir: string,
  nodeModulesDir: string,
  options: { requireExistingNodeModules: boolean },
): Promise<void> {
  if (!(await pathExists(parentDir))) {
    throw new Error(`ClawMuse daemon directory does not exist: ${parentDir}`);
  }
  const hasNodeModules = await pathExists(nodeModulesDir);
  if (options.requireExistingNodeModules && !hasNodeModules) {
    throw new Error(`ClawMuse daemon node_modules directory does not exist: ${nodeModulesDir}`);
  }
  try {
    await access(parentDir, fsConstants.W_OK);
    if (hasNodeModules) {
      await access(nodeModulesDir, fsConstants.W_OK);
    }
  } catch (error) {
    throw new Error(
      `ClawMuse daemon self-update requires write access to ${parentDir} for the daemon user.`,
      { cause: error },
    );
  }
}

async function defaultExtractTarGz(archivePath: string, destinationDir: string): Promise<void> {
  await mkdir(destinationDir, { recursive: true });
  const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";
  await execCommand(tarCmd, ["-xzf", archivePath, "-C", destinationDir], {
    timeout: ARCHIVE_EXTRACT_TIMEOUT_MS,
    maxBuffer: TAR_MAX_BUFFER_BYTES,
  });
}

export const defaultClawMuseDaemonFeedRuntime: ClawMuseDaemonFeedRuntime = {
  env: process.env,
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.versions.node,
  fetch: globalThis.fetch,
  extractTarGz: defaultExtractTarGz,
};

export interface ClawMuseDaemonFeedUpdater {
  fetchManifest(daemonVersion: string | null): Promise<{
    feedBaseUrl: string;
    channel: DaemonUpdateChannel;
    manifest: DaemonUpdateManifest;
    targetKey: string;
    target: DaemonUpdateTarget;
    archiveUrl: string;
  }>;
  downloadAndInstall(input: {
    installTarget: StandaloneDaemonInstallTarget;
    manifest: DaemonUpdateManifest;
    target: DaemonUpdateTarget;
    archiveUrl: string;
    onProgress?: (phase: "downloading" | "installing") => void;
  }): Promise<{ newVersion: string }>;
  resolveInstallTarget(
    currentServerPackageRoot: string | null,
  ): Promise<StandaloneDaemonInstallTarget>;
}

export class DefaultClawMuseDaemonFeedUpdater implements ClawMuseDaemonFeedUpdater {
  constructor(
    private readonly runtime: ClawMuseDaemonFeedRuntime = defaultClawMuseDaemonFeedRuntime,
  ) {}

  resolveInstallTarget(
    currentServerPackageRoot: string | null,
  ): Promise<StandaloneDaemonInstallTarget> {
    const feedBaseUrl = resolveDaemonUpdateFeedBaseUrl(this.runtime.env.CLAWMUSE_DAEMON_UPDATE_URL);
    return resolveStandaloneInstallTarget(currentServerPackageRoot, {
      feedBaseUrl,
      targetDirOverride: this.runtime.env.CLAWMUSE_DAEMON_UPDATE_TARGET_DIR,
    });
  }

  async fetchManifest(daemonVersion: string | null) {
    const feedBaseUrl = resolveDaemonUpdateFeedBaseUrl(this.runtime.env.CLAWMUSE_DAEMON_UPDATE_URL);
    const channel = resolveDaemonUpdateChannel(
      daemonVersion,
      this.runtime.env.CLAWMUSE_DAEMON_UPDATE_CHANNEL,
    );
    const manifestUrl = resolveDaemonUpdateManifestUrl(feedBaseUrl, channel);

    const response = await this.runtime.fetch(manifestUrl, {
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-cache",
      },
      signal: AbortSignal.timeout(MANIFEST_FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(
        `Failed to fetch ClawMuse daemon update manifest (${response.status} ${response.statusText}) from ${manifestUrl}`,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (error) {
      throw new Error(
        `Invalid JSON in ClawMuse daemon update manifest: ${getErrorMessage(error)}`,
        { cause: error },
      );
    }

    const manifest = parseDaemonUpdateManifest(json);
    const targetKey = `${this.runtime.platform}-${this.runtime.arch}`;
    const target = manifest.targets[targetKey];
    if (!target) {
      throw new Error(
        `ClawMuse daemon update ${manifest.version} does not publish a bundle for ${targetKey}.`,
      );
    }

    const currentNodeMajor = Number.parseInt(this.runtime.nodeVersion.split(".")[0] ?? "", 10);
    if (
      target.nodeMajor !== undefined &&
      Number.isFinite(currentNodeMajor) &&
      currentNodeMajor !== target.nodeMajor
    ) {
      throw new Error(
        `ClawMuse daemon update ${manifest.version} requires Node ${target.nodeMajor}, but this host is running Node ${currentNodeMajor}.`,
      );
    }

    const archiveUrl = resolveDaemonUpdateArchiveUrl(feedBaseUrl, target.url);
    return { feedBaseUrl, channel, manifest, targetKey, target, archiveUrl };
  }

  async downloadAndInstall(input: {
    installTarget: StandaloneDaemonInstallTarget;
    manifest: DaemonUpdateManifest;
    target: DaemonUpdateTarget;
    archiveUrl: string;
    onProgress?: (phase: "downloading" | "installing") => void;
  }): Promise<{ newVersion: string }> {
    const { installTarget, manifest, target, archiveUrl } = input;
    const stagingDir = path.join(
      installTarget.parentDir,
      `.clawmuse-daemon-update-${process.pid}-${Date.now()}`,
    );
    const archivePath = path.join(stagingDir, "bundle.tar.gz");
    const extractedDir = path.join(stagingDir, "extracted");
    const backupNodeModulesDir = path.join(stagingDir, "previous-node_modules");

    await mkdir(stagingDir, { recursive: true });
    let keepStagingForManualRecovery = false;

    try {
      input.onProgress?.("downloading");
      await downloadAndVerifyArchive({
        fetchImpl: this.runtime.fetch,
        archiveUrl,
        archivePath,
        expectedSize: target.size,
        expectedSha256: target.sha256,
      });

      input.onProgress?.("installing");
      await this.runtime.extractTarGz(archivePath, extractedDir);

      const extractedNodeModulesDir = path.join(extractedDir, "node_modules");
      await verifyExtractedDaemonBundle(extractedNodeModulesDir, manifest.version);

      if (this.runtime.platform !== "win32") {
        const cliBin = path.join(extractedNodeModulesDir, "@getpaseo", "cli", "bin", "paseo");
        if (await pathExists(cliBin)) {
          await chmod(cliBin, 0o755);
        }
      }

      const swapped = await swapNodeModulesAtomically({
        targetNodeModulesDir: installTarget.nodeModulesDir,
        extractedNodeModulesDir,
        backupNodeModulesDir,
      });
      keepStagingForManualRecovery = swapped.keepStagingForManualRecovery;

      await writeStandaloneMetadata(installTarget.parentDir, manifest);
      return { newVersion: manifest.version };
    } finally {
      if (!keepStagingForManualRecovery) {
        await rm(stagingDir, { recursive: true, force: true });
      }
    }
  }
}

async function swapNodeModulesAtomically(input: {
  targetNodeModulesDir: string;
  extractedNodeModulesDir: string;
  backupNodeModulesDir: string;
}): Promise<{ keepStagingForManualRecovery: boolean }> {
  const hadExisting = await pathExists(input.targetNodeModulesDir);
  let movedCurrentToBackup = false;

  try {
    if (hadExisting) {
      await rename(input.targetNodeModulesDir, input.backupNodeModulesDir);
      movedCurrentToBackup = true;
    }
    await rename(input.extractedNodeModulesDir, input.targetNodeModulesDir);
    return { keepStagingForManualRecovery: false };
  } catch (swapError) {
    if (
      movedCurrentToBackup &&
      !(await pathExists(input.targetNodeModulesDir)) &&
      (await pathExists(input.backupNodeModulesDir))
    ) {
      try {
        await rename(input.backupNodeModulesDir, input.targetNodeModulesDir);
      } catch {
        throw new Error(
          `Failed to swap daemon bundle and failed to restore backup from ${input.backupNodeModulesDir}: ${getErrorMessage(swapError)}`,
          { cause: swapError },
        );
      }
    }
    throw swapError;
  }
}

async function downloadAndVerifyArchive(input: {
  fetchImpl: typeof globalThis.fetch;
  archiveUrl: string;
  archivePath: string;
  expectedSize: number;
  expectedSha256: string;
}): Promise<void> {
  const response = await input.fetchImpl(input.archiveUrl, {
    signal: AbortSignal.timeout(ARCHIVE_DOWNLOAD_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `Failed to download ClawMuse daemon bundle (${response.status} ${response.statusText}) from ${input.archiveUrl}`,
    );
  }
  if (!response.body) {
    throw new Error(`ClawMuse daemon bundle response was empty: ${input.archiveUrl}`);
  }

  const hash = createHash("sha256");
  let downloadedBytes = 0;
  const output = createWriteStream(input.archivePath);
  const readable = Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>);

  try {
    for await (const rawChunk of readable) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      downloadedBytes += chunk.length;
      if (downloadedBytes > MAX_ARCHIVE_BYTES || downloadedBytes > input.expectedSize) {
        throw new Error(
          `Downloaded ClawMuse daemon bundle exceeded expected size (${input.expectedSize} bytes).`,
        );
      }
      hash.update(chunk);
      if (!output.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          output.once("drain", resolve);
          output.once("error", reject);
        });
      }
    }
    output.end();
    await finished(output);
  } catch (error) {
    output.destroy();
    throw error;
  }

  if (downloadedBytes !== input.expectedSize) {
    throw new Error(
      `Downloaded ClawMuse daemon bundle size mismatch (expected ${input.expectedSize} bytes, got ${downloadedBytes}).`,
    );
  }

  const actualSha256 = hash.digest("hex");
  if (actualSha256 !== input.expectedSha256.toLowerCase()) {
    throw new Error(
      `Downloaded ClawMuse daemon bundle SHA-256 mismatch (expected ${input.expectedSha256.toLowerCase()}, got ${actualSha256}).`,
    );
  }
}

async function readPackageVersion(packageJsonPath: string, expectedName: string): Promise<string> {
  if (!(await pathExists(packageJsonPath))) {
    throw new Error(`Extracted daemon bundle is missing ${expectedName} package.json.`);
  }
  const parsed = PackageJsonVersionSchema.parse(
    JSON.parse(await readFile(packageJsonPath, "utf8")),
  );
  if (parsed.name !== expectedName || !parsed.version) {
    throw new Error(`Extracted daemon bundle has invalid ${expectedName} package metadata.`);
  }
  return parsed.version;
}

async function verifyExtractedDaemonBundle(
  extractedNodeModulesDir: string,
  expectedVersion: string,
): Promise<void> {
  const serverDir = path.join(extractedNodeModulesDir, "@getpaseo", "server");
  const cliDir = path.join(extractedNodeModulesDir, "@getpaseo", "cli");
  const [serverVersion, cliVersion] = await Promise.all([
    readPackageVersion(path.join(serverDir, "package.json"), "@getpaseo/server"),
    readPackageVersion(path.join(cliDir, "package.json"), "@getpaseo/cli"),
  ]);

  if (serverVersion !== expectedVersion || cliVersion !== expectedVersion) {
    throw new Error(
      `Extracted daemon bundle version mismatch (manifest ${expectedVersion}, server ${serverVersion}, cli ${cliVersion}).`,
    );
  }

  const workerEntry = path.join(serverDir, "dist", "server", "server", "daemon-worker.js");
  if (!(await pathExists(workerEntry))) {
    throw new Error("Extracted daemon bundle is missing dist/server/server/daemon-worker.js.");
  }
}

async function writeStandaloneMetadata(
  parentDir: string,
  manifest: DaemonUpdateManifest,
): Promise<void> {
  try {
    const metadataPath = path.join(parentDir, "package.json");
    await writeFile(
      metadataPath,
      `${JSON.stringify(
        {
          name: "clawmuse-daemon",
          private: true,
          version: manifest.version,
          channel: manifest.channel,
          ...(manifest.commit ? { commit: manifest.commit } : {}),
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  } catch {
    // Metadata file is informational; do not fail an already swapped bundle.
  }
}

export const clawMuseDaemonFeedUpdater = new DefaultClawMuseDaemonFeedUpdater();
