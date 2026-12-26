import { useMemo } from "react";
import { useAgentProfiles } from "@/agent-profiles";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useSessionStore } from "@/stores/session-store";
import type { PromptCompletion } from "@/rich-text";
import {
  buildTargetMentionAutocompleteOptions,
  parseTargetMentionQuery,
  type ComposerTargetMentionOption,
  type LiveWorkspaceAgentCandidate,
} from "./composer-target-mentions";
export function useTargetMentions({
  orchestrationEnabled,
  serverId,
  agentId,
  autocompleteCwd,
  activeFileMention,
  debouncedFileFilterQuery,
}: {
  orchestrationEnabled: boolean;
  serverId: string;
  agentId: string;
  autocompleteCwd: string;
  activeFileMention: Pick<PromptCompletion, "start" | "end" | "query"> | null;
  debouncedFileFilterQuery: string;
}) {
  const showTargets = orchestrationEnabled && activeFileMention !== null;
  const { profiles: agentProfiles } = useAgentProfiles(showTargets ? serverId : null);
  const { entries: mentionProviderEntries } = useProvidersSnapshot(serverId, {
    cwd: autocompleteCwd,
    enabled: showTargets && Boolean(serverId),
  });
  const currentWorkspaceId = useSessionStore(
    (state) => state.sessions[serverId]?.agents?.get(agentId)?.workspaceId ?? null,
  );
  const agentsMap = useSessionStore((state) =>
    showTargets ? state.sessions[serverId]?.agents : undefined,
  );
  const workspaceAgents = useMemo<readonly LiveWorkspaceAgentCandidate[]>(() => {
    if (!showTargets || !agentsMap || !currentWorkspaceId) return [];
    const items: LiveWorkspaceAgentCandidate[] = [];
    for (const candidate of agentsMap.values()) {
      if (candidate.archivedAt || candidate.background) continue;
      if (
        currentWorkspaceId &&
        candidate.workspaceId !== currentWorkspaceId &&
        candidate.labels?.["paseo.parent-agent-id"] !== agentId
      ) {
        continue;
      }
      items.push({
        id: candidate.id,
        title: candidate.title ?? null,
        provider: candidate.provider,
        model: candidate.model ?? null,
        status: candidate.status,
      });
    }
    return items;
  }, [agentId, agentsMap, currentWorkspaceId, showTargets]);

  const targetMentionBuild = useMemo(() => {
    if (!showTargets || !activeFileMention) {
      return { options: [] as ComposerTargetMentionOption[], suppressFiles: false };
    }
    return buildTargetMentionAutocompleteOptions({
      mention: activeFileMention,
      profiles: agentProfiles,
      providerEntries: mentionProviderEntries,
      workspaceAgents,
      currentAgentId: agentId,
    });
  }, [
    activeFileMention,
    agentId,
    agentProfiles,
    mentionProviderEntries,
    showTargets,
    workspaceAgents,
  ]);

  const effectiveFileDirectoryQuery = useMemo(() => {
    const parsed = parseTargetMentionQuery(debouncedFileFilterQuery);
    return orchestrationEnabled && parsed.namespace === "file"
      ? parsed.rawFilter
      : debouncedFileFilterQuery;
  }, [debouncedFileFilterQuery, orchestrationEnabled]);

  return { ...targetMentionBuild, effectiveFileDirectoryQuery };
}
