import { Eye, EyeOff } from "@/components/icons/app-icons";
import { isWeb } from "@/constants/platform";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { bySizing } from "@/components/ui/control-sizing";
import { Button } from "@/components/ui/button";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { DensityIcon } from "@/components/ui/density-icon";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useProviderIcon } from "@/components/provider-icons";
import { settingsStyles } from "@/styles/settings";
import { baseColors } from "@/styles/theme";
import {
  buildHostUsageWidgetSnapshot,
  buildMergedUsageWidgetState,
  formatShortResetDuration,
  mapSourceLogo,
  sortWidgetSourcesByReset,
  type MobileUsageWidgetSource,
  type UsageWidgetState,
} from "@/widgets/usage-widget-sync";
import { formatAgo, formatResetLabel } from "./format";
import {
  isAntigravityGptWindow,
  matchesUsageProviderFilter,
  type UsageProviderFilter,
} from "./model";
import { useRelativeTimeTick } from "./use-relative-time-tick";
import type { UsageDisplay } from "./display";
import { useReportRefresh } from "./queries";
import type { UsageReportEntry, UsageView } from "./types";

const ThemedEye = withUnistyles(Eye);
const ThemedEyeOff = withUnistyles(EyeOff);
const EMAIL_TOGGLE_HIT_SLOP = 6;
const TOGGLE_CHECKED_A11Y_STATE = { checked: true } as const;
const TOGGLE_UNCHECKED_A11Y_STATE = { checked: false } as const;
const FILTER_SELECTED_A11Y_STATE = { selected: true } as const;
const FILTER_UNSELECTED_A11Y_STATE = { selected: false } as const;

const PROVIDER_FILTER_OPTIONS: readonly {
  id: UsageProviderFilter;
  label?: string;
  iconKey?: string;
}[] = [
  { id: "all" },
  { id: "antigravity", label: "Antigravity", iconKey: "antigravity" },
  { id: "chatgpt", label: "ChatGPT", iconKey: "codex" },
  { id: "claude", label: "Claude", iconKey: "claude" },
];

const LOGO_PROVIDER_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  grok: "Grok",
  kimi: "Kimi",
  cindy: "ClawMuse",
};

const PERIOD_LABELS = {
  session: "5h",
  weekly: "7d",
} as const;

const COMPACT_DURATION_STRINGS: Record<string, string> = {
  "durationShort.daysHours": "{{d}}d {{h}}h",
  "durationShort.days": "{{d}}d",
  "durationShort.hoursMinutes": "{{h}}h {{m}}m",
  "durationShort.hours": "{{h}}h",
  "durationShort.minutes": "{{m}}m",
};

const ICON_SLOT_SIZE = { xs: 24, md: 20 } as const;

function QuotaBar({
  percent,
  elapsed,
  remaining,
}: {
  percent: number;
  elapsed?: number | null;
  remaining: boolean;
}) {
  return (
    <View testID="usage-overview-bar" style={[styles.track, remaining && styles.remaining]}>
      <View style={styles.outline} />
      <View testID="usage-overview-fill" style={[styles.fill, { width: `${percent}%` }]} />
      {elapsed != null ? (
        <View style={styles.markerRange}>
          <View
            testID="usage-overview-time"
            style={[styles.marker, { left: `${elapsed * 100}%` }]}
          />
        </View>
      ) : null}
    </View>
  );
}

function isAntigravityGptSource(source: MobileUsageWidgetSource): boolean {
  const isAntigravity =
    source.logo === "antigravity" ||
    source.providerLabel?.toLowerCase() === "antigravity" ||
    source.id.toLowerCase().startsWith("antigravity:");
  if (!isAntigravity) return false;
  if (/:group:(?:claude-gpt|gpt)$/i.test(source.id)) return true;
  if (source.sub && /^(?:claude\s*(?:and|&|\/)\s*gpt|gpt)(?:\s*·|$)/i.test(source.sub.trim())) {
    return true;
  }
  return Boolean(
    source.windows?.length &&
    source.windows.every((window) =>
      isAntigravityGptWindow({ id: window.id ?? "", label: window.label }),
    ),
  );
}

