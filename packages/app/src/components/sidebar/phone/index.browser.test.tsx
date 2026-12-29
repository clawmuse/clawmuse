import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { SheetHostScope } from "@/components/ui/isolated-bottom-sheet-modal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { router } from "expo-router";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Dimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { useAssistantPanel } from "@/voice/assistant-panel-store";
import { ClawMuseAccountProvider } from "@/clawmuse/account-provider";
import { buildGoalsRoute } from "@/utils/host-routes";
import { LeftSidebar } from "@/components/left-sidebar";
import { AddHostProvider } from "@/hosts/add-host";
import { SidebarCalloutProvider } from "@/contexts/sidebar-callout-context";
import {
  SidebarModelProvider as HomeModelProvider,
  useSidebarModel as useHomeModel,
} from "@/components/sidebar/sidebar-model";
import { SidebarModelProvider } from "@/components/sidebar/workspaces";
import { CoreActionsProvider } from "@/core-actions";
import { ToastProvider } from "@/contexts/toast-context";
import { APP_SETTINGS_KEY, DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";
import { getTopOverlayLayer, hasActiveOverlay } from "@/keyboard";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { pluginExecutionApprovals } from "@/plugins/execution-approval";
import { pluginRegistry } from "@/plugins/registry";
import { defaultSidebarViewSelectionStore } from "@/plugins/sidebar-view/selection";
import { getHostRuntimeStore, type HostRuntimeSnapshot } from "@/runtime/host-runtime";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  createPointerCapabilitiesSource,
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import type { HostProfile } from "@/types/host-connection";
import { ShellLayoutProvider } from "@/shell-layout/provider";
import { RegionSlot } from "@/shell-layout/region-slot";
import { useShellLayout } from "@/shell-layout/provider";
import type { ShellIntent, ViewportSnapshot } from "@/shell-layout/types";
import { CompactViewportContext, ViewportContext } from "@/shell-layout/viewport-context";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { VerticalBarSlotHost, type WindowLayout } from "@/window-layout";
import { WindowLayoutContext } from "@/window-layout/context";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import { WindowChromeProvider } from "@/utils/desktop-window";

class FakeMediaQueryList {
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly media: string,
    public matches: boolean,
  ) {}

  addEventListener(_type: "change", listener: () => void) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "change", listener: () => void) {
    this.listeners.delete(listener);
  }

  setMatches(matches: boolean) {
    this.matches = matches;
    for (const listener of this.listeners) listener();
  }
}

function createControllablePointerSource() {
  const fine = new FakeMediaQueryList("(hover: hover) and (pointer: fine)", true);
  const anyCoarse = new FakeMediaQueryList("(any-pointer: coarse)", false);
  const primaryCoarse = new FakeMediaQueryList("(pointer: coarse)", false);
  const queries = [fine, anyCoarse, primaryCoarse];
  const source = createPointerCapabilitiesSource(
    (query) => queries.find((entry) => entry.media === query) as unknown as MediaQueryList,
  );
  return {
    source,
    setPointerMode(mode: "pointer" | "touch") {
      const isTouch = mode === "touch";
      fine.setMatches(!isTouch);
      anyCoarse.setMatches(isTouch);
      primaryCoarse.setMatches(isTouch);
    },
  };
}

let pointerControl = createControllablePointerSource();

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  pointerControl = createControllablePointerSource();
});

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const FILL = { flex: 1, width: 390, height: 844 } as const;

const COMPACT_INTENT: ShellIntent = {
  chromeEnabled: true,
  focusMode: false,
  leadingWantedDocked: false,
  trailingWantedOpen: false,
  activeOverlay: "leading",
  leadingPreferredWidth: 320,
  trailingPreferredWidth: 320,
  trailingMinWidth: 240,
  centerMinWidth: 360,
  hasTopLeftWindowControls: false,
  floatingHeaderEligible: false,
};

const HIDDEN_CHROME_INTENT: ShellIntent = {
  ...COMPACT_INTENT,
  chromeEnabled: false,
};

vi.mock("@gorhom/bottom-sheet", async () => {
  const { createGorhomSheetPassthrough } =
    await import("@/components/ui/isolated-bottom-sheet-modal/testing/gorhom-passthrough");
  return createGorhomSheetPassthrough(844);
});

function HarnessShell({ children }: { children: ReactNode }) {
  const layout = useShellLayout();
  return (
    <View style={FILL}>
      <RegionSlot geometry={layout.leading} testID="leading-region-slot">
        <SidebarModelProvider active keyboardNavigationActive={false}>
          {children}
        </SidebarModelProvider>
      </RegionSlot>
    </View>
  );
}

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

const PLUGIN_HOST_ID = "phone-top-line-plugin-host";
const PLUGIN_ID = "phone-top-line-plugin";

afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  await defaultSidebarViewSelectionStore.setSelection("default");
  pluginRegistry.removeHost(PLUGIN_HOST_ID);
  pluginRegistry.removeHost(USAGE_HOST_ID);
  const store = getHostRuntimeStore() as unknown as TestHostRuntimeStore;
  store.hostRegistryLoaded = false;
  store.setHostsAndSync([]);
  act(() => {
    useSessionStore.setState({ sessions: {} });
    useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });
  });
  await AsyncStorage.clear();
});

const USAGE_HOST_ID = "phone-usage-host";

interface TestHostRuntimeController {
  stop: () => Promise<void>;
  updateSnapshot: (
    patch: Partial<Omit<HostRuntimeSnapshot, "serverId" | "clientGeneration">>,
  ) => void;
}

interface TestHostRuntimeStore {
  hostRegistryLoaded: boolean;
  setHostsAndSync: (hosts: HostProfile[]) => void;
  markHostRegistryLoaded: () => void;
  controllers: Map<string, TestHostRuntimeController>;
}

function phoneHost(serverId: string): HostProfile {
  return {
    serverId,
    label: serverId,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  };
}

async function installFakeOnlineHost(serverId: string, client: DaemonClient): Promise<void> {
  const store = getHostRuntimeStore() as unknown as TestHostRuntimeStore;
  // Clear any prior host so reinstalling in the same test starts fresh, then stop the
  // new controller's probe loop before poking `updateSnapshot` with `connections: []`.
  store.setHostsAndSync([]);
  store.setHostsAndSync([phoneHost(serverId)]);
  store.markHostRegistryLoaded();
  const controller = store.controllers.get(serverId);
  if (!controller) throw new Error(`Missing controller for ${serverId}`);
  await controller.stop();
  controller.updateSnapshot({ client, connectionStatus: "online" });
}

async function installUsageHost() {
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1",
    clientId: "phone-usage-test",
    reconnect: { enabled: false },
  });
  Object.assign(client, {
    observeEvents: () => ({
      ready: Promise.resolve({ subscriptionId: "events" }),
      subscribe: () => () => undefined,
      release: async () => undefined,
    }),
    listUsageReports: async () => ({ reports: [] }),
    getDaemonConfig: async () => ({ config: { usage: { enabled: true } } }),
  });
  await installFakeOnlineHost(USAGE_HOST_ID, client);
  useSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [USAGE_HOST_ID]: {
        ...state.sessions[USAGE_HOST_ID],
        hasHydratedWorkspaces: true,
        serverInfo: {
          serverId: USAGE_HOST_ID,
          hostname: USAGE_HOST_ID,
          version: "0.21.1",
          features: { usageSources: true, usageSetting: false },
        },
      } as never,
    },
  }));

  pluginExecutionApprovals.setDecision(USAGE_HOST_ID, "usage-test-plugin", "approved");
  pluginRegistry.installCatalog(
    USAGE_HOST_ID,
    [
      {
        id: "usage-test-plugin",
        requirements: { paseo: ">=0.8.0" },
        clientBundle: `(function(require) {
            const React = require("react");
            const { SidebarRow } = require("@getpaseo/plugin/client/ui");
            return { default: function(client) {
              client.addSidebarHeaderItem({
                id: "status",
                title: "Status",
                Component: function StatusItem() {
                  return React.createElement(SidebarRow, { icon: "Blocks", onPress: function() {} });
                },
              });
              return function() {};
            }};
          })`,
      },
    ],
    { client, audio: { play: async () => 0 } },
  );
  pluginRegistry.setCatalogStatus(USAGE_HOST_ID, "ready");
}

