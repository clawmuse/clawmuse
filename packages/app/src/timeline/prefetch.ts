import type { Agent } from "@/stores/session-store";

export const MAX_PREFETCH_AGENTS = 8;
export const MAX_RECENT_CLOSED_PREFETCH_AGENTS = 4;
export const RECENT_CLOSED_PREFETCH_WINDOW_MS = 48 * 60 * 60 * 1_000;
export const RUNNING_PREFETCH_REFRESH_MS = 30_000;
export const PREFETCH_SCHEDULE_DELAY_MS = 150;
export const PREFETCH_INITIAL_RETRY_MS = 5_000;
export const PREFETCH_MAX_RETRY_MS = 60_000;

interface RankedCandidate {
  agent: Agent;
  tier: 0 | 1 | 2 | 3;
  activityMs: number;
}

function getAgentActivityMs(agent: Agent): number {
  const updatedMs = agent.updatedAt.getTime();
  const lastActivityMs = agent.lastActivityAt.getTime();
  const lastUserMs = agent.lastUserMessageAt ? agent.lastUserMessageAt.getTime() : 0;
  return Math.max(updatedMs, lastActivityMs, lastUserMs);
}

function isAgentActivelyRunning(agent: Agent): boolean {
  return (
    agent.status === "running" || agent.status === "initializing" || agent.turn.phase === "open"
  );
}

export function buildAgentPrefetchStamp(agent: Agent): string {
  const turnKey = agent.turn.phase === "open" ? (agent.turn.turnId ?? "open") : "idle";
  const userMs = agent.lastUserMessageAt ? agent.lastUserMessageAt.getTime() : 0;
  return [
    agent.status,
    agent.turn.phase,
    turnKey,
    agent.updatedAt.getTime(),
    agent.lastActivityAt.getTime(),
    userMs,
    agent.requiresAttention ? "1" : "0",
  ].join(":");
}

export function selectTimelinePrefetchCandidates(input: {
  agents: ReadonlyMap<string, Agent>;
  nowMs: number;
}): Agent[] {
  const ranked: RankedCandidate[] = [];
  for (const agent of input.agents.values()) {
    const isArchived = agent.archivedAt !== null && agent.archivedAt !== undefined;
    if (isArchived || agent.background === true || agent.parentAgentId !== null) {
      continue;
    }
    const activityMs = getAgentActivityMs(agent);
    if (isAgentActivelyRunning(agent)) {
      ranked.push({ agent, tier: 0, activityMs });
      continue;
    }
    if (agent.requiresAttention === true) {
      ranked.push({ agent, tier: 1, activityMs });
      continue;
    }
    if (agent.status !== "closed") {
      ranked.push({ agent, tier: 2, activityMs });
      continue;
    }
    if (input.nowMs - activityMs <= RECENT_CLOSED_PREFETCH_WINDOW_MS) {
      ranked.push({ agent, tier: 3, activityMs });
    }
  }

  ranked.sort((left, right) => {
    if (left.tier !== right.tier) return left.tier - right.tier;
    if (left.activityMs !== right.activityMs) return right.activityMs - left.activityMs;
    return left.agent.id.localeCompare(right.agent.id);
  });

  const selected: Agent[] = [];
  let closedCount = 0;
  for (const entry of ranked) {
    if (selected.length >= MAX_PREFETCH_AGENTS) break;
    if (entry.tier === 3) {
      if (closedCount >= MAX_RECENT_CLOSED_PREFETCH_AGENTS) continue;
      closedCount += 1;
    }
    selected.push(entry.agent);
  }
  return selected;
}

export interface TimelinePrefetchPorts {
  readAgents(): { hasHydrated: boolean; agents: ReadonlyMap<string, Agent> };
  isAgentDemanded(agentId: string): boolean;
  hasPendingVisibleCatchUp(): boolean;
  prepare(agentId: string): Promise<void>;
  isClosedAgentCacheCurrent(agent: Agent): boolean;
  prefetch(agentId: string): Promise<void>;
  reportError?(error: unknown): void;
  now?(): number;
}

export interface TimelinePrefetch {
  notifyDirectoryChanged(): void;
  notifySyncChanged(): void;
  setActive(active: boolean): void;
  setConnected(connected: boolean): void;
  dispose(): void;
}

interface CompletedPrefetchRecord {
  stamp: string;
  completedAtMs: number;
}

interface FailedPrefetchRecord {
  stamp: string;
  delayMs: number;
  retryAtMs: number;
}

