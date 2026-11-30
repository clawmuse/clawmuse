import { describe, expect, it } from "vitest";
import {
  BETA_UPDATE_CHECK_INTERVAL_MS,
  DESKTOP_IDLE_AUTO_RESTART_MS,
  hasActiveBusyAgents,
  resolveDesktopUpdateCheckIntervalMs,
  shouldAutoRestartForDesktopUpdate,
  STABLE_UPDATE_CHECK_INTERVAL_MS,
} from "./idle-auto-restart";
import { RENDERER_OTA_AUTO_APPLY_IDLE_MS, shouldAutoApplyRendererOta } from "./renderer-ota";

describe("idle-auto-restart", () => {
  it("uses faster polling on beta than stable", () => {
    expect(resolveDesktopUpdateCheckIntervalMs("beta")).toBe(BETA_UPDATE_CHECK_INTERVAL_MS);
    expect(resolveDesktopUpdateCheckIntervalMs("stable")).toBe(STABLE_UPDATE_CHECK_INTERVAL_MS);
    expect(BETA_UPDATE_CHECK_INTERVAL_MS).toBeLessThan(STABLE_UPDATE_CHECK_INTERVAL_MS);
  });

  it("detects running, initializing, permission-pending, and background-work agents", () => {
    expect(
      hasActiveBusyAgents({
        s1: {
          agents: new Map([
            ["a1", { status: "idle", archivedAt: null }],
            ["a2", { status: "running", archivedAt: new Date() }],
          ]),
        },
      }),
    ).toBe(false);

    expect(
      hasActiveBusyAgents({
        s1: {
          agents: new Map([["a1", { status: "running", archivedAt: null }]]),
        },
      }),
    ).toBe(true);

    expect(
      hasActiveBusyAgents({
        s1: {
          agents: new Map([["a1", { status: "idle", pendingPermissions: [{}] }]]),
        },
      }),
    ).toBe(true);

    expect(
      hasActiveBusyAgents({
        s1: {
          agents: new Map([["a1", { status: "idle", backgroundWork: { count: 1 } }]]),
        },
      }),
    ).toBe(true);
  });

  it("only allows auto-restart when idle, enabled, ready, and no agents are busy", () => {
    const base = {
      isDesktopApp: true,
      updateMode: "automatic" as const,
      autoRestartWhenIdle: true,
      isInstalling: false,
      status: "available",
      readyToInstall: true,
      latestVersion: "1.6.2-beta.6",
      lastAttemptedVersion: null,
      hasBusyAgents: false,
      systemIdleMs: DESKTOP_IDLE_AUTO_RESTART_MS,
    };

    expect(shouldAutoRestartForDesktopUpdate(base)).toBe(true);
    expect(shouldAutoRestartForDesktopUpdate({ ...base, autoRestartWhenIdle: false })).toBe(false);
    expect(shouldAutoRestartForDesktopUpdate({ ...base, updateMode: "notify" })).toBe(false);
    expect(shouldAutoRestartForDesktopUpdate({ ...base, readyToInstall: false })).toBe(false);
    expect(shouldAutoRestartForDesktopUpdate({ ...base, hasBusyAgents: true })).toBe(false);
    expect(
      shouldAutoRestartForDesktopUpdate({
        ...base,
        systemIdleMs: DESKTOP_IDLE_AUTO_RESTART_MS - 1,
      }),
    ).toBe(false);
    expect(
      shouldAutoRestartForDesktopUpdate({ ...base, lastAttemptedVersion: "1.6.2-beta.6" }),
    ).toBe(false);
  });
});

describe("renderer-ota auto-apply", () => {
  it("allows auto-apply when idle without waiting on agents", () => {
    const base = {
      isDesktopApp: true,
      supported: true,
      updateMode: "automatic" as const,
      rendererOtaEnabled: true,
      rendererOtaAutoApply: true,
      isApplying: false,
      pendingId: "1.6.2-beta.5-ui.2",
      lastAttemptedId: null,
      systemIdleMs: RENDERER_OTA_AUTO_APPLY_IDLE_MS,
    };

    expect(shouldAutoApplyRendererOta(base)).toBe(true);
    expect(shouldAutoApplyRendererOta({ ...base, rendererOtaAutoApply: false })).toBe(false);
    expect(shouldAutoApplyRendererOta({ ...base, rendererOtaEnabled: false })).toBe(false);
    expect(shouldAutoApplyRendererOta({ ...base, updateMode: "off" })).toBe(false);
    expect(
      shouldAutoApplyRendererOta({ ...base, systemIdleMs: RENDERER_OTA_AUTO_APPLY_IDLE_MS - 1 }),
    ).toBe(false);
    expect(shouldAutoApplyRendererOta({ ...base, lastAttemptedId: "1.6.2-beta.5-ui.2" })).toBe(
      false,
    );
  });
});
