import { useCallback, useEffect, useReducer, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ViewedTimelineUiBridge } from "@/timeline/viewed-timeline-sync";
import type { AgentScreenMissingState } from "@/hooks/use-agent-screen-state-machine";

type Detail = NonNullable<Awaited<ReturnType<DaemonClient["fetchAgent"]>>>;
const IDLE: AgentScreenMissingState = { kind: "idle" };

export function useAgentPanelLoad({
  agentId,
  serverId,
  hasAgent,
  enabled,
  client,
  timeline,
  onLoaded,
}: {
  agentId?: string;
  serverId: string;
  hasAgent: boolean;
  enabled: boolean;
  client: { fetchAgent(options: { agentId: string }): Promise<Detail | null> } | null;
  timeline: Pick<ViewedTimelineUiBridge, "retryVisibleAgentTimeline"> | null;
  onLoaded: (input: { serverId: string; result: Detail }) => void;
}) {
  const [missingAgentState, setState] = useState<AgentScreenMissingState>(IDLE);
  const [attempt, retryLookup] = useReducer((previous: number) => previous + 1, 0);
  useEffect(() => {
    if (!agentId || hasAgent || !enabled || !client) {
      setState(IDLE);
      return;
    }
    let current = true;
    setState({ kind: "resolving" });
    void client
      .fetchAgent({ agentId })
      .then((result) => {
        if (!current) return;
        if (!result) {
          setState({ kind: "not_found", message: `Agent not found: ${agentId}` });
          return;
        }
        onLoaded({ serverId, result });
        return setState(IDLE);
      })
      .catch((error: unknown) => {
        if (!current) return;
        const message = error instanceof Error ? error.message : String(error);
        setState({ kind: /not found/i.test(message) ? "not_found" : "error", message });
      });
    return () => {
      current = false;
    };
  }, [agentId, serverId, hasAgent, enabled, client, attempt, onLoaded]);

  const retryAgentLoad = useCallback(() => {
    if (!agentId) return;
    if (missingAgentState.kind === "error") retryLookup();
    timeline?.retryVisibleAgentTimeline(agentId);
  }, [agentId, missingAgentState.kind, timeline]);

  return { missingAgentState: hasAgent ? IDLE : missingAgentState, retryAgentLoad };
}
