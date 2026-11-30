import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  evolutionCardSchema,
  evolutionRevisionSchema,
  evolutionRuleSchema,
  evolutionSkillDraftSchema,
  feedbackEventSchema,
  isTriageOpenCard,
  type ActiveEvolutionJob,
  type EvolutionCard,
  type EvolutionMetrics,
  type EvolutionRevision,
  type EvolutionRule,
  type EvolutionSnapshot,
  type FeedbackEvent,
  type ProjectSummary,
} from "../shared/contracts.js";

const MAX_CARDS = 200;
const MAX_RULES = 200;
const MAX_SKILLS = 50;
const MAX_REVISIONS = 40;
const MAX_FEEDBACK_EVENTS = 300;

const persistedStateSchema = z.object({
  version: z.literal(1).default(1),
  revision: z.number().int().min(0).default(0),
  cards: z.array(evolutionCardSchema).default([]),
  rules: z.array(evolutionRuleSchema).default([]),
  skills: z.array(evolutionSkillDraftSchema).default([]),
  revisions: z.array(evolutionRevisionSchema).default([]),
  feedbackEvents: z.array(feedbackEventSchema).default([]),
  lastDogfoodByProject: z.record(z.string(), z.number()).default({}),
  autoReworksTriggered: z.number().int().min(0).default(0),
  lastDreamAt: z.number().nullable().default(null),
  eventsSinceLastDream: z.number().int().min(0).default(0),
});

export type PersistedEvolutionState = z.output<typeof persistedStateSchema>;

function emptyState(): PersistedEvolutionState {
  return {
    version: 1,
    revision: 0,
    cards: [],
    rules: [],
    skills: [],
    revisions: [],
    feedbackEvents: [],
    lastDogfoodByProject: {},
    autoReworksTriggered: 0,
    lastDreamAt: null,
    eventsSinceLastDream: 0,
  };
}

