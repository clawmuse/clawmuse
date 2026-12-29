/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { SidebarModelProvider } from "@/components/sidebar/workspaces/model";
import { createRegistriesRoot } from "@/core-actions/testing";
import {
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n as testI18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { seedRuntimeWorkspaces } from "@/test/seed-session";
import type { HostProfile } from "@/types/host-connection";

vi.mock("react-native-reanimated", async () => {
  const { ScrollView, View } = await import("react-native");
  const AnimatedView = React.forwardRef(
    (
      { entering: _entering, exiting: _exiting, ...props }: Record<string, unknown>,
      ref: React.Ref<unknown>,
    ) => React.createElement(View as React.ElementType, { ...props, ref }),
  );
  return {
    default: {
      View: AnimatedView,
      ScrollView,
    },
    Easing: {
      ease: "ease",
      inOut: (value: unknown) => value,
    },
    interpolateColor: (value: number, _input: number[], output: string[]) =>
      value >= 1 ? output[1] : output[0],
    useSharedValue: (initial: number) => ({ value: initial }),
    useDerivedValue: (factory: () => unknown) => ({ value: factory() }),
    useAnimatedStyle: (factory: () => Record<string, unknown>) => factory(),
    useAnimatedScrollHandler: () => () => {},
    withTiming: (value: unknown) => value,
    Keyframe: class Keyframe {
      duration() {
        return this;
      }
    },
    runOnJS: (fn: unknown) => fn,
    FadeIn: { duration: () => undefined },
    FadeOut: { duration: () => undefined },
    ReduceMotion: {
      System: "system",
      Always: "always",
      Never: "never",
    },
    cancelAnimation: () => {},
  };
});

vi.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Native: () => ({
      blocksExternalGesture() {
        return this;
      },
    }),
  },
  GestureDetector: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("react-native-keyboard-controller", async () => ({
  KeyboardController: { isVisible: () => false },
  KeyboardEvents: { addListener: () => ({ remove() {} }) },
  KeyboardAwareScrollView: (await import("react-native")).ScrollView,
}));

