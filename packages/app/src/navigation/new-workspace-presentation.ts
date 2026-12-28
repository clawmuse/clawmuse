import { useCallback, useLayoutEffect } from "react";
import { useNavigation, type ParamListBase } from "expo-router/react-navigation";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { isWeb } from "@/constants/platform";
import { usePanelStore } from "@/stores/panel-store";
import { useGetCurrentRouteLocation, type RouteLocation } from "./route-location";
import { attachNativeScreenTransitions } from "./native-screen-presentation";

// A close starts moving the drawer immediately. Keep the old conversation behind it
// until the navigator presents /new. Navigating within /new may emit no transition.
let openingRevision: number | null = null;

export function prepareNewWorkspace(location: Pick<RouteLocation, "isNewWorkspaceRoute">) {
  const panels = usePanelStore.getState();
  if (panels.mobilePanel.target === "agent-list" && !location.isNewWorkspaceRoute) {
    openingRevision = panels.mobilePanel.revision;
    return;
  }
  openingRevision = null;
  panels.showMobileAgent();
}

export function presentNewWorkspace() {
  const revision = openingRevision;
  openingRevision = null;
  const panels = usePanelStore.getState();
  if (revision === panels.mobilePanel.revision && panels.mobilePanel.target === "agent-list") {
    panels.showMobileAgent();
  }
}

export function usePrepareNewWorkspace() {
  const getLocation = useGetCurrentRouteLocation();
  return useCallback(() => prepareNewWorkspace(getLocation()), [getLocation]);
}

export function useNewWorkspacePresentation(focused: boolean) {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  useLayoutEffect(() => {
    if (isWeb) {
      if (focused) presentNewWorkspace();
      return;
    }
    return attachNativeScreenTransitions({
      isWebPlatform: isWeb,
      navigation,
      onPresent: presentNewWorkspace,
    });
  }, [focused, navigation]);
}
