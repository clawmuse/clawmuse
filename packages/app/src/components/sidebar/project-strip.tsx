import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { router, type Href } from "expo-router";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type ScrollView,
} from "react-native";
import { Gesture, GestureDetector, type GestureType } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { Eye, ListMinus, ListPlus, Settings, SquarePen } from "@/components/icons/app-icons";
import { projectIconInitial, ProjectIconView } from "@/components/project-icon-view";
import { useScrollSidebarListToTop } from "@/components/sidebar/sidebar-list-scroll";
import { resolveActiveProjectFilters } from "@/components/sidebar/sidebar-project-filter";
import { useSidebarDisplayModel } from "@/components/sidebar/workspaces/model";
import { bySizing } from "@/components/ui/control-geometry";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  HorizontalScrollBoundaryShades,
  useHorizontalScrollBoundary,
} from "@/components/ui/horizontal-scroll-boundary";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isWeb } from "@/constants/platform";
import {
  areSidebarWorkspaceSessionsEqual,
  deriveSidebarProjectActivity,
  selectSidebarWorkspaceSessions,
  type ProjectStatusSession,
  type SidebarHostActivity,
  type SidebarProjectEntry,
} from "@/hooks/sidebar-workspaces-view-model";
import { useOrderedVisibleHosts } from "@/hosts/host-order";
import { createProjectIconTarget, type ProjectIconTarget } from "@/projects/icon-target";
import { useProjectIcons } from "@/projects/icons";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore } from "@/stores/session-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { densityText } from "@/styles/density";
import { SPACING, type Theme } from "@/styles/theme";
import { buildNewWorkspaceRoute, buildProjectSettingsRoute } from "@/utils/host-routes";
import {
  resolveSidebarProjectIconTarget,
  type SidebarProjectHostTarget,
} from "@/utils/sidebar-project-row-model";
import { getStatusDotColor } from "@/utils/status-dot-color";

const ThemedEye = withUnistyles(Eye);
const ThemedListPlus = withUnistyles(ListPlus);
const ThemedListMinus = withUnistyles(ListMinus);
const ThemedSquarePen = withUnistyles(SquarePen);
const ThemedSettings = withUnistyles(Settings);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const CHIP_HEIGHT = 26;
const TOUCH_CHIP_TARGET = 36;
const CHIP_PADDING = SPACING[1.5];
const CHIP_ICON_SIZE = 14;
// Even sizes keep the 1px knockout ring centered on whole pixels.
const ACTIVITY_DOT_SHELL_SIZE = 8;
const ACTIVITY_DOT_SIZE = 6;
const ACTIVITY_DOT_OFFSET = -2;
// Gap kept between a chip scrolled into view and the strip's edge; inside the edge fade's opaque end.
const SCROLL_EDGE_INSET = 8;
const MENU_ICON_SIZE = 14;

const EMPTY_ICONS: ReadonlyMap<string, string | null> = new Map();
const EMPTY_ACTIVITY: SidebarHostActivity = { running: 0, needsInput: false };

const selectOnlyLeading = <ThemedEye size={MENU_ICON_SIZE} uniProps={mutedColorMapping} />;
const addToFilterLeading = <ThemedListPlus size={MENU_ICON_SIZE} uniProps={mutedColorMapping} />;
const removeFromFilterLeading = (
  <ThemedListMinus size={MENU_ICON_SIZE} uniProps={mutedColorMapping} />
);
const newWorkspaceLeading = <ThemedSquarePen size={MENU_ICON_SIZE} uniProps={mutedColorMapping} />;
const settingsLeading = <ThemedSettings size={MENU_ICON_SIZE} uniProps={mutedColorMapping} />;

interface SidebarProjectStripProps {
  onBeforeNavigate?: () => void;
  /** The compact panel's close gesture, which would otherwise take a horizontal drag. */
  panelGestureRef?: MutableRefObject<GestureType | undefined>;
}

/**
 * One chip per visible project below the phone host strip, plus "All".
 *
 * It is a second view on `projectFilters`, not a second filter: the Project page in display
 * preferences reads and writes the same list, so the two can never disagree. A plain tap pins
 * the sidebar to one project (and uncollapses it if needed); long press, right click, or a
 * modifier click adds projects on top.
 */
