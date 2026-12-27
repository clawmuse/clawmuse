import {
  createContext,
  useContext,
  useRef,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
} from "react";
import { Platform } from "react-native";
import { Gesture, PointerType, State, type GestureType } from "react-native-gesture-handler";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { BackPressSource } from "@/components/ui/isolated-bottom-sheet-modal";
import { isWeb } from "@/constants/platform";
import { useHorizontalScrollOptional } from "@/contexts/horizontal-scroll-context";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import {
  useLeadingRegionLayout,
  useTrailingRegionLayout,
  useViewportSnapshot,
} from "@/shell-layout";
import { selectPresentedMobilePanel, usePanelStore } from "@/stores/panel-store";
import {
  canBeginMobilePanelGesture,
  getMobilePanelGesturePosition,
  isMobilePanelGestureCurrent,
  resolveMobilePanelGestureTarget,
  type MobilePanelCommit,
} from "./model";
import { useMobilePanelGestureRefs, useMobilePanelsRuntime } from "./provider";
import {
  isTouchInBottomSafeArea,
  MOBILE_PANEL_OPEN_EDGE_WIDTH,
  resolveMobilePanelGestureIntent,
} from "./gesture-intent";

/**
 * A horizontal scroller keeps the touches that start on it: no mobile panel opens or closes under
 * it, and once it scrolls a parent pan such as a sheet's cannot take the touch.
 */
export function usePanelAwareHorizontalScrollGesture() {
  const panelGestures = useMobilePanelGestureRefs();
  const explorerCloseGesture = useFileExplorerCloseGestureRef();
  return useMemo(() => {
    const blocked = explorerCloseGesture ? [...panelGestures, explorerCloseGesture] : panelGestures;
    return Gesture.Native()
      .blocksExternalGesture(...blocked)
      .disallowInterruption(true)
      .shouldCancelWhenOutside(false);
  }, [explorerCloseGesture, panelGestures]);
}

function useGestureState() {
  return {
    startedRevision: useSharedValue(-1),
    startPosition: useSharedValue(0),
    touchStartX: useSharedValue(0),
    touchStartY: useSharedValue(0),
  };
}

/**
 * Gates a sidebar pan on the UI thread. The sidebar flips between the dock and the overlay at
 * runtime, and on Android flipping the handler's `.enabled()` config from false back to true left
 * it inert until the app reloaded (RNGH 2.32), so `.enabled()` only carries the device capability.
 */
function useGestureGate(enabled: boolean) {
  return useDerivedValue(() => enabled, [enabled]);
}

function useOpenTouchBounds() {
  const { width, height, safeArea } = useViewportSnapshot();
  return {
    windowWidth: width,
    windowHeight: height,
    bottomExclusionInset: Platform.OS === "ios" ? safeArea.bottom : 0,
  };
}

function recordOpenTouchDown(input: {
  touch: { absoluteX: number; absoluteY: number } | undefined;
  windowHeight: number;
  bottomExclusionInset: number;
  touchStartX: { value: number };
  touchStartY: { value: number };
  stateManager: { fail: () => void };
}) {
  "worklet";
  if (!input.touch) {
    return;
  }
  if (
    isTouchInBottomSafeArea({
      startY: input.touch.absoluteY,
      windowHeight: input.windowHeight,
      bottomInset: input.bottomExclusionInset,
    })
  ) {
    input.stateManager.fail();
    return;
  }
  input.touchStartX.value = input.touch.absoluteX;
  input.touchStartY.value = input.touch.absoluteY;
}

function useRevisionCommit(action: () => void) {
  const { abortPendingCommit } = useMobilePanelsRuntime();
  return useCallback(
    (commit: MobilePanelCommit) => {
      const current = usePanelStore.getState().mobilePanel;
      if (current.revision !== commit.startedRevision || current.target !== commit.origin) {
        return;
      }
      action();
      if (usePanelStore.getState().mobilePanel.revision === commit.startedRevision) {
        scheduleOnUI(abortPendingCommit, commit.startedRevision + 1);
      }
    },
    [abortPendingCommit, action],
  );
}

interface EdgeSwipe {
  revision: number;
  cancelledAt: number | null;
}

