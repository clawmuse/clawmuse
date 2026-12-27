import {
  useComposerEditingSession,
  useComposerFullscreen,
  type ComposerEditingSession,
} from "./editing-session";
import type { ComposerTextSource } from "./text-source";
import { usePromptPrediction } from "./prompt-prediction/use-prompt-prediction";
import { PromptSuggestion } from "./prompt-prediction/suggestion";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { FailedOutboxTrack } from "@/composer/outbox/failed-track";
import type { OutboxEntry } from "@/composer/outbox/model";
import { hasPromptCommandCandidate, type PromptSelection } from "@/rich-text";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { PromptReplaceOptions } from "@/rich-text";
import { buildComposerTargetKey } from "@/composer/target-key";
import { useCommittedKeyGuard } from "@/hooks/use-committed-key-guard";
import { parseWorkspaceRef } from "@/workspace/ref";
import {
  beginStagedProviderSwitch,
  clearStagedProviderSwitch,
  endStagedProviderSwitch,
  captureStagedProviderSwitch,
  isStagedProviderSwitchInFlight,
  settleCommittedProviderSwitch,
  settleStagedProviderSwitch,
  useFailedStartupSettings,
  useIsStagedProviderSwitchInFlight,
  useStagedProviderSwitch,
  useStagedProviderSwitchStore,
} from "@/composer/provider-switch";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import {
  View,
  Text,
  Image,
  StyleSheet as RNStyleSheet,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import type { TFunction } from "i18next";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  useSyncExternalStore,
  useImperativeHandle,
  memo,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CHAT_COLUMN_RAIL_DATASET } from "@/chat-rail";
import { COMPACT_CONTENT_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import {
  controlSizingForLayout,
  TOOLBAR_CONTROL_GAP,
  TOOLBAR_DISC_GLYPH_SIZES,
  TOOLBAR_DISC_SIZE,
  TOOLBAR_RINGS,
  toolbarGlyphsFor,
  toolbarGlyphTone,
  type ToolbarGlyph,
  toolbarSlot,
} from "@/components/ui/control-geometry";
import {
  selectPresentedMobilePanel,
  usePanelStore,
  type MobilePanelView,
} from "@/stores/panel-store";
import { hasSoftwareKeyboard } from "@/keyboard";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useShallow } from "zustand/shallow";
import {
  ArrowRightLeft,
  Square,
  AudioLines,
  Image as ImageIcon,
  ClipboardPaste,
  Paperclip,
} from "@/components/icons/app-icons";
import * as Clipboard from "expo-clipboard";
import { FOOTER_HEIGHT } from "@/constants/layout";
import {
  AgentControls,
  DraftAgentControls,
  type DraftAgentControlsProps,
} from "@/composer/agent-controls";
import { ComposerArchiveButton } from "@/composer/archive-button";
import {
  COMPOSER_ACTION_ICON_SIZE,
  COMPOSER_COMPACT_ACTION_ICON_SIZE,
  COMPOSER_ACTION_HIT_SLOP,
  COMPOSER_PRIMARY_HIT_SLOP,
  COMPOSER_MENU_ICON_SIZE,
} from "@/composer/control-geometry";
import { ContextWindowMeter } from "@/components/context-window-meter";
import { AgentUsageStrip } from "@/usage";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import { useRecentPhoto } from "@/hooks/use-recent-photo";
import {
  selectAgentSentMessages,
  selectAgentTurnPresentation,
  useSessionStore,
} from "@/stores/session-store";
import { useFilePicker } from "@/hooks/use-file-picker";
import { useFileDrop } from "@/components/file-drop/use-file-drop";
import type { DroppedItem } from "@/components/file-drop/types";
import {
  MessageInput,
  type AttachmentMenuItem,
  type ComposerKeyPressEvent,
  type MessageInputRef,
} from "./input/input";
import type { ImageAttachment, MessagePayload, TextReplacement } from "./types";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { DraftCommandTarget } from "@/agent-commands";
import { normalizePickedImageAssets } from "@/hooks/image-attachment-picker";
import { focusWithRetries } from "@/utils/web-focus";
import {
  cancelComposerAgent,
  dispatchComposerAgentMessage,
  enqueueComposerAgentMessage,
  openComposerAttachment,
  persistPickedImages,
  pickAndPersistImages,
  removeComposerAttachmentAtIndex,
  toggleForgeAttachmentFromPicker,
  uploadFileAttachments,
  type AttachmentPersister,
} from "@/composer/actions";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useToast } from "@/contexts/toast-context";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/keyboard";
import {
  AutocompleteAnchor,
  AutocompletePopoverOverlay,
} from "@/components/ui/autocomplete-popover";
import type { AutocompleteOption } from "@/components/ui/autocomplete";
import { useAgentAutocomplete, useComposerPromptLanguage } from "@/hooks/use-agent-autocomplete";
import type { PluginClientSlashCommand } from "@/plugins/client-slash-commands";
import { useComposerPluginCommands } from "@/agent-commands";
import {
  executePluginClientSlashCommand,
  resolvePluginClientSlashCommand,
} from "@/plugins/client-slash-commands/model";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
  type ImageUploadProgress,
} from "@/attachments/service";
import { resolveAgentControlsMode } from "@/composer/agent-controls/mode";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { useIsInputLive } from "./input/use-input-live";
import type { MessageInputKeyboardActionKind } from "./input/state";
import { resolveActiveSendBehavior } from "./input/state";
import type { ActionDeclined, ActionInvocation } from "@/actions";
import { submitAgentInput } from "@/composer/submit";
import { ComposerRecall } from "@/composer/recall";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import {
  ComposerKeyboardScopeProvider,
  useComposerKeyboardActions,
  useComposerKeyboardScope,
} from "@/composer/keyboard-scope";
import { usePaneHost } from "@/panels/pane-context";
import { useSettingsCoversWorkspace } from "@/navigation/settings-presentation/covers-workspace";
import { OverlayDismissalScope, useDismissOverlays } from "@/components/ui/overlay-dismissal";
import type { PaneHost } from "@/panels/panel-manifest";
import { useAppSettings } from "@/hooks/use-settings";
import { RenderProfile } from "@/utils/render-profiler";
import { AfterPaintPublication } from "@/composer/after-paint-publication";
import { isWeb, isNative } from "@/constants/platform";
import type { ForgeSearchItem } from "@getpaseo/protocol/messages";
import type { AgentMetric } from "@getpaseo/protocol/agent-types";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
  WorkspaceComposerAttachment,
} from "@/attachments/types";
import { selectedFileFromWebFile, type SelectedFile } from "@/attachments/selected-file";
import { resolveComposerAttachmentSubmitFormat } from "@/composer/attachments/submit";
import { ComposerInputProvider, type ComposerInput } from "@/composer/session";
import type { ComposerFocusOptions } from "@/composer/model";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { insertAtSelection } from "@/composer/insert-text";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { forgeItemKey } from "@/composer/attachments/forge-item-key";
import { ComposerCompactAttachments } from "@/composer/attachments/compact-tray";
import type { RestoredQueuedMessage } from "@/composer/queue/actions";
import { useAgentQueue } from "@/agent-queue";
import { ComposerQueueTrack } from "@/composer/queue/track";
import { ComposerInputCap } from "@/composer/dock";
import { useHostFeature } from "@/runtime/host-features";
import { useWorkspaceAttachmentsForScopes } from "@/attachments/workspace-attachments-store";
import {
  droppedItemsToPickedImages,
  droppedItemsToSelectedFiles,
} from "@/composer/attachments/drop";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import type { ClipboardImageFile } from "@/utils/image-attachments-from-files";
import { ComposerGithubPicker } from "./github-picker";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import { openExternalUrl } from "@/utils/open-external-url";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import { useQueryClient } from "@tanstack/react-query";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { getCachedCheckoutForge, useCheckoutPrStatusQuery } from "@/git/use-pr-status-query";
import { getForgePresentation } from "@/git/forge";
import { ForgeBrandIcon } from "@/git/forge-icon";
import { useComposerForgeAutoAttach } from "./forge-auto-attach";
import { readClipboardImage } from "./clipboard-image";
import { normalizeNativePastedImages, type NativePastedFile } from "./native-pasted-image";
import { usePluginAttachmentPicker } from "@/plugins";
import { useKeyedObject, useKeyedState } from "@/hooks/use-keyed-state";
import { useStableEvent } from "@/hooks/use-stable-event";
import { AfterWorkspaceSwitch } from "@/mobile-panels/switch-cover";
import { resolveClientSlashCommand, type ClientSlashCommand } from "@/client-slash-commands";
import { appendWorkspaceFileAttachment } from "@/attachments/workspace-file";
import {
  resolveWorkspaceFileDrop,
  type WorkspaceFileDragPayload,
} from "@/attachments/workspace-file-drag";

const composerImageAttachmentPersister: AttachmentPersister = {
  persistFromBlob: persistAttachmentFromBlob,
  persistFromDataUrl: persistAttachmentFromDataUrl,
  persistFromFileUri: persistAttachmentFromFileUri,
  deleteAttachments,
};

type AttachmentListUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

const EMPTY_ATTACHMENT_SCOPE_KEYS: readonly string[] = [];
const NO_PLUGIN_CLIENT_SLASH_COMMANDS: PluginClientSlashCommand[] = [];

function resolveIsComposerLocked(
  submitBehavior: "clear" | "preserve-and-lock",
  isSubmitLoading: boolean,
): boolean {
  return submitBehavior === "preserve-and-lock" && isSubmitLoading;
}

function resolveIsVoiceModeForAgent(
  voice: ReturnType<typeof useVoiceOptional>,
  serverId: string,
  agentId: string,
): boolean {
  return voice?.isVoiceModeForAgent(serverId, agentId) ?? false;
}

function resolveIsDesktopWebBreakpoint(isMobile: boolean): boolean {
  return !hasSoftwareKeyboard && !isMobile;
}

function resolveCompactLayout(input: {
  override: boolean | undefined;
  formFactor: boolean;
  viewportWidth: number;
}): boolean {
  if (input.viewportWidth < COMPACT_CONTENT_WIDTH) return true;
  return input.override ?? input.formFactor;
}

function resolveMessagePlaceholder(
  inputMode: ComposerInputMode,
  isDesktopWebBreakpoint: boolean,
  t: TFunction,
  override: string | undefined,
): string {
  // A terminal placeholder names what it launches ("Prompt Codex", "Run a
  // command"), which depends on the selected profile. Only the caller knows
  // that, so it wins when supplied.
  if (override !== undefined) {
    return override;
  }
  if (inputMode === "terminal") {
    return t("composer.placeholders.terminal");
  }
  return isDesktopWebBreakpoint
    ? t("composer.placeholders.desktop")
    : t("composer.placeholders.mobile");
}

function resolveGithubSearchEnabled(
  isGithubPickerOpen: boolean,
  isConnected: boolean,
  cwd: string,
): boolean {
  return isGithubPickerOpen && isConnected && cwd.trim().length > 0;
}

function resolveCheckoutRemoteUrl(
  checkoutStatus: ReturnType<typeof useCheckoutStatusQuery>["status"],
): string | null {
  return checkoutStatus?.remoteUrl ?? null;
}

function buildCancelButtonStyle(pressed: boolean, isConnected: boolean): object[] {
  const pressedStyle = pressed ? styles.discPressed : undefined;
  const disabled = !isConnected ? styles.buttonDisabled : undefined;
  return [styles.cancelButton, pressedStyle, disabled].filter((value): value is object =>
    Boolean(value),
  );
}

function buildRealtimeVoiceButtonStyle(pressed: boolean, voiceButtonDisabled: boolean): object[] {
  const pressedStyle = pressed ? styles.discPressed : undefined;
  const disabledStyle = voiceButtonDisabled ? styles.buttonDisabled : undefined;
  return [styles.realtimeVoiceButton, pressedStyle, disabledStyle].filter(
    (value): value is object => Boolean(value),
  );
}

const EMPTY_METRICS: AgentMetric[] = [];

const EMPTY_AGENT_STATE = {
  provider: null,
  status: null,
  contextWindowMaxTokens: null,
  contextWindowUsedTokens: null,
  totalCostUsd: null,
  sessionMetrics: EMPTY_METRICS,
  model: null,
};

function captureComposerTarget(serverId: string, agentId: string) {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId);
  const staged = session?.serverInfo?.features?.providerSwitching
    ? captureStagedProviderSwitch(serverId, agentId)
    : null;
  return {
    currentProvider: agent?.provider ?? null,
    currentModel: agent?.model ?? null,
    stagedProviderSwitch: staged && staged.snapshot.provider !== agent?.provider ? staged : null,
  };
}

function buildAgentStateSelector(serverId: string, agentId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>) => {
    const agent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
    if (!agent) return EMPTY_AGENT_STATE;
    const usage = agent.lastUsage;
    return {
      provider: agent.provider ?? null,
      status: agent.status ?? null,
      contextWindowMaxTokens: usage?.contextWindowMaxTokens ?? null,
      contextWindowUsedTokens: usage?.contextWindowUsedTokens ?? null,
      totalCostUsd: usage?.totalCostUsd ?? null,
      sessionMetrics: agent.sessionMetrics ?? EMPTY_METRICS,
      model: agent.model ?? null,
    };
  };
}

