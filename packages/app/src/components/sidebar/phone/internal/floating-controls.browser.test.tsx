import AsyncStorage from "@react-native-async-storage/async-storage";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, waitFor } from "@testing-library/react";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { APP_SETTINGS_KEY, DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";
import { type SidebarArrangement } from "@/sidebar-nav";
import { UsageSidebarRoot } from "@/usage";
import { PhoneFloatingControls, shouldStackPhoneControls } from "./floating-controls";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  await AsyncStorage.clear();
});

const NOOP = () => {};
const NOOP_ACTIONS = {
  closeSidebar: NOOP,
  onAddProject: NOOP,
  onSettings: NOOP,
  onAddHost: NOOP,
  onManageHosts: NOOP,
  onOpenHostSettings: NOOP,
};
const EMPTY_ARRANGEMENT: SidebarArrangement<"compact"> = {
  plugins: { id: "plugins", title: "Plugins", info: undefined, entries: [] },
  more: { id: "more", title: "More", info: undefined, entries: [] },
};

function mountControls(props?: {
  width?: number;
  bottomSafeArea?: number;
  scrimOverhang?: number;
}) {
  const container = document.createElement("div");
  const width = props?.width ?? 390;
  container.style.cssText = `position:relative;width:${width}px;height:200px`;
  document.body.appendChild(container);
  const queryClient = new QueryClient();
  const root = createRoot(container);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <CoreRegistriesProvider>
            <PortalProvider>
              <UsageSidebarRoot>
                <PhoneFloatingControls
                  arrangement={EMPTY_ARRANGEMENT}
                  stacked={shouldStackPhoneControls(width)}
                  actions={NOOP_ACTIONS}
                  bottomSafeArea={props?.bottomSafeArea ?? 0}
                  scrimOverhang={props?.scrimOverhang}
                />
              </UsageSidebarRoot>
            </PortalProvider>
          </CoreRegistriesProvider>
        </QueryClientProvider>
      </I18nextProvider>,
    ),
  );
  mounted.push({ root, container });
  return container;
}

function queryButton(container: HTMLElement, testID: string): HTMLElement {
  const found = container.querySelector(`[data-testid="${testID}"]`);
  if (!(found instanceof HTMLElement)) {
    throw new Error(`Expected button ${testID} to render`);
  }
  return found;
}

describe("PhoneFloatingControls", () => {
  it.each([
    { width: 390, bottomSafeArea: 34, offset: 34 },
    { width: 280, bottomSafeArea: 24, offset: 24 },
    { width: 390, bottomSafeArea: 0, offset: 4 },
  ])(
    "sits at the safe bottom edge at $width with inset $bottomSafeArea",
    ({ width, bottomSafeArea, offset }) => {
      const container = mountControls({ width, bottomSafeArea });
      const launcher = queryButton(
        container,
        "sidebar-global-new-workspace",
      ).getBoundingClientRect();
      const search = queryButton(container, "sidebar-search").getBoundingClientRect();
      const center = container.getBoundingClientRect().bottom - offset - 24;
      expect(launcher.top + launcher.height / 2).toBe(center);
      expect(search.top + search.height / 2).toBe(center);
    },
  );

  it("places Usage and Plugins beside Search and keeps More free of duplicates", async () => {
    const container = mountControls();
    const bar = queryButton(container, "sidebar-floating-bar");
    const buttons = ["search", "usage", "plugins", "settings", "more", "global-new-workspace"].map(
      (id) => queryButton(bar, "sidebar-" + id).getBoundingClientRect(),
    );
    for (let i = 1; i < buttons.length; i++) {
      expect(buttons[i]!.left).toBeGreaterThanOrEqual(buttons[i - 1]!.right);
    }
    fireEvent.click(queryButton(container, "sidebar-more"));
    await waitFor(() => {
      expect(document.querySelector('[data-testid="sidebar-more-archived"]')).not.toBeNull();
    });
    expect(document.querySelectorAll('[data-testid="sidebar-usage"]')).toHaveLength(1);
    expect(document.querySelector('[data-testid="sidebar-usage-icon"]')).toBeNull();
    const sheet = document.querySelector(
      '[data-testid="sidebar-more-sheet-content"], [data-testid="sidebar-more-sheet"]',
    )!;
    const menuItems = Array.from(sheet.querySelectorAll('[role="menuitem"]')).map((node) =>
      node.textContent?.trim(),
    );
    expect(menuItems).toEqual([
      "Tasks & Goals",
      "AI archive",
      "Archived",
      "Schedules",
      "Add project",
      "Help and support",
    ]);
  });

  it("keeps both shortcuts clear of the launcher on narrow phones", () => {
    const container = mountControls({ width: 220 });
    const box = (id: string) => queryButton(container, "sidebar-" + id).getBoundingClientRect();
    expect(box("plugins").left).toBeGreaterThanOrEqual(box("usage").right);
    expect(box("plugins").bottom).toBeLessThanOrEqual(box("search").top);
    expect(box("more").right).toBeLessThanOrEqual(box("global-new-workspace").left);
    expect(box("global-new-workspace").right).toBeLessThanOrEqual(
      container.getBoundingClientRect().right,
    );
  });

  it("keeps the plain Usage item in MoreSheet when Usage in sidebar is disabled and opens Usage", async () => {
    await AsyncStorage.setItem(
      APP_SETTINGS_KEY,
      JSON.stringify({
        ...DEFAULT_CLIENT_SETTINGS,
        sidebarFooterItems: [{ key: "usage", visible: false }],
      }),
    );
    const container = mountControls();
    fireEvent.click(queryButton(container, "sidebar-more"));
    await waitFor(() => {
      expect(document.querySelector('[data-testid="sidebar-usage-icon"]')).not.toBeNull();
    });
    expect(document.querySelector('[data-testid="sidebar-usage"]')).toBeNull();
    const sheet = document.querySelector(
      '[data-testid="sidebar-more-sheet-content"], [data-testid="sidebar-more-sheet"]',
    )!;
    const menuItems = Array.from(sheet.querySelectorAll('[role="menuitem"]')).map((node) =>
      node.textContent?.trim(),
    );
    expect(menuItems).toEqual([
      "Usage",
      "Tasks & Goals",
      "AI archive",
      "Archived",
      "Schedules",
      "Add project",
      "Help and support",
    ]);

    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="sidebar-usage-icon"]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-testid="usage-modal"]')).not.toBeNull();
    });
  });
});