// Android cancels the app's touch when it takes over a swipe. Back arrives on release,
// without an edge identifier. Expire abandoned swipes so a later Back key still navigates.
const EDGE_BACK_TIMEOUT_MS = 1500;

export function useOpenAgentListGesture(enabled: boolean, edgeBack?: BackPressSource) {
  const {
    beginGesture,
    cancelGesture,
    finishGesture,
    leftOpenGestureRef,
    motionState,
    openGesturesBlocked,
    readPosition,
    updateGesture,
  } = useMobilePanelsRuntime();
  const { width } = useLeadingRegionLayout();
  const { windowWidth, windowHeight, bottomExclusionInset } = useOpenTouchBounds();
  const { touchScreen: hasTouchScreen } = usePointerCapabilities();
  // Phone web keeps interior swipes for the page's horizontal scrollers; the wide overlay opens
  // from anywhere in the workspace.
  const isCompact = useIsCompactFormFactor();
  const openFromEdgeOnly = isWeb && isCompact;
  const horizontalScroll = useHorizontalScrollOptional();
  const { startedRevision, startPosition, touchStartX, touchStartY } = useGestureState();
  const showMobileAgentList = usePanelStore((state) => state.showMobileAgentList);
  const commit = useRevisionCommit(showMobileAgentList);
  const gate = useGestureGate(enabled);
  const trackEdgeBack = enabled && edgeBack !== undefined;
  const pendingBack = useSharedValue<EdgeSwipe | null>(null);

  useEffect(() => {
    if (!enabled || !edgeBack) return;
    const unsubscribe = edgeBack.subscribe(() => {
      const swipe = pendingBack.value;
      if (!swipe || swipe.cancelledAt === null) return false;
      pendingBack.value = null;
      const state = usePanelStore.getState();
      if (
        Date.now() - swipe.cancelledAt > EDGE_BACK_TIMEOUT_MS ||
        state.mobilePanel.revision !== swipe.revision ||
        selectPresentedMobilePanel(state) !== "agent" ||
        openGesturesBlocked.value
      )
        return false;
      showMobileAgentList();
      return true;
    });
    return () => {
      unsubscribe();
      pendingBack.value = null;
    };
  }, [edgeBack, enabled, openGesturesBlocked, pendingBack, showMobileAgentList]);

  return useMemo(
    () =>
      Gesture.Pan()
        .withRef(leftOpenGestureRef)
        .enabled(hasTouchScreen)
        .manualActivation(true)
        .onTouchesDown((event, stateManager) => {
          if (trackEdgeBack) {
            const touch = event.changedTouches[0];
            const leftEdge =
              event.pointerType === PointerType.TOUCH &&
              event.numberOfTouches === 1 &&
              touch &&
              touch.absoluteX <= MOBILE_PANEL_OPEN_EDGE_WIDTH;
            const canOpen =
              gate.value &&
              !openGesturesBlocked.value &&
              motionState.value.motionTarget === "agent";
            pendingBack.value =
              leftEdge && canOpen
                ? { revision: motionState.value.revision, cancelledAt: null }
                : null;
          }
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }
          startedRevision.value = -1;
          if (!gate.value || event.pointerType !== PointerType.TOUCH) {
            stateManager.fail();
            return;
          }
          recordOpenTouchDown({
            touch: event.changedTouches[0],
            windowHeight,
            bottomExclusionInset,
            touchStartX,
            touchStartY,
            stateManager,
          });
        })
        .onTouchesMove((event, stateManager) => {
          const touch = event.changedTouches[0];
          if (!touch || event.numberOfTouches !== 1) {
            stateManager.fail();
            return;
          }
          const deltaX = touch.absoluteX - touchStartX.value;
          const deltaY = touch.absoluteY - touchStartY.value;
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }

          const panIntent = resolveMobilePanelGestureIntent({
            enabled: gate.value,
            deltaX,
            deltaY,
            direction: 1,
            openGesturesBlocked: openGesturesBlocked.value,
            openEdge: openFromEdgeOnly ? { startX: touchStartX.value, windowWidth } : null,
          });
          if (
            !canBeginMobilePanelGesture({
              state: motionState.value,
              origin: "agent",
              destination: "agent-list",
              position: readPosition(),
            }) ||
            horizontalScroll?.isAnyScrolledRight.value ||
            panIntent === "fail"
          ) {
            stateManager.fail();
            return;
          }
          if (panIntent === "activate") {
            stateManager.activate();
          }
        })
        .onStart(() => {
          const held = beginGesture({ origin: "agent", destination: "agent-list" });
          startedRevision.value = held.startedRevision;
          startPosition.value = held.startPosition;
        })
        .onUpdate((event) => {
          updateGesture(
            startedRevision.value,
            getMobilePanelGesturePosition({
              origin: "agent",
              destination: "agent-list",
              startPosition: startPosition.value,
              translationX: event.translationX,
              width,
            }),
          );
        })
        .onEnd((event, success) => {
          const target = resolveMobilePanelGestureTarget({
            origin: "agent",
            destination: "agent-list",
            position: readPosition(),
            translationX: event.translationX,
            velocityX: event.velocityX,
            width,
          });
          const result = finishGesture({
            startedRevision: startedRevision.value,
            target,
            success,
          });
          if (result) {
            scheduleOnRN(commit, result);
          }
        })
        .onFinalize((event) => {
          if (trackEdgeBack && pendingBack.value) {
            pendingBack.value =
              event.state === State.CANCELLED && !openGesturesBlocked.value
                ? { revision: pendingBack.value.revision, cancelledAt: Date.now() }
                : null;
          }
          // On iOS, RNGH 2.32 resets _lastState before UIKit delivers touchesCancelled, so
          // onEnd is skipped when an active pan is cancelled by a system gesture.
          cancelGesture(startedRevision.value);
          startedRevision.value = -1;
        }),
    [
      beginGesture,
      bottomExclusionInset,
      cancelGesture,
      commit,
      finishGesture,
      gate,
      hasTouchScreen,
      horizontalScroll?.isAnyScrolledRight,
      leftOpenGestureRef,
      motionState,
      openFromEdgeOnly,
      openGesturesBlocked,
      pendingBack,
      readPosition,
      startPosition,
      startedRevision,
      touchStartX,
      touchStartY,
      trackEdgeBack,
      updateGesture,
      width,
      windowHeight,
      windowWidth,
    ],
  );
}