interface RenderLeftContentArgs {
  agentControls: DraftAgentControlsProps | undefined;
  agentId: string;
  serverId: string;
  focusInput: () => void;
  isCompactLayout: boolean;
  showAgentControls: boolean;
  archiveButton: ReactElement | null;
  showToolbar: boolean;
}

function renderAgentControls(args: RenderLeftContentArgs): ReactElement | null {
  const { agentControls, agentId, serverId, focusInput, isCompactLayout, showToolbar } = args;
  if (!args.showAgentControls) return null;
  if (resolveAgentControlsMode(agentControls) === "draft" && agentControls) {
    return (
      <DraftAgentControls
        {...agentControls}
        onDropdownClose={agentControls.onDropdownClose ?? focusInput}
        draftId={agentId}
        serverId={serverId}
        isCompactLayout={isCompactLayout}
        showToolbar={showToolbar}
      />
    );
  }
  return (
    <AgentControls
      agentId={agentId}
      serverId={serverId}
      onDropdownClose={focusInput}
      isCompactLayout={isCompactLayout}
      showToolbar={showToolbar}
    />
  );
}

function renderLeftContent(args: RenderLeftContentArgs): ReactElement | null {
  const controls = renderAgentControls(args);
  if (!args.archiveButton) return controls;
  return (
    <>
      {controls}
      {args.archiveButton}
    </>
  );
}

const createCursorStore = () => createStore<number>(() => 0);
const createRecall = () => new ComposerRecall();

interface PendingFileAttachment {
  id: number;
  file: SelectedFile;
  /** The composer target that started the upload; only its tray shows it. */
  targetKey: string;
}

interface PendingImageAttachment {
  id: number;
}

interface RenderAttachmentTrayArgs {
  serverId: string;
  selectedAttachments: ComposerAttachment[];
  pendingImages: PendingImageAttachment[];
  pendingFiles: PendingFileAttachment[];
  isComposerLocked: boolean;
  handleOpenAttachment: (attachment: ComposerAttachment) => void;
  handleRemoveAttachment: (index: number) => void;
  labels: {
    openImage: string;
    removeImage: string;
    removeFile: string;
    openGithub: (kind: string, numberLabel: string) => string;
    removeGithub: (kind: string, numberLabel: string) => string;
  };
}

function renderAttachmentTray(args: RenderAttachmentTrayArgs): ReactElement | null {
  const {
    serverId,
    selectedAttachments,
    pendingImages,
    pendingFiles,
    isComposerLocked,
    handleOpenAttachment,
    handleRemoveAttachment,
    labels,
  } = args;
  if (selectedAttachments.length === 0 && pendingImages.length === 0 && pendingFiles.length === 0) {
    return null;
  }
  return (
    <ComposerCompactAttachments
      serverId={serverId}
      attachments={selectedAttachments}
      pendingFiles={[
        ...pendingImages.map(({ id }) => ({ id: -1 - id, fileName: labels.openImage })),
        ...pendingFiles.map(({ id, file }) => ({ id, fileName: file.fileName })),
      ]}
      pendingIcon={pendingFilePillIcon}
      isComposerLocked={isComposerLocked}
      onOpen={handleOpenAttachment}
      onRemove={handleRemoveAttachment}
      labels={labels}
    />
  );
}

function resolveErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

interface AttemptStartRealtimeVoiceArgs {
  voice: ReturnType<typeof useVoiceOptional>;
  isConnected: boolean;
  hasAgent: boolean;
  serverId: string;
  agentId: string;
  toastErrorRef: { current: (message: string) => void };
}

function attemptStartRealtimeVoice(args: AttemptStartRealtimeVoiceArgs): void {
  const { voice, isConnected, hasAgent, serverId, agentId, toastErrorRef } = args;
  if (!voice || !isConnected || !hasAgent) return;
  if (voice.isVoiceSwitching) return;
  if (voice.isVoiceModeForAgent(serverId, agentId)) return;
  void voice.startVoice(serverId, agentId).catch((error) => {
    console.error("[Composer] Failed to start voice mode", error);
    const message = resolveErrorMessage(error);
    if (message && message.trim().length > 0) {
      toastErrorRef.current(message);
    }
  });
}

function focusMessageInputWithPlatformStrategy(messageInputRef: {
  current: MessageInputRef | null;
}): void {
  if (isNative) {
    messageInputRef.current?.focus();
    return;
  }
  focusWithRetries({
    focus: () => messageInputRef.current?.focus(),
    isFocused: () => messageInputRef.current?.isFocused() ?? false,
  });
}

const DECLINED: ActionDeclined = { handled: false };

const COMPOSER_KEYBOARD_ACTIONS = [
  "paseo/agent.interrupt",
  "paseo/message-input.focus",
  "paseo/message-input.dictation-toggle",
  "paseo/message-input.dictation-confirm",
  "paseo/message-input.voice-toggle",
  "paseo/message-input.voice-mute-toggle",
] as const;

interface ComposerKeyboardActionArgs {
  messageInputRef: { current: MessageInputRef | null };
  isAgentRunning: boolean;
  isConnected: boolean;
  handleCancelAgent: () => void;
  focusMessageInputForKeyboardAction: () => void;
}

function runComposerKeyboardAction(
  invocation: ActionInvocation,
  args: ComposerKeyboardActionArgs,
): void | ActionDeclined {
  const {
    messageInputRef,
    isAgentRunning,
    isConnected,
    handleCancelAgent,
    focusMessageInputForKeyboardAction,
  } = args;

  if (invocation.actionId === "paseo/agent.interrupt") {
    if (messageInputRef.current?.runKeyboardAction("dictation-cancel")) return;
    if (!isAgentRunning || !isConnected) return DECLINED;
    handleCancelAgent();
    return;
  }

  if (invocation.actionId === "paseo/message-input.focus") {
    focusMessageInputForKeyboardAction();
    return;
  }

  const passthroughAction = resolveMessageInputPassthroughAction(invocation.actionId);
  if (!passthroughAction) return DECLINED;
  const result = messageInputRef.current?.runKeyboardAction(passthroughAction);
  if (passthroughAction === "dictation-confirm" && result !== true) return DECLINED;
}

/** Runs the composer's keyboard actions; it sits inside the composer's action scope. */
function ComposerKeyboardRegistration(props: ComposerKeyboardActionArgs) {
  useComposerKeyboardActions(COMPOSER_KEYBOARD_ACTIONS, (invocation) =>
    runComposerKeyboardAction(invocation, props),
  );
  return null;
}

function ComposerAutocomplete(props: React.ComponentProps<typeof AutocompletePopoverOverlay>) {
  const { isActiveComposer } = useComposerKeyboardScope();
  return <AutocompletePopoverOverlay {...props} visible={isActiveComposer && props.visible} />;
}

function resolveMessageInputPassthroughAction(
  actionId: string,
): MessageInputKeyboardActionKind | null {
  switch (actionId) {
    case "paseo/message-input.dictation-confirm":
      return "dictation-confirm";
    case "paseo/message-input.dictation-toggle":
      return "dictation-toggle";
    case "paseo/message-input.voice-toggle":
      return "voice-toggle";
    case "paseo/message-input.voice-mute-toggle":
      return "voice-mute-toggle";
    default:
      return null;
  }
}

/** A message for the composer's error slot, with the way to clear it from whoever holds it. */
export interface ComposerError {
  message: string;
  dismiss: () => void;
}

interface ComposerProps {
  agentId: string;
  serverId: string;
  workspaceId?: string | null;
  isPaneFocused: boolean;
  onSubmitMessage?: (payload: MessagePayload) => Promise<void>;
  onClientSlashCommand?: (command: ClientSlashCommand) => Promise<void>;
  /** Archives the workspace that owns this composer. Omitted outside an open workspace. */
  onArchive?: () => void;
  isArchivePending?: boolean;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the composer can submit even with no text or attachments. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  submitIcon?: "arrow" | "return";
  /** Externally controlled loading state. When true, disables the submit button. */
  isSubmitLoading?: boolean;
  /** Disables the submit button without locking the draft, so the text stays editable. */
  isSubmitBlocked?: boolean;
  /** When true, waits for pasted forge links to resolve before enabling submit. */
  waitForForgeAutoAttachOnSubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  /** When true, blurs the input immediately when submitting. */
  blurOnSubmit?: boolean;
  textSource: ComposerTextSource;
  onChangeText: (text: string) => void;
  textReplacement: TextReplacement;
  attachments: UserComposerAttachment[];
  attachmentScopeKeys?: readonly string[];
  onOpenWorkspaceAttachment?: (attachment: WorkspaceComposerAttachment) => void;
  onChangeAttachments: (updater: AttachmentListUpdater) => void;
  onForgeChangeRequestDetected?: () => void;
  onForgeChangeRequestAutoAttach?: (item: ForgeSearchItem) => void;
  cwd: string;
  getDraftRevision: () => number;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** When true, auto-focuses the text input on web. */
  autoFocus?: boolean;
  /** Changing this value requests focus again while autoFocus remains true. */
  autoFocusKey?: string;
  /** Callback to expose a focus function to parent components (desktop only). */
  onFocusInput?: (focus: () => void) => void;
  /** Draft context for listing commands before an agent exists. Omitted for running agents. */
  commandDraft?: DraftCommandTarget;
  /** Called when a message is about to be sent (any path: keyboard, dictation, queued). */
  onMessageSent?: () => void;
  onComposerHeightChange?: (height: number) => void;
  onAttentionInputFocus?: () => void;
  onAttentionPromptSend?: () => void;
  /** Controlled agent controls rendered in input area (draft flows). */
  agentControls?: DraftAgentControlsProps;
  /**
   * Draft flows: there is no agent yet, so voice mode has nothing to attach to.
   * When provided, the voice-mode button still shows and this creates the agent
   * and starts voice on it — talking can start a conversation, not just continue one.
   */
  onStartVoiceWithoutAgent?: () => Promise<void>;
  /** Extra styles merged onto the message input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** Optional panel/container layout breakpoint. Defaults to the screen breakpoint. */
  isCompactLayout?: boolean;
  /**
   * What this composer is for. Terminal drops the chat-agent affordances and
   * uses the terminal font; see `@/composer/input-mode`. Callers set the mode
   * and nothing else — never branch on it at the call site.
   */
  inputMode?: ComposerInputMode;
  /** Renders the current text as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** Overrides the mode's default placeholder, for text only the caller can build. */
  placeholder?: string;
  /**
   * The host that also lays out the dock and chrome shares this session so its
   * fullscreen state and the composer's agree. Defaults to the tab's session for
   * `inputMode`.
   */
  editingSession?: ComposerEditingSession;
  /** Caller-owned submission error rendered in the composer's shared error slot. */
  error?: ComposerError | null;
  /** Caller-owned image upload progress rendered above the input while images upload. */
  imageUploadProgress?: ImageUploadProgress | null;
}

const StableMessageInput = memo(MessageInput);

interface ComposerAutocompleteHandle {
  onKeyPress: (event: ComposerKeyPressEvent) => boolean;
}

function ComposerAutocompleteBindingInner({
  text,
  cursor,
  recall,
  configuration,
  inputRef,
  show,
  ref,
}: {
  text: ComposerTextSource;
  cursor: StoreApi<number>;
  recall: ComposerRecall;
  configuration: Omit<
    Parameters<typeof useAgentAutocomplete>[0],
    "userInput" | "cursorIndex" | "onAutocompleteApplied"
  >;
  inputRef: React.RefObject<MessageInputRef | null>;
  show: boolean;
  ref: React.Ref<ComposerAutocompleteHandle>;
}) {
  const userInput = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  const cursorIndex = useStore(cursor);
  const autocomplete = useAgentAutocomplete({
    ...configuration,
    userInput,
    cursorIndex: Math.min(cursorIndex, userInput.length),
    onAutocompleteApplied: () => inputRef.current?.focus(),
  });
  // A recalled message is sent as is; its leading `/command` must not open the picker.
  const isShown = show && !recall.isShowing(userInput);
  const handleKeyPress = autocomplete.onKeyPress;
  useImperativeHandle(ref, () => ({ onKeyPress: (event) => isShown && handleKeyPress(event) }), [
    isShown,
    handleKeyPress,
  ]);
  const selectOption = autocomplete.onSelectOption;
  const onSelect = useCallback(
    (option: AutocompleteOption) => {
      const input = inputRef.current;
      const snapshot = input?.getInputSnapshot();
      // The clicked suggestion takes focus. Restore it before applying the edit.
      input?.focus();
      selectOption(option, snapshot);
    },
    [selectOption, inputRef],
  );
  return (
    <ComposerAutocomplete
      visible={autocomplete.isVisible && isShown}
      options={autocomplete.options}
      selectedIndex={autocomplete.selectedIndex}
      onSelect={onSelect}
      status={autocomplete.status}
    />
  );
}

