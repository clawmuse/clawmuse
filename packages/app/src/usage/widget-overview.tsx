import { Eye, EyeOff } from "@/components/icons/app-icons";
import { isNative, isWeb } from "@/constants/platform";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DensityIcon } from "@/components/ui/density-icon";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useProviderIcon } from "@/components/provider-icons";
import { resolveDensity } from "@/styles/density";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";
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

const RING_SIZE = { xs: 22, md: 20 } as const;
const ICON_SLOT_SIZE = { xs: 24, md: 20 } as const;
const READING_COLUMN_WIDTH = { xs: 92, md: 88 } as const;
const READING_COLUMN_GAP = 4;
const TWO_COLUMN_MAX_WIDTH = {
  xs: READING_COLUMN_WIDTH.xs * 2 + READING_COLUMN_GAP,
  md: READING_COLUMN_WIDTH.md * 2 + READING_COLUMN_GAP,
} as const;
const RING_VIEW_BOX = 24;
const RING_STROKE_WIDTH = 3;
const RING_CENTER = RING_VIEW_BOX / 2;
const RING_RADIUS = (RING_VIEW_BOX - RING_STROKE_WIDTH) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const ringPropsMapping = (theme: Theme, rt: { breakpoint?: string }) => ({
  size: resolveDensity(rt, RING_SIZE),
  progressColor: theme.colors.statusSuccess,
  trackColor: theme.colors.surface3,
});

// Wrap the whole SVG: withUnistyles adds a div on web, which cannot sit inside an SVG.
const QuotaRing = withUnistyles(function QuotaRing({
  size,
  remainingPercent,
  progressColor,
  trackColor,
}: {
  size: number;
  remainingPercent: number;
  progressColor: string;
  trackColor: string;
}) {
  const pct = Math.max(0, Math.min(100, remainingPercent));
  return (
    <Svg
      width={size}
      height={size}
      viewBox={`0 0 ${RING_VIEW_BOX} ${RING_VIEW_BOX}`}
      {...(isNative
        ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" }
        : { "aria-hidden": true })}
    >
      <Circle
        cx={RING_CENTER}
        cy={RING_CENTER}
        r={RING_RADIUS}
        fill="none"
        stroke={trackColor}
        strokeWidth={RING_STROKE_WIDTH}
      />
      {pct > 0 ? (
        <Circle
          cx={RING_CENTER}
          cy={RING_CENTER}
          r={RING_RADIUS}
          fill="none"
          stroke={progressColor}
          strokeWidth={RING_STROKE_WIDTH}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - pct / 100)}
          transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
        />
      ) : null}
    </Svg>
  );
});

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
  showAccountEmail,
}: {
  source: MobileUsageWidgetSource;
  now: number;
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
            const isStandardColumn = window.period === "session" || window.period === "weekly";
            return (
              <View
                key={window.id ?? window.label}
                style={[
                  styles.reading,
                  isStandardColumn ? styles.readingFixed : styles.readingAuto,
                ]}
              >
                <View style={styles.ring} testID="usage-overview-ring">
                  <QuotaRing
                    remainingPercent={window.remainingPercent}
                    uniProps={ringPropsMapping}
                  />
                </View>
                <View style={styles.readingText}>
                  <Text numberOfLines={1} style={[styles.label, styles.tabular]}>
                    {label} {window.remainingPercent}%
                  </Text>
                  <Text
                    accessibilityLabel={reset ?? undefined}
                    numberOfLines={1}
                    style={[
                      styles.meta,
                      styles.tabular,
                      warn && styles.warning,
                      warn && hoursLeft <= 6 && styles.danger,
                    ]}
                  >
                    {countdown || "—"}
                  </Text>
                </View>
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
        <QuotaRow key={source.id} source={source} now={now} showAccountEmail={showAccountEmail} />
      ))}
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
    maxWidth: TWO_COLUMN_MAX_WIDTH,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    columnGap: READING_COLUMN_GAP,
    rowGap: theme.spacing[1.5],
  },
  reading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  readingFixed: {
    width: READING_COLUMN_WIDTH,
  },
  readingAuto: {
    minWidth: READING_COLUMN_WIDTH,
  },
  readingText: {
    flex: 1,
    minWidth: 0,
  },
  ring: {
    width: RING_SIZE,
    height: RING_SIZE,
    flexShrink: 0,
  },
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
