// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { useAgentFormState } from "./use-agent-form-state";

it("opens a draft with the cached model on the very first render", () => {
  const client = new QueryClient();
  client.setQueryData(["form-preferences"], {
    provider: "codex",
    providerPreferences: { codex: { model: "saved" } },
  });
  client.setQueryData(providersSnapshotQueryKey("host", "/repo"), {
    entries: [
      {
        provider: "codex",
        enabled: true,
        status: "ready",
        models: [{ provider: "codex", id: "saved", label: "Saved model" }],
      },
    ],
  });
  const renders: string[] = [];
  const { unmount } = renderHook(
    () => {
      const form = useAgentFormState({ serverId: "host", workingDir: "/repo" });
      renders.push(form.selectedModel);
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  unmount();
  client.clear();
  expect(renders[0]).toBe("saved");
});
