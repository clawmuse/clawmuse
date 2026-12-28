import { afterEach, describe, expect, it } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { prepareNewWorkspace, presentNewWorkspace } from "@/navigation/new-workspace-presentation";
import { resolveNewWorkspaceHost } from "./use-open-new-workspace";

describe("new workspace sidebar handoff", () => {
  const initial = usePanelStore.getState();
  afterEach(() => usePanelStore.setState(initial, true));

  it("keeps the previous conversation covered until the new screen appears", () => {
    initial.showMobileAgentList();
    prepareNewWorkspace({ isNewWorkspaceRoute: false });
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
    presentNewWorkspace();
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  });

  it("closes immediately if the new workspace screen is already there", () => {
    initial.showMobileAgentList();
    prepareNewWorkspace({ isNewWorkspaceRoute: true });
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  });

  it("ignores a late presentation after the user reopened the sidebar", () => {
    initial.showMobileAgentList();
    prepareNewWorkspace({ isNewWorkspaceRoute: false });
    initial.showMobileAgent();
    initial.showMobileAgentList();
    presentNewWorkspace();
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
  });
});

describe("resolveNewWorkspaceHost", () => {
  it("starts on the active workspace's host when no host is pinned", () => {
    expect(resolveNewWorkspaceHost({ activeServerId: "host-a", hostFilters: [] })).toEqual({
      serverId: "host-a",
      keepActiveWorkspace: true,
    });
  });

  it("starts on the pinned host when the active workspace lives elsewhere", () => {
    expect(resolveNewWorkspaceHost({ activeServerId: "host-a", hostFilters: ["host-b"] })).toEqual({
      serverId: "host-b",
      keepActiveWorkspace: false,
    });
  });

  it("starts on the pinned host when nothing is active", () => {
    expect(resolveNewWorkspaceHost({ activeServerId: null, hostFilters: ["host-b"] })).toEqual({
      serverId: "host-b",
      keepActiveWorkspace: false,
    });
  });

  it("keeps the active workspace's project when it is on the pinned host", () => {
    expect(resolveNewWorkspaceHost({ activeServerId: "host-b", hostFilters: ["host-b"] })).toEqual({
      serverId: "host-b",
      keepActiveWorkspace: true,
    });
  });

  it("does not pick between several pinned hosts", () => {
    expect(
      resolveNewWorkspaceHost({ activeServerId: "host-a", hostFilters: ["host-b", "host-c"] }),
    ).toEqual({ serverId: "host-a", keepActiveWorkspace: true });
  });
});