function ComposerAutocompleteBinding({
  targetKey,
  needed,
  ...rest
}: React.ComponentProps<typeof ComposerAutocompleteBindingInner> & {
  targetKey: string;
  needed: boolean;
}) {
  return (
    <AfterWorkspaceSwitch key={targetKey} needed={needed}>
      <ComposerAutocompleteBindingInner {...rest} />
    </AfterWorkspaceSwitch>
  );
}

function ComposerForgeBindingInner({
  text,
  configuration,
  ref,
  onResolvingChange,
}: {
  text: ComposerTextSource;
  configuration: Omit<Parameters<typeof useComposerForgeAutoAttach>[0], "text" | "remoteUrl">;
  ref: React.Ref<ReturnType<typeof useComposerForgeAutoAttach>>;
  onResolvingChange: (resolving: boolean) => void;
}) {
  const checkoutStatusQuery = useCheckoutStatusQuery({
    serverId: configuration.serverId,
    cwd: configuration.cwd,
  });
  const value = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  const binding = useComposerForgeAutoAttach({
    ...configuration,
    remoteUrl: resolveCheckoutRemoteUrl(checkoutStatusQuery.status),
    text: value,
  });
  useImperativeHandle(ref, () => binding, [binding]);
  const lastReportedRef = useRef(false);
  useEffect(() => {
    if (lastReportedRef.current === binding.isResolving) return;
    lastReportedRef.current = binding.isResolving;
    onResolvingChange(binding.isResolving);
  }, [binding.isResolving, onResolvingChange]);
  return null;
}

function ComposerForgeBinding({
  targetKey,
  needed,
  ...rest
}: React.ComponentProps<typeof ComposerForgeBindingInner> & {
  targetKey: string;
  needed: boolean;
}) {
  return (
    <AfterWorkspaceSwitch key={targetKey} needed={needed}>
      <ComposerForgeBindingInner {...rest} />
    </AfterWorkspaceSwitch>
  );
}

function ComposerGithubPickerHostInner({
  client,
  serverId,
  cwd,
  isConnected,
  supportsForgeSearch,
  searchQuery,
  selectedAttachments,
  hasGithubAttachment,
  open,
  anchorRef,
  onOpenChange,
  onSearchQueryChange,
  onToggleItem,
}: {
  client: ReturnType<typeof useHostRuntimeClient>;
  serverId: string;
  cwd: string;
  isConnected: boolean;
  supportsForgeSearch: boolean;
  searchQuery: string;
  selectedAttachments: ComposerAttachment[];
  hasGithubAttachment: boolean;
  open: boolean;
  anchorRef: React.RefObject<View | null>;
  onOpenChange: (open: boolean) => void;
  onSearchQueryChange: (query: string) => void;
  onToggleItem: (item: ForgeSearchItem) => void;
}) {
  const { t } = useTranslation();
  // Composer stays mounted for each focused agent, so avoid a forge CLI call
  // until the forge-specific picker or attachment presentation is visible.
  const { forge } = useCheckoutPrStatusQuery({
    serverId,
    cwd,
    enabled: isConnected && cwd.trim().length > 0 && (open || hasGithubAttachment),
  });
  const forgePresentation = useMemo(() => getForgePresentation(forge), [forge]);
  const githubSearchQueryTrimmed = searchQuery.trim();
  const githubSearchResultsQuery = useForgeSearchQuery({
    client,
    serverId,
    cwd,
    query: githubSearchQueryTrimmed,
    supportsForgeSearch,
    enabled: resolveGithubSearchEnabled(open, isConnected, cwd),
  });
  const githubSearchItemsRaw = githubSearchResultsQuery.isPlaceholderData
    ? undefined
    : githubSearchResultsQuery.data?.items;
  const githubSearchItems = useMemo(() => githubSearchItemsRaw ?? [], [githubSearchItemsRaw]);
  const githubEmptyText = githubSearchResultsQuery.isFetching
    ? t("composer.github.searching")
    : t("composer.github.noResults");

  return (
    <ComposerGithubPicker
      items={githubSearchItems}
      searchQuery={searchQuery}
      searchPending={
        githubSearchResultsQuery.isPlaceholderData || githubSearchResultsQuery.isFetching
      }
      emptyText={githubEmptyText}
      selectedAttachments={selectedAttachments}
      open={open}
      anchorRef={anchorRef}
      changeRequestContext={forgePresentation.changeRequestContext}
      onOpenChange={onOpenChange}
      onSearchQueryChange={onSearchQueryChange}
      onToggleItem={onToggleItem}
    />
  );
}

function ComposerGithubPickerHost({
  targetKey,
  open,
  hasGithubAttachment,
  ...rest
}: React.ComponentProps<typeof ComposerGithubPickerHostInner> & { targetKey: string }) {
  return (
    <AfterWorkspaceSwitch key={targetKey} needed={open || hasGithubAttachment}>
      <ComposerGithubPickerHostInner
        open={open}
        hasGithubAttachment={hasGithubAttachment}
        {...rest}
      />
    </AfterWorkspaceSwitch>
  );
}

interface ComposerCancelButtonProps {
  discGlyphSize: number;
  cancelButtonStyle: (state: PressableStateCallbackType) => object[];
  handleCancelAgent: () => void;
  isConnected: boolean;
  isCancellingAgent: boolean;
  agentInterruptKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

function ComposerCancelButton({
  discGlyphSize,
  cancelButtonStyle,
  handleCancelAgent,
  isConnected,
  isCancellingAgent,
  agentInterruptKeys,
  t,
}: ComposerCancelButtonProps) {
  const accessibilityLabel = isCancellingAgent
    ? t("composer.cancel.cancelingAgent")
    : t("composer.cancel.stopAgent");
  const icon = isCancellingAgent ? (
    <ThemedAttachmentSpinner size="small" uniProps={cancelIconMapping} />
  ) : (
    <ThemedSquare size={discGlyphSize} uniProps={cancelIconMapping} />
  );
  const shortcutNode = agentInterruptKeys ? <Shortcut chord={agentInterruptKeys} /> : null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleCancelAgent}
        disabled={!isConnected}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        style={cancelButtonStyle}
        hitSlop={COMPOSER_PRIMARY_HIT_SLOP}
      >
        <View style={styles.cancelButtonDisc}>{icon}</View>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.cancel.interrupt")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

interface ComposerVoiceModeButtonProps {
  glyph: ToolbarGlyph;
  handleToggleRealtimeVoice: () => void;
  isConnected: boolean;
  isVoiceSwitching: boolean;
  realtimeVoiceButtonStyle: (
    state: PressableStateCallbackType & { hovered?: boolean },
  ) => (object | undefined)[];
  voiceToggleKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

/** Whether voice mode can take the trailing disc; MessageInput decides when it does. */
function offersVoiceMode(input: {
  isVoiceModeForAgent: boolean;
  /** An agent exists, or the host can create one for voice (draft). */
  canStartVoice: boolean;
  isAgentRunning: boolean;
  showVoice: boolean;
}): boolean {
  return (
    input.showVoice && !input.isVoiceModeForAgent && input.canStartVoice && !input.isAgentRunning
  );
}

function ComposerVoiceModeButton({
  glyph,
  handleToggleRealtimeVoice,
  isConnected,
  isVoiceSwitching,
  realtimeVoiceButtonStyle,
  voiceToggleKeys,
  t,
}: ComposerVoiceModeButtonProps) {
  const shortcutNode = voiceToggleKeys ? <Shortcut chord={voiceToggleKeys} /> : null;
  const renderTriggerContent = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => {
      const colorMapping =
        toolbarGlyphTone(glyph, Boolean(hovered)) === "foreground"
          ? iconForegroundMapping
          : iconForegroundMutedMapping;
      return (
        <View style={[styles.voiceModeDisc, hovered && styles.voiceButtonHovered]}>
          {isVoiceSwitching ? (
            <ThemedAttachmentSpinner size="small" uniProps={iconForegroundMapping} />
          ) : (
            <ThemedAudioLines
              size={glyph.size}
              strokeWidth={glyph.strokeWidth}
              uniProps={colorMapping}
            />
          )}
        </View>
      );
    },
    [glyph, isVoiceSwitching],
  );
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleToggleRealtimeVoice}
        disabled={!isConnected || isVoiceSwitching}
        accessibilityLabel={t("composer.voice.enableVoiceMode")}
        accessibilityRole="button"
        style={realtimeVoiceButtonStyle}
        hitSlop={COMPOSER_ACTION_HIT_SLOP}
      >
        {renderTriggerContent}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.voice.voiceMode")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

// A plugin modal can refuse to close; the request then tries the cursor anyway and settles.
const OVERLAY_CLOSE_TIMEOUT_MS = 1_000;

function closedWithin(closed: Promise<void>, timeoutMs: number): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([closed, expired]).finally(() => clearTimeout(timeout));
}

/** Only the agent list can cover a screen outside a workspace: the Explorer lives in the workspace. */
function isMobilePanelCoveringHost(target: MobilePanelView, host: PaneHost | null): boolean {
  if (target === "agent-list") return true;
  if (host === null) return false;
  return target !== (host === "explorer" ? "file-explorer" : "agent");
}

export function Composer({ isPaneFocused, ...props }: ComposerProps) {
  // A compact overlay panel (agent list, explorer) covers the pane without taking its
  // focus. The composer gives up input from the moment the user asks for the panel,
  // not when its motion settles, so the exit action and autocomplete never race it.
  // Pane focus stays put, so the keyboard the panel dismisses is a blur in the
  // user's own pane: closing the panel does not bring focus back.
  const isCompact = useIsCompactFormFactor();
  const paneHost = usePaneHost();
  const mobilePanelTarget = usePanelStore(selectPresentedMobilePanel);
  const coveredByOverlayPanel = isCompact && isMobilePanelCoveringHost(mobilePanelTarget, paneHost);
  // Search from the sidebar uses the center pane as its context.
  const commandCenterPanel = mobilePanelTarget === "agent-list" ? "agent" : mobilePanelTarget;
  const coveredForCommandCenter =
    isCompact && isMobilePanelCoveringHost(commandCenterPanel, paneHost);
  // Desktop Settings covers the workspace, which stays mounted beneath it.
  const coveredBySettings = useSettingsCoversWorkspace();
  const isActiveComposer = isPaneFocused && !coveredByOverlayPanel && !coveredBySettings;
  return (
    <ComposerKeyboardScopeProvider
      isPaneFocused={isPaneFocused}
      isActiveComposer={isActiveComposer}
      isCommandCenterTarget={isPaneFocused && !coveredForCommandCenter}
    >
      <OverlayDismissalScope>
        <RenderProfile id="ComposerContent">
          <ComposerContent {...props} />
        </RenderProfile>
      </OverlayDismissalScope>
    </ComposerKeyboardScopeProvider>
  );
}

type ComposerContentProps = Omit<ComposerProps, "isPaneFocused">;

const ComposerContent = memo(ComposerContentImpl);

