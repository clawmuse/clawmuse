import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ClawMuseLogo } from "@/components/icons/clawmuse-logo";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { SidebarDisplayPreferencesMenu } from "@/components/sidebar/display-preferences/menu";
import {
  SidebarListBottomInsetsProvider,
  SidebarListScrollProvider,
  useScrollSidebarListToTop,
  type SidebarListBottomInsets,
} from "@/components/sidebar/sidebar-list-scroll";
import { leadingLineGap } from "@/components/sidebar/sidebar-metrics";
import { iconSizeFor } from "@/components/ui/control-geometry";
import { FloatingCapsule } from "@/components/ui/floating-action-button";
import { FLOATING_CONTROL_SIZE, FLOATING_RAIL } from "@/components/ui/floating-control";
import { PressHighlight } from "@/components/ui/press-highlight";
import { BAR_HEIGHT } from "@/constants/layout";
import { useIsDefaultSidebarViewShown } from "@/plugins/sidebar-view";
import { useLeadingPresentation, useLeadingRegionLayout } from "@/shell-layout";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import { useSidebarArrangement } from "@/sidebar-nav";
import { selectPresentedMobilePanel, usePanelStore } from "@/stores/panel-store";
import { UsageSidebarRoot } from "@/usage";
import { useVerticalBarUse } from "@/window-layout";
import {
  PhoneCloseButton,
  PhoneFloatingControls,
  phoneFloatingControlsInsets,
  shouldStackPhoneControls,
  PhoneHostsButton,
  PhoneVoiceButton,
  type PhoneMoreActions,
} from "./internal/floating-controls";
import {
  defaultCompactDrawerWarmupScheduler,
  scheduleCompactDrawerWarmup,
} from "./internal/idle-warmup";
import { PhoneSidebarVerticalBar } from "./internal/vertical-bar";

export type { PhoneMoreActions };

const NO_BOTTOM_INSETS: SidebarListBottomInsets = { list: 0, toasts: 0 };

/**
 * Defers mounting in-drawer phone chrome (`PhoneListTopView` and regular-phone `PhoneFloatingControls`)
 * past a synchronous wide -> compact fold commit when the drawer is closed, then warms it up on idle
 * so slow interactive edge swipes reveal the complete drawer with zero post-settle row shift.
 * Resets whenever `enabled` returns to `false` (unfold) so the next fold stays fast.
 */
function useCompactDrawerChromeMounted(
  enabled: boolean,
  active: boolean,
  sidebarPresented: boolean,
): boolean {
  const [idleReady, setIdleReady] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setIdleReady(false);
      return;
    }
    if (active || sidebarPresented) {
      setIdleReady(true);
      return;
    }
    if (idleReady) return;
    return scheduleCompactDrawerWarmup({
      ...defaultCompactDrawerWarmupScheduler,
      onReady: () => setIdleReady(true),
    });
  }, [active, enabled, idleReady, sidebarPresented]);

  return enabled && (active || sidebarPresented || idleReady);
}

/**
 * The logo and top controls stay above the host strip. Actions float at the bottom on regular phones and
 * use `VerticalBarSlot` on folded iPhone Duo. When `enabled` is false, the wrapper
 * providers stay mounted so the sidebar list keeps its tree identity across compact <-> wide
 * transitions; on fold with a closed drawer, hidden phone chrome defers off the fold commit and
 * inactive `VerticalBarSlot` stays unmounted until the sidebar is presented.
 */
