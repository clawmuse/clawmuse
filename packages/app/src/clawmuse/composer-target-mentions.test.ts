import { describe, expect, it } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  applyTargetMentionReplacement,
  buildTargetMentionAutocompleteOptions,
  parseTargetMentionQuery,
} from "./composer-target-mentions";

const SAMPLE_PROFILES: AgentProfile[] = [
  {
    id: "prof-ui",
    name: "ui-work",
    provider: "claude",
    model: "claude-sonnet-4-6",
    notes: "组件、布局与视觉打磨",
  },
  {
    id: "prof-review",
    name: "security-review",
    provider: "claude",
    model: "claude-opus-4-6",
    notes: "独立安全与回归审查",
  },
];

const SAMPLE_PROVIDERS: ProviderSnapshotEntry[] = [
  {
    provider: "codex",
    label: "Codex",
    status: "ready",
    enabled: true,
    shownModels: ["gpt-5.4"],
    models: [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "GPT-5.4",
        isDefault: true,
        aliases: ["codex-latest"],
      },
    ],
  },
  {
    provider: "claude",
    label: "Claude Code",
    status: "ready",
    enabled: true,
    models: [
      {
        provider: "claude",
        id: "minimax-cn/MiniMax-M4[1m]",
        label: "MiniMax M4 1M",
      },
    ],
  },
];

describe("composer-target-mentions", () => {
  it("hides unfiltered models on 1-character queries so workspace files stay visible, while keeping profiles", () => {
    const { options, suppressFiles } = buildTargetMentionAutocompleteOptions({
      mention: { start: 0, end: 2, query: "c" },
      profiles: SAMPLE_PROFILES,
      providerEntries: SAMPLE_PROVIDERS,
      workspaceAgents: [],
    });

    expect(suppressFiles).toBe(false);
    expect(options.some((item) => item.tag === "Model")).toBe(false);
  });

  it("matches models on >= 2-char prefix tokens and supports +wt / @wt: worktree modifiers", () => {
    const direct = buildTargetMentionAutocompleteOptions({
      mention: { start: 0, end: 6, query: "codex" },
      profiles: SAMPLE_PROFILES,
      providerEntries: SAMPLE_PROVIDERS,
      workspaceAgents: [],
    });
    expect(direct.options.some((item) => item.token === "model:codex/gpt-5.4")).toBe(true);

    const wtNamespace = buildTargetMentionAutocompleteOptions({
      mention: { start: 0, end: 9, query: "wt:codex" },
      profiles: SAMPLE_PROFILES,
      providerEntries: SAMPLE_PROVIDERS,
      workspaceAgents: [],
    });
    expect(wtNamespace.suppressFiles).toBe(true);
    expect(wtNamespace.options[0]?.token).toBe("model:codex/gpt-5.4+worktree");
    expect(wtNamespace.options[0]?.tag).toBe("Worktree");
  });

  it("supports @p:, @a:, and @f: explicit namespace prefixes and +readonly modifier", () => {
    expect(parseTargetMentionQuery("p:review+ro")).toEqual({
      namespace: "profile",
      rawFilter: "review",
      modifier: "readonly",
    });

    const profileOnly = buildTargetMentionAutocompleteOptions({
      mention: { start: 5, end: 17, query: "p:review+ro" },
      profiles: SAMPLE_PROFILES,
      providerEntries: SAMPLE_PROVIDERS,
      workspaceAgents: [
        {
          id: "a4a6da9e-4671-400b-932a-310f58db7246",
          title: "Review Worker",
          provider: "codex",
          model: "gpt-5.4",
          status: "idle",
        },
      ],
    });
    expect(profileOnly.suppressFiles).toBe(true);
    expect(profileOnly.options).toHaveLength(1);
    expect(profileOnly.options[0]?.token).toBe("profile:security-review+readonly");

    const fileOnly = buildTargetMentionAutocompleteOptions({
      mention: { start: 0, end: 6, query: "f:src" },
      profiles: SAMPLE_PROFILES,
      providerEntries: SAMPLE_PROVIDERS,
      workspaceAgents: [],
    });
    expect(fileOnly.suppressFiles).toBe(false);
    expect(fileOnly.options).toHaveLength(0);
  });

  it("replaces @mention with non-@ token", () => {
    const replaced = applyTargetMentionReplacement({
      text: "后端交给 @codex+wt",
      mention: { start: 5, end: 14, query: "codex+wt" },
      token: "model:codex/gpt-5.4+worktree",
    });
    expect(replaced).toBe("后端交给 model:codex/gpt-5.4+worktree ");
  });
});