// oxlint-disable-next-line complexity
function ComposerContentImpl({
  agentId,
  serverId,
  workspaceId,
  onSubmitMessage,
  onClientSlashCommand,
  onArchive,
  isArchivePending = false,
  hasExternalContent = false,
  allowEmptySubmit = false,
  submitButtonAccessibilityLabel,
  submitButtonTestID,
  submitIcon = "arrow",
  isSubmitLoading = false,
  isSubmitBlocked = false,
  waitForForgeAutoAttachOnSubmit = false,
  submitBehavior = "clear",
  blurOnSubmit = false,
  textSource,
  onChangeText,
  textReplacement,
  attachments,
  attachmentScopeKeys = EMPTY_ATTACHMENT_SCOPE_KEYS,
  onOpenWorkspaceAttachment,
  onChangeAttachments,
  onForgeChangeRequestDetected,
  onForgeChangeRequestAutoAttach,
  cwd,
  getDraftRevision,
  clearDraft,
  autoFocus = false,
  autoFocusKey,
  onFocusInput,
  commandDraft,
  onMessageSent,
  onComposerHeightChange,
  onAttentionInputFocus,
  onAttentionPromptSend,
  agentControls,
  onStartVoiceWithoutAgent,
  inputWrapperStyle,
  isCompactLayout: isCompactLayoutOverride,
  inputMode = "chat",
  editingSession: providedEditingSession,
  error: externalError,
  imageUploadProgress: externalImageUploadProgress,
  readOnly = false,
  submitLabel,
  placeholder,
}: ComposerContentProps) {
  const mode = resolveComposerInputMode(inputMode);
  const { t } = useTranslation();
  // The composer stays mounted while its agent changes, so whatever it holds for one agent is
  // keyed by this, and async work started for an earlier one must not reach the current one.
  const targetKey = buildComposerTargetKey(serverId, agentId);
  const isTargetShown = useCommittedKeyGuard(targetKey);
  const [sendError, setSendError] = useKeyedState<string | null>(targetKey, null);
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const toast = useToast();
  const toastErrorRef = useRef(toast.error);
  toastErrorRef.current = toast.error;
  const lastDockHeightRef = useRef<number | null>(null);
  const voice = useVoiceOptional();
  const voiceToggleKeys = useShortcutKeys("paseo/message-input.voice-toggle");
  const agentInterruptKeys = useShortcutKeys("paseo/agent.interrupt");
  const isDictationReady = useIsDictationReady({
    serverId,
  });

  const { settings: appSettings } = useAppSettings();

  const agentState = useSessionStore(useShallow(buildAgentStateSelector(serverId, agentId)));
  const tokenSpeed = useSessionStore(
    (state) => state.sessions[serverId]?.agents?.get(agentId)?.lastUsage?.tokenSpeed ?? null,
  );

  const supportsProviderSwitching = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSwitching === true,
  );
  const rawStagedSwitch = useStagedProviderSwitch(serverId, agentId);
  const isStagedSwitchInFlight = useIsStagedProviderSwitchInFlight(serverId, agentId);
  const failedStartupSettings = useFailedStartupSettings(serverId, agentId);
  const stagedSwitch =
    supportsProviderSwitching &&
    rawStagedSwitch &&
    agentState.provider &&
    rawStagedSwitch.provider !== agentState.provider
      ? rawStagedSwitch
      : null;
  const { entries: providerSnapshotEntries } = useProvidersSnapshot(serverId, { cwd });
  const stagedProviderLabel = stagedSwitch
    ? resolveProviderLabel(stagedSwitch.provider, providerSnapshotEntries)
    : null;
  const providerLabel = useCallback(
    (provider: string) => resolveProviderLabel(provider, providerSnapshotEntries),
    [providerSnapshotEntries],
  );

  useEffect(() => {
    if (
      rawStagedSwitch &&
      agentState.provider &&
      rawStagedSwitch.provider === agentState.provider &&
      !isStagedProviderSwitchInFlight(serverId, agentId)
    ) {
      clearStagedProviderSwitch(serverId, agentId);
    }
  }, [agentId, agentState.provider, rawStagedSwitch, serverId]);

  const handleCancelStagedSwitch = useCallback(() => {
    clearStagedProviderSwitch(serverId, agentId);
    setSendError(null);
  }, [agentId, serverId, setSendError]);

  const handleRetryFailedStartupSettings = useCallback(() => {
    void getHostRuntimeStore().recoverFailedStartupSettings(serverId, agentId, "retry");
  }, [agentId, serverId]);

  const handleDismissFailedStartupSettings = useCallback(() => {
    void getHostRuntimeStore().recoverFailedStartupSettings(serverId, agentId, "discard");
  }, [agentId, serverId]);

  const dismissSendError = useCallback(() => setSendError(null), [setSendError]);

  const isCompactFormFactor = useIsCompactFormFactor();
  const buttonIconSize = isCompactFormFactor
    ? COMPOSER_COMPACT_ACTION_ICON_SIZE
    : COMPOSER_ACTION_ICON_SIZE;
  const { width: viewportWidth } = useViewportSnapshot();
  const isCompactLayout = resolveCompactLayout({
    override: isCompactLayoutOverride,
    formFactor: isCompactFormFactor,
    viewportWidth,
  });
  const controlSizing = controlSizingForLayout(isCompactFormFactor);
  const toolbarGlyph = toolbarGlyphsFor(controlSizing).icon;
  const discGlyphSize = TOOLBAR_DISC_GLYPH_SIZES[controlSizing];
  const isDesktopWebBreakpoint = resolveIsDesktopWebBreakpoint(isCompactFormFactor);
  const { finePointer: hasFinePointer } = usePointerCapabilities();
  const isDesktopLayout = resolveIsDesktopWebBreakpoint(isCompactLayout);
  const messagePlaceholder = resolveMessagePlaceholder(inputMode, isDesktopLayout, t, placeholder);
  const setUserInput = onChangeText;
  const workspaceAttachments = useWorkspaceAttachmentsForScopes(attachmentScopeKeys);
  const {
    selectedAttachments,
    buildOutgoingAttachments,
    removeAttachment,
    openAttachment,
    beginSubmit,
    completeSubmit,
    resetSuppression,
  } = composerWorkspaceAttachment.useBinding({
    // What is left out of the next message is a choice about this workspace's attachments.
    scopeKey: parseWorkspaceRef({ serverId, workspaceId })?.key ?? serverId,
    normalAttachments: attachments,
    workspaceAttachments,
    onOpenWorkspaceAttachment,
  });
  const setSelectedAttachments = onChangeAttachments;
  const queryClient = useQueryClient();
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const forgeAutoAttachRef = useRef<ReturnType<typeof useComposerForgeAutoAttach>>(null);
  const [isForgeResolving, setIsForgeResolving] = useKeyedState(targetKey, false);
  const forgeConfiguration = useMemo(
    () => ({
      // A mode without attachments sends text as written, so links stay text.
      enabled: mode.showAttachments,
      attachments,
      client,
      isConnected,
      serverId,
      cwd,
      supportsForgeSearch,
      setAttachments: setSelectedAttachments,
      onChangeRequestDetected: onForgeChangeRequestDetected,
      onChangeRequestAdded: onForgeChangeRequestAutoAttach,
    }),
    [
      mode.showAttachments,
      attachments,
      client,
      isConnected,
      serverId,
      cwd,
      supportsForgeSearch,
      setSelectedAttachments,
      onForgeChangeRequestDetected,
      onForgeChangeRequestAutoAttach,
    ],
  );
  const hasLiveDraftText = useSyncExternalStore(
    textSource.subscribe,
    () => textSource.getSnapshot().trim().length > 0,
    () => textSource.getSnapshot().trim().length > 0,
  );
  const [isInputFocused, setIsInputFocused] = useKeyedState(targetKey, false);
  const cursor = useKeyedObject(targetKey, createCursorStore);
  const cursorPublication = useMemo(
    () => new AfterPaintPublication<number>((position) => cursor.setState(position)),
    [cursor],
  );
  useEffect(() => () => cursorPublication.cancel(), [cursorPublication]);
  const autocompleteRef = useRef<ComposerAutocompleteHandle>(null);
  const recall = useKeyedObject(targetKey, createRecall);
  // Sends and uploads outlive a switch, so each is tracked under the target that began it.
  const [processingTargets, setProcessingTargets] = useState<ReadonlySet<string>>(() => new Set());
  const isProcessing = processingTargets.has(targetKey);
  const setIsProcessing = useCallback(
    (processing: boolean) => {
      setProcessingTargets((current) => {
        const next = new Set(current);
        if (processing) next.add(targetKey);
        else next.delete(targetKey);
        return next;
      });
    },
    [targetKey],
  );
  const [dictationBusy, setDictationBusy] = useState(false);
  const [uploads, setUploads] = useState<PendingFileAttachment[]>([]);
  const pendingFiles = useMemo(
    () => uploads.filter((upload) => upload.targetKey === targetKey),
    [targetKey, uploads],
  );
  const nextPendingFileId = useRef(0);
  const isUploadingFile = pendingFiles.length > 0;
  const [pendingImages, setPendingImages] = useState<PendingImageAttachment[]>([]);
  const nextPendingImageId = useRef(0);
  const isPreparingImages = pendingImages.length > 0;
  const [internalImageUploadProgress, setInternalImageUploadProgress] =
    useState<ImageUploadProgress | null>(null);
  const editingSession = useComposerEditingSession(inputMode, providedEditingSession);
  const isFullscreen = useComposerFullscreen(editingSession);
  const trayOccupied = selectedAttachments.length > 0 || isUploadingFile || isPreparingImages;
  useLayoutEffect(() => {
    editingSession.setAttachmentTrayOccupied(trayOccupied);
    return () => editingSession.setAttachmentTrayOccupied(false);
  }, [editingSession, trayOccupied]);
  const [isGithubPickerOpen, setIsGithubPickerOpen] = useKeyedState(targetKey, false);
  const [githubSearchQuery, setGithubSearchQuery] = useKeyedState(targetKey, "");
  const [lightboxMetadata, setLightboxMetadata] = useKeyedState<AttachmentMetadata | null>(
    targetKey,
    null,
  );
  const attachButtonRef = useRef<View | null>(null);
  const messageInputRef = useRef<MessageInputRef>(null);
  const pluginAttachments = usePluginAttachmentPicker({
    serverId,
    targetKey,
    attachments,
    onChangeAttachments: setSelectedAttachments,
    anchorRef: attachButtonRef,
  });
  const installedPluginClientSlashCommands = useComposerPluginCommands({
    serverId,
    workspaceId,
    agentId,
  });
  // One switch for every client-side command, built-in or plugin, on the send and queue paths.
  const handlesClientCommands = mode.runsClientCommands;
  const pluginClientSlashCommands = handlesClientCommands
    ? installedPluginClientSlashCommands
    : NO_PLUGIN_CLIENT_SLASH_COMMANDS;
  const [isStartingVoiceWithoutAgent, setIsStartingVoiceWithoutAgent] = useState(false);
  const isInputLocked = isSubmitLoading || isStartingVoiceWithoutAgent;
  const isComposerLocked = resolveIsComposerLocked(submitBehavior, isInputLocked);
  // Re-renders only when the draft gains or loses a `/` that could be a command.
  const draftHasCommandCandidate = useSyncExternalStore(
    textSource.subscribe,
    () => hasPromptCommandCandidate(textSource.getSnapshot()),
    () => hasPromptCommandCandidate(textSource.getSnapshot()),
  );
  const promptLanguage = useComposerPromptLanguage({
    serverId,
    agentId,
    draft: commandDraft,
    pluginClientSlashCommands,
    // Native shows no pills, so its menu loads the commands it needs on its own.
    listCommands: !isNative && mode.showAutocomplete && draftHasCommandCandidate,
  });
  // Pills are part of the same affordance as the menu: a prompt sent as written shows none.
  const composerPrompt = mode.showAutocomplete ? promptLanguage : undefined;

  // The input shows whichever target is current. Work asked for an earlier one finds no input, so
  // a failed send putting its text back reaches that target's draft alone.
  const boundInput = useCallback(
    () => (isTargetShown() ? messageInputRef.current : null),
    [isTargetShown],
  );
  const replaceUserInput = useCallback(
    (text: string, selection?: PromptSelection, options?: PromptReplaceOptions) => {
      const input = boundInput();
      if (input) {
        input.replaceText(text, selection, options);
        return;
      }
      onChangeText(text);
    },
    [boundInput, onChangeText],
  );

  const insertUserInput = useCallback(
    (text: string) => {
      const input = boundInput();
      if (!input) {
        onChangeText(textSource.getSnapshot() + text);
        return;
      }
      const inserted = insertAtSelection(input.getInputSnapshot(), text);
      input.replaceText(inserted.text, inserted.selection);
    },
    [boundInput, onChangeText, textSource],
  );
  const isInputLive = useIsInputLive(messageInputRef);
  const isPanelActive = useRetainedPanelActive();
  const { isActiveComposer, reportInputFocus } = useComposerKeyboardScope();
  const inputRevealed = isPanelActive && isActiveComposer;
  const isActiveComposerRef = useRef(isActiveComposer);
  isActiveComposerRef.current = isActiveComposer;
  const isInputRevealed = useCallback(
    () => isInputLive() && isActiveComposerRef.current,
    [isInputLive],
  );
  const dismissOverlays = useDismissOverlays();
  const latestFocusRef = useRef<Promise<void> | null>(null);
  const takeInputFocus = useCallback(
    (options?: ComposerFocusOptions) => {
      const isFocused = () => boundInput()?.isFocused() ?? false;
      const place = () => {
        boundInput()?.focus();
        if (options?.selection) boundInput()?.setSelection(options.selection);
      };
      // The sheets, menus and modals this composer opened would otherwise cover the cursor, or take
      // focus back as they close.
      const request: Promise<void> = closedWithin(dismissOverlays(), OVERLAY_CLOSE_TIMEOUT_MS).then(
        () => {
          // A newer request decides where the cursor goes, and this one ends with it.
          const latest = latestFocusRef.current;
          if (latest && latest !== request) return latest;
          if (isNative) {
            place();
            // A native input refuses focus without saying so, such as while dictation holds it.
            if (!isFocused()) throw new Error("The composer input could not take focus.");
            return;
          }
          return new Promise<void>((resolve, reject) => {
            focusWithRetries({
              focus: place,
              isFocused,
              onSuccess: resolve,
              onTimeout: () => reject(new Error("The composer input could not take focus.")),
            });
          });
        },
      );
      latestFocusRef.current = request;
      return request;
    },
    [boundInput, dismissOverlays],
  );
  const isComposerLockedRef = useRef(isComposerLocked);
  isComposerLockedRef.current = isComposerLocked;
  const composerInput = useMemo<ComposerInput>(
    () => ({
      locked: isComposerLocked,
      isLocked: () => isComposerLockedRef.current,
      isLive: isInputLive,
      revealed: inputRevealed,
      isRevealed: isInputRevealed,
      isFocused: () => messageInputRef.current?.isFocused() ?? false,
      focus: takeInputFocus,
      textSource,
      setText: replaceUserInput,
      insertText: insertUserInput,
      attachments,
      changeAttachments: setSelectedAttachments,
    }),
    [
      attachments,
      inputRevealed,
      insertUserInput,
      isComposerLocked,
      isInputLive,
      isInputRevealed,
      replaceUserInput,
      setSelectedAttachments,
      takeInputFocus,
      textSource,
    ],
  );

  const runClientSlashCommand = useCallback(
    (command: ClientSlashCommand): boolean => {
      if (!handlesClientCommands) return false;
      if (command.execution !== "immediate" || !onClientSlashCommand) {
        return false;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      clearDraft("sent");
      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      setSendError(null);
      setIsProcessing(true);
      void onClientSlashCommand(command)
        .catch((error) => {
          console.error("[Composer] Failed to run client slash command:", error);
          setSendError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          setIsProcessing(false);
        });
      return true;
    },
    [
      blurOnSubmit,
      clearDraft,
      handlesClientCommands,
      onClientSlashCommand,
      resetSuppression,
      setSelectedAttachments,
      replaceUserInput,
      setIsProcessing,
      setSendError,
    ],
  );

  const runPluginClientSlashCommand = useCallback(
    (
      resolved: { command: (typeof pluginClientSlashCommands)[number]; args: string },
      hasAttachments: boolean,
    ) => {
      if (hasAttachments) {
        setSendError(
          t("composer.errors.removePluginCommandAttachments", { command: resolved.command.name }),
        );
        return;
      }
      if (blurOnSubmit) messageInputRef.current?.blur();
      clearDraft("sent");
      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      setSendError(null);
      executePluginClientSlashCommand({
        command: resolved.command,
        args: resolved.args,
        onError(error) {
          console.error("[Composer] Failed to run plugin client slash command:", error);
          toastErrorRef.current(error instanceof Error ? error.message : String(error));
        },
      });
    },
    [
      blurOnSubmit,
      clearDraft,
      replaceUserInput,
      resetSuppression,
      setSelectedAttachments,
      setSendError,
      t,
    ],
  );

  /** Runs `text` as a client command when it is one; false sends it to the agent. */
  const runComposerClientCommand = useCallback(
    (text: string, hasAttachments: boolean): boolean => {
      const clientSlashCommand = resolveClientSlashCommand({ text, hasAttachments });
      if (clientSlashCommand && runClientSlashCommand(clientSlashCommand)) return true;
      const pluginSlashCommand = resolvePluginClientSlashCommand({
        text,
        commands: pluginClientSlashCommands,
      });
      if (!pluginSlashCommand) return false;
      runPluginClientSlashCommand(pluginSlashCommand, hasAttachments);
      return true;
    },
    [pluginClientSlashCommands, runClientSlashCommand, runPluginClientSlashCommand],
  );

  const { pickImages } = useImageAttachmentPicker();
  const { row: recentPhotoRow, takeRecentPhoto } = useRecentPhoto();
  const { pickFiles } = useFilePicker();
  const agentIdRef = useRef(agentId);
  const sendAgentMessageRef = useRef<
    | ((
        agentId: string,
        text: string,
        attachments: ComposerAttachment[],
        activeTurnBehavior: "interrupt" | "steer",
      ) => Promise<void>)
    | null
  >(null);
  const onSubmitMessageRef = useRef(onSubmitMessage);

  const addImages = useCallback(
    (images: ImageAttachment[]) => {
      setSelectedAttachments((prev) => [
        ...prev,
        ...images.map((metadata) => ({ kind: "image" as const, metadata })),
      ]);
    },
    [setSelectedAttachments],
  );

  const addFiles = useCallback(
    (files: UserComposerAttachment[]) => {
      setSelectedAttachments((prev) => [...prev, ...files]);
    },
    [setSelectedAttachments],
  );

  const focusInput = useCallback(() => {
    if (isNative) return;
    focusWithRetries({
      focus: () => messageInputRef.current?.focus(),
      isFocused: () => messageInputRef.current?.isFocused() ?? false,
    });
  }, []);

  const handleWorkspaceFileDropped = useCallback(
    (payload: WorkspaceFileDragPayload) => {
      if (!workspaceId) {
        return;
      }
      const attachment = resolveWorkspaceFileDrop({ payload, serverId, workspaceId });
      if (!attachment) {
        return;
      }
      setSelectedAttachments((current) => appendWorkspaceFileAttachment(current, attachment));
      focusInput();
    },
    [focusInput, serverId, setSelectedAttachments, workspaceId],
  );

  useEffect(() => {
    onFocusInput?.(focusInput);
  }, [focusInput, onFocusInput]);

  // A disconnected host still takes prompts: the outbox sends them once it is back.
  const requireComposerConnection = useCallback(() => {
    if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
  }, [client, t]);

  const submitMessage = useCallback(
    async (text: string, submitAttachments: ComposerAttachment[]) => {
      onMessageSent?.();
      if (onSubmitMessageRef.current) {
        await onSubmitMessageRef.current({ text, attachments: submitAttachments, cwd });
        return;
      }
      if (!sendAgentMessageRef.current) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      await sendAgentMessageRef.current(
        agentIdRef.current,
        text,
        submitAttachments,
        appSettings.sendBehavior === "steer" ? "steer" : "interrupt",
      );
    },
    [appSettings.sendBehavior, cwd, onMessageSent, t],
  );

  // Send, Queue and Stop read these, so they move in the same commit as the composer's agent.
  useLayoutEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);

  useLayoutEffect(() => {
    sendAgentMessageRef.current = async (
      targetAgentId: string,
      text: string,
      sendAttachments: ComposerAttachment[],
      activeTurnBehavior: "interrupt" | "steer",
    ) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const { currentProvider, currentModel, stagedProviderSwitch } = captureComposerTarget(
        serverId,
        targetAgentId,
      );
      if (stagedProviderSwitch) {
        beginStagedProviderSwitch(serverId, targetAgentId);
      }
      try {
        await dispatchComposerAgentMessage({
          client,
          agentId: targetAgentId,
          text,
          attachments: sendAttachments,
          attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
            supportsForgeAttachments: supportsForgeSearch,
          }),
          onImageUploadProgress: setInternalImageUploadProgress,
          outbox: getHostRuntimeStore().createOutboxWriter(serverId),
          submission: createMessageSubmissionWriter(serverId),
          currentProvider,
          currentModel,
          stagedProviderSwitch: stagedProviderSwitch?.snapshot,
          waitForAgentArchiveSettled: () =>
            getHostRuntimeStore().whenAgentArchiveSettled(serverId, targetAgentId),
          onProviderSwitchCommitted: async (agent) => {
            if (agent) {
              getHostRuntimeStore().tryAcceptAgentSnapshot(
                serverId,
                normalizeAgentSnapshot(agent, serverId),
              );
            }
            if (stagedProviderSwitch) {
              // A failure is kept as failed startup settings, which the error slot renders.
              await settleCommittedProviderSwitch({
                serverId,
                agentId: targetAgentId,
                sentDraft: stagedProviderSwitch,
                committedProvider: agent?.provider ?? null,
                client,
              });
            }
          },
          onProviderSwitchQueued: () => {
            if (stagedProviderSwitch) {
              settleStagedProviderSwitch(serverId, targetAgentId, stagedProviderSwitch);
            }
          },
          activeTurnBehavior,
        });
      } finally {
        setInternalImageUploadProgress(null);
        if (stagedProviderSwitch) {
          endStagedProviderSwitch(serverId, targetAgentId);
        }
      }
      onAttentionPromptSend?.();
    };
  }, [
    appSettings.sendBehavior,
    client,
    onAttentionPromptSend,
    serverId,
    setSendError,
    supportsForgeSearch,
    t,
  ]);

  useLayoutEffect(() => {
    onSubmitMessageRef.current = onSubmitMessage;
  }, [onSubmitMessage]);

  const hasActiveTurn = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isActive,
  );
  const isCancellingAgent = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isCancelling,
  );
  const isAgentRunning = hasActiveTurn;
  // Queueing behind a permission prompt would strand the message: the turn is
  // parked until the request is answered.
  const hasPendingPermission = useSessionStore((state) => {
    const pendingPermissions = state.sessions[serverId]?.pendingPermissions;
    if (!pendingPermissions) return false;
    for (const permission of pendingPermissions.values()) {
      if (permission.agentId === agentId) return true;
    }
    return false;
  });
  // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
  const supportsQueue = useHostFeature(serverId, "agentMessageQueue");
  const activeSendBehavior = resolveActiveSendBehavior(
    appSettings.sendBehavior,
    hasPendingPermission,
    supportsQueue,
  );
  const hasAgent = agentState.status !== null;
  const { model: agentQueueModel, queue: agentQueue } = useAgentQueue(
    serverId,
    agentId,
    supportsQueue && hasAgent,
  );

  const enqueueMessage = useCallback(
    async (text: string, queuedAttachments: ComposerAttachment[]) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const targetAgentId = agentIdRef.current;
      const { stagedProviderSwitch: sent } = captureComposerTarget(serverId, targetAgentId);
      try {
        await enqueueComposerAgentMessage({
          client,
          agentId: targetAgentId,
          text,
          attachments: queuedAttachments,
          attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
            supportsForgeAttachments: supportsForgeSearch,
          }),
          onImageUploadProgress: setInternalImageUploadProgress,
          stagedProviderSwitch: sent?.snapshot,
          waitForAgentArchiveSettled: () =>
            getHostRuntimeStore().whenAgentArchiveSettled(serverId, targetAgentId),
          // The host owns the switch now. A choice made since then stays staged.
          onProviderSwitchQueued: () => {
            if (sent) settleStagedProviderSwitch(serverId, targetAgentId, sent);
          },
        });
      } finally {
        setInternalImageUploadProgress(null);
      }
    },
    [client, serverId, supportsForgeSearch, t],
  );

  const sendMessageWithContent = useCallback(
    async (
      outgoingMessage: string,
      outgoingAttachments: ComposerAttachment[],
      forceSend?: boolean,
    ) => {
      try {
        requireComposerConnection();
      } catch (error) {
        setSendError(error instanceof Error ? error.message : t("privacy.unavailable"));
        return;
      }
      const result = await submitAgentInput({
        message: outgoingMessage,
        attachments: outgoingAttachments,
        hasExternalContent,
        allowEmptySubmit,
        forceSend: stagedSwitch && isAgentRunning ? false : forceSend,
        submitBehavior,
        isAgentRunning: isAgentRunning && supportsQueue,
        // Parent-managed submits are still valid submit paths even when the
        // transport is disconnected, because the parent decides the failure mode.
        canSubmit: Boolean(sendAgentMessageRef.current || onSubmitMessageRef.current),
        queueMessage: async ({ message: queuedText, attachments: queuedAttachments }) => {
          if (submitBehavior !== "preserve-and-lock") {
            beginSubmit(queuedAttachments);
          }
          await enqueueMessage(queuedText, queuedAttachments);
        },
        submitMessage: async ({ message: submitText, attachments: submitAttachments }) => {
          if (submitBehavior !== "preserve-and-lock") {
            beginSubmit(submitAttachments);
          }
          await submitMessage(submitText, submitAttachments);
        },
        clearDraft,
        getDraftRevision,
        setUserInput: replaceUserInput,
        setAttachments: (nextAttachments) => {
          setSelectedAttachments(composerWorkspaceAttachment.userAttachmentsOnly(nextAttachments));
        },
        setSendError,
        setIsProcessing,
        onSubmitError: (error) => {
          console.error("[AgentInput] Failed to send message:", error);
        },
        failedToSendMessage: t("composer.errors.failedToSend"),
      });
      completeSubmit({
        result,
        outgoingAttachments,
      });
    },
    [
      requireComposerConnection,
      allowEmptySubmit,
      beginSubmit,
      clearDraft,
      completeSubmit,
      enqueueMessage,
      getDraftRevision,
      hasExternalContent,
      isAgentRunning,
      supportsQueue,
      setSelectedAttachments,
      replaceUserInput,
      setIsProcessing,
      setSendError,
      stagedSwitch,
      submitBehavior,
      submitMessage,
      t,
    ],
  );

  const handleSubmit = useCallback(
    (payload: MessagePayload) => {
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      if (runComposerClientCommand(payload.text, outgoingAttachments.length > 0)) return;

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void sendMessageWithContent(payload.text, outgoingAttachments, payload.forceSend);
    },
    [
      attachments,
      blurOnSubmit,
      buildOutgoingAttachments,
      runComposerClientCommand,
      sendMessageWithContent,
    ],
  );

  const beginPendingImages = useCallback((count: number): PendingImageAttachment[] => {
    if (count <= 0) return [];
    const placeholders = Array.from({ length: count }, () => ({
      id: nextPendingImageId.current++,
    }));
    setPendingImages((pending) => [...pending, ...placeholders]);
    return placeholders;
  }, []);

  const endPendingImages = useCallback((placeholders: readonly PendingImageAttachment[]) => {
    if (placeholders.length === 0) return;
    const placeholderSet = new Set(placeholders);
    setPendingImages((pending) => pending.filter((entry) => !placeholderSet.has(entry)));
  }, []);

  const attachPickedImages = useCallback(
    async (pickedImages: readonly PickedImageAttachmentInput[]): Promise<AttachmentMetadata[]> => {
      if (pickedImages.length === 0) return [];
      const placeholders = beginPendingImages(pickedImages.length);
      try {
        const newImages = await persistPickedImages({
          pickedImages,
          persister: composerImageAttachmentPersister,
        });
        if (newImages.length > 0) {
          addImages(newImages);
        }
        return newImages;
      } finally {
        endPendingImages(placeholders);
      }
    },
    [addImages, beginPendingImages, endPendingImages],
  );

  const handlePickImage = useCallback(async () => {
    let placeholders: PendingImageAttachment[] = [];
    try {
      const newImages = await pickAndPersistImages({
        pickImages: () =>
          pickImages({
            onSelectionConfirmed: (count) => {
              placeholders = beginPendingImages(count);
            },
          }),
        persister: composerImageAttachmentPersister,
      });
      if (newImages.length === 0) return;
      addImages(newImages);
    } catch (error) {
      console.error("[Composer] Failed to attach picked image:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("imageAttachmentPicker.failedToSelect"),
      );
    } finally {
      endPendingImages(placeholders);
    }
  }, [addImages, beginPendingImages, endPendingImages, pickImages, t]);

  const handlePasteImage = useCallback(async () => {
    const placeholders = beginPendingImages(1);
    try {
      const image = await readClipboardImage(Clipboard);
      if (!image) {
        toastErrorRef.current(t("composer.errors.noClipboardImage"));
        return;
      }
      const newImages = await persistPickedImages({
        pickedImages: [image],
        persister: composerImageAttachmentPersister,
      });
      if (newImages.length > 0) {
        addImages(newImages);
      }
    } catch (error) {
      console.error("[Composer] Failed to paste clipboard image:", error);
      toastErrorRef.current(t("composer.errors.pasteImageFailed"));
    } finally {
      endPendingImages(placeholders);
    }
  }, [addImages, beginPendingImages, endPendingImages, t]);

  const recentPhotoPreviewSource = useMemo(
    () => ({ uri: recentPhotoRow.state === "ready" ? recentPhotoRow.previewUri : "" }),
    [recentPhotoRow],
  );

  const handleSendRecentPhoto = useCallback(async () => {
    const placeholders = beginPendingImages(1);
    let picked: PickedImageAttachmentInput | null = null;
    try {
      picked = await takeRecentPhoto();
      if (picked) {
        const newImages = await persistPickedImages({
          pickedImages: [picked],
          persister: composerImageAttachmentPersister,
        });
        if (newImages.length > 0) {
          addImages(newImages);
        }
        return;
      }
    } catch (error) {
      console.error("[Composer] Failed to attach recent photo:", error);
      toastErrorRef.current(t("composer.errors.recentPhotoFailed"));
      return;
    } finally {
      endPendingImages(placeholders);
    }
    // No permission, no photo library, or nothing attachable — the regular picker
    // still gets the user there.
    await handlePickImage();
  }, [addImages, beginPendingImages, endPendingImages, handlePickImage, t, takeRecentPhoto]);

  const handleNativePasteImages = useCallback(
    (files: readonly NativePastedFile[]) => {
      if (files.length === 0) return;
      const placeholders = beginPendingImages(files.length);
      void (async () => {
        try {
          const normalized = [];
          for (const item of normalizeNativePastedImages(files)) {
            if (
              item.source.kind === "file_uri" &&
              (item.mimeType === "image/heic" || item.mimeType === "image/heif")
            ) {
              normalized.push(
                ...(await normalizePickedImageAssets([
                  { uri: item.source.uri, mimeType: item.mimeType, fileName: item.fileName },
                ])),
              );
            } else {
              normalized.push(item);
            }
          }
          const newImages = await persistPickedImages({
            pickedImages: normalized,
            persister: composerImageAttachmentPersister,
          });
          if (newImages.length > 0) {
            addImages(newImages);
          }
        } catch (error) {
          console.error("[Composer] Failed to persist pasted image:", error);
          toastErrorRef.current(t("composer.errors.pasteImageFailed"));
        } finally {
          endPendingImages(placeholders);
        }
      })();
    },
    [addImages, beginPendingImages, endPendingImages, t],
  );

  const handlePasteClipboardImages = useCallback(
    (files: readonly ClipboardImageFile[]) => {
      if (files.length === 0) return;
      const pickedImages: PickedImageAttachmentInput[] = files.map(({ file, mimeType }) => ({
        source: { kind: "blob", blob: file },
        mimeType,
        fileName: file.name,
      }));
      void attachPickedImages(pickedImages).catch((error) => {
        console.error("[Composer] Failed to process pasted images:", error);
        toastErrorRef.current(t("composer.errors.pasteImageFailed"));
      });
    },
    [attachPickedImages, t],
  );

  const uploadSelectedFiles = useCallback(
    async (files: SelectedFile[]) => {
      if (files.length === 0) return;
      if (!client) {
        toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
        return;
      }

      const placeholders = files.map((file) => ({
        id: nextPendingFileId.current++,
        file,
        targetKey,
      }));
      setUploads((pending) => [...pending, ...placeholders]);
      try {
        const uploaded = await uploadFileAttachments({ client, files });
        addFiles(uploaded);
      } catch (error) {
        console.error("[Composer] Failed to upload file:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      } finally {
        setUploads((pending) => pending.filter((entry) => !placeholders.includes(entry)));
      }
    },
    [addFiles, client, t, targetKey],
  );

  const handlePasteFiles = useCallback(
    (files: File[]) => {
      void uploadSelectedFiles(files.map(selectedFileFromWebFile));
    },
    [uploadSelectedFiles],
  );

  const handlePickFile = useCallback(async () => {
    if (!client) {
      toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
      return;
    }
    try {
      const files = await pickFiles();
      if (!files) return;
      await uploadSelectedFiles(files);
    } catch (error) {
      console.error("[Composer] Failed to upload file:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
      );
    }
  }, [client, pickFiles, t, uploadSelectedFiles]);

  const handleGenericFilesDropped = useCallback(
    async (items: DroppedItem[]) => {
      const droppedImages = droppedItemsToPickedImages(items);
      const genericFiles = droppedItemsToSelectedFiles(items);
      const tasks: Promise<unknown>[] = [];

      if (droppedImages.length > 0) {
        tasks.push(
          attachPickedImages(droppedImages).catch((error) => {
            console.error("[Composer] Failed to persist dropped images:", error);
            toastErrorRef.current(
              error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
            );
          }),
        );
      }

      if (genericFiles.length > 0) {
        if (!client || !isConnected) {
          toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
        } else {
          tasks.push(uploadSelectedFiles(genericFiles));
        }
      }

      if (tasks.length === 0) return;
      await Promise.all(tasks);
      focusInput();
    },
    [attachPickedImages, client, focusInput, isConnected, t, uploadSelectedFiles],
  );

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      forgeAutoAttachRef.current?.markForgeAttachmentRemoved(selectedAttachments[index]);
      const didRemoveWorkspaceAttachment = removeAttachment({
        selectedAttachments,
        index,
      });
      if (didRemoveWorkspaceAttachment) {
        return;
      }
      setSelectedAttachments((prev) =>
        removeComposerAttachmentAtIndex({ attachments: prev, index, deleteAttachments }),
      );
    },
    [removeAttachment, selectedAttachments, setSelectedAttachments],
  );

  const handleOpenAttachment = useCallback(
    (attachment: ComposerAttachment) => {
      openComposerAttachment({
        attachment,
        setLightboxMetadata,
        openWorkspaceAttachment: openAttachment,
        openExternalUrl: (url) => {
          void openExternalUrl(url);
        },
      });
    },
    [openAttachment, setLightboxMetadata],
  );

  const handleCancelAgent = useCallback(() => {
    const targetAgentId = agentIdRef.current;
    const cancellation = cancelComposerAgent({
      client,
      agentId: targetAgentId,
      isAgentRunning,
      isConnected,
    });
    if (!cancellation) return;
    const requestId = getHostRuntimeStore().beginAgentCancellation(serverId, targetAgentId);
    void cancellation
      .catch((error) => {
        const message = resolveErrorMessage(error);
        if (message && message.trim().length > 0) {
          toastErrorRef.current(message);
        }
      })
      .finally(() => {
        getHostRuntimeStore().settleAgentCancellation(serverId, targetAgentId, requestId);
      });
    messageInputRef.current?.focus();
  }, [client, isAgentRunning, isConnected, serverId]);

  const focusMessageInputForKeyboardAction = useCallback(() => {
    focusMessageInputWithPlatformStrategy(messageInputRef);
  }, []);

  const hasText = useSyncExternalStore(
    textSource.subscribe,
    () => textSource.getSnapshot().length > 0,
  );
  const isVoiceModeForAgent = resolveIsVoiceModeForAgent(voice, serverId, agentId);
  const predictionBlocked =
    hasText ||
    selectedAttachments.length > 0 ||
    hasExternalContent ||
    isComposerLocked ||
    readOnly ||
    isUploadingFile ||
    isPreparingImages ||
    agentQueue.items.length > 0 ||
    isVoiceModeForAgent ||
    dictationBusy ||
    isProcessing;
  const prediction = usePromptPrediction({
    serverId,
    agentId,
    blocked: predictionBlocked,
    running: isAgentRunning,
  });
  const acceptPrediction = useCallback(() => {
    const liveText = messageInputRef.current?.getText() ?? textSource.getSnapshot();
    if (!prediction.prompt || predictionBlocked || liveText.trim()) return false;
    const predictedPrompt = prediction.prompt;
    prediction.dismiss();
    replaceUserInput(predictedPrompt);
    messageInputRef.current?.focus();
    return true;
  }, [prediction, predictionBlocked, replaceUserInput, textSource]);

  const handleToggleRealtimeVoice = useCallback(() => {
    if (isSubmitLoading) return;
    if (!hasAgent && onStartVoiceWithoutAgent) {
      if (!isConnected || isStartingVoiceWithoutAgent) return;
      setIsStartingVoiceWithoutAgent(true);
      onStartVoiceWithoutAgent()
        .catch((error) => {
          console.error("[Composer] Failed to start voice for a new agent", error);
          const message = resolveErrorMessage(error);
          if (message && message.trim().length > 0) {
            toastErrorRef.current(message);
          }
        })
        .finally(() => setIsStartingVoiceWithoutAgent(false));
      return;
    }
    attemptStartRealtimeVoice({
      voice,
      isConnected,
      hasAgent,
      serverId,
      agentId,
      toastErrorRef,
    });
  }, [
    agentId,
    hasAgent,
    isConnected,
    isStartingVoiceWithoutAgent,
    isSubmitLoading,
    onStartVoiceWithoutAgent,
    serverId,
    voice,
  ]);

  const handleEditFailedOutboxMessage = useCallback(
    (entry: OutboxEntry) => {
      replaceUserInput(entry.text);
      setSelectedAttachments(entry.images.map((metadata) => ({ kind: "image", metadata })));
    },
    [replaceUserInput, setSelectedAttachments],
  );

  const handleRestoreQueuedMessage = useCallback(
    (message: RestoredQueuedMessage) => {
      replaceUserInput(message.text);
      setSelectedAttachments(message.attachments);
      if (message.providerSwitch) {
        useStagedProviderSwitchStore.getState().stage(serverId, agentId, message.providerSwitch);
      }
      focusInput();
    },
    [agentId, focusInput, replaceUserInput, serverId, setSelectedAttachments],
  );
  const handleQueuedMessageAlreadySending = useCallback(() => {
    toastErrorRef.current(t("composer.queue.alreadySending"));
  }, [t]);
  const handleQueueError = useCallback(
    (error: unknown) => {
      setSendError(resolveErrorMessage(error) ?? t("composer.errors.failedToSend"));
    },
    [setSendError, t],
  );

  const handleQueue = useCallback(
    (payload: MessagePayload) => {
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      if (runComposerClientCommand(payload.text, outgoingAttachments.length > 0)) return;
      void sendMessageWithContent(payload.text, outgoingAttachments);
    },
    [attachments, buildOutgoingAttachments, runComposerClientCommand, sendMessageWithContent],
  );

  // An open autocomplete owns the arrows; otherwise they may recall sent messages.
  const handleCommandKeyPress = useCallback(
    (event: ComposerKeyPressEvent) => {
      if (autocompleteRef.current?.onKeyPress(event)) return true;
      if (event.key === "Escape" && prediction.prompt) {
        prediction.dismiss();
        return true;
      }
      if (event.key === "Tab" && !event.hasModifier && !event.repeat && acceptPrediction()) {
        event.preventDefault();
        return true;
      }
      const recalledText = recall.handleKeyPress(event, () =>
        selectAgentSentMessages(useSessionStore.getState().sessions[serverId], agentId),
      );
      if (recalledText === null) return false;
      event.preventDefault();
      // Browsing history is an edit the user can undo, back to the empty draft too.
      replaceUserInput(recalledText, undefined, { undoable: true });
      return true;
    },
    [acceptPrediction, prediction, agentId, recall, replaceUserInput, serverId],
  );

  const cancelButtonStyle = useCallback(
    (state: PressableStateCallbackType) => buildCancelButtonStyle(state.pressed, isConnected),
    [isConnected],
  );

  const isVoiceSwitching = voice?.isVoiceSwitching ?? false;
  const voiceButtonDisabled = !isConnected || isVoiceSwitching;
  const realtimeVoiceButtonStyle = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) =>
      buildRealtimeVoiceButtonStyle(state.pressed, voiceButtonDisabled),
    [voiceButtonDisabled],
  );

  const stableHandleCancelAgent = useStableEvent(handleCancelAgent);
  const stableHandleToggleRealtimeVoice = useStableEvent(handleToggleRealtimeVoice);
  const stableOnChangeText = useStableEvent(setUserInput);
  const stableHandleSubmit = useStableEvent(handleSubmit);
  const stableHandleQueue = useStableEvent(handleQueue);
  const stableHandleCommandKeyPress = useStableEvent(handleCommandKeyPress);
  const stableHandlePasteClipboardImages = useStableEvent(handlePasteClipboardImages);
  const stableHandlePasteFiles = useStableEvent(handlePasteFiles);
  const stableHandleNativePasteImages = useStableEvent(handleNativePasteImages);

  const activeActionContent = useMemo(
    () => (
      <ComposerCancelButton
        discGlyphSize={discGlyphSize}
        cancelButtonStyle={cancelButtonStyle}
        handleCancelAgent={stableHandleCancelAgent}
        isConnected={isConnected}
        isCancellingAgent={isCancellingAgent}
        agentInterruptKeys={agentInterruptKeys}
        t={t}
      />
    ),
    [
      agentInterruptKeys,
      discGlyphSize,
      cancelButtonStyle,
      stableHandleCancelAgent,
      isCancellingAgent,
      isConnected,
      t,
    ],
  );

  const voiceModeContent = useMemo(
    () =>
      offersVoiceMode({
        isVoiceModeForAgent,
        canStartVoice: hasAgent || Boolean(onStartVoiceWithoutAgent),
        isAgentRunning,
        showVoice: mode.showVoice,
      }) ? (
        <View style={styles.rightControls}>
          <ComposerVoiceModeButton
            glyph={toolbarGlyph}
            handleToggleRealtimeVoice={stableHandleToggleRealtimeVoice}
            isConnected={isConnected}
            isVoiceSwitching={isVoiceSwitching || isStartingVoiceWithoutAgent}
            realtimeVoiceButtonStyle={realtimeVoiceButtonStyle}
            voiceToggleKeys={voiceToggleKeys}
            t={t}
          />
        </View>
      ) : null,
    [
      toolbarGlyph,
      stableHandleToggleRealtimeVoice,
      hasAgent,
      isAgentRunning,
      isConnected,
      isStartingVoiceWithoutAgent,
      isVoiceModeForAgent,
      isVoiceSwitching,
      mode.showVoice,
      onStartVoiceWithoutAgent,
      realtimeVoiceButtonStyle,
      t,
      voiceToggleKeys,
    ],
  );

  const showsUsage = mode.showUsage;
  const beforeVoiceContent = useMemo(
    () =>
      hasAgent && showsUsage ? (
        <View style={styles.contextWindowMeterSlot}>
          <ContextWindowMeter
            serverId={serverId}
            agentId={agentId}
            maxTokens={agentState.contextWindowMaxTokens}
            usedTokens={agentState.contextWindowUsedTokens}
            totalCostUsd={agentState.totalCostUsd}
            tokenSpeed={tokenSpeed}
            sessionMetrics={agentState.sessionMetrics}
            toolbarRing={TOOLBAR_RINGS[controlSizing]}
          />
        </View>
      ) : null,
    [
      hasAgent,
      showsUsage,
      tokenSpeed,
      serverId,
      agentId,
      agentState.contextWindowMaxTokens,
      agentState.contextWindowUsedTokens,
      agentState.totalCostUsd,
      agentState.sessionMetrics,
      controlSizing,
    ],
  );

  const hasGithubAttachment = useMemo(
    () => selectedAttachments.some((attachment) => forgeItemKey(attachment) !== null),
    [selectedAttachments],
  );

  const getAttachmentMenuItems = useStableEvent((): AttachmentMenuItem[] => {
    const forgePresentation = getForgePresentation(
      getCachedCheckoutForge(queryClient, serverId, cwd),
    );
    const items: AttachmentMenuItem[] = [];
    if (recentPhotoRow.state !== "hidden") {
      items.push({
        id: "recent-photo",
        label: t("composer.attachments.sendRecentPhoto"),
        icon:
          recentPhotoRow.state === "ready" ? (
            <Image source={recentPhotoPreviewSource} style={styles.recentPhotoThumb} />
          ) : (
            <ThemedImageIcon size={COMPOSER_MENU_ICON_SIZE} uniProps={iconForegroundMapping} />
          ),
        status: recentPhotoRow.state === "loading" ? "pending" : undefined,
        separatorAfter: true,
        onSelect: () => {
          void handleSendRecentPhoto();
        },
      });
    }
    items.push({
      id: "image",
      label: t("composer.attachments.addImage"),
      icon: <ThemedImageIcon size={COMPOSER_MENU_ICON_SIZE} uniProps={iconForegroundMapping} />,
      onSelect: () => {
        void handlePickImage();
      },
    });
    if (isNative) {
      items.push({
        id: "paste-image",
        label: t("composer.attachments.pasteImage"),
        icon: (
          <ThemedClipboardPaste size={COMPOSER_MENU_ICON_SIZE} uniProps={iconForegroundMapping} />
        ),
        onSelect: () => {
          void handlePasteImage();
        },
      });
    }
    items.push(
      {
        id: "github",
        label: t("composer.attachments.addIssueOrPr", {
          context: forgePresentation.changeRequestContext,
        }),
        icon: renderForgeAttachmentIcon(forgePresentation.icon),
        onSelect: () => {
          setIsGithubPickerOpen(true);
        },
      },
      ...pluginAttachments.menuItems,
      {
        id: "file",
        label: t("composer.attachments.addFile"),
        icon: <ThemedPaperclip size={COMPOSER_MENU_ICON_SIZE} uniProps={iconForegroundMapping} />,
        onSelect: () => {
          void handlePickFile();
        },
      },
    );
    return items;
  });

  const handleToggleGithubItem = useCallback(
    (item: ForgeSearchItem) => {
      const nextAttachments = toggleForgeAttachmentFromPicker({
        current: attachments,
        item,
        markForgeAttachmentRemoved: (attachment) =>
          forgeAutoAttachRef.current?.markForgeAttachmentRemoved(attachment),
      });
      setSelectedAttachments(nextAttachments);
      setIsGithubPickerOpen(false);
      setGithubSearchQuery("");
    },
    [attachments, setSelectedAttachments, setGithubSearchQuery, setIsGithubPickerOpen],
  );

  const archiveButton = useMemo(
    () =>
      onArchive ? (
        <ComposerArchiveButton
          iconSize={buttonIconSize}
          disabled={!isConnected}
          pending={isArchivePending}
          onPress={onArchive}
        />
      ) : null,
    [buttonIconSize, isArchivePending, isConnected, onArchive],
  );
  const showUsageStrip = !isFullscreen && hasAgent;
  const leftContent = useMemo(() => {
    const controls = renderLeftContent({
      agentControls,
      agentId,
      serverId,
      focusInput,
      isCompactLayout,
      showAgentControls: mode.showAgentControls,
      archiveButton,
      showToolbar: !isFullscreen,
    });
    return controls ? (
      <ComposerInputProvider value={composerInput}>{controls}</ComposerInputProvider>
    ) : null;
  }, [
    agentControls,
    agentId,
    archiveButton,
    composerInput,
    focusInput,
    isCompactLayout,
    isFullscreen,
    mode.showAgentControls,
    serverId,
  ]);

  const handleAttachButtonRef = useCallback((node: View | null) => {
    attachButtonRef.current = node;
  }, []);

  const handleSelectionChange = useStableEvent((selection: { start: number; end: number }) => {
    if (isWeb) {
      cursorPublication.stage(selection.start);
    } else {
      cursor.setState(selection.start);
    }
  });

  const handleFocusChange = useStableEvent((focused: boolean) => {
    setIsInputFocused(focused);
    reportInputFocus(focused);
    if (focused) {
      onAttentionInputFocus?.();
    }
  });

  const handleLightboxClose = useCallback(() => {
    setLightboxMetadata(null);
  }, [setLightboxMetadata]);
  const lightboxSource = useMemo<ImageLightboxSource | null>(
    () => (lightboxMetadata ? { type: "attachment", metadata: lightboxMetadata } : null),
    [lightboxMetadata],
  );

  const handleGithubPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsGithubPickerOpen(open);
      if (!open) {
        setGithubSearchQuery("");
      }
    },
    [setGithubSearchQuery, setIsGithubPickerOpen],
  );

  // Fullscreen fills the dock slot: the chain down to the input stretches and drops
  // the inline padding, which the fullscreen presentation supplies itself.
  const inputAreaContainerStyle = useMemo(
    () => [
      styles.inputAreaContainer,
      isComposerLocked && styles.inputAreaLocked,
      isFullscreen && styles.inputAreaFullscreen,
    ],
    [isComposerLocked, isFullscreen],
  );
  const inputAreaContentStyle = useMemo(
    () => [styles.inputAreaContent, isFullscreen && styles.fullscreenFill],
    [isFullscreen],
  );
  const messageInputContainerStyle = useMemo(
    () => [styles.messageInputContainer, isFullscreen && styles.fullscreenFill],
    [isFullscreen],
  );

  const attachmentTray = useMemo(
    () =>
      renderAttachmentTray({
        serverId,
        selectedAttachments,
        pendingImages,
        pendingFiles,
        isComposerLocked,
        handleOpenAttachment,
        handleRemoveAttachment,
        labels: {
          openImage: t("composer.attachments.openImage"),
          removeImage: t("composer.attachments.removeImage"),
          removeFile: t("composer.attachments.removeFile"),
          openGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.openGithub", { kind, number: numberLabel }),
          removeGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.removeGithub", { kind, number: numberLabel }),
        },
      }),
    [
      handleOpenAttachment,
      handleRemoveAttachment,
      isComposerLocked,
      serverId,
      selectedAttachments,
      pendingImages,
      pendingFiles,
      t,
    ],
  );

  const autocompleteConfiguration = useMemo(
    () => ({
      // A picked suggestion joins the editor's Undo history.
      setUserInput: (text: string, selection?: PromptSelection) =>
        replaceUserInput(text, selection, { undoable: true }),
      serverId,
      agentId,
      draft: commandDraft,
      canExecuteClientSlashCommand: buildOutgoingAttachments(attachments).length === 0,
      onClientSlashCommand: runClientSlashCommand,
      pluginClientSlashCommands,
    }),
    [
      replaceUserInput,
      serverId,
      agentId,
      commandDraft,
      buildOutgoingAttachments,
      attachments,
      runClientSlashCommand,
      pluginClientSlashCommands,
    ],
  );

  const isSubmitLoadingVisible =
    isProcessing || isSubmitLoading || isUploadingFile || isPreparingImages;
  const isSubmitDisabled =
    isSubmitBlocked ||
    isSubmitLoadingVisible ||
    isStartingVoiceWithoutAgent ||
    (waitForForgeAutoAttachOnSubmit && isForgeResolving);

  // Disable drops while submitting/uploading: the submit path clears and restores attachments,
  // so a drop in that window would be lost or land on a locked draft. `disabled` hides the
  // backdrop and rejects the drop atomically, instead of accepting a drop with no feedback.
  useFileDrop(
    {
      onGenericFiles: handleGenericFilesDropped,
      onWorkspaceFile: handleWorkspaceFileDropped,
    },
    // A mode without attachments refuses files by any route, not only the button.
    { disabled: isSubmitLoadingVisible || isStartingVoiceWithoutAgent || !mode.showAttachments },
  );

  // Focusing the composer on a touch screen raises the on-screen keyboard over the conversation.
  const messageInputAutoFocus = autoFocus && isDesktopWebBreakpoint && hasFinePointer;
  const hasUnsentComposerContent =
    hasText ||
    selectedAttachments.length > 0 ||
    hasExternalContent ||
    isUploadingFile ||
    isPreparingImages;
  const submitLoadingPressHandler =
    isAgentRunning && !hasUnsentComposerContent ? stableHandleCancelAgent : undefined;
  // The message and its buttons come from one source. A command error is shown first; dismissing
  // it reveals any failed startup settings with their Retry and Dismiss.
  const commandError = useMemo<ComposerError | null>(
    () => externalError ?? (sendError ? { message: sendError, dismiss: dismissSendError } : null),
    [dismissSendError, externalError, sendError],
  );
  const displayError = commandError?.message ?? failedStartupSettings?.errorMessage;
  const sendErrorNode = useMemo(
    () =>
      displayError ? (
        <Alert
          variant="error"
          size="sm"
          description={displayError}
          onDismiss={commandError?.dismiss}
          testID="composer-error"
        >
          {!commandError && failedStartupSettings ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onPress={handleRetryFailedStartupSettings}
                testID="retry-failed-startup-settings"
              >
                {t("common.actions.retry")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onPress={handleDismissFailedStartupSettings}
                testID="dismiss-failed-startup-settings"
              >
                {t("common.actions.dismiss")}
              </Button>
            </>
          ) : null}
        </Alert>
      ) : null,
    [
      commandError,
      displayError,
      failedStartupSettings,
      handleDismissFailedStartupSettings,
      handleRetryFailedStartupSettings,
      t,
    ],
  );
  const activeImageUploadProgress = externalImageUploadProgress ?? internalImageUploadProgress;
  const uploadProgressBannerNode = useMemo(() => {
    if (!activeImageUploadProgress || activeImageUploadProgress.total <= 0) return null;
    const message =
      activeImageUploadProgress.total > 1
        ? t("composer.attachments.uploadingImages", {
            current: activeImageUploadProgress.current,
            total: activeImageUploadProgress.total,
          })
        : t("composer.attachments.uploadingImage");
    return (
      <View
        style={styles.uploadProgressBanner}
        pointerEvents="none"
        testID="composer-upload-progress"
        accessibilityLiveRegion="polite"
      >
        <ThemedAttachmentSpinner size={14} uniProps={iconForegroundMutedMapping} />
        <Text style={styles.stagedSwitchText} numberOfLines={1}>
          {message}
        </Text>
      </View>
    );
  }, [activeImageUploadProgress, t]);

  const stagedSwitchBannerNode = useMemo(() => {
    if (!stagedSwitch || !stagedProviderLabel || isStagedSwitchInFlight) return null;
    const message = isAgentRunning
      ? t("composer.providerSwitch.switchingAfterTurn", { provider: stagedProviderLabel })
      : t("composer.providerSwitch.switchingNextMessage", { provider: stagedProviderLabel });
    return (
      <View style={styles.stagedSwitchBanner} testID="staged-provider-switch-banner">
        <View style={styles.stagedSwitchLabelRow}>
          <ThemedArrowRightLeft size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
          <Text style={styles.stagedSwitchText} numberOfLines={1}>
            {message}
          </Text>
        </View>
        <Button
          variant="ghost"
          size="sm"
          onPress={handleCancelStagedSwitch}
          testID="cancel-staged-provider-switch"
        >
          {t("common.actions.cancel")}
        </Button>
      </View>
    );
  }, [
    handleCancelStagedSwitch,
    isAgentRunning,
    isStagedSwitchInFlight,
    stagedProviderLabel,
    stagedSwitch,
    t,
  ]);

  const messageInputNode = (
    <RenderProfile id="MessageInput">
      <StableMessageInput
        ref={messageInputRef}
        editingSession={editingSession}
        submissionError={sendErrorNode}
        value={textSource.getSnapshot()}
        onChangeText={stableOnChangeText}
        onSubmit={stableHandleSubmit}
        onDictationBusyChange={setDictationBusy}
        hasExternalContent={hasExternalContent}
        allowEmptySubmit={allowEmptySubmit}
        submitButtonAccessibilityLabel={submitButtonAccessibilityLabel}
        submitButtonTestID={submitButtonTestID}
        submitIcon={submitIcon}
        isSubmitDisabled={isSubmitDisabled}
        isSubmitLoading={isSubmitLoadingVisible}
        preserveTextOnSubmit={submitBehavior === "preserve-and-lock"}
        attachments={selectedAttachments}
        cwd={cwd}
        getAttachmentMenuItems={getAttachmentMenuItems}
        onAttachButtonRef={handleAttachButtonRef}
        onPasteClipboardImages={mode.showAttachments ? stableHandlePasteClipboardImages : undefined}
        onPasteFiles={mode.showAttachments ? stableHandlePasteFiles : undefined}
        onPasteImages={mode.showAttachments ? stableHandleNativePasteImages : undefined}
        client={client}
        isReadyForDictation={isDictationReady}
        placeholder={messagePlaceholder}
        autoFocus={messageInputAutoFocus}
        autoFocusKey={messageInputAutoFocus ? `${targetKey}:${autoFocusKey ?? ""}` : undefined}
        disabled={isInputLocked}
        leftContent={leftContent}
        beforeVoiceContent={beforeVoiceContent}
        voiceModeContent={voiceModeContent}
        activeActionContent={activeActionContent}
        voiceServerId={serverId}
        voiceAgentId={agentId}
        isAgentRunning={isAgentRunning}
        defaultSendBehavior={activeSendBehavior}
        sendShortcut={appSettings.sendShortcut}
        onQueue={supportsQueue ? stableHandleQueue : undefined}
        onSubmitLoadingPress={submitLoadingPressHandler}
        onKeyPress={stableHandleCommandKeyPress}
        onSelectionChange={handleSelectionChange}
        onFocusChange={handleFocusChange}
        inputWrapperStyle={inputWrapperStyle}
        attachmentSlot={attachmentTray}
        inputMode={inputMode}
        readOnly={readOnly}
        textReplacement={textReplacement}
        submitLabel={submitLabel}
        prompt={composerPrompt}
      />
    </RenderProfile>
  );

  const handleDockLayout = useCallback(
    (event: LayoutChangeEvent) => {
      if (isFullscreen) return;
      const height = Math.round(event.nativeEvent.layout.height);
      if (height === lastDockHeightRef.current) return;
      lastDockHeightRef.current = height;
      onComposerHeightChange?.(event.nativeEvent.layout.height);
    },
    [isFullscreen, onComposerHeightChange],
  );

  return (
    <>
      <ComposerKeyboardRegistration
        messageInputRef={messageInputRef}
        isAgentRunning={isAgentRunning}
        isConnected={isConnected}
        handleCancelAgent={handleCancelAgent}
        focusMessageInputForKeyboardAction={focusMessageInputForKeyboardAction}
      />
      <View
        style={
          isFullscreen ? animatedStaticStyles.fullscreenContainer : animatedStaticStyles.container
        }
      >
        <AfterWorkspaceSwitch needed={lightboxSource !== null}>
          <AttachmentLightbox source={lightboxSource} onClose={handleLightboxClose} />
        </AfterWorkspaceSwitch>
        {/* Input area */}
        <View
          style={inputAreaContainerStyle}
          dataSet={isFullscreen ? undefined : CHAT_COLUMN_RAIL_DATASET}
          onLayout={handleDockLayout}
        >
          <View style={inputAreaContentStyle}>
            {!isFullscreen && hasAgent ? (
              <ComposerQueueTrack
                serverId={serverId}
                agentId={agentId}
                model={agentQueueModel}
                queue={agentQueue}
                sendBehavior={appSettings.sendBehavior}
                providerLabel={providerLabel}
                onMessageSent={onMessageSent}
                onRestore={handleRestoreQueuedMessage}
                onAlreadySending={handleQueuedMessageAlreadySending}
                onError={handleQueueError}
              />
            ) : null}
            {isFullscreen ? null : stagedSwitchBannerNode}
            {uploadProgressBannerNode}
            {isFullscreen ? null : (
              <FailedOutboxTrack
                serverId={serverId}
                agentId={agentId}
                onEdit={handleEditFailedOutboxMessage}
              />
            )}
            {!isFullscreen && sendErrorNode}
            {prediction.prompt ? (
              <PromptSuggestion
                prompt={prediction.prompt}
                onAccept={acceptPrediction}
                onDismiss={prediction.dismiss}
              />
            ) : null}

            <ComposerInputCap fullscreen={isFullscreen}>
              <AutocompleteAnchor style={messageInputContainerStyle}>
                {/* MessageInput handles everything: text, dictation, attachments, all buttons */}
                {messageInputNode}
                <ComposerForgeBinding
                  targetKey={targetKey}
                  needed={hasLiveDraftText}
                  text={textSource}
                  configuration={forgeConfiguration}
                  ref={forgeAutoAttachRef}
                  onResolvingChange={setIsForgeResolving}
                />
                <ComposerAutocompleteBinding
                  targetKey={targetKey}
                  needed={isInputFocused}
                  text={textSource}
                  cursor={cursor}
                  recall={recall}
                  inputRef={messageInputRef}
                  show={mode.showAutocomplete && !isFullscreen && !isComposerLocked}
                  ref={autocompleteRef}
                  configuration={autocompleteConfiguration}
                />
                <ComposerGithubPickerHost
                  targetKey={targetKey}
                  client={client}
                  serverId={serverId}
                  cwd={cwd}
                  isConnected={isConnected}
                  supportsForgeSearch={supportsForgeSearch}
                  searchQuery={githubSearchQuery}
                  selectedAttachments={selectedAttachments}
                  hasGithubAttachment={hasGithubAttachment}
                  open={isGithubPickerOpen}
                  anchorRef={attachButtonRef}
                  onOpenChange={handleGithubPickerOpenChange}
                  onSearchQueryChange={setGithubSearchQuery}
                  onToggleItem={handleToggleGithubItem}
                />
                {pluginAttachments.picker}
              </AutocompleteAnchor>
            </ComposerInputCap>
            {showUsageStrip && isCompactFormFactor ? (
              <AgentUsageStrip
                serverId={serverId}
                agentId={agentId}
                totalCostUsd={agentState.totalCostUsd}
              />
            ) : null}
          </View>
        </View>
      </View>
    </>
  );
}

