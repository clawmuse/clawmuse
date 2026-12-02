import { describe, expect, it } from "vitest";
import {
  describeWelcomeHostFailure,
  selectWelcomeHostConnections,
  welcomeContentJustification,
  type WelcomeHostRecord,
  type WelcomeHostSnapshot,
} from "./welcome-host-failures";

const labels = {
  failedToConnect: (endpoint: string) => `Failed: ${endpoint}`,
  noAdditionalDetails: (detail: string) => `No details: ${detail}`,
  timedOut: "timeout",
  refused: "Connection refused. Is the server running at this address?",
  hostNotFound: "DNS failure",
  hostUnreachable: "unreachable",
  tlsError: "TLS failure",
  unableToConnect: "connection failure",
  reasonUnavailable: "The computer did not accept the connection.",
};

function host(overrides: Partial<WelcomeHostRecord> = {}): WelcomeHostRecord {
  return {
    serverId: "srv_office",
    label: "Office Mac",
    preferredConnectionId: "direct:127.0.0.1:6769",
    connections: [
      {
        id: "direct:127.0.0.1:6769",
        type: "directTcp",
        endpoint: "127.0.0.1:6769",
      },
    ],
    ...overrides,
  };
}

describe("selectWelcomeHostConnections", () => {
  it("names the saved host, its address, and the refusal that the client still holds", () => {
    const snapshots = new Map<string, WelcomeHostSnapshot>([
      [
        "srv_office",
        {
          connectionStatus: "connecting",
          lastError: null,
          clientLastError: "connect ECONNREFUSED 127.0.0.1:6769",
          activeConnectionId: "direct:127.0.0.1:6769",
        },
      ],
    ]);

    expect(selectWelcomeHostConnections({ hosts: [host()], snapshots })).toEqual([
      {
        serverId: "srv_office",
        name: "Office Mac",
        address: "127.0.0.1:6769",
        status: "connecting",
        reason: "connect ECONNREFUSED 127.0.0.1:6769",
      },
    ]);
  });

  it("skips a host that is already online and ignores a closed-client marker", () => {
    const snapshots = new Map<string, WelcomeHostSnapshot>([
      ["srv_office", { connectionStatus: "online", lastError: null }],
      [
        "srv_other",
        { connectionStatus: "offline", lastError: "client_closed", clientLastError: null },
      ],
    ]);

    expect(
      selectWelcomeHostConnections({
        hosts: [host(), host({ serverId: "srv_other", label: "  ", connections: [] })],
        snapshots,
      }),
    ).toEqual([
      {
        serverId: "srv_other",
        name: "srv_other",
        address: "srv_other",
        status: "offline",
        reason: null,
      },
    ]);
  });
});

describe("welcomeContentJustification", () => {
  it("centers content that fits and starts at the top once it overflows", () => {
    expect(welcomeContentJustification({ viewportHeight: 800, contentHeight: 700 })).toBe("center");
    expect(welcomeContentJustification({ viewportHeight: 500, contentHeight: 900 })).toBe(
      "flex-start",
    );
    expect(welcomeContentJustification({ viewportHeight: 0, contentHeight: 900 })).toBe("center");
  });
});

describe("describeWelcomeHostFailure", () => {
  it("keeps the refusal guidance and the original transport reason", () => {
    expect(
      describeWelcomeHostFailure({
        reason: "connect ECONNREFUSED 127.0.0.1:6769",
        status: "error",
        labels,
      }),
    ).toEqual({
      summary: labels.refused,
      raw: "connect ECONNREFUSED 127.0.0.1:6769",
    });
  });

  it("explains an offline host that never reported a reason", () => {
    expect(describeWelcomeHostFailure({ reason: null, status: "offline", labels })).toEqual({
      summary: labels.reasonUnavailable,
      raw: null,
    });
  });

  it("does not invent a failure while the first attempt is still connecting", () => {
    expect(describeWelcomeHostFailure({ reason: null, status: "connecting", labels })).toBeNull();
  });
});