async function installPluginSidebarView() {
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1",
    clientId: "phone-top-line-plugin-test",
    reconnect: { enabled: false },
  });
  Object.assign(client, {
    observeEvents: () => ({
      ready: Promise.resolve({ subscriptionId: "events" }),
      subscribe: () => () => undefined,
      release: async () => undefined,
    }),
  });
  await installFakeOnlineHost(PLUGIN_HOST_ID, client);
  useSessionStore.getState().initializeSession(PLUGIN_HOST_ID, client, 1);
  useSessionStore.getState().setHasHydratedWorkspaces(PLUGIN_HOST_ID, true);
  pluginExecutionApprovals.setDecision(PLUGIN_HOST_ID, PLUGIN_ID, "approved");
  pluginRegistry.installCatalog(
    PLUGIN_HOST_ID,
    [
      {
        id: PLUGIN_ID,
        requirements: { paseo: ">=0.8.0" },
        clientBundle: `(function(require) {
          const React = require("react");
          const { Pressable, ScrollView, Text, View } = require("react-native");
          return { default: function(client) {
            client.addSidebarView({
              id: "custom",
              title: "Custom View",
              Component: function CustomView() {
                return React.createElement(Text, { testID: "phone-custom-plugin-view" }, "Plugin view");
              },
            });
            client.addSidebarView({
              id: "scrolling-list",
              title: "Scrolling List",
              Component: function ScrollingListView() {
                const [tapped, setTapped] = React.useState(0);
                const rows = Array.from({ length: 24 }, (_, idx) => {
                  const isLast = idx === 23;
                  return React.createElement(
                    Pressable,
                    {
                      key: idx,
                      testID: isLast ? "plugin-scroll-last-row" : "plugin-scroll-row-" + idx,
                      onPress: isLast ? function() { setTapped(function(n) { return n + 1; }); } : undefined,
                      style: { height: 44, justifyContent: "center", paddingHorizontal: 16 },
                    },
                    React.createElement(Text, null, isLast ? "Last row (" + tapped + ")" : "Row " + idx),
                  );
                });
                return React.createElement(
                  ScrollView,
                  { testID: "plugin-scroll-view" },
                  rows,
                );
              },
            });
            client.addSidebarView({
              id: "pinned-bar",
              title: "Pinned Bar",
              Component: function PinnedBarView() {
                const [archived, setArchived] = React.useState(0);
                const rows = Array.from({ length: 18 }, (_, idx) =>
                  React.createElement(
                    View,
                    { key: idx, style: { height: 44, justifyContent: "center", paddingHorizontal: 16 } },
                    React.createElement(Text, null, "Item " + idx),
                  ),
                );
                return React.createElement(
                  View,
                  { style: { flex: 1, minHeight: 0 } },
                  React.createElement(ScrollView, { style: { flex: 1 } }, rows),
                  React.createElement(
                    View,
                    {
                      testID: "plugin-pinned-bar",
                      style: {
                        height: 52,
                        paddingHorizontal: 16,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                      },
                    },
                    React.createElement(Text, null, "Selected: 2"),
                    React.createElement(
                      Pressable,
                      {
                        testID: "plugin-pinned-cta",
                        onPress: function() { setArchived(function(n) { return n + 1; }); },
                        style: { paddingHorizontal: 12, paddingVertical: 8 },
                      },
                      React.createElement(Text, null, "Archive (" + archived + ")"),
                    ),
                  ),
                );
              },
            });
            return function() {};
          }};
        })`,
      },
    ],
    { client, audio: { play: async () => 0 } },
  );
  pluginRegistry.setCatalogStatus(PLUGIN_HOST_ID, "ready");
}

function AppProviders({
  queryClient,
  pointerSource,
  children,
}: {
  queryClient: QueryClient;
  pointerSource: PointerCapabilitiesSource;
  children: ReactNode;
}) {
  return (
    <PointerCapabilitiesProvider value={pointerSource}>
      <GestureHandlerRootView style={FILL}>
        <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
          <QueryClientProvider client={queryClient}>
            <I18nextProvider i18n={i18n}>
              <CoreActionsProvider>
                <ToastProvider>{children}</ToastProvider>
              </CoreActionsProvider>
            </I18nextProvider>
          </QueryClientProvider>
        </SafeAreaInsetsContext.Provider>
      </GestureHandlerRootView>
    </PointerCapabilitiesProvider>
  );
}

function LayoutProviders({ children }: { children: ReactNode }) {
  return (
    <AddHostProvider>
      <SidebarCalloutProvider>
        <PortalProvider>
          <ViewportProvider>
            <WindowChromeProvider>
              <ShellLayoutProvider intent={COMPACT_INTENT}>{children}</ShellLayoutProvider>
            </WindowChromeProvider>
          </ViewportProvider>
        </PortalProvider>
      </SidebarCalloutProvider>
    </AddHostProvider>
  );
}

async function mountCompactSidebar(withAccount = false): Promise<HTMLDivElement> {
  const store = getHostRuntimeStore() as unknown as { markHostRegistryLoaded: () => void };
  store.markHostRegistryLoaded();
  await page.viewport(390, 844);
  await expect.poll(() => Dimensions.get("window").width).toBe(390);
  await expect.poll(() => Dimensions.get("window").height).toBe(844);
  usePanelStore.getState().showMobileAgentList();
  useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Account = withAccount ? ClawMuseAccountProvider : React.Fragment;
  const container = document.createElement("div");
  container.style.cssText = "width:390px;height:844px;position:relative";
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <AppProviders queryClient={queryClient} pointerSource={pointerControl.source}>
        <LayoutProviders>
          <Account>
            <MobilePanelsProvider>
              <HarnessShell>
                <LeftSidebar active />
              </HarnessShell>
            </MobilePanelsProvider>
          </Account>
        </LayoutProviders>
      </AppProviders>,
    );
  });
  mounted.push({ root, container });
  await expect
    .poll(
      () =>
        container.querySelector('[data-testid="sidebar-phone-logo"]') !== null &&
        container.querySelector('[data-testid="sidebar-project-workspace-list-scroll"]') !== null,
    )
    .toBe(true);
  return container;
}

