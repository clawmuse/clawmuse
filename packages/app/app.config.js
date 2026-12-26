const brand = require("../../branding/brand.json");
const { appIcon } = require("../website/clawmuse/identity.json");
const fs = require("node:fs");
const path = require("node:path");
const pkg = require("./package.json");
const withAndroidAsyncStorageSize = require("./plugins/with-android-async-storage-size");
const withAndroidDisableViewPreallocation = require("./plugins/with-android-disable-view-preallocation");
const withAndroidIgnoreBoldText = require("./plugins/with-android-ignore-bold-text");
const withAndroidOptionalCamera = require("./plugins/with-android-optional-camera");
const withAndroidProfileable = require("./plugins/with-android-profileable");
const withAndroidSplashWindowBackground = require("./plugins/with-android-splash-window-background");
const withAndroidTransparentNavigationBar = require("./plugins/with-android-transparent-navigation-bar");
const withFdroidAutolinking = require("./plugins/with-fdroid-autolinking");
const withPasteInput = require("./plugins/with-paste-input");
const withClawMuseAgentLiveActivity = require("./plugins/clawmuse-agent-live-activity");
const withAndroidScroll = require("./modules/paseo-scroll/app.plugin");
const withIosDeploymentFloor = require("./plugins/with-ios-deployment-floor");
const withAndroidDisplayMetrics = require("./modules/paseo-display-metrics/app.plugin");
const withAndroidSavedState = require("./modules/paseo-saved-state/app.plugin");
const { getAppConfigVersion } = require("./native-release-version");
const { resolveUpdatesConfig } = require("./updates-config");
const { shipsAndroidReactProfiling } = require("./react-profiling");

