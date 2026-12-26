import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { DraggableList, DraggableListHandle } from "@/components/draggable-list";
import { useClawMuseDeviceLabel } from "@/clawmuse/device-label";
import { useOrderedHosts, type HostOrderDrop } from "@/hosts/host-order";
import { Check, GripVertical, Plus, Server, Settings } from "@/components/icons/app-icons";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { HostStatusDot } from "@/components/host-status-dot";
import {
  Combobox,
  ComboboxTrailingAction,
  SearchInput,
  useComboboxOptionRowAccessibilityProps,
  type ComboboxProps,
} from "@/components/ui/combobox";
import {
  iconButtonChromeGlyphSize,
  iconButtonChromeHang,
  mutedIconColorMapping,
} from "@/components/ui/icon-button-chrome";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { defaultHostAppearance, resolveHostIcon, type HostAppearance } from "@/hosts/appearance";
import { HostConnectionLine, HostIconGlyph, HostLatencyLabel } from "@/hosts/host-icon";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatus,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  ADD_HOST_OPTION_ID,
  ALL_HOSTS_OPTION_ID,
  ENABLE_BUILT_IN_DAEMON_OPTION_ID,
  getHostPickerLabel,
} from "./host-picker-constants";

export {
  ADD_HOST_OPTION_ID,
  ALL_HOSTS_OPTION_ID,
  ENABLE_BUILT_IN_DAEMON_OPTION_ID,
  getHostPickerLabel,
};

const SEARCHABLE_THRESHOLD = 10;
const HOST_DRAG_ID = "host-picker-drag-handle-";
const hostKey = (host: HostPickerHost) => host.serverId;
const DEFAULT_DESKTOP_MIN_WIDTH = 328;
const LEADING_RAIL_SIZE = 16;
const HOST_ROW_ICON_SIZE = 14;
type RenderHostOption = NonNullable<ComboboxProps["renderOption"]>;

const ThemedCheck = withUnistyles(Check);
const ThemedPlus = withUnistyles(Plus);
const ThemedServer = withUnistyles(Server);
const ThemedSettings = withUnistyles(Settings);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
// The cog hangs by how far its frame reaches past the glyph, so the glyph ends on the rows'
// trailing rail and the frame does not grow the row.
const MANAGE_HOSTS_HANG = iconButtonChromeHang("large");

export interface HostPickerHost {
  serverId: string;
  label: string;
}

export interface HostPickerOptionProps {
  serverId: string;
  label: string;
  appearance: HostAppearance;
  actions?: ReactNode;
  onOpenSettings?: (serverId: string) => void;
  selected?: boolean;
  active: boolean;
  onPress: () => void;
  testID?: string;
}

export function HostPickerOption({
  serverId,
  label,
  appearance,
  actions,
  onOpenSettings,
  selected,
  active,
  onPress,
  testID,
}: HostPickerOptionProps): ReactElement {
  const status = useHostRuntimeConnectionStatus(serverId);
  const detectedMachineKind = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.machineKind ?? null,
  );
  const resolvedIcon = resolveHostIcon({ appearance, detectedMachineKind });
  const [hovered, setHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setHovered(true), []);
  const handlePointerLeave = useCallback(() => setHovered(false), []);
  const isOffline = status === "offline" || status === "error";
  const rowAccessibility = useComboboxOptionRowAccessibilityProps(selected);

  return (
    <View
      style={styles.hostRowEnvelope}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <PressHighlight
        {...rowAccessibility}
        testID={testID}
        onPress={onPress}
        highlightStyle={styles.rowHighlighted}
        style={[styles.hostRow, (hovered || active) && styles.rowHighlighted]}
        accessibilityRole={rowAccessibility ? undefined : "button"}
        accessibilityLabel={label}
      >
        <View style={styles.leadingRailSlot}>
          <HostStatusDot serverId={serverId} />
        </View>
        <View style={styles.hostBody}>
          <View style={styles.hostHeaderRow}>
            <HostIconGlyph
              icon={resolvedIcon}
              color={appearance.color}
              size={HOST_ROW_ICON_SIZE}
              style={styles.hostGlyph}
            />
            <Text style={[styles.hostName, isOffline && styles.hostNameMuted]} numberOfLines={1}>
              {label}
            </Text>
          </View>
          <HostConnectionLine serverId={serverId} />
        </View>
        <View style={styles.hostTrailing}>
          <HostLatencyLabel serverId={serverId} />
          {selected ? <ThemedCheck size={ICON_SIZE.sm} uniProps={mutedIconMapping} /> : null}
        </View>
      </PressHighlight>
      {actions}
      {onOpenSettings ? (
        <HostSettingsButton serverId={serverId} label={label} onOpen={onOpenSettings} />
      ) : null}
    </View>
  );
}

