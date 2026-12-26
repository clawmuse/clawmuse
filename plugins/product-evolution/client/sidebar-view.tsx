import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  useWorkspace,
  useWorkspaces,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";

function indicatorColor(
  theme: PluginSidebarViewProps["theme"],
  indicator: "needs_input" | "failed" | "running" | "attention" | "waiting" | "done",
): string {
  switch (indicator) {
    case "failed":
      return theme.colors.statusDanger;
    case "needs_input":
      return theme.colors.statusWarning;
    case "attention":
      return theme.colors.accent;
    case "running":
      return theme.colors.statusSuccess;
    case "waiting":
    case "done":
      return theme.colors.foregroundMuted;
  }
}

function DecisionWorkspaceRow({
  reference,
  active,
  navigation,
  theme,
}: {
  reference: WorkspaceRef;
  active: boolean;
  navigation: PluginSidebarViewProps["navigation"];
  theme: PluginSidebarViewProps["theme"];
}) {
  const workspace = useWorkspace(reference);
  const handlePress = useCallback(() => {
    navigation.openWorkspace(reference);
  }, [navigation, reference]);

  const isHighlighted =
    workspace?.indicator === "needs_input" ||
    workspace?.indicator === "failed" ||
    workspace?.indicator === "attention";
  const dotColor = workspace
    ? indicatorColor(theme, workspace.indicator)
    : theme.colors.foregroundMuted;

  const styles = useMemo(
    () => ({
      row: {
        minHeight: 38,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 8,
        backgroundColor: active ? theme.colors.surface2 : "transparent",
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
      },
      dot: {
        width: 7,
        height: 7,
        borderRadius: 999,
        backgroundColor: dotColor,
      },
      body: { flex: 1, gap: 2 },
      title: {
        color: theme.colors.foreground,
        fontSize: 13,
        lineHeight: 18,
        fontWeight: isHighlighted ? ("600" as const) : ("400" as const),
      },
      meta: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        lineHeight: 15,
      },
    }),
    [active, dotColor, isHighlighted, theme],
  );

  if (!workspace || workspace.background) return null;

  const diffLabel = workspace.diffStat
    ? `+${workspace.diffStat.additions} -${workspace.diffStat.deletions}`
    : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${workspace.projectDisplayName} ${workspace.title ?? workspace.name}`}
      onPress={handlePress}
      style={styles.row}
    >
      <View style={styles.dot} />
      <View style={styles.body}>
        <Text numberOfLines={1} style={styles.title}>
          {workspace.title ?? workspace.name}
        </Text>
        <Text numberOfLines={1} style={styles.meta}>
          {workspace.projectDisplayName}
          {workspace.indicatorLabel ? ` · ${workspace.indicatorLabel}` : ""}
          {diffLabel ? ` · ${diffLabel}` : ""}
        </Text>
      </View>
    </Pressable>
  );
}

const BUCKET_ORDER = ["urgent", "attention", "running", "done"] as const;
type BucketKey = (typeof BUCKET_ORDER)[number];

const BUCKET_TITLES: Record<BucketKey, string> = {
  urgent: "需立刻介入",
  attention: "待你验收",
  running: "正在推进",
  done: "近期完成",
};

function BucketSection({
  bucketKey,
  items,
  activeWorkspaceKey,
  showDone,
  previewDoneCount,
  onToggleDone,
  navigation,
  theme,
}: {
  bucketKey: BucketKey;
  items: readonly WorkspaceRef[];
  activeWorkspaceKey: string | null;
  showDone: boolean;
  previewDoneCount: number;
  onToggleDone(): void;
  navigation: PluginSidebarViewProps["navigation"];
  theme: PluginSidebarViewProps["theme"];
}) {
  const isDoneBucket = bucketKey === "done";
  const visibleItems = isDoneBucket && !showDone ? items.slice(0, previewDoneCount) : items;
  const hasHiddenDone = isDoneBucket && items.length > previewDoneCount;

  const styles = useMemo(
    () => ({
      section: { gap: 2 },
      header: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        paddingHorizontal: 12,
        paddingTop: 10,
        paddingBottom: 4,
      },
      title: {
        color: bucketKey === "urgent" ? theme.colors.statusWarning : theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "500" as const,
      },
      toggle: { color: theme.colors.foregroundMuted, fontSize: 11 },
    }),
    [bucketKey, theme],
  );

  const handleHeaderPress = useCallback(() => {
    if (hasHiddenDone) onToggleDone();
  }, [hasHiddenDone, onToggleDone]);

  if (items.length === 0) return null;

  return (
    <View style={styles.section}>
      <Pressable accessibilityRole="button" onPress={handleHeaderPress} style={styles.header}>
        <Text style={styles.title}>
          {BUCKET_TITLES[bucketKey]} · {items.length}
        </Text>
        {hasHiddenDone ? <Text style={styles.toggle}>{showDone ? "收起" : "全部"}</Text> : null}
      </Pressable>
      {visibleItems.map((reference) => (
        <DecisionWorkspaceRow
          key={reference.key}
          reference={reference}
          active={activeWorkspaceKey === reference.key}
          navigation={navigation}
          theme={theme}
        />
      ))}
    </View>
  );
}

export function DecisionSidebarView({ active, navigation, theme }: PluginSidebarViewProps) {
  const [showDone, setShowDone] = useState(false);

  const toggleDone = useCallback(() => {
    setShowDone((prev) => !prev);
  }, []);

  const grouped = useWorkspaces({
    where: (workspace) => !workspace.background && workspace.archivingAt === null,
    orderBy: ["statusEnteredAt", "desc"],
    groupBy: (workspace) => {
      if (workspace.indicator === "failed" || workspace.indicator === "needs_input") {
        return { key: "urgent", title: BUCKET_TITLES.urgent };
      }
      if (workspace.indicator === "attention") {
        return { key: "attention", title: BUCKET_TITLES.attention };
      }
      if (workspace.indicator === "running") {
        return { key: "running", title: BUCKET_TITLES.running };
      }
      return { key: "done", title: BUCKET_TITLES.done };
    },
  });

  const buckets = useMemo(() => {
    const map = new Map<string, readonly WorkspaceRef[]>();
    for (const group of grouped) {
      map.set(group.key, group.items);
    }
    return BUCKET_ORDER.map((key) => ({
      key,
      items: map.get(key) ?? [],
    }));
  }, [grouped]);

  const urgentCount =
    (buckets.find((b) => b.key === "urgent")?.items.length ?? 0) +
    (buckets.find((b) => b.key === "attention")?.items.length ?? 0);

  const styles = useMemo(
    () => ({
      scrollContent: { paddingHorizontal: 4, paddingVertical: 4, gap: 4 },
      empty: {
        padding: 16,
        color: theme.colors.foregroundMuted,
        fontSize: 12,
      },
    }),
    [theme],
  );

  const totalCount = buckets.reduce((sum, bucket) => sum + bucket.items.length, 0);

  return (
    <ScrollView contentContainerStyle={styles.scrollContent}>
      {totalCount === 0 ? (
        <Text style={styles.empty}>暂无工作区</Text>
      ) : (
        buckets.map((bucket) => (
          <BucketSection
            key={bucket.key}
            bucketKey={bucket.key}
            items={bucket.items}
            activeWorkspaceKey={active?.workspace?.key ?? null}
            showDone={showDone}
            previewDoneCount={urgentCount === 0 ? 6 : 3}
            onToggleDone={toggleDone}
            navigation={navigation}
            theme={theme}
          />
        ))
      )}
    </ScrollView>
  );
}
