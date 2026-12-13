import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  AgentMcpErrorReporter,
  extractMcpHttpErrorMessage,
  type AgentMcpTimelineTarget,
} from "./mcp-error-reporter.js";

function createTarget(knownAgentIds: string[] = ["agent-1"]) {
  const known = new Set(knownAgentIds);
  const appendTimelineItem = vi.fn<AgentMcpTimelineTarget["appendTimelineItem"]>(async () => ({
    seq: 1,
    epoch: "epoch-1",
  }));
  const getAgent = vi.fn<AgentMcpTimelineTarget["getAgent"]>((id) =>
    known.has(id) ? { id } : null,
  );
  return {
    target: { getAgent, appendTimelineItem },
    appendTimelineItem,
    getAgent,
  };
}

describe("AgentMcpErrorReporter", () => {
  test("appends a sanitized error notification to the caller agent conversation", () => {
    const { target, appendTimelineItem } = createTarget(["agent-1"]);
    const reporter = new AgentMcpErrorReporter({
      agentManager: target,
      logger: createTestLogger(),
      brandName: "ClawMuse",
    });

    reporter.reportTransportError({
      callerAgentId: "agent-1",
      reason:
        "Bad Request: Unsupported protocol version: 2099-01-01\nAuthorization: Bearer top-secret",
    });

    expect(appendTimelineItem).toHaveBeenCalledTimes(1);
    expect(appendTimelineItem).toHaveBeenCalledWith("agent-1", {
      type: "notification",
      level: "error",
      message:
        "ClawMuse MCP tool error: Bad Request: Unsupported protocol version: 2099-01-01 Authorization: [redacted]",
    });
  });

  test("deduplicates repeated identical errors within the dedupe window", () => {
    let now = 1_000;
    const { target, appendTimelineItem } = createTarget(["agent-1"]);
    const reporter = new AgentMcpErrorReporter({
      agentManager: target,
      logger: createTestLogger(),
      brandName: "ClawMuse",
      dedupeWindowMs: 30_000,
      now: () => now,
    });

    reporter.reportTransportError({
      callerAgentId: "agent-1",
      reason: "Unsupported protocol version",
    });
    now += 10_000;
    reporter.reportTransportError({
      callerAgentId: "agent-1",
      reason: "Unsupported protocol version",
    });
    expect(appendTimelineItem).toHaveBeenCalledTimes(1);

    now += 25_000;
    reporter.reportTransportError({
      callerAgentId: "agent-1",
      reason: "Unsupported protocol version",
    });
    expect(appendTimelineItem).toHaveBeenCalledTimes(2);
  });

  test("skips unknown or missing caller agents", () => {
    const { target, appendTimelineItem } = createTarget(["agent-1"]);
    const reporter = new AgentMcpErrorReporter({
      agentManager: target,
      logger: createTestLogger(),
      brandName: "ClawMuse",
    });

    reporter.reportTransportError({ reason: "No caller id" });
    reporter.reportTransportError({ callerAgentId: "unknown-agent", reason: "Missing agent" });
    expect(appendTimelineItem).not.toHaveBeenCalled();
  });
});

describe("extractMcpHttpErrorMessage", () => {
  test("extracts JSON-RPC error message from error responses", async () => {
    const response = Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: Unsupported protocol version: 2099-01-01" },
        id: null,
      },
      { status: 400 },
    );

    await expect(extractMcpHttpErrorMessage(response)).resolves.toBe(
      "Bad Request: Unsupported protocol version: 2099-01-01",
    );
  });

  test("falls back to HTTP status when body is not JSON", async () => {
    const response = new Response("Bad Gateway", {
      status: 502,
      headers: { "content-type": "text/plain" },
    });

    await expect(extractMcpHttpErrorMessage(response)).resolves.toBe("HTTP 502");
  });
});
