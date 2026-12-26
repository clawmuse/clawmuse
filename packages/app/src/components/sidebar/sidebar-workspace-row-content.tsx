import {
  sidebarMetrics,
  TRAILING_TEXT_END_MARGIN,
  TRAILING_TEXT_OVERHANG,
} from "@/components/sidebar/sidebar-metrics";
import { memo, useMemo, useCallback, useState, type ReactNode } from "react";
import { Text, View, type PointerEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Check, CircleAlert } from "@/components/icons/app-icons";
import { archivedMarkStyles, archivedRowRecedes } from "@/components/archived-mark";
import { bySizing } from "@/components/ui/control-geometry";
import { useReducedMotion } from "react-native-reanimated";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  ProjectStatusIndicator,
  twoLineIconGeometry,
} from "@/components/sidebar/project-leading-visual";
import type { SidebarSurfaceBackdrop } from "@/styles/surface-backdrop";
import {
  WorkspaceMetaRow,
  type WorkspaceServiceSummary,
} from "@/components/sidebar/workspace-meta-row";
import { WorkspaceHoverCard } from "@/components/workspace-hover-card";
import { isHoverPointer } from "@/components/ui/menu/menu-pointer";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import type { HostBadgeModel } from "@/hosts/appearance";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  hasSidebarWorkspaceTrailing,
  type SidebarWorkspaceTrailing,
} from "@/components/sidebar/workspace-trailing";
import { isWeb } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import { useSidebarRowItems } from "@/components/sidebar/display-preferences/model";
import { WorkspaceHeartbeatCount } from "@/components/sidebar/workspace-heartbeat-count";
import { WorkspaceWaitingCount } from "@/components/sidebar/workspace-waiting-count";

import { densityIconBox } from "@/styles/density";
import { ContentLabel } from "@/components/markdown/content-label";
import type { Theme } from "@/styles/theme";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { getStatusDotColor } from "@/utils/status-dot-color";
import {
  STATUS_INDICATOR_ALERT_SIZE,
  STATUS_INDICATOR_FILLED_DOT_SIZE,
} from "@/utils/status-indicator-geometry";
import { shouldRenderSyncedStatusLoader } from "@/utils/status-loader";
import { StatusRing } from "@/components/status-ring";
import { StatusWaitingRing } from "@/components/status-ring/waiting";
import { resolveSidebarWorkspacePrimaryLabel } from "@/components/sidebar/sidebar-workspace-title";
import { SCRIM_WIDTH, TrailingActionScrim } from "@/components/ui/trailing-action-scrim";
import {
  ARCHIVE_BUTTON_FOOTPRINT,
  SidebarWorkspaceArchiveButton,
} from "@/components/sidebar/sidebar-workspace-menu";
import { useWorkspaceLabelDefinitions } from "@/workspace-labels";
import { SidebarActionsMenuContext } from "@/components/sidebar/use-open-kebab-menu-visibility";

const needsInputColorMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: getStatusDotColor({ theme, bucket: "needs_input" }) ?? undefined,
});
const checkedIconMapping = (theme: Theme) => ({
  color: theme.colors.accentForeground,
});
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const ThemedCheck = withUnistyles(Check);
const ThemedCircleAlert = withUnistyles(CircleAlert);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

