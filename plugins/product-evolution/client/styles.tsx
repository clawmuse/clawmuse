import { useCallback, useMemo } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { CriticVerdict, EvolutionCard, EvolutionSeverity } from "../shared/contracts.js";

export type BadgeTone = "muted" | "accent" | "success" | "warning" | "danger";

const MONO_FONT = Platform.select({ ios: "Menlo", default: "monospace" });

export function toneColor(theme: PluginHostProps["theme"], tone: BadgeTone): string {
  switch (tone) {
    case "accent":
      return theme.colors.accent;
    case "success":
      return theme.colors.statusSuccess;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    case "muted":
      return theme.colors.foregroundMuted;
  }
}

export function severityTone(severity: EvolutionSeverity): BadgeTone {
  switch (severity) {
    case "blocker":
      return "danger";
    case "high":
      return "warning";
    case "medium":
      return "accent";
    case "low":
      return "muted";
  }
}

export function verdictTone(verdict: CriticVerdict): BadgeTone {
  switch (verdict) {
    case "pass":
      return "success";
    case "needs_work":
      return "danger";
    case "needs_decision":
      return "warning";
  }
}

export function verdictLabel(verdict: CriticVerdict): string {
  switch (verdict) {
    case "pass":
      return "通过复核";
    case "needs_work":
      return "建议先改再验";
    case "needs_decision":
      return "等你拍板";
  }
}

export function cardDotColor(
  theme: PluginHostProps["theme"],
  card: Pick<EvolutionCard, "status" | "severity" | "critic">,
): string {
  if (card.status === "accepted" || card.status === "dispatched") {
    return theme.colors.statusSuccess;
  }
  if (card.status === "discarded") {
    return theme.colors.foregroundMuted;
  }
  if (card.status === "reworking") {
    return theme.colors.accent;
  }
  if (card.critic?.verdict === "needs_work" || card.severity === "blocker") {
    return theme.colors.statusDanger;
  }
  if (card.critic?.verdict === "pass") {
    return theme.colors.statusSuccess;
  }
  if (card.severity === "high" || card.critic?.verdict === "needs_decision") {
    return theme.colors.statusWarning;
  }
  return theme.colors.accent;
}

export function checkResultLabel(result: "passed" | "failed" | "not_run"): string {
  switch (result) {
    case "passed":
      return "通过";
    case "failed":
      return "未通过";
    case "not_run":
      return "未执行";
  }
}

export function checkResultTone(result: "passed" | "failed" | "not_run"): BadgeTone {
  switch (result) {
    case "passed":
      return "success";
    case "failed":
      return "danger";
    case "not_run":
      return "muted";
  }
}

