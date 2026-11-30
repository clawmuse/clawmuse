import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AppReleaseChannel, AppUpdateCheckIntent } from "../app-update-rollout.js";
import {
  isDesktopVersionCompatibleWithRendererOta,
  parseRendererOtaManifest,
  resolveRendererOtaArchiveUrl,
  resolveRendererOtaFeedBaseUrl,
  resolveRendererOtaManifestUrl,
  verifyRendererOtaSignature,
} from "./manifest.js";
import { extractTarGzToDirectory } from "./tar.js";

const STATE_FILENAME = "state.json";
const RELEASES_DIRNAME = "releases";
const MAX_FAILED_IDS = 20;
const MAX_UNCONFIRMED_BOOTS = 2;

export interface RendererOtaStatus {
  supported: boolean;
  bundledDesktopVersion: string;
  activeId: string | null;
  activeCreatedAt: string | null;
  pendingId: string | null;
  pendingCreatedAt: string | null;
  pendingNotes: string | null;
  checking: boolean;
  downloading: boolean;
  lastCheckedAt: number | null;
  errorMessage: string | null;
}

const RendererOtaStateSchema = z
  .looseObject({
    version: z.literal(1).catch(1),
    bundledDesktopVersion: z.string().catch(""),
    activeId: z.string().nullable().catch(null),
    activeCreatedAt: z.string().nullable().catch(null),
    pendingId: z.string().nullable().catch(null),
    pendingCreatedAt: z.string().nullable().catch(null),
    pendingNotes: z.string().nullable().catch(null),
    failedIds: z.array(z.string()).catch([]),
    unconfirmedBootCount: z.number().int().min(0).catch(0),
  })
  .catch(() => buildEmptyState(""));

type RendererOtaState = z.output<typeof RendererOtaStateSchema>;

function buildEmptyState(bundledDesktopVersion: string): RendererOtaState {
  return {
    version: 1,
    bundledDesktopVersion,
    activeId: null,
    activeCreatedAt: null,
    pendingId: null,
    pendingCreatedAt: null,
    pendingNotes: null,
    failedIds: [],
    unconfirmedBootCount: 0,
  };
}

export interface RendererOtaFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface RendererOtaServiceDeps {
  storageDir: string;
  bundledDistDir: string;
  currentDesktopVersion: () => string;
  isSupported: () => boolean;
  feedBaseUrl?: () => string | null | undefined;
  publicKeyPem?: () => string | null | undefined;
  fetchImpl?: (url: string) => Promise<RendererOtaFetchResponse>;
  now?: () => number;
  onStatusChange?: (status: RendererOtaStatus) => void;
  onReloadWindows?: () => void;
  log?: {
    info(message: string, details?: unknown): void;
    warn(message: string, details?: unknown): void;
    error(message: string, details?: unknown): void;
  };
}