describe("Phone sidebar top line", () => {
  it("keeps the drawer open without navigating when the logo is pressed at the top", async () => {
    await mountCompactSidebar();
    const navigate = vi.spyOn(router, "navigate");
    try {
      await page.getByTestId("sidebar-phone-logo").click();
      expect(navigate).not.toHaveBeenCalled();
      expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
    } finally {
      navigate.mockRestore();
    }
  });

  it("renders the top-right inline capsule, keeps pointer close accessible, and removes close on touch", async () => {
    const container = await mountCompactSidebar();

    const logoSlot = container.querySelector<HTMLElement>('[data-testid="sidebar-phone-logo"]')!;
    const topCapsule = container.querySelector<HTMLElement>(
      '[data-testid="sidebar-phone-top-capsule"]',
    )!;
    const filterButton = container.querySelector<HTMLElement>(
      '[data-testid="sidebar-display-preferences-menu"]',
    )!;
    const hostsButton = container.querySelector<HTMLElement>(
      '[data-testid="sidebar-hosts-trigger"]',
    )!;
    expect(logoSlot).not.toBeNull();
    expect(topCapsule).not.toBeNull();
    const top = container.getBoundingClientRect().top;
    expect(topCapsule.getBoundingClientRect().top).toBe(top);
    const logo = logoSlot.getBoundingClientRect();
    expect(logo.top + logo.height / 2).toBe(top + 24);
    expect(filterButton).not.toBeNull();
    expect(hostsButton).not.toBeNull();
    expect(topCapsule.contains(filterButton)).toBe(true);
    expect(topCapsule.contains(hostsButton)).toBe(true);
    expect(container.querySelector('[data-testid="sidebar-workspaces-section-header"]')).toBeNull();
    expect(
      container.querySelectorAll('[data-testid="sidebar-display-preferences-menu"]').length,
    ).toBe(1);

    // 1. Pointer mode at compact width (narrow desktop window) keeps × inside the top capsule [Voice | Filter | Hosts | ×].
    const pointerClose = container.querySelector<HTMLElement>('[data-testid="sidebar-close"]');
    expect(pointerClose).not.toBeNull();
    expect(topCapsule.contains(pointerClose)).toBe(true);

    // 2. Switching to touch mode removes the close button completely while keeping Filter and Hosts.
    act(() => {
      pointerControl.setPointerMode("touch");
    });

    await expect.poll(() => container.querySelector('[data-testid="sidebar-close"]')).toBeNull();
    expect(topCapsule.contains(filterButton)).toBe(true);
    expect(topCapsule.contains(hostsButton)).toBe(true);
  });

  it("omits ListFilter from the top capsule when a plugin replaces the sidebar view, collapsing to [Voice | Server] on touch and [Voice | Server | ×] on narrow pointer", async () => {
    await act(async () => {
      await installPluginSidebarView();
    });
    const container = await mountCompactSidebar();

    // Default sidebar view renders [ListFilter | Server | ×] in pointer mode.
    expect(
      container.querySelector('[data-testid="sidebar-display-preferences-menu"]'),
    ).not.toBeNull();

    // Switch to the plugin sidebar view: ListFilter disappears, leaving [Server | ×] on narrow pointer.
    await act(async () => {
      await defaultSidebarViewSelectionStore.setSelection(`${PLUGIN_ID}/custom`);
    });
    await expect
      .poll(() => container.querySelector('[data-testid="phone-custom-plugin-view"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-display-preferences-menu"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-hosts-trigger"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-close"]')).not.toBeNull();

    // Switch to touch: × disappears too, collapsing cleanly to [Server].
    act(() => {
      pointerControl.setPointerMode("touch");
    });
    await expect.poll(() => container.querySelector('[data-testid="sidebar-close"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-display-preferences-menu"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-hosts-trigger"]')).not.toBeNull();

    // Restoring default sidebar view brings ListFilter back.
    await act(async () => {
      await defaultSidebarViewSelectionStore.setSelection("default");
    });
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-display-preferences-menu"]'))
      .not.toBeNull();
  });
});

const DESKTOP_FILL = { flex: 1, width: 1280, height: 800 } as const;

const DESKTOP_INTENT: ShellIntent = {
  chromeEnabled: true,
  focusMode: false,
  leadingWantedDocked: true,
  trailingWantedOpen: false,
  activeOverlay: "none",
  leadingPreferredWidth: 320,
  trailingPreferredWidth: 320,
  trailingMinWidth: 240,
  centerMinWidth: 360,
  hasTopLeftWindowControls: false,
  floatingHeaderEligible: false,
};

function DesktopShellProviders({ children }: { children: ReactNode }) {
  return (
    <AddHostProvider>
      <SidebarCalloutProvider>
        <PortalProvider>
          <ViewportProvider>
            <WindowChromeProvider>
              <ShellLayoutProvider intent={DESKTOP_INTENT}>
                <MobilePanelsProvider>{children}</MobilePanelsProvider>
              </ShellLayoutProvider>
            </WindowChromeProvider>
          </ViewportProvider>
        </PortalProvider>
      </SidebarCalloutProvider>
    </AddHostProvider>
  );
}

async function mountDesktopSidebar(): Promise<HTMLDivElement> {
  const store = getHostRuntimeStore() as unknown as { markHostRegistryLoaded: () => void };
  store.markHostRegistryLoaded();
  await page.viewport(1280, 800);
  await expect.poll(() => Dimensions.get("window").width).toBe(1280);
  await expect.poll(() => Dimensions.get("window").height).toBe(800);
  useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  container.style.cssText = "width:1280px;height:800px;position:relative";
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <AppProviders queryClient={queryClient} pointerSource={pointerControl.source}>
        <DesktopShellProviders>
          <View style={DESKTOP_FILL}>
            <SidebarModelProvider active keyboardNavigationActive={false}>
              <LeftSidebar active />
            </SidebarModelProvider>
          </View>
        </DesktopShellProviders>
      </AppProviders>,
    );
  });
  mounted.push({ root, container });
  await expect
    .poll(
      () =>
        container.querySelector('[data-testid="sidebar-project-workspace-list-scroll"]') !== null,
    )
    .toBe(true);
  return container;
}

describe("Phone sidebar plugin view bottom inset", () => {
  it("constrains scrolling plugin lists above floating controls and keeps the last row tappable", async () => {
    pointerControl.setPointerMode("touch");
    await act(async () => {
      await installPluginSidebarView();
    });
    const container = await mountCompactSidebar();

    await act(async () => {
      await defaultSidebarViewSelectionStore.setSelection(`${PLUGIN_ID}/scrolling-list`);
    });
    await expect
      .poll(() => container.querySelector('[data-testid="plugin-scroll-last-row"]'))
      .not.toBeNull();

    const scrollView = container.querySelector<HTMLElement>('[data-testid="plugin-scroll-view"]')!;
    await act(async () => {
      scrollView.scrollTop = scrollView.scrollHeight;
    });

    const lastRow = page.getByTestId("plugin-scroll-last-row");
    await lastRow.click();
    await expect.element(lastRow).toHaveTextContent("Last row (1)");
  });

  it("keeps bottom-pinned plugin bars tappable above floating controls and restores stock Workspaces view", async () => {
    pointerControl.setPointerMode("touch");
    await act(async () => {
      await installPluginSidebarView();
    });
    const container = await mountCompactSidebar();

    expect(container.querySelector('[data-testid="sidebar-floating-bar"]')).not.toBeNull();

    // Switch to plugin view with a bottom-pinned bar.
    await act(async () => {
      await defaultSidebarViewSelectionStore.setSelection(`${PLUGIN_ID}/pinned-bar`);
    });
    await expect
      .poll(() => container.querySelector('[data-testid="plugin-pinned-bar"]'))
      .not.toBeNull();

    const pinnedCta = page.getByTestId("plugin-pinned-cta");
    await pinnedCta.click();
    await expect.element(pinnedCta).toHaveTextContent("Archive (1)");

    // Restoring default Workspaces unmounts the plugin pinned bar.
    await act(async () => {
      await defaultSidebarViewSelectionStore.setSelection("default");
    });
    await expect
      .poll(() => container.querySelector('[data-testid="plugin-pinned-bar"]'))
      .toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-bar"]')).not.toBeNull();
  });

  it("leaves desktop plugin sidebar views without floating controls", async () => {
    await act(async () => {
      await installPluginSidebarView();
    });
    const container = await mountDesktopSidebar();
    await act(async () => {
      await defaultSidebarViewSelectionStore.setSelection(`${PLUGIN_ID}/pinned-bar`);
    });
    await expect
      .poll(() => container.querySelector('[data-testid="plugin-sidebar-view"]'))
      .not.toBeNull();

    expect(container.querySelector('[data-testid="sidebar-floating-controls"]')).toBeNull();
  });
});