export function SidebarWorkspaceRowFrame({
  workspace,
  isDragging = false,
  isEditingTitle = false,
  isSelectionMode = false,
  showArchiveIndicator = false,
  children,
}: {
  workspace: SidebarWorkspaceEntry;
  isDragging?: boolean;
  /** Hover would fade the kebab in over the title being edited and open the hover card. */
  isEditingTitle?: boolean;
  /** Hover cards would cover neighbouring rows while the user clicks through a selection. */
  isSelectionMode?: boolean;
  showArchiveIndicator?: boolean;
  children: (input: {
    isHovered: boolean;
    contextMenuOpen: boolean;
    onContextMenuOpenChange: (open: boolean) => void;
    hoverHandlers: {
      onPointerEnter: (event: PointerEvent) => void;
      onPointerLeave: (event: PointerEvent) => void;
    };
  }) => ReactNode;
}) {
  const revealsWithoutHover = useRevealsWithoutHover();
  const [isHovered, setIsHovered] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const handleActionsMenuOpenChange = useCallback((open: boolean) => {
    setActionsMenuOpen(open);
    // A portal can cover the hovered row before it receives pointerleave.
    setIsHovered(false);
  }, []);
  const handlePointerEnter = useCallback(
    (event: PointerEvent) => {
      if (!isHoverPointer(event)) return;
      if (!contextMenuOpen) setIsHovered(true);
    },
    [contextMenuOpen],
  );
  const handlePointerLeave = useCallback((event: PointerEvent) => {
    if (!isHoverPointer(event)) return;
    setIsHovered(false);
  }, []);
  const handleContextMenuOpenChange = useCallback((open: boolean) => {
    setContextMenuOpen(open);
    if (open) setIsHovered(false);
  }, []);
  const hoverHandlers = useMemo(
    () => ({ onPointerEnter: handlePointerEnter, onPointerLeave: handlePointerLeave }),
    [handlePointerEnter, handlePointerLeave],
  );
  const content = (
    <SidebarActionsMenuContext.Provider value={handleActionsMenuOpenChange}>
      {children({
        isHovered:
          isHovered && !contextMenuOpen && !actionsMenuOpen && !isDragging && !isEditingTitle,
        contextMenuOpen,
        onContextMenuOpenChange: handleContextMenuOpenChange,
        hoverHandlers,
      })}
    </SidebarActionsMenuContext.Provider>
  );

  if (revealsWithoutHover) {
    return content;
  }

  return (
    <WorkspaceHoverCard
      workspace={workspace}
      prHint={workspace.prHint}
      isDragging={isDragging}
      disabled={
        contextMenuOpen ||
        actionsMenuOpen ||
        isEditingTitle ||
        isSelectionMode ||
        showArchiveIndicator
      }
    >
      {content}
    </WorkspaceHoverCard>
  );
}

function resolveSidebarShortcutVisibility(
  isSelectionMode: boolean,
  showShortcutBadge: boolean | undefined,
  shortcutNumber: number | null,
): shortcutNumber is number {
  return !isSelectionMode && Boolean(showShortcutBadge) && shortcutNumber !== null;
}

function resolveSidebarWorkspaceRowFlags({
  leadingProjectName,
  projectViewKey,
  showProjectIcon,
  isLoading,
  isSelectionMode,
  isArchived,
}: {
  leadingProjectName: string | null;
  projectViewKey: SidebarWorkspaceRowSubject["projectViewKey"];
  showProjectIcon: boolean;
  isLoading: boolean;
  isSelectionMode: boolean;
  isArchived: boolean;
}) {
  const showProjectLeading =
    Boolean(leadingProjectName) && projectViewKey !== null && showProjectIcon;
  return {
    showProjectLeading,
    useProjectLeading: showProjectLeading && !isSelectionMode,
    showEdgeRail: !showProjectLeading && !isLoading && !isSelectionMode && !isArchived,
  };
}

/** What a row draws about its workspace, which an archived one can supply as well. */
export type SidebarWorkspaceRowSubject = Pick<
  SidebarWorkspaceEntry,
  | "workspaceKey"
  | "serverId"
  | "workspaceId"
  | "projectViewKey"
  | "name"
  | "currentBranch"
  | "statusBucket"
  | "workspaceKind"
  | "labels"
  | "waitingOn"
  | "heartbeatCount"
  | "prHint"
>;

