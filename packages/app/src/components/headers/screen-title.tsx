import { useMemo, type ReactNode } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { MOBILE_TYPOGRAPHY, MOBILE_UI_FONT_SIZE } from "@/styles/theme";

interface ScreenTitleProps {
  children: ReactNode;
  numberOfLines?: number;
  testID?: string;
  style?: StyleProp<TextStyle>;
}

/**
 * Canonical screen title for use inside `ScreenHeader`. One typography, one
 * color, responsive weight. Leading icons are siblings (HeaderToggleButton,
 * HeaderIconBadge) — never nested inside this component.
 */
export function ScreenTitle({ children, numberOfLines = 1, testID, style }: ScreenTitleProps) {
  const isCompact = useIsCompactFormFactor();
  const combinedStyle = useMemo(
    () => [styles.text, isCompact ? styles.textCompact : styles.textWide, style],
    [isCompact, style],
  );
  return (
    <Text style={combinedStyle} numberOfLines={numberOfLines} testID={testID}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => {
  const compactScale = theme.fontSize.base / MOBILE_UI_FONT_SIZE;
  return {
    text: {
      flexShrink: 1,
      minWidth: 0,
      fontFamily: theme.fontFamily.ui,
      color: theme.colors.foreground,
    },
    textCompact: {
      fontSize: Math.round(MOBILE_TYPOGRAPHY.title.fontSize * compactScale),
      lineHeight: Math.round(MOBILE_TYPOGRAPHY.title.lineHeight * compactScale),
      fontWeight: theme.fontWeight.semibold,
    },
    textWide: {
      fontSize: theme.fontSize.base,
      lineHeight: Math.round(theme.fontSize.base * 1.4),
      fontWeight: theme.fontWeight.medium,
    },
  };
});