describe("Phone sidebar shortcuts", () => {
  it("opens the voice assistant from the left end of the top capsule", async () => {
    pointerControl.setPointerMode("touch");
    const container = await mountCompactSidebar();
    const capsule = container.querySelector('[data-testid="sidebar-phone-top-capsule"]')!;
    const voice = capsule.querySelector<HTMLElement>('[data-testid="sidebar-voice-assistant"]')!;
    const filter = capsule.querySelector<HTMLElement>(
      '[data-testid="sidebar-display-preferences-menu"]',
    )!;
    expect(voice.getBoundingClientRect().right).toBeLessThanOrEqual(
      filter.getBoundingClientRect().left,
    );
    try {
      await page.getByTestId("sidebar-voice-assistant").click();
      expect(useAssistantPanel.getState().open).toBe(true);
      expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    } finally {
      act(() => useAssistantPanel.getState().setOpen(false));
    }
  });

  it("opens goals from More and closes the drawer", async () => {
    pointerControl.setPointerMode("touch");
    await mountCompactSidebar();
    const push = vi.spyOn(router, "push");
    try {
      await page.getByTestId("sidebar-more").click();
      await page.getByTestId("sidebar-goals").click();
      expect(push).toHaveBeenCalledWith(buildGoalsRoute());
      expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    } finally {
      push.mockRestore();
    }
  });

  it.each([
    ["sidebar-ai-archive", "ai-archive-sheet"],
    ["clawmuse-open-account", "clawmuse-account-dialog"],
  ])("keeps %s open after More closes", async (trigger, sheet) => {
    pointerControl.setPointerMode("touch");
    await mountCompactSidebar(true);
    const more = page.getByTestId("sidebar-more");
    await more.click();
    await expect.element(more).toHaveAttribute("aria-expanded", "true");
    await page.getByTestId(trigger).click();
    await expect.element(more).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByTestId(sheet)).toBeVisible();
  });

  it("opens Usage from the bottom bar without a summary row above Workspaces", async () => {
    pointerControl.setPointerMode("touch");
    await act(installUsageHost);
    const container = await mountCompactSidebar();
    const bar = container.querySelector('[data-testid="sidebar-floating-bar"]')!;
    expect(container.querySelectorAll('[data-testid="sidebar-usage"]')).toHaveLength(1);
    expect(bar.querySelector('[data-testid="sidebar-usage"]')?.getAttribute("aria-label")).toBe(
      "Usage",
    );
    expect(container.querySelector('[data-testid="sidebar-usage-skeleton"]')).toBeNull();
    expect(hasActiveOverlay()).toBe(false);
    await page.getByTestId("sidebar-usage").click();
    await expect.poll(() => hasActiveOverlay()).toBe(true);
    expect(getTopOverlayLayer()).toBeGreaterThanOrEqual(20);
  });

  it("opens the Plugins menu from the bottom bar without inline plugin rows", async () => {
    pointerControl.setPointerMode("touch");
    await act(installUsageHost);
    const container = await mountCompactSidebar();
    expect(container.querySelector('[data-testid="sidebar-plugins-header"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="plugin-sidebar-usage-test-plugin-status"]'),
    ).toBeNull();
    const plugins = page.getByTestId("sidebar-floating-bar").getByTestId("sidebar-plugins");
    await plugins.click();
    await expect.element(plugins).toHaveAttribute("aria-expanded", "true");
  });

  it("omits the Usage button cleanly when Usage in sidebar is disabled", async () => {
    pointerControl.setPointerMode("touch");
    await AsyncStorage.setItem(
      APP_SETTINGS_KEY,
      JSON.stringify({
        ...DEFAULT_CLIENT_SETTINGS,
        sidebarFooterItems: [{ key: "usage", visible: false }],
      }),
    );
    await act(installUsageHost);

    const container = await mountCompactSidebar();
    await expect.poll(() => container.querySelector('[data-testid="sidebar-usage"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="sidebar-project-workspace-list-scroll"]'),
    ).not.toBeNull();
  });
});

function makeColdWorkspace(overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    id: "ws-cold-1",
    projectId: "prj-cold",
    projectDisplayName: "Neutral Repo",
    projectRootPath: "/repo/neutral",
    workspaceDirectory: "/repo/neutral/ws-cold-1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "Neutral Workspace",
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    createdAt: null,
    lastUserMessageAt: null,
    ...overrides,
  };
}