export function useCloseAgentListGesture(enabled = true) {
  const {
    beginGesture,
    cancelGesture,
    finishGesture,
    leftCloseGestureRef,
    motionState,
    readPosition,
    updateGesture,
  } = useMobilePanelsRuntime();
  const { width } = useLeadingRegionLayout();
  const { touchScreen: hasTouchScreen } = usePointerCapabilities();
  const { startedRevision, startPosition, touchStartX, touchStartY } = useGestureState();
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const commit = useRevisionCommit(showMobileAgent);
  const gate = useGestureGate(enabled);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .withRef(leftCloseGestureRef)
        .enabled(hasTouchScreen)
        .manualActivation(true)
        .onTouchesDown((event, stateManager) => {
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }
          startedRevision.value = -1;
          if (!gate.value || event.pointerType !== PointerType.TOUCH) {
            stateManager.fail();
            return;
          }
          const touch = event.changedTouches[0];
          if (touch) {
            touchStartX.value = touch.absoluteX;
            touchStartY.value = touch.absoluteY;
          }
        })
        .onTouchesMove((event, stateManager) => {
          const touch = event.changedTouches[0];
          if (!touch || event.numberOfTouches !== 1) {
            stateManager.fail();
            return;
          }
          const deltaX = touch.absoluteX - touchStartX.value;
          const deltaY = touch.absoluteY - touchStartY.value;
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }

          const panIntent = resolveMobilePanelGestureIntent({
            enabled: gate.value,
            deltaX,
            deltaY,
            direction: -1,
            openGesturesBlocked: false,
            openEdge: null,
          });
          if (
            !canBeginMobilePanelGesture({
              state: motionState.value,
              origin: "agent-list",
              destination: "agent",
              position: readPosition(),
            }) ||
            panIntent === "fail"
          ) {
            stateManager.fail();
            return;
          }
          if (panIntent === "activate") {
            stateManager.activate();
          }
        })
        .onStart(() => {
          const held = beginGesture({
            origin: "agent-list",
            destination: "agent",
          });
          startedRevision.value = held.startedRevision;
          startPosition.value = held.startPosition;
        })
        .onUpdate((event) => {
          updateGesture(
            startedRevision.value,
            getMobilePanelGesturePosition({
              origin: "agent-list",
              destination: "agent",
              startPosition: startPosition.value,
              translationX: event.translationX,
              width,
            }),
          );
        })
        .onEnd((event, success) => {
          const target = resolveMobilePanelGestureTarget({
            origin: "agent-list",
            destination: "agent",
            position: readPosition(),
            translationX: event.translationX,
            velocityX: event.velocityX,
            width,
          });
          const result = finishGesture({
            startedRevision: startedRevision.value,
            target,
            success,
          });
          if (result) {
            scheduleOnRN(commit, result);
          }
        })
        .onFinalize(() => {
          cancelGesture(startedRevision.value);
          startedRevision.value = -1;
        }),
    [
      beginGesture,
      cancelGesture,
      commit,
      gate,
      hasTouchScreen,
      finishGesture,
      leftCloseGestureRef,
      motionState,
      readPosition,
      startPosition,
      startedRevision,
      touchStartX,
      touchStartY,
      updateGesture,
      width,
    ],
  );

  return { gesture, gestureRef: leftCloseGestureRef };
}

