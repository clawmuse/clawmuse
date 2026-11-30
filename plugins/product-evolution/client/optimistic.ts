import {
  isTriageOpenCard,
  type ActiveEvolutionJob,
  type EvolutionCard,
  type EvolutionCardKind,
  type EvolutionCardStatus,
  type EvolutionSnapshot,
} from "../shared/contracts.js";
import type { CardDecisionPayload } from "./triage-detail.js";

function resolveNextCardStatus(action: CardDecisionPayload["action"]): EvolutionCardStatus {
  switch (action) {
    case "dispatch":
      return "dispatched";
    case "accept":
      return "accepted";
    case "discard":
      return "discarded";
    case "rework":
    case "resume":
      return "reworking";
  }
}

function truncateJobLabel(title: string, maxLength = 28): string {
  const trimmed = title.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1)}…`;
}

function applyStatusDelta(
  snapshot: EvolutionSnapshot,
  projectKey: string,
  cardKind: EvolutionCardKind,
  previousStatus: EvolutionCardStatus,
  nextStatus: EvolutionCardStatus,
  cards: EvolutionCard[],
  activeJobs: ActiveEvolutionJob[],
): EvolutionSnapshot {
  const wasOpen = isTriageOpenCard({ kind: cardKind, status: previousStatus });
  const isOpen = isTriageOpenCard({ kind: cardKind, status: nextStatus });
  const pendingDelta = (isOpen ? 1 : 0) - (wasOpen ? 1 : 0);
  const reworkingDelta =
    (nextStatus === "reworking" ? 1 : 0) - (previousStatus === "reworking" ? 1 : 0);

  return {
    ...snapshot,
    cards,
    activeJobs,
    metrics: {
      ...snapshot.metrics,
      pendingCount: Math.max(0, snapshot.metrics.pendingCount + pendingDelta),
      reworkingCount: Math.max(0, snapshot.metrics.reworkingCount + reworkingDelta),
    },
    projects:
      pendingDelta === 0
        ? snapshot.projects
        : snapshot.projects.map((project) =>
            project.projectKey === projectKey
              ? { ...project, pendingCount: Math.max(0, project.pendingCount + pendingDelta) }
              : project,
          ),
  };
}

export function applyOptimisticCardDecision(
  snapshot: EvolutionSnapshot,
  payload: CardDecisionPayload,
  optimisticJobId: string | null,
  now = Date.now(),
): EvolutionSnapshot {
  const index = snapshot.cards.findIndex((card) => card.id === payload.cardId);
  if (index === -1) return snapshot;

  const previous = snapshot.cards[index]!;
  const nextStatus = resolveNextCardStatus(payload.action);
  const updatedCard: EvolutionCard = {
    ...previous,
    status: nextStatus,
    updatedAt: now,
    ...(payload.action === "discard"
      ? {
          discardReason: payload.discardReason ?? "low_value",
          discardNote: payload.discardNote ?? previous.discardNote,
        }
      : {}),
  };

  const nextCards = snapshot.cards.slice();
  nextCards[index] = updatedCard;

  let nextActiveJobs = snapshot.activeJobs;
  if (
    (payload.action === "dispatch" || payload.action === "resume") &&
    optimisticJobId &&
    !snapshot.activeJobs.some((job) => job.id === optimisticJobId)
  ) {
    const cleanTitle = previous.title.replace(/^已修复\s*·\s*/, "");
    nextActiveJobs = [
      {
        id: optimisticJobId,
        kind: payload.action === "dispatch" ? "dispatch" : "deliver",
        label: `${payload.action === "dispatch" ? "开分支修复" : "继续修并合入"} · ${truncateJobLabel(cleanTitle)}`,
        projectKey: previous.projectKey,
        startedAt: now,
      },
      ...snapshot.activeJobs,
    ];
  }

  return applyStatusDelta(
    snapshot,
    previous.projectKey,
    previous.kind,
    previous.status,
    nextStatus,
    nextCards,
    nextActiveJobs,
  );
}

export function revertOptimisticCardDecision(
  snapshot: EvolutionSnapshot,
  previousCard: EvolutionCard,
  optimisticJobId: string | null,
): EvolutionSnapshot {
  const index = snapshot.cards.findIndex((card) => card.id === previousCard.id);
  const nextActiveJobs = optimisticJobId
    ? snapshot.activeJobs.filter((job) => job.id !== optimisticJobId)
    : snapshot.activeJobs;

  if (index === -1) {
    return nextActiveJobs === snapshot.activeJobs
      ? snapshot
      : { ...snapshot, activeJobs: nextActiveJobs };
  }

  const current = snapshot.cards[index]!;
  const nextCards = snapshot.cards.slice();
  nextCards[index] = previousCard;

  return applyStatusDelta(
    snapshot,
    previousCard.projectKey,
    previousCard.kind,
    current.status,
    previousCard.status,
    nextCards,
    nextActiveJobs,
  );
}
