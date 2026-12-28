import type { Theme } from "@/styles/theme";

export function contentLineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.6);
}

export function contentText(
  theme: Theme,
  { compact = false, bold = false }: { compact?: boolean; bold?: boolean } = {},
) {
  const fontSize = compact ? theme.fontSize.base : theme.fontSize.content;
  return {
    fontFamily: theme.fontFamily.ui,
    fontSize,
    fontWeight: bold ? theme.fontWeight.bold : theme.fontWeight.normal,
    lineHeight: compact ? Math.round(fontSize * 1.4) : contentLineHeight(fontSize),
    color: theme.colors.foreground,
  };
}
