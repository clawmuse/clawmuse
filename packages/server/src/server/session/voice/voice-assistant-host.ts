import { createHash } from "node:crypto";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentSnapshotPayload } from "../../messages.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentTimelineItem } from "../../agent/agent-sdk-types.js";
import { curateAgentActivity } from "../../agent/activity-curator.js";
import type { AssistantTask, AssistantTaskDetail, VoiceAssistantHost } from "./voice-assistant.js";

interface Options {
  listAgents(): Promise<AgentSnapshotPayload[]>;
  getAgent(agentId: string): Promise<AgentSnapshotPayload | null>;
  assertPermission(permission: "workspace.read" | "workspace.write"): void;
  manager: Pick<AgentManager, "readAgentActivity" | "getLastAssistantMessage" | "subscribe">;
  sendMessage(agentId: string, message: string): Promise<void>;
  archive(
    agentId: string,
    expectedUpdatedAt: string,
    signal?: AbortSignal,
  ): Promise<{ agentId: string; archivedAt: string }>;
}

function excerpt(text: string, limit: number, marker = "\n[…]\n"): string {
  if (text.length <= limit) return text;
  const head = Math.floor((limit - marker.length) / 2);
  return text.slice(0, head) + marker + text.slice(-(limit - marker.length - head));
}

function priorExchanges(activity: AgentTimelineItem[], lastUserIndex: number) {
  const maxTurns = 3;
  const replyShare = 1800;
  const turns: NonNullable<AssistantTaskDetail["previousTurns"]> = [];
  let spare = maxTurns * replyShare;
  let reply: string | null = null;
  for (let index = lastUserIndex - 1; index >= 0 && turns.length < maxTurns; index--) {
    const item = activity[index]!;
    if (item.type === "assistant_message" && reply === null) {
      reply = item.text;
    } else if (item.type === "user_message") {
      turns.unshift({ request: excerpt(item.text, 1000), reply });
      spare -= Math.min(reply?.length ?? 0, replyShare);
      reply = null;
    }
  }
  // Short or absent replies leave room for the preceding report the user is referring to.
  for (const turn of turns.toReversed()) {
    if (!turn.reply || turn.reply.length <= replyShare) continue;
    const extra = Math.min(spare, turn.reply.length - replyShare);
    turn.reply = excerpt(turn.reply, replyShare + extra, "\n[… middle omitted …]\n");
    spare -= extra;
  }
  return turns;
}

function taskFromSnapshot(agent: AgentSnapshotPayload): AssistantTask {
  return {
    id: agent.id,
    title: agent.title ?? agent.id,
    status: agent.status,
    attention: agent.requiresAttention ? (agent.attentionReason ?? null) : null,
    updatedAt: agent.updatedAt,
    workspaceId: agent.workspaceId,
    cwd: agent.cwd,
    parentAgentId: getParentAgentIdFromLabels(agent.labels),
  };
}

