import { Eye, EyeOff } from "@/components/icons/app-icons";
import { isWeb } from "@/constants/platform";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DensityIcon } from "@/components/ui/density-icon";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useProviderIcon } from "@/components/provider-icons";
import { settingsStyles } from "@/styles/settings";
import {
  buildHostUsageWidgetSnapshot,
  buildMergedUsageWidgetState,
  formatShortResetDuration,
  sortWidgetSourcesByReset,
  type MobileUsageWidgetSource,
  type UsageWidgetState,
} from "@/widgets/usage-widget-sync";
import { formatAgo, formatResetLabel } from "./format";
import { useRelativeTimeTick } from "./use-relative-time-tick";
import type { UsageDisplay } from "./display";
import type { UsageView } from "./types";

const ThemedEye = withUnistyles(Eye);
const ThemedEyeOff = withUnistyles(EyeOff);
const EMAIL_TOGGLE_HIT_SLOP = 6;
const EMAIL_HIDDEN_A11Y_STATE = { checked: true } as const;
const EMAIL_SHOWN_A11Y_STATE = { checked: false } as const;

const LOGO_PROVIDER_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  grok: "Grok",
  kimi: "Kimi",
  cindy: "ClawMuse",
};

const RING_COLORS: Record<string, string> = {
  claude: "#D97757",
  claude2: "#E8A184",
  claude3: "#F2C9B6",
  codex: "#7A9DFF",
  pi: "#14B8A6",
  warn: "#F3A115",
  error: "#EF4444",
};

function resolveOverviewAccountName(
  source: MobileUsageWidgetSource,
  showAccountEmail: boolean,
): string {
  if (showAccountEmail || !source.name.includes("@")) {
    return source.name;
  }
  return (
    source.providerLabel ??
    (source.logo ? LOGO_PROVIDER_NAMES[source.logo] : undefined) ??
    source.name
  );
}

