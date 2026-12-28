import { useEffect, useState, type ReactElement, type RefObject } from "react";
import { StyleSheet, type View } from "react-native";
import { Portal } from "@gorhom/portal";
import { useAnimatedReaction } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { KeyboardTranslateView, useKeyboardAnchor, useKeyboardShift } from "@/keyboard/shift";
import { resolveContentArea, useViewportSnapshot } from "@/shell-layout";
import { keyboardMenuFrame, type Rect } from "../anchor";
import {
  measureFloatingPanelPortalHost,
  useFloatingPanelPortalHostName,
} from "../floating-panel-portal";
import { systemBackPress } from "../isolated-bottom-sheet-modal";

/** Stay in the editor's native window. An Android Modal can detach the keyboard on its own. */
export function KeyboardMenuPortal({
  triggerRef,
  offset,
  onClose,
  children,
}: {
  triggerRef: RefObject<View | null>;
  offset: number;
  onClose: () => void;
  children: (anchorRect: Rect, displayArea: Rect) => ReactElement;
}) {
  "use no memo";
  const hostName = useFloatingPanelPortalHostName();
  const viewport = useViewportSnapshot();
  const { width, height, safeArea } = viewport;
  const { measureAtRest, translation, reservedLift } = useKeyboardAnchor();
  const { isMoving } = useKeyboardShift();
  const [bounds, setBounds] = useState<{ trigger: Rect; host: Rect } | null>(null);
  const [reservation, setReservation] = useState<{ lift: number } | null>(null);

  useEffect(
    () =>
      systemBackPress.subscribe(() => {
        onClose();
        return true;
      }),
    [onClose],
  );

  useAnimatedReaction(
    () => ({ lift: reservedLift.value, moving: isMoving.value }),
    (next, previous) => {
      if (next.lift !== previous?.lift || (previous?.moving && !next.moving)) {
        // The resting anchor may have changed even if the final lift matches the target.
        scheduleOnRN(setReservation, { lift: next.lift });
      }
    },
    [reservedLift, isMoving],
  );

  useEffect(() => {
    const element = triggerRef.current;
    if (!element || !reservation) return;
    let cancelled = false;
    void Promise.all([measureAtRest(element), measureFloatingPanelPortalHost(hostName)]).then(
      ([trigger, host]) => {
        if (cancelled) return undefined;
        if (!trigger || !host) return onClose();
        return setBounds({ trigger, host });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [triggerRef, measureAtRest, hostName, width, height, reservation, onClose]);

  if (!bounds || !reservation) return null;
  const { anchorRect, displayArea } = keyboardMenuFrame({
    ...bounds,
    safeArea: { ...resolveContentArea(viewport), y: safeArea.top },
    lift: reservation.lift,
    offset,
  });
  return (
    <Portal hostName={hostName}>
      <KeyboardTranslateView
        {...translation}
        style={StyleSheet.absoluteFill}
        pointerEvents="box-none"
      >
        {children(anchorRect, displayArea)}
      </KeyboardTranslateView>
    </Portal>
  );
}
