// A packaged desktop build is one of two variants. Release flows publish a "release".
// Every other build is "local": it carries its own name, bundle identifier, data directory
// and daemon home, so it can be installed and run beside a release without touching it.
// Only a release flow asks for "release"; a build that says nothing is local.

export const DESKTOP_BUILD_VARIANT_ENV = "CLAWMUSE_DESKTOP_VARIANT";

const LOCAL_BUILD_SUFFIX = "Dev";

export function resolveDesktopBuildVariant(env = process.env) {
  const requested = env[DESKTOP_BUILD_VARIANT_ENV]?.trim().toLowerCase() ?? "";
  if (requested === "") return "local";
  if (requested === "release" || requested === "local") return requested;
  throw new Error(`${DESKTOP_BUILD_VARIANT_ENV} must be "release" or "local", got "${requested}".`);
}

/**
 * What a local build changes relative to the release configuration. electron-builder embeds
 * this object in the packaged package.json (`extraMetadata`) and the app reads it back at
 * startup, so the identity is decided here instead of being restated in the app.
 */
export function localDesktopBuildIdentity({ productName }) {
  return {
    variant: "local",
    productName: `${productName} ${LOCAL_BUILD_SUFFIX}`,
    userDataDir: "Paseo-Dev",
    daemonHomeDir: ".paseo-dev",
    daemonListen: "127.0.0.1:6769",
    linuxDesktopName: `${toLinuxName(productName)}-dev.desktop`,
  };
}

/** The Linux executable name, which electron-builder derives from nothing else. */
export function localLinuxExecutableName(identity) {
  return identity.linuxDesktopName.replace(/\.desktop$/, "");
}

/** Artifact names keep their release shape with the local name, so the two never share a file. */
export function localArtifactName(template, productName) {
  const releasePrefix = `${productName}-`;
  if (!template.startsWith(releasePrefix)) {
    throw new Error(
      `Cannot derive a local artifact name from "${template}": expected a "${releasePrefix}" prefix.`,
    );
  }
  return `${productName}-${LOCAL_BUILD_SUFFIX}-${template.slice(releasePrefix.length)}`;
}

function toLinuxName(productName) {
  return productName.toLowerCase().replace(/[^a-z0-9]+/g, "");
}
