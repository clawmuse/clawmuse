import React from "react";
import { Pressable, View } from "react-native";
import { Scan, ZoomIn, ZoomOut } from "@/components/icons/app-icons";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { iconButtonChromeStyle } from "@/components/ui/icon-button-chrome";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { ZoomableViewportAction } from "./types";

interface ViewportToolbarProps {
  actions: ZoomableViewportAction[];
  maxScale: number;
  minScale: number;
  onReset: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  /** Overlay anchors itself. Inline sits in a parent that is already pinned to the corner. */
  placement?: "overlay" | "inline";
  scale: number;
  visible: boolean;
}

interface ResolvedViewportAction extends ZoomableViewportAction {
  disabled: boolean;
}

export const ViewportToolbar = React.memo(function ViewportToolbar({
  actions,
  maxScale,
  minScale,
  onReset,
  onZoomIn,
  onZoomOut,
  placement = "overlay",
  scale,
  visible,
}: ViewportToolbarProps) {
  const { t } = useTranslation();
  const viewportActions: ResolvedViewportAction[] = [
    {
      icon: ZoomIn,
      label: t("message.diagram.zoomIn"),
      onPress: onZoomIn,
      disabled: scale >= maxScale,
      testID: "zoomable-viewport-zoom-in",
    },
    {
      icon: ZoomOut,
      label: t("message.diagram.zoomOut"),
      onPress: onZoomOut,
      disabled: scale <= minScale,
      testID: "zoomable-viewport-zoom-out",
    },
    {
      icon: Scan,
      label: t("message.diagram.resetZoom"),
      onPress: onReset,
      disabled: scale === 1,
      testID: "zoomable-viewport-reset",
    },
    ...actions.map((action) => ({ ...action, disabled: false })),
  ];

  return (
    <View
      style={placement === "inline" ? styles.inlineCluster : styles.cluster}
      testID="zoomable-viewport-toolbar"
    >
      {viewportActions.map((action) => (
        <ViewportToolbarButton
          key={action.label}
          action={action}
          disabled={action.disabled}
          visible={visible || action.alwaysVisible === true}
        />
      ))}
    </View>
  );
});

function ViewportToolbarButton({
  action,
  disabled,
  visible,
}: {
  action: ZoomableViewportAction;
  disabled: boolean;
  visible: boolean;
}) {
  const Icon = action.icon;
  const compact = useIsCompactFormFactor();
  const buttonStyle = React.useCallback(
    ({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) =>
      iconButtonChromeStyle({
        size: "small",
        state: { hovered, pressed },
        // Disabled chrome sets opacity after the hidden style, so a disabled zoom button
        // would stay on screen while the enabled close button disappears.
        disabled: visible && disabled,
        style: [
          visible ? styles.button : styles.buttonHidden,
          compact ? styles.buttonFrameCompact : styles.buttonFrameWide,
        ],
      }),
    [compact, disabled, visible],
  );
  return (
    <Pressable
      accessibilityLabel={action.label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={action.onPress}
      style={buttonStyle}
      testID={action.testID}
    >
      {({ hovered }) => (
        <Icon
          size={compact ? 48 : 32}
          color={hovered ? styles.iconHovered.color : styles.icon.color}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  cluster: {
    position: "absolute",
    top: theme.spacing[2],
    right: theme.spacing[2],
    zIndex: 1,
    flexDirection: "row",
    gap: theme.spacing[2],
    pointerEvents: "box-none",
  },
  inlineCluster: {
    flexDirection: "row",
    gap: theme.spacing[2],
    pointerEvents: "box-none",
  },
  buttonFrameCompact: {
    width: 64,
    height: 64,
  },
  buttonFrameWide: {
    width: 40,
    height: 40,
  },
  button: {
    backgroundColor: theme.colors.surface2,
    opacity: 1,
    pointerEvents: "auto",
  },
  buttonHidden: {
    backgroundColor: theme.colors.surface2,
    opacity: 0,
    pointerEvents: "none",
  },
  icon: { color: theme.colors.foregroundMuted, fontSize: 32 },
  iconHovered: { color: theme.colors.foreground },
}));