export interface RendererOtaService {
  prepareBoot(): Promise<RendererOtaStatus>;
  getActiveDistDir(): string;
  getStatus(): RendererOtaStatus;
  confirmBoot(): Promise<RendererOtaStatus>;
  checkForUpdate(input: {
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<RendererOtaStatus>;
  applyPendingUpdate(): Promise<RendererOtaStatus>;
  rollbackToBundled(): Promise<RendererOtaStatus>;
}

export function createRendererOtaService(deps: RendererOtaServiceDeps): RendererOtaService {
  const statePath = path.join(deps.storageDir, STATE_FILENAME);
  const releasesDir = path.join(deps.storageDir, RELEASES_DIRNAME);
  const now = deps.now ?? (() => Date.now());
  const fetchImpl =
    deps.fetchImpl ??
    (async (url: string) => {
      const response = await fetch(url, { cache: "no-store" });
      return {
        ok: response.ok,
        status: response.status,
        json: () => response.json(),
        arrayBuffer: () => response.arrayBuffer(),
      };
    });

  let state: RendererOtaState = buildEmptyState(deps.currentDesktopVersion());
  let checking = false;
  let downloading = false;
  let lastCheckedAt: number | null = null;
  let errorMessage: string | null = null;
  let inFlightCheck: Promise<RendererOtaStatus> | null = null;

  function releaseDirFor(id: string): string {
    return path.join(releasesDir, id);
  }

  function hasValidReleaseIndex(id: string | null): id is string {
    if (!id) return false;
    return existsSync(path.join(releaseDirFor(id), "index.html"));
  }

  function snapshot(): RendererOtaStatus {
    const activeValid = hasValidReleaseIndex(state.activeId);
    const pendingValid = hasValidReleaseIndex(state.pendingId);
    return {
      supported: deps.isSupported(),
      bundledDesktopVersion: deps.currentDesktopVersion(),
      activeId: activeValid ? state.activeId : null,
      activeCreatedAt: activeValid ? state.activeCreatedAt : null,
      pendingId: pendingValid ? state.pendingId : null,
      pendingCreatedAt: pendingValid ? state.pendingCreatedAt : null,
      pendingNotes: pendingValid ? state.pendingNotes : null,
      checking,
      downloading,
      lastCheckedAt,
      errorMessage,
    };
  }

  function emitStatus(): RendererOtaStatus {
    const current = snapshot();
    deps.onStatusChange?.(current);
    return current;
  }

  async function persistState(): Promise<void> {
    await mkdir(deps.storageDir, { recursive: true });
    const tmpPath = `${statePath}.tmp.${process.pid}.${randomUUID()}`;
    await writeFile(tmpPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(tmpPath, statePath);
  }

  async function pruneUnusedReleases(): Promise<void> {
    const keep = new Set<string>();
    if (state.activeId) keep.add(state.activeId);
    if (state.pendingId) keep.add(state.pendingId);

    let entries: string[];
    try {
      entries = await readdir(releasesDir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (keep.has(entry)) continue;
      await rm(path.join(releasesDir, entry), { recursive: true, force: true }).catch(() => {});
    }
  }

  async function loadPersistedState(): Promise<RendererOtaState> {
    try {
      const raw = await readFile(statePath, "utf8");
      return RendererOtaStateSchema.parse(JSON.parse(raw));
    } catch {
      return buildEmptyState(deps.currentDesktopVersion());
    }
  }

  function appendFailedId(failedIds: string[], id: string): string[] {
    const next = failedIds.filter((item) => item !== id);
    next.push(id);
    return next.slice(-MAX_FAILED_IDS);
  }

  async function prepareBoot(): Promise<RendererOtaStatus> {
    const desktopVersion = deps.currentDesktopVersion();
    state = await loadPersistedState();

    // Upgrading the Electron binary invalidates renderer bundles built for an older shell.
    if (state.bundledDesktopVersion !== desktopVersion) {
      state = buildEmptyState(desktopVersion);
      await persistState();
      await pruneUnusedReleases();
      return emitStatus();
    }

    let dirty = false;
    if (state.activeId && !hasValidReleaseIndex(state.activeId)) {
      state.activeId = null;
      state.activeCreatedAt = null;
      state.unconfirmedBootCount = 0;
      dirty = true;
    }
    if (state.pendingId && !hasValidReleaseIndex(state.pendingId)) {
      state.pendingId = null;
      state.pendingCreatedAt = null;
      state.pendingNotes = null;
      dirty = true;
    }

    if (state.activeId) {
      if (state.unconfirmedBootCount >= MAX_UNCONFIRMED_BOOTS) {
        deps.log?.warn(
          "[renderer-ota] rolling back unconfirmed bundle after repeated boot failures",
          {
            failedId: state.activeId,
            unconfirmedBootCount: state.unconfirmedBootCount,
          },
        );
        state.failedIds = appendFailedId(state.failedIds, state.activeId);
        state.activeId = null;
        state.activeCreatedAt = null;
        state.unconfirmedBootCount = 0;
        dirty = true;
      } else {
        state.unconfirmedBootCount += 1;
        dirty = true;
      }
    }

    if (dirty) {
      await persistState();
      await pruneUnusedReleases();
    }
    return emitStatus();
  }

  function getActiveDistDir(): string {
    if (!deps.isSupported()) {
      return deps.bundledDistDir;
    }
    if (state.bundledDesktopVersion !== deps.currentDesktopVersion()) {
      return deps.bundledDistDir;
    }
    if (hasValidReleaseIndex(state.activeId)) {
      return releaseDirFor(state.activeId);
    }
    return deps.bundledDistDir;
  }

  async function confirmBoot(): Promise<RendererOtaStatus> {
    if (state.activeId && state.unconfirmedBootCount > 0) {
      state.unconfirmedBootCount = 0;
      await persistState();
    }
    return emitStatus();
  }

  async function stageArchive(input: {
    id: string;
    archiveUrl: string;
    expectedSha256: string;
    expectedSize: number;
  }): Promise<void> {
    const response = await fetchImpl(input.archiveUrl);
    if (!response.ok) {
      throw new Error(`Failed to download renderer bundle (HTTP ${response.status})`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== input.expectedSize) {
      throw new Error(
        `Renderer bundle size mismatch: expected ${input.expectedSize}, got ${bytes.length}`,
      );
    }
    const actualSha256 = createHash("sha256").update(bytes).digest("hex");
    if (actualSha256 !== input.expectedSha256) {
      throw new Error("Renderer bundle SHA-256 verification failed");
    }

    await mkdir(releasesDir, { recursive: true });
    const tempDir = path.join(releasesDir, `.tmp-${input.id}-${randomUUID()}`);
    const targetDir = releaseDirFor(input.id);

    try {
      await extractTarGzToDirectory(bytes, tempDir);
      if (!existsSync(path.join(tempDir, "index.html"))) {
        throw new Error("Renderer bundle is missing root index.html");
      }
      await rm(targetDir, { recursive: true, force: true });
      await rename(tempDir, targetDir);
    } catch (error) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async function fetchVerifiedManifest(
    feedBaseUrl: string,
    releaseChannel: AppReleaseChannel,
  ): Promise<ReturnType<typeof parseRendererOtaManifest> | null> {
    const manifestUrl = resolveRendererOtaManifestUrl(feedBaseUrl, releaseChannel);
    const response = await fetchImpl(manifestUrl);
    lastCheckedAt = now();

    // 404 simply means no renderer OTA has been published for this channel yet.
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Renderer OTA manifest check failed (HTTP ${response.status})`);
    }

    const manifest = parseRendererOtaManifest(await response.json());
    if (manifest.channel !== releaseChannel) {
      throw new Error(
        `Renderer OTA channel mismatch: expected ${releaseChannel}, got ${manifest.channel}`,
      );
    }
    if (!verifyRendererOtaSignature(manifest, deps.publicKeyPem?.())) {
      throw new Error("Renderer OTA manifest signature verification failed");
    }
    return manifest;
  }

  function shouldStageManifest(
    manifest: ReturnType<typeof parseRendererOtaManifest>,
    desktopVersion: string,
  ): boolean {
    if (
      !isDesktopVersionCompatibleWithRendererOta({
        desktopVersion,
        minDesktopVersion: manifest.minDesktopVersion,
        maxDesktopVersion: manifest.maxDesktopVersion,
      })
    ) {
      deps.log?.info("[renderer-ota] skipping incompatible manifest", {
        id: manifest.id,
        desktopVersion,
        minDesktopVersion: manifest.minDesktopVersion,
        maxDesktopVersion: manifest.maxDesktopVersion ?? null,
      });
      return false;
    }

    if (state.failedIds.includes(manifest.id)) {
      deps.log?.warn("[renderer-ota] skipping previously failed bundle", { id: manifest.id });
      return false;
    }

    const alreadyActive = manifest.id === state.activeId && hasValidReleaseIndex(state.activeId);
    const alreadyPending = manifest.id === state.pendingId && hasValidReleaseIndex(state.pendingId);
    return !alreadyActive && !alreadyPending;
  }

  async function runCheck(input: {
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<RendererOtaStatus> {
    if (!deps.isSupported()) {
      return snapshot();
    }

    checking = true;
    errorMessage = null;
    emitStatus();

    try {
      const feedBaseUrl = resolveRendererOtaFeedBaseUrl(deps.feedBaseUrl?.());
      const manifest = await fetchVerifiedManifest(feedBaseUrl, input.releaseChannel);
      const desktopVersion = deps.currentDesktopVersion();
      if (!manifest || !shouldStageManifest(manifest, desktopVersion)) {
        return emitStatus();
      }

      downloading = true;
      emitStatus();

      const archiveUrl = resolveRendererOtaArchiveUrl(feedBaseUrl, manifest.archiveUrl);
      await stageArchive({
        id: manifest.id,
        archiveUrl,
        expectedSha256: manifest.sha256,
        expectedSize: manifest.size,
      });

      state.bundledDesktopVersion = desktopVersion;
      state.pendingId = manifest.id;
      state.pendingCreatedAt = manifest.createdAt;
      state.pendingNotes = manifest.notes ?? null;
      await persistState();
      await pruneUnusedReleases();
      deps.log?.info("[renderer-ota] staged renderer update", {
        id: manifest.id,
        channel: manifest.channel,
      });
      return emitStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errorMessage = message;
      deps.log?.error("[renderer-ota] check failed", {
        channel: input.releaseChannel,
        intent: input.intent,
        error: message,
      });
      return emitStatus();
    } finally {
      checking = false;
      downloading = false;
      emitStatus();
    }
  }

  async function checkForUpdate(input: {
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<RendererOtaStatus> {
    if (inFlightCheck) {
      return inFlightCheck;
    }
    inFlightCheck = runCheck(input).finally(() => {
      inFlightCheck = null;
    });
    return inFlightCheck;
  }

  async function applyPendingUpdate(): Promise<RendererOtaStatus> {
    if (!deps.isSupported()) {
      return snapshot();
    }
    if (!hasValidReleaseIndex(state.pendingId)) {
      errorMessage = "No staged renderer update is ready to apply.";
      return emitStatus();
    }

    state.activeId = state.pendingId;
    state.activeCreatedAt = state.pendingCreatedAt;
    state.pendingId = null;
    state.pendingCreatedAt = null;
    state.pendingNotes = null;
    state.unconfirmedBootCount = 1;
    errorMessage = null;
    await persistState();
    await pruneUnusedReleases();

    deps.log?.info("[renderer-ota] applying staged renderer update", { activeId: state.activeId });
    const nextStatus = emitStatus();
    deps.onReloadWindows?.();
    return nextStatus;
  }

  async function rollbackToBundled(): Promise<RendererOtaStatus> {
    state.activeId = null;
    state.activeCreatedAt = null;
    state.pendingId = null;
    state.pendingCreatedAt = null;
    state.pendingNotes = null;
    state.unconfirmedBootCount = 0;
    errorMessage = null;
    await persistState();
    await pruneUnusedReleases();

    deps.log?.info("[renderer-ota] rolled back to bundled desktop UI");
    const nextStatus = emitStatus();
    deps.onReloadWindows?.();
    return nextStatus;
  }

  return {
    prepareBoot,
    getActiveDistDir,
    getStatus: snapshot,
    confirmBoot,
    checkForUpdate,
    applyPendingUpdate,
    rollbackToBundled,
  };
}
