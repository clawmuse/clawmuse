import { useCallback, useId, useLayoutEffect, useMemo, useRef, type ReactElement } from "react";
import { View } from "react-native";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS, useCombinedRefs } from "@dnd-kit/utilities";
import { useDragHandleProps } from "./use-drag-handle.web";
import { useDragReorderState } from "./drag-reorder";
import type { DraggableRenderItemInfo } from "./draggable-list.types";
import type {
  SortableInlineItemBounds,
  SortableInlineItemStyle,
  SortableInlineListProps,
} from "./sortable-inline-list.types";

export type { SortableInlineItemStyle, SortableInlineListProps };

const restrictToHorizontalAxis: Modifier = ({ transform }) => ({
  ...transform,
  y: 0,
});

const DND_MODIFIERS: Modifier[] = [restrictToHorizontalAxis];
const TOUCH_ACTIVATION_CONSTRAINT = { delay: 180, tolerance: 8 };

function SortableItem<T>({
  id,
  ids,
  containerId,
  item,
  index,
  renderItem,
  activeId,
  itemData,
  externalDndContext,
  itemStyle,
  onItemLayout,
}: {
  id: string;
  ids: string[];
  containerId: string;
  item: T;
  index: number;
  renderItem: (info: DraggableRenderItemInfo<T>) => ReactElement;
  activeId: string | null;
  itemData?: Record<string, unknown>;
  externalDndContext: boolean;
  itemStyle?: SortableInlineItemStyle;
  onItemLayout?: (id: string, bounds: SortableInlineItemBounds) => void;
}): ReactElement {
  const data = useMemo(
    () => ({ sortable: { containerId, index, items: ids }, ...itemData }),
    [containerId, index, ids, itemData],
  );
  const draggable = useDraggable({
    id,
    data,
    disabled: !externalDndContext,
    attributes: { roleDescription: "sortable" },
  });
  const droppable = useDroppable({
    id,
    data,
    disabled: !externalDndContext,
    resizeObserverConfig: { updateMeasurementsFor: ids },
  });

  const nodeRef = useCombinedRefs(draggable.setNodeRef, droppable.setNodeRef);
  const elementRef = useRef<HTMLDivElement | null>(null);
  const attachRef = useCallback(
    (node: HTMLDivElement | null) => {
      elementRef.current = node;
      nodeRef(node);
    },
    [nodeRef],
  );

  // Re-measure when `index` changes so equal-width reorders still report updated `x`.
  useLayoutEffect(() => {
    if (!onItemLayout) return;
    const node = elementRef.current;
    const parent = node?.parentElement;
    if (!node || !parent) return;
    const report = () => {
      const nodeRect = node.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      onItemLayout(id, {
        x: nodeRect.left - (parentRect.left + parent.clientLeft) + parent.scrollLeft,
        width: nodeRect.width,
      });
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => observer.disconnect();
  }, [id, index, onItemLayout]);

  const drag = useCallback(() => {
    // dnd-kit handles drag initiation via listeners
    // This is a no-op but matches the mobile API
  }, []);

  // The drag scope draws the insertion marker and the moving chip, so the row stays put.
  const style = useMemo(
    () => ({
      display: "flex" as const,
      flexDirection: "row" as const,
      flexGrow: 0,
      ...itemStyle,
      opacity: draggable.isDragging ? 0.3 : 1,
      zIndex: draggable.isDragging ? 1000 : 1,
    }),
    [draggable.isDragging, itemStyle],
  );

  const info: DraggableRenderItemInfo<T> = {
    item,
    index,
    drag,
    isActive: activeId === id,
    dragHandleProps: useDragHandleProps(true, draggable),
  };

  return (
    <div ref={attachRef} style={style}>
      {renderItem(info)}
    </div>
  );
}

function StandaloneSortableItem<T>({
  id,
  item,
  index,
  renderItem,
  activeId,
  useDragHandle,
  disabled,
  itemData,
}: {
  id: string;
  item: T;
  index: number;
  renderItem: (info: DraggableRenderItemInfo<T>) => ReactElement;
  activeId: string | null;
  useDragHandle: boolean;
  disabled: boolean;
  itemData?: Record<string, unknown>;
}): ReactElement {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled, data: itemData });

  const drag = useCallback(() => {
    // dnd-kit handles drag initiation via listeners
    // This is a no-op but matches the mobile API
  }, []);

  const baseTransform = CSS.Transform.toString(
    transform && isDragging ? { ...transform, scaleX: 1, scaleY: 1 } : transform,
  );
  const scaleTransform = isDragging ? "scale(1.01)" : "";
  const combinedTransform = [baseTransform, scaleTransform].filter(Boolean).join(" ");

  const style = useMemo(
    () => ({
      transform: combinedTransform || undefined,
      transition,
      opacity: isDragging ? 0.9 : 1,
      zIndex: isDragging ? 1000 : 1,
    }),
    [combinedTransform, transition, isDragging],
  );

  const info: DraggableRenderItemInfo<T> = {
    item,
    index,
    drag,
    isActive: activeId === id,
    dragHandleProps: useDragHandle
      ? {
          attributes: attributes as unknown as Record<string, unknown>,
          listeners: listeners as unknown as Record<string, unknown>,
          setActivatorNodeRef: setActivatorNodeRef as unknown as (node: unknown) => void,
        }
      : undefined,
  };

  const wrapperProps = useDragHandle
    ? { ref: setNodeRef }
    : { ref: setNodeRef, ...attributes, ...listeners };

  return (
    <div {...wrapperProps} style={style}>
      {renderItem(info)}
    </div>
  );
}