const animatedStaticStyles = RNStyleSheet.create({
  container: {
    flexDirection: "column",
    // Propagate the viewport's height constraint down to the scrolling input.
    flexShrink: 1,
    position: "relative",
  },
  fullscreenContainer: {
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
});

const styles = StyleSheet.create((theme: Theme) => ({
  borderSeparator: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  recentPhotoThumb: {
    width: 24,
    height: 24,
    borderRadius: theme.borderRadius.sm,
  },
  inputAreaContainer: {
    flexShrink: 1,
    position: "relative",
    minHeight: FOOTER_HEIGHT,
    marginHorizontal: "auto",
    alignItems: "center",
    width: "100%",
    overflow: "visible",
    paddingHorizontal: theme.spacing[4],
  },
  inputAreaLocked: {
    opacity: 0.6,
  },
  inputAreaFullscreen: {
    flex: 1,
    minHeight: 0,
    alignItems: "stretch",
    paddingHorizontal: 0,
  },
  fullscreenFill: {
    flex: 1,
    minHeight: 0,
    maxWidth: "100%",
  },
  inputAreaContent: {
    flexShrink: 1,
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    gap: theme.spacing[3],
  },
  messageInputContainer: {
    flexShrink: 1,
    position: "relative",
    width: "100%",
    gap: theme.spacing[3],
  },
  // Stop takes the send button's place while the agent runs, so it matches its size.
  cancelButton: {
    ...toolbarSlot(),
    alignItems: "center",
    justifyContent: "center",
  },
  cancelButtonDisc: {
    width: TOOLBAR_DISC_SIZE,
    height: TOOLBAR_DISC_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foreground,
    alignItems: "center",
    justifyContent: "center",
  },
  rightControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: TOOLBAR_CONTROL_GAP,
  },
  contextWindowMeterSlot: {
    ...toolbarSlot(),
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceModeDisc: {
    width: TOOLBAR_DISC_SIZE,
    height: TOOLBAR_DISC_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceButtonHovered: {
    backgroundColor: theme.colors.surface4,
  },
  realtimeVoiceButton: {
    ...toolbarSlot(),
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  realtimeVoiceButtonActive: {
    backgroundColor: theme.colors.palette.green[600],
    borderColor: theme.colors.palette.green[800],
  },
  discPressed: {
    opacity: 0.7,
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  uploadProgressBanner: {
    position: "absolute",
    bottom: "100%",
    left: 0,
    zIndex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  stagedSwitchBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1.5],
    paddingVertical: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  stagedSwitchLabelRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
  },
  stagedSwitchText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
})) as unknown as Record<string, object>;

const ThemedAttachmentSpinner = withUnistyles(LoadingSpinner);
const ThemedSquare = withUnistyles(Square);
const cancelIconMapping = (theme: Theme) => ({
  color: theme.colors.surface0,
  fill: theme.colors.surface0,
});
const ThemedArrowRightLeft = withUnistyles(ArrowRightLeft);
const ThemedAudioLines = withUnistyles(AudioLines);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedClipboardPaste = withUnistyles(ClipboardPaste);
const iconForegroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function renderForgeAttachmentIcon(icon: string): ReactElement {
  return (
    <ForgeBrandIcon
      iconKind={icon}
      size={COMPOSER_MENU_ICON_SIZE}
      uniProps={iconForegroundMutedMapping}
    />
  );
}

const pendingFilePillIcon = (
  <ThemedAttachmentSpinner size={18} uniProps={iconForegroundMutedMapping} />
);