vi.mock("@gorhom/portal", () => ({
  Portal: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("react-native-draggable-flatlist", async () => ({
  NestableScrollContainer: (await import("react-native")).ScrollView,
}));

import { SidebarProjectStrip } from "./project-strip";

function makeHost(serverId: string, label: string): HostProfile {
  const now = "2026-12-28T00:00:00.000Z";
  return {
    serverId,
    label,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeWorkspace(input: {
  id: string;
  projectId: string;
  projectDisplayName: string;
  status: WorkspaceDescriptor["status"];
}): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: input.id,
    projectId: input.projectId,
    projectDisplayName: input.projectDisplayName,
    projectRootPath: `/repo/${input.projectId}`,
    workspaceDirectory: `/repo/${input.projectId}/${input.id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: input.id,
    status: input.status,
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function setHostProfiles(hosts: HostProfile[]): void {
  (
    getHostRuntimeStore() as unknown as {
      setHostsAndSync: (hosts: HostProfile[]) => void;
    }
  ).setHostsAndSync(hosts);
}

function seedHostWorkspaces(serverId: string, workspaces: WorkspaceDescriptor[]): void {
  useSessionStore.getState().initializeSession(serverId, null as unknown as DaemonClient);
  seedRuntimeWorkspaces(serverId, new Map(workspaces.map((entry) => [entry.id, entry])));
  useSessionStore.getState().setHasHydratedWorkspaces(serverId, true);
}

const TOUCH_POINTER_SNAPSHOT = { finePointer: false, touchScreen: true };
const TOUCH_POINTER: PointerCapabilitiesSource = {
  getSnapshot: () => TOUCH_POINTER_SNAPSHOT,
  subscribe: () => () => {},
  hasTouchPrimaryPointer: () => true,
};

describe("SidebarProjectStrip", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let queryClient: QueryClient | null = null;

  beforeEach(async () => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await testI18n.changeLanguage("en");

    useCreateFlowStore.setState({ pendingByDraftId: {} });
    useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], showBackground: false });
    useSidebarCollapsedSectionsStore.setState({ collapsedProjectKeys: new Set() });

    setHostProfiles([makeHost("local", "Local"), makeHost("mac", "Mac")]);

    seedHostWorkspaces("local", [
      makeWorkspace({
        id: "w-1",
        projectId: "proj-alpha",
        projectDisplayName: "Alpha",
        status: "running",
      }),
      makeWorkspace({
        id: "w-2",
        projectId: "proj-alpha",
        projectDisplayName: "Alpha",
        status: "running",
      }),
      makeWorkspace({
        id: "w-3",
        projectId: "proj-beta",
        projectDisplayName: "Beta",
        status: "needs_input",
      }),
    ]);
    seedHostWorkspaces("mac", [
      makeWorkspace({
        id: "w-4",
        projectId: "proj-gamma",
        projectDisplayName: "Gamma",
        status: "done",
      }),
    ]);

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRegistriesRoot(container);
    queryClient = new QueryClient();
    renderStrip();
  });

  function renderStrip() {
    act(() => {
      root?.render(
        <PointerCapabilitiesProvider value={TOUCH_POINTER}>
          <QueryClientProvider client={queryClient!}>
            <CompactViewportContext.Provider value>
              <SidebarModelProvider active>
                <SidebarProjectStrip />
              </SidebarModelProvider>
            </CompactViewportContext.Provider>
          </QueryClientProvider>
        </PointerCapabilitiesProvider>,
      );
    });
  }

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    queryClient?.clear();
    container?.remove();
    document.getElementById("overlay-root")?.remove();
    useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], showBackground: false });
    useSidebarCollapsedSectionsStore.setState({ collapsedProjectKeys: new Set() });
    for (const id of ["local", "mac"]) {
      useSessionStore.getState().clearSession(id);
    }
    setHostProfiles([]);
    await testI18n.changeLanguage("en");
    vi.unstubAllGlobals();
  });

  it("renders all visible project chips with activity dots and accessible labels", () => {
    const strip = container?.querySelector('[data-testid="sidebar-project-strip"]');
    expect(strip).not.toBeNull();

    const chips = Array.from(
      container?.querySelectorAll('[data-testid^="sidebar-project-strip-chip-"]') ?? [],
    );
    expect(chips.map((el) => el.getAttribute("data-testid"))).toHaveLength(3);

    const alphaChip = chips.find((el) => el.textContent?.includes("Alpha"));
    const betaChip = chips.find((el) => el.textContent?.includes("Beta"));
    const gammaChip = chips.find((el) => el.textContent?.includes("Gamma"));
    expect(alphaChip).toBeDefined();
    expect(betaChip).toBeDefined();
    expect(gammaChip).toBeDefined();

    const alphaKey = alphaChip!
      .getAttribute("data-testid")!
      .replace("sidebar-project-strip-chip-", "");
    const betaKey = betaChip!
      .getAttribute("data-testid")!
      .replace("sidebar-project-strip-chip-", "");
    const gammaKey = gammaChip!
      .getAttribute("data-testid")!
      .replace("sidebar-project-strip-chip-", "");

    expect(
      container?.querySelector(`[data-testid="sidebar-project-strip-running-${alphaKey}"]`),
    ).not.toBeNull();
    expect(
      container?.querySelector(`[data-testid="sidebar-project-strip-needs-input-${betaKey}"]`),
    ).not.toBeNull();
    expect(
      container?.querySelector(`[data-testid="sidebar-project-strip-status-${gammaKey}"]`),
    ).toBeNull();

    expect(alphaChip?.getAttribute("aria-label")).toBe("Alpha, Running: 2");
    expect(betaChip?.getAttribute("aria-label")).toBe("Beta, Waiting for you");
    expect(gammaChip?.getAttribute("aria-label")).toBe("Gamma");
  });

  it("filters to a clicked project, uncollapses it if collapsed, and clears when clicking All", () => {
    const chips = Array.from(
      container?.querySelectorAll('[data-testid^="sidebar-project-strip-chip-"]') ?? [],
    );
    const betaChip = chips.find((el) => el.textContent?.includes("Beta"))!;
    const betaKey = betaChip
      .getAttribute("data-testid")!
      .replace("sidebar-project-strip-chip-", "");
    const allChip = container!.querySelector('[data-testid="sidebar-project-strip-all"]');
    expect(allChip).not.toBeNull();
    expect(allChip?.textContent).toBe("Projects");

    act(() => {
      useSidebarCollapsedSectionsStore.getState().setProjectCollapsed(betaKey, true);
    });
    expect(useSidebarCollapsedSectionsStore.getState().collapsedProjectKeys.has(betaKey)).toBe(
      true,
    );

    act(() => {
      fireEvent.click(betaChip);
    });
    expect(useSidebarViewStore.getState().projectFilters).toEqual([betaKey]);
    expect(useSidebarCollapsedSectionsStore.getState().collapsedProjectKeys.has(betaKey)).toBe(
      false,
    );

    act(() => {
      fireEvent.click(allChip!);
    });
    expect(useSidebarViewStore.getState().projectFilters).toEqual([]);
  });

  it("shows the summary row and clear action when multiple projects are selected", () => {
    const chips = Array.from(
      container?.querySelectorAll('[data-testid^="sidebar-project-strip-chip-"]') ?? [],
    );
    const firstKey = chips[0]!
      .getAttribute("data-testid")!
      .replace("sidebar-project-strip-chip-", "");
    const secondKey = chips[1]!
      .getAttribute("data-testid")!
      .replace("sidebar-project-strip-chip-", "");

    expect(container?.querySelector('[data-testid="sidebar-project-strip-summary"]')).toBeNull();

    act(() => {
      useSidebarViewStore.setState({ projectFilters: [firstKey, secondKey] });
    });

    const summary = container?.querySelector('[data-testid="sidebar-project-strip-summary"]');
    expect(summary).not.toBeNull();
    expect(summary?.textContent).toContain("Projects shown: 2");

    act(() => {
      fireEvent.click(container!.querySelector('[data-testid="sidebar-project-strip-clear"]')!);
    });
    expect(useSidebarViewStore.getState().projectFilters).toEqual([]);
    expect(container?.querySelector('[data-testid="sidebar-project-strip-summary"]')).toBeNull();
  });

  it("hides itself when the active host has only one project and no active project filter", () => {
    act(() => {
      useSidebarViewStore.getState().selectOnlyHost("mac");
    });
    expect(container?.querySelector('[data-testid="sidebar-project-strip"]')).toBeNull();

    act(() => {
      useSidebarViewStore.getState().clearHostFilters();
    });
    expect(container?.querySelector('[data-testid="sidebar-project-strip"]')).not.toBeNull();
  });

  it("skips project workspace scans during unrelated session updates", () => {
    const session = useSessionStore.getState().sessions.local!;
    const getSpy = vi.spyOn(session.workspaces, "get");
    try {
      act(() => {
        for (let i = 0; i < 50; i++) {
          useSessionStore.getState().setFocusedAgentId("local", String(i));
        }
      });
      expect(getSpy).not.toHaveBeenCalled();
    } finally {
      getSpy.mockRestore();
    }
  });
});