interface OpenFileExplorerGestureOptions {
  enabled: boolean;
  onOpen: () => void;
}

export function useOpenFileExplorerGesture({ enabled, onOpen }: OpenFileExplorerGestureOptions) {
  const {
    beginGesture,
    cancelGesture,
    finishGesture,
    leftOpenGestureRef,
    motionState,
    openGesturesBlocked,
    readPosition,
    rightOpenGestureRef,
    updateGesture,
  } = useMobilePanelsRuntime();
  const { width } = useTrailingRegionLayout();
  const { windowWidth, windowHeight, bottomExclusionInset } = useOpenTouchBounds();
  const { startedRevision, startPosition, touchStartX, touchStartY } = useGestureState();
  const commit = useRevisionCommit(onOpen);

  return useMemo(
    () =>
      Gesture.Pan()
        .withRef(rightOpenGestureRef)
        .simultaneousWithExternalGesture(leftOpenGestureRef)
        .enabled(enabled)
        .manualActivation(true)
        .onTouchesDown((event, stateManager) => {
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }
          startedRevision.value = -1;
          recordOpenTouchDown({
            touch: event.changedTouches[0],
            windowHeight,
            bottomExclusionInset,
            touchStartX,
            touchStartY,
            stateManager,
          });
        })
        .onTouchesMove((event, stateManager) => {
          const touch = event.changedTouches[0];
          if (!touch || event.numberOfTouches !== 1) {
            stateManager.fail();
            return;
          }
          const deltaX = touch.absoluteX - touchStartX.value;
          const deltaY = touch.absoluteY - touchStartY.value;
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }

          const panIntent = resolveMobilePanelGestureIntent({
            enabled: enabled,
            deltaX,
            deltaY,
            direction: -1,
            openGesturesBlocked: openGesturesBlocked.value,
            openEdge: isWeb ? { startX: touchStartX.value, windowWidth } : null,
          });
          if (
            !canBeginMobilePanelGesture({
              state: motionState.value,
              origin: "agent",
              destination: "file-explorer",
              position: readPosition(),
            }) ||
            panIntent === "fail"
          ) {
            stateManager.fail();
            return;
          }
          if (panIntent === "activate") {
            stateManager.activate();
          }
        })
        .onStart(() => {
          const held = beginGesture({
            origin: "agent",
            destination: "file-explorer",
          });
          startedRevision.value = held.startedRevision;
          startPosition.value = held.startPosition;
        })
        .onUpdate((event) => {
          updateGesture(
            startedRevision.value,
            getMobilePanelGesturePosition({
              origin: "agent",
              destination: "file-explorer",
              startPosition: startPosition.value,
              translationX: event.translationX,
              width,
            }),
          );
        })
        .onEnd((event, success) => {
          const target = resolveMobilePanelGestureTarget({
            origin: "agent",
            destination: "file-explorer",
            position: readPosition(),
            translationX: event.translationX,
            velocityX: event.velocityX,
            width,
          });
          const result = finishGesture({
            startedRevision: startedRevision.value,
            target,
            success,
          });
          if (result) {
            scheduleOnRN(commit, result);
          }
        })
        .onFinalize(() => {
          cancelGesture(startedRevision.value);
          startedRevision.value = -1;
        }),
    [
      beginGesture,
      bottomExclusionInset,
      cancelGesture,
      commit,
      enabled,
      finishGesture,
      leftOpenGestureRef,
      motionState,
      openGesturesBlocked,
      readPosition,
      rightOpenGestureRef,
      startPosition,
      startedRevision,
      touchStartX,
      touchStartY,
      updateGesture,
      width,
      windowHeight,
      windowWidth,
    ],
  );
}