export function SidebarProjectStrip({
  onBeforeNavigate,
  panelGestureRef,
}: SidebarProjectStripProps): ReactElement | null {
  const { allProjects } = useSidebarDisplayModel();
  const projectFilters = useSidebarViewStore((state) => state.projectFilters);
  const queryClient = useContext(QueryClientContext);

  const availableViewKeys = useMemo(
    () => new Set(allProjects.map((project) => project.viewKey)),
    [allProjects],
  );
  const selected = useMemo(
    () => resolveActiveProjectFilters(projectFilters, availableViewKeys),
    [availableViewKeys, projectFilters],
  );
  const visible = allProjects.length > 1 || selected.length > 0;

  const iconTargets = useMemo<ProjectIconTarget[]>(() => {
    if (!visible) return [];
    const targets: ProjectIconTarget[] = [];
    for (const project of allProjects) {
      const target = resolveSidebarProjectIconTarget(project);
      const iconTarget = target
        ? createProjectIconTarget({ projectViewKey: project.viewKey, placement: target })
        : null;
      if (iconTarget) targets.push(iconTarget);
    }
    return targets;
  }, [allProjects, visible]);

  if (!visible) return null;

  if (queryClient) {
    return (
      <SidebarProjectStripWithIcons
        projects={allProjects}
        selected={selected}
        iconTargets={iconTargets}
        queryClient={queryClient}
        onBeforeNavigate={onBeforeNavigate}
        panelGestureRef={panelGestureRef}
      />
    );
  }

  return (
    <SidebarProjectStripContent
      projects={allProjects}
      selected={selected}
      icons={EMPTY_ICONS}
      onBeforeNavigate={onBeforeNavigate}
      panelGestureRef={panelGestureRef}
    />
  );
}

function SidebarProjectStripWithIcons({
  projects,
  selected,
  iconTargets,
  queryClient,
  onBeforeNavigate,
  panelGestureRef,
}: {
  projects: readonly SidebarProjectEntry[];
  selected: readonly string[];
  iconTargets: readonly ProjectIconTarget[];
  queryClient: QueryClient;
  onBeforeNavigate?: () => void;
  panelGestureRef?: MutableRefObject<GestureType | undefined>;
}): ReactElement {
  const icons = useProjectIcons({ projects: iconTargets, queryClient });
  return (
    <SidebarProjectStripContent
      projects={projects}
      selected={selected}
      icons={icons}
      onBeforeNavigate={onBeforeNavigate}
      panelGestureRef={panelGestureRef}
    />
  );
}