export function formatTimeAgo(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

function actionColors(
  theme: PluginHostProps["theme"],
  variant: "primary" | "secondary" | "outline" | "ghost" | "danger",
): { backgroundColor: string; textColor: string; borderColor?: string } {
  switch (variant) {
    case "primary":
      return {
        backgroundColor: theme.colors.accent,
        textColor: theme.colors.accentForeground,
      };
    case "secondary":
      return {
        backgroundColor: theme.colors.surface2,
        textColor: theme.colors.foreground,
      };
    case "outline":
      return {
        backgroundColor: "transparent",
        textColor: theme.colors.foreground,
        borderColor: theme.colors.border,
      };
    case "danger":
      return {
        backgroundColor: theme.colors.statusDanger,
        textColor: theme.colors.accentForeground,
      };
    case "ghost":
      return {
        backgroundColor: "transparent",
        textColor: theme.colors.foregroundMuted,
      };
  }
}

function resolveButtonGeometry(
  size: "default" | "sm",
  variant: "primary" | "secondary" | "outline" | "ghost" | "danger",
  compact: boolean,
): { minHeight: number; paddingHorizontal: number; fontSize: number } {
  if (size === "sm") {
    return {
      minHeight: compact ? 32 : 28,
      paddingHorizontal: 10,
      fontSize: 12,
    };
  }
  return {
    minHeight: compact ? 42 : 34,
    paddingHorizontal: variant === "ghost" ? 8 : 14,
    fontSize: compact ? 14 : 13,
  };
}

function resolveQuietPillTextColor(
  theme: PluginHostProps["theme"],
  selected: boolean,
  tone: BadgeTone,
): string {
  if (selected) return theme.colors.foreground;
  if (tone === "muted") return theme.colors.foregroundMuted;
  return toneColor(theme, tone);
}

function buildShellStyles(theme: PluginHostProps["theme"], compact: boolean) {
  const padX = compact ? 12 : 20;
  const detailPadX = compact ? 16 : 32;
  const topPad = compact ? 16 : 24;
  return {
    screen: {
      flex: 1,
      backgroundColor: theme.colors.surface0,
    },
    topBar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      paddingHorizontal: padX,
      paddingVertical: compact ? 10 : 12,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      gap: 12,
    },
    projectStripWrap: {
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      paddingHorizontal: padX,
    },
    projectStripContent: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 4,
      paddingVertical: 8,
    },
    liveStrip: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      paddingHorizontal: padX,
      paddingVertical: 8,
      backgroundColor: theme.colors.surface1,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    hostStrip: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      gap: 10,
      paddingHorizontal: padX,
      paddingVertical: 6,
      backgroundColor: theme.colors.surface1,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    splitShell: {
      flex: 1,
      flexDirection: "row" as const,
    },
    listRail: {
      width: 336,
      borderRightWidth: 1,
      borderRightColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
    },
    listRailFull: {
      flex: 1,
      backgroundColor: theme.colors.surface0,
    },
    listRailHeader: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    listScrollContent: {
      paddingHorizontal: 8,
      paddingBottom: 32,
      gap: 2,
    },
    detailPane: {
      flex: 1,
      backgroundColor: theme.colors.surface0,
    },
    detailScrollContent: {
      paddingHorizontal: detailPadX,
      paddingTop: topPad,
      paddingBottom: 32,
      maxWidth: 720,
      width: "100%" as const,
      alignSelf: "center" as const,
      gap: 20,
    },
    centeredPageContent: {
      paddingHorizontal: compact ? 16 : 24,
      paddingTop: topPad,
      paddingBottom: 48,
      maxWidth: 720,
      width: "100%" as const,
      alignSelf: "center" as const,
      gap: 24,
    },
    onboardingWrap: {
      paddingHorizontal: compact ? 16 : 24,
      paddingTop: compact ? 28 : 48,
      paddingBottom: 48,
      maxWidth: 540,
      width: "100%" as const,
      alignSelf: "center" as const,
      gap: 20,
    },
    detailFooter: {
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
      paddingHorizontal: detailPadX,
      paddingVertical: compact ? 12 : 14,
    },
    detailFooterInner: {
      maxWidth: 720,
      width: "100%" as const,
      alignSelf: "center" as const,
      gap: 12,
    },
    backBar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    backButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 4,
      paddingVertical: 4,
      paddingRight: 8,
    },
  };
}

