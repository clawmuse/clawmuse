import { useEffect, useMemo } from "react";
import { View } from "react-native";
import { brandSymbolSvg } from "@/components/icons/brand-symbol.generated";
import {
  DESKTOP_SPLASH_LOGO_SIZE,
  DESKTOP_SPLASH_SHIMMER_WAVE_WIDTH,
  SPLASH_SHIMMER_DURATION_MS,
  SPLASH_SHIMMER_PEAK_WIDTH,
  type StartupSplashLogoProps,
  buildWebSplashShimmerGradient,
} from "./shimmer";

const WEB_SPLASH_SHIMMER_KEYFRAME_ID = "paseo-splash-shimmer-keyframes";
const WEB_SPLASH_SHIMMER_ANIMATION_NAME = "paseo-splash-shimmer";

const WEB_SPLASH_SHIMMER_KEYFRAME_CSS = `
  @keyframes ${WEB_SPLASH_SHIMMER_ANIMATION_NAME} {
    0% {
      background-position: -${DESKTOP_SPLASH_LOGO_SIZE + SPLASH_SHIMMER_PEAK_WIDTH}px 0;
    }
    100% {
      background-position: ${DESKTOP_SPLASH_LOGO_SIZE + SPLASH_SHIMMER_PEAK_WIDTH}px 0;
    }
  }
`;

let webSplashShimmerRegistered = false;

function ensureWebSplashShimmerKeyframes(): void {
  if (webSplashShimmerRegistered || typeof document === "undefined") {
    return;
  }
  const existing = document.getElementById(WEB_SPLASH_SHIMMER_KEYFRAME_ID);
  if (existing) {
    webSplashShimmerRegistered = true;
    return;
  }
  const styleElement = document.createElement("style");
  styleElement.id = WEB_SPLASH_SHIMMER_KEYFRAME_ID;
  styleElement.textContent = WEB_SPLASH_SHIMMER_KEYFRAME_CSS;
  document.head.appendChild(styleElement);
  webSplashShimmerRegistered = true;
}

export function StartupSplashLogo({ color }: StartupSplashLogoProps) {
  useEffect(() => {
    ensureWebSplashShimmerKeyframes();
  }, []);

  const shimmerStyle = useMemo(
    () => ({
      width: DESKTOP_SPLASH_LOGO_SIZE,
      height: DESKTOP_SPLASH_LOGO_SIZE,
      WebkitMaskImage: `url("data:image/svg+xml,${encodeURIComponent(brandSymbolSvg)}")`,
      WebkitMaskSize: "contain",
      WebkitMaskRepeat: "no-repeat",
      WebkitMaskPosition: "center",
      background: buildWebSplashShimmerGradient(color),
      backgroundSize: `${DESKTOP_SPLASH_SHIMMER_WAVE_WIDTH}px ${DESKTOP_SPLASH_LOGO_SIZE}px`,
      animationName: WEB_SPLASH_SHIMMER_ANIMATION_NAME,
      animationDuration: `${SPLASH_SHIMMER_DURATION_MS}ms`,
      animationTimingFunction: "linear",
      animationIterationCount: "infinite",
    }),
    [color],
  );

  return <View testID="startup-splash-logo" style={shimmerStyle as never} />;
}