function StandaloneSortableInlineList<T>({
  data,
  keyExtractor,
  renderItem,
  onDragEnd,
  style,
  useDragHandle = false,
  disabled = false,
  activationDistance = 8,
  onDragBegin,
  onDragRelease,
  getItemData,
}: SortableInlineListProps<T>): ReactElement {
  const { activeId, items, handlers } = useDragReorderState({
    data,
    keyExtractor,
    onDragEnd,
    onDragBegin,
    disabled,
  });

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: activationDistance,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: TOUCH_ACTIVATION_CONSTRAINT,
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleDragCancel = useCallback(() => {
    handlers.onDragCancel();
    onDragRelease?.();
  }, [handlers, onDragRelease]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      handlers.onDragEnd(event);
      onDragRelease?.();
    },
    [handlers, onDragRelease],
  );

  const ids = useMemo(
    () => items.map((item, index) => keyExtractor(item, index)),
    [items, keyExtractor],
  );

  const renderedItems = (
    <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
      {items.map((item, index) => {
        const id = ids[index]!;
        return (
          <StandaloneSortableItem
            key={id}
            id={id}
            item={item}
            index={index}
            renderItem={renderItem}
            activeId={activeId}
            useDragHandle={useDragHandle}
            disabled={disabled}
            itemData={getItemData?.(item, index)}
          />
        );
      })}
    </SortableContext>
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={DND_MODIFIERS}
      onDragStart={handlers.onDragStart}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      {style ? <View style={style}>{renderedItems}</View> : renderedItems}
    </DndContext>
  );
}

export function SortableInlineList<T>(props: SortableInlineListProps<T>) {
  const {
    data,
    keyExtractor,
    renderItem,
    onDragEnd,
    externalDndContext = false,
    activeId = null,
    getItemData,
    itemStyle,
    onItemLayout,
  } = props;
  const ids = useMemo(
    () => data.map((item, index) => keyExtractor(item, index)),
    [data, keyExtractor],
  );
  const containerId = useId();

  if (onDragEnd && !externalDndContext) {
    return <StandaloneSortableInlineList {...props} />;
  }

  return data.map((item, index) => {
    const id = ids[index]!;
    return (
      <SortableItem
        key={id}
        id={id}
        ids={ids}
        containerId={containerId}
        item={item}
        index={index}
        renderItem={renderItem}
        activeId={activeId}
        itemData={getItemData?.(item, index)}
        externalDndContext={externalDndContext}
        itemStyle={itemStyle}
        onItemLayout={onItemLayout}
      />
    );
  });
}