function HostSettingsButton({
  serverId,
  label,
  onOpen,
}: {
  serverId: string;
  label: string;
  onOpen: (serverId: string) => void;
}) {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onOpen(serverId), [onOpen, serverId]);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={t("settings.title") + " " + label}
      onPress={handlePress}
      style={styles.rowAction}
      testID={"host-picker-settings-" + serverId}
    >
      <Settings size={ICON_SIZE.sm} />
    </PressHighlight>
  );
}

function DraggableHostOption({
  onSelect,
  onOpenSettings,
  isFiltered,
  ...option
}: Omit<HostPickerOptionProps, "onPress" | "actions" | "active"> & {
  onSelect: (serverId: string) => void;
  onOpenSettings?: (serverId: string) => void;
  isFiltered: boolean;
}) {
  const { t } = useTranslation();
  const { serverId, label } = option;
  const onPress = useCallback(() => onSelect(serverId), [onSelect, serverId]);
  const actions = useMemo(
    () => (
      <View style={styles.rowActions}>
        {onOpenSettings ? (
          <HostSettingsButton serverId={serverId} label={label} onOpen={onOpenSettings} />
        ) : null}
        {!isFiltered ? (
          <DraggableListHandle
            accessibilityLabel={t("sidebar.display.hostFilter.reorderHost", { name: label })}
            testID={HOST_DRAG_ID + serverId}
            style={styles.rowAction}
          >
            <GripVertical size={ICON_SIZE.sm} />
          </DraggableListHandle>
        ) : null}
      </View>
    ),
    [isFiltered, label, onOpenSettings, serverId, t],
  );
  return <HostPickerOption {...option} active={false} onPress={onPress} actions={actions} />;
}

function AllHostsOption({
  active,
  selected,
  onPress,
  testID,
}: {
  active: boolean;
  selected?: boolean;
  onPress: () => void;
  testID?: string;
}): ReactElement {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setHovered(true), []);
  const handlePointerLeave = useCallback(() => setHovered(false), []);
  const label = t("sidebar.display.hostFilter.all");
  const rowAccessibility = useComboboxOptionRowAccessibilityProps(selected);

  return (
    <View
      style={styles.rowEnvelope}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <PressHighlight
        {...rowAccessibility}
        testID={testID}
        onPress={onPress}
        highlightStyle={styles.rowHighlighted}
        style={[styles.actionRow, (hovered || active) && styles.rowHighlighted]}
        accessibilityRole={rowAccessibility ? undefined : "button"}
        accessibilityLabel={label}
      >
        <View style={styles.leadingRailSlot}>
          <ThemedServer size={LEADING_RAIL_SIZE} uniProps={mutedIconMapping} />
        </View>
        <Text style={styles.actionLabel} numberOfLines={1}>
          {label}
        </Text>
        {selected ? <ThemedCheck size={ICON_SIZE.sm} uniProps={mutedIconMapping} /> : null}
      </PressHighlight>
    </View>
  );
}

function ManageHostsButton({ onPress }: { onPress: () => void }): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();

  return (
    <ComboboxTrailingAction style={styles.manageHostsSlot}>
      <ToolbarButton
        testID="host-picker-manage-hosts"
        label={t("settings.manageHosts")}
        onPress={onPress}
        size="large"
        compact={isCompact}
        tooltipSide="top"
        style={styles.manageHostsButton}
      >
        <ThemedSettings
          size={iconButtonChromeGlyphSize("large", isCompact)}
          uniProps={mutedIconColorMapping}
        />
      </ToolbarButton>
    </ComboboxTrailingAction>
  );
}

