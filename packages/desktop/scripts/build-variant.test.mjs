import assert from "node:assert/strict";
import { test } from "vitest";
import {
  DESKTOP_BUILD_VARIANT_ENV,
  localArtifactName,
  localDesktopBuildIdentity,
  localLinuxExecutableName,
  resolveDesktopBuildVariant,
} from "./build-variant.mjs";

test("a build that does not declare a variant is local, and only these two variants exist", () => {
  assert.equal(resolveDesktopBuildVariant({}), "local");
  assert.equal(resolveDesktopBuildVariant({ [DESKTOP_BUILD_VARIANT_ENV]: "  " }), "local");
  assert.equal(resolveDesktopBuildVariant({ [DESKTOP_BUILD_VARIANT_ENV]: "release" }), "release");
  assert.equal(resolveDesktopBuildVariant({ [DESKTOP_BUILD_VARIANT_ENV]: " Local " }), "local");
  assert.throws(
    () => resolveDesktopBuildVariant({ [DESKTOP_BUILD_VARIANT_ENV]: "beta" }),
    /CLAWMUSE_DESKTOP_VARIANT must be "release" or "local", got "beta"/,
  );
});

test("a local build is named and placed apart from the release", () => {
  const identity = localDesktopBuildIdentity({ productName: "ClawMuse" });

  assert.deepEqual(identity, {
    variant: "local",
    productName: "ClawMuse Dev",
    userDataDir: "Paseo-Dev",
    daemonHomeDir: ".paseo-dev",
    daemonListen: "127.0.0.1:6769",
    linuxDesktopName: "clawmuse-dev.desktop",
  });
  assert.equal(localLinuxExecutableName(identity), "clawmuse-dev");
});

test("local artifacts keep the release naming with the local name in it", () => {
  assert.equal(
    localArtifactName("ClawMuse-${version}-${arch}.${ext}", "ClawMuse"),
    "ClawMuse-Dev-${version}-${arch}.${ext}",
  );
  assert.equal(
    localArtifactName("ClawMuse-Setup-${version}-${arch}.${ext}", "ClawMuse"),
    "ClawMuse-Dev-Setup-${version}-${arch}.${ext}",
  );
  assert.equal(
    localArtifactName("ClawMuse-${arch}.${ext}", "ClawMuse"),
    "ClawMuse-Dev-${arch}.${ext}",
  );
});

test("an artifact name that no longer starts with the product fails instead of colliding", () => {
  assert.throws(
    () => localArtifactName("Installer-${version}.${ext}", "ClawMuse"),
    /expected a "ClawMuse-" prefix/,
  );
});
