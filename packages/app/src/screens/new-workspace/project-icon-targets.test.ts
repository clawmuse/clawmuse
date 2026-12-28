import { describe, expect, it } from "vitest";
import type { HostProjectListItem } from "@/projects/host-projects";
import { buildNewWorkspaceProjectIconTargets } from "./project-icon-targets";

const project: HostProjectListItem = {
  viewKey: "project-view",
  projectKey: "remote:github.com/acme/app",
  projectName: "app",
  projectKind: "git",
  iconWorkingDir: "/work/app",
  hosts: [
    {
      serverId: "host-a",
      projectId: "project-a",
      iconWorkingDir: "/work/app",
      worktreeSupport: "supported",
      customIconRevision: "custom-revision",
      iconRevision: "effective-revision",
    },
  ],
  workspaceKeys: [],
};

describe("buildNewWorkspaceProjectIconTargets", () => {
  it("only needs the selected icon until the picker opens", () => {
    const other = { ...project, viewKey: "other" };
    const projects = [other, project];
    const targets = (open: boolean, selected: HostProjectListItem | null) =>
      buildNewWorkspaceProjectIconTargets({ projects, serverId: "host-a", open, selected }).map(
        (target) => target.projectViewKey,
      );
    expect(targets(false, null)).toEqual([]);
    expect(targets(false, project)).toEqual(["project-view"]);
    expect(targets(true, project)).toEqual(["other", "project-view"]);
  });

  it("uses the host effective revision for the sidebar's project-icon cache identity", () => {
    expect(
      buildNewWorkspaceProjectIconTargets({
        projects: [project],
        serverId: "host-a",
        open: false,
        selected: project,
      }),
    ).toEqual([
      {
        projectViewKey: "project-view",
        projectId: "project-a",
        serverId: "host-a",
        iconWorkingDir: "/work/app",
        customIconRevision: "custom-revision",
        iconRevision: "effective-revision",
      },
    ]);
  });
});