function readTrimmedEnv(key) {
  const value = process.env[key];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveSecretFile(params) {
  const fromEnv = readTrimmedEnv(params.envKey);
  if (fromEnv) {
    return fromEnv;
  }

  const fallbackAbsolutePath = path.resolve(__dirname, params.fallbackRelativePath);
  if (fs.existsSync(fallbackAbsolutePath)) {
    return params.fallbackRelativePath;
  }

  return undefined;
}

function resolveBuildProfile(isFdroidBuild) {
  if (isFdroidBuild) {
    return {
      androidPermissions: [
        "RECORD_AUDIO",
        "android.permission.RECORD_AUDIO",
        "android.permission.MODIFY_AUDIO_SETTINGS",
      ],
      cameraPlugins: [],
      fdroidPlugins: [withFdroidAutolinking],
      notificationPlugins: [],
    };
  }

  return {
    androidPermissions: [
      "RECORD_AUDIO",
      "android.permission.RECORD_AUDIO",
      "android.permission.MODIFY_AUDIO_SETTINGS",
      "CAMERA",
      "android.permission.CAMERA",
    ],
    cameraPlugins: [
      [
        "expo-camera",
        {
          cameraPermission: "Allow $(PRODUCT_NAME) to access your camera to scan pairing QR codes.",
        },
      ],
      [
        "expo-media-library",
        {
          // Android uses the system Photo Picker; only iOS offers a latest-photo shortcut.
          photosPermission: "Show your latest photo so you can attach it to an agent conversation.",
          savePhotosPermission: false,
          granularPermissions: [],
        },
      ],
    ],
    fdroidPlugins: [],
    notificationPlugins: [
      [
        "expo-notifications",
        {
          icon: "./assets/images/notification-icon.png",
          color: "#20744A",
          enableBackgroundRemoteNotifications: true,
        },
      ],
    ],
  };
}

function resolveVariant(appVariant, isAndroidNightly) {
  if (isAndroidNightly) {
    return {
      name: `${brand.name} Nightly`,
      packageId: "com.clawmuse.nightly",
      googleServicesFile: resolveSecretFile({
        envKey: "GOOGLE_SERVICES_FILE_NIGHTLY",
        fallbackRelativePath: "./.secrets/google-services.nightly.json",
      }),
      googleServiceInfoPlist: undefined,
    };
  }

  const variants = {
    production: {
      name: brand.name,
      packageId: "com.clawmuse",
      googleServicesFile: resolveSecretFile({
        envKey: "GOOGLE_SERVICES_FILE_PROD",
        fallbackRelativePath: "./.secrets/google-services.prod.json",
      }),
      googleServiceInfoPlist: resolveSecretFile({
        envKey: "GOOGLE_SERVICE_INFO_PLIST_PROD",
        fallbackRelativePath: "./.secrets/GoogleService-Info.prod.plist",
      }),
    },
    development: {
      name: `${brand.name} Debug`,
      packageId: "com.clawmuse.debug",
      googleServicesFile: resolveSecretFile({
        envKey: "GOOGLE_SERVICES_FILE_DEBUG",
        fallbackRelativePath: "./.secrets/google-services.debug.json",
      }),
      googleServiceInfoPlist: resolveSecretFile({
        envKey: "GOOGLE_SERVICE_INFO_PLIST_DEBUG",
        fallbackRelativePath: "./.secrets/GoogleService-Info.debug.plist",
      }),
    },
  };

  return variants[appVariant] ?? variants.production;
}

function resolveBuildContext(config) {
  const appVariant = process.env.APP_VARIANT ?? "production";
  const isFdroidBuild = process.env.PASEO_FDROID_BUILD === "1";
  const isWatchdogBuild = process.env.PASEO_WATCHDOG_BUILD === "1";
  const isProfileBuild = process.env.PASEO_PROFILE_BUILD === "1";
  const isIosNightly = process.env.PASEO_IOS_NIGHTLY === "1";
  const isAndroidNightly = process.env.PASEO_ANDROID_NIGHTLY === "1";
  const isMobileNightly = isIosNightly || isAndroidNightly;

  const nightlyVersionInput = isMobileNightly
    ? (readTrimmedEnv("PASEO_NIGHTLY_VERSION") ?? config?.version ?? pkg.version)
    : (config?.version ?? pkg.version);
  const nightlyCommit = readTrimmedEnv("PASEO_NIGHTLY_COMMIT");

  const appConfigVersion = getAppConfigVersion(nightlyVersionInput, {
    iosNightly: isIosNightly,
    androidNightly: isAndroidNightly,
  });
  const iosBundleIdentifier =
    appVariant === "development" ? `${brand.iosBundleId}.debug` : brand.iosBundleId;
  const iosBuildNumber =
    readTrimmedEnv("CLAWMUSE_IOS_BUILD_NUMBER") ?? appConfigVersion.native?.iosBuildNumber;
  if (iosBuildNumber != null && !/^[1-9][0-9]*$/.test(iosBuildNumber)) {
    throw new Error("Invalid CLAWMUSE_IOS_BUILD_NUMBER");
  }

  return {
    appVariant,
    isFdroidBuild,
    isWatchdogBuild,
    isProfileBuild,
    isAndroidNightly,
    nightlyCommit,
    appConfigVersion,
    iosBundleIdentifier,
    iosBuildNumber,
  };
}

function buildIosConfig({ iosBundleIdentifier, iosBuildNumber, googleServiceInfoPlist }) {
  return {
    supportsTablet: true,
    infoPlist: {
      NSMicrophoneUsageDescription: "This app needs access to the microphone for voice commands.",
      NSLocalNetworkUsageDescription: "Connect to coding agent hosts on your local network.",
      NSSupportsLiveActivities: true,
      // The two-way engine owns the live session; remote-notification lets Status
      // clean up stranded Live Activities when a background wakeup arrives.
      UIBackgroundModes: ["audio", "remote-notification"],
    },
    entitlements: {
      // Shared with ClawMuseAgentLiveActivityExtension; the home-screen widget
      // reads its snapshot out of this App Group.
      "com.apple.security.application-groups": ["group.com.clawmuse"],
    },
    bundleIdentifier: iosBundleIdentifier,
    ...(googleServiceInfoPlist ? { googleServicesFile: googleServiceInfoPlist } : {}),
    ...(iosBuildNumber ? { buildNumber: iosBuildNumber } : {}),
  };
}

function buildAndroidConfig({ buildProfile, variant, androidVersionCode }) {
  return {
    adaptiveIcon: {
      backgroundColor: appIcon.background,
      foregroundImage: "./assets/images/android-icon-foreground.png",
      monochromeImage: "./assets/images/android-icon-monochrome.png",
    },
    edgeToEdgeEnabled: true,
    predictiveBackGestureEnabled: false,
    softwareKeyboardLayoutMode: "resize",
    // Allow HTTP connections for local network hosts (required for release builds)
    usesCleartextTraffic: true,
    permissions: buildProfile.androidPermissions,
    blockedPermissions: [
      "android.permission.READ_MEDIA_IMAGES",
      "android.permission.READ_MEDIA_VIDEO",
      "android.permission.READ_MEDIA_AUDIO",
      "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
    package: process.env.ANDROID_APPLICATION_ID || variant.packageId,
    ...(androidVersionCode != null ? { versionCode: androidVersionCode } : {}),
    ...(variant.googleServicesFile ? { googleServicesFile: variant.googleServicesFile } : {}),
  };
}

function buildExtraConfig({
  isFdroidBuild,
  isProfileBuild,
  isWatchdogBuild,
  appConfigVersion,
  nightlyCommit,
  iosBundleIdentifier,
}) {
  return {
    fdroidBuild: isFdroidBuild,
    profileBuild: isProfileBuild,
    watchdogBuild: isWatchdogBuild,
    androidReactProfiling: shipsAndroidReactProfiling(process.env),
    ...(appConfigVersion.nightlyVersion ? { nightlyVersion: appConfigVersion.nightlyVersion } : {}),
    ...(nightlyCommit ? { nightlyCommit } : {}),
    diagnosticRevision: process.env.PASEO_DIAGNOSTIC_REVISION,
    diagnosticBuildTime: process.env.PASEO_DIAGNOSTIC_BUILD_TIME,
    router: {},
    eas: {
      ...(process.env.EAS_PROJECT_ID ? { projectId: process.env.EAS_PROJECT_ID } : {}),
      // EAS needs the extension declared to manage its own credentials; the
      // Mac release script signs it from fastlane instead.
      build: {
        experimental: {
          ios: {
            appExtensions: [
              {
                targetName: "ClawMuseAgentLiveActivityExtension",
                bundleIdentifier: `${iosBundleIdentifier}.AgentLiveActivityExtension`,
              },
            ],
          },
        },
      },
    },
  };
}

module.exports = ({ config } = {}) => {
  const {
    appVariant,
    isFdroidBuild,
    isWatchdogBuild,
    isProfileBuild,
    isAndroidNightly,
    nightlyCommit,
    appConfigVersion,
    iosBundleIdentifier,
    iosBuildNumber,
  } = resolveBuildContext(config);

  const buildProfile = resolveBuildProfile(isFdroidBuild);
  const variant = resolveVariant(appVariant, isAndroidNightly);

  return {
    name: variant.name,
    slug: "clawmuse",
    version: appConfigVersion.version,
    orientation: "default",
    icon: "./assets/images/icon.png",
    scheme: ["paseo", "clawmuse"],
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    // Localized InfoPlist.strings so permission prompts follow the system
    // language instead of falling back to the English Info.plist strings.
    locales: {
      en: "./locales/en.json",
      ar: "./locales/ar.json",
      es: "./locales/es.json",
      fr: "./locales/fr.json",
      ja: "./locales/ja.json",
      ko: "./locales/ko.json",
      "pt-BR": "./locales/pt-BR.json",
      ru: "./locales/ru.json",
      "zh-Hans": "./locales/zh-Hans.json",
      "zh-Hant": "./locales/zh-Hant.json",
    },
    // Fingerprint, not appVersion: an update may only land on a binary whose
    // native side is identical, so a JS bundle can never reach a build that
    // lacks a native module it calls.
    runtimeVersion: { policy: "fingerprint" },
    updates: resolveUpdatesConfig({
      easProjectId: process.env.EAS_PROJECT_ID,
      isFdroidBuild,
      appVariant,
      channelOverride: process.env.CLAWMUSE_UPDATE_CHANNEL,
    }),
    ios: buildIosConfig({
      iosBundleIdentifier,
      iosBuildNumber,
      googleServiceInfoPlist: variant.googleServiceInfoPlist,
    }),
    android: buildAndroidConfig({
      buildProfile,
      variant,
      androidVersionCode: appConfigVersion.native?.androidVersionCode,
    }),
    web: {
      output: "single",
      favicon: "./assets/images/favicon.png",
    },
    autolinking: {
      searchPaths: ["../../node_modules", "./node_modules"],
    },
    plugins: [
      "./modules/paseo-hardware-keyboard/app.plugin",
      "expo-secure-store",
      "expo-router",
      withPasteInput,
      withAndroidScroll,
      withAndroidDisplayMetrics,
      withIosDeploymentFloor,
      withAndroidSavedState,
      withAndroidDisableViewPreallocation,
      withAndroidIgnoreBoldText,
      [withAndroidAsyncStorageSize, 64],
      ...buildProfile.cameraPlugins,
      withAndroidOptionalCamera,
      [
        "expo-splash-screen",
        {
          image: "./assets/images/splash-icon.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: appIcon.background,
          dark: {
            backgroundColor: appIcon.background,
          },
        },
      ],
      withAndroidSplashWindowBackground,
      withAndroidTransparentNavigationBar,
      ...buildProfile.notificationPlugins,
      ["expo-audio", { enableBackgroundPlayback: false, enableBackgroundRecording: false }],
      [
        "expo-gradle-jvmargs",
        {
          xmx: "4096m",
          maxMetaspace: "1024m",
        },
      ],
      [
        "expo-build-properties",
        {
          ios: { enableSceneSupport: true },
          android: {
            minSdkVersion: 29,
            targetSdkVersion: 36,
            kotlinVersion: "2.1.20",
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
            // Allow HTTP connections for local network hosts in release builds
            usesCleartextTraffic: true,
          },
        },
      ],
      withClawMuseAgentLiveActivity,
      ...buildProfile.fdroidPlugins,
      ...(isProfileBuild || isWatchdogBuild ? [withAndroidProfileable] : []),
    ],
    experiments: {
      typedRoutes: true,
      reactCompiler: true,
      autolinkingModuleResolution: true,
    },
    extra: buildExtraConfig({
      isFdroidBuild,
      isProfileBuild,
      isWatchdogBuild,
      appConfigVersion,
      nightlyCommit,
      iosBundleIdentifier,
    }),
    ...(process.env.EXPO_OWNER ? { owner: process.env.EXPO_OWNER } : {}),
  };
};
