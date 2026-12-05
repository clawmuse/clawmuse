import { useCallback, type ReactElement } from "react";
import { FlatList, type ListRenderItemInfo } from "react-native";
import { isNative } from "@/constants/platform";

// NestableScrollContainer is a one-cell VirtualizedList, so a FlatList placed directly in it
// windows against that viewport. Do not put another VirtualizedList inside one of these cells.
// While the inner list still has rows off screen, React Native stops the parent from rendering
// any cell after it, and the projects below that row never appear.
const WINDOW = {
  scrollEnabled: false,
  initialNumToRender: 12,
  maxToRenderPerBatch: 8,
  windowSize: 3,
} as const;

export function SidebarWindowedRows<T>({
  items,
  renderRow,
  keyExtractor,
}: {
  items: readonly T[];
  renderRow: (item: T) => ReactElement;
  keyExtractor: (item: T) => string;
}) {
  const renderItem = useCallback(({ item }: ListRenderItemInfo<T>) => renderRow(item), [renderRow]);
  if (!isNative) return <>{items.map((item) => renderRow(item))}</>;
  return (
    <FlatList
      data={items}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      scrollEnabled={WINDOW.scrollEnabled}
      initialNumToRender={WINDOW.initialNumToRender}
      maxToRenderPerBatch={WINDOW.maxToRenderPerBatch}
      windowSize={WINDOW.windowSize}
    />
  );
}