export function createVoiceAssistantTaskHost(
  options: Options,
): Omit<VoiceAssistantHost, "createTask"> {
  async function requireTask(agentId: string) {
    options.assertPermission("workspace.read");
    const agent = await options.getAgent(agentId);
    if (!agent || agent.internal || agent.archivedAt) throw new Error("Task is unavailable");
    return agent;
  }

  async function getTask(agentId: string): Promise<AssistantTaskDetail> {
    const agent = await requireTask(agentId);
    const activity = await options.manager.readAgentActivity(agentId, 30);
    let lastMessage = await options.manager.getLastAssistantMessage(agentId);
    const lastUserIndex = activity.findLastIndex((item) => item.type === "user_message");
    const lastAssistantIndex = activity.findLastIndex((item) => item.type === "assistant_message");
    // A history-only provider reader does not populate the live timeline cache.
    const lastAssistant = activity[lastAssistantIndex];
    if (!lastMessage && lastAssistant?.type === "assistant_message")
      lastMessage = lastAssistant.text;
    const lastUser = activity[lastUserIndex];
    const previousUserIndex = activity.findLastIndex(
      (item, index) => index < lastUserIndex && item.type === "user_message",
    );
    const previousUser = activity[previousUserIndex];
    const previousRequest =
      previousUser?.type === "user_message"
        ? `[Previous user request] ${excerpt(previousUser.text, 1600)}\n`
        : "";
    const olderActivity = activity.filter(
      (_, index) =>
        index !== lastUserIndex && index !== previousUserIndex && index !== lastAssistantIndex,
    );
    const recentActivity =
      previousRequest +
      curateAgentActivity(olderActivity, {
        labelAssistantMessages: true,
        includeKinds: [
          "assistant_message",
          "user_message",
          "tool_call",
          "todo",
          "error",
          "compaction",
        ],
        includeExternalToolInput: false,
      }).slice(previousRequest.length - 4000);
    const result = {
      ...taskFromSnapshot(agent),
      previousTurns: priorExchanges(activity, lastUserIndex),
      updatedAt: agent.updatedAt,
      lastMessage: lastMessage?.slice(-8000) ?? null,
      ...(lastMessage && lastMessage.length > 8000
        ? { latestReplyOpening: lastMessage.slice(0, Math.min(2000, lastMessage.length - 8000)) }
        : {}),
      recentActivity,
      lastUserMessage: lastUser?.type === "user_message" ? excerpt(lastUser.text, 4000) : null,
      awaitingAgentReply: lastUserIndex > lastAssistantIndex,
      error: agent.lastError?.slice(0, 1000) ?? null,
      pendingPermissions: agent.pendingPermissions.map((request) => ({
        id: request.id,
        kind: request.kind,
      })),
      providerUnavailable: agent.providerUnavailable === true,
    };
    return {
      ...result,
      revision: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
    };
  }

  return {
    listTasks: async () => {
      options.assertPermission("workspace.read");
      const agents = await options.listAgents();
      return agents
        .filter((agent) => !agent.internal && !agent.archivedAt)
        .map(taskFromSnapshot)
        .sort((a, b) => {
          const priority = (task: AssistantTask) => {
            if (task.attention === "permission" || task.status === "error") return 0;
            return task.status === "running" ? 1 : 2;
          };
          return (
            priority(a) - priority(b) ||
            (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
            a.id.localeCompare(b.id)
          );
        });
    },
    getTask,
    subscribeTasks: (listener) =>
      options.manager.subscribe((event) => {
        if (
          event.type === "agent_state" ||
          event.type === "agent_removed" ||
          event.type === "provider_subagent" ||
          event.type === "timeline_replacement"
        )
          listener();
      }),
    sendTaskMessage: async (agentId, message) => {
      options.assertPermission("workspace.write");
      const agent = await requireTask(agentId);
      if (agent.pendingPermissions.length || agent.attentionReason === "permission") {
        throw new Error("This task needs permission. Review it in the app before continuing.");
      }
      await options.sendMessage(agentId, message);
    },
    archiveTask: async (agentId, revision, completionEvidence, signal) => {
      options.assertPermission("workspace.write");
      const task = await getTask(agentId);
      if (task.revision !== revision) throw new Error("Task changed since review; read it again");
      if (!task.lastMessage?.includes(completionEvidence)) {
        throw new Error("Completion evidence must quote the task's latest assistant reply");
      }
      if (
        (task.status !== "idle" && task.status !== "closed") ||
        task.pendingPermissions.length ||
        task.awaitingAgentReply ||
        task.attention === "permission" ||
        task.attention === "error" ||
        task.error
      ) {
        throw new Error("Task is not ready to archive; report what still needs attention");
      }
      options.assertPermission("workspace.write");
      signal?.throwIfAborted();
      return options.archive(agentId, task.updatedAt, signal);
    },
  };
}
