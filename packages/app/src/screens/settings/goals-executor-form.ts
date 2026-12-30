import type {
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
  MutableGoalsConfig,
  MutableGoalsConfigPatch,
} from "@getpaseo/protocol/messages";
import { joinGoalAgent } from "@/clawmuse-status/goals/target";

export type GoalsExecutorSaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "error"; message: string };

export interface GoalsExecutorFormState {
  enabled: boolean;
  planner: string;
  executor: string;
  verifierAgent: string | null;
  isolation: "local" | "worktree";
  maxConcurrentRuns: number;
  save: GoalsExecutorSaveState;
}

export const GOALS_MIN_CONCURRENT_RUNS = 1;
export const GOALS_MAX_CONCURRENT_RUNS = 8;

const DEFAULT_GOALS_CONFIG: MutableGoalsConfig = {
  enabled: false,
  planner: "claude",
  executor: "claude",
  verifierAgent: null,
  isolation: "worktree",
  maxConcurrentRuns: 1,
};

function normalizeGoalsConfig(settings: MutableGoalsConfig | undefined): MutableGoalsConfig {
  const source = settings ?? DEFAULT_GOALS_CONFIG;
  return {
    enabled: source.enabled === true,
    planner: source.planner?.trim() || DEFAULT_GOALS_CONFIG.planner,
    executor: source.executor?.trim() || DEFAULT_GOALS_CONFIG.executor,
    verifierAgent: source.verifierAgent?.trim() ? source.verifierAgent.trim() : null,
    isolation: source.isolation === "local" ? "local" : "worktree",
    maxConcurrentRuns:
      Number.isInteger(source.maxConcurrentRuns) &&
      source.maxConcurrentRuns >= GOALS_MIN_CONCURRENT_RUNS &&
      source.maxConcurrentRuns <= GOALS_MAX_CONCURRENT_RUNS
        ? source.maxConcurrentRuns
        : DEFAULT_GOALS_CONFIG.maxConcurrentRuns,
  };
}

function toFormState(
  settings: MutableGoalsConfig,
  save: GoalsExecutorSaveState = { status: "idle" },
): GoalsExecutorFormState {
  return {
    enabled: settings.enabled,
    planner: settings.planner,
    executor: settings.executor,
    verifierAgent: settings.verifierAgent ?? null,
    isolation: settings.isolation,
    maxConcurrentRuns: settings.maxConcurrentRuns,
    save,
  };
}

interface GoalsExecutorFormOptions {
  initial: MutableGoalsConfig | undefined;
  patch: (patch: MutableDaemonConfigPatch) => Promise<MutableDaemonConfig | undefined>;
  disconnectedMessage?: string;
}

export function openGoalsExecutorForm(options: GoalsExecutorFormOptions) {
  let saved = normalizeGoalsConfig(options.initial);
  let closed = false;
  const listeners = new Set<() => void>();
  let state = toFormState(saved);

  function publish(next: GoalsExecutorFormState) {
    if (closed) return;
    state = next;
    for (const listener of listeners) {
      listener();
    }
  }

  async function save(patch: MutableGoalsConfigPatch, optimistic: MutableGoalsConfig) {
    if (state.save.status === "saving") return;
    publish(toFormState(optimistic, { status: "saving" }));
    try {
      const response = await options.patch({ goals: patch });
      if (!response) {
        throw new Error(options.disconnectedMessage ?? "Host disconnected");
      }
      saved = normalizeGoalsConfig(response.goals ?? optimistic);
      publish(toFormState(saved, { status: "idle" }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      publish(toFormState(saved, { status: "error", message }));
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    applySettings(settings: MutableGoalsConfig | undefined) {
      if (state.save.status === "saving") return;
      const normalized = normalizeGoalsConfig(settings);
      if (
        normalized.enabled === saved.enabled &&
        normalized.planner === saved.planner &&
        normalized.executor === saved.executor &&
        normalized.verifierAgent === saved.verifierAgent &&
        normalized.isolation === saved.isolation &&
        normalized.maxConcurrentRuns === saved.maxConcurrentRuns
      ) {
        return;
      }
      saved = normalized;
      publish(toFormState(saved, { status: "idle" }));
    },
    setEnabled(enabled: boolean) {
      if (enabled === saved.enabled) return;
      void save({ enabled }, { ...saved, enabled });
    },
    setPlanner(provider: string, model: string) {
      const target = joinGoalAgent(provider, model);
      if (!target || target === saved.planner) return;
      void save({ planner: target }, { ...saved, planner: target });
    },
    setExecutor(provider: string, model: string) {
      const target = joinGoalAgent(provider, model);
      if (!target || target === saved.executor) return;
      void save({ executor: target }, { ...saved, executor: target });
    },
    setVerifierAgent(provider: string, model: string) {
      const target = joinGoalAgent(provider, model);
      if (!target || target === saved.verifierAgent) return;
      void save({ verifierAgent: target }, { ...saved, verifierAgent: target });
    },
    clearVerifierAgent() {
      if (saved.verifierAgent === null) return;
      void save({ verifierAgent: null }, { ...saved, verifierAgent: null });
    },
    setIsolation(isolation: "local" | "worktree") {
      if (isolation === saved.isolation) return;
      void save({ isolation }, { ...saved, isolation });
    },
    setMaxConcurrentRuns(maxConcurrentRuns: number) {
      if (
        !Number.isInteger(maxConcurrentRuns) ||
        maxConcurrentRuns < GOALS_MIN_CONCURRENT_RUNS ||
        maxConcurrentRuns > GOALS_MAX_CONCURRENT_RUNS ||
        maxConcurrentRuns === saved.maxConcurrentRuns
      ) {
        return;
      }
      void save({ maxConcurrentRuns }, { ...saved, maxConcurrentRuns });
    },
    close() {
      closed = true;
      listeners.clear();
    },
  };
}
