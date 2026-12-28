import { router } from "expo-router";
import { ClawMuseAccountButton } from "@/clawmuse/account-button";
import { useOptionalClawMuseAccountModel } from "@/clawmuse/account-provider";
import { useAiAgentArchiveSheet } from "@/components/ai-agent-archive";
import Target from "lucide-react-native/icons/target";
import UserRound from "lucide-react-native/icons/user-round";
import ArchiveRestore from "lucide-react-native/icons/archive-restore";
import Archive from "lucide-react-native/icons/archive";
import CircleHelp from "lucide-react-native/icons/circle-question-mark";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import FolderPlus from "lucide-react-native/icons/folder-plus";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { View, type Insets, type StyleProp, type ViewStyle } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import { SidebarHelpMenuItems } from "@/components/sidebar/sidebar-help-menu";
import { DensityIcon } from "@/components/ui/density-icon";
import {
  useIconButtonChromeHitSlop,
  type IconButtonChromeState,
} from "@/components/ui/icon-button-chrome";
import { foregroundIconColorMapping } from "@/components/ui/icon-color";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  type MenuPageDefinition,
} from "@/components/ui/dropdown-menu";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import {
  builtinSidebarNavIcon,
  builtinSidebarNavLabelKey,
  shownSidebarItems,
  type PluginSidebarNavItem,
  type SidebarPlace,
} from "@/sidebar-nav";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useOpenSidebarUsage } from "@/usage";
import { buildGoalsRoute, buildSchedulesRoute } from "@/utils/host-routes";

/** What the More sheet's rows do. The sidebar owns these. */
export interface PhoneMoreActions {
  closeSidebar: () => void;
  onAddProject: () => void;
  /** The capsule's Settings button runs this; the sheet has no Settings row. */
  onSettings: () => void;
  onAddHost: () => void;
  onManageHosts: () => void;
  onOpenHostSettings: (serverId: string) => void;
}

const ThemedEllipsis = withUnistyles(Ellipsis);
const goalsLeading = <DensityIcon icon={Target} size="sm" color="foregroundMuted" />;
const accountLeading = <DensityIcon icon={UserRound} size="sm" color="foregroundMuted" />;
const archivedLeading = <DensityIcon icon={Archive} size="sm" color="foregroundMuted" />;
const archiveListLeading = <DensityIcon icon={ArchiveRestore} size="sm" color="foregroundMuted" />;
const schedulesLeading = (
  <DensityIcon icon={builtinSidebarNavIcon("schedules")} size="sm" color="foregroundMuted" />
);
const usageLeading = (
  <DensityIcon icon={builtinSidebarNavIcon("usage")} size="sm" color="foregroundMuted" />
);
const addProjectLeading = <DensityIcon icon={FolderPlus} size="sm" color="foregroundMuted" />;
const helpLeading = <DensityIcon icon={CircleHelp} size="sm" color="foregroundMuted" />;

const HELP_PAGE_ID = "help";

interface PhoneMoreSheetProps {
  place: SidebarPlace<PluginSidebarNavItem<"footer">>;
  actions: PhoneMoreActions;
  usageInSidebar: boolean;
  triggerStyle: (state: IconButtonChromeState) => StyleProp<ViewStyle>;
  triggerHitSlop?: Insets;
  glyphSize: number;
}

interface AccountAction {
  open: () => void;
  label: string;
}

// Both sheets must outlive the menu that opens them, including minimized archive jobs.
export function PhoneMoreSheet(props: PhoneMoreSheetProps) {
  const model = useOptionalClawMuseAccountModel();
  const renderMenu = useCallback(
    (account: AccountAction) => <PhoneMoreMenu {...props} account={account} />,
    [props],
  );
  return model ? (
    <ClawMuseAccountButton renderTrigger={renderMenu} />
  ) : (
    <PhoneMoreMenu {...props} />
  );
}

