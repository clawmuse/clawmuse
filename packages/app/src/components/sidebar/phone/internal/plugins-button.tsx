import { router } from "expo-router";
import Blocks from "lucide-react-native/icons/blocks";
import Settings from "lucide-react-native/icons/settings";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { View } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { DensityIcon } from "@/components/ui/density-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useIconButtonChromeGlyphSize,
  useIconButtonChromeHitSlop,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { foregroundIconColorMapping } from "@/components/ui/icon-color";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { shownSidebarItems, type SidebarArrangement } from "@/sidebar-nav";
import { buildPluginsRoute } from "@/utils/host-routes";

const ThemedBlocks = withUnistyles(Blocks);
const manageLeading = <DensityIcon icon={Settings} size="sm" color="foregroundMuted" />;

export function PhonePluginsButton({
  place,
  closeSidebar,
}: {
  place: SidebarArrangement<"compact">["plugins"];
  closeSidebar: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<View | null>(null);
  const glyphSize = useIconButtonChromeGlyphSize("floating", true);
  const triggerStyle = useIconButtonChromeStyle({ size: "floating", compact: true });
  const hitSlop = useIconButtonChromeHitSlop("floating");
  const beforeNavigate = useCallback(() => {
    setOpen(false);
    closeSidebar();
  }, [closeSidebar]);
  const managePlugins = useCallback(() => {
    beforeNavigate();
    router.push(buildPluginsRoute());
  }, [beforeNavigate]);
  const items = shownSidebarItems(place);
  const label = t("sidebar.plugins.title");
  const icon = <ThemedBlocks size={glyphSize} uniProps={foregroundIconColorMapping} />;
  if (items.length === 0) {
    return (
      <ToolbarButton
        size="floating"
        compact
        label={label}
        testID="sidebar-plugins"
        onPress={managePlugins}
      >
        {icon}
      </ToolbarButton>
    );
  }
  return (
    <DropdownMenu open={open} onOpenChange={setOpen} compactMode="sheet">
      <DropdownMenuTrigger
        ref={triggerRef}
        style={triggerStyle}
        hitSlop={hitSlop}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID="sidebar-plugins"
      >
        {icon}
      </DropdownMenuTrigger>
      <DropdownMenuContent sheetTitle={label} scrollable testID="sidebar-plugins-sheet">
        {items.map((item) => (
          <PluginSidebarItem
            key={item.key}
            group={item.group}
            section="header"
            presentation="menu"
            fallbackAnchorRef={triggerRef}
            onBeforeNavigate={beforeNavigate}
          />
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          testID="sidebar-plugins-manage"
          leading={manageLeading}
          onSelect={managePlugins}
        >
          {t("settings.plugins.manage")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
