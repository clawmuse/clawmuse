import { verify } from "node:crypto";
import { z } from "zod";
import { compareVersionStrings } from "../app-update-version.js";
import type { AppReleaseChannel } from "../app-update-rollout.js";

const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;

export const RendererOtaManifestSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(RELEASE_ID_PATTERN, "Invalid renderer OTA release ID"),
  channel: z.enum(["stable", "beta"]),
  createdAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), "Invalid createdAt"),
  minDesktopVersion: z.string().min(1),
  maxDesktopVersion: z.string().min(1).optional(),
  archiveUrl: z.string().min(1),
  sha256: z.string().regex(SHA256_PATTERN, "Invalid SHA-256 digest"),
  size: z.number().int().positive().max(MAX_ARCHIVE_BYTES),
  signature: z.string().min(1).optional(),
  notes: z.string().max(400).optional(),
});

export type RendererOtaManifest = z.output<typeof RendererOtaManifestSchema>;

export function parseRendererOtaManifest(raw: unknown): RendererOtaManifest {
  return RendererOtaManifestSchema.parse(raw);
}

export function canonicalRendererOtaPayload(manifest: RendererOtaManifest): string {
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

export function verifyRendererOtaSignature(
  manifest: RendererOtaManifest,
  publicKeyPem: string | null | undefined,
): boolean {
  const key = publicKeyPem?.trim();
  if (!key) {
    return true;
  }
  if (!manifest.signature) {
    return false;
  }
  try {
    const signatureBytes = Buffer.from(manifest.signature, "base64");
    const payloadBytes = Buffer.from(canonicalRendererOtaPayload(manifest), "utf8");
    return verify(null, payloadBytes, key, signatureBytes);
  } catch {
    return false;
  }
}

export function isDesktopVersionCompatibleWithRendererOta(input: {
  desktopVersion: string;
  minDesktopVersion: string;
  maxDesktopVersion?: string;
}): boolean {
  const minOrder = compareVersionStrings(input.desktopVersion, input.minDesktopVersion);
  if (minOrder === null || minOrder < 0) {
    return false;
  }
  if (input.maxDesktopVersion) {
    const maxOrder = compareVersionStrings(input.desktopVersion, input.maxDesktopVersion);
    if (maxOrder === null || maxOrder > 0) {
      return false;
    }
  }
  return true;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

// Only the public half of the Mac release key ships with the desktop client.
export const MAC_RENDERER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAxDR6Sr00yaBjrzsPuMGHHJK8kR7Te8oOMGWImXRYTNg=
-----END PUBLIC KEY-----`;

export function resolveRendererOtaFeedBaseUrl(
  override?: string | null,
  platform: NodeJS.Platform = process.platform,
): string {
  const raw =
    override?.trim() ||
    (platform === "darwin"
      ? "https://agent-relay.clawmuse.com/updates/desktop/macos/renderer/"
      : "https://agent-relay.clawmuse.com/updates/desktop/renderer/");
  const normalized = raw.endsWith("/") ? raw : `${raw}/`;
  const parsed = new URL(normalized);
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
  ) {
    throw new Error(`Renderer OTA feed URL must use HTTPS: ${normalized}`);
  }
  return parsed.toString();
}

export function resolveRendererOtaManifestUrl(
  feedBaseUrl: string,
  channel: AppReleaseChannel,
): string {
  return new URL(`${channel}.json`, feedBaseUrl).toString();
}

export function resolveRendererOtaArchiveUrl(feedBaseUrl: string, archiveUrl: string): string {
  const resolved = new URL(archiveUrl, feedBaseUrl);
  if (
    resolved.protocol !== "https:" &&
    !(resolved.protocol === "http:" && isLoopbackHost(resolved.hostname))
  ) {
    throw new Error(`Renderer OTA archive URL must use HTTPS: ${resolved.toString()}`);
  }
  return resolved.toString();
}
