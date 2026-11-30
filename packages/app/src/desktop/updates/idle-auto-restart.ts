import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import type { DesktopUpdateMode } from "@/desktop/settings/desktop-settings";
import type { DesktopReleaseChannel } from "@/desktop/updates/desktop-updates";

export const DESKTOP_IDLE_AUTO_RESTART_MS = 2 * 60 * 1000;
export const DESKTOP_IDLE_POLL_INTERVAL_MS = 15 * 1000;
export const STABLE_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
export const BETA_UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export interface IdleCheckAgentSnapshot {
  status: string;
  archivedAt?: Date | null;
  pendingPermissions?: readonly unknown[];
  backgroundWork?: { count: number };
}

export interface IdleCheckSessionSnapshot {
  agents: ReadonlyMap<string, IdleCheckAgentSnapshot>;
  pendingPermissions?: ReadonlyMap<string, unknown>;
}

export function resolveDesktopUpdateCheckIntervalMs(releaseChannel: DesktopReleaseChannel): number {
  return releaseChannel === "beta"
    ? BETA_UPDATE_CHECK_INTERVAL_MS
    : STABLE_UPDATE_CHECK_INTERVAL_MS;
}

export function hasActiveBusyAgents(
  sessions: Readonly<Record<string, IdleCheckSessionSnapshot | undefined>>,
): boolean {
  for (const session of Object.values(sessions)) {
    if (!session) continue;
    if ((session.pendingPermissions?.size ?? 0) > 0) {
      return true;
    }
    for (const agent of session.agents.values()) {
      if (agent.archivedAt != null) continue;
      if (agent.status === "running" || agent.status === "initializing") {
        return true;
      }
      if ((agent.pendingPermissions?.length ?? 0) > 0) {
        return true;
      }
      if ((agent.backgroundWork?.count ?? 0) > 0) {
        return true;
      }
    }
  }
  return false;
}

export interface ShouldAutoRestartInput {
  isDesktopApp: boolean;
  updateMode: DesktopUpdateMode;
  autoRestartWhenIdle: boolean;
  isInstalling: boolean;
  status: string;
  readyToInstall: boolean;
  latestVersion: string | null;
  lastAttemptedVersion: string | null;
  hasBusyAgents: boolean;
  systemIdleMs: number | null;
  minIdleMs?: number;
}

export function shouldAutoRestartForDesktopUpdate(input: ShouldAutoRestartInput): boolean {
  if (!input.isDesktopApp) return false;
  if (input.updateMode !== "automatic") return false;
  if (!input.autoRestartWhenIdle) return false;
  if (input.isInstalling) return false;
  if (input.status !== "available" || !input.readyToInstall) return false;
  if (!input.latestVersion) return false;
  if (input.lastAttemptedVersion === input.latestVersion) return false;
  if (input.hasBusyAgents) return false;
  if (input.systemIdleMs === null || !Number.isFinite(input.systemIdleMs)) return false;
  const threshold = input.minIdleMs ?? DESKTOP_IDLE_AUTO_RESTART_MS;
  return input.systemIdleMs >= threshold;
}

export async function getDesktopSystemIdleTimeMs(): Promise<number | null> {
  try {
    const raw = await invokeDesktopCommand<unknown>("desktop_get_system_idle_time");
    return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
  } catch {
    return null;
  }
}
