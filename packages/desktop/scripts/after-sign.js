const path = require("node:path");

const { smokePackagedDesktopApp } = require("../e2e/packaged-app-smoke.js");

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== "darwin") {
    return;
  }

  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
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
  });
};
