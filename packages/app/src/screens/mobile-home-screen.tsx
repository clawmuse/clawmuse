import { useCallback, useMemo, type ReactNode } from "react";
import { useIsFocused } from "expo-router/react-navigation";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { Search, SquarePen } from "@/components/icons/app-icons";
import { MenuHeader } from "@/components/headers/menu-header";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { DensityIcon } from "@/components/ui/density-icon";
import { SidebarWorkspaceList } from "@/components/sidebar-workspace-list";
import { SidebarAgentListSkeleton } from "@/components/sidebar-agent-list-skeleton";
import { SidebarModelProvider, useSidebarModel } from "@/components/sidebar/sidebar-model";
import {
  FloatingActionButton,
  FLOATING_ACTION_BUTTON_CLEARANCE,
} from "@/components/ui/floating-action-button";
import { useOpenAddProject } from "@/hooks/use-open-add-project";
import { useOpenNewWorkspace } from "@/hooks/use-open-new-workspace";
import { useImportSession } from "@/hooks/use-import-session";
import { useIsMobilePanelActive } from "@/mobile-panels/settled-panel";
import { ClawMuseAccountButton } from "@/clawmuse/account-button";
import { AiAgentArchiveButton } from "@/components/ai-agent-archive";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";

interface MobileHomeProps {
  supportContent: ReactNode;
  showSignIn: boolean;
}

export function MobileHomeScreen(props: MobileHomeProps) {
  const focused = useIsFocused();
  const covered = useIsMobilePanelActive("agent-list");
  if (!focused) return <View style={styles.container} />;
  return (
    <SidebarModelProvider active={!covered}>
      <MobileHomeContent {...props} />
    </SidebarModelProvider>
  );
}

// The button follows the current host even when Home's list is covered.
// Keep that subscription out of the list's parent.
function HomeNewWorkspaceButton({ bottomInset }: { bottomInset: number }) {
  const { t } = useTranslation();
  const openNewWorkspace = useOpenNewWorkspace();
  return (
    <FloatingActionButton
      icon={SquarePen}
      accessibilityLabel={t("newWorkspace.title")}
      onPress={openNewWorkspace}
      bottomInset={bottomInset}
      variant="primary"
      testID="mobile-home-new-workspace"
    />
  );
}

function MobileHomeContent({ supportContent, showSignIn }: MobileHomeProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const model = useSidebarModel();
  const openAddProject = useOpenAddProject();
  const importSession = useImportSession();
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const openSearch = useCallback(() => setCommandCenterOpen(true), [setCommandCenterOpen]);
  const addProject = useCallback(() => {
    void openAddProject();
  }, [openAddProject]);
  const searchLabel = t("sidebar.sections.search");
  const listFooter = useMemo(
    () => <View style={styles.listFooter(insets.bottom)}>{supportContent}</View>,
    [insets.bottom, supportContent],
  );
  const searchAction = useMemo(
    () => (
      <View style={styles.headerActions}>
        <AiAgentArchiveButton variant="header" />
        <HeaderToggleButton
          onPress={openSearch}
          tooltipLabel={searchLabel}
          tooltipKeys={[]}
          tooltipSide="bottom"
          accessibilityLabel={searchLabel}
          testID="mobile-home-search"
        >
          <DensityIcon icon={Search} size="lg" color="foreground" />
        </HeaderToggleButton>
      </View>
    ),
    [openSearch, searchLabel],
  );

  return (
    <View style={styles.container} testID="mobile-home">
      <MenuHeader title={t("shell.commandCenter.workspaces")} rightContent={searchAction} />
      {showSignIn && (
        <View style={styles.signIn}>
          <ClawMuseAccountButton prominent />
        </View>
      )}
      <View style={styles.list}>
        {model.isInitialLoad ? (
          <>
            <SidebarAgentListSkeleton />
            {supportContent}
          </>
        ) : (
          <SidebarWorkspaceList
            workspaceGroups={model.workspaceGroups}
            projectIconTargets={model.projectIconTargets}
            pinnedGroups={model.pinnedGroups}
            projects={model.projects}
            hasProjectsBeforeFilter={model.hasProjectsBeforeFilter}
            hasActiveProjectFilter={model.resolvedProjectFilters.length > 0}
            workspaceEntriesByKey={model.workspaceEntriesByKey}
            collapsedProjectKeys={model.collapsedProjectKeys}
            onToggleProjectCollapsed={model.toggleProjectCollapsed}
            shortcutIndexByWorkspaceKey={model.shortcutModel.shortcutIndexByWorkspaceKey}
            groupMode={model.groupMode}
            isRefreshing={model.isRevalidating}
            onRefresh={model.refreshAll}
            onAddProject={addProject}
            onImportSession={importSession.open}
            listFooterComponent={listFooter}
          />
        )}
        <HomeNewWorkspaceButton bottomInset={insets.bottom} />
      </View>
      {importSession.sheet}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  headerActions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  list: { flex: 1, minHeight: 0 },
  signIn: { padding: theme.spacing[4] },
  listFooter: (bottomInset: number) => ({
    paddingBottom: FLOATING_ACTION_BUTTON_CLEARANCE + bottomInset,
  }),
}));