function OverviewToggleButton({
  shown,
  checked,
  label,
  onPress,
  testID,
}: {
  shown: boolean;
  checked: boolean;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={checked ? TOGGLE_CHECKED_A11Y_STATE : TOGGLE_UNCHECKED_A11Y_STATE}
      hitSlop={EMAIL_TOGGLE_HIT_SLOP}
      onPress={onPress}
      style={styles.emailToggle}
      highlightStyle={styles.emailTogglePressed}
      testID={testID}
    >
      {shown ? (
        <ThemedEyeOff size={14} uniProps={mutedIconColorMapping} />
      ) : (
        <ThemedEye size={14} uniProps={mutedIconColorMapping} />
      )}
      <Text style={styles.emailToggleLabel} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

function ProviderFilterChip({
  id,
  label,
  iconKey,
  selected,
  onSelect,
}: {
  id: UsageProviderFilter;
  label: string;
  iconKey?: string;
  selected: boolean;
  onSelect: (filter: UsageProviderFilter) => void;
}) {
  const Icon = useProviderIcon(iconKey ?? "");
  const handlePress = useCallback(() => onSelect(id), [id, onSelect]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityState={selected ? FILTER_SELECTED_A11Y_STATE : FILTER_UNSELECTED_A11Y_STATE}
      onPress={handlePress}
      style={[styles.filterChip, selected && styles.filterChipSelected]}
      highlightStyle={styles.filterChipPressed}
      testID={`usage-overview-filter-${id}`}
    >
      {iconKey ? (
        <DensityIcon icon={Icon} size="xs" color={selected ? "foreground" : "foregroundMuted"} />
      ) : null}
      <Text
        numberOfLines={1}
        style={[styles.filterChipLabel, selected && styles.filterChipLabelSelected]}
      >
        {label}
      </Text>
    </PressHighlight>
  );
}

function AccountLabel({
  source,
  showAccountEmail,
  updatedText,
}: {
  source: Pick<MobileUsageWidgetSource, "name" | "logo" | "providerLabel" | "sub" | "hostNames">;
  showAccountEmail: boolean;
  updatedText?: string | null;
}) {
  const Icon = useProviderIcon(source.logo ?? "");
  const accountName =
    showAccountEmail || !source.name.includes("@")
      ? source.name
      : (source.providerLabel ??
        (source.logo ? LOGO_PROVIDER_NAMES[source.logo] : undefined) ??
        source.name);
  const metaLine = [source.sub, source.hostNames?.join(", "), updatedText]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={styles.account}>
      <View style={styles.iconSlot}>
        <DensityIcon icon={Icon} size="lg" color="foregroundMuted" />
      </View>
      <View style={styles.accountText}>
        <Text numberOfLines={1} style={styles.label}>
          {accountName}
        </Text>
        {metaLine ? (
          <Text numberOfLines={2} style={styles.meta}>
            {metaLine}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

interface UnmeasuredAccount {
  host: OverviewHost["host"];
  entry: UsageReportEntry;
}

function UnmeasuredRow({
  account,
  showAccountEmail,
}: {
  account: UnmeasuredAccount;
  showAccountEmail: boolean;
}) {
  const { host, entry } = account;
  const { t } = useTranslation();
  const connected = useHostRuntimeIsConnected(host.serverId);
  const { refresh, refreshState } = useReportRefresh(host.serverId, entry);
  const failed = refreshState === "failed" || entry.report.status === "error";
  const source = useMemo(
    () => ({
      name: entry.account.label || entry.sourceLabel,
      logo: mapSourceLogo(entry.sourceId),
      providerLabel: entry.sourceLabel,
      hostNames: [host.label],
      sub: failed ? t("providerUsage.status.readFailed") : null,
    }),
    [entry.account.label, entry.sourceLabel, entry.sourceId, host.label, failed, t],
  );
  return (
    <View style={styles.row}>
      <AccountLabel source={source} showAccountEmail={showAccountEmail} />
      {host.isConnected === false || entry.savedOnly ? (
        <Text style={styles.meta}>
          {t(
            host.isConnected === false
              ? "devices.status.offline"
              : "providerUsage.status.unavailable",
          )}
        </Text>
      ) : (
        <Button
          variant="outline"
          size="sm"
          testID="usage-overview-refresh-account"
          disabled={!connected}
          loading={refreshState === "pending"}
          onPress={refresh}
        >
          {t(failed ? "providerUsage.retry" : "providerUsage.checkUsage")}
        </Button>
      )}
    </View>
  );
}

function QuotaRow({
  source,
  now,
  showAccountEmail,
  remaining,
}: {
  source: MobileUsageWidgetSource;
  now: number;
  showAccountEmail: boolean;
  remaining: boolean;
}) {
  const { t } = useTranslation();
  const staleUpdatedText = useMemo(() => {
    if (!source.stale || !source.fetchedAtMs) return null;
    const relativeTime = formatAgo(new Date(source.fetchedAtMs).toISOString(), now, t);
    return relativeTime ? t("providerUsage.timing.updated", { relativeTime }) : null;
  }, [now, source.fetchedAtMs, source.stale, t]);
  return (
    <View style={[styles.row, source.stale && styles.stale]}>
      <AccountLabel
        source={source}
        showAccountEmail={showAccountEmail}
        updatedText={staleUpdatedText}
      />
      <View style={styles.readings}>
        {source.windows?.length ? (
          source.windows.map((window) => {
            const reset =
              window.resetsAtMs == null
                ? null
                : formatResetLabel(new Date(window.resetsAtMs).toISOString(), source.stale, now, t);
            const countdown = formatShortResetDuration(
              window.resetsAtMs,
              now,
              COMPACT_DURATION_STRINGS,
            );
            const hoursLeft = ((window.resetsAtMs ?? now) - now) / 3600000;
            const warn = window.unusedAtReset && hoursLeft > 0 && hoursLeft <= 24;
            const label = window.period ? PERIOD_LABELS[window.period] : window.label;
            const percent = remaining ? window.remainingPercent : 100 - window.remainingPercent;
            return (
              <View key={window.id ?? window.label} style={styles.reading}>
                <QuotaBar percent={percent} remaining={remaining} elapsed={window.timeFraction} />
                <Text numberOfLines={1} style={[styles.label, styles.tabular, styles.percent]}>
                  {label} {percent}%
                </Text>
                <Text
                  accessibilityLabel={reset ?? undefined}
                  numberOfLines={1}
                  style={[
                    styles.meta,
                    styles.countdown,
                    !window.period && !countdown && styles.emptyCountdown,
                    styles.tabular,
                    warn && styles.warning,
                    warn && hoursLeft <= 6 && styles.danger,
                  ]}
                >
                  {countdown || "—"}
                </Text>
              </View>
            );
          })
        ) : (
          <Text style={[styles.label, styles.tabular, styles.balanceValue]}>
            {source.value} {source.unit}
          </Text>
        )}
      </View>
    </View>
  );
}

interface OverviewHost {
  host: { serverId: string; label: string; isConnected?: boolean };
  view: UsageView;
}

function OverviewUpdated({ at, now }: { at?: number | null; now: number }) {
  const { t } = useTranslation();
  if (!at) return null;
  const relativeTime = formatAgo(new Date(at).toISOString(), now, t);
  if (!relativeTime) return null;
  return (
    <Text style={[styles.meta, now - at >= 6 * 3600000 && styles.warning]}>
      {t("providerUsage.timing.updated", { relativeTime })}
    </Text>
  );
}

export function UsageWidgetOverview({
  views,
  display,
  allHosts,
  visible = true,
  sortByReset = true,
  providerFilter: controlledProviderFilter,
  onProviderFilterChange,
}: {
  views: readonly OverviewHost[];
  display: UsageDisplay;
  allHosts: boolean;
  visible?: boolean;
  sortByReset?: boolean;
  providerFilter?: UsageProviderFilter;
  onProviderFilterChange?: (filter: UsageProviderFilter) => void;
}) {
  const { t, i18n } = useTranslation();
  const [uncontrolledProviderFilter, setUncontrolledProviderFilter] =
    useState<UsageProviderFilter>("all");
  const activeFilter = controlledProviderFilter ?? uncontrolledProviderFilter;
  const setActiveFilter = onProviderFilterChange ?? setUncontrolledProviderFilter;
  const now = useRelativeTimeTick({ enabled: visible });
  const showAccountEmail = display.showAccountEmail;
  const { setShowAccountEmail } = display;
  const toggleEmailVisibility = useCallback(
    () => setShowAccountEmail(!showAccountEmail),
    [setShowAccountEmail, showAccountEmail],
  );
  const showAntigravityGpt = display.showAntigravityGpt;
  const { setShowAntigravityGpt } = display;
  const toggleAntigravityGptVisibility = useCallback(
    () => setShowAntigravityGpt(!showAntigravityGpt),
    [setShowAntigravityGpt, showAntigravityGpt],
  );
  const { snapshot, unmeasured } = useMemo(() => {
    const states: Record<string, UsageWidgetState> = {};
    const accounts = new Map<string, UnmeasuredAccount>();
    const measured = new Set<string>();
    for (const { host, view } of views) {
      if (view.kind !== "ready") continue;
      const reports = display.arrange(view.reports).filter(display.isCardOn);
      const deviceName =
        host.isConnected === false ? `${host.label} · ${t("devices.status.offline")}` : host.label;
      const { snapshot: hostSnapshot } = buildHostUsageWidgetSnapshot({
        reports,
        agents: [],
        deviceName,
        locale: i18n.language,
        nowMs: now,
      });
      // Accounts without readings stay in the panel, even if the only pool is hidden.
      // Keep placeholders out of the native widget's numeric data.
      if (host.isConnected === false) {
        for (const source of hostSnapshot.sources) source.stale = true;
      }
      const visibleIds = new Set(
        hostSnapshot.sources
          .filter((source) => showAntigravityGpt || !isAntigravityGptSource(source))
          .map((source) => source.id.split(/:(?:group|balance):/)[0]),
      );
      for (const entry of reports) {
        const email = entry.account.label?.trim().toLowerCase();
        const key = email?.includes("@")
          ? JSON.stringify([entry.sourceId, email])
          : JSON.stringify([host.serverId, entry.id]);
        if (visibleIds.has(entry.id)) {
          measured.add(key);
        } else if (!accounts.has(key) || accounts.get(key)?.host.isConnected === false) {
          accounts.set(key, { host, entry });
        }
      }
      if (!hostSnapshot.sources.length) continue;
      if (!allHosts) return { snapshot: hostSnapshot, unmeasured: [...accounts.values()] };
      states[host.serverId] = {
        kind: "snapshot",
        deviceName,
        receivedAtMs: now,
        snapshot: hostSnapshot,
      };
    }
    const merged = buildMergedUsageWidgetState({
      states,
      computers: views.map(({ host }) => ({ id: host.serverId, name: host.label })),
    });
    for (const key of measured) accounts.delete(key);
    return {
      snapshot: merged?.kind === "snapshot" ? merged.snapshot : null,
      unmeasured: [...accounts.values()],
    };
  }, [allHosts, display, i18n.language, now, showAntigravityGpt, t, views]);
  const orderedSources = useMemo(() => {
    if (!snapshot?.sources.length) return [];
    return sortByReset ? sortWidgetSourcesByReset(snapshot.sources, now) : snapshot.sources;
  }, [now, snapshot, sortByReset]);
  const groupSources = useMemo(
    () => orderedSources.filter((source) => matchesUsageProviderFilter(activeFilter, source)),
    [activeFilter, orderedSources],
  );
  const hasAntigravityGpt = useMemo(
    () => groupSources.some(isAntigravityGptSource),
    [groupSources],
  );
  const visibleSources = useMemo(
    () =>
      showAntigravityGpt
        ? groupSources
        : groupSources.filter((source) => !isAntigravityGptSource(source)),
    [groupSources, showAntigravityGpt],
  );
  const headerUpdatedAtMs = useMemo(() => {
    if (activeFilter === "all") return snapshot?.updatedAtMs ?? null;
    let latest: number | null = null;
    for (const source of visibleSources) {
      if (source.fetchedAtMs != null && (latest === null || source.fetchedAtMs > latest)) {
        latest = source.fetchedAtMs;
      }
    }
    return latest;
  }, [activeFilter, snapshot?.updatedAtMs, visibleSources]);
  if (!snapshot?.sources.length && !unmeasured.length) return null;
  const checks = unmeasured.filter(({ entry }) => matchesUsageProviderFilter(activeFilter, entry));
  const emailToggleLabel = t(
    showAccountEmail ? "providerUsage.hideEmail" : "providerUsage.showEmail",
  );
  const gptToggleLabel = t(
    showAntigravityGpt ? "providerUsage.hideAntigravityGpt" : "providerUsage.showAntigravityGpt",
  );
  const allFilterLabel = t("providerUsage.groupFilter.all");
  return (
    <View testID="usage-widget-overview" style={[settingsStyles.card, styles.card]}>
      <View style={styles.caption}>
        <View style={styles.captionLeading}>
          <Text style={styles.meta}>
            {t(
              display.displayAs === "remaining"
                ? "providerUsage.displayRemaining"
                : "providerUsage.displayUsed",
            )}
          </Text>
          <OverviewToggleButton
            shown={showAccountEmail}
            checked={!showAccountEmail}
            label={emailToggleLabel}
            onPress={toggleEmailVisibility}
            testID="usage-overview-email-toggle"
          />
          {hasAntigravityGpt ? (
            <OverviewToggleButton
              shown={showAntigravityGpt}
              checked={showAntigravityGpt}
              label={gptToggleLabel}
              onPress={toggleAntigravityGptVisibility}
              testID="usage-overview-gpt-toggle"
            />
          ) : null}
        </View>
        <OverviewUpdated at={headerUpdatedAtMs} now={now} />
      </View>
      <View style={styles.filterRow} testID="usage-overview-group-filter">
        {PROVIDER_FILTER_OPTIONS.map((option) => (
          <ProviderFilterChip
            key={option.id}
            id={option.id}
            label={option.label ?? allFilterLabel}
            iconKey={option.iconKey}
            selected={activeFilter === option.id}
            onSelect={setActiveFilter}
          />
        ))}
      </View>
      {visibleSources.map((source) => (
        <QuotaRow
          key={source.id}
          source={source}
          now={now}
          remaining={display.displayAs === "remaining"}
          showAccountEmail={showAccountEmail}
        />
      ))}
      {checks.map((account) => (
        <UnmeasuredRow
          key={JSON.stringify([account.host.serverId, account.entry.id])}
          account={account}
          showAccountEmail={showAccountEmail}
        />
      ))}
      {visibleSources.length === 0 && !checks.length && activeFilter !== "all" ? (
        <Text style={styles.meta} testID="usage-overview-filter-empty">
          {t("providerUsage.groupFilter.empty")}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    // Reordering quota rows above the list should not move the browser scroll position.
    ...(isWeb ? { overflowAnchor: "none" as const } : {}),
    padding: theme.spacing[3],
    gap: theme.spacing[3],
    marginBottom: theme.spacing[3],
  },
  caption: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  captionLeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 1,
    minWidth: 0,
  },
  emailToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    borderRadius: theme.borderRadius.sm,
  },
  emailTogglePressed: {
    backgroundColor: theme.colors.surface2,
  },
  emailToggleLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  filterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  filterChipSelected: {
    backgroundColor: theme.colors.surface3,
    borderColor: theme.colors.borderAccent,
  },
  filterChipPressed: {
    backgroundColor: theme.colors.surface3,
  },
  filterChipLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  filterChipLabelSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[1.5],
  },
  account: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  iconSlot: {
    width: ICON_SLOT_SIZE,
    height: ICON_SLOT_SIZE,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  accountText: { flex: 1, minWidth: 0 },
  readings: {
    flexShrink: 0,
    width: "40%",
    minWidth: bySizing({ touch: 188, pointer: 180 }),
    maxWidth: 232,
  },
  reading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  percent: { minWidth: 58, maxWidth: 106 },
  countdown: { width: 54, textAlign: "right" },
  emptyCountdown: { width: 14 },
  track: {
    flex: 1,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: baseColors.quotaMeter.track,
  },
  outline: {
    ...StyleSheet.absoluteFill,
    borderWidth: 0.75,
    borderColor: baseColors.quotaMeter.edge,
    borderRadius: theme.borderRadius.full,
  },
  // The boundary between used and remaining always shares the marker's left-to-right time axis.
  remaining: { alignItems: "flex-end" },
  fill: {
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: baseColors.quotaMeter.fill,
  },
  markerRange: { position: "absolute", left: 0, right: 6, top: -4 },
  marker: { width: 6, height: 14, borderRadius: 2, backgroundColor: baseColors.quotaMeter.time },
  tabular: {
    fontVariant: ["tabular-nums"],
  },
  balanceValue: {
    textAlign: "right",
  },
  warning: { color: theme.colors.statusWarning },
  danger: { color: theme.colors.statusDanger },
  stale: { opacity: 0.55 },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.35),
    fontWeight: theme.fontWeight.medium,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.35),
  },
}));