export const FileExplorerCloseGestureContext = createContext<RefObject<
  GestureType | undefined
> | null>(null);

export function useCloseFileExplorerGesture(enabled = true) {
  const rightCloseGestureRef = useRef<GestureType | undefined>(undefined);
  const { beginGesture, cancelGesture, finishGesture, motionState, readPosition, updateGesture } =
    useMobilePanelsRuntime();
  const { width } = useTrailingRegionLayout();
  const { startedRevision, startPosition, touchStartX, touchStartY } = useGestureState();
  const horizontalScroll = useHorizontalScrollOptional();
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const commit = useRevisionCommit(showMobileAgent);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .withRef(rightCloseGestureRef)
        .enabled(enabled)
        .manualActivation(true)
        .onTouchesDown((event) => {
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }
          startedRevision.value = -1;
          const touch = event.changedTouches[0];
          if (touch) {
            touchStartX.value = touch.absoluteX;
            touchStartY.value = touch.absoluteY;
          }
        })
        .onTouchesMove((event, stateManager) => {
          const touch = event.changedTouches[0];
          if (!touch || event.numberOfTouches !== 1) {
            stateManager.fail();
            return;
          }
          const deltaX = touch.absoluteX - touchStartX.value;
          const deltaY = touch.absoluteY - touchStartY.value;
          if (isMobilePanelGestureCurrent(motionState.value, startedRevision.value)) {
            return;
          }

          const panIntent = resolveMobilePanelGestureIntent({
            enabled: enabled,
            deltaX,
            deltaY,
            direction: 1,
            openGesturesBlocked: false,
            openEdge: null,
          });
          if (
            !canBeginMobilePanelGesture({
              state: motionState.value,
              origin: "file-explorer",
              destination: "agent",
              position: readPosition(),
            }) ||
            horizontalScroll?.activeGestureStartedScrolled.value ||
            panIntent === "fail"
          ) {
            stateManager.fail();
            return;
          }
          if (panIntent === "activate") {
            stateManager.activate();
          }
        })
        .onStart(() => {
          const held = beginGesture({
            origin: "file-explorer",
            destination: "agent",
          });
          startedRevision.value = held.startedRevision;
          startPosition.value = held.startPosition;
        })
        .onUpdate((event) => {
          updateGesture(
            startedRevision.value,
            getMobilePanelGesturePosition({
              origin: "file-explorer",
              destination: "agent",
              startPosition: startPosition.value,
              translationX: event.translationX,
              width,
            }),
          );
        })
        .onEnd((event, success) => {
          const target = resolveMobilePanelGestureTarget({
            origin: "file-explorer",
            destination: "agent",
            position: readPosition(),
            translationX: event.translationX,
            velocityX: event.velocityX,
            width,
          });
          const result = finishGesture({
            startedRevision: startedRevision.value,
            target,
            success,
          });
          if (result) {
            scheduleOnRN(commit, result);
          }
        })
        .onFinalize(() => {
          cancelGesture(startedRevision.value);
          startedRevision.value = -1;
        }),
    [
      enabled,
      beginGesture,
      cancelGesture,
      commit,
      finishGesture,
      horizontalScroll?.activeGestureStartedScrolled,
      motionState,
      readPosition,
      rightCloseGestureRef,
      startPosition,
      startedRevision,
      touchStartX,
      touchStartY,
      updateGesture,
      width,
    ],
  );

  return { gesture, gestureRef: rightCloseGestureRef };
}

export function useFileExplorerCloseGestureRef() {
  return useContext(FileExplorerCloseGestureContext);
}