describe("Cold-start compact sidebar loading states", () => {
  const COLD_HOST_ID = "phone-cold-host";

  function renderColdCompactSidebar(options: { initialActive: boolean }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    container.style.cssText = "width:390px;height:844px;position:relative";
    document.body.appendChild(container);
    const root = createRoot(container);
    let setActive!: (next: boolean) => void;

    function ColdHarness() {
      const [active, updateActive] = React.useState(options.initialActive);
      setActive = updateActive;
      const layout = useShellLayout();
      return (
        <View style={FILL}>
          <RegionSlot geometry={layout.leading} testID="leading-region-slot">
            <SidebarModelProvider active={active} keyboardNavigationActive={false}>
              <LeftSidebar active={active} />
            </SidebarModelProvider>
          </RegionSlot>
        </View>
      );
    }

    act(() => {
      root.render(
        <AppProviders queryClient={queryClient} pointerSource={pointerControl.source}>
          <LayoutProviders>
            <MobilePanelsProvider>
              <ColdHarness />
            </MobilePanelsProvider>
          </LayoutProviders>
        </AppProviders>,
      );
    });
    mounted.push({ root, container });
    return { container, setActive: (next: boolean) => act(() => setActive(next)) };
  }

  function seedCachedComputers() {
    const hosts = ["phone-a", "phone-b"];
    const store = getHostRuntimeStore() as unknown as TestHostRuntimeStore;
    store.setHostsAndSync(hosts.map(phoneHost));
    const sessions = useSessionStore.getState();
    for (const id of hosts) {
      sessions.initializeSession(id, null);
      seedSessionWorkspaces(
        id,
        new Map([["shared", makeColdWorkspace({ id: "shared", name: id })]]),
      );
      sessions.setHasWorkspaceDirectorySnapshot(id, true);
      sessions.markCachedDirectoryRestored(id);
    }
    return hosts;
  }

  it("keeps the covered Home list on its previous computer and catches up on drawer close", async () => {
    const [a, b] = seedCachedComputers();
    const container = document.createElement("div");
    const root = createRoot(container);
    mounted.push({ root, container });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function HomeRows() {
      const model = useHomeModel();
      return <span>{model.workspacePlacements.map((row) => row.serverId).join(",")}</span>;
    }
    const renderHome = (active: boolean) =>
      act(async () => {
        root.render(
          <AppProviders queryClient={queryClient} pointerSource={pointerControl.source}>
            <HomeModelProvider active={active}>
              <HomeRows />
            </HomeModelProvider>
          </AppProviders>,
        );
      });
    useSidebarViewStore.setState({ hostFilters: [a] });
    await renderHome(true);
    await expect.poll(() => container.textContent).toBe(a);
    await renderHome(false);
    await act(async () => {
      useSidebarViewStore.setState({ hostFilters: [b] });
    });
    expect(container.textContent).toBe(a);
    await renderHome(true);
    await expect.poll(() => container.textContent).toBe(b);
  });

  it("keeps the logo pinned and scrolls the workspace list back to the top on tap", async () => {
    pointerControl.setPointerMode("touch");
    const [host] = seedCachedComputers();
    const rows = Array.from({ length: 16 }, (_, index) => {
      const id = `project-${index}`;
      return makeColdWorkspace({
        id,
        name: `Workspace ${index}`,
        projectId: id,
        projectDisplayName: id,
        projectRootPath: `/repo/${id}`,
        workspaceDirectory: `/repo/${id}/workspace`,
      });
    });
    seedSessionWorkspaces(host, new Map(rows.map((row) => [row.id, row])));
    const container = await mountCompactSidebar();
    const get = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const list = get("sidebar-project-workspace-list-scroll");
    const logo = get("sidebar-phone-logo");
    const hosts = get("sidebar-host-strip");
    const projectStrip = get("sidebar-project-strip");
    const projects = get("sidebar-project-list");
    const logoRect = logo.getBoundingClientRect();
    const hostsRect = hosts.getBoundingClientRect();
    const projectStripRect = projectStrip.getBoundingClientRect();
    const projectsTop = projects.getBoundingClientRect().top;
    expect(logoRect.bottom).toBeLessThanOrEqual(hostsRect.top);
    expect(hostsRect.bottom).toBeLessThanOrEqual(projectStripRect.top);
    expect(projectStripRect.bottom).toBeLessThanOrEqual(list.getBoundingClientRect().top);

    list.scrollTop = 160;
    await expect.poll(() => projects.getBoundingClientRect().top).toBeLessThan(projectsTop);
    expect(logo.getBoundingClientRect().top).toBe(logoRect.top);
    expect(hosts.getBoundingClientRect().top).toBe(hostsRect.top);
    expect(projectStrip.getBoundingClientRect().top).toBe(projectStripRect.top);

    await page.getByTestId("sidebar-phone-logo").click();
    await expect.poll(() => list.scrollTop).toBe(0);
    expect(projects.getBoundingClientRect().top).toBe(projectsTop);
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
  });

  it("filters projects from the phone project strip below the host strip", async () => {
    pointerControl.setPointerMode("touch");
    const [hostA, hostB] = seedCachedComputers();
    seedSessionWorkspaces(
      hostA,
      new Map([
        [
          "ws-alpha",
          makeColdWorkspace({
            id: "ws-alpha",
            name: "Alpha task",
            projectId: "proj-alpha",
            projectDisplayName: "Alpha",
            projectRootPath: "/repo/alpha",
            workspaceDirectory: "/repo/alpha/work",
          }),
        ],
        [
          "ws-beta",
          makeColdWorkspace({
            id: "ws-beta",
            name: "Beta task",
            projectId: "proj-beta",
            projectDisplayName: "Beta",
            projectRootPath: "/repo/beta",
            workspaceDirectory: "/repo/beta/work",
          }),
        ],
      ]),
    );
    seedSessionWorkspaces(
      hostB,
      new Map([
        [
          "ws-gamma",
          makeColdWorkspace({
            id: "ws-gamma",
            name: "Gamma task",
            projectId: "proj-gamma",
            projectDisplayName: "Gamma",
            projectRootPath: "/repo/gamma",
            workspaceDirectory: "/repo/gamma/work",
          }),
        ],
      ]),
    );
    const container = await mountCompactSidebar();
    const row = (serverId: string, wsId: string) =>
      container.querySelector(`[data-testid="sidebar-workspace-row-${serverId}:${wsId}"]`);

    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-project-strip"]'))
      .not.toBeNull();
    expect(row(hostA, "ws-alpha")).not.toBeNull();
    expect(row(hostA, "ws-beta")).not.toBeNull();
    expect(row(hostB, "ws-gamma")).not.toBeNull();

    const betaChip = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid^="sidebar-project-strip-chip-"]'),
    ).find((el) => el.textContent?.includes("Beta"));
    expect(betaChip).toBeDefined();
    const betaTestId = betaChip!.getAttribute("data-testid")!;

    await page.getByTestId(betaTestId).click();
    await expect.poll(() => row(hostA, "ws-beta")).not.toBeNull();
    await expect.poll(() => row(hostA, "ws-alpha")).toBeNull();
    await expect.poll(() => row(hostB, "ws-gamma")).toBeNull();

    await page.getByTestId("sidebar-project-strip-all").click();
    await expect.poll(() => row(hostA, "ws-alpha")).not.toBeNull();
    await expect.poll(() => row(hostA, "ws-beta")).not.toBeNull();
    await expect.poll(() => row(hostB, "ws-gamma")).not.toBeNull();

    // Switching to a host with a single project hides the project strip.
    await page.getByTestId(`sidebar-host-strip-chip-${hostB}`).click();
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-project-strip"]'))
      .toBeNull();
  });

  it("switches directly between cached computers without waiting for a connection", async () => {
    pointerControl.setPointerMode("touch");
    const hosts = seedCachedComputers();
    const container = await mountCompactSidebar();
    const row = (id: string) =>
      container.querySelector(`[data-testid="sidebar-workspace-row-${id}:shared"]`);
    for (const id of ["phone-a", "phone-b", "phone-a"]) {
      await page.getByTestId(`sidebar-host-strip-chip-${id}`).click();
      await expect.poll(() => useSidebarViewStore.getState().hostFilters).toEqual([id]);
      await expect.poll(() => hosts.filter(row)).toEqual([id]);
    }
    await page.getByTestId("sidebar-host-strip-all").click();
    await expect.poll(() => hosts.filter(row)).toEqual(hosts);
  });

  it("never flashes Add project / Import session while cold-hidden startup loads hosts and restores cached pinned rows", async () => {
    pointerControl.setPointerMode("touch");
    await page.viewport(390, 844);
    await expect.poll(() => Dimensions.get("window").width).toBe(390);
    usePanelStore.getState().showMobileAgentList();
    useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });
    useSidebarCollapsedSectionsStore.setState({
      collapsedPinned: false,
    });

    const store = getHostRuntimeStore() as unknown as {
      setHostsAndSync: (hosts: HostProfile[]) => void;
      markHostRegistryLoaded: () => void;
      hostRegistryLoaded: boolean;
    };
    store.hostRegistryLoaded = false;
    store.setHostsAndSync([]);

    const { container, setActive } = renderColdCompactSidebar({ initialActive: false });

    // Before AsyncStorage resolves hosts: skeleton shows, NEVER the empty-project CTA.
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-agent-list-skeleton"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();

    // Host registry loads while SQLite cache read is still pending: still skeleton, never empty CTA.
    act(() => {
      store.setHostsAndSync([
        {
          serverId: COLD_HOST_ID,
          label: "Dev Box",
          appearance: defaultHostAppearance(),
          lifecycle: {},
          connections: [],
          preferredConnectionId: null,
          createdAt: "2026-12-10T00:00:00.000Z",
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
      ]);
      store.markHostRegistryLoaded();
      useSessionStore.getState().initializeSession(COLD_HOST_ID, null, 1);
    });
    expect(container.querySelector('[data-testid="sidebar-agent-list-skeleton"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();

    // Replica cache commits pinned + project rows while drawer is STILL closed (active=false).
    act(() => {
      seedSessionWorkspaces(
        COLD_HOST_ID,
        new Map([
          [
            "ws-pin",
            makeColdWorkspace({
              id: "ws-pin",
              name: "Pinned Alpha",
              pinnedAt: "2026-12-10T09:00:00.000Z",
            }),
          ],
          ["ws-2", makeColdWorkspace({ id: "ws-2", name: "Workspace Beta" })],
        ]),
      );
      useSessionStore.getState().setHasWorkspaceDirectorySnapshot(COLD_HOST_ID, true);
      useSessionStore.getState().markCachedDirectoryRestored(COLD_HOST_ID);
    });

    // Even before active becomes true (during first swipe!), real pinned rows are already mounted.
    await expect
      .poll(() =>
        container.querySelector(`[data-testid="sidebar-workspace-row-${COLD_HOST_ID}:ws-pin"]`),
      )
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-pinned-section"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-agent-list-skeleton"]')).toBeNull();

    // Opening/settling the drawer keeps rows stable with zero empty flash.
    setActive(true);
    expect(
      container.querySelector(`[data-testid="sidebar-workspace-row-${COLD_HOST_ID}:ws-pin"]`),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();
  });

  it("holds skeleton on a cold empty cache while delayed, then shows Add project / Import session once confirmed genuinely empty", async () => {
    pointerControl.setPointerMode("touch");
    await page.viewport(390, 844);
    await expect.poll(() => Dimensions.get("window").width).toBe(390);
    usePanelStore.getState().showMobileAgentList();
    useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });

    const store = getHostRuntimeStore() as unknown as {
      setHostsAndSync: (hosts: HostProfile[]) => void;
      markHostRegistryLoaded: () => void;
      hostRegistryLoaded: boolean;
    };
    store.hostRegistryLoaded = false;
    store.setHostsAndSync([]);

    const { container } = renderColdCompactSidebar({ initialActive: true });

    act(() => {
      store.setHostsAndSync([
        {
          serverId: COLD_HOST_ID,
          label: "Fresh Host",
          appearance: defaultHostAppearance(),
          lifecycle: {},
          connections: [
            {
              id: "conn-fresh",
              type: "directTcp",
              endpoint: "127.0.0.1:65432",
              useTls: false,
            },
          ],
          preferredConnectionId: "conn-fresh",
          createdAt: "2026-12-10T00:00:00.000Z",
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
      ]);
      store.markHostRegistryLoaded();
      useSessionStore.getState().initializeSession(COLD_HOST_ID, null, 1);
      // Cache miss: local read settled with no snapshot while connection is still pending.
      useSessionStore.getState().markCachedDirectoryRestored(COLD_HOST_ID);
    });

    // While live fetch is delayed: skeleton stays visible, never claims emptiness.
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-agent-list-skeleton"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();

    // Live fetch settles with genuinely zero projects/workspaces: empty state renders truthfully.
    act(() => {
      useSessionStore.getState().setHasHydratedWorkspaces(COLD_HOST_ID, true);
    });

    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-project-empty-state"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-agent-list-skeleton"]')).toBeNull();
  });

  it("holds skeleton across persisted hostFilters on cold start while keeping Hosts reachable, then renders rows once hydrated", async () => {
    pointerControl.setPointerMode("touch");
    await page.viewport(390, 844);
    await expect.poll(() => Dimensions.get("window").width).toBe(390);
    usePanelStore.getState().showMobileAgentList();
    useSidebarViewStore.setState({
      hostFilters: [COLD_HOST_ID],
      projectFilters: [],
      groupMode: "project",
    });

    const store = getHostRuntimeStore() as unknown as {
      setHostsAndSync: (hosts: HostProfile[]) => void;
      markHostRegistryLoaded: () => void;
      hostRegistryLoaded: boolean;
    };
    store.hostRegistryLoaded = false;
    store.setHostsAndSync([]);

    const { container } = renderColdCompactSidebar({ initialActive: true });

    // Even with a persisted hostFilter, cold start before host registry + cache read shows skeleton, never empty CTA.
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-agent-list-skeleton"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();

    // Host loads with a cache miss: keeps skeleton (never flashes empty CTA) and keeps the existing Hosts trigger mounted.
    act(() => {
      store.setHostsAndSync([
        {
          serverId: COLD_HOST_ID,
          label: "Offline Host",
          appearance: defaultHostAppearance(),
          lifecycle: {},
          connections: [],
          preferredConnectionId: null,
          createdAt: "2026-12-10T00:00:00.000Z",
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
      ]);
      store.markHostRegistryLoaded();
      useSessionStore.getState().initializeSession(COLD_HOST_ID, null, 1);
      useSessionStore.getState().markCachedDirectoryRestored(COLD_HOST_ID);
    });

    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-agent-list-skeleton"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-hosts-trigger"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();

    // Once the host reconnects and hydrates, skeleton transitions directly to real rows in-place.
    act(() => {
      seedSessionWorkspaces(
        COLD_HOST_ID,
        new Map([["ws-live", makeColdWorkspace({ id: "ws-live", name: "Reconnected WS" })]]),
      );
      useSessionStore.getState().setHasHydratedWorkspaces(COLD_HOST_ID, true);
    });

    await expect
      .poll(() =>
        container.querySelector(`[data-testid="sidebar-workspace-row-${COLD_HOST_ID}:ws-live"]`),
      )
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-agent-list-skeleton"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-project-empty-state"]')).toBeNull();
  });
});

