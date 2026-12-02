import { buildConnectionFailureCopy } from "@/components/connection-failure-copy";
import type { HostConnection } from "@/types/host-connection";
import { normalizeHostLabel } from "@/types/host-connection";
import type { ActiveConnection, HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { assertUnreachable } from "@/utils/exhaustive";

export interface WelcomeHostRecord {
  serverId: string;
  label: string;
  connections: HostConnection[];
  preferredConnectionId: string | null;
}

export interface WelcomeHostSnapshot {
  connectionStatus: HostRuntimeConnectionStatus;
  lastError: string | null;
  clientLastError?: string | null;
  activeConnectionId?: string | null;
  activeConnection?: ActiveConnection | null;
}

export interface WelcomeHostConnection {
  serverId: string;
  name: string;
  address: string;
  status: HostRuntimeConnectionStatus;
  reason: string | null;
}

type FailureLabels = Parameters<typeof buildConnectionFailureCopy>[0]["labels"] & {
  reasonUnavailable: string;
};

function usableReason(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || trimmed === "client_closed") return null;
  return trimmed;
}

function connectionAddress(connection: HostConnection): string {
  switch (connection.type) {
    case "directTcp":
      return connection.endpoint;
    case "directSocket":
    case "directPipe":
      return connection.path;
    case "remoteSsh":
      return connection.daemonPort
        ? `${connection.host}:${connection.daemonPort}`
        : connection.host;
    case "relay":
      return connection.relayEndpoint;
    case "routed":
      return connection.originServerId;
    default:
      return assertUnreachable(connection);
  }
}

export function describeHostConnectionAddress(
  host: WelcomeHostRecord,
  snapshot: WelcomeHostSnapshot | null,
): string {
  const activeConnectionId = snapshot?.activeConnectionId ?? null;
  const selected =
    (activeConnectionId
      ? host.connections.find((connection) => connection.id === activeConnectionId)
      : undefined) ??
    host.connections.find((connection) => connection.id === host.preferredConnectionId) ??
    host.connections[0];
  if (selected) return connectionAddress(selected);
  const endpoint = snapshot?.activeConnection?.endpoint?.trim();
  return endpoint || host.serverId;
}

/** Saved hosts that are not online. A cleared snapshot error keeps the client error. */
export function selectWelcomeHostConnections(input: {
  hosts: readonly WelcomeHostRecord[];
  snapshots: ReadonlyMap<string, WelcomeHostSnapshot | null>;
}): WelcomeHostConnection[] {
  const connections: WelcomeHostConnection[] = [];
  for (const host of input.hosts) {
    const snapshot = input.snapshots.get(host.serverId) ?? null;
    const status = snapshot?.connectionStatus ?? "connecting";
    if (status === "online") continue;
    connections.push({
      serverId: host.serverId,
      name: normalizeHostLabel(host.label, host.serverId),
      address: describeHostConnectionAddress(host, snapshot),
      status,
      reason: usableReason(snapshot?.lastError) ?? usableReason(snapshot?.clientLastError),
    });
  }
  return connections;
}

/** Center the welcome column only while it fits. Taller content starts at the top so it can scroll. */
export function welcomeContentJustification(input: {
  viewportHeight: number;
  contentHeight: number;
}): "center" | "flex-start" {
  if (input.viewportHeight <= 0 || input.contentHeight <= input.viewportHeight) return "center";
  return "flex-start";
}

export function describeWelcomeHostFailure(input: {
  reason: string | null;
  status: HostRuntimeConnectionStatus;
  labels: FailureLabels;
}): { summary: string; raw: string | null } | null {
  const reason = usableReason(input.reason);
  if (!reason) {
    if (input.status === "offline" || input.status === "error") {
      return { summary: input.labels.reasonUnavailable, raw: null };
    }
    return null;
  }
  const copy = buildConnectionFailureCopy({
    endpoint: "",
    error: new Error(reason),
    labels: input.labels,
  });
  const summary = copy.detail ?? input.labels.reasonUnavailable;
  const raw = copy.raw && copy.raw !== summary ? copy.raw : null;
  return { summary, raw };
}