function SidebarProjectStripContent({
  projects,
  selected,
  icons,
  onBeforeNavigate,
  panelGestureRef,
}: {
  projects: readonly SidebarProjectEntry[];
  selected: readonly string[];
  icons: ReadonlyMap<string, string | null>;
  onBeforeNavigate?: () => void;
  panelGestureRef?: MutableRefObject<GestureType | undefined>;
}): ReactElement {
  const { t } = useTranslation();
  const hasHostStrip = useOrderedVisibleHosts().length > 1;
  const selectOnlyProject = useSidebarViewStore((state) => state.selectOnlyProject);
  const toggleProjectFilter = useSidebarViewStore((state) => state.toggleProjectFilter);
  const clearProjectFilters = useSidebarViewStore((state) => state.clearProjectFilters);
  const showBackground = useSidebarViewStore((state) => state.showBackground);
  const scrollListToTop = useScrollSidebarListToTop();

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const serverIds = useMemo(() => {
    const ids = new Set<string>();
    for (const project of projects) {
      for (const host of project.hosts) {
        ids.add(host.serverId);
      }
      for (const workspace of project.workspaces) {
        ids.add(workspace.serverId);
      }
    }
    return [...ids];
  }, [projects]);

  const sessions = useStoreWithEqualityFn(
    useSessionStore,
    (state) => selectSidebarWorkspaceSessions(state.sessions, serverIds),
    areSidebarWorkspaceSessionsEqual,
  );
  const pendingCreateAttempts = useCreateFlowStore((state) => state.pendingByDraftId);

  const activityByViewKey = useMemo(() => {
    const sessionsByServerId = new Map<string, ProjectStatusSession>();
    for (const session of sessions) {
      sessionsByServerId.set(session.serverId, session);
    }
    const map = new Map<string, SidebarHostActivity>();
    for (const project of projects) {
      map.set(
        project.viewKey,
        deriveSidebarProjectActivity({
          project,
          sessionsByServerId,
          pendingCreateAttempts,
          showBackground,
        }),
      );
    }
    return map;
  }, [pendingCreateAttempts, projects, sessions, showBackground]);

  const scrollRef = useRef<ScrollView>(null);
  const boundary = useHorizontalScrollBoundary();
  const chipNodes = useRef(new Map<string, View>());
  const trackRef = useRef<View>(null);
  const trackWidth = useRef(0);
  const viewportWidth = useRef(0);

  const scrollChipIntoView = useCallback(
    (viewKey: string) => {
      const chip = chipNodes.current.get(viewKey);
      const track = trackRef.current;
      const viewport = viewportWidth.current;
      if (!chip || !track || viewport === 0) return;
      chip.measureLayout(track, (x, _y, width) => {
        const offset = boundary.offset.value;
        let target: number | null = null;
        if (x < offset) {
          target = x - SCROLL_EDGE_INSET;
        } else if (x + width > offset + viewport) {
          target = x + width + SCROLL_EDGE_INSET - viewport;
        }
        if (target === null) return;
        const maxOffset = Math.max(0, trackWidth.current - viewport);
        scrollRef.current?.scrollTo({
          x: Math.min(maxOffset, Math.max(0, target)),
          animated: true,
        });
      });
    },
    [boundary.offset],
  );

  const lastSelected = selected.length > 0 ? selected[selected.length - 1] : null;
  useEffect(() => {
    if (lastSelected) scrollChipIntoView(lastSelected);
  }, [lastSelected, scrollChipIntoView]);

  const registerChip = useCallback((viewKey: string, node: View | null) => {
    if (node) {
      chipNodes.current.set(viewKey, node);
    } else {
      chipNodes.current.delete(viewKey);
    }
  }, []);

  const handleTrackLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const isFirstMeasure = trackWidth.current === 0;
      trackWidth.current = event.nativeEvent.layout.width;
      if (isFirstMeasure && lastSelected) scrollChipIntoView(lastSelected);
    },
    [lastSelected, scrollChipIntoView],
  );

  const handleViewportLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewportWidth.current = event.nativeEvent.layout.width;
      boundary.onLayout(event);
    },
    [boundary],
  );

  const handleSelectOnly = useCallback(
    (viewKey: string) => {
      const collapsed = useSidebarCollapsedSectionsStore.getState();
      if (collapsed.collapsedProjectKeys.has(viewKey)) {
        collapsed.setProjectCollapsed(viewKey, false);
      }
      selectOnlyProject(viewKey);
      scrollListToTop();
    },
    [scrollListToTop, selectOnlyProject],
  );

  const handleClear = useCallback(() => {
    clearProjectFilters();
    scrollListToTop();
  }, [clearProjectFilters, scrollListToTop]);

  const handleToggle = useCallback(
    (viewKey: string) => {
      toggleProjectFilter(viewKey);
    },
    [toggleProjectFilter],
  );

  const handleNewWorkspace = useCallback(
    (target: SidebarProjectHostTarget, displayName: string) => {
      onBeforeNavigate?.();
      router.push(
        buildNewWorkspaceRoute({
          serverId: target.serverId,
          sourceDirectory: target.iconWorkingDir,
          displayName,
          projectId: target.projectId,
        }) as Href,
      );
    },
    [onBeforeNavigate],
  );

  const handleOpenSettings = useCallback((serverId: string, projectId: string) => {
    router.navigate(buildProjectSettingsRoute(serverId, projectId));
  }, []);

  const scrollGesture = useMemo(() => {
    const native = Gesture.Native();
    return panelGestureRef ? native.blocksExternalGesture(panelGestureRef) : native;
  }, [panelGestureRef]);

  return (
    <View
      style={[styles.container, hasHostStrip && styles.containerStacked]}
      testID="sidebar-project-strip"
    >
      <View style={styles.row}>
        <AllProjectsChip selected={selected.length === 0} onPress={handleClear} />
        <View style={styles.scrollContainer} onLayout={handleViewportLayout}>
          <GestureDetector gesture={scrollGesture}>
            <Animated.ScrollView
              ref={scrollRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              onContentSizeChange={boundary.onContentSizeChange}
              onScroll={boundary.onScroll}
              scrollEventThrottle={16}
              testID="sidebar-project-strip-scroll"
            >
              <View ref={trackRef} onLayout={handleTrackLayout} style={styles.track}>
                {projects.map((project) => {
                  const activity = activityByViewKey.get(project.viewKey) ?? EMPTY_ACTIVITY;
                  return (
                    <ProjectChip
                      key={project.viewKey}
                      project={project}
                      iconDataUri={icons.get(project.viewKey) ?? null}
                      runningCount={activity.running}
                      needsInput={activity.needsInput}
                      selected={selectedSet.has(project.viewKey)}
                      onSelectOnly={handleSelectOnly}
                      onToggle={handleToggle}
                      onNewWorkspace={handleNewWorkspace}
                      onOpenSettings={handleOpenSettings}
                      register={registerChip}
                    />
                  );
                })}
              </View>
            </Animated.ScrollView>
          </GestureDetector>
          <HorizontalScrollBoundaryShades
            visible
            backdrop="sidebar"
            testIDPrefix="sidebar-project-strip-shade"
            leftStyle={boundary.leftShadeStyle}
            rightStyle={boundary.rightShadeStyle}
          />
        </View>
      </View>
      {selected.length > 1 ? (
        <View style={styles.summaryRow} testID="sidebar-project-strip-summary">
          <Text style={styles.summaryText}>
            {t("sidebar.display.projectFilter.shownCount", { count: selected.length })}
          </Text>
          <PressHighlight
            onPress={handleClear}
            accessibilityRole="button"
            hitSlop={8}
            style={summaryClearStyle}
            testID="sidebar-project-strip-clear"
          >
            <Text style={styles.summaryClear}>{t("sidebar.display.projectFilter.clear")}</Text>
          </PressHighlight>
        </View>
      ) : null}
    </View>
  );
}

