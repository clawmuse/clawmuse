import type { MutableRefObject, ReactElement, RefObject } from "react";
import type { ScrollView, StyleProp, ViewStyle } from "react-native";
import type { GestureType } from "react-native-gesture-handler";
import type { SharedValue } from "react-native-reanimated";
import type { DraggableRenderItemInfo } from "./draggable-list.types";

export interface SortableInlineItemBounds {
  x: number;
  width: number;
}

export interface SortableInlineItemStyle {
  minWidth?: number;
  maxWidth?: number;
  flexShrink?: number;
  marginLeft?: number;
  marginRight?: number;
}

export interface SortableInlineListProps<T> {
  data: T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (info: DraggableRenderItemInfo<T>) => ReactElement;
  onDragEnd?: (data: T[], movedKey: string) => void;
  style?: StyleProp<ViewStyle>;
  useDragHandle?: boolean;
  disabled?: boolean;
  activationDistance?: number;
  onDragBegin?: () => void;
  onDragRelease?: () => void;
  /** An enclosing scope owns the drag, and the list names its items to it. Without one, items stay put unless `onDragEnd` is given. */
  externalDndContext?: boolean;
  activeId?: string | null;
  getItemData?: (item: T, index: number) => Record<string, unknown>;
  /** Sizes each item's wrapper, which is the list's flex child. */
  itemStyle?: SortableInlineItemStyle;
  /** Reports each item wrapper's horizontal bounds relative to its parent container. */
  onItemLayout?: (id: string, bounds: SortableInlineItemBounds) => void;
  /** Native-only: external gesture (such as the compact sidebar close pan) blocked while dragging. */
  panelGestureRef?: MutableRefObject<GestureType | undefined>;
  /** Native-only: horizontal scroll container and layout metrics for edge auto-scrolling. */
  scrollViewRef?: RefObject<ScrollView | null>;
  scrollOffset?: SharedValue<number>;
  viewportWidth?: number;
  contentWidth?: number;
}
