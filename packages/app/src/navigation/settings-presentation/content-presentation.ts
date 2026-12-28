export interface SettingsBeforeRemoveEvent {
  data: { action: { type: string } };
  preventDefault: () => void;
}

export interface SettingsBeforeRemoveNavigation {
  addListener: (
    event: "beforeRemove",
    listener: (event: SettingsBeforeRemoveEvent) => void,
  ) => () => void;
}

export function attachSettingsRootBackGuard(input: {
  isWebPlatform: boolean;
  isRoot: boolean;
  isCompact: boolean;
  canOpenSidebar: boolean;
  navigation: SettingsBeforeRemoveNavigation;
  isSidebarOpen: () => boolean;
  onOpenSidebar: () => void;
}): () => void {
  if (input.isWebPlatform || !input.isRoot || !input.isCompact || !input.canOpenSidebar) {
    return () => {};
  }
  return input.navigation.addListener("beforeRemove", (event) => {
    const actionType = event.data.action.type;
    if (actionType !== "GO_BACK" && actionType !== "POP") {
      return;
    }
    if (input.isSidebarOpen()) {
      return;
    }
    event.preventDefault();
    input.onOpenSidebar();
  });
}

export function presentSettingsWebContent(input: {
  isWebPlatform: boolean;
  focused: boolean;
  onPresent: () => void;
}): void {
  if (input.isWebPlatform && input.focused) input.onPresent();
}
