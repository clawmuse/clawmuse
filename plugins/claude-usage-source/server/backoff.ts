import type { UsageReport } from "@getpaseo/plugin/server/usage";

/**
 * Adaptive backoff and manual-refresh cooldown modeled after Cindy's
 * `adaptiveQuotaRefresh.ts` (`ADAPTIVE_QUOTA_TIERS.claudeCli`).
 *
 * Keyed by normalized Claude config directory (never by access token), so token
 * rotation cannot silently reset an active rate-limit backoff.
 */
export const FAILURE_BACKOFF_INITIAL_MS = 5 * 60_000;
export const FAILURE_BACKOFF_MAX_MS = 30 * 60_000;
export const TRANSIENT_ERROR_BACKOFF_INITIAL_MS = 30_000;
export const TRANSIENT_ERROR_BACKOFF_MAX_MS = 2 * 60_000;
export const MANUAL_REFRESH_COOLDOWN_MS = 15_000;
const CLOCK_BACKWARD_TOLERANCE_MS = 60_000;

interface SlotState {
  backoffMs: number;
  backoffUntil: number;
  lastErrorKind: "rate_limit" | "error";
  lastSuccessAt: number;
  lastSuccessAccountKey?: string;
  lastSuccessReport?: UsageReport;
}

export class ClaudeUsageBackoffStore {
  private readonly slots = new Map<string, SlotState>();

  private getOrCreate(slotKey: string): SlotState {
    let slot = this.slots.get(slotKey);
    if (!slot) {
      slot = {
        backoffMs: 0,
        backoffUntil: 0,
        lastErrorKind: "error",
        lastSuccessAt: 0,
      };
      this.slots.set(slotKey, slot);
    }
    return slot;
  }

  /**
   * Returns active backoff deadline when the slot is currently backing off,
   * or null when a CLI call is allowed.
   */
  activeBackoff(
    slotKey: string,
    now: number,
  ): { until: number; waitMs: number; kind: "rate_limit" | "error" } | null {
    const slot = this.slots.get(slotKey);
    if (!slot || slot.backoffUntil <= 0) return null;
    if (slot.backoffUntil > now) {
      return {
        until: slot.backoffUntil,
        waitMs: slot.backoffUntil - now,
        kind: slot.lastErrorKind,
      };
    }
    return null;
  }

  /**
   * Returns the cached successful report if called again within the short manual
   * refresh cooldown window for the same account, preventing rapid button taps
   * from spawning back-to-back Claude CLI subprocesses.
   */
  recentSuccess(
    slotKey: string,
    accountKey: string | undefined,
    now: number,
    cooldownMs = MANUAL_REFRESH_COOLDOWN_MS,
  ): UsageReport | null {
    const slot = this.slots.get(slotKey);
    if (!slot?.lastSuccessReport || slot.lastSuccessAt <= 0) return null;
    if (accountKey && slot.lastSuccessAccountKey && slot.lastSuccessAccountKey !== accountKey) {
      return null;
    }
    if (slot.lastSuccessAt > now + CLOCK_BACKWARD_TOLERANCE_MS) return null;
    if (now - slot.lastSuccessAt < cooldownMs) {
      return slot.lastSuccessReport;
    }
    return null;
  }

  recordSuccess(slotKey: string, accountKey: string | undefined, report: UsageReport, now: number) {
    const slot = this.getOrCreate(slotKey);
    slot.backoffMs = 0;
    slot.backoffUntil = 0;
    slot.lastErrorKind = "error";
    slot.lastSuccessAt = now;
    slot.lastSuccessAccountKey = accountKey;
    slot.lastSuccessReport = report;
  }

  recordFailure(
    slotKey: string,
    now: number,
    options: { kind: "rate_limit" | "error"; hintWaitMs?: number | null } = { kind: "error" },
  ): { until: number; waitMs: number } {
    const slot = this.getOrCreate(slotKey);
    const initialMs =
      options.kind === "rate_limit"
        ? FAILURE_BACKOFF_INITIAL_MS
        : TRANSIENT_ERROR_BACKOFF_INITIAL_MS;
    const maxMs =
      options.kind === "rate_limit" ? FAILURE_BACKOFF_MAX_MS : TRANSIENT_ERROR_BACKOFF_MAX_MS;
    const nextMs =
      slot.backoffMs > 0 && slot.lastErrorKind === options.kind
        ? Math.min(slot.backoffMs * 2, maxMs)
        : initialMs;
    const effectiveWaitMs =
      options.hintWaitMs && Number.isFinite(options.hintWaitMs) && options.hintWaitMs > nextMs
        ? Math.min(options.hintWaitMs, 60 * 60_000)
        : nextMs;
    slot.backoffMs = nextMs;
    slot.backoffUntil = now + effectiveWaitMs;
    slot.lastErrorKind = options.kind;
    return { until: slot.backoffUntil, waitMs: effectiveWaitMs };
  }

  clear(slotKey?: string): void {
    if (slotKey === undefined) this.slots.clear();
    else this.slots.delete(slotKey);
  }
}

export function isRateLimitMessage(message: string): boolean {
  if (/\bno\s+rate_limits\b/i.test(message)) return false;
  return /\b429\b|too many requests|try again|(?:^|[^a-z0-9_])rate[\s_-]*limit(?:ed)?(?:$|[\s:.,;!?)\]-])|rate[\s_-]*limit(?:s)?[\s_-]*(?:error|exceeded|reached|hit)/i.test(
    message,
  );
}
