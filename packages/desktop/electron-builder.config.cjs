const path = require("node:path");
const { readFileSync } = require("node:fs");
const { load } = require("js-yaml");

const BASE_CONFIG_PATH = path.join(__dirname, "electron-builder.yml");

/**
 * A local build is the release configuration with its identity replaced. It starts from the
 * parsed file instead of `extends` because merged arrays keep the release's entries, and a
 * local build has to drop the update feed and the `paseo://` protocol registration.
 */
function localBuildConfig({
  localArtifactName,
  localDesktopBuildIdentity,
  localLinuxExecutableName,
}) {
  const base = load(readFileSync(BASE_CONFIG_PATH, "utf8"));
  const identity = localDesktopBuildIdentity({ productName: base.productName });
  const linuxExecutableName = localLinuxExecutableName(identity);
  const { publish: _publish, protocols: _protocols, mac, linux, appImage, win, ...rest } = base;
  const { publish: _macPublish, ...macWithoutPublish } = mac;

  return {
    ...rest,
    appId: `${base.appId}.dev`,
    productName: identity.productName,
    extraMetadata: { clawmuseDesktopBuild: identity, desktopName: identity.linuxDesktopName },
    mac: {
      ...macWithoutPublish,
      executableName: identity.productName,
      artifactName: localArtifactName(mac.artifactName, base.productName),
    },
    linux: {
      ...linux,
      executableName: linuxExecutableName,
      artifactName: localArtifactName(linux.artifactName, base.productName),
    },
    appImage: {
      ...appImage,
      executableArgs: [`--class=${linuxExecutableName}`],
      artifactName: localArtifactName(appImage.artifactName, base.productName),
    },
    win: { ...win, artifactName: localArtifactName(win.artifactName, base.productName) },
  };
}

module.exports = async function () {
  const {
    localArtifactName,
    localDesktopBuildIdentity,
    localLinuxExecutableName,
    resolveDesktopBuildVariant,
  } = await import("./scripts/build-variant.mjs");
  const isLocalBuild = resolveDesktopBuildVariant() === "local";
  const config = isLocalBuild
    ? localBuildConfig({ localArtifactName, localDesktopBuildIdentity, localLinuxExecutableName })
    : { extends: BASE_CONFIG_PATH };
  const { version } = require("./package.json");
  const dateBuild = /^(\d+\.\d+\.\d+)\+(\d{4})$/.exec(version);
  if (dateBuild) {
    config.buildVersion = `${dateBuild[1]}.${Number(dateBuild[2])}`;
    // electron-builder normalizes package.json with semver.clean, which drops build metadata.
    // extraMetadata is applied afterwards, preserving the release identity in artifacts and feeds.
    config.extraMetadata = { ...config.extraMetadata, version };
  }
  if (process.platform !== "darwin") return config;

  const { isMacCodePath, resolveLocalMacSigning, resolveMacSigning } =
    await import("./scripts/mac-signing.mjs");
  config.mac = {
    ...config.mac,
    ...(isLocalBuild ? resolveLocalMacSigning({}) : resolveMacSigning({})),
  };
  if (dateBuild) {
    config.mac.bundleShortVersion = dateBuild[1];
    config.mac.bundleVersion = String(Number(dateBuild[2]));
    config.mac.extendInfo = { ClawMuseReleaseVersion: version };
  }
  config.mac.sign = async (options) => {
    const { signAsync } = require("@electron/osx-sign");
    const originalIgnore = options.ignore;
    return signAsync({
      ...options,
      ignore: (file) => Boolean(originalIgnore?.(file)) || !isMacCodePath(file),
    });
  };
  config.dmg = { sign: true };
  return config;
};