const DUO_FOLDED_PORTRAIT_LAYOUT: WindowLayout = {
  bounds: { x: 0, y: 0, width: 466, height: 678 },
  verticalBarEdge: "trailing",
  verticalBar: { x: 396, y: 174, width: 44, height: 470 },
  topBar: { x: 2.33, y: 26, width: 379.67, height: 44 },
  bottomClearance: 26,
  divisions: [],
};

const DUO_FOLDED_LANDSCAPE_LAYOUT: WindowLayout = {
  bounds: { x: 0, y: 0, width: 678, height: 466 },
  verticalBarEdge: "leading",
  verticalBar: { x: 26, y: 82, width: 44, height: 350 },
  topBar: { x: 84, y: 26, width: 576.67, height: 44 },
  bottomClearance: 26,
  divisions: [],
};

function makeBoundsStyles(bounds: WindowLayout["bounds"]) {
  return {
    rootSizeStyle: { width: bounds.width, height: bounds.height } as const,
    harnessFillStyle: {
      flex: 1,
      width: bounds.width,
      height: bounds.height,
      position: "relative",
    } as const,
  };
}

function makeDuoSnapshot(layout: WindowLayout): ViewportSnapshot {
  const isLeading = layout.verticalBarEdge === "leading";
  const isTrailing = layout.verticalBarEdge === "trailing";
  return {
    width: layout.bounds.width,
    height: layout.bounds.height,
    safeArea: {
      top: 26,
      left: isLeading ? 84 : 0,
      right: isTrailing ? 84 : 0,
      bottom: 26,
    },
    topBand: null,
    divisions: [],
    verticalBarEdge: layout.verticalBarEdge,
    verticalBar: layout.verticalBar,
    occlusions: [],
    fontScale: 1,
    windowLayout: layout,
  };
}

