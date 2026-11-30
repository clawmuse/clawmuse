import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  actCardRpc,
  captureWorkspaceRpc,
  compoundRuleRpc,
  deleteRuleRpc,
  exportSkillRpc,
  getStateRpc,
  isTriageOpenCard,
  preferences,
  rollbackRevisionRpc,
  runAutoDreamRpc,
  subscribeStateRpc,
  syncRulesToRepoRpc,
  toggleRuleRpc,
  triggerCriticRpc,
  triggerDogfoodRpc,
  upsertRuleRpc,
} from "./shared/contracts.js";
import { createEvolutionEngine } from "./server/engine.js";
import { EvolutionStore } from "./server/store.js";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const statePath = join(
    process.env.PASEO_HOME || join(homedir(), ".paseo"),
    "product-evolution",
    "state.json",
  );
  const store = new EvolutionStore(statePath);
  const reportError = (error: unknown) => console.error("[product-evolution]", error);
  const engine = createEvolutionEngine({
    store,
    settings,
    generateText: server.generateText,
    reportError,
  });

  const stops = [
    server.addHook("agent.open.before", ({ request }) => engine.handleAgentOpenBefore(request)),
    server.addHook("agent.prompt.before", async ({ request }, { paseo }) =>
      engine.handleAgentPromptBefore(request, paseo),
    ),
    server.addHook("agent.turn.after", async (event, { paseo }) => {
      // Detached so the daemon's notification lane is never stalled.
      void engine.handleAgentTurnAfter(event, paseo).catch(reportError);
    }),
  ];

  server.handle(getStateRpc, ({ projectKey }, { paseo }) => engine.getSnapshot(paseo, projectKey));
  server.handle(subscribeStateRpc, async (_input, { push, signal }) => {
    const initial = await store.getState();
    await push({
      revision: initial.revision,
      pendingCount: initial.cards.filter(isTriageOpenCard).length,
      activeJobs: 0,
    });
    const unsubscribe = engine.subscribeLiveUpdates((payload) => {
      void push(payload).catch(() => {});
    });
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    unsubscribe();
  });

  server.handle(actCardRpc, (input, { paseo }) => engine.actCard(paseo, input));
  server.handle(triggerDogfoodRpc, (input, { paseo }) => engine.runDogfood(paseo, input));
  server.handle(triggerCriticRpc, (input, { paseo }) => engine.runCritic(paseo, input));
  server.handle(compoundRuleRpc, (input, { paseo }) => engine.compoundRule(paseo, input));
  server.handle(upsertRuleRpc, (input) => engine.upsertRule(input).then((rule) => ({ rule })));
  server.handle(toggleRuleRpc, ({ ruleId, enabled }) =>
    engine.toggleRule(ruleId, enabled).then((rule) => ({ rule })),
  );
  server.handle(deleteRuleRpc, ({ ruleId }) =>
    engine.deleteRule(ruleId).then((deleted) => ({ deleted })),
  );
  server.handle(syncRulesToRepoRpc, ({ projectKey }) => engine.syncRulesToRepo(projectKey));
  server.handle(runAutoDreamRpc, (input) => engine.runAutoDream(input));
  server.handle(exportSkillRpc, ({ skillId, projectKey }) =>
    engine.exportSkill(skillId, projectKey),
  );
  server.handle(rollbackRevisionRpc, ({ revisionId }) => engine.rollbackRevision(revisionId));
  server.handle(captureWorkspaceRpc, (input, { paseo }) =>
    engine.captureWorkspace(paseo, input).then((card) => ({ card })),
  );

  return () => {
    for (const stop of stops) stop();
    engine.dispose();
  };
}