function ActionOptionRow({
  kind,
  active,
  showDivider,
  onPress,
  testID,
  trailingAction,
}: {
  kind: "add" | "enableBuiltInDaemon";
  active: boolean;
  showDivider: boolean;
  onPress: () => void;
  testID?: string;
  /** A second button at the end of the row, outside the row's own pressable and hover. */
  trailingAction?: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setHovered(true), []);
  const handlePointerLeave = useCallback(() => setHovered(false), []);
  const label = kind === "add" ? t("settings.addHost") : t("settings.enableBuiltInDaemon");
  const rowAccessibility = useComboboxOptionRowAccessibilityProps(false);

  return (
    <View>
      {showDivider ? <View style={styles.actionSectionDivider} /> : null}
      <View style={styles.actionLine}>
        <View
          style={styles.actionLineMain}
          onPointerEnter={handlePointerEnter}
          onPointerLeave={handlePointerLeave}
        >
          <PressHighlight
            {...rowAccessibility}
            testID={testID}
            onPress={onPress}
            highlightStyle={styles.rowHighlighted}
            style={[styles.actionRow, (hovered || active) && styles.rowHighlighted]}
            accessibilityRole={rowAccessibility ? undefined : "button"}
            accessibilityLabel={label}
          >
            <View style={styles.leadingRailSlot}>
              {kind === "add" ? (
                <ThemedPlus size={LEADING_RAIL_SIZE} uniProps={mutedIconMapping} />
              ) : (
                <ThemedServer size={LEADING_RAIL_SIZE} uniProps={mutedIconMapping} />
              )}
            </View>
            <Text style={styles.actionLabel} numberOfLines={1}>
              {label}
            </Text>
          </PressHighlight>
        </View>
        {trailingAction}
      </View>
    </View>
  );
}

