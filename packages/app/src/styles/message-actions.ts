import { StyleSheet } from "react-native-unistyles";
import { bySizing } from "@/components/ui/control-sizing";

export const messageActionStyles = StyleSheet.create((theme) => ({
  // Cindy uses 44pt touch targets separated by 2pt, rather than overlapping hitSlop.
  button: {
    minWidth: bySizing({ touch: 44, pointer: 0 }),
    minHeight: bySizing({ touch: 44, pointer: 0 }),
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    borderRadius: theme.borderRadius.full,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    minHeight: bySizing({ touch: 44, pointer: 28 }),
    gap: bySizing({ touch: 2, pointer: theme.spacing[2] }),
  },
}));
