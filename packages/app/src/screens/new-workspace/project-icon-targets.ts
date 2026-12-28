import type { HostProjectListItem } from "@/projects/host-projects";
import { createProjectIconTarget, type ProjectIconTarget } from "@/projects/icon-target";

export function buildNewWorkspaceProjectIconTargets(input: {
  projects: readonly HostProjectListItem[];
  selected: HostProjectListItem | null;
  serverId: string;
  open: boolean;
}): ProjectIconTarget[] {
  const { serverId, selected } = input;
  const triggerProjects = selected ? [selected] : [];
  const projects = input.open ? input.projects : triggerProjects;
  return projects.flatMap((project) => {
    const host = project.hosts.find((candidate) => candidate.serverId === serverId);
    if (!host) return [];
    const target = createProjectIconTarget({ projectViewKey: project.viewKey, placement: host });
    return target ? [target] : [];
  });
}