export function createTimelinePrefetch(ports: TimelinePrefetchPorts): TimelinePrefetch {
  const now = () => (ports.now ? ports.now() : Date.now());
  const completed = new Map<string, CompletedPrefetchRecord>();
  const failed = new Map<string, FailedPrefetchRecord>();
  let active = true;
  let connected = false;
  let disposed = false;
  let runningLoop = false;
  let rerunRequested = false;
  let scheduleTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeupTimer: ReturnType<typeof setTimeout> | null = null;

  function clearScheduleTimer(): void {
    if (!scheduleTimer) return;
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
  }

  function clearWakeupTimer(): void {
    if (!wakeupTimer) return;
    clearTimeout(wakeupTimer);
    wakeupTimer = null;
  }

  function canRun(): boolean {
    if (disposed || !active || !connected) return false;
    if (ports.hasPendingVisibleCatchUp()) return false;
    return ports.readAgents().hasHydrated;
  }

  function scheduleWakeup(delayMs: number): void {
    clearWakeupTimer();
    if (disposed || !active || !connected) return;
    const boundedDelay = Math.max(delayMs, PREFETCH_SCHEDULE_DELAY_MS);
    wakeupTimer = setTimeout(() => {
      wakeupTimer = null;
      requestRun(0);
    }, boundedDelay);
  }

  function findNextActionableAgent(
    candidates: readonly Agent[],
    nowMs: number,
  ): { agent: Agent | null; nextWakeupDelayMs: number | null } {
    let nextWakeupDelayMs: number | null = null;
    const noteWakeup = (delayMs: number) => {
      if (nextWakeupDelayMs === null || delayMs < nextWakeupDelayMs) {
        nextWakeupDelayMs = delayMs;
      }
    };

    for (const agent of candidates) {
      if (ports.isAgentDemanded(agent.id)) continue;
      const stamp = buildAgentPrefetchStamp(agent);
      const failure = failed.get(agent.id);
      if (failure) {
        if (failure.stamp !== stamp) {
          failed.delete(agent.id);
        } else if (nowMs < failure.retryAtMs) {
          noteWakeup(failure.retryAtMs - nowMs);
          continue;
        }
      }

      const previous = completed.get(agent.id);
      if (!previous || previous.stamp !== stamp) {
        return { agent, nextWakeupDelayMs };
      }

      if (isAgentActivelyRunning(agent)) {
        const elapsed = nowMs - previous.completedAtMs;
        if (elapsed >= RUNNING_PREFETCH_REFRESH_MS) {
          return { agent, nextWakeupDelayMs };
        }
        noteWakeup(RUNNING_PREFETCH_REFRESH_MS - elapsed);
      }
    }

    return { agent: null, nextWakeupDelayMs };
  }

  async function runLoop(): Promise<void> {
    if (runningLoop) {
      rerunRequested = true;
      return;
    }
    runningLoop = true;
    clearWakeupTimer();

    try {
      while (canRun()) {
        rerunRequested = false;

        const currentNow = now();
        const { agents } = ports.readAgents();
        const candidates = selectTimelinePrefetchCandidates({ agents, nowMs: currentNow });
        const { agent, nextWakeupDelayMs } = findNextActionableAgent(candidates, currentNow);

        if (!agent) {
          if (nextWakeupDelayMs !== null) scheduleWakeup(nextWakeupDelayMs);
          return;
        }

        const stamp = buildAgentPrefetchStamp(agent);
        try {
          await ports.prepare(agent.id);
          if (!canRun()) return;
          if (ports.isAgentDemanded(agent.id)) continue;

          const skipNetworkFetch =
            agent.status === "closed" &&
            !agent.requiresAttention &&
            ports.isClosedAgentCacheCurrent(agent);
          if (!skipNetworkFetch) {
            await ports.prefetch(agent.id);
          }
          completed.set(agent.id, { stamp, completedAtMs: now() });
          failed.delete(agent.id);
        } catch (error) {
          const prevFailure = failed.get(agent.id);
          const nextDelay =
            prevFailure && prevFailure.stamp === stamp
              ? Math.min(prevFailure.delayMs * 2, PREFETCH_MAX_RETRY_MS)
              : PREFETCH_INITIAL_RETRY_MS;
          failed.set(agent.id, {
            stamp,
            delayMs: nextDelay,
            retryAtMs: now() + nextDelay,
          });
          ports.reportError?.(error);
        }
      }
    } finally {
      runningLoop = false;
      if (rerunRequested && canRun()) {
        requestRun(0);
      }
    }
  }

  function requestRun(delayMs = PREFETCH_SCHEDULE_DELAY_MS): void {
    if (disposed || !active || !connected) return;
    if (runningLoop) {
      rerunRequested = true;
      return;
    }
    if (delayMs <= 0) {
      clearScheduleTimer();
      void runLoop();
      return;
    }
    if (scheduleTimer) return;
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null;
      void runLoop();
    }, delayMs);
  }

  return {
    notifyDirectoryChanged() {
      requestRun(PREFETCH_SCHEDULE_DELAY_MS);
    },
    notifySyncChanged() {
      if (!canRun()) return;
      requestRun(PREFETCH_SCHEDULE_DELAY_MS);
    },
    setActive(nextActive) {
      if (active === nextActive) return;
      active = nextActive;
      if (!active) {
        clearScheduleTimer();
        clearWakeupTimer();
        return;
      }
      requestRun(PREFETCH_SCHEDULE_DELAY_MS);
    },
    setConnected(nextConnected) {
      if (connected === nextConnected) return;
      connected = nextConnected;
      if (!connected) {
        clearScheduleTimer();
        clearWakeupTimer();
        return;
      }
      failed.clear();
      requestRun(PREFETCH_SCHEDULE_DELAY_MS);
    },
    dispose() {
      disposed = true;
      clearScheduleTimer();
      clearWakeupTimer();
      completed.clear();
      failed.clear();
    },
  };
}