function PhoneMoreMenu({
  place,
  actions,
  usageInSidebar,
  triggerStyle,
  triggerHitSlop,
  glyphSize,
  account,
}: PhoneMoreSheetProps & { account?: AccountAction }): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<View | null>(null);
  const defaultHitSlop = useIconButtonChromeHitSlop("floating");
  const resolvedHitSlop = triggerHitSlop ?? defaultHitSlop;
  const archive = useAiAgentArchiveSheet();
  const openUsage = useOpenSidebarUsage();
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const { closeSidebar, onAddProject } = actions;
  const helpLabel = t("sidebar.help.trigger");

  const openArchived = useCallback(() => {
    setCommandCenterOpen(true, { tab: "archived" });
  }, [setCommandCenterOpen]);
  const openGoals = useCallback(() => {
    closeSidebar();
    router.push(buildGoalsRoute());
  }, [closeSidebar]);
  const openSchedules = useCallback(() => {
    closeSidebar();
    router.push(buildSchedulesRoute());
  }, [closeSidebar]);
  const beforePluginNavigate = useCallback(() => {
    setOpen(false);
    closeSidebar();
  }, [closeSidebar]);

  const pages = useMemo(
    (): MenuPageDefinition[] => [
      { id: HELP_PAGE_ID, title: helpLabel, content: <SidebarHelpMenuItems /> },
    ],
    [helpLabel],
  );

  const pluginItems = shownSidebarItems(place);

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen} compactMode="sheet">
        <DropdownMenuTrigger
          ref={triggerRef}
          style={triggerStyle}
          hitSlop={resolvedHitSlop}
          accessibilityRole="button"
          accessibilityLabel={t("sidebar.actions.more")}
          testID="sidebar-more"
        >
          <ThemedEllipsis size={glyphSize} uniProps={foregroundIconColorMapping} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          sheetTitle={t("sidebar.actions.more")}
          pages={pages}
          scrollable
          testID="sidebar-more-sheet"
        >
          {usageInSidebar ? null : (
            <>
              <DropdownMenuItem
                testID="sidebar-usage-icon"
                leading={usageLeading}
                onSelect={openUsage}
              >
                {t(builtinSidebarNavLabelKey("usage"))}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem testID="sidebar-goals" leading={goalsLeading} onSelect={openGoals}>
            {t("sidebar.sections.goals")}
          </DropdownMenuItem>
          <DropdownMenuItem
            testID="sidebar-ai-archive"
            leading={archivedLeading}
            onSelect={archive.openSheet}
          >
            {archive.buttonLabel}
          </DropdownMenuItem>
          <DropdownMenuItem
            testID="sidebar-more-archived"
            leading={archiveListLeading}
            onSelect={openArchived}
          >
            {t("sidebar.archived.title")}
          </DropdownMenuItem>
          <DropdownMenuItem
            testID="sidebar-schedules"
            leading={schedulesLeading}
            onSelect={openSchedules}
          >
            {t(builtinSidebarNavLabelKey("schedules"))}
          </DropdownMenuItem>
          {pluginItems.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              {pluginItems.map((item) => (
                <PluginSidebarItem
                  key={item.key}
                  group={item.group}
                  section="footer"
                  presentation="menu"
                  fallbackAnchorRef={triggerRef}
                  onBeforeNavigate={beforePluginNavigate}
                />
              ))}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            testID="sidebar-add-project"
            leading={addProjectLeading}
            onSelect={onAddProject}
          >
            {t("sidebar.actions.addProject")}
          </DropdownMenuItem>
          {account ? (
            <DropdownMenuItem
              testID="clawmuse-open-account"
              leading={accountLeading}
              onSelect={account.open}
            >
              {account.label}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSubTrigger id={HELP_PAGE_ID} testID="sidebar-help" leading={helpLeading}>
            {helpLabel}
          </DropdownMenuSubTrigger>
        </DropdownMenuContent>
      </DropdownMenu>
      {archive.sheet}
    </>
  );
}
