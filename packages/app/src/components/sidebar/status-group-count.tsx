import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { StatusBucket } from "@/hooks/sidebar-status-view-model";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";

export type StatusGroupCountPresentation =
  | { kind: "pill"; label: string; variant: StatusBadgeVariant }
  | { kind: "plain"; label: string }
  | null;

interface StatusGroupCountProps {
  bucket: StatusBucket;
  count: number;
  collapsed: boolean;
}

export function resolveStatusGroupCountPresentation(
  input: StatusGroupCountProps,
): StatusGroupCountPresentation {
  const { bucket, count, collapsed } = input;
  if (count <= 0) return null;
  const label = String(count);
  switch (bucket) {
    case "needs_input":
      return { kind: "pill", label, variant: "warning" };
    case "failed":
      return { kind: "pill", label, variant: "error" };
    case "running":
    case "waiting":
      return { kind: "pill", label, variant: "running" };
    case "attention":
      return { kind: "pill", label, variant: "muted" };
    case "done":
      return collapsed ? { kind: "plain", label } : null;
  }
}

export function StatusGroupCount(props: StatusGroupCountProps) {
  const count = resolveStatusGroupCountPresentation(props);
  if (!count) return null;
  return (
    <View style={styles.slot} testID={`sidebar-status-group-count-${props.bucket}`}>
      {count.kind === "pill" ? (
        <StatusBadge label={count.label} variant={count.variant} size="xs" />
      ) : (
        <Text style={styles.done} numberOfLines={1}>
          {count.label}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  done: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    fontVariant: ["tabular-nums"],
    color: theme.colors.foregroundExtraMuted,
  },
}));