export const SidebarWorkspaceRowContent = memo(function SidebarWorkspaceRowContent({
  workspace,
  hostBadge,
  leadingProjectName = null,
  leadingProjectIconDataUri = null,
  serviceSummary = null,
  backdrop,
  isHovered = false,
  isLoading,
  isCreating = false,
  isArchived = false,
  showArchiveIndicator = false,
  isSelectionMode = false,
  isBulkSelected = false,
  shortcutNumber = null,
  showShortcutBadge,
  reserveIdleStatusIndicatorSpace = true,
  titleEditor,
  children,
}: {
  workspace: SidebarWorkspaceRowSubject;
  hostBadge?: HostBadgeModel | null;
  /** Hoisted rows use their project icon as the leading visual because no project row contains them. */
  leadingProjectName?: string | null;
  leadingProjectIconDataUri?: string | null;
  serviceSummary?: WorkspaceServiceSummary | null;
  /** The row's current background, so the project status badge can knock out of it. */
  backdrop: SidebarSurfaceBackdrop;
  isHovered?: boolean;
  isLoading: boolean;
  isCreating?: boolean;
  /** Marks the row of an archived workspace. Needs the project icon as its leading visual. */
  isArchived?: boolean;
  /** Dims the row's status, title, and metadata while keeping the trailing spinner crisp. */
  showArchiveIndicator?: boolean;
  isSelectionMode?: boolean;
  isBulkSelected?: boolean;
  shortcutNumber?: number | null;
  showShortcutBadge?: boolean;
  /** Keep the empty leading slot when the workspace has no active status. */
  reserveIdleStatusIndicatorSpace?: boolean;
  /** Takes the title's place, in a box exactly one title line tall, while renaming in place. */
  titleEditor?: ReactNode;
  children?: ReactNode;
}) {
  const {
    settings: { workspaceTitleSource, showProjectIcon },
  } = useAppSettings();
  const workspaceLabel = resolveSidebarWorkspacePrimaryLabel({ workspace, workspaceTitleSource });
  // The workspace carries label names; their colors live in its host's catalog, so the row is
  // where the two meet — the meta line is handed finished definitions.
  const labels = useWorkspaceLabelDefinitions(workspace.serverId, workspace.labels);
  const { showProjectLeading, useProjectLeading, showEdgeRail } = resolveSidebarWorkspaceRowFlags({
    leadingProjectName,
    projectViewKey: workspace.projectViewKey,
    showProjectIcon,
    isLoading,
    isSelectionMode,
    isArchived,
  });
  const showShortcut = resolveSidebarShortcutVisibility(
    isSelectionMode,
    showShortcutBadge,
    shortcutNumber,
  );
  const { titleSlotStyle, metaStyle } = useRowStateStyles({
    isHovered,
    isBulkSelected,
    isCreating,
    isArchived,
    backdrop,
    isArchiving: showArchiveIndicator,
    useProjectLeading,
  });

  return (
    <View style={styles.workspaceRowContent}>
      <View style={styles.workspaceRowMain}>
        <View
          style={styles.workspaceContentColumn}
          testID={`sidebar-workspace-text-${workspace.workspaceKey}`}
        >
          {/* Left-edge status rail: runs the full height of the row's two lines, so the indented
              child reads as one continuous rail rather than a dot that stops at the title. Only
              the status-rail leading gets it — a project icon is already a colored block. */}
          {showEdgeRail ? (
            <View
              pointerEvents="none"
              style={[styles.workspaceEdgeRail, getStatusRailStyle(workspace.statusBucket)]}
              testID={`sidebar-workspace-edge-rail-${workspace.workspaceKey}`}
            />
          ) : null}
          <View style={styles.workspaceTitleRow}>
            <SidebarWorkspaceLeadingVisual
              workspace={workspace}
              leadingProjectName={leadingProjectName}
              leadingProjectIconDataUri={leadingProjectIconDataUri}
              showProjectLeading={showProjectLeading}
              backdrop={backdrop}
              isLoading={isLoading}
              isArchived={isArchived}
              isSelectionMode={isSelectionMode}
              isBulkSelected={isBulkSelected}
              reserveIdleStatusIndicatorSpace={reserveIdleStatusIndicatorSpace}
            />
            {titleEditor ? (
              <View style={styles.workspaceTitleEditorSlot}>{titleEditor}</View>
            ) : (
              <View
                style={titleSlotStyle}
                testID={`sidebar-workspace-title-${workspace.workspaceKey}`}
              >
                <ContentLabel text={workspaceLabel} />
              </View>
            )}
            <WorkspaceTitleTrailing
              workspaceKey={workspace.workspaceKey}
              waitingOn={workspace.waitingOn}
              heartbeatCount={workspace.heartbeatCount}
            >
              {children}
            </WorkspaceTitleTrailing>
          </View>
          <View style={metaStyle}>
            <WorkspaceMetaRow
              currentBranch={workspace.currentBranch}
              projectName={leadingProjectName}
              hostBadge={hostBadge ?? null}
              prHint={workspace.prHint}
              serviceSummary={serviceSummary}
              labels={labels}
              workspace={workspace}
            />
          </View>
        </View>
      </View>
      {showShortcut ? (
        <View style={styles.shortcutBadgeOverlay} pointerEvents="none">
          <SidebarWorkspaceShortcutBadge number={shortcutNumber} />
        </View>
      ) : null}
    </View>
  );
});