function buildSurfaceStyles(theme: PluginHostProps["theme"]) {
  const rowBorderTop = {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  };
  const groupedRowBase = {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 6,
  };
  const groupedRowInteractiveBase = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  };
  return {
    groupedCard: {
      borderRadius: 12,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
      overflow: "hidden" as const,
    },
    groupedRow: groupedRowBase,
    groupedRowBorder: { ...groupedRowBase, ...rowBorderTop },
    groupedRowDimmed: { ...groupedRowBase, opacity: 0.55 },
    groupedRowDimmedBorder: { ...groupedRowBase, ...rowBorderTop, opacity: 0.55 },
    groupedRowGap8: { ...groupedRowBase, gap: 8 },
    groupedRowGap8Border: { ...groupedRowBase, ...rowBorderTop, gap: 8 },
    groupedRowGap12: { ...groupedRowBase, gap: 12 },
    groupedRowInteractive: groupedRowInteractiveBase,
    groupedRowInteractiveBorder: { ...groupedRowInteractiveBase, ...rowBorderTop },
    rowBorderTop,
    hairline: {
      height: 1,
      backgroundColor: theme.colors.border,
    },
    inlineComposer: {
      padding: 14,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
      gap: 12,
    },
    statsRow: {
      flexDirection: "row" as const,
      alignItems: "stretch" as const,
    },
    statCell: {
      flex: 1,
      paddingVertical: 14,
      paddingHorizontal: 12,
      gap: 4,
    },
    statCellBorder: {
      flex: 1,
      paddingVertical: 14,
      paddingHorizontal: 12,
      gap: 4,
      borderLeftWidth: 1,
      borderLeftColor: theme.colors.border,
    },
    statValue: {
      color: theme.colors.foreground,
      fontSize: 18,
      lineHeight: 24,
      fontWeight: "600" as const,
    },
    quoteBlock: {
      paddingLeft: 14,
      borderLeftWidth: 1,
      borderLeftColor: theme.colors.accent,
      gap: 4,
    },
    flex1: { flex: 1 },
    flexColGap4: { flex: 1, gap: 4 },
    rowTopAlign: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 8 },
    rowTopAlignFlex: {
      flex: 1,
      minWidth: 0,
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: 8,
    },
    rowCenter: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
    rowCenterTight: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
    rowBetween: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      gap: 12,
    },
    rowWrap: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
    rowWrapTight: {
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      alignItems: "center" as const,
      gap: 6,
    },
    colGap4: { gap: 4 },
    colGap6: { gap: 6 },
    colGap8: { gap: 8 },
    colGap12: { gap: 12 },
    colGap16: { gap: 16 },
    panelScrollContent: { padding: 16, gap: 20, paddingBottom: 32 },
    pad16: { padding: 16 },
    centeredState: {
      flex: 1,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      padding: 32,
      gap: 8,
    },
  };
}

function buildTypographyStyles(theme: PluginHostProps["theme"], compact: boolean) {
  const rowTitleBase = {
    color: theme.colors.foreground,
    fontSize: compact ? 15 : 14,
    lineHeight: compact ? 21 : 20,
    fontWeight: "500" as const,
  };
  const metaMediumBase = {
    color: theme.colors.foreground,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "500" as const,
  };
  return {
    heroTitle: {
      color: theme.colors.foreground,
      fontSize: compact ? 20 : 22,
      lineHeight: compact ? 28 : 30,
      fontWeight: "600" as const,
    },
    detailTitle: {
      color: theme.colors.foreground,
      fontSize: compact ? 18 : 20,
      lineHeight: compact ? 25 : 28,
      fontWeight: "600" as const,
    },
    sectionHeading: {
      color: theme.colors.foregroundMuted,
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "500" as const,
    },
    rowTitle: rowTitleBase,
    rowTitleFlex: { ...rowTitleBase, flex: 1 },
    body: {
      color: theme.colors.foreground,
      fontSize: compact ? 15 : 14,
      lineHeight: compact ? 23 : 22,
      fontWeight: "400" as const,
    },
    bodySecondary: {
      color: theme.colors.foregroundMuted,
      fontSize: compact ? 14 : 13,
      lineHeight: compact ? 20 : 19,
      fontWeight: "400" as const,
    },
    meta: {
      color: theme.colors.foregroundMuted,
      fontSize: 12,
      lineHeight: 17,
      fontWeight: "400" as const,
    },
    metaMedium: metaMediumBase,
    metaMediumFlex: { ...metaMediumBase, flex: 1 },
    dangerText: {
      color: theme.colors.statusDanger,
      fontSize: 13,
      lineHeight: 18,
    },
    accentText: {
      color: theme.colors.accent,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: "500" as const,
    },
    mono: {
      color: theme.colors.foregroundMuted,
      fontSize: 12,
      lineHeight: 18,
      fontFamily: MONO_FONT,
    },
    codeBlock: {
      color: theme.colors.foregroundMuted,
      fontSize: 12,
      lineHeight: 18,
      fontFamily: MONO_FONT,
      padding: 12,
      borderRadius: 8,
      backgroundColor: theme.colors.surface1,
    },
    inputMultiline: {
      minHeight: 84,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: theme.colors.border,
      color: theme.colors.foreground,
      backgroundColor: theme.colors.surface0,
      fontSize: compact ? 15 : 14,
      lineHeight: 20,
      textAlignVertical: "top" as const,
    },
    inputSingle: {
      paddingHorizontal: 12,
      paddingVertical: compact ? 10 : 8,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: theme.colors.border,
      color: theme.colors.foreground,
      backgroundColor: theme.colors.surface0,
      fontSize: compact ? 15 : 14,
    },
  };
}