function chipStyle(selected: boolean, hovered = false) {
  return [styles.chip, hovered && !selected && styles.chipHovered, selected && styles.chipSelected];
}

function summaryClearStyle({
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.summaryClearButton, hovered && styles.chipHovered];
}

function AllProjectsChip({
  selected,
  onPress,
}: {
  selected: boolean;
  onPress: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  return (
    <PressHighlight
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={t("sidebar.display.projectFilter.all")}
      style={styles.chipTarget}
      testID="sidebar-project-strip-all"
    >
      {({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => (
        <View style={chipStyle(selected, hovered)}>
          <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]}>
            {t("sidebar.display.projectFilter.allShort")}
          </Text>
        </View>
      )}
    </PressHighlight>
  );
}

/** Cmd/Ctrl/Shift on a click adds to the filter instead of replacing it. Web only. */
function isAdditivePress(event: GestureResponderEvent): boolean {
  if (!isWeb) return false;
  const native = event.nativeEvent as unknown;
  if (typeof native !== "object" || native === null) return false;
  return (
    Reflect.get(native, "metaKey") === true ||
    Reflect.get(native, "ctrlKey") === true ||
    Reflect.get(native, "shiftKey") === true
  );
}

const ProjectChip = memo(function ProjectChip({
  project,
  iconDataUri,
  runningCount,
  needsInput,
  selected,
  onSelectOnly,
  onToggle,
  onNewWorkspace,
  onOpenSettings,
  register,
}: {
  project: SidebarProjectEntry;
  iconDataUri: string | null;
  runningCount: number;
  needsInput: boolean;
  selected: boolean;
  onSelectOnly: (viewKey: string) => void;
  onToggle: (viewKey: string) => void;
  onNewWorkspace: (target: SidebarProjectHostTarget, displayName: string) => void;
  onOpenSettings: (serverId: string, projectId: string) => void;
  register: (viewKey: string, node: View | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);

  const viewKey = project.viewKey;
  const label = project.projectName;
  const createTarget = useMemo(() => resolveSidebarProjectIconTarget(project), [project]);
  const settingsTarget = project.hosts[0] ?? null;

  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);
  const handleSelectOnly = useCallback(() => onSelectOnly(viewKey), [onSelectOnly, viewKey]);
  const handleToggle = useCallback(() => onToggle(viewKey), [onToggle, viewKey]);
  const handleNewWorkspace = useCallback(() => {
    if (!createTarget) return;
    onNewWorkspace(createTarget, label);
  }, [createTarget, label, onNewWorkspace]);
  const handleOpenSettings = useCallback(() => {
    if (!settingsTarget) return;
    onOpenSettings(settingsTarget.serverId, settingsTarget.projectId);
  }, [onOpenSettings, settingsTarget]);

  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      if (isAdditivePress(event)) {
        onToggle(viewKey);
      } else {
        onSelectOnly(viewKey);
      }
    },
    [onSelectOnly, onToggle, viewKey],
  );
  const handleRef = useCallback(
    (node: View | null) => register(viewKey, node),
    [register, viewKey],
  );

  const tooltipParts = [
    label,
    runningCount > 0 ? t("sidebar.display.projectFilter.running", { count: runningCount }) : null,
    needsInput ? t("sidebar.display.projectFilter.needsInput") : null,
  ].filter(Boolean);
  const accessibilityLabel = tooltipParts.join(", ");
  const tooltipLabel = tooltipParts.join(" · ");
  const hasActivityDot = runningCount > 0 || needsInput;
  const hasProjectActions = createTarget !== null || settingsTarget !== null;

  return (
    <ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <View ref={handleRef} collapsable={false}>
        <Tooltip delayDuration={300} enabledOnDesktop={!menuOpen} enabledOnMobile={false}>
          <TooltipTrigger
            asChild
            triggerRefProp="triggerRef"
            onHoverIn={handleHoverIn}
            onHoverOut={handleHoverOut}
          >
            <ContextMenuTrigger
              onPress={handlePress}
              accessibilityRole="button"
              accessibilityState={accessibilityState}
              accessibilityLabel={accessibilityLabel}
              style={styles.chipTarget}
              testID={`sidebar-project-strip-chip-${viewKey}`}
            >
              <View style={chipStyle(selected, isHovered)}>
                <ProjectChipIcon
                  viewKey={viewKey}
                  label={label}
                  iconDataUri={iconDataUri}
                  hasActivityDot={hasActivityDot}
                  needsInput={needsInput}
                  isHovered={isHovered}
                  selected={selected}
                />
                <Text
                  numberOfLines={1}
                  style={[styles.chipLabel, selected && styles.chipLabelSelected]}
                >
                  {label}
                </Text>
              </View>
            </ContextMenuTrigger>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="center"
            offset={6}
            testID={`sidebar-project-strip-tooltip-${viewKey}`}
          >
            <Text style={styles.tooltipText}>{tooltipLabel}</Text>
          </TooltipContent>
        </Tooltip>
      </View>
      <ContextMenuContent
        align="start"
        width={240}
        testID={`sidebar-project-strip-menu-${viewKey}`}
      >
        <ContextMenuItem leading={selectOnlyLeading} onSelect={handleSelectOnly}>
          {t("sidebar.display.projectFilter.selectOnly")}
        </ContextMenuItem>
        <ContextMenuItem
          leading={selected ? removeFromFilterLeading : addToFilterLeading}
          onSelect={handleToggle}
          testID={`sidebar-project-strip-toggle-${viewKey}`}
        >
          {selected
            ? t("sidebar.display.projectFilter.removeFromFilter")
            : t("sidebar.display.projectFilter.addToFilter")}
        </ContextMenuItem>
        {hasProjectActions ? <ContextMenuSeparator /> : null}
        {createTarget ? (
          <ContextMenuItem leading={newWorkspaceLeading} onSelect={handleNewWorkspace}>
            {t("sidebar.actions.newWorkspace")}
          </ContextMenuItem>
        ) : null}
        {settingsTarget ? (
          <ContextMenuItem leading={settingsLeading} onSelect={handleOpenSettings}>
            {t("sidebar.project.actions.openSettings")}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
});

function ProjectChipIcon({
  viewKey,
  label,
  iconDataUri,
  hasActivityDot,
  needsInput,
  isHovered,
  selected,
}: {
  viewKey: string;
  label: string;
  iconDataUri: string | null;
  hasActivityDot: boolean;
  needsInput: boolean;
  isHovered: boolean;
  selected: boolean;
}): ReactElement {
  return (
    <View style={styles.iconSlot}>
      <ProjectIconView
        iconDataUri={iconDataUri}
        initial={projectIconInitial(label)}
        projectViewKey={viewKey}
        size={CHIP_ICON_SIZE}
        textStyle={styles.projectIconText}
      />
      {hasActivityDot ? (
        <View
          style={[
            styles.activityDotShell,
            isHovered && !selected && styles.activityDotShellHovered,
            selected && styles.activityDotShellSelected,
          ]}
          testID={`sidebar-project-strip-status-${viewKey}`}
        >
          <View
            style={[
              styles.activityDot,
              needsInput ? styles.activityDotNeedsInput : styles.activityDotRunning,
            ]}
            testID={
              needsInput
                ? `sidebar-project-strip-needs-input-${viewKey}`
                : `sidebar-project-strip-running-${viewKey}`
            }
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
  containerStacked: {
    paddingTop: 0,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    // Align the "All" label with the sidebar's 16px content rail.
    paddingLeft: SPACING[4] - CHIP_PADDING,
    paddingRight: theme.spacing[1],
    gap: theme.spacing[0.5],
  },
  scrollContainer: {
    position: "relative",
    flex: 1,
    minWidth: 0,
  },
  track: {
    flexDirection: "row",
    gap: theme.spacing[0.5],
    alignItems: "center",
  },
  chipTarget: {
    minHeight: bySizing({ touch: TOUCH_CHIP_TARGET, pointer: CHIP_HEIGHT }),
    justifyContent: "center",
    borderRadius: theme.borderRadius.full,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: CHIP_HEIGHT,
    paddingHorizontal: CHIP_PADDING,
    borderRadius: theme.borderRadius.full,
  },
  chipHovered: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  chipSelected: {
    backgroundColor: theme.colors.surface3,
  },
  chipLabel: {
    ...densityText(theme, "footnote"),
    color: theme.colors.foregroundMuted,
    maxWidth: 160,
  },
  chipLabelSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  iconSlot: {
    position: "relative",
    width: CHIP_ICON_SIZE,
    height: CHIP_ICON_SIZE,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  projectIconText: {},
  activityDotShell: {
    position: "absolute",
    right: ACTIVITY_DOT_OFFSET,
    bottom: ACTIVITY_DOT_OFFSET,
    width: ACTIVITY_DOT_SHELL_SIZE,
    height: ACTIVITY_DOT_SHELL_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surfaceSidebar,
    alignItems: "center",
    justifyContent: "center",
  },
  activityDotShellHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  activityDotShellSelected: {
    backgroundColor: theme.colors.surface3,
  },
  activityDot: {
    width: ACTIVITY_DOT_SIZE,
    height: ACTIVITY_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
  },
  activityDotRunning: {
    backgroundColor:
      getStatusDotColor({ theme, bucket: "running" }) ?? theme.colors.statusDotRunning,
  },
  activityDotNeedsInput: {
    backgroundColor:
      getStatusDotColor({ theme, bucket: "needs_input" }) ?? theme.colors.statusDotWarning,
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[1],
  },
  summaryText: {
    ...densityText(theme, "caption"),
    color: theme.colors.foregroundMuted,
  },
  summaryClearButton: {
    paddingHorizontal: theme.spacing[1.5],
    borderRadius: theme.borderRadius.base,
  },
  summaryClear: {
    ...densityText(theme, "caption"),
    color: theme.colors.foreground,
  },
}));
