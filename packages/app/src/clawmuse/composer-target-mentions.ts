import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { AutocompleteOption } from "@/components/ui/autocomplete";
import { findHighlightRanges } from "@/components/ui/highlighted-text-segments";
import type { PromptCompletion } from "@/rich-text";

export type TargetMentionRange = Pick<PromptCompletion, "start" | "end" | "query">;

/**
 * Unified `@` composer target mentions for Profiles, Models, and live Workspace Agents.
 *
 * Adapted from T3 Code's `composerModelMentions.ts`:
 * - Serializes into non-`@` tokens (`profile:<id>`, `model:<provider>/<model>`, `agent:<id>`)
 *   so neither Paseo's file-mention parser nor underlying provider CLIs (Claude Code, Codex,
 *   OpenCode) misinterpret a model/profile reference as a local `@filepath` attachment.
 * - Requires >= 2 alphanumeric characters for bare `@query` model search (capped at 8 items)
 *   so single-letter `@s` queries never push workspace files out of the autocomplete menu.
 * - Supports explicit namespace prefixes (`@p:`, `@m:`, `@wt:`, `@a:`, `@f:`) for instant
 *   disambiguation and `+worktree` / `+readonly` isolation modifiers.
 */

export const COMPOSER_MODEL_MENTION_LIMIT = 8;
export const COMPOSER_PROFILE_MENTION_LIMIT = 6;
export const COMPOSER_AGENT_MENTION_LIMIT = 5;

export type TargetMentionIsolationModifier = "worktree" | "readonly";

export type TargetMentionNamespace =
  | "all"
  | "profile"
  | "model"
  | "worktree_model"
  | "agent"
  | "file";

export interface ParsedMentionQuery {
  readonly namespace: TargetMentionNamespace;
  readonly rawFilter: string;
  readonly modifier?: TargetMentionIsolationModifier;
}

export interface LiveWorkspaceAgentCandidate {
  readonly id: string;
  readonly title: string | null;
  readonly provider: string;
  readonly model: string | null;
  readonly status: string;
}

export type ComposerTargetMentionOption = AutocompleteOption & {
  readonly type: "target_mention";
  readonly token: string;
  readonly mention: TargetMentionRange;
};

const ESCAPE_REGEXP_PATTERN = /[.*+?^${}()|[\]\\]/gu;

function escapeRegExp(value: string): string {
  return value.replace(ESCAPE_REGEXP_PATTERN, "\\$&");
}

function foldSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

export function slugifyProfileToken(nameOrId: string): string {
  const trimmed = nameOrId.trim();
  const slug = trimmed
    .toLowerCase()
    .replace(/\s+/gu, "-")
    .replace(/[^a-z0-9._\p{L}\p{N}-]/gu, "");
  return slug || trimmed;
}

export function parseTargetMentionQuery(query: string): ParsedMentionQuery {
  let working = query;
  let modifier: TargetMentionIsolationModifier | undefined;

  if (working.endsWith("+wt") || working.endsWith("+worktree")) {
    modifier = "worktree";
    working = working.replace(/\+(?:wt|worktree)$/iu, "");
  } else if (working.endsWith("+ro") || working.endsWith("+readonly")) {
    modifier = "readonly";
    working = working.replace(/\+(?:ro|readonly)$/iu, "");
  }

  const lower = working.toLowerCase();
  if (lower.startsWith("f:")) {
    return { namespace: "file", rawFilter: working.slice(2), modifier };
  }
  if (lower.startsWith("p:")) {
    return { namespace: "profile", rawFilter: working.slice(2), modifier };
  }
  if (lower.startsWith("m:")) {
    return { namespace: "model", rawFilter: working.slice(2), modifier };
  }
  if (lower.startsWith("wt:")) {
    return {
      namespace: "worktree_model",
      rawFilter: working.slice(3),
      modifier: modifier ?? "worktree",
    };
  }
  if (lower.startsWith("a:")) {
    return { namespace: "agent", rawFilter: working.slice(2), modifier };
  }

  // Paths containing `./` or `../` or backslashes are unambiguously workspace file paths.
  if (working.startsWith("./") || working.startsWith("../") || working.includes("\\")) {
    return { namespace: "file", rawFilter: working };
  }

  return { namespace: "all", rawFilter: working, modifier };
}

/**
 * Splits `:`, `/`, and `-` into word prefix tokens.
 * When `requireTwoChars` is true (unfiltered `@query`), 1-character queries return `[]`
 * so file mentions are not crowded out by dozens of model names.
 */
export function buildMentionSearchWordSets(
  rawFilter: string,
  requireTwoChars: boolean,
): readonly string[] {
  const spaced = foldSearchText(rawFilter).replace(/[:/]+/gu, " ").trim();
  const unhyphenated = spaced.replace(/-+/gu, " ").trim();
  const compactLength = unhyphenated.replace(/\s+/gu, "").length;
  if (requireTwoChars && compactLength < 2) {
    return [];
  }
  if (compactLength === 0) {
    return [""];
  }
  return unhyphenated === spaced ? [spaced] : [spaced, unhyphenated];
}