export function useEvolutionStyles(theme: PluginHostProps["theme"], compact: boolean) {
  return useMemo(
    () => ({
      ...buildShellStyles(theme, compact),
      ...buildSurfaceStyles(theme),
      ...buildTypographyStyles(theme, compact),
    }),
    [theme, compact],
  );
}

export function StatusDot({ color, size = 8 }: { color: string; size?: number }) {
  const style = useMemo(
    () => ({
      width: size,
      height: size,
      borderRadius: 999,
      backgroundColor: color,
    }),
    [color, size],
  );
  return <View style={style} />;
}

export function ActionButton({
  theme,
  compact,
  label,
  icon,
  variant = "secondary",
  size = "default",
  disabled,
  onPress,
}: {
  theme: PluginHostProps["theme"];
  compact: boolean;
  label: string;
  icon?: string;
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger";
  size?: "default" | "sm";
  disabled?: boolean;
  onPress(): void;
}) {
  const colors = actionColors(theme, variant);
  const geo = resolveButtonGeometry(size, variant, compact);

  const buttonStyle = useMemo(
    () => ({
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 6,
      minHeight: geo.minHeight,
      paddingHorizontal: geo.paddingHorizontal,
      borderRadius: 999,
      backgroundColor: colors.backgroundColor,
      borderWidth: colors.borderColor ? 1 : 0,
      borderColor: colors.borderColor ?? "transparent",
      opacity: disabled ? 0.45 : 1,
    }),
    [colors, disabled, geo.minHeight, geo.paddingHorizontal],
  );

  const textStyle = useMemo(
    () => ({
      color: colors.textColor,
      fontSize: geo.fontSize,
      fontWeight: variant === "primary" ? ("600" as const) : ("500" as const),
    }),
    [colors.textColor, geo.fontSize, variant],
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={buttonStyle}
    >
      {icon ? <Icon name={icon} size={size === "sm" ? 13 : 15} color={colors.textColor} /> : null}
      <Text style={textStyle} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function SegmentedTabs<Value extends string>({
  theme,
  compact,
  value,
  options,
  onChange,
}: {
  theme: PluginHostProps["theme"];
  compact: boolean;
  value: Value;
  options: readonly { value: Value; label: string; count?: number }[];
  onChange(value: Value): void;
}) {
  const trackStyle = useMemo(
    () => ({
      flexDirection: "row" as const,
      alignItems: "center" as const,
      backgroundColor: theme.colors.surface1,
      borderRadius: 999,
      padding: 3,
      gap: 2,
    }),
    [theme.colors.surface1],
  );

  return (
    <View style={trackStyle}>
      {options.map((option) => (
        <SegmentedOption
          key={option.value}
          theme={theme}
          compact={compact}
          option={option}
          active={option.value === value}
          onSelect={onChange}
        />
      ))}
    </View>
  );
}

function SegmentedOption<Value extends string>({
  theme,
  compact,
  option,
  active,
  onSelect,
}: {
  theme: PluginHostProps["theme"];
  compact: boolean;
  option: { value: Value; label: string; count?: number };
  active: boolean;
  onSelect(value: Value): void;
}) {
  const handlePress = useCallback(() => {
    onSelect(option.value);
  }, [onSelect, option.value]);

  const itemStyle = useMemo(
    () => ({
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 4,
      minHeight: compact ? 34 : 28,
      paddingHorizontal: 12,
      borderRadius: 999,
      backgroundColor: active ? theme.colors.surface2 : "transparent",
    }),
    [active, compact, theme.colors.surface2],
  );

  const labelStyle = useMemo(
    () => ({
      color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
      fontSize: 13,
      fontWeight: active ? ("600" as const) : ("400" as const),
    }),
    [active, theme.colors.foreground, theme.colors.foregroundMuted],
  );

  const countStyle = useMemo(
    () => ({
      color: theme.colors.foregroundMuted,
      fontSize: 11,
      fontWeight: "500" as const,
    }),
    [theme.colors.foregroundMuted],
  );

  return (
    <Pressable accessibilityRole="tab" onPress={handlePress} style={itemStyle}>
      <Text style={labelStyle} numberOfLines={1}>
        {option.label}
      </Text>
      {option.count !== undefined && option.count > 0 ? (
        <Text style={countStyle}>{option.count}</Text>
      ) : null}
    </Pressable>
  );
}

export function QuietPill({
  theme,
  label,
  tone = "muted",
  selected = false,
  onPress,
}: {
  theme: PluginHostProps["theme"];
  label: string;
  tone?: BadgeTone;
  selected?: boolean;
  onPress?: () => void;
}) {
  const pillStyle = useMemo(
    () => ({
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: selected ? theme.colors.surface2 : "transparent",
      borderWidth: selected ? 0 : 1,
      borderColor: selected ? "transparent" : theme.colors.border,
    }),
    [selected, theme.colors.border, theme.colors.surface2],
  );
  const textStyle = useMemo(
    () => ({
      color: resolveQuietPillTextColor(theme, selected, tone),
      fontSize: 12,
      fontWeight: selected ? ("600" as const) : ("400" as const),
    }),
    [selected, theme, tone],
  );

  if (!onPress) {
    return (
      <View style={pillStyle}>
        <Text style={textStyle} numberOfLines={1}>
          {label}
        </Text>
      </View>
    );
  }
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={pillStyle}>
      <Text style={textStyle} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ScoreBar({
  theme,
  score,
  verdict,
}: {
  theme: PluginHostProps["theme"];
  score: number;
  verdict: CriticVerdict;
}) {
  const fillColor = toneColor(theme, verdictTone(verdict));
  const clamped = Math.max(4, Math.min(100, Math.round(score)));
  const trackStyle = useMemo(
    () => ({
      height: 4,
      borderRadius: 999,
      backgroundColor: theme.colors.surface2,
      overflow: "hidden" as const,
      flex: 1,
    }),
    [theme.colors.surface2],
  );
  const fillStyle = useMemo(
    () => ({
      height: 4,
      borderRadius: 999,
      backgroundColor: fillColor,
      width: `${clamped}%` as const,
    }),
    [clamped, fillColor],
  );
  return (
    <View style={trackStyle}>
      <View style={fillStyle} />
    </View>
  );
}

export function ToggleSwitch({
  theme,
  value,
  disabled,
  accessibilityLabel,
  onValueChange,
}: {
  theme: PluginHostProps["theme"];
  value: boolean;
  disabled?: boolean;
  accessibilityLabel: string;
  onValueChange(next: boolean): void;
}) {
  const handlePress = useCallback(() => {
    if (!disabled) onValueChange(!value);
  }, [disabled, onValueChange, value]);

  const trackStyle = useMemo(
    () => ({
      width: 42,
      height: 24,
      borderRadius: 999,
      padding: 2,
      justifyContent: "center" as const,
      alignItems: value ? ("flex-end" as const) : ("flex-start" as const),
      backgroundColor: value ? theme.colors.accent : theme.colors.surface2,
      borderWidth: value ? 0 : 1,
      borderColor: value ? "transparent" : theme.colors.border,
      opacity: disabled ? 0.45 : 1,
    }),
    [disabled, theme.colors.accent, theme.colors.border, theme.colors.surface2, value],
  );

  const thumbStyle = useMemo(
    () => ({
      width: 18,
      height: 18,
      borderRadius: 999,
      backgroundColor: value ? theme.colors.accentForeground : theme.colors.foregroundMuted,
    }),
    [theme.colors.accentForeground, theme.colors.foregroundMuted, value],
  );

  const a11yState = useMemo(
    () => ({ checked: value, disabled: Boolean(disabled) }),
    [disabled, value],
  );

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={a11yState}
      disabled={disabled}
      onPress={handlePress}
      style={trackStyle}
    >
      <View style={thumbStyle} />
    </Pressable>
  );
}