function DuoViewportProviders({
  snapshot,
  layout,
  intent = COMPACT_INTENT,
  children,
}: {
  snapshot: ViewportSnapshot;
  layout: WindowLayout;
  intent?: ShellIntent;
  children: ReactNode;
}) {
  return (
    <ViewportContext.Provider value={snapshot}>
      <CompactViewportContext.Provider value={true}>
        <WindowLayoutContext.Provider value={layout}>
          <WindowChromeProvider>
            <ShellLayoutProvider intent={intent}>
              <MobilePanelsProvider>{children}</MobilePanelsProvider>
            </ShellLayoutProvider>
          </WindowChromeProvider>
        </WindowLayoutContext.Provider>
      </CompactViewportContext.Provider>
    </ViewportContext.Provider>
  );
}

function DuoLayoutProviders({
  snapshot,
  layout,
  intent,
  children,
}: {
  snapshot: ViewportSnapshot;
  layout: WindowLayout;
  intent?: ShellIntent;
  children: ReactNode;
}) {
  return (
    <AddHostProvider>
      <SidebarCalloutProvider>
        <PortalProvider>
          <DuoViewportProviders snapshot={snapshot} layout={layout} intent={intent}>
            <BottomSheetModalProvider>{children}</BottomSheetModalProvider>
          </DuoViewportProviders>
        </PortalProvider>
      </SidebarCalloutProvider>
    </AddHostProvider>
  );
}

function DuoRootProviders({
  queryClient,
  snapshot,
  rootStyle,
  children,
}: {
  queryClient: QueryClient;
  snapshot: ViewportSnapshot;
  rootStyle: { readonly width: number; readonly height: number };
  children: ReactNode;
}) {
  return (
    <PointerCapabilitiesProvider value={pointerControl.source}>
      <GestureHandlerRootView style={rootStyle}>
        <SafeAreaInsetsContext.Provider value={snapshot.safeArea}>
          <QueryClientProvider client={queryClient}>
            <I18nextProvider i18n={i18n}>
              <CoreActionsProvider>
                <ToastProvider>{children}</ToastProvider>
              </CoreActionsProvider>
            </I18nextProvider>
          </QueryClientProvider>
        </SafeAreaInsetsContext.Provider>
      </GestureHandlerRootView>
    </PointerCapabilitiesProvider>
  );
}

async function mountDuoCompactSidebar(options: {
  layout: WindowLayout;
  initialActive?: boolean;
  initialPresentedPanel?: "agent" | "agent-list";
}) {
  const {
    layout,
    initialActive = true,
    initialPresentedPanel = initialActive ? "agent-list" : "agent",
  } = options;
  pointerControl.setPointerMode("touch");
  const store = getHostRuntimeStore() as unknown as { markHostRegistryLoaded: () => void };
  store.markHostRegistryLoaded();
  await page.viewport(layout.bounds.width, layout.bounds.height);
  if (initialPresentedPanel === "agent-list") {
    usePanelStore.getState().showMobileAgentList();
  } else {
    usePanelStore.getState().showMobileAgent();
  }
  useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });

  const snapshot = makeDuoSnapshot(layout);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  container.style.cssText = `position:fixed;top:0;left:0;width:${layout.bounds.width}px;height:${layout.bounds.height}px`;
  document.body.appendChild(container);
  const root = createRoot(container);
  const { rootSizeStyle, harnessFillStyle } = makeBoundsStyles(layout.bounds);
  let setActive!: (next: boolean) => void;
  let setChromeHidden!: (hidden: boolean) => void;

  function DuoHarness() {
    const [active, updateActive] = React.useState(initialActive);
    setActive = updateActive;
    const shell = useShellLayout();
    return (
      <SheetHostScope enabled>
        <View style={harnessFillStyle}>
          <RegionSlot geometry={shell.leading} testID="leading-region-slot">
            <SidebarModelProvider active={active} keyboardNavigationActive={false}>
              <LeftSidebar active={active} />
            </SidebarModelProvider>
          </RegionSlot>
          <VerticalBarSlotHost />
          <PortalHost name="bottom-sheet" />
        </View>
      </SheetHostScope>
    );
  }

  function DuoRootHost() {
    const [chromeHidden, updateChromeHidden] = React.useState(false);
    setChromeHidden = updateChromeHidden;
    return (
      <DuoLayoutProviders
        snapshot={snapshot}
        layout={layout}
        intent={chromeHidden ? HIDDEN_CHROME_INTENT : COMPACT_INTENT}
      >
        <DuoHarness />
      </DuoLayoutProviders>
    );
  }

  act(() => {
    root.render(
      <DuoRootProviders queryClient={queryClient} snapshot={snapshot} rootStyle={rootSizeStyle}>
        <DuoRootHost />
      </DuoRootProviders>,
    );
  });
  mounted.push({ root, container });
  if (initialActive) {
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-phone-logo"]') !== null)
      .toBe(true);
  }
  return {
    container,
    setActive: (next: boolean) => act(() => setActive(next)),
    setChromeHidden: (hidden: boolean) => act(() => setChromeHidden(hidden)),
  };
}

function seedDuoLauncherCombo() {
  const serverId = "duo-launcher-host";
  const now = new Date("2026-12-26T10:00:00.000Z");
  const store = getHostRuntimeStore() as unknown as TestHostRuntimeStore;
  store.setHostsAndSync([
    {
      serverId,
      label: "Duo Host",
      appearance: defaultHostAppearance(),
      lifecycle: {},
      connections: [],
      preferredConnectionId: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    },
  ]);
  store.markHostRegistryLoaded();
  const session = useSessionStore.getState();
  session.initializeSession(serverId, null, 0);
  session.setProjects(serverId, [
    {
      projectId: "p-paseo",
      projectDisplayName: "paseo",
      projectCustomName: null,
      projectRootPath: "/dev/paseo",
      projectKind: "git",
    },
  ]);
  seedSessionWorkspaces(
    serverId,
    new Map([
      [
        "ws-1",
        makeColdWorkspace({
          id: "ws-1",
          projectId: "p-paseo",
          projectDisplayName: "paseo",
          projectRootPath: "/dev/paseo",
          name: "Duo Workspace",
          createdAt: now,
          lastUserMessageAt: now,
        }),
      ],
    ]),
  );
  session.setHasHydratedWorkspaces(serverId, true);
}

