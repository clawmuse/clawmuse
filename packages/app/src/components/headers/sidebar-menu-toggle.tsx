import { useCallback, useMemo } from "react";
import { ICON_STROKE_WIDTH } from "@/styles/theme";
import { useTranslation } from "react-i18next";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Menu, PanelLeft } from "@/components/icons/app-icons";
import { router } from "expo-router";
import { WINDOW_NO_DRAG_DATASET } from "@/components/desktop/titlebar-drag-region";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIconButtonChromeStyle } from "@/components/ui/icon-button-chrome";
import { useOpenNewWorkspace } from "@/hooks/use-open-new-workspace";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav/model";
import { buildSettingsRoute } from "@/utils/host-routes";
import { CompactBackIcon } from "./compact-back-icon";
import {
  HeaderToggleButton,
  headerIconSlotStyle,
  WINDOW_CONTROL_ICON_SIZE,
  windowControlStyles,
} from "./header-toggle-button";
import { selectIsAgentListOpen, usePanelStore } from "@/stores/panel-store";
import { useIsCompactFormFactor } from "@/constants/layout";
import { getShortcutOs } from "@/utils/shortcut-platform";
import { useHasWindowChromeObstruction, useOwnsWindowChromeCorner } from "@/utils/desktop-window";
import { useEffectiveOverlay, useLeadingPresentation } from "@/shell-layout/provider";
import {
  extraMutedIconColorMapping,
  mutedIconColorMapping,
  useIconButtonChromeGlyphSize,
  useIconButtonChromeScope,
} from "@/components/ui/icon-button-chrome";
import { ToolbarPill } from "@/components/ui/toolbar-chrome";

const ThemedPanelLeft = withUnistyles(PanelLeft);
const ThemedMenu = withUnistyles(Menu);

interface SidebarMenuToggleProps {
  compactBackAppearance?: boolean;
  style?: StyleProp<ViewStyle>;
  tooltipSide?: "left" | "right" | "top" | "bottom";
  /** Wraps the rendered wide toggle in a 48pt `ToolbarPill` on touch (omits the pill when hidden). */
  pill?: boolean;
  pillTestID?: string;
  testID?: string;
  nativeID?: string;
}

const MOBILE_MENU_LINE_WIDTH = 16;
const MOBILE_MENU_LINE_SHORT_WIDTH = 8;
const MOBILE_MENU_LINE_HEIGHT = ICON_STROKE_WIDTH;

function MobileMenuIcon({ extraMuted }: { extraMuted: boolean }) {
  const color = extraMuted ? styles.mobileMenuLineExtraMuted : styles.mobileMenuLineMuted;
  const lineStyle = useMemo(() => [styles.mobileMenuLine, color], [color]);
  const shortLineStyle = useMemo(
    () => [styles.mobileMenuLine, styles.mobileMenuLineShort, color],
    [color],
  );
  return (
    <View style={styles.mobileMenuIcon} pointerEvents="none">
      <View style={lineStyle} />
      <View style={lineStyle} />
      <View style={shortLineStyle} />
    </View>
  );
}