function useRowStateStyles({
  isHovered,
  isBulkSelected,
  isCreating,
  isArchived,
  backdrop,
  isArchiving,
  useProjectLeading,
}: {
  isHovered: boolean;
  isBulkSelected: boolean;
  isCreating: boolean;
  isArchived: boolean;
  backdrop: SidebarSurfaceBackdrop;
  isArchiving: boolean;
  useProjectLeading: boolean;
}) {
  const receded = isArchived && archivedRowRecedes(backdrop);
  return useMemo(
    () => ({
      titleSlotStyle: [
        styles.workspaceTitleSlot,
        receded && archivedMarkStyles.receded,
        isCreating && !isHovered && !isBulkSelected && styles.creatingDimmed,
        isArchiving && styles.archivingDimmed,
      ],
      metaStyle: [
        useProjectLeading ? styles.metaIndentProject : styles.metaIndentStatus,
        receded && archivedMarkStyles.receded,
        isArchiving && styles.archivingDimmed,
      ],
    }),
    [isHovered, isBulkSelected, isCreating, receded, isArchiving, useProjectLeading],
  );
}

function SidebarWorkspaceLeadingVisual({
  workspace,
  leadingProjectName,
  leadingProjectIconDataUri,
  showProjectLeading,
  backdrop,
  isLoading,
  isArchived,
  isSelectionMode,
  isBulkSelected,
  reserveIdleStatusIndicatorSpace,
}: {
  workspace: SidebarWorkspaceRowSubject;
  leadingProjectName: string | null;
  leadingProjectIconDataUri: string | null;
  showProjectLeading: boolean;
  backdrop: SidebarSurfaceBackdrop;
  isLoading: boolean;
  isArchived: boolean;
  isSelectionMode: boolean;
  isBulkSelected: boolean;
  reserveIdleStatusIndicatorSpace: boolean;
}) {
  if (isSelectionMode) {
    return (
      <WorkspaceSelectionCheckbox checked={isBulkSelected} workspaceKey={workspace.workspaceKey} />
    );
  }
  if (showProjectLeading && workspace.projectViewKey !== null) {
    return (
      <ProjectStatusIndicator
        twoLine
        iconDataUri={leadingProjectIconDataUri}
        displayName={leadingProjectName ?? ""}
        projectViewKey={workspace.projectViewKey}
        statusBucket={workspace.statusBucket}
        backdrop={backdrop}
        loading={isLoading}
        archived={isArchived}
        testID={`sidebar-row-project-icon-${workspace.workspaceKey}`}
      />
    );
  }
  return (
    <WorkspaceStatusIndicator
      bucket={workspace.statusBucket}
      loading={isLoading}
      reserveIdleSpace={reserveIdleStatusIndicatorSpace}
    />
  );
}

/**
 * The right end of the title line: the waiting count, the heartbeat count, then the slot for the
 * time or diff.
 */
function WorkspaceTitleTrailing({
  workspaceKey,
  waitingOn,
  heartbeatCount,
  children,
}: {
  workspaceKey: string;
  waitingOn: number;
  heartbeatCount: number;
  children?: ReactNode;
}) {
  const { waitingCount: showWaitingCount, heartbeats: showHeartbeats } = useSidebarRowItems();
  return (
    <View style={styles.workspaceTitleTrailing}>
      {showWaitingCount && waitingOn > 0 ? (
        <View style={styles.titleLineBadge}>
          <WorkspaceWaitingCount
            count={waitingOn}
            testID={`sidebar-workspace-waiting-count-${workspaceKey}`}
          />
        </View>
      ) : null}
      {showHeartbeats && heartbeatCount > 0 ? (
        <View style={styles.titleLineBadge}>
          <WorkspaceHeartbeatCount
            count={heartbeatCount}
            testID={`sidebar-workspace-heartbeat-count-${workspaceKey}`}
          />
        </View>
      ) : null}
      <View style={sidebarWorkspaceRowStyles.rowRight}>{children}</View>
    </View>
  );
}