function QuotaRow({
  source,
  now,
  strings,
  showAccountEmail,
}: {
  source: MobileUsageWidgetSource;
  now: number;
  strings: Record<string, string>;
  showAccountEmail: boolean;
}) {
  const { t } = useTranslation();
  const Icon = useProviderIcon(source.logo ?? "");
  const accountName = resolveOverviewAccountName(source, showAccountEmail);
  const metaParts = [source.sub, source.hostNames?.join(", ")].filter((part): part is string =>
    Boolean(part && part.trim().length > 0),
  );
  const metaLine = metaParts.join(" · ");
  return (
    <View style={[styles.row, source.stale && styles.stale]}>
      <View style={styles.account}>
        <DensityIcon icon={Icon} size="sm" color="foregroundMuted" />
        <View style={styles.accountText}>
          <Text numberOfLines={2} style={styles.label}>
            {accountName}
          </Text>
          {metaLine ? (
            <Text numberOfLines={2} style={styles.meta}>
              {metaLine}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.readings}>
        {source.windows?.length ? (
          source.windows.map((window) => {
            const color = RING_COLORS[window.color] ?? RING_COLORS.pi;
            const reset =
              window.resetsAtMs == null
                ? null
                : formatResetLabel(new Date(window.resetsAtMs).toISOString(), source.stale, now, t);
            const countdown = formatShortResetDuration(window.resetsAtMs, now, strings);
            const hoursLeft = ((window.resetsAtMs ?? now) - now) / 3600000;
            const warn = window.unusedAtReset && hoursLeft > 0 && hoursLeft <= 24;
            const label = window.period ? t(`providerUsage.labels.${window.period}`) : window.label;
            return (
              <View key={window.id ?? window.label} style={styles.reading}>
                <View style={styles.ring} testID="usage-overview-ring">
                  <Svg width={14} height={14} viewBox="0 0 20 20" aria-hidden>
                    <Circle
                      cx={10}
                      cy={10}
                      r={8}
                      fill="none"
                      stroke={color}
                      strokeOpacity={0.22}
                      strokeWidth={2.5}
                    />
                    <Circle
                      cx={10}
                      cy={10}
                      r={8}
                      fill="none"
                      stroke={color}
                      strokeWidth={2.5}
                      strokeDasharray={Math.PI * 16}
                      strokeDashoffset={Math.PI * 16 * (1 - window.remainingPercent / 100)}
                      transform="rotate(-90 10 10)"
                    />
                  </Svg>
                </View>
                <View style={styles.accountText}>
                  <Text style={styles.label}>
                    {label} {window.remainingPercent}%
                  </Text>
                  <Text
                    accessibilityLabel={reset ?? undefined}
                    numberOfLines={1}
                    style={[
                      styles.meta,
                      warn && styles.warning,
                      warn && hoursLeft <= 6 && styles.danger,
                    ]}
                  >
                    {countdown || reset || "—"}
                  </Text>
                </View>
              </View>
            );
          })
        ) : (
          <Text style={styles.label}>
            {source.value} {source.unit}
          </Text>
        )}
      </View>
    </View>
  );
}

interface OverviewHost {
  host: { serverId: string; label: string };
  view: UsageView;
}

export function UsageWidgetOverview({
  views,
  display,
  allHosts,
  visible = true,
  sortByReset = true,
}: {
  views: readonly OverviewHost[];
  display: UsageDisplay;
  allHosts: boolean;
  visible?: boolean;
  sortByReset?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const now = useRelativeTimeTick({ enabled: visible });
  const showAccountEmail = display.showAccountEmail;
  const { setShowAccountEmail } = display;
  const toggleEmailVisibility = useCallback(
    () => setShowAccountEmail(!showAccountEmail),
    [setShowAccountEmail, showAccountEmail],
  );
  const snapshot = useMemo(() => {
    const states: Record<string, UsageWidgetState> = {};
    for (const { host, view } of views) {
      if (view.kind !== "ready") continue;
      const reports = display.arrange(view.reports).filter(display.isCardOn);
      const { snapshot: hostSnapshot } = buildHostUsageWidgetSnapshot({
        reports,
        agents: [],
        deviceName: host.label,
        locale: i18n.language,
        nowMs: now,
      });
      if (!hostSnapshot.sources.length) continue;
      if (!allHosts) return hostSnapshot;
      states[host.serverId] = {
        kind: "snapshot",
        deviceName: host.label,
        receivedAtMs: now,
        snapshot: hostSnapshot,
      };
    }
    const merged = buildMergedUsageWidgetState({
      states,
      computers: views.map(({ host }) => ({ id: host.serverId, name: host.label })),
    });
    return merged?.kind === "snapshot" ? merged.snapshot : null;
  }, [allHosts, display, i18n.language, now, views]);
  const orderedSources = useMemo(() => {
    if (!snapshot?.sources.length) return [];
    return sortByReset ? sortWidgetSourcesByReset(snapshot.sources, now) : snapshot.sources;
  }, [now, snapshot, sortByReset]);
  if (!snapshot?.sources.length) return null;
  const updated =
    snapshot.updatedAtMs && formatAgo(new Date(snapshot.updatedAtMs).toISOString(), now, t);
  const emailToggleLabel = t(
    showAccountEmail ? "providerUsage.hideEmail" : "providerUsage.showEmail",
  );
  return (
    <View testID="usage-widget-overview" style={[settingsStyles.card, styles.card]}>
      <View style={styles.caption}>
        <View style={styles.captionLeading}>
          <Text style={styles.meta}>{t("providerUsage.displayRemaining")}</Text>
          <PressHighlight
            accessibilityRole="button"
            accessibilityLabel={emailToggleLabel}
            accessibilityState={showAccountEmail ? EMAIL_SHOWN_A11Y_STATE : EMAIL_HIDDEN_A11Y_STATE}
            hitSlop={EMAIL_TOGGLE_HIT_SLOP}
            onPress={toggleEmailVisibility}
            style={styles.emailToggle}
            highlightStyle={styles.emailTogglePressed}
            testID="usage-overview-email-toggle"
          >
            {showAccountEmail ? (
              <ThemedEyeOff size={13} uniProps={mutedIconColorMapping} />
            ) : (
              <ThemedEye size={13} uniProps={mutedIconColorMapping} />
            )}
            <Text style={styles.emailToggleLabel} numberOfLines={1}>
              {emailToggleLabel}
            </Text>
          </PressHighlight>
        </View>
        {updated ? (
          <Text
            style={[
              styles.meta,
              snapshot.updatedAtMs !== null &&
                now - snapshot.updatedAtMs >= 6 * 3600000 &&
                styles.warning,
            ]}
          >
            {t("providerUsage.timing.updated", { relativeTime: updated })}
          </Text>
        ) : null}
      </View>
      {orderedSources.map((source) => (
        <QuotaRow
          key={source.id}
          source={source}
          now={now}
          strings={snapshot.strings}
          showAccountEmail={showAccountEmail}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    // Reordering quota rows above the list should not move the browser scroll position.
    ...(isWeb ? { overflowAnchor: "none" as const } : {}),
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    marginBottom: theme.spacing[3],
  },
  caption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  captionLeading: {
    flexDirection: "row",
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
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  account: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  accountText: { flexShrink: 1, minWidth: 0 },
  readings: {
    flexShrink: 0,
    maxWidth: "58%",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    columnGap: theme.spacing[1.5],
    rowGap: theme.spacing[1.5],
  },
  reading: {
    minWidth: 84,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  ring: {
    width: 14,
    height: 14,
    flexShrink: 0,
  },
  warning: { color: theme.colors.statusWarning },
  danger: { color: theme.colors.statusDanger },
  stale: { opacity: 0.55 },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