function matchesWordPrefixes(haystack: string, spacedWords: string): boolean {
  if (!spacedWords) return true;
  const folded = foldSearchText(haystack);
  const tokens = spacedWords
    .split(/\s+/u)
    .filter(Boolean)
    .map((token) => new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${escapeRegExp(token)}`, "u"));
  return tokens.every((pattern) => pattern.test(folded));
}

export function formatComposerTargetMentionToken(input: {
  kind: "profile" | "model" | "agent";
  value: string;
  modifier?: TargetMentionIsolationModifier;
}): string {
  const suffix = input.modifier ? `+${input.modifier}` : "";
  return `${input.kind}:${input.value}${suffix}`;
}

export function applyTargetMentionReplacement(input: {
  text: string;
  mention: TargetMentionRange;
  token: string;
}): string {
  const before = input.text.slice(0, input.mention.start);
  const after = input.text.slice(input.mention.end);
  const needsTrailingSpace = after.length === 0 || !/^\s/u.test(after);
  return `${before}${input.token}${needsTrailingSpace ? " " : ""}${after}`;
}

interface SearchableProviderModel {
  readonly provider: string;
  readonly providerLabel: string;
  readonly model: AgentModelDefinition;
  readonly isShown: boolean;
}

function scoreModelCandidate(entry: SearchableProviderModel, rawFilter: string): number {
  const q = foldSearchText(rawFilter).trim();
  const idFolded = foldSearchText(entry.model.id);
  const labelFolded = foldSearchText(entry.model.label);
  const providerFolded = foldSearchText(entry.provider);
  let score = 0;
  if (entry.isShown) score += 40;
  if (entry.model.isDefault) score += 30;
  if (!entry.model.legacy) score += 20;
  if (q) {
    if (idFolded === q || labelFolded === q || providerFolded === q) score += 120;
    else if (idFolded.startsWith(q) || labelFolded.startsWith(q) || providerFolded.startsWith(q)) {
      score += 80;
    } else if ((entry.model.aliases ?? []).some((alias) => foldSearchText(alias).startsWith(q))) {
      score += 70;
    }
  }
  return score;
}

interface MentionInput {
  mention: TargetMentionRange;
  profiles: readonly AgentProfile[] | null | undefined;
  providerEntries: readonly ProviderSnapshotEntry[] | undefined;
  workspaceAgents: readonly LiveWorkspaceAgentCandidate[];
  currentAgentId?: string;
}
export function buildTargetMentionAutocompleteOptions(input: MentionInput): {
  readonly options: ComposerTargetMentionOption[];
  readonly suppressFiles: boolean;
} {
  const parsed = parseTargetMentionQuery(input.mention.query);
  if (parsed.namespace === "file") {
    return { options: [], suppressFiles: false };
  }

  const suppressFiles = parsed.namespace !== "all";
  return {
    suppressFiles,
    options: [
      ...profileOptions(input, parsed),
      ...agentOptions(input, parsed),
      ...modelOptions(input, parsed),
    ],
  };
}
function profileOptions(input: MentionInput, parsed: ParsedMentionQuery) {
  const results: ComposerTargetMentionOption[] = [];

  // 1. Agent Profiles (shown on bare `@`, `@p:`, or any matching query)
  if (parsed.namespace === "all" || parsed.namespace === "profile") {
    const profiles = input.profiles ?? [];
    const wordSets = buildMentionSearchWordSets(parsed.rawFilter, false);
    const profileLimit = parsed.rawFilter.trim() ? COMPOSER_PROFILE_MENTION_LIMIT : 4;
    const matchedProfiles = profiles
      .filter((profile) => {
        if (!parsed.rawFilter.trim()) return true;
        const haystack = [
          profile.name,
          profile.id,
          profile.provider ?? "",
          profile.model ?? "",
          profile.notes ?? "",
        ].join(" ");
        return wordSets.some((words) => matchesWordPrefixes(haystack, words));
      })
      .slice(0, parsed.namespace === "profile" ? 16 : profileLimit);

    for (const profile of matchedProfiles) {
      const slug = slugifyProfileToken(profile.name || profile.id);
      const token = formatComposerTargetMentionToken({
        kind: "profile",
        value:
          profiles.filter((p) => slugifyProfileToken(p.name) === slug).length > 1
            ? profile.id
            : slug,
        modifier: parsed.modifier,
      });
      const label = `@${profile.name}`;
      const modelHint = [profile.provider, profile.model].filter(Boolean).join("/");
      const notes = profile.notes?.trim();
      const description = [modelHint, notes].filter(Boolean).join(" · ") || undefined;
      const matches = findHighlightRanges(parsed.rawFilter, profile.name).map((range) => ({
        start: range.start + 1,
        length: range.length,
      }));
      results.push({
        type: "target_mention",
        id: `mention:profile:${profile.id}:${parsed.modifier ?? "default"}`,
        label,
        labelMatches: matches,
        argumentHint: parsed.modifier ? `+${parsed.modifier}` : undefined,
        icon: "skill",
        description,
        tag: "Profile",
        token,
        mention: input.mention,
      });
    }
  }

  return results;
}
function agentOptions(input: MentionInput, parsed: ParsedMentionQuery) {
  const results: ComposerTargetMentionOption[] = [];
  // 2. Live Workspace / Subagent Sessions (shown on `@a:` or >= 1 char query match)
  if (
    parsed.namespace === "agent" ||
    (parsed.namespace === "all" && parsed.rawFilter.trim().length >= 1)
  ) {
    const wordSets = buildMentionSearchWordSets(parsed.rawFilter, false);
    const matchedAgents = input.workspaceAgents
      .filter((agent) => {
        if (agent.id === input.currentAgentId) return false;
        if (!parsed.rawFilter.trim()) return true;
        const haystack = [
          agent.title ?? "",
          agent.id.slice(0, 8),
          agent.provider,
          agent.model ?? "",
        ].join(" ");
        return wordSets.some((words) => matchesWordPrefixes(haystack, words));
      })
      .slice(0, COMPOSER_AGENT_MENTION_LIMIT);

    for (const agent of matchedAgents) {
      const shortId = agent.id.slice(0, 8);
      const displayTitle = agent.title?.trim() || `${agent.provider} (${shortId})`;
      const label = `@${displayTitle}`;
      const token = formatComposerTargetMentionToken({
        kind: "agent",
        value: agent.id,
      });
      const matches = findHighlightRanges(parsed.rawFilter, displayTitle).map((range) => ({
        start: range.start + 1,
        length: range.length,
      }));
      results.push({
        type: "target_mention",
        id: `mention:agent:${agent.id}`,
        label,
        labelMatches: matches,
        argumentHint: shortId,
        icon: "new-draft",
        description: [agent.provider, agent.model, agent.status].filter(Boolean).join(" · "),
        tag: "Agent",
        token,
        mention: input.mention,
      });
    }
  }

  return results;
}
function modelOptions(input: MentionInput, parsed: ParsedMentionQuery) {
  const results: ComposerTargetMentionOption[] = [];
  // 3. Provider Models (`@m:`, `@wt:`, or >= 2-char query on bare `@`)
  if (
    parsed.namespace === "model" ||
    parsed.namespace === "worktree_model" ||
    parsed.namespace === "all"
  ) {
    const requireTwoChars = parsed.namespace === "all";
    const wordSets = buildMentionSearchWordSets(parsed.rawFilter, requireTwoChars);
    if (wordSets.length > 0) {
      const candidates = modelCandidates(input, parsed);
      let matchedModels: SearchableProviderModel[] = [];
      for (const words of wordSets) {
        const filtered = candidates.filter((candidate) => {
          const haystack = [
            candidate.provider,
            candidate.providerLabel,
            candidate.model.id,
            candidate.model.label,
            ...(candidate.model.aliases ?? []),
          ].join(" ");
          return matchesWordPrefixes(haystack, words);
        });
        if (filtered.length > 0) {
          matchedModels = filtered;
          break;
        }
      }

      matchedModels.sort(
        (left, right) =>
          scoreModelCandidate(right, parsed.rawFilter) -
          scoreModelCandidate(left, parsed.rawFilter),
      );

      const limit =
        parsed.namespace === "all"
          ? COMPOSER_MODEL_MENTION_LIMIT
          : COMPOSER_MODEL_MENTION_LIMIT * 2;
      for (const candidate of matchedModels.slice(0, limit)) {
        const effectiveModifier =
          parsed.namespace === "worktree_model" ? "worktree" : parsed.modifier;
        const value = `${candidate.provider}/${candidate.model.id}`;
        const token = formatComposerTargetMentionToken({
          kind: "model",
          value,
          modifier: effectiveModifier,
        });
        const label = `@${candidate.model.label || candidate.model.id}`;
        const matches = findHighlightRanges(parsed.rawFilter, label.slice(1)).map((range) => ({
          start: range.start + 1,
          length: range.length,
        }));
        results.push({
          type: "target_mention",
          id: `mention:model:${value}:${effectiveModifier ?? "default"}`,
          label,
          labelMatches: matches,
          argumentHint: effectiveModifier ? `+${effectiveModifier}` : candidate.provider,
          icon: "plugin",
          description: [candidate.providerLabel, candidate.model.description ?? candidate.model.id]
            .filter(Boolean)
            .join(" · "),
          tag: effectiveModifier === "worktree" ? "Worktree" : "Model",
          token,
          mention: input.mention,
        });
      }
    }
  }

  return results;
}

function modelCandidates(input: MentionInput, parsed: ParsedMentionQuery) {
  const candidates: SearchableProviderModel[] = [];
  for (const providerEntry of input.providerEntries ?? []) {
    if (!providerEntry.enabled || providerEntry.status === "unavailable") continue;
    const shownSet = new Set(providerEntry.shownModels ?? []);
    const providerLabel = providerEntry.label?.trim() || providerEntry.provider;
    for (const model of providerEntry.models ?? []) {
      if (model.isSelectable === false) continue;
      if (!parsed.rawFilter.trim() && model.legacy) continue;
      candidates.push({
        provider: providerEntry.provider,
        providerLabel,
        model,
        isShown: shownSet.has(model.id),
      });
    }
  }

  return candidates;
}