export const PhoneSidebarChrome = memo(function PhoneSidebarChrome({
  enabled = true,
  showCloseButton = false,
  actions,
  children,
}: {
  enabled?: boolean;
  showCloseButton?: boolean;
  actions: PhoneMoreActions;
  /** Place the header above the host strip, outside the scrollable workspace or plugin view. */
  children: (header: ReactNode) => ReactNode;
}) {
  const active = useRetainedPanelActive();
  const leadingPresentation = useLeadingPresentation();
  const overlayAllowed = leadingPresentation === "overlay";
  const sidebarPresented = usePanelStore(
    (state) => selectPresentedMobilePanel(state) === "agent-list",
  );
  const { safeArea } = useViewportSnapshot();
  const barUse = useVerticalBarUse("leading");
  const controlsInVerticalBar = barUse === "everything";
  const drawerChromeMounted = useCompactDrawerChromeMounted(
    enabled,
    active,
    overlayAllowed && sidebarPresented,
  );
  const verticalBarActive = enabled && controlsInVerticalBar && overlayAllowed && sidebarPresented;
  const { arrangement } = useSidebarArrangement("compact");
  const isDefaultSidebarView = useIsDefaultSidebarViewShown();
  const stacked = shouldStackPhoneControls(useLeadingRegionLayout().width);
  const bottomInsets = useMemo<SidebarListBottomInsets>(() => {
    if (!enabled) return NO_BOTTOM_INSETS;
    if (controlsInVerticalBar) {
      return { list: safeArea.bottom, toasts: safeArea.bottom };
    }
    return phoneFloatingControlsInsets(safeArea.bottom, stacked);
  }, [controlsInVerticalBar, enabled, safeArea.bottom, stacked]);
  const header = useMemo(
    () =>
      drawerChromeMounted ? (
        <PhoneListTopView
          showCloseButton={showCloseButton}
          controlsInVerticalBar={controlsInVerticalBar}
          actions={actions}
        />
      ) : undefined,
    [actions, controlsInVerticalBar, drawerChromeMounted, showCloseButton],
  );
  let controls: ReactNode = null;
  if (verticalBarActive) {
    controls = (
      <PhoneSidebarVerticalBar
        active
        showDisplayMenu={isDefaultSidebarView}
        showCloseButton={showCloseButton}
        arrangement={arrangement}
        actions={actions}
        bottomSafeArea={safeArea.bottom}
      />
    );
  } else if (drawerChromeMounted && !controlsInVerticalBar) {
    controls = (
      <PhoneFloatingControls
        stacked={stacked}
        arrangement={arrangement}
        actions={actions}
        bottomSafeArea={safeArea.bottom}
        scrimOverhang={isDefaultSidebarView ? undefined : 0}
      />
    );
  }
  return (
    <UsageSidebarRoot>
      <SidebarListBottomInsetsProvider insets={bottomInsets}>
        <SidebarListScrollProvider>{children(header)}</SidebarListScrollProvider>
      </SidebarListBottomInsetsProvider>
      {controls}
    </UsageSidebarRoot>
  );
});

/**
 * The top line's fixed frame: matches `FLOATING_CONTROL_SIZE` so the inline top-right capsule sits
 * flush in the line and stays vertically centred with the ClawMuse mark.
 */
const TOP_LINE_HEIGHT = FLOATING_CONTROL_SIZE;
const LOGO_HEIGHT = 22;

export const PhoneListTopView = memo(function PhoneListTopView({
  showCloseButton = false,
  controlsInVerticalBar = false,
  actions,
}: {
  showCloseButton?: boolean;
  controlsInVerticalBar?: boolean;
  actions: PhoneMoreActions;
}) {
  const { t } = useTranslation();
  const isDefaultSidebarView = useIsDefaultSidebarViewShown();
  const scrollToTop = useScrollSidebarListToTop();
  return (
    <View style={controlsInVerticalBar ? styles.leadingLineVerticalBar : styles.leadingLine}>
      <View style={controlsInVerticalBar ? styles.closeLineVerticalBar : styles.closeLine}>
        <PressHighlight
          style={styles.logoSlot}
          highlightStyle={styles.logoPressed}
          accessibilityRole="button"
          accessibilityLabel={t("sidebar.actions.scrollToTop")}
          disabled={!isDefaultSidebarView}
          onPress={scrollToTop}
          testID="sidebar-phone-logo"
        >
          <ClawMuseLogo size={LOGO_HEIGHT} cropped />
        </PressHighlight>
        {controlsInVerticalBar ? null : (
          <FloatingCapsule
            floating={false}
            style={styles.topCapsule}
            testID="sidebar-phone-top-capsule"
          >
            <PhoneVoiceButton closeSidebar={actions.closeSidebar} />
            {isDefaultSidebarView ? <SidebarDisplayPreferencesMenu variant="capsule" /> : null}
            <PhoneHostsButton
              onAddHost={actions.onAddHost}
              onManageHosts={actions.onManageHosts}
              onOpenHostSettings={actions.onOpenHostSettings}
            />
            {showCloseButton ? <PhoneCloseButton onPress={actions.closeSidebar} /> : null}
          </FloatingCapsule>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  leadingLine: {
    marginBottom: leadingLineGap(TOP_LINE_HEIGHT, iconSizeFor("md")),
  },
  // On folded Duo `leading.insets.top` already aligns the top row to `topBar.y` (26pt); using
  // `BAR_HEIGHT.touch` (44pt) with no extra top padding centres the ClawMuse mark on y = 48.
  leadingLineVerticalBar: {
    paddingTop: 0,
    marginBottom: leadingLineGap(BAR_HEIGHT.touch, iconSizeFor("md")),
  },
  closeLine: {
    height: TOP_LINE_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingLeft: theme.spacing[4],
    paddingRight: FLOATING_RAIL,
  },
  closeLineVerticalBar: {
    height: BAR_HEIGHT.touch,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingLeft: theme.spacing[4],
    paddingRight: FLOATING_RAIL,
  },
  logoSlot: {
    height: BAR_HEIGHT.touch,
    justifyContent: "center",
    minWidth: BAR_HEIGHT.touch,
    overflow: "hidden",
  },
  logoPressed: {
    opacity: 0.6,
  },
  topCapsule: {
    flexShrink: 0,
  },
}));
