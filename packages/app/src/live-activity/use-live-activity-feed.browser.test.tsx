import React, { useEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { useClawMuseLiveActivityFeed } from "./use-live-activity-feed";

it("does not publish a second clock update for each session change during reconnect", async () => {
  const serverId = "live-activity-resume";
  const store = useSessionStore.getState();
  const root = createRoot(document.createElement("div"));
  let publications = 0;

  function Widget() {
    const { summary } = useClawMuseLiveActivityFeed();
    useEffect(() => {
      publications++;
    }, [summary]);
    return null;
  }

  try {
    store.initializeSession(serverId, null);
    flushSync(() => root.render(<Widget />));
    // Let wall time advance before replaying a burst of session snapshots.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const initial = publications;
    for (let i = 0; i < 100; i++) {
      store.setFocusedAgentId(serverId, String(i));
      await Promise.resolve();
    }
    expect(publications - initial).toBe(100);
  } finally {
    root.unmount();
    store.clearSession(serverId);
  }
});