function WorkspaceSelectionCheckbox({
  checked,
  workspaceKey,
}: {
  checked: boolean;
  workspaceKey: string;
}) {
  return (
    <View
      style={styles.workspaceSelectionSlot}
      testID={`sidebar-workspace-checkbox-${workspaceKey}`}
    >
      <View
        style={checked ? styles.selectionCheckboxChecked : styles.selectionCheckbox}
        testID={`sidebar-workspace-checkbox-box-${workspaceKey}`}
      >
        {checked ? <ThemedCheck size={11} strokeWidth={2.5} uniProps={checkedIconMapping} /> : null}
      </View>
    </View>
  );
}

function WorkspaceStatusIndicator({
  bucket,
  loading = false,
  reserveIdleSpace: _reserveIdleSpace = true,
}: {
  bucket: SidebarWorkspaceEntry["statusBucket"];
  loading?: boolean;
  /** Kept for call-site compatibility; the bar always renders now that it carries the rail. */
  reserveIdleSpace?: boolean;
}) {
  // Busy is the only status that moves, and it is the ring rather than a dot for the same
  // reason it is a dot elsewhere: every status in the sidebar sits in this one slot, so busy
  // has to fill it without displacing anything. A row starting up and a row working are both
  // busy, so they share the ring and differ only in testID.
  if (loading) {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-loading">
        <StatusRing />
      </View>
    );
  }

  if (shouldRenderSyncedStatusLoader({ bucket })) {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-running">
        <StatusRing />
      </View>
    );
  }

  if (bucket === "waiting") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-waiting">
        <StatusWaitingRing />
      </View>
    );
  }

  if (bucket === "needs_input") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-needs_input">
        <ThemedCircleAlert size={STATUS_INDICATOR_ALERT_SIZE} uniProps={needsInputColorMapping} />
      </View>
    );
  }

  // Done and attention rows draw no kind glyph — the kind icon duplicated the host badge's
  // monitor on the meta line, and the edge rail already marks the row's left edge. `done` keeps
  // the empty slot so the title's x stays on the same rail as the states that do draw one.
  if (bucket === "attention") {
    return (
      <View style={styles.workspaceStatusDot} testID="workspace-status-indicator-attention">
        <View style={styles.standaloneStatusDot} />
      </View>
    );
  }

  return <View style={styles.workspaceStatusDot} testID={`workspace-status-indicator-${bucket}`} />;
}

// The rail's color comes straight from the bucket → statusDot* map: the same single source the
// old dot and every other status surface read, so the rail can't drift into its own palette.
function getStatusRailStyle(bucket: SidebarStateBucket) {
  switch (bucket) {
    case "needs_input":
      return styles.railNeedsInput;
    case "failed":
      return styles.railFailed;
    case "running":
    case "waiting":
      return styles.railRunning;
    case "attention":
      return styles.railAttention;
    default:
      return styles.railDone;
  }
}

export const sidebarWorkspaceRowStyles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    // How far a workspace row sits inside the group header above it — a project row or a
    // status group header. Both groupings share this one indent, so every grouped workspace row
    // in the sidebar sits on the same rail regardless of how the list is grouped. Pinned rows
    // are not grouped and stay flush.
    //
    // It is row padding rather than a margin on the list, because the row's hover and selected
    // backgrounds have to keep spanning the group's full width. Indenting the container instead
    // pulls the highlight in with the content and the row stops lining up with its header.
    rowIndented: {
      paddingLeft: theme.spacing[2] + theme.spacing[2],
    },
    rowRight: {
      flexDirection: "row",
      alignItems: "center",
      flexShrink: 0,
    },
    shortcutBadge: {
      minWidth: 18,
      height: 18,
      paddingHorizontal: theme.spacing[1],
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1,
      borderColor: theme.colors.surface2,
      backgroundColor: theme.colors.surface0,
      flexShrink: 0,
    },
    shortcutBadgeText: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      lineHeight: 14,
    },
    hidden: { opacity: 0 },
    fade: isWeb
      ? {
          transitionProperty: "opacity",
          transitionDuration: "120ms",
          transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)",
        }
      : {},
    reducedMotion: isWeb ? { transitionDuration: "0ms" } : {},
    // The time or diff ends on the rail's visible edge, past the slot's; the kebab overlay keeps the
    // slot's edge and its scrim reaches the text's.
    trailingText: { marginRight: TRAILING_TEXT_END_MARGIN },
    // Stays position:relative at zero width so the absolutely-positioned kebab keeps
    // anchoring to the same right edge whether or not the slot holds anything.
    trailingActionSlot: {
      position: "relative",
      minHeight: metrics.titleLine,
      flexShrink: 0,
      alignItems: "flex-end",
      justifyContent: metrics.scale === 1 ? "flex-start" : "center",
    },
    trailingActionSlotReserved: {
      position: "relative",
      minWidth: 18,
      minHeight: metrics.titleLine,
      marginLeft: theme.spacing[2],
      flexShrink: 0,
      alignItems: "flex-end",
      justifyContent: metrics.scale === 1 ? "flex-start" : "center",
    },
    trailingActionOverlay: {
      position: "absolute",
      top: 0,
      right: 0,
      flexDirection: "row",
      height: metrics.titleLine,
      alignItems: "center",
    },
  };
});