describe("Folded iPhone Duo phone sidebar in VerticalBarSlot", () => {
  it("mounts all 3 bottom groups in trailing VerticalBarSlot on folded portrait, removes horizontal floating bars, and projects scrub pills left into contentArea", async () => {
    seedDuoLauncherCombo();
    const { container } = await mountDuoCompactSidebar({ layout: DUO_FOLDED_PORTRAIT_LAYOUT });

    // No horizontal top capsule or bottom floating bar covering workspace rows.
    expect(container.querySelector('[data-testid="sidebar-phone-top-capsule"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-bar"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-controls"]')).toBeNull();

    // VerticalBarSlot is mounted on the trailing column (x=394..442) with no top navigation button.
    const barSlot = container.querySelector<HTMLElement>('[data-testid="vertical-bar-slot"]')!;
    expect(barSlot).not.toBeNull();
    expect(container.querySelector('[data-testid="vertical-bar-navigation"]')).toBeNull();
    const barRect = barSlot.getBoundingClientRect();
    expect([Math.round(barRect.left), Math.round(barRect.width)]).toEqual([394, 48]);

    // All 3 groups sit inside VerticalBarSlot stacked top-to-bottom:
    // 1. [Voice, Display, Hosts]  2. [Search, Usage, Plugins, Settings, More]  3. [+]
    const voiceBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-voice-assistant"]')!;
    const displayBtn = barSlot.querySelector<HTMLElement>(
      '[data-testid="sidebar-display-preferences-menu"]',
    )!;
    const hostsBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-hosts-trigger"]')!;
    const searchBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-search"]')!;
    const usageBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-usage"]')!;
    const pluginsBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-plugins"]')!;
    const settingsBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-settings"]')!;
    const moreBtn = barSlot.querySelector<HTMLElement>('[data-testid="sidebar-more"]')!;
    const plusBtn = barSlot.querySelector<HTMLElement>(
      '[data-testid="sidebar-global-new-workspace"]',
    )!;
    for (const btn of [
      voiceBtn,
      displayBtn,
      hostsBtn,
      searchBtn,
      usageBtn,
      pluginsBtn,
      settingsBtn,
      moreBtn,
      plusBtn,
    ]) {
      expect(btn).not.toBeNull();
    }
    const tops = [
      voiceBtn,
      displayBtn,
      hostsBtn,
      searchBtn,
      usageBtn,
      pluginsBtn,
      settingsBtn,
      moreBtn,
      plusBtn,
    ].map((el) => el.getBoundingClientRect().top);
    for (let i = 1; i < tops.length; i++) {
      expect(tops[i]!).toBeGreaterThan(tops[i - 1]!);
    }
    const bottomGroups = barSlot.querySelector<HTMLElement>(
      '[data-testid="vertical-bar-bottom-groups"]',
    )!;
    expect(Math.round(bottomGroups.getBoundingClientRect().bottom)).toBe(644);

    // Top row logo sits at y=26..70 (centred on y=48).
    const logoRect = container
      .querySelector<HTMLElement>('[data-testid="sidebar-phone-logo"]')!
      .getBoundingClientRect();
    const logoCenterY = (logoRect.top + logoRect.bottom) / 2;
    expect(Math.abs(logoCenterY - 48)).toBeLessThanOrEqual(2);

    // Scrub pill stack projects left strictly inside contentArea (x <= 382, clear of system column).
    const pillStack = container.querySelector<HTMLElement>('[data-testid="floating-pill-stack"]')!;
    expect(pillStack).not.toBeNull();
    const pillStackRect = pillStack.getBoundingClientRect();
    expect(Math.round(pillStackRect.right)).toBeLessThanOrEqual(382);
    expect(Math.round(pillStackRect.right)).toBe(366);

    // Triggers mounted inside VerticalBarSlot open cleanly through bridged sidebar contexts.
    await page.getByTestId("sidebar-more").click();
    await expect
      .poll(() =>
        container.querySelector('[data-testid="sidebar-more"]')?.getAttribute("aria-expanded"),
      )
      .toBe("true");
  });

  it("mounts all 3 bottom groups in leading VerticalBarSlot on folded landscape and projects scrub pills right into contentArea", async () => {
    seedDuoLauncherCombo();
    const { container } = await mountDuoCompactSidebar({ layout: DUO_FOLDED_LANDSCAPE_LAYOUT });

    expect(container.querySelector('[data-testid="sidebar-phone-top-capsule"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-bar"]')).toBeNull();
    expect(container.querySelector('[data-testid="vertical-bar-navigation"]')).toBeNull();

    const barSlot = container.querySelector<HTMLElement>('[data-testid="vertical-bar-slot"]')!;
    expect(barSlot).not.toBeNull();
    const barRect = barSlot.getBoundingClientRect();
    expect([Math.round(barRect.left), Math.round(barRect.width)]).toEqual([24, 48]);

    expect(
      barSlot.querySelector('[data-testid="sidebar-display-preferences-menu"]'),
    ).not.toBeNull();
    expect(barSlot.querySelector('[data-testid="sidebar-hosts-trigger"]')).not.toBeNull();
    expect(barSlot.querySelector('[data-testid="sidebar-search"]')).not.toBeNull();
    expect(barSlot.querySelector('[data-testid="sidebar-settings"]')).not.toBeNull();
    expect(barSlot.querySelector('[data-testid="sidebar-more"]')).not.toBeNull();
    expect(barSlot.querySelector('[data-testid="sidebar-global-new-workspace"]')).not.toBeNull();

    // Scrub pill stack projects right strictly inside contentArea (x >= 84, clear of leading system column).
    const pillStack = container.querySelector<HTMLElement>('[data-testid="floating-pill-stack"]')!;
    expect(pillStack).not.toBeNull();
    const pillStackRect = pillStack.getBoundingClientRect();
    expect(Math.round(pillStackRect.left)).toBeGreaterThanOrEqual(84);
    expect(Math.round(pillStackRect.left)).toBe(100);
  });

  it("defers in-drawer phone chrome off a closed fold commit, warms it on idle for swipes, and keeps VerticalBarSlot unmounted until open", async () => {
    const { container, setActive, setChromeHidden } = await mountDuoCompactSidebar({
      layout: DUO_FOLDED_PORTRAIT_LAYOUT,
      initialActive: false,
    });

    // Synchronous fold commit with closed drawer mounts zero phone top chrome, floating controls,
    // or VerticalBarSlot.
    expect(container.querySelector('[data-testid="sidebar-phone-logo"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-controls"]')).toBeNull();
    expect(container.querySelector('[data-testid="vertical-bar-slot"]')).toBeNull();

    // Once browser idle fires while still closed, in-drawer header warms up so an interactive edge
    // swipe slides the complete drawer without a post-settle row jump, while VerticalBarSlot stays unmounted.
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-phone-logo"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="vertical-bar-slot"]')).toBeNull();

    // Presenting the sidebar mounts VerticalBarSlot immediately.
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    setActive(true);
    await expect
      .poll(() => container.querySelector('[data-testid="vertical-bar-slot"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-global-new-workspace"]')).not.toBeNull();

    // Navigating to a chrome-hidden route unmounts the sidebar VerticalBarSlot immediately
    // and reconciles the overlay closed so it never collides with a chrome-hidden screen's bar.
    setChromeHidden(true);
    setActive(false);
    await expect
      .poll(() => container.querySelector('[data-testid="vertical-bar-slot"]'))
      .toBeNull();
    setChromeHidden(false);
    expect(container.querySelector('[data-testid="vertical-bar-slot"]')).toBeNull();

    // Re-opening and closing the sidebar mounts/unmounts VerticalBarSlot while keeping in-drawer chrome warm.
    act(() => {
      usePanelStore.getState().showMobileAgentList();
    });
    setActive(true);
    await expect
      .poll(() => container.querySelector('[data-testid="vertical-bar-slot"]'))
      .not.toBeNull();
    act(() => {
      usePanelStore.getState().showMobileAgent();
    });
    setActive(false);
    await expect
      .poll(() => container.querySelector('[data-testid="vertical-bar-slot"]'))
      .toBeNull();
    expect(container.querySelector('[data-testid="sidebar-phone-logo"]')).not.toBeNull();
  });

  it("keeps regular phone header and floating controls present during a slow swipe before settle", async () => {
    const REGULAR_PHONE_LAYOUT: WindowLayout = {
      bounds: { x: 0, y: 0, width: 390, height: 844 },
      verticalBarEdge: "none",
      verticalBar: null,
      divisions: [],
    };
    const { container } = await mountDuoCompactSidebar({
      layout: REGULAR_PHONE_LAYOUT,
      initialActive: false,
    });

    // Closed fold commit skips mounting phone chrome synchronously.
    expect(container.querySelector('[data-testid="sidebar-phone-logo"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-controls"]')).toBeNull();

    // After browser idle (before any swipe begins, while active is still false), both top chrome
    // and floating controls are present in the offscreen drawer so swiping reveals them immediately.
    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-phone-logo"]'))
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-phone-top-capsule"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-floating-controls"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="vertical-bar-slot"]')).toBeNull();
  });
});
