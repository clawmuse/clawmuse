import { readFileSync } from "node:fs";
import { brand } from "./brand.generated.js";

export type DesktopBuildVariant = "release" | "local";

export interface DesktopBuildIdentity {
  variant: DesktopBuildVariant;
  /** The name the OS, the window title and the About row show. */
  productName: string;
  /** Directory under the OS app-data directory holding this build's settings and sessions. */
  userDataDir: string;
  /** The Linux desktop entry, which also names the window class. */
  linuxDesktopName: string;
  /** Set by a local build only: the daemon home and listen address it keeps away from a release. */
  daemonHomeDir: string | null;
  daemonListen: string | null;
}

/** Key in the packaged package.json that electron-builder.config.cjs writes for a local build. */
export const DESKTOP_BUILD_METADATA_KEY = "clawmuseDesktopBuild";

const RELEASE_DESKTOP_BUILD_IDENTITY: DesktopBuildIdentity = {
  variant: "release",
  productName: brand.name,
  // Unchanged since the Paseo days: existing installations keep their data directory.
  userDataDir: "Paseo",
  linuxDesktopName: `${brand.name}.desktop`,
  daemonHomeDir: null,
  daemonListen: null,
};

const BUILD_VARIANT_ARGUMENT_PREFIX = "--paseo-desktop-build-variant=";
const APP_NAME_ARGUMENT_PREFIX = "--paseo-app-name=";

/**
 * Window arguments that tell the renderer, which is built once for both variants, which one
 * is running. The sandboxed preload cannot import this module and repeats both prefixes.
 */
export function desktopBuildArguments(variant: DesktopBuildVariant, appName: string): string[] {
  if (variant === "release") return [];
  return [`${BUILD_VARIANT_ARGUMENT_PREFIX}${variant}`, `${APP_NAME_ARGUMENT_PREFIX}${appName}`];
}

let desktopBuildIdentity: DesktopBuildIdentity = RELEASE_DESKTOP_BUILD_IDENTITY;

function readPathSegment(value: unknown): string | null {
  return typeof value === "string" && /^[\w.-]+$/.test(value) ? value : null;
}

function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * `null` when the package.json carries no local-build metadata, which is every release and
 * every unpackaged checkout. A local build with unusable metadata throws instead: falling back
 * to the release identity would hand it the release's data directory and daemon home.
 */
export function parseDesktopBuildMetadata(raw: unknown): DesktopBuildIdentity | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.variant !== "local") return null;

  const productName = readText(record.productName);
  const userDataDir = readPathSegment(record.userDataDir);
  const linuxDesktopName = readPathSegment(record.linuxDesktopName);
  const daemonHomeDir = readPathSegment(record.daemonHomeDir);
  const daemonListen = readText(record.daemonListen);
  if (!productName || !userDataDir || !linuxDesktopName || !daemonHomeDir || !daemonListen) {
    throw new Error(`Invalid ${DESKTOP_BUILD_METADATA_KEY} in the packaged package.json.`);
  }
  return {
    variant: "local",
    productName,
    userDataDir,
    linuxDesktopName,
    daemonHomeDir,
    daemonListen,
  };
}

export function resolveDesktopBuildIdentity(metadata: unknown): DesktopBuildIdentity {
  return parseDesktopBuildMetadata(metadata) ?? RELEASE_DESKTOP_BUILD_IDENTITY;
}

/**
 * Reads the build metadata from a packaged package.json, inside `app.asar` or a checkout.
 * An unreadable file yields no metadata: Electron had to read the same file to find its entry
 * point, so this is not a state a running release can be in.
 */
export function readDesktopBuildMetadata(packageJsonPath: string): unknown {
  try {
    const metadata = JSON.parse(readFileSync(packageJsonPath, "utf8")) as Record<string, unknown>;
    return metadata[DESKTOP_BUILD_METADATA_KEY];
  } catch {
    return null;
  }
}

/** The main process calls this once at startup, before anything reads the identity. */
export function setDesktopBuildIdentity(identity: DesktopBuildIdentity): void {
  desktopBuildIdentity = identity;
}

export function getDesktopBuildIdentity(): DesktopBuildIdentity {
  return desktopBuildIdentity;
}

export function isLocalDesktopBuild(): boolean {
  return desktopBuildIdentity.variant === "local";
}