export function SidebarWorkspaceShortcutBadge({ number }: { number: number }) {
  return (
    <View style={sidebarWorkspaceRowStyles.shortcutBadge}>
      <Text style={sidebarWorkspaceRowStyles.shortcutBadgeText}>{number}</Text>
    </View>
  );
}

export type SidebarWorkspaceTrailingPresentation = "visible" | "hidden" | "absent";

/**
 * What the trailing slot shows for a row. Derived in one place because three row renderers
 * share it: the two project-mode rows and the status-mode row. The rule used to be copied
 * into each of them and immediately drifted — one call site kept hiding the diff after the
 * others stopped.
 *
 * Metadata and actions share the row's right edge. Only the visible group takes layout
 * space; the other stays mounted for its fade and for controlled menus.
 */
export function resolveTrailingActionVisibility({
  workspace,
  trailing,
  hasArchiveAction,
  isHovered,
  isTouchPlatform,
  showShortcut,
  isSelectionMode = false,
  showArchiveIndicator = false,
}: {
  workspace: SidebarWorkspaceEntry;
  trailing: SidebarWorkspaceTrailing;
  hasArchiveAction: boolean;
  isHovered: boolean;
  isTouchPlatform: boolean;
  showShortcut: boolean;
  isSelectionMode?: boolean;
  showArchiveIndicator?: boolean;
}): {
  trailingPresentation: SidebarWorkspaceTrailingPresentation;
  showKebab: boolean;
  showArchiveButton: boolean;
  showArchivingSpinner: boolean;
  showScrim: boolean;
  renderSlot: boolean;
  reserveSlotWidth: boolean;
} {
  const hasTrailing = hasSidebarWorkspaceTrailing({ workspace, trailing });
  const allowRowActions = hasArchiveAction && !isSelectionMode;
  // Touch permanently replaces the stats with the menu. Only temporary shortcut hints and the
  // archiving spinner conceal content while retaining its width, so desktop rows do not shift.
  const hasContent = hasTrailing && !(allowRowActions && isTouchPlatform);
  // The slot only holds width for something that permanently sits in it. Trailing content
  // does; the kebab only does on touch, where there is no hover for it to appear on and so
  // no scrim to let it overlay the title. Keeping this invariant across archiving ensures the
  // title column never changes width.
  const reserveSlotWidth = hasContent || (allowRowActions && isTouchPlatform);

  if (showArchiveIndicator) {
    return {
      trailingPresentation: hasContent ? "hidden" : "absent",
      showKebab: false,
      showArchiveButton: false,
      showArchivingSpinner: true,
      // On a pointer row without trailing content, scrim the title tail behind the spinner
      // using the row's current backdrop so the title never reflows.
      showScrim: !hasContent && !isTouchPlatform,
      renderSlot: true,
      reserveSlotWidth,
    };
  }

  const showKebab = Boolean(allowRowActions && (isHovered || isTouchPlatform)) && !showShortcut;
  let trailingPresentation: SidebarWorkspaceTrailingPresentation = "absent";
  if (hasContent) {
    trailingPresentation = showShortcut ? "hidden" : "visible";
  }
  return {
    trailingPresentation,
    showKebab,
    // One-click archive is a pointer affordance: on touch it would sit a few pixels from the
    // kebab and turn a miss into an archive.
    showArchiveButton: showKebab && isHovered && !isTouchPlatform,
    showArchivingSpinner: false,
    // The scrim paints the row's own hover background, so it can only be drawn on a hovered
    // row — over an unhovered one the gradient fades to the wrong color. That is also why
    // touch, which shows the kebab without ever hovering, never gets one.
    showScrim: showKebab && isHovered,
    renderSlot: allowRowActions || hasTrailing,
    reserveSlotWidth,
  };
}

