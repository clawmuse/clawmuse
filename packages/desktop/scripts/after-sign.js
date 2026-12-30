const path = require("node:path");

const { smokePackagedDesktopApp } = require("../e2e/packaged-app-smoke.js");

// electron-builder arch enum → Node.js arch string
const ARCH_MAP = { 0: "ia32", 1: "x64", 2: "armv7l", 3: "arm64", 4: "universal" };

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== "darwin") {
    return;
  }

  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const arch = ARCH_MAP[context.arch];
  const { resolveDesktopBuildVariant } = await import("./build-variant.mjs");
  const { verifyMacDistribution, verifyMacSignature } = await import("./mac-signing.mjs");
  // A local build is neither notarized nor signed for distribution, but its signature must hold.
  if (resolveDesktopBuildVariant() === "local") {
    verifyMacSignature({ appPath });
  } else {
    verifyMacDistribution({ appPath });
  }
  if (process.env.PASEO_DESKTOP_SMOKE !== "1") return;

  await smokePackagedDesktopApp({
    appPath,
    ...(arch && arch !== "universal" ? { arch } : {}),
  });
};