function SidebarMenuToggleButton({
  isMobile,
  extraMutedIdleIcon = false,
  compactBackAppearance = false,
  resolvedStyle,
  tooltipSide = "right",
  testID = "menu-button",
  nativeID = "menu-button",
  dataSet,
}: Omit<SidebarMenuToggleProps, "style"> & {
  isMobile: boolean;
  extraMutedIdleIcon?: boolean;
  resolvedStyle: StyleProp<ViewStyle>;
  dataSet?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const chromeScope = useIconButtonChromeScope();
  const glyphSize = useIconButtonChromeGlyphSize("large");
  const isOpen = usePanelStore((state) => selectIsAgentListOpen(state, { isCompact: isMobile }));
  const toggleAgentListForLayout = usePanelStore((state) => state.toggleAgentListForLayout);
  const toggleShortcutKeys = useMemo(
    () => (getShortcutOs() === "mac" ? ["mod", "B"] : ["mod", "."]),
    [],
  );

  const handlePress = useCallback(() => {
    toggleAgentListForLayout({ isCompact: isMobile });
  }, [toggleAgentListForLayout, isMobile]);

  const accessibilityState = useMemo(() => ({ expanded: isOpen }), [isOpen]);
  const useExtraMuted = extraMutedIdleIcon && chromeScope !== "pill";
  let icon = (
    <ThemedPanelLeft
      size={isMobile || chromeScope === "pill" ? glyphSize : WINDOW_CONTROL_ICON_SIZE}
      uniProps={useExtraMuted ? extraMutedIconColorMapping : mutedIconColorMapping}
    />
  );
  if (isMobile) {
    icon = <MobileMenuIcon extraMuted={useExtraMuted} />;
    if (compactBackAppearance) {
      icon = <CompactBackIcon />;
    }
  }

  return (
    <HeaderToggleButton
      onPress={handlePress}
      tooltipLabel={t("shell.menu.toggleSidebar")}
      tooltipKeys={toggleShortcutKeys}
      tooltipSide={tooltipSide}
      testID={testID}
      nativeID={nativeID}
      dataSet={dataSet}
      style={resolvedStyle}
      accessible
      accessibilityRole="button"
      accessibilityLabel={isOpen ? t("shell.menu.close") : t("shell.menu.open")}
      accessibilityState={accessibilityState}
    >
      {icon}
    </HeaderToggleButton>
  );
}

export type WideSidebarMenuToggleSlot = "hidden" | "placeholder" | "button";

/**
 * Single source of truth for what `SidebarMenuToggle` renders on wide layouts so callers budgeting
 * top-row width never drift from corner ownership, window-control obstruction, or overlay state.
 */
export function useWideSidebarMenuToggleSlot(): WideSidebarMenuToggleSlot {
  const ownsTopLeft = useOwnsWindowChromeCorner("top-left");
  const hasTopLeftWindowControls = useHasWindowChromeObstruction("top-left");
  const leftSidebarPresentation = useLeadingPresentation();
  const isOverlayOpen = useEffectiveOverlay() === "leading";

  if (!ownsTopLeft) {
    return "hidden";
  }
  // Without left window controls, the sidebar's own top bar owns the toggle while docked or open.
  if (!hasTopLeftWindowControls && leftSidebarPresentation === "dock") {
    return "hidden";
  }
  if (hasTopLeftWindowControls || (leftSidebarPresentation === "overlay" && isOverlayOpen)) {
    return "placeholder";
  }
  return "button";
}

export function SidebarMenuToggle({
  style,
  pill = false,
  pillTestID = "header-sidebar-pill",
  ...props
}: SidebarMenuToggleProps = {}) {
  const isMobile = useIsCompactFormFactor();
  const chromeScope = useIconButtonChromeScope();
  const hasTopLeftWindowControls = useHasWindowChromeObstruction("top-left");
  const wideSlot = useWideSidebarMenuToggleSlot();
  const inPill = chromeScope === "pill";
  const resolvedStyle = useMemo(
    () => [isMobile || inPill ? styles.leadingToggleCompact : styles.leadingToggleWide, style],
    [inPill, isMobile, style],
  );
  const placeholderStyle = useMemo(
    () => [
      headerIconSlotStyle.slot,
      resolvedStyle,
      hasTopLeftWindowControls && styles.desktopControlsPlaceholder,
    ],
    [hasTopLeftWindowControls, resolvedStyle],
  );

  if (!isMobile && wideSlot === "hidden") {
    return null;
  }

  if (!isMobile && wideSlot === "placeholder") {
    return (
      <View pointerEvents="none" style={placeholderStyle}>
        <View style={styles.desktopMenuIconSpace} />
      </View>
    );
  }

  const button = (
    <SidebarMenuToggleButton {...props} isMobile={isMobile} resolvedStyle={resolvedStyle} />
  );
  if (pill) {
    return (
      <ToolbarPill floating={false} testID={pillTestID}>
        {button}
      </ToolbarPill>
    );
  }
  return button;
}

export function WindowSidebarMenuToggle({ style, ...props }: SidebarMenuToggleProps = {}) {
  const chromeScope = useIconButtonChromeScope();
  const resolvedStyle = useMemo(
    () => [
      chromeScope === "pill" ? styles.leadingToggleCompact : windowControlStyles.button,
      style,
    ],
    [chromeScope, style],
  );
  return (
    <View style={styles.windowControls} dataSet={WINDOW_NO_DRAG_DATASET}>
      <SidebarMenuToggleButton
        {...props}
        isMobile={false}
        dataSet={WINDOW_NO_DRAG_DATASET}
        resolvedStyle={resolvedStyle}
      />
      {chromeScope !== "pill" ? <WindowApplicationMenu /> : null}
    </View>
  );
}

function WindowApplicationMenu() {
  const { t } = useTranslation();
  const openNewWorkspace = useOpenNewWorkspace();
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const triggerStyle = useIconButtonChromeStyle({
    size: "large",
    style: windowControlStyles.button,
  });
  const openSearch = useCallback(() => setCommandCenterOpen(true), [setCommandCenterOpen]);
  const openSettings = useCallback(() => router.push(buildSettingsRoute()), []);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        style={triggerStyle}
        dataSet={WINDOW_NO_DRAG_DATASET}
        testID="window-application-menu"
        accessibilityRole="button"
        accessibilityLabel={t("shell.menu.open")}
      >
        <ThemedMenu size={WINDOW_CONTROL_ICON_SIZE} uniProps={mutedIconColorMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start">
        <DropdownMenuItem onSelect={openNewWorkspace}>
          {t(builtinSidebarNavLabelKey("new-workspace"))}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={openSearch}>
          {t(builtinSidebarNavLabelKey("search"))}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openSettings}>{t("sidebar.actions.settings")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  windowControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  leadingToggleCompact: {
    marginLeft: 0,
  },
  leadingToggleWide: {
    marginLeft: -theme.spacing[2],
  },
  mobileMenuIcon: {
    width: MOBILE_MENU_LINE_WIDTH,
    height: 12,
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  desktopControlsPlaceholder: {
    width: 60,
  },
  desktopMenuIconSpace: {
    width: 60,
    height: 28,
  },
  mobileMenuLine: {
    width: MOBILE_MENU_LINE_WIDTH,
    height: MOBILE_MENU_LINE_HEIGHT,
    borderRadius: theme.borderRadius.full,
  },
  mobileMenuLineMuted: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  mobileMenuLineExtraMuted: {
    backgroundColor: theme.colors.foregroundExtraMuted,
  },
  mobileMenuLineShort: {
    width: MOBILE_MENU_LINE_SHORT_WIDTH,
  },
}));