export function SidebarWorkspaceTrailingActionSlot({
  reserveWidth,
  children,
}: {
  reserveWidth: boolean;
  children: ReactNode;
}) {
  return (
    <View
      style={[
        sidebarWorkspaceRowStyles.trailingActionSlot,
        reserveWidth && sidebarWorkspaceRowStyles.trailingActionSlotReserved,
      ]}
    >
      {children}
    </View>
  );
}

export function SidebarWorkspaceTrailingActionBase({
  presentation,
  children,
}: {
  presentation: SidebarWorkspaceTrailingPresentation;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  if (presentation === "absent") return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden={presentation !== "visible"}
      importantForAccessibility={presentation === "visible" ? "auto" : "no-hide-descendants"}
      style={[
        sidebarWorkspaceRowStyles.trailingText,
        sidebarWorkspaceRowStyles.fade,
        reducedMotion && sidebarWorkspaceRowStyles.reducedMotion,
        presentation === "hidden" && sidebarWorkspaceRowStyles.hidden,
      ]}
      testID="sidebar-workspace-trailing-metadata"
    >
      {children}
    </View>
  );
}

export function SidebarWorkspaceTrailingActionOverlay({
  visible,
  scrimBackdrop,
  workspaceKey,
  onArchiveButtonPress,
  showArchiveIndicator = false,
  indicatorLabel,
  children,
}: {
  visible: boolean;
  /** Fade the row into the kebab when something (the diff stat) is still rendered behind it. */
  scrimBackdrop?: SidebarSurfaceBackdrop;
  workspaceKey: string;
  /**
   * Shows the archive button left of the kebab. It overlays the title like the kebab does, so
   * the scrim widens to cover it rather than the slot reserving its width.
   */
  onArchiveButtonPress?: () => void;
  /** Replaces hover actions with a neutral spinner in the same trailing slot. */
  showArchiveIndicator?: boolean;
  /** What the spinner stands for, when it is not archiving. */
  indicatorLabel?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (showArchiveIndicator) {
    return (
      <>
        {scrimBackdrop ? (
          <TrailingActionScrim
            backdrop={scrimBackdrop}
            width={SCRIM_WIDTH}
            overhang={TRAILING_TEXT_OVERHANG}
            testID="sidebar-workspace-trailing-scrim"
          />
        ) : null}
        <View
          style={sidebarWorkspaceRowStyles.trailingActionOverlay}
          testID="workspace-archive-pending-indicator"
        >
          <View style={styles.archivingSpinnerSlot}>
            <ThemedLoadingSpinner
              size={14}
              uniProps={foregroundMutedColorMapping}
              accessibilityLabel={indicatorLabel ?? t("sidebar.workspace.actions.archiving")}
            />
          </View>
        </View>
      </>
    );
  }
  if (!visible || !children) return null;
  return (
    <>
      {scrimBackdrop ? (
        <TrailingActionScrim
          backdrop={scrimBackdrop}
          width={onArchiveButtonPress ? SCRIM_WIDTH + ARCHIVE_BUTTON_FOOTPRINT : SCRIM_WIDTH}
          overhang={TRAILING_TEXT_OVERHANG}
          testID="sidebar-workspace-trailing-scrim"
        />
      ) : null}
      <View
        style={sidebarWorkspaceRowStyles.trailingActionOverlay}
        testID="sidebar-workspace-trailing-actions"
      >
        {onArchiveButtonPress ? (
          <SidebarWorkspaceArchiveButton
            workspaceKey={workspaceKey}
            onArchive={onArchiveButtonPress}
          />
        ) : null}
        {children}
      </View>
    </>
  );
}

const styles = StyleSheet.create((theme) => {
  const metrics = sidebarMetrics(theme.fontSize.base);
  return {
    workspaceRowContent: {
      position: "relative",
    },
    // The status rail lives on the content column's left edge and spans both of the row's lines,
    // so a grouped child reads as one rail rather than a dot that stops under the title. Its x sits
    // inside the leading slot the title row reserves, so it lands on the same rail the leading glyph
    // above/below it uses.
    workspaceEdgeRail: {
      position: "absolute",
      left: 0,
      top: 4,
      bottom: 4,
      width: 3,
      borderRadius: 2,
      backgroundColor: theme.colors.border,
    },
    railNeedsInput: { backgroundColor: theme.colors.statusDotWarning },
    railFailed: { backgroundColor: theme.colors.statusDotDanger },
    railRunning: { backgroundColor: theme.colors.statusDotRunning },
    railAttention: { backgroundColor: theme.colors.statusDotSuccess },
    railDone: { backgroundColor: theme.colors.border },
    workspaceRowMain: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      width: "100%",
    },
    leadingVisualWrapper: {
      flexShrink: 0,
    },
    creatingDimmed: {
      opacity: 0.92,
    },
    archivingDimmed: {
      opacity: 0.55,
    },
    archivingSpinnerSlot: {
      width: 18,
      height: metrics.titleLine,
      alignItems: "center",
      justifyContent: "center",
    },
    workspaceContentColumn: {
      flex: 1,
      minWidth: 0,
      // Anchors the edge rail to the row's leading edge, spanning the title and meta lines.
      position: "relative",
    },
    workspaceTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      // The project icon lives inside the title row now (not in a taller outer slot), so the
      // row's layout is icon + title + trailing — spread the trailing group with marginLeft
      // auto on the right side, not justify-content on the row, so the icon can sit flush left.
      // Spacing lives on the title slot and reserved trailing slot instead of row gap so an
      // empty trailing slot does not consume 8px from the title when metadata is hidden.
    },
    // The waiting count, heartbeat count, and the slot for the time or diff, pushed right.
    workspaceTitleTrailing: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1.5],
      flexShrink: 0,
      marginLeft: "auto",
    },
    // A row badge on the title line: centred on the line, so it never changes the row's height.
    titleLineBadge: {
      height: metrics.titleLine,
      justifyContent: "center",
    },
    shortcutBadgeOverlay: {
      position: "absolute",
      top: 1,
      right: 0,
    },
    // The meta line hangs under the title text, not under the row's leading slot — its first item
    // reads as a continuation of the title, so it indents by the leading slot's width plus the
    // title row's gap. Two slots exist (project icon vs status bar) with different widths.
    metaIndentProject: {
      paddingLeft: twoLineIconGeometry(theme).size + theme.spacing[2],
    },
    metaIndentStatus: {
      // densityIconBox("md") = { xs: 20, md: 16 }; keep touch sizing wider than pointer.
      paddingLeft: bySizing({
        touch: 20 + theme.spacing[2],
        pointer: theme.iconSize.md + theme.spacing[2],
      }),
    },
    workspaceStatusDot: {
      position: "relative",
      width: densityIconBox("md"),
      height: Math.round(theme.fontSize.content * 1.6),
      borderRadius: theme.borderRadius.full,
      flexShrink: 0,
      alignItems: "center",
      justifyContent: "center",
      // Clear the 3px edge rail (plus a breath) painted at the column's left edge, so the
      // centered glyph doesn't sit on top of it.
      paddingLeft: 5,
    },
    workspaceSelectionSlot: {
      position: "relative",
      width: densityIconBox("md"),
      height: Math.round(theme.fontSize.content * 1.6),
      flexShrink: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    selectionCheckbox: {
      width: bySizing({ touch: 18, pointer: 15 }),
      height: bySizing({ touch: 18, pointer: 15 }),
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1.5,
      borderColor: theme.colors.borderAccent,
      alignItems: "center",
      justifyContent: "center",
    },
    selectionCheckboxChecked: {
      width: bySizing({ touch: 18, pointer: 15 }),
      height: bySizing({ touch: 18, pointer: 15 }),
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1.5,
      borderColor: theme.colors.accent,
      backgroundColor: theme.colors.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    standaloneStatusDot: {
      width: STATUS_INDICATOR_FILLED_DOT_SIZE,
      height: STATUS_INDICATOR_FILLED_DOT_SIZE,
      borderRadius: theme.borderRadius.full,
      backgroundColor: getStatusDotColor({ theme, bucket: "attention" }) ?? undefined,
    },
    workspaceTitleSlot: {
      flex: 1,
      minWidth: 0,
      marginLeft: theme.spacing[2],
    },
    workspaceTitleEditorSlot: {
      height: metrics.titleLine,
      flex: 1,
      minWidth: 0,
      marginLeft: theme.spacing[2],
    },
  };
});
