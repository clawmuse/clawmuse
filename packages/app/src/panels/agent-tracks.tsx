import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { isAgentBusy, isAgentTurnRunning } from "@getpaseo/protocol/agent-state-bucket";
import { Fragment, memo, useCallback, useMemo, useRef, type ReactElement } from "react";
import type { View } from "react-native";
import { BackgroundWorkTrack, createHostBackgroundWorkModel } from "@/background-work";
import { WorkspaceDiffStatPill } from "@/composer/diff-stat-pill";
import { AgentTokenSpeedIndicator } from "@/components/token-speed-indicator";
import { AgentTaskList } from "@/composer/task-list";
import { ComposerTrackBar } from "@/composer/tracks";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePaneContext } from "@/panels/pane-context";
import { useSettings } from "@/hooks/use-settings";
import { PluginComposerPillItems, PluginComposerPills } from "@/plugins";
import { AgentHeartbeatsTrack } from "@/schedules/agent-heartbeats-track";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import { AgentUsageStrip } from "@/usage/agent-usage-strip";
import {
  useArchiveFinishedSubagents,
  useArchiveProviderSubagent,
  useArchiveSubagent,
  useDetachSubagent,
  useSubagentSheetTab,
  useSubagentsForParent,
} from "@/subagents";
import { ParentAgentPill } from "@/subagents/parent";
import { SubagentsTrack } from "@/subagents/track";
import { isInOtherWorkspace } from "@/subagents/workspace-meta";
import type { TodoEntry } from "@/types/stream";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { openPreferredWorkspaceTarget } from "@/workspace-tabs/open-beside";
import { openComposerChanges } from "@/workspace-tabs/open-supporting-view";

/**
 * The pane's ambient context — workspace changes, subagents, and tasks — as a row of pills above
 * the composer.
 *
 * The row shares the composer's keyboard transform and owns the space between itself and the
 * transcript. Each pill owns its action while tab placement stays behind the workspace boundary.
 */
export const AgentTracks = memo(function AgentTracks({
  agentId,
  parentAgentId,
  showUsageStrip = false,
  inline = false,
}: {
  agentId: string;
  parentAgentId: string | null;
  showUsageStrip?: boolean;
  inline?: boolean;
}): ReactElement {
  const { workspace, tabId } = usePaneContext();
  const { serverId, workspaceId } = workspace;
  const subagentRows = useSubagentsForParent({ serverId, parentAgentId: agentId });
  const tasks = useSessionStore((state): TodoEntry[] | undefined =>
    state.sessions[serverId]?.agentTasks.get(agentId),
  );
  const archiveFinishedSubagents = useArchiveFinishedSubagents({
    serverId,
    parentAgentId: agentId,
    rows: subagentRows,
  });
  const totalCostUsd = useSessionStore(
    (state) => state.sessions[serverId]?.agents.get(agentId)?.lastUsage?.totalCostUsd ?? null,
  );
  const backgroundWorkSummary = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.backgroundWork;
  });
  // The same turn state the tab reads, so a follow-up being sent turns both marks to running.
  const backgroundWorkBucket = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    const turnRunning =
      selectAgentTurnPresentation(session, agentId).isActive ||
      isAgentTurnRunning({ status: agent?.status });
    if (turnRunning) return "running";
    return agent && isAgentBusy(agent) ? "waiting" : null;
  });
  const backgroundModel = useMemo(
    () => createHostBackgroundWorkModel(serverId, agentId),
    [serverId, agentId],
  );
  const isCompact = useIsCompactFormFactor();
  const openInSidePane = useSettings((settings) => settings.openInSidePane);
  const canDetachSubagents = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentDetach === true,
  );
  const archiveSubagent = useArchiveSubagent();
  const archiveProviderSubagent = useArchiveProviderSubagent(serverId);
  const detachSubagent = useDetachSubagent();
  const openSubagentTarget = useCallback(
    (target: WorkspaceTabTarget) => {
      openPreferredWorkspaceTarget({
        workspaceKey: workspace.key,
        target,
        source: "subagents",
        preferences: openInSidePane,
        parentTabId: tabId,
      });
    },
    [openInSidePane, tabId, workspace.key],
  );
  const handleOpenSubagent = useCallback(
    ({ serverId: targetServerId, agentId: subagentId }: AgentAddress) => {
      const session = useSessionStore.getState().sessions[targetServerId];
      const agent = session?.agents.get(subagentId) ?? session?.agentDetails.get(subagentId);
      // A subagent in another workspace lives in that workspace's tabs.
      if (
        isInOtherWorkspace({
          serverId,
          workspaceId,
          rowServerId: targetServerId,
          rowWorkspaceId: agent?.workspaceId,
        })
      ) {
        navigateToAgent({ serverId: targetServerId, agentId: subagentId });
        return;
      }
      openSubagentTarget({ kind: "agent", agentId: subagentId });
    },
    [openSubagentTarget, serverId, workspaceId],
  );
  const handleOpenProviderSubagent = useCallback(
    (ownerAgentId: string, subagentId: string) => {
      openSubagentTarget({
        kind: "provider_subagent",
        parentAgentId: ownerAgentId,
        subagentId,
      });
    },
    [openSubagentTarget],
  );
  const sheetTabFor = useSubagentSheetTab(workspace.key, tabId);
  const trackViewportRef = useRef<View | null>(null);
  const handleOpenChanges = useCallback(() => {
    openComposerChanges({
      isCompact,
      workspaceKey: workspace.key,
      preferences: openInSidePane,
    });
  }, [isCompact, openInSidePane, workspace.key]);

  return (
    <ComposerTrackBar inline={inline} trackViewportRef={trackViewportRef}>
      {/* Pills and the panels they open belong to one agent; only the bar is reused. */}
      <Fragment key={`${serverId}:${workspaceId}:${agentId}`}>
        <BackgroundWorkTrack
          model={backgroundModel}
          summary={backgroundWorkSummary}
          bucket={backgroundWorkBucket}
        />
        <AgentHeartbeatsTrack serverId={serverId} agentId={agentId} />
        {parentAgentId ? (
          <ParentAgentPill serverId={serverId} parentAgentId={parentAgentId} rail={inline} />
        ) : null}
        <AgentTaskList tasks={tasks} rail={inline} />
        <SubagentsTrack
          serverId={serverId}
          workspaceId={workspaceId}
          rows={subagentRows}
          rail={inline}
          onOpenSubagent={handleOpenSubagent}
          onOpenProviderSubagent={handleOpenProviderSubagent}
          sheetTabFor={sheetTabFor}
          onArchiveSubagent={archiveSubagent}
          onArchiveProviderSubagent={archiveProviderSubagent}
          onArchiveFinished={archiveFinishedSubagents.archiveFinished}
          archiveFinishedStatus={archiveFinishedSubagents.status}
          onDetachSubagent={canDetachSubagents ? detachSubagent : undefined}
        />
        <PluginComposerPillItems
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
          fallbackAnchorRef={trackViewportRef}
        />
        <PluginComposerPills
          serverId={serverId}
          workspaceId={workspaceId}
          agentId={agentId}
          compact={isCompact}
        />
        <WorkspaceDiffStatPill
          serverId={serverId}
          workspaceId={workspaceId}
          onPress={handleOpenChanges}
          rail={inline}
        />
        <AgentTokenSpeedIndicator serverId={serverId} agentId={agentId} rail={inline} />
        {showUsageStrip ? (
          <AgentUsageStrip
            serverId={serverId}
            agentId={agentId}
            totalCostUsd={totalCostUsd}
            inline
          />
        ) : null}
      </Fragment>
    </ComposerTrackBar>
  );
});
