import { requireNativeViewManager } from "expo-modules-core";
import { useState } from "react";
import { Platform, type ViewProps, type ViewStyle } from "react-native";
import { useAnimatedReaction } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { selectPresentedMobilePanel, usePanelStore } from "@/stores/panel-store";
import { MOBILE_PANEL_OPEN_EDGE_WIDTH } from "./gesture-intent";
import { useMobilePanelsRuntime } from "./provider";

const hasExclusionView =
  Platform.OS === "android" &&
  Platform.Version >= 29 &&
  globalThis.expo?.getViewConfig("PaseoWindowLayout", "GestureExclusionView");
const ExclusionView = hasExclusionView
  ? requireNativeViewManager<ViewProps>("PaseoWindowLayout", "GestureExclusionView")
  : null;

// Android limits exclusions to 200dp vertically. Center the strip within thumb reach.
const HEIGHT = 200;
const edgeStyle: ViewStyle = {
  position: "absolute",
  left: 0,
  top: "50%",
  marginTop: -HEIGHT / 2,
  width: MOBILE_PANEL_OPEN_EDGE_WIDTH,
  height: HEIGHT,
};

export function SidebarGestureExclusion() {
  const { openGesturesBlocked } = useMobilePanelsRuntime();
  const [blocked, setBlocked] = useState(false);
  const inWorkspace = usePanelStore((state) => selectPresentedMobilePanel(state) === "agent");
  useAnimatedReaction(
    () => openGesturesBlocked.value,
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setBlocked, next);
    },
  );
  if (!ExclusionView || !inWorkspace || blocked) return null;
  return <ExclusionView pointerEvents="none" importantForAccessibility="no" style={edgeStyle} />;
}