export interface HostPickerProps {
  hosts: readonly HostPickerHost[];
  value: string;
  onSelect: (id: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<View | null>;
  restoreFocusRef?: ComboboxProps["restoreFocusRef"];
  includeAllHost?: boolean;
  includeAddHost?: boolean;
  onAddHost?: () => void;
  /** Adds a cog to the Add host row that closes the picker and calls this. */
  onManageHosts?: () => void;
  includeEnableBuiltInDaemon?: boolean;
  onEnableBuiltInDaemon?: () => void;
  showActiveConnection?: boolean;
  searchable?: boolean;
  title?: string;
  desktopPlacement?: ComboboxProps["desktopPlacement"];
  desktopMinWidth?: number;
  addHostTestID?: string;
  hostOptionTestID?: (serverId: string) => string;
  onOpenHostSettings?: (serverId: string) => void;
  reorderable?: boolean;
  onReorder?: (drop: HostOrderDrop) => void;
  children: ReactNode;
}

export function HostPicker({
  hosts,
  value,
  onSelect,
  open,
  onOpenChange,
  anchorRef,
  restoreFocusRef,
  includeAllHost,
  includeAddHost,
  onAddHost,
  onManageHosts,
  includeEnableBuiltInDaemon,
  onEnableBuiltInDaemon,
  searchable,
  title,
  desktopPlacement = "bottom-start",
  desktopMinWidth = DEFAULT_DESKTOP_MIN_WIDTH,
  addHostTestID,
  hostOptionTestID,
  onOpenHostSettings,
  reorderable,
  onReorder,
  children,
}: HostPickerProps): ReactElement {
  const { t } = useTranslation();
  const allHostProfiles = useHosts();
  const orderedHosts = useOrderedHosts(hosts);
  const deviceLabel = useClawMuseDeviceLabel();

  const appearanceByServerId = useMemo(() => {
    const map = new Map<string, HostAppearance>();
    for (const profile of allHostProfiles) {
      map.set(profile.serverId, profile.appearance);
    }
    return map;
  }, [allHostProfiles]);

  useEffect(() => {
    if (!open) return;
    getHostRuntimeStore().refreshActiveLatencies(orderedHosts.map((host) => host.serverId));
  }, [open, orderedHosts]);

  const options = useMemo(() => {
    const hostOptions = orderedHosts.map((host) => ({
      id: host.serverId,
      label: deviceLabel(host.serverId, host.label),
    }));
    if (includeAllHost) {
      hostOptions.unshift({ id: ALL_HOSTS_OPTION_ID, label: t("sidebar.display.hostFilter.all") });
    }
    if (includeAddHost) {
      hostOptions.push({ id: ADD_HOST_OPTION_ID, label: t("settings.addHost") });
    }
    if (includeEnableBuiltInDaemon) {
      hostOptions.push({
        id: ENABLE_BUILT_IN_DAEMON_OPTION_ID,
        label: t("settings.enableBuiltInDaemon"),
      });
    }
    return hostOptions;
  }, [orderedHosts, includeAllHost, includeAddHost, includeEnableBuiltInDaemon, deviceLabel, t]);

  let firstActionOptionId: string | null = null;
  if (includeAddHost) {
    firstActionOptionId = ADD_HOST_OPTION_ID;
  } else if (includeEnableBuiltInDaemon) {
    firstActionOptionId = ENABLE_BUILT_IN_DAEMON_OPTION_ID;
  }

  const isSearchable = searchable === true && orderedHosts.length > SEARCHABLE_THRESHOLD;
  const resolvedTitle = title ?? t("sidebar.actions.hosts");

  const handleSelect = useCallback(
    (id: string) => {
      if (id === ADD_HOST_OPTION_ID) {
        onOpenChange(false);
        onAddHost?.();
        return;
      }
      if (id === ENABLE_BUILT_IN_DAEMON_OPTION_ID) {
        onOpenChange(false);
        onEnableBuiltInDaemon?.();
        return;
      }
      onSelect(id);
      onOpenChange(false);
    },
    [onAddHost, onEnableBuiltInDaemon, onOpenChange, onSelect],
  );

  const openHostSettings = useCallback(
    (serverId: string) => {
      onOpenChange(false);
      onOpenHostSettings?.(serverId);
    },
    [onOpenChange, onOpenHostSettings],
  );

  const handleManageHosts = useCallback(() => {
    onOpenChange(false);
    onManageHosts?.();
  }, [onManageHosts, onOpenChange]);

  const manageHostsAction = useMemo(
    () => (onManageHosts ? <ManageHostsButton onPress={handleManageHosts} /> : null),
    [handleManageHosts, onManageHosts],
  );

  const renderOption = useCallback<RenderHostOption>(
    ({ option, selected, active, onPress }) => {
      if (option.id === ALL_HOSTS_OPTION_ID) {
        return (
          <AllHostsOption
            active={active}
            selected={selected}
            onPress={onPress}
            testID={hostOptionTestID?.(option.id)}
          />
        );
      }
      if (option.id === ADD_HOST_OPTION_ID) {
        return (
          <ActionOptionRow
            kind="add"
            active={active}
            showDivider={firstActionOptionId === ADD_HOST_OPTION_ID && orderedHosts.length > 0}
            onPress={onPress}
            testID={addHostTestID}
            trailingAction={manageHostsAction}
          />
        );
      }
      if (option.id === ENABLE_BUILT_IN_DAEMON_OPTION_ID) {
        return (
          <ActionOptionRow
            kind="enableBuiltInDaemon"
            active={active}
            showDivider={
              firstActionOptionId === ENABLE_BUILT_IN_DAEMON_OPTION_ID && orderedHosts.length > 0
            }
            onPress={onPress}
          />
        );
      }
      const appearance = appearanceByServerId.get(option.id) ?? defaultHostAppearance();
      return (
        <HostPickerOption
          serverId={option.id}
          label={option.label}
          appearance={appearance}
          onOpenSettings={onOpenHostSettings ? openHostSettings : undefined}
          selected={selected}
          active={active}
          onPress={onPress}
          testID={hostOptionTestID?.(option.id)}
        />
      );
    },
    [
      addHostTestID,
      appearanceByServerId,
      firstActionOptionId,
      hostOptionTestID,
      manageHostsAction,
      orderedHosts.length,
      onOpenHostSettings,
      openHostSettings,
    ],
  );

  const [search, setSearch] = useState("");
  useEffect(() => {
    if (!open) setSearch("");
  }, [open]);
  const canReorder = Boolean(reorderable && onReorder && orderedHosts.length > 1);
  const normalSearch = search.trim().toLowerCase();
  const matches = useCallback(
    (label: string) => label.toLowerCase().includes(normalSearch),
    [normalSearch],
  );
  const displayHosts = useMemo(
    () => orderedHosts.filter((host) => matches(deviceLabel(host.serverId, host.label))),
    [deviceLabel, matches, orderedHosts],
  );

  const reorderSearch = useMemo(
    () =>
      canReorder && isSearchable ? (
        <SearchInput placeholder={t("sidebar.host.searchPlaceholder")} onChangeText={setSearch} />
      ) : undefined,
    [canReorder, isSearchable, t],
  );
  const renderSystemRow = useCallback(
    (option: (typeof options)[number]) =>
      renderOption({
        option,
        active: false,
        selected: option.id === value,
        onPress: () => handleSelect(option.id),
      }),
    [handleSelect, renderOption, value],
  );
  const listHeader = useMemo(
    () => (includeAllHost && matches(options[0].label) ? renderSystemRow(options[0]) : null),
    [includeAllHost, matches, options, renderSystemRow],
  );
  const listFooter = useMemo(
    () => (
      <View>
        {options
          .filter(
            (option) =>
              option.id === ADD_HOST_OPTION_ID || option.id === ENABLE_BUILT_IN_DAEMON_OPTION_ID,
          )
          .map((option) => (
            <View key={option.id}>{renderSystemRow(option)}</View>
          ))}
      </View>
    ),
    [options, renderSystemRow],
  );

  const renderDraggableHost = useCallback(
    ({ item }: { item: HostPickerHost }) => (
      <DraggableHostOption
        serverId={item.serverId}
        label={deviceLabel(item.serverId, item.label)}
        appearance={appearanceByServerId.get(item.serverId) ?? defaultHostAppearance()}
        selected={item.serverId === value}
        testID={hostOptionTestID?.(item.serverId)}
        isFiltered={Boolean(normalSearch)}
        onSelect={handleSelect}
        onOpenSettings={onOpenHostSettings ? openHostSettings : undefined}
      />
    ),
    [
      appearanceByServerId,
      deviceLabel,
      handleSelect,
      hostOptionTestID,
      normalSearch,
      onOpenHostSettings,
      openHostSettings,
      value,
    ],
  );

  const handleDragEnd = useCallback(
    (updated: HostPickerHost[], moved: string) => {
      if (!normalSearch) onReorder?.({ moved, after: updated.map(hostKey) });
    },
    [normalSearch, onReorder],
  );

  return (
    <>
      {children}
      <Combobox
        options={options}
        value={value}
        onSelect={handleSelect}
        renderOption={renderOption}
        searchable={!canReorder && isSearchable}
        searchPlaceholder={t("sidebar.host.searchPlaceholder")}
        title={resolvedTitle}
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={anchorRef}
        restoreFocusRef={restoreFocusRef}
        desktopPlacement={desktopPlacement}
        desktopMinWidth={desktopMinWidth}
        stickyHeader={reorderSearch}
      >
        {canReorder ? (
          <DraggableList
            data={displayHosts}
            keyExtractor={hostKey}
            renderItem={renderDraggableHost}
            onDragEnd={handleDragEnd}
            ListHeaderComponent={listHeader}
            ListFooterComponent={listFooter}
            useDragHandle
            testID="host-picker-reorder-list"
          />
        ) : null}
      </Combobox>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  rowActions: {
    flexDirection: "row",
    gap: theme.spacing[1],
  },
  rowAction: {
    padding: theme.spacing[2],
  },
  hostRowEnvelope: { flexDirection: "row", alignItems: "center" },
  rowEnvelope: {
    position: "relative",
  },
  // Shared leading rail: the status dot on host rows and the '+' / All hosts glyph share one
  // centered 16px column aligned to the first line's 18px line-height.
  leadingRailSlot: {
    width: LEADING_RAIL_SIZE,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  hostRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    marginHorizontal: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  rowHighlighted: {
    backgroundColor: theme.colors.surfaceSelected,
  },
  hostBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  hostHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  hostGlyph: {
    flexShrink: 0,
  },
  hostName: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    lineHeight: 18,
    color: theme.colors.foreground,
  },
  hostNameMuted: {
    color: theme.colors.foregroundMuted,
  },
  hostTrailing: {
    flexDirection: "row",
    alignItems: "center",
    height: 18,
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  actionSectionDivider: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
    marginVertical: theme.spacing[1],
  },
  actionLine: {
    flexDirection: "row",
    alignItems: "center",
  },
  actionLineMain: {
    flex: 1,
    minWidth: 0,
  },
  // The row margin plus the row padding: where the latency labels above end.
  manageHostsSlot: {
    paddingLeft: theme.spacing[1],
    paddingRight: theme.spacing[1] + theme.spacing[2],
  },
  manageHostsButton: {
    margin: MANAGE_HOSTS_HANG,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginHorizontal: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  actionLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    lineHeight: 18,
    color: theme.colors.foreground,
  },
}));
