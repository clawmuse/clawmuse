import type { Logger } from "pino";

import type { AgentTimelineItem } from "./agent-sdk-types.js";

const DEFAULT_DEDUPE_WINDOW_MS = 60_000;
const MAX_DEDUPE_ENTRIES = 256;
const MAX_REASON_LENGTH = 240;

export interface AgentMcpTimelineTarget {
  getAgent(agentId: string): unknown | null;
  appendTimelineItem(
    agentId: string,
    item: AgentTimelineItem,
  ): Promise<{ seq: number; epoch: string }>;
}

export interface AgentMcpErrorReporterOptions {
  agentManager: AgentMcpTimelineTarget;
  logger: Logger;
  brandName: string;
  dedupeWindowMs?: number;
  now?: () => number;
}

export interface AgentMcpTransportErrorInput {
  callerAgentId?: string;
  reason: string;
}

function sanitizeMcpErrorReason(reason: string): string {
  const collapsed = reason
    .replace(/authorization\s*:\s*bearer\s+\S+/gi, "Authorization: [redacted]")
    .replace(/\bbearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) {
    return "Unknown transport error";
  }
  if (collapsed.length <= MAX_REASON_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_REASON_LENGTH - 3)}...`;
}

export async function extractMcpHttpErrorMessage(response: Response): Promise<string> {
  const fallback = `HTTP ${response.status}`;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return fallback;
  }
  try {
    const payload = (await response.clone().json()) as {
      error?: string | { message?: unknown };
    } | null;
    if (typeof payload?.error === "string" && payload.error.trim().length > 0) {
      return payload.error;
    }
    if (
      payload?.error &&
      typeof payload.error === "object" &&
      typeof payload.error.message === "string" &&
      payload.error.message.trim().length > 0
    ) {
      return payload.error.message;
    }
  } catch {
    // Ignore parse errors and fall back to the HTTP status code.
  }
  return fallback;
}

export class AgentMcpErrorReporter {
  private readonly agentManager: AgentMcpTimelineTarget;
  private readonly logger: Logger;
  private readonly brandName: string;
  private readonly dedupeWindowMs: number;
  private readonly now: () => number;
  private readonly recentErrors = new Map<string, number>();

  constructor(options: AgentMcpErrorReporterOptions) {
    this.agentManager = options.agentManager;
    this.logger = options.logger;
    this.brandName = options.brandName;
    this.dedupeWindowMs = options.dedupeWindowMs ?? DEFAULT_DEDUPE_WINDOW_MS;
    this.now = options.now ?? Date.now;
  }

  reportTransportError(input: AgentMcpTransportErrorInput): void {
    const callerAgentId = input.callerAgentId?.trim();
    if (!callerAgentId) {
      return;
    }
    if (!this.agentManager.getAgent(callerAgentId)) {
      return;
    }

    const reason = sanitizeMcpErrorReason(input.reason);
    const message = `${this.brandName} MCP tool error: ${reason}`;
    const dedupeKey = `${callerAgentId}\0${message}`;
    const timestamp = this.now();
    const lastReportedAt = this.recentErrors.get(dedupeKey);
    if (lastReportedAt !== undefined && timestamp - lastReportedAt < this.dedupeWindowMs) {
      return;
    }

    this.pruneExpired(timestamp);
    this.recentErrors.set(dedupeKey, timestamp);

    void this.agentManager
      .appendTimelineItem(callerAgentId, {
        type: "notification",
        level: "error",
        message,
      })
      .catch((error: unknown) => {
        this.logger.debug(
          { err: error, callerAgentId },
          "Failed to append Agent MCP transport error to conversation timeline",
        );
      });
  }

  private pruneExpired(now: number): void {
    if (this.recentErrors.size < MAX_DEDUPE_ENTRIES) {
      return;
    }
    for (const [key, reportedAt] of this.recentErrors) {
      if (now - reportedAt >= this.dedupeWindowMs) {
        this.recentErrors.delete(key);
      }
    }
    if (this.recentErrors.size >= MAX_DEDUPE_ENTRIES) {
      const oldestKey = this.recentErrors.keys().next().value;
      if (oldestKey !== undefined) {
        this.recentErrors.delete(oldestKey);
      }
    }
  }
}
