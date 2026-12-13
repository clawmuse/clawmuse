/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAgentPanelLoad } from "./agent-panel-load-state";
import { useAgentScreenStateMachine } from "@/hooks/use-agent-screen-state-machine";

type FetchAgent = NonNullable<Parameters<typeof useAgentPanelLoad>[0]["client"]>["fetchAgent"];

function mountAgentPanelLoad(fetchAgent: FetchAgent) {
  const client = { fetchAgent };
  const timeline = { retryVisibleAgentTimeline: vi.fn() };
  const onLoaded = vi.fn();
  const agent = { id: "agent-a", cwd: "/work", serverId: "host", status: "idle" } as const;
  return renderHook(
    ({ hasAgent }: { hasAgent: boolean }) => {
      const { missingAgentState, retryAgentLoad } = useAgentPanelLoad({
        agentId: agent.id,
        serverId: agent.serverId,
        hasAgent,
        enabled: true,
        client,
        timeline,
        onLoaded,
      });
      const view = useAgentScreenStateMachine({
        routeKey: "host:agent-a",
        input: {
          agent: hasAgent ? agent : null,
          isArchived: false,
          missingAgentState,
          isConnected: true,
          isArchivingCurrentAgent: false,
          isHistorySyncing: false,
          needsAuthoritativeSync: false,
          visibilityCatchUpStatus: "ready",
          visibilityCatchUpError: null,
          continuity: { kind: "none" },
          hasHydratedHistoryBefore: true,
        },
      });
      return { view, retryAgentLoad };
    },
    { initialProps: { hasAgent: true } },
  );
}

it("retries a failed detail request from a readable conversation with a current timeline", async () => {
  const lookup = Promise.withResolvers<null>();
  const fetchAgent = vi
    .fn<FetchAgent>()
    .mockRejectedValueOnce(new Error("detail unavailable"))
    .mockReturnValueOnce(lookup.promise);
  const panel = mountAgentPanelLoad(fetchAgent);
  expect(panel.result.current.view).toMatchObject({ tag: "ready", source: "authoritative" });
  panel.rerender({ hasAgent: false });
  await waitFor(() =>
    expect(panel.result.current.view).toMatchObject({
      tag: "ready",
      source: "stale",
      sync: { status: "sync_error" },
    }),
  );
  expect(fetchAgent).toHaveBeenCalledTimes(1);
  act(() => panel.result.current.retryAgentLoad());
  expect(fetchAgent).toHaveBeenCalledTimes(2);
  expect(fetchAgent).toHaveBeenLastCalledWith({ agentId: "agent-a" });
  expect(panel.result.current.view).toMatchObject({
    tag: "ready",
    source: "stale",
    sync: { status: "catching_up" },
  });

  // A directory update can restore the agent while the user's retry is in flight.
  panel.rerender({ hasAgent: true });
  await act(async () => lookup.resolve(null));
  expect(panel.result.current.view).toMatchObject({
    tag: "ready",
    source: "authoritative",
    sync: { status: "idle" },
  });
});

it("keeps the not-found outcome when the host confirms the agent is missing", async () => {
  const fetchAgent = vi.fn<FetchAgent>().mockResolvedValue(null);
  const panel = mountAgentPanelLoad(fetchAgent);
  panel.rerender({ hasAgent: false });
  await waitFor(() => expect(panel.result.current.view).toMatchObject({ tag: "not_found" }));
  expect(fetchAgent).toHaveBeenCalledTimes(1);
});