function normalizeTitle(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function severityRank(severity: EvolutionCard["severity"]): number {
  switch (severity) {
    case "blocker":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    case "low":
      return 3;
  }
}

function statusRank(status: EvolutionCard["status"]): number {
  switch (status) {
    case "pending":
      return 0;
    case "reworking":
      return 1;
    case "dispatched":
      return 2;
    case "accepted":
      return 3;
    case "discarded":
      return 4;
  }
}

export interface EvolutionStateChange {
  revision: number;
  pendingCount: number;
}

export class EvolutionStore {
  private state: PersistedEvolutionState = emptyState();
  private loaded = false;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(change: EvolutionStateChange) => void>();

  constructor(private readonly filePath: string) {}

  async load(): Promise<PersistedEvolutionState> {
    if (this.loaded) return this.state;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = persistedStateSchema.safeParse(JSON.parse(raw));
      this.state = parsed.success ? parsed.data : emptyState();
    } catch {
      this.state = emptyState();
    }
    this.loaded = true;
    return this.state;
  }

  subscribe(listener: (change: EvolutionStateChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(): void {
    const pendingCount = this.state.cards.filter(isTriageOpenCard).length;
    const payload: EvolutionStateChange = {
      revision: this.state.revision,
      pendingCount,
    };
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch {
        // Listener isolation
      }
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = join(dirname(this.filePath), `.state-${randomUUID()}.tmp`);
    await writeFile(tempPath, JSON.stringify(this.state, null, 2), "utf8");
    await rename(tempPath, this.filePath);
  }

  async mutate<Result>(
    updater: (state: PersistedEvolutionState) => Result | Promise<Result>,
  ): Promise<Result> {
    const run = this.writeQueue.then(async () => {
      await this.load();
      const result = await updater(this.state);
      this.state.revision += 1;
      this.trimBounds();
      await this.persist();
      this.emitChange();
      return result;
    });
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private trimBounds(): void {
    if (this.state.cards.length > MAX_CARDS) {
      const sorted = [...this.state.cards].sort((a, b) => {
        const s = statusRank(a.status) - statusRank(b.status);
        if (s !== 0) return s;
        return b.updatedAt - a.updatedAt;
      });
      this.state.cards = sorted.slice(0, MAX_CARDS);
    }
    if (this.state.rules.length > MAX_RULES) {
      this.state.rules = this.state.rules.slice(0, MAX_RULES);
    }
    if (this.state.skills.length > MAX_SKILLS) {
      this.state.skills = this.state.skills.slice(0, MAX_SKILLS);
    }
    if (this.state.revisions.length > MAX_REVISIONS) {
      this.state.revisions = this.state.revisions.slice(0, MAX_REVISIONS);
    }
    if (this.state.feedbackEvents.length > MAX_FEEDBACK_EVENTS) {
      this.state.feedbackEvents = this.state.feedbackEvents.slice(0, MAX_FEEDBACK_EVENTS);
    }
  }

  recordRevisionLocked(state: PersistedEvolutionState, reason: string): EvolutionRevision {
    const snapshot: EvolutionRevision = {
      id: randomUUID(),
      reason,
      createdAt: Date.now(),
      ruleCount: state.rules.length,
      rulesSnapshot: state.rules.map((rule) => ({ ...rule })),
    };
    state.revisions.unshift(snapshot);
    return snapshot;
  }

  recordFeedbackLocked(
    state: PersistedEvolutionState,
    event: Omit<FeedbackEvent, "id" | "createdAt">,
  ): FeedbackEvent {
    const created: FeedbackEvent = {
      ...event,
      id: randomUUID(),
      createdAt: Date.now(),
    };
    state.feedbackEvents.unshift(created);
    state.eventsSinceLastDream += 1;
    return created;
  }

  async getState(): Promise<PersistedEvolutionState> {
    await this.load();
    return this.state;
  }

  async getActiveRulesForProject(projectKey: string, limit: number): Promise<EvolutionRule[]> {
    await this.load();
    const matched = this.state.rules.filter(
      (rule) => rule.enabled && (rule.scope === "global" || rule.projectKey === projectKey),
    );
    // Project rules first, then global rules, most recently updated first.
    matched.sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === "project" ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return matched.slice(0, limit);
  }

  async incrementRuleHits(ruleIds: readonly string[]): Promise<void> {
    if (ruleIds.length === 0) return;
    const idSet = new Set(ruleIds);
    await this.mutate((state) => {
      for (const rule of state.rules) {
        if (idSet.has(rule.id)) {
          rule.hitCount += 1;
        }
      }
    });
  }

  async upsertReviewCard(
    input: Omit<EvolutionCard, "id" | "createdAt" | "updatedAt"> & { id?: string },
  ): Promise<EvolutionCard> {
    return this.mutate((state) => {
      const now = Date.now();
      const existing =
        (input.id ? state.cards.find((card) => card.id === input.id) : undefined) ??
        (input.sourceAgentId
          ? state.cards.find(
              (card) =>
                card.kind === "review" &&
                card.sourceAgentId === input.sourceAgentId &&
                (card.status === "pending" || card.status === "reworking"),
            )
          : undefined) ??
        (input.workspaceId
          ? state.cards.find(
              (card) =>
                card.kind === "review" &&
                card.workspaceId === input.workspaceId &&
                (card.status === "pending" || card.status === "reworking"),
            )
          : undefined);
      if (existing) {
        const preservedCritic =
          input.critic ?? ((existing.critic?.autoReworkCount ?? 0) > 0 ? existing.critic : null);
        Object.assign(existing, {
          ...input,
          critic: preservedCritic,
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: now,
        });
        return existing;
      }
      const created: EvolutionCard = {
        ...input,
        id: input.id ?? randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      state.cards.unshift(created);
      return created;
    });
  }

  async addFindings(
    projectKey: string,
    projectName: string,
    findings: readonly Omit<
      EvolutionCard,
      | "id"
      | "kind"
      | "status"
      | "projectKey"
      | "projectName"
      | "createdAt"
      | "updatedAt"
      | "dispatchedAgentId"
      | "discardReason"
      | "discardNote"
      | "critic"
      | "proposedRule"
    >[],
  ): Promise<{ created: EvolutionCard[]; skipped: number }> {
    return this.mutate((state) => {
      const existingTitles = new Set(
        state.cards
          .filter((card) => card.projectKey === projectKey && card.kind === "finding")
          .map((card) => normalizeTitle(card.title)),
      );
      const now = Date.now();
      const created: EvolutionCard[] = [];
      let skipped = 0;
      for (const item of findings) {
        const key = normalizeTitle(item.title);
        if (!key || existingTitles.has(key)) {
          skipped += 1;
          continue;
        }
        existingTitles.add(key);
        const card: EvolutionCard = {
          ...item,
          id: randomUUID(),
          kind: "finding",
          status: "pending",
          projectKey,
          projectName,
          dispatchedAgentId: null,
          discardReason: null,
          discardNote: null,
          critic: null,
          proposedRule: null,
          createdAt: now,
          updatedAt: now,
        };
        state.cards.unshift(card);
        created.push(card);
      }
      state.lastDogfoodByProject[projectKey] = now;
      return { created, skipped };
    });
  }

  async buildSnapshot(input: {
    projectKey?: string;
    knownProjects: readonly { projectKey: string; projectName: string; rootPath: string }[];
    activeJobs: readonly ActiveEvolutionJob[];
  }): Promise<EvolutionSnapshot> {
    await this.load();
    const filterKey = input.projectKey?.trim() || null;
    const allCards = [...this.state.cards].sort((a, b) => {
      const st = statusRank(a.status) - statusRank(b.status);
      if (st !== 0) return st;
      const sev = severityRank(a.severity) - severityRank(b.severity);
      if (sev !== 0) return sev;
      return b.updatedAt - a.updatedAt;
    });
    const cards = filterKey ? allCards.filter((card) => card.projectKey === filterKey) : allCards;
    const rules = filterKey
      ? this.state.rules.filter((rule) => rule.scope === "global" || rule.projectKey === filterKey)
      : [...this.state.rules];
    const skills = filterKey
      ? this.state.skills.filter((skill) => !skill.projectKey || skill.projectKey === filterKey)
      : [...this.state.skills];

    const projectMap = new Map<string, ProjectSummary>();
    for (const project of input.knownProjects) {
      projectMap.set(project.projectKey, {
        projectKey: project.projectKey,
        projectName: project.projectName,
        rootPath: project.rootPath,
        pendingCount: 0,
        activeRuleCount: 0,
        lastDogfoodAt: this.state.lastDogfoodByProject[project.projectKey] ?? null,
      });
    }
    for (const card of this.state.cards) {
      if (!projectMap.has(card.projectKey)) {
        projectMap.set(card.projectKey, {
          projectKey: card.projectKey,
          projectName: card.projectName,
          rootPath: card.projectKey,
          pendingCount: 0,
          activeRuleCount: 0,
          lastDogfoodAt: this.state.lastDogfoodByProject[card.projectKey] ?? null,
        });
      }
      if (isTriageOpenCard(card)) {
        const entry = projectMap.get(card.projectKey);
        if (entry) entry.pendingCount += 1;
      }
    }
    for (const rule of this.state.rules) {
      if (!rule.enabled || !rule.projectKey) continue;
      const entry = projectMap.get(rule.projectKey);
      if (entry) entry.activeRuleCount += 1;
    }

    const criticPassCount = this.state.feedbackEvents.filter(
      (event) => event.kind === "critic_pass",
    ).length;
    const criticFailCount = this.state.feedbackEvents.filter(
      (event) => event.kind === "critic_fail",
    ).length;
    const criticTotal = criticPassCount + criticFailCount;

    const findingAcceptedCount = this.state.feedbackEvents.filter(
      (event) => event.kind === "accept_finding",
    ).length;
    const findingDiscardedCount = this.state.feedbackEvents.filter(
      (event) => event.kind === "discard_finding",
    ).length;
    const findingTotal = findingAcceptedCount + findingDiscardedCount;

    const metrics: EvolutionMetrics = {
      pendingCount: this.state.cards.filter(isTriageOpenCard).length,
      reworkingCount: this.state.cards.filter((card) => card.status === "reworking").length,
      activeRuleCount: this.state.rules.filter((rule) => rule.enabled).length,
      totalRuleInjections: this.state.rules.reduce((sum, rule) => sum + rule.hitCount, 0),
      criticPassCount,
      criticFailCount,
      criticPassRate: criticTotal > 0 ? Math.round((criticPassCount / criticTotal) * 100) : null,
      findingAcceptedCount,
      findingDiscardedCount,
      findingAcceptRate:
        findingTotal > 0 ? Math.round((findingAcceptedCount / findingTotal) * 100) : null,
      autoReworksTriggered: this.state.autoReworksTriggered,
      lastDreamAt: this.state.lastDreamAt,
    };

    return {
      revision: this.state.revision,
      cards,
      rules,
      skills,
      revisions: this.state.revisions,
      metrics,
      projects: [...projectMap.values()].sort((a, b) => a.projectName.localeCompare(b.projectName)),
      activeJobs: [...input.activeJobs],
    };
  }
}
