import {
  hasSoftwareKeyboard,
  supportsConfigurableComposerSendKeys,
  useHardwareKeyboardPresent,
  useKeyboardFocusSurface,
  useShortcutKeys,
} from "@/keyboard";
import type { SendShortcut } from "@/hooks/use-settings";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { useStableEvent } from "@/hooks/use-stable-event";
import { buildComposerTargetKey } from "@/composer/target-key";
import {
  useComposerEditingSession,
  useComposerFullscreen,
  type ComposerEditingSession,
} from "@/composer/editing-session";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { COMPOSER_ACTION_HIT_SLOP, COMPOSER_PRIMARY_HIT_SLOP } from "@/composer/control-geometry";
import { View, Platform, Text, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  forwardRef,
  Fragment,
  memo,
} from "react";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { baseColors, type Theme } from "@/styles/theme";
import {
  controlSizingForLayout,
  TOOLBAR_CONTROL_GAP,
  TOOLBAR_CONTROL_HEIGHT,
  TOOLBAR_DISC_SIZE,
  TOOLBAR_VOICE_GLYPH_SIZES,
  toolbarGlyphsFor,
  toolbarGlyphTone,
  type ToolbarGlyph,
  toolbarSlot,
} from "@/components/ui/control-geometry";
import { bySizing } from "@/components/ui/control-sizing";
import {
  COMPOSER_BORDER_WIDTH,
  COMPOSER_PADDING_BOTTOM,
  COMPOSER_PADDING_HORIZONTAL,
  COMPOSER_CORNER_RADIUS,
  COMPOSER_PADDING_TOP,
  COMPOSER_ROW_GAP,
  composerToolbarOverhang,
  resolveComposerLeadingEdge,
} from "@/composer/input/toolbar-rails";
import {
  ArrowUp,
  Mic,
  MicOff,
  CornerDownLeft,
  Plus,
  Smartphone,
  Monitor,
} from "@/components/icons/app-icons";
import * as Haptics from "expo-haptics";
import { awaitsDictationDecision } from "@/hooks/use-dictation";
import { useDictationWithToasts } from "@/hooks/use-dictation-with-toasts";
import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { DictationPreview } from "./dictation-preview";
import { DictationControls } from "@/components/dictation-controls";
import { useVoiceInputPreference } from "@/voice/dictation-source";
import { RealtimeVoiceStatus } from "@/voice/status";
import { RealtimeVoiceOverlay } from "@/components/realtime-voice-overlay";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useToast } from "@/contexts/toast-context";
import { resolveVoiceUnavailableMessage } from "@/utils/server-info-capabilities";
import {
  collectImageFiles,
  filesToImageAttachments,
  type ClipboardImageFile,
} from "@/utils/image-attachments-from-files";
import { isRasterImageFile } from "@/attachments/file-types";
import type { ComposerAttachment } from "@/attachments/types";
import type { ImageAttachment, MessagePayload, TextReplacement } from "@/composer/types";
import { focusWithRetries } from "@/utils/web-focus";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  type ActionStatus,
} from "@/components/ui/dropdown-menu";
import { useIosHardwareKeyboardSubmit } from "@/hooks/use-ios-hardware-keyboard-submit";
import { formatShortcut, type ShortcutKey } from "@/utils/format-shortcut";
import { getShortcutOs } from "@/utils/shortcut-platform";
import { getIsElectron, isNative, isWeb } from "@/constants/platform";
import { composerMinInputHeight } from "@/constants/presentation";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { applyOrDeferLayoutUpdate, useLayoutCommitDeferral } from "@/utils/layout-commit-deferral";
import { RenderProfile } from "@/utils/render-profiler";
import { useDictationKeepAwake, useEditingKeepAwake } from "./use-editing-keep-awake";
import { ComposerInputPresentation } from "./presentation";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { convertLinkedPasteToMarkdown } from "@/composer/pasted-text";
import type { NativePastedFile } from "@/composer/native-pasted-image";
import {
  PromptEditor,
  type PromptEditorAppearance,
  type PromptEditorHandle,
  type PromptKeyEvent,
  type PromptLanguage,
  type PromptPaste,
  type PromptReplaceOptions,
  type PromptSelection,
} from "@/rich-text";
import { composerLineHeight } from "@/composer/line-height";
import {
  resolveSendTooltipLabel,
  resolveSubmitAccessibilityHint,
  resolveSubmitAccessibilityLabel,
  resolveVoiceAccessibilityLabel,
  resolveVoiceTooltipText,
} from "./labels";
import {
  applyDictationTranscript,
  insertDictationTranscript,
  computeCanStartDictation,
  resolveAlternateSendAction,
  resolveComposerSubmitBehavior,
  resolveComposerSurfacePresentation,
  resolveComposerSurfaceText,
  resolvePromptResetKey,
  resolveMessageInputEnterAction,
  resolveRetainedSelection,
  resolveShouldSubmitOnEnter,
  runAlternateSendAction,
  runDefaultSendAction,
  runMessageInputKeyboardAction,
  stopRealtimeVoice,
  type MessageInputKeyboardActionKind,
} from "./state";

const DEFAULT_SEND_KEYS: ShortcutKey[][] = [["Enter"]];
const MOD_ENTER_SEND_KEYS: ShortcutKey[][] = [["mod", "Enter"]];

function resolveSendKeys(sendShortcut: SendShortcut): ShortcutKey[][] {
  return sendShortcut === "mod-enter" ? MOD_ENTER_SEND_KEYS : DEFAULT_SEND_KEYS;
}

export interface AttachmentMenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  icon?: React.ReactElement | null;
  /** Row status (e.g. "pending" while the latest photo loads). */
  status?: ActionStatus;
  /** Renders a separator below this item (e.g. under the recent-photo header row). */
  separatorAfter?: boolean;
}

export interface ComposerInputSnapshot {
  text: string;
  selection: { start: number; end: number };
}

export interface ComposerKeyPressEvent {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  /** Shift, Alt, Ctrl, or Meta was held. */
  hasModifier: boolean;
  preventDefault: () => void;
  input: ComposerInputSnapshot;
}

export interface MessageInputProps {
  editingSession?: ComposerEditingSession;
  submissionError?: React.ReactNode;
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: (payload: MessagePayload) => void;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the submit button stays visible and can submit even with no content. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  submitIcon?: "arrow" | "return";
  isSubmitDisabled?: boolean;
  isSubmitLoading?: boolean;
  /** When true, the host keeps the text after submit instead of clearing it. */
  preserveTextOnSubmit?: boolean;
  attachments: ComposerAttachment[];
  cwd: string;
  /** Builds attachment menu items lazily when the menu opens. */
  getAttachmentMenuItems: () => AttachmentMenuItem[];
  onAttachButtonRef?: (node: View | null) => void;
  onPasteClipboardImages?: (files: readonly ClipboardImageFile[]) => void;
  onAddImages?: (images: ImageAttachment[]) => void;
  onPasteFiles?: (files: File[]) => void;
  onPasteImages?: (files: readonly NativePastedFile[]) => void;
  client: DaemonClient | null;
  /** Only an explicit host configuration can disable remote dictation. */
  isReadyForDictation?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  autoFocusKey?: string;
  disabled?: boolean;
  /** Content to render on the left side of the composer toolbar (e.g., AgentControls) */
  leftContent?: React.ReactNode;
  /** Content to render on the right side before the voice button (e.g., context window meter) */
  beforeVoiceContent?: React.ReactNode;
  /** The realtime voice mode button, which takes the trailing disc while there is nothing to send. */
  voiceModeContent?: React.ReactNode;
  /** Primary action to render when the agent is active and the composer has no sendable content. */
  activeActionContent?: React.ReactNode;
  voiceServerId?: string;
  voiceAgentId?: string;
  /** When true and there's sendable content, calls onQueue instead of onSubmit */
  isAgentRunning?: boolean;
  /** Controls what the default send action (Enter, send button, dictation) does when the agent is
   *  running. "interrupt" and "steer" send immediately, "queue" queues. Required so the default
   *  lives only in DEFAULT_CLIENT_SETTINGS. */
  defaultSendBehavior: "interrupt" | "steer" | "queue";
  sendShortcut: SendShortcut;
  /** Callback for queue button when agent is running */
  onQueue?: (payload: MessagePayload) => void;
  /** Optional handler used when submit button is in loading state. */
  onSubmitLoadingPress?: () => void;
  /** Intercept key press events before default handling. Return true to prevent default. */
  onKeyPress?: (event: ComposerKeyPressEvent) => boolean;
  /** Reports selection updates from user input and programmatic replacements. */
  onSelectionChange?: (selection: { start: number; end: number }) => void;
  onFocusChange?: (focused: boolean) => void;
  onDictationBusyChange?: (busy: boolean) => void;
  onHeightChange?: (height: number) => void;
  /** Extra styles merged onto the input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** Content rendered inside the bordered input surface, above the text input (e.g. attachment pills). */
  attachmentSlot?: React.ReactNode;
  /** What this composer is for. See `@/composer/input-mode` for what each mode implies. */
  inputMode?: ComposerInputMode;
  /** Renders `value` as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Command issued when application state must replace native-owned text. */
  textReplacement: TextReplacement;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** What shows as file, command and skill pills. Omit to show the prompt as plain text. */
  prompt?: PromptLanguage;
}

export interface MessageInputRef {
  focus: () => void;
  blur: () => void;
  isFocused: () => boolean;
  getText: () => string;
  getInputSnapshot: () => ComposerInputSnapshot;
  replaceText: (text: string, selection?: PromptSelection, options?: PromptReplaceOptions) => void;
  /** Clamped to the text the input holds. */
  setSelection: (selection: PromptSelection) => void;
  runKeyboardAction: (action: MessageInputKeyboardActionKind) => boolean;
}

const DEFAULT_MAX_INPUT_HEIGHT = 160;
const MAX_INPUT_VIEWPORT_RATIO = 0.5;
const MIN_INPUT_HEIGHT = composerMinInputHeight;
function glyphColorMapping(glyph: ToolbarGlyph, hovered: boolean) {
  return toolbarGlyphTone(glyph, hovered) === "foreground"
    ? iconForegroundMapping
    : iconForegroundMutedMapping;
}

function AttachButtonIcon({
  hovered,
  onAttachButtonRef,
  glyph,
}: {
  hovered: boolean;
  onAttachButtonRef: ((node: View | null) => void) | undefined;
  glyph: ToolbarGlyph;
}) {
  return (
    <View ref={onAttachButtonRef} collapsable={false} style={styles.attachButtonAnchor}>
      <ThemedPlus
        size={glyph.size}
        strokeWidth={glyph.strokeWidth}
        uniProps={glyphColorMapping(glyph, hovered)}
      />
    </View>
  );
}

function AttachmentMenuList({ getItems }: { getItems: () => AttachmentMenuItem[] }) {
  const resolvedItems = getItems();
  return (
    <>
      {resolvedItems.map((item) => (
        <Fragment key={item.id}>
          <DropdownMenuItem
            testID={`message-input-attachment-menu-item-${item.id}`}
            disabled={item.disabled}
            onSelect={item.onSelect}
            prominent
            leading={item.icon ?? null}
            status={item.status}
          >
            {item.label}
          </DropdownMenuItem>
          {item.separatorAfter ? <DropdownMenuSeparator /> : null}
        </Fragment>
      ))}
    </>
  );
}

const AttachmentDropdown = memo(function AttachmentDropdown({
  visible,
  isConnected,
  disabled,
  attachButtonStyle,
  renderAttachButtonIcon,
  getAttachmentMenuItems,
  addAttachmentLabel,
}: {
  visible: boolean;
  isConnected: boolean;
  disabled: boolean;
  attachButtonStyle: React.ComponentProps<typeof DropdownMenuTrigger>["style"];
  renderAttachButtonIcon: (input: { hovered?: boolean }) => React.ReactElement;
  getAttachmentMenuItems: () => AttachmentMenuItem[];
  addAttachmentLabel: string;
}) {
  const isButtonDisabled = !isConnected || disabled;
  if (!visible) return null;
  return (
    <DropdownMenu compactMode="popover" keepKeyboardOpen={isNative}>
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            disabled={isButtonDisabled}
            accessibilityLabel={addAttachmentLabel}
            accessibilityRole="button"
            testID="message-input-attach-button"
            style={attachButtonStyle}
            hitSlop={COMPOSER_ACTION_HIT_SLOP}
          >
            {renderAttachButtonIcon}
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>{addAttachmentLabel}</Text>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        offset={8}
        minWidth={260}
        maxHeight={420}
        scrollable
        testID="message-input-attachment-menu"
        sheetTitle={addAttachmentLabel}
      >
        <AttachmentMenuList getItems={getAttachmentMenuItems} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

function resolveIdleDictationSource(
  realtime: boolean,
  preference: ReturnType<typeof useVoiceInputPreference>,
) {
  if (Platform.OS !== "ios" || realtime || !preference.isLoaded) return null;
  return preference.voiceInputSource;
}

function listeningMicColor(volume: number) {
  return volume > 0.015 ? baseColors.purple[500] : baseColors.blue[500];
}

function VoiceButtonIcon({
  hovered,
  isMutedRealtime,
  glyph,
  voiceGlyphSize,
  source,
  recordingColor,
}: {
  hovered: boolean;
  isMutedRealtime: boolean;
  glyph: ToolbarGlyph;
  voiceGlyphSize: number;
  source: "apple" | "server" | null;
  recordingColor?: string;
}) {
  const colorMapping = glyphColorMapping(glyph, hovered);
  const Icon = isMutedRealtime ? ThemedMicOff : ThemedMic;
  const mic = recordingColor ? (
    <Mic size={voiceGlyphSize} strokeWidth={glyph.strokeWidth} color={recordingColor} />
  ) : (
    <Icon size={voiceGlyphSize} strokeWidth={glyph.strokeWidth} uniProps={colorMapping} />
  );
  if (!source) return mic;
  const Device = source === "apple" ? ThemedSmartphone : ThemedMonitor;
  return (
    <View>
      {mic}
      <View style={styles.voiceSourceIcon}>
        <Device size={10} uniProps={colorMapping} />
      </View>
    </View>
  );
}

type ShortcutChord = NonNullable<React.ComponentProps<typeof Shortcut>["chord"]>;

function VoiceTooltipBody({
  voiceTooltipText,
  shortcut,
}: {
  voiceTooltipText: string;
  shortcut: ShortcutChord | null | undefined;
}) {
  return (
    <View style={styles.tooltipRow}>
      <Text style={styles.tooltipText}>{voiceTooltipText}</Text>
      {shortcut ? <Shortcut chord={shortcut} /> : null}
    </View>
  );
}

function SendTooltipBody({
  label,
  sendKeys,
}: {
  label: string;
  sendKeys: ShortcutChord | null | undefined;
}) {
  return (
    <View style={styles.tooltipRow}>
      <Text style={styles.tooltipText}>{label}</Text>
      {sendKeys ? <Shortcut chord={sendKeys} /> : null}
    </View>
  );
}

function SendButtonContent({
  isSubmitLoading,
  submitIcon,
  submitLabel,
  glyph,
  isIdle,
}: {
  isSubmitLoading: boolean;
  submitIcon: "arrow" | "return";
  submitLabel: string | undefined;
  glyph: ToolbarGlyph;
  /** True when the button shows nothing sendable — quiet surface3 fill, foreground icon. */
  isIdle: boolean;
}) {
  const iconMapping = isIdle ? iconForegroundMapping : iconAccentForegroundMapping;
  if (isSubmitLoading) {
    return <ThemedLoadingSpinner size="small" uniProps={iconMapping} />;
  }
  if (submitLabel) {
    return (
      <Text style={[styles.sendButtonLabel, isIdle && styles.sendButtonLabelIdle]}>
        {submitLabel}
      </Text>
    );
  }
  if (submitIcon === "return") {
    return (
      <ThemedCornerDownLeft
        size={glyph.size}
        strokeWidth={glyph.strokeWidth}
        uniProps={iconMapping}
      />
    );
  }
  return <ThemedArrowUp size={glyph.size} strokeWidth={glyph.strokeWidth} uniProps={iconMapping} />;
}

interface DesktopKeyPressContext {
  onKeyPressCallback: ((event: ComposerKeyPressEvent) => boolean) | undefined;
  submitOnEnter: boolean;
  sendShortcut: SendShortcut;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  disabled: boolean;
  handleAlternateSendAction: () => void;
  handleDefaultSendAction: () => void;
}

function handleDesktopKeyPressImpl(event: PromptKeyEvent, ctx: DesktopKeyPressContext): void {
  const { shiftKey, metaKey, ctrlKey, altKey } = event;

  if (ctx.onKeyPressCallback) {
    const handled = ctx.onKeyPressCallback({
      key: event.key,
      shiftKey,
      metaKey,
      ctrlKey,
      altKey,
      hasModifier: shiftKey || metaKey || ctrlKey || altKey,
      preventDefault: () => event.preventDefault(),
      input: event.snapshot,
    });
    if (handled) return;
  }

  if (event.key !== "Enter") return;

  const action = resolveMessageInputEnterAction({
    submitOnEnter: ctx.submitOnEnter,
    sendShortcut: ctx.sendShortcut,
    shiftKey,
    metaKey,
    ctrlKey,
    isAgentRunning: ctx.isAgentRunning,
    onQueue: ctx.onQueue,
  });
  if (action === null) return;

  if (ctx.isSubmitDisabled || ctx.isSubmitLoading || ctx.disabled) return;
  event.preventDefault();
  if (action === "alternate-send") {
    ctx.handleAlternateSendAction();
    return;
  }
  ctx.handleDefaultSendAction();
}

interface ComposerPasteArgs {
  documentKey: string;
  isConnected: boolean;
  isSubmitLoading: boolean;
  disabled: boolean;
  isDictating: boolean;
  isRealtimeVoiceForCurrentAgent: boolean;
  onPasteClipboardImages: ((files: readonly ClipboardImageFile[]) => void) | undefined;
  onAddImages: ((images: ImageAttachment[]) => void) | undefined;
  onPasteFiles: ((files: File[]) => void) | undefined;
  onPasteImages: ((files: readonly NativePastedFile[]) => void) | undefined;
}

function splitPastedFiles(files: PromptPaste["files"]): {
  blobs: File[];
  localFiles: NativePastedFile[];
} {
  const blobs: File[] = [];
  const localFiles: NativePastedFile[] = [];
  for (const pasted of files) {
    if (pasted.kind === "blob") blobs.push(pasted.file);
    else localFiles.push(pasted);
  }
  return { blobs, localFiles };
}

function tryPasteNonImageFiles({
  blobs,
  isConnected,
  isSubmitLoading,
  onPasteFiles,
}: {
  blobs: File[];
  isConnected: boolean;
  isSubmitLoading: boolean;
  onPasteFiles: ComposerPasteArgs["onPasteFiles"];
}): boolean {
  const otherFiles = blobs.filter((file) => !isRasterImageFile(file));
  const canPasteFiles =
    isConnected && !isSubmitLoading && onPasteFiles !== undefined && !getIsElectron();
  if (!canPasteFiles || otherFiles.length === 0) return false;
  onPasteFiles(otherFiles);
  return true;
}

function dispatchPastedImages({
  imageFiles,
  onPasteClipboardImages,
  onAddImages,
  pasteGenerationRef,
}: {
  imageFiles: ClipboardImageFile[];
  onPasteClipboardImages: ComposerPasteArgs["onPasteClipboardImages"];
  onAddImages: ComposerPasteArgs["onAddImages"];
  pasteGenerationRef: React.MutableRefObject<number>;
}): void {
  if (onPasteClipboardImages) {
    onPasteClipboardImages(imageFiles);
    return;
  }
  if (!onAddImages) return;
  const generation = pasteGenerationRef.current;
  void filesToImageAttachments(imageFiles)
    .then((pastedAttachments) => {
      if (generation !== pasteGenerationRef.current || pastedAttachments.length === 0) return;
      onAddImages(pastedAttachments);
      return;
    })
    .catch((error) => {
      console.error("[MessageInput] Failed to process pasted images:", error);
    });
}

/**
 * Turns pasted images and files into attachments and linked HTML into Markdown. Returns the text
 * the editor inserts, or null when the paste became attachments.
 */
function useComposerPaste(args: ComposerPasteArgs): (paste: PromptPaste) => string | null {
  const {
    documentKey,
    isConnected,
    isSubmitLoading,
    disabled,
    isDictating,
    isRealtimeVoiceForCurrentAgent,
    onPasteClipboardImages,
    onAddImages,
    onPasteFiles,
    onPasteImages,
  } = args;
  // Images are read asynchronously. A change to the composer's state or draft owner while they are
  // read, or unmounting, starts a new generation and drops the pending result.
  const pasteGenerationRef = useRef(0);
  useEffect(
    () => () => {
      pasteGenerationRef.current += 1;
    },
    [
      disabled,
      documentKey,
      isConnected,
      isDictating,
      isRealtimeVoiceForCurrentAgent,
      onAddImages,
      onPasteClipboardImages,
    ],
  );

  return useCallback(
    (paste: PromptPaste): string | null => {
      const { blobs, localFiles } = splitPastedFiles(paste.files);
      // The platform reads local files itself, so they arrive whatever the composer's state.
      if (localFiles.length > 0) onPasteImages?.(localFiles);

      if (disabled || isDictating || isRealtimeVoiceForCurrentAgent) return paste.text;

      const imageFiles = collectImageFiles(blobs);
      const didPasteFiles = tryPasteNonImageFiles({
        blobs,
        isConnected,
        isSubmitLoading,
        onPasteFiles,
      });

      if (imageFiles.length === 0) {
        if (didPasteFiles) return null;
        return convertLinkedPasteToMarkdown(paste.html, paste.text) ?? paste.text;
      }
      if (!isConnected || (!onPasteClipboardImages && !onAddImages)) {
        return didPasteFiles ? null : paste.text;
      }

      dispatchPastedImages({
        imageFiles,
        onPasteClipboardImages,
        onAddImages,
        pasteGenerationRef,
      });
      // Content copied with both text and an image keeps both. Other files handed to the
      // composer consume the paste, so their text stays out of the draft.
      return didPasteFiles ? null : paste.text || null;
    },
    [
      disabled,
      isConnected,
      isDictating,
      isRealtimeVoiceForCurrentAgent,
      isSubmitLoading,
      onAddImages,
      onPasteClipboardImages,
      onPasteFiles,
      onPasteImages,
    ],
  );
}

function useAutoFocusOnWebEffect(
  textInputRef: React.MutableRefObject<PromptEditorHandle | null>,
  autoFocus: boolean,
  autoFocusKey: string | undefined,
): void {
  useEffect(() => {
    if (!isWeb || !autoFocus) return;
    return focusWithRetries({
      focus: () => textInputRef.current?.focus(),
      isFocused: () => textInputRef.current?.isFocused() ?? false,
      deferInitialAttempt: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus, autoFocusKey]);
}

function MessageInputAutoFocus({
  enabled,
  autoFocusKey,
  textInputRef,
}: {
  enabled: boolean;
  autoFocusKey: string | undefined;
  textInputRef: React.MutableRefObject<PromptEditorHandle | null>;
}) {
  const { isPaneFocused } = useComposerKeyboardScope();
  useAutoFocusOnWebEffect(textInputRef, enabled && isPaneFocused, autoFocusKey);
  return null;
}

function MessageInputOverlay({
  showRealtimeOverlay,
  voice,
  onRealtimeVoiceStop,
}: {
  showRealtimeOverlay: boolean;
  voice:
    | {
        phase: string;
        interruptReply: () => void;
        isMuted: boolean;
        isVoiceSwitching: boolean;
        toggleMute: () => void;
      }
    | null
    | undefined;
  onRealtimeVoiceStop: () => void;
}) {
  if (showRealtimeOverlay && voice) {
    return (
      <RealtimeVoiceOverlay
        isPlaying={voice.phase === "playing"}
        onInterrupt={voice.interruptReply}
        isMuted={voice.isMuted}
        isSwitching={voice.isVoiceSwitching}
        isStarting={voice.phase === "starting"}
        onToggleMute={voice.toggleMute}
        onStop={onRealtimeVoiceStop}
      />
    );
  }
  return null;
}

const uiPromptAppearance = (theme: Theme): { appearance: PromptEditorAppearance } => ({
  appearance: promptAppearance(theme, theme.fontFamily.ui),
});
const monoPromptAppearance = (theme: Theme): { appearance: PromptEditorAppearance } => ({
  appearance: promptAppearance(theme, theme.fontFamily.mono),
});

function promptAppearance(theme: Theme, fontFamily: string): PromptEditorAppearance {
  return {
    fontFamily,
    fontSize: theme.fontSize.content,
    lineHeight: composerLineHeight(theme),
    textColor: theme.colors.foreground,
    placeholderColor: theme.colors.foregroundExtraMuted,
    caretColor: theme.colors.foreground,
    selectionColor: theme.colors.terminal.selectionBackground,
  };
}

const ThemedPromptEditor = withUnistyles(PromptEditor);

// The band the fullscreen glyph sits in is the editor's own trailing inset, so a tap anywhere in
// it (under the glyph, or where the glyph would be) is a tap on the editor: it focuses, shows the
// keyboard, and places the caret. Reserved whether or not the glyph shows, so text never reflows
// when it appears.
const FULLSCREEN_GLYPH_INSET = 36;

interface ComposerTextSurfaceProps {
  dictationCaret?: number;
  /** Changing it reloads `value` into the editor with a fresh undo history. */
  resetKey: string;
  /** Changing it shows `value` as another draft's document. */
  documentKey: string;
  readOnly: boolean;
  value: string;
  editorRef: React.Ref<PromptEditorHandle>;
  monospace: boolean;
  minHeight: number;
  maxHeight: number;
  readOnlyTextStyle: React.ComponentProps<typeof Text>["style"];
  placeholder: string;
  accessibilityLabel: string;
  onChangeText: (text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  editable: boolean;
  reserveEnter: boolean;
  onNativeSubmit?: () => void;
  onKeyPress: ((event: PromptKeyEvent) => void) | undefined;
  onSelectionChange: (selection: PromptSelection) => void;
  onPaste: (paste: PromptPaste) => string | null;
  onPasteError: (message: string) => void;
  fullscreen: boolean;
  compact: boolean;
  onRenderedLinesChange: (lines: number) => void;
  focusHintVisible: boolean;
  focusInputKeys: ShortcutChord | null | undefined;
  focusHintLabel: string;
  prompt: PromptLanguage | undefined;
}

function renderDictationPreview(props: ComposerTextSurfaceProps) {
  if (props.dictationCaret === undefined) return null;
  return (
    <DictationPreview
      text={props.value}
      caret={props.dictationCaret}
      minHeight={props.minHeight}
      maxHeight={props.maxHeight}
      textStyle={[
        styles.dictationPreviewText,
        props.monospace && styles.dictationPreviewTextMonospace,
      ]}
    />
  );
}

/**
 * The composer's content: an editable input, or static text when there is
 * nothing to type. Both sit in the same bordered surface, so read-only is a
 * state of this composer rather than a second one.
 */
function ComposerTextSurface(props: ComposerTextSurfaceProps): React.ReactElement {
  const { isActiveComposer } = useComposerKeyboardScope();
  const { focusHintLabel, focusHintVisible, focusInputKeys } = props;
  const [focusHintLayout, setFocusHintLayout] = useState<{ label: string; width: number }>();
  const handleFocusHintLayout = useCallback(
    (event: LayoutChangeEvent) => {
      setFocusHintLayout({ label: focusHintLabel, width: event.nativeEvent.layout.width });
    },
    [focusHintLabel],
  );
  const shouldShowFocusHint =
    isActiveComposer &&
    focusHintVisible &&
    Boolean(focusInputKeys) &&
    focusHintLabel.trim().length > 0;
  const focusHintWidth =
    shouldShowFocusHint && focusHintLayout?.label === focusHintLabel
      ? focusHintLayout.width
      : undefined;
  // Make room for the hint in the same render that reveals it.
  const trailingInset =
    focusHintWidth ?? (props.compact && !props.fullscreen ? FULLSCREEN_GLYPH_INSET : 0);
  const dictationPreview = renderDictationPreview(props);
  if (props.readOnly) {
    return (
      <View style={styles.textInputScrollWrapper}>
        <Text style={props.readOnlyTextStyle} testID="composer-readonly-content">
          {props.value}
        </Text>
      </View>
    );
  }
  const editorNode = (
    <ThemedPromptEditor
      ref={props.editorRef}
      uniProps={props.monospace ? monoPromptAppearance : uiPromptAppearance}
      initialText={props.value}
      resetKey={props.resetKey}
      documentKey={props.documentKey}
      placeholder={props.placeholder}
      accessibilityLabel={props.accessibilityLabel}
      editable={props.editable}
      autoFocus={false}
      minHeight={props.minHeight}
      maxHeight={props.maxHeight}
      fullscreen={props.fullscreen}
      trailingInset={trailingInset}
      reserveEnter={props.reserveEnter}
      onNativeSubmit={props.onNativeSubmit}
      onChangeText={props.onChangeText}
      onSelectionChange={props.onSelectionChange}
      onKeyPress={props.onKeyPress}
      onPaste={props.onPaste}
      onPasteError={props.onPasteError}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onRenderedLinesChange={props.compact ? props.onRenderedLinesChange : undefined}
      prompt={props.prompt}
    />
  );
  return (
    <View style={[styles.textInputScrollWrapper, props.fullscreen && styles.fullscreenTextSurface]}>
      <View
        style={[
          props.fullscreen && styles.fullscreenTextSurface,
          dictationPreview && styles.previewedInput,
        ]}
      >
        {editorNode}
      </View>
      {dictationPreview}
      {shouldShowFocusHint ? (
        <Text
          key={focusHintLabel}
          style={[styles.focusHintText, focusHintWidth === undefined && styles.unmeasuredFocusHint]}
          pointerEvents="none"
          onLayout={handleFocusHintLayout}
        >
          {focusHintLabel}
        </Text>
      ) : null}
    </View>
  );
}

function preventPointerDownFocus(event: { preventDefault(): void }) {
  event.preventDefault();
}

const VoiceButtonTooltip = memo(function VoiceButtonTooltip({
  visible,
  recording,
  sourceHint,
  onVoicePress,
  isDictationStartEnabled,
  voiceButtonAccessibilityLabel,
  voiceButtonStyle,
  renderVoiceButtonIcon,
  voiceTooltipText,
  isRealtimeVoiceForCurrentAgent,
  voiceMuteToggleKeys,
  dictationToggleKeys,
}: {
  visible: boolean;
  recording: boolean;
  sourceHint?: string;
  onVoicePress: () => void;
  isDictationStartEnabled: boolean;
  voiceButtonAccessibilityLabel: string;
  voiceButtonStyle: React.ComponentProps<typeof TooltipTrigger>["style"];
  renderVoiceButtonIcon: (input: { hovered?: boolean }) => React.ReactElement;
  voiceTooltipText: string;
  isRealtimeVoiceForCurrentAgent: boolean;
  voiceMuteToggleKeys: ShortcutChord | null | undefined;
  dictationToggleKeys: ShortcutChord | null | undefined;
}) {
  const shortcut = isRealtimeVoiceForCurrentAgent ? voiceMuteToggleKeys : dictationToggleKeys;
  if (!visible) return null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        testID={recording ? "dictation-stop" : undefined}
        accessibilityHint={sourceHint}
        onPointerDown={isWeb ? preventPointerDownFocus : undefined}
        onPress={onVoicePress}
        disabled={!isDictationStartEnabled}
        accessibilityRole="button"
        accessibilityLabel={voiceButtonAccessibilityLabel}
        style={voiceButtonStyle}
        hitSlop={COMPOSER_ACTION_HIT_SLOP}
      >
        {renderVoiceButtonIcon}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <VoiceTooltipBody voiceTooltipText={voiceTooltipText} shortcut={shortcut} />
      </TooltipContent>
    </Tooltip>
  );
});

function SendButtonTooltip({
  shouldShow,
  canPressLoadingButton,
  onSubmitLoadingPress,
  onDefaultSendAction,
  onLongPressSend,
  isSendButtonDisabled,
  submitAccessibilityLabel,
  submitAccessibilityHint,
  sendButtonCombinedStyle,
  isSubmitLoading,
  submitIcon,
  submitLabel,
  submitButtonTestID,
  glyph,
  sendKeys,
  sendTooltipLabel,
}: {
  shouldShow: boolean;
  canPressLoadingButton: boolean;
  onSubmitLoadingPress: (() => void) | undefined;
  onDefaultSendAction: () => void;
  onLongPressSend: () => void;
  isSendButtonDisabled: boolean;
  submitAccessibilityLabel: string;
  submitAccessibilityHint: string | undefined;
  sendButtonCombinedStyle: React.ComponentProps<typeof TooltipTrigger>["style"];
  isSubmitLoading: boolean;
  submitIcon: "arrow" | "return";
  submitLabel: string | undefined;
  submitButtonTestID: string | undefined;
  glyph: ToolbarGlyph;
  sendKeys: ShortcutChord | null | undefined;
  sendTooltipLabel: string;
}) {
  if (!shouldShow) return null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={canPressLoadingButton ? onSubmitLoadingPress : onDefaultSendAction}
        onLongPress={canPressLoadingButton ? undefined : onLongPressSend}
        disabled={isSendButtonDisabled}
        accessibilityLabel={submitAccessibilityLabel}
        accessibilityHint={submitAccessibilityHint}
        accessibilityRole="button"
        testID={submitButtonTestID}
        style={sendButtonCombinedStyle}
        hitSlop={COMPOSER_PRIMARY_HIT_SLOP}
      >
        <View
          style={[
            submitLabel ? styles.sendButtonDiscLabeled : styles.sendButtonDisc,
            isSendButtonDisabled && styles.sendButtonDiscIdle,
          ]}
        >
          <SendButtonContent
            isSubmitLoading={isSubmitLoading}
            submitIcon={submitIcon}
            submitLabel={submitLabel}
            glyph={glyph}
            isIdle={isSendButtonDisabled}
          />
        </View>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <SendTooltipBody label={sendTooltipLabel} sendKeys={sendKeys} />
      </TooltipContent>
    </Tooltip>
  );
}

type PrimaryActionKind = "send" | "active" | "voiceMode" | "none";

function hasSendableComposerContent(input: {
  hasText: boolean;
  attachments: readonly ComposerAttachment[];
  hasExternalContent: boolean;
}): boolean {
  return input.hasText || input.attachments.length > 0 || input.hasExternalContent;
}

function resolvePrimaryActionKind(input: {
  hasSendableContent: boolean;
  allowEmptySubmit: boolean;
  isAgentRunning: boolean;
  isSubmitLoading: boolean;
  offersVoiceMode: boolean;
}): PrimaryActionKind {
  if (input.hasSendableContent || input.allowEmptySubmit) return "send";
  if (input.isAgentRunning) return "active";
  if (input.isSubmitLoading) return "send";
  return input.offersVoiceMode ? "voiceMode" : "none";
}

function resolvePrimaryActionSlotContent(
  kind: PrimaryActionKind,
  activeActionContent: React.ReactNode,
  voiceModeContent: React.ReactNode,
): React.ReactNode {
  if (kind === "active") return activeActionContent;
  if (kind === "voiceMode") return voiceModeContent;
  return null;
}

const PrimaryAction = memo(function PrimaryAction({
  isSend,
  slotContent,
  ...sendButtonProps
}: {
  isSend: boolean;
  slotContent: React.ReactNode;
} & React.ComponentProps<typeof SendButtonTooltip>) {
  if (isSend) return <SendButtonTooltip {...sendButtonProps} />;
  return slotContent;
});
interface ToggleRealtimeVoiceContext {
  voice:
    | {
        isVoiceSwitching: boolean;
        isVoiceModeForAgent: (serverId: string, agentId: string) => boolean;
        startVoice: (serverId: string, agentId: string) => Promise<unknown>;
      }
    | null
    | undefined;
  voiceServerId: string | undefined;
  voiceAgentId: string | undefined;
  isConnected: boolean;
  disabled: boolean;
  isAgentRunning: boolean;
  handleStopRealtimeVoice: () => Promise<unknown> | void;
  toast: { error: (msg: string) => void };
  interruptBeforeVoiceMessage: string;
  exitFullscreen: () => void;
}

function toggleRealtimeVoiceImpl(ctx: ToggleRealtimeVoiceContext): void {
  if (!ctx.voice || !ctx.voiceServerId || !ctx.voiceAgentId || !ctx.isConnected || ctx.disabled) {
    return;
  }
  if (ctx.voice.isVoiceSwitching) return;
  if (ctx.voice.isVoiceModeForAgent(ctx.voiceServerId, ctx.voiceAgentId)) {
    void ctx.handleStopRealtimeVoice();
    return;
  }
  if (ctx.isAgentRunning) {
    ctx.toast.error(ctx.interruptBeforeVoiceMessage);
    return;
  }
  ctx.exitFullscreen();
  void ctx.voice.startVoice(ctx.voiceServerId, ctx.voiceAgentId).catch((error) => {
    console.error("[MessageInput] Failed to start realtime voice", error);
    const message = extractErrorMessage(error);
    if (message && message.trim().length > 0) {
      ctx.toast.error(message);
    }
  });
}

interface VoicePressContext {
  isRealtimeVoiceForCurrentAgent: boolean;
  voice: { toggleMute: () => void } | null | undefined;
  isDictating: boolean;
  cancelDictation: () => Promise<void> | void;
  startDictationIfAvailable: () => Promise<void>;
}

async function handleVoicePressImpl(ctx: VoicePressContext): Promise<void> {
  if (ctx.isRealtimeVoiceForCurrentAgent && ctx.voice) {
    ctx.voice.toggleMute();
    return;
  }
  if (ctx.isDictating) {
    await ctx.cancelDictation();
    return;
  }
  await ctx.startDictationIfAvailable();
}

interface SendMessageContext {
  value: string;
  attachments: ComposerAttachment[];
  hasExternalContent: boolean;
  allowEmptySubmit: boolean;
  cwd: string;
  isAgentRunning: boolean;
  onSubmit: (payload: MessagePayload) => void;
  exitFullscreen: () => void;
}

function sendMessageImpl(ctx: SendMessageContext): void {
  const trimmed = ctx.value.trim();
  if (
    !trimmed &&
    ctx.attachments.length === 0 &&
    !ctx.hasExternalContent &&
    !ctx.allowEmptySubmit
  ) {
    return;
  }
  ctx.exitFullscreen();
  ctx.onSubmit({
    text: trimmed,
    attachments: ctx.attachments,
    cwd: ctx.cwd,
    forceSend: ctx.isAgentRunning || undefined,
  });
}

interface QueueMessageContext {
  value: string;
  attachments: ComposerAttachment[];
  hasExternalContent: boolean;
  cwd: string;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  replaceText: (text: string) => void;
  exitFullscreen: () => void;
}

function queueMessageImpl(ctx: QueueMessageContext): void {
  if (!ctx.onQueue) return;
  const trimmed = ctx.value.trim();
  if (!trimmed && ctx.attachments.length === 0 && !ctx.hasExternalContent) return;
  ctx.exitFullscreen();
  ctx.onQueue({ text: trimmed, attachments: ctx.attachments, cwd: ctx.cwd });
  ctx.replaceText("");
}

function computeIsRealtimeVoiceForAgent(
  voice: { isVoiceModeForAgent: (serverId: string, agentId: string) => boolean } | null | undefined,
  voiceServerId: string | undefined,
  voiceAgentId: string | undefined,
): boolean {
  if (!voice || !voiceServerId || !voiceAgentId) return false;
  return voice.isVoiceModeForAgent(voiceServerId, voiceAgentId);
}

function computeShouldShowDictationOverlay(
  isDictating: boolean,
  isDictationProcessing: boolean,
  dictationStatus: React.ComponentProps<typeof DictationControls>["status"],
): boolean {
  return isDictating || isDictationProcessing || awaitsDictationDecision(dictationStatus);
}

function computeIsDictationStartEnabled(
  isReadyForDictation: boolean | undefined,
  disabled: boolean,
  isLocalDictation = false,
): boolean {
  return (isLocalDictation || isReadyForDictation !== false) && !disabled;
}

function resolveMaxInputHeight(windowHeight: number, compact: boolean): number {
  if (compact) return DEFAULT_MAX_INPUT_HEIGHT;
  if (!Number.isFinite(windowHeight) || windowHeight <= 0) return DEFAULT_MAX_INPUT_HEIGHT;
  return Math.max(DEFAULT_MAX_INPUT_HEIGHT, Math.floor(windowHeight * MAX_INPUT_VIEWPORT_RATIO));
}

interface SendButtonStateInput {
  disabled: boolean;
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  onSubmitLoadingPress: (() => void) | undefined;
  defaultSendBehavior: "interrupt" | "steer" | "queue";
  isAgentRunning: boolean;
}

interface SendButtonStateOutput {
  canPressLoadingButton: boolean;
  isSendButtonDisabled: boolean;
  defaultActionQueues: boolean;
}

function computeSendButtonState(input: SendButtonStateInput): SendButtonStateOutput {
  const canPressLoadingButton =
    input.isSubmitLoading && typeof input.onSubmitLoadingPress === "function";
  const isSendButtonDisabled =
    input.disabled || (!canPressLoadingButton && (input.isSubmitDisabled || input.isSubmitLoading));
  const defaultActionQueues = input.defaultSendBehavior === "queue" && input.isAgentRunning;
  return { canPressLoadingButton, isSendButtonDisabled, defaultActionQueues };
}

interface ResolvedMessageInputProps {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: (payload: MessagePayload) => void;
  hasExternalContent: boolean;
  allowEmptySubmit: boolean;
  submitButtonAccessibilityLabel: string | undefined;
  submitButtonTestID: string | undefined;
  submitIcon: "arrow" | "return";
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  preserveTextOnSubmit: boolean;
  attachments: ComposerAttachment[];
  cwd: string;
  getAttachmentMenuItems: () => AttachmentMenuItem[];
  onAttachButtonRef: ((node: View | null) => void) | undefined;
  onPasteClipboardImages: ((files: readonly ClipboardImageFile[]) => void) | undefined;
  onAddImages: ((images: ImageAttachment[]) => void) | undefined;
  onPasteFiles: ((files: File[]) => void) | undefined;
  onPasteImages: ((files: readonly NativePastedFile[]) => void) | undefined;
  client: DaemonClient | null;
  isReadyForDictation: boolean | undefined;
  placeholder: string | undefined;
  autoFocus: boolean;
  autoFocusKey: string | undefined;
  disabled: boolean;
  leftContent: React.ReactNode;
  beforeVoiceContent: React.ReactNode;
  voiceModeContent: React.ReactNode;
  activeActionContent: React.ReactNode;
  voiceServerId: string | undefined;
  voiceAgentId: string | undefined;
  isAgentRunning: boolean;
  defaultSendBehavior: "interrupt" | "steer" | "queue";
  sendShortcut: SendShortcut;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  onSubmitLoadingPress: (() => void) | undefined;
  onKeyPressCallback: ((event: ComposerKeyPressEvent) => boolean) | undefined;
  onSelectionChangeCallback: ((selection: { start: number; end: number }) => void) | undefined;
  onFocusChange: ((focused: boolean) => void) | undefined;
  onHeightChange: ((height: number) => void) | undefined;
  inputWrapperStyle: import("react-native").ViewStyle | undefined;
  attachmentSlot: React.ReactNode;
  inputMode: ComposerInputMode;
  readOnly: boolean;
  textReplacement: TextReplacement;
  submitLabel: string | undefined;
  prompt: PromptLanguage | undefined;
}

function resolveMessageInputProps(props: MessageInputProps): ResolvedMessageInputProps {
  return {
    value: props.value,
    onChangeText: props.onChangeText,
    onSubmit: props.onSubmit,
    hasExternalContent: props.hasExternalContent ?? false,
    allowEmptySubmit: props.allowEmptySubmit ?? false,
    submitButtonAccessibilityLabel: props.submitButtonAccessibilityLabel,
    submitButtonTestID: props.submitButtonTestID,
    submitIcon: props.submitIcon ?? "arrow",
    isSubmitDisabled: props.isSubmitDisabled ?? false,
    isSubmitLoading: props.isSubmitLoading ?? false,
    preserveTextOnSubmit: props.preserveTextOnSubmit ?? false,
    attachments: props.attachments,
    cwd: props.cwd,
    getAttachmentMenuItems: props.getAttachmentMenuItems,
    onAttachButtonRef: props.onAttachButtonRef,
    onPasteClipboardImages: props.onPasteClipboardImages,
    onAddImages: props.onAddImages,
    onPasteFiles: props.onPasteFiles,
    onPasteImages: props.onPasteImages,
    client: props.client,
    isReadyForDictation: props.isReadyForDictation,
    placeholder: props.placeholder,
    autoFocus: props.autoFocus ?? false,
    autoFocusKey: props.autoFocusKey,
    disabled: props.disabled ?? false,
    leftContent: props.leftContent,
    beforeVoiceContent: props.beforeVoiceContent,
    voiceModeContent: props.voiceModeContent,
    activeActionContent: props.activeActionContent,
    voiceServerId: props.voiceServerId,
    voiceAgentId: props.voiceAgentId,
    isAgentRunning: props.isAgentRunning ?? false,
    defaultSendBehavior: props.defaultSendBehavior,
    sendShortcut: props.sendShortcut,
    onQueue: props.onQueue,
    onSubmitLoadingPress: props.onSubmitLoadingPress,
    onKeyPressCallback: props.onKeyPress,
    onSelectionChangeCallback: props.onSelectionChange,
    onFocusChange: props.onFocusChange,
    onHeightChange: props.onHeightChange,
    inputWrapperStyle: props.inputWrapperStyle,
    attachmentSlot: props.attachmentSlot,
    inputMode: props.inputMode ?? "chat",
    readOnly: props.readOnly ?? false,
    textReplacement: props.textReplacement,
    submitLabel: props.submitLabel,
    prompt: props.prompt,
  };
}

function extractErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

/**
 * Send that stands in for the trailing disc, in fullscreen or while there is nothing to send, is
 * disabled until there is content.
 */
function resolvePresentationSendDisabled(input: {
  standsIn: boolean;
  disabled: boolean;
  hasText: boolean;
  attachments: ComposerAttachment[];
  hasExternalContent: boolean;
  allowEmpty: boolean;
}): boolean {
  return (
    input.disabled || (input.standsIn && !input.allowEmpty && !hasSendableComposerContent(input))
  );
}

function shouldShowFullscreenControl(
  compact: boolean,
  readOnly: boolean,
  overlayVisible: boolean,
  renderedLines: number,
) {
  return compact && !readOnly && !overlayVisible && renderedLines > 2;
}

function resolveRootContainerStyle(isFullscreen: boolean, isCompact: boolean) {
  if (isFullscreen) return styles.fullscreenContainer;
  return [styles.container, Platform.OS === "ios" && isCompact && styles.inputWrapperCompact];
}

function resolvePresentedActionState(
  isFullscreen: boolean,
  primaryActionKind: PrimaryActionKind,
): { sendStandsIn: boolean; presentedActionKind: PrimaryActionKind } {
  const sendStandsIn = isFullscreen || primaryActionKind === "none";
  return { sendStandsIn, presentedActionKind: sendStandsIn ? "send" : primaryActionKind };
}

function buildInputWrapperCombinedStyle({
  isCompact,
  isFullscreen,
  readOnly,
  showFocusBorder,
  inputWrapperStyle,
  opacity,
}: {
  isCompact: boolean;
  isFullscreen: boolean;
  readOnly: boolean;
  showFocusBorder: boolean;
  inputWrapperStyle: MessageInputProps["inputWrapperStyle"];
  opacity: number;
}) {
  return [
    styles.inputWrapper,
    Platform.OS !== "ios" && isCompact && !isFullscreen && styles.inputWrapperCompact,
    readOnly && styles.inputWrapperReadOnly,
    showFocusBorder && styles.inputWrapperFocused,
    inputWrapperStyle,
    { opacity },
  ];
}

/** Trailing toolbar actions: inline dictation controls while recording, otherwise voice + primary action. */
function ToolbarRightActionSlot({
  showDictationOverlay,
  dictationSource,
  dictationDuration,
  isDictationProcessing,
  dictationStatus,
  onCancelRecording,
  onAcceptRecording,
  onAcceptAndSendRecording,
  onRetryFailedRecording,
  onDiscardFailedRecording,
  showVoice,
  onVoicePress,
  isDictationStartEnabled,
  voiceButtonAccessibilityLabel,
  voiceButtonStyle,
  renderVoiceButtonIcon,
  voiceTooltipText,
  isRealtimeVoiceForCurrentAgent,
  voiceMuteToggleKeys,
  dictationToggleKeys,
  sendButton,
}: {
  showDictationOverlay: boolean;
  dictationSource: "server" | "apple" | null;
  dictationDuration: number;
  isDictationProcessing: boolean;
  dictationStatus: React.ComponentProps<typeof DictationControls>["status"];
  onCancelRecording: () => void;
  onAcceptRecording: () => void;
  onAcceptAndSendRecording: () => void;
  onRetryFailedRecording: () => void;
  onDiscardFailedRecording: () => void;
  showVoice: boolean;
  onVoicePress: () => void;
  isDictationStartEnabled: boolean;
  voiceButtonAccessibilityLabel: string;
  voiceButtonStyle: React.ComponentProps<typeof VoiceButtonTooltip>["voiceButtonStyle"];
  renderVoiceButtonIcon: React.ComponentProps<typeof VoiceButtonTooltip>["renderVoiceButtonIcon"];
  voiceTooltipText: string;
  isRealtimeVoiceForCurrentAgent: boolean;
  voiceMuteToggleKeys: ShortcutChord | null | undefined;
  dictationToggleKeys: ShortcutChord | null | undefined;
  sendButton: React.ReactNode;
}) {
  const { t } = useTranslation();
  const sourceHint =
    dictationSource &&
    t(dictationSource === "apple" ? "speechSettings.appleLocal" : "speechSettings.hostRecognition");
  const micLabel = showDictationOverlay
    ? t("message.dictation.insert")
    : voiceButtonAccessibilityLabel;
  return (
    <DictationControls
      active={showDictationOverlay}
      sendButton={sendButton}
      duration={dictationDuration}
      status={dictationStatus}
      onCancel={onCancelRecording}
      onAcceptAndSend={onAcceptAndSendRecording}
      onRetry={onRetryFailedRecording}
      onDiscard={onDiscardFailedRecording}
    >
      <VoiceButtonTooltip
        visible={showVoice || showDictationOverlay}
        recording={showDictationOverlay}
        onVoicePress={showDictationOverlay ? onAcceptRecording : onVoicePress}
        isDictationStartEnabled={
          showDictationOverlay ? !isDictationProcessing : isDictationStartEnabled
        }
        voiceButtonAccessibilityLabel={micLabel}
        sourceHint={sourceHint ?? undefined}
        voiceButtonStyle={voiceButtonStyle}
        renderVoiceButtonIcon={renderVoiceButtonIcon}
        voiceTooltipText={showDictationOverlay ? micLabel : voiceTooltipText}
        isRealtimeVoiceForCurrentAgent={isRealtimeVoiceForCurrentAgent}
        voiceMuteToggleKeys={voiceMuteToggleKeys}
        dictationToggleKeys={dictationToggleKeys}
      />
    </DictationControls>
  );
}

function shouldShowInputFocusBorder(
  focused: boolean,
  readOnly: boolean,
  disabled?: boolean,
): boolean {
  return focused && !readOnly && !disabled;
}

export const MessageInput = forwardRef<MessageInputRef, MessageInputProps>(
  function MessageInput(props, ref) {
    const {
      value,
      onChangeText,
      onSubmit,
      hasExternalContent,
      allowEmptySubmit,
      submitButtonAccessibilityLabel,
      submitButtonTestID,
      submitIcon,
      isSubmitDisabled,
      isSubmitLoading,
      preserveTextOnSubmit,
      attachments,
      cwd,
      getAttachmentMenuItems,
      onAttachButtonRef,
      onPasteClipboardImages,
      onAddImages,
      onPasteFiles,
      onPasteImages,
      client,
      isReadyForDictation,
      placeholder,
      autoFocus,
      autoFocusKey,
      disabled,
      leftContent,
      beforeVoiceContent,
      voiceModeContent,
      activeActionContent,
      voiceServerId,
      voiceAgentId,
      isAgentRunning,
      defaultSendBehavior,
      sendShortcut,
      onQueue,
      onSubmitLoadingPress,
      onKeyPressCallback,
      onSelectionChangeCallback,
      onFocusChange,
      onHeightChange,
      inputWrapperStyle,
      attachmentSlot,
      inputMode,
      readOnly,
      textReplacement,
      submitLabel,
      prompt,
    } = resolveMessageInputProps(props);
    const { isPaneFocused } = useComposerKeyboardScope();
    const mode = resolveComposerInputMode(inputMode);
    const { t } = useTranslation();
    const isCompact = useIsCompactFormFactor();
    const { height: windowHeight } = useWindowDimensions();
    const editingSession = useComposerEditingSession(inputMode, props.editingSession);
    const isFullscreen = useComposerFullscreen(editingSession);
    const maxInputHeight = resolveMaxInputHeight(windowHeight, isCompact);
    const controlSizing = controlSizingForLayout(isCompact);
    const toolbarGlyph = toolbarGlyphsFor(controlSizing).icon;
    const voiceGlyphSize = TOOLBAR_VOICE_GLYPH_SIZES[controlSizing];
    const toast = useToast();
    const voice = useVoiceOptional();
    const voiceMuteToggleKeys = useShortcutKeys("paseo/message-input.voice-mute-toggle");
    const dictationToggleKeys = useShortcutKeys("paseo/message-input.dictation-toggle");
    const focusInputKeys = useShortcutKeys("paseo/message-input.focus");
    const layoutDeferral = useLayoutCommitDeferral();
    const [isInputFocused, setSessionInputFocused] = useKeyedState(editingSession, false);
    const { recordActivity: recordEditingActivity, finish: finishEditingActivity } =
      useEditingKeepAwake(isInputFocused && !disabled && !readOnly);
    useKeyboardFocusSurface("message-input", isInputFocused && isPaneFocused);
    // Web text is DOM-owned between deferred draft publications. The action button only needs
    // this boundary, so publish empty/non-empty transitions without rerendering for every key.
    const initialHasLiveText = value.trim().length > 0;
    const [liveTextPresence, setLiveTextPresence] = useState(() => ({
      replacementKey: textReplacement.key,
      hasLiveText: initialHasLiveText,
    }));
    const replacementHasLiveText = textReplacement.text.trim().length > 0;
    if (liveTextPresence.replacementKey !== textReplacement.key) {
      setLiveTextPresence({
        replacementKey: textReplacement.key,
        hasLiveText: replacementHasLiveText,
      });
    }
    const hasLiveText =
      liveTextPresence.replacementKey === textReplacement.key
        ? liveTextPresence.hasLiveText
        : replacementHasLiveText;
    const hasLiveTextRef = useRef(hasLiveText);
    hasLiveTextRef.current = hasLiveText;
    const rootRef = useRef<View | null>(null);
    const inputWrapperRef = useRef<View | null>(null);
    const textInputRef = useRef<PromptEditorHandle | null>(null);
    const isInputFocusedRef = useRef(false);
    const focusIntentRef = useRef(false);
    const valueRef = useRef(value);
    const selectionRef = useRef({ start: value.length, end: value.length });
    const paneFocusedRef = useRef(isPaneFocused);
    paneFocusedRef.current = isPaneFocused;
    const appliedTextReplacementKeyRef = useRef(textReplacement.key);
    const [promptResetKey, setPromptResetKey] = useState(textReplacement.key);
    const nextPromptResetKey = resolvePromptResetKey(promptResetKey, textReplacement);
    if (nextPromptResetKey !== promptResetKey) setPromptResetKey(nextPromptResetKey);
    // Counted per loaded text; the editor reports again for the next one.
    const [renderedLines, setRenderedLines] = useKeyedState(promptResetKey, 1);
    const updateLiveTextPresence = useCallback((text: string) => {
      const nextHasLiveText = text.trim().length > 0;
      if (hasLiveTextRef.current === nextHasLiveText) return;
      hasLiveTextRef.current = nextHasLiveText;
      setLiveTextPresence((current) =>
        current.hasLiveText === nextHasLiveText
          ? current
          : { replacementKey: current.replacementKey, hasLiveText: nextHasLiveText },
      );
    }, []);

    const readInputSnapshot = useCallback(
      () =>
        textInputRef.current?.getSnapshot() ?? {
          text: valueRef.current,
          selection: selectionRef.current,
        },
      [],
    );
    // The compact and desktop screens mount the editor in different trees, so a
    // viewport that crosses the breakpoint remounts it. The draft owner brings the
    // text back; the session brings the caret and focus intent back. On web the
    // owner may still hold an unpublished edit while the new editor mounts, so the
    // caret is placed now against the text on screen and again when the owner's
    // hydrated text arrives.
    const retainedSelectionRef = useRef<{ start: number; end: number } | null>(null);
    // A blurred or replaced input may never report the blur. Deferring focus observer sync during
    // a split workspace transition keeps Commit 1 free of SyncLane updates while local focus state
    // already reset for the incoming editingSession during render above.
    const cancelDeferredFocusSyncRef = useRef<(() => void) | null>(null);
    const scheduleFocusSync = useStableEvent((focused: boolean) => {
      cancelDeferredFocusSyncRef.current?.();
      cancelDeferredFocusSyncRef.current =
        applyOrDeferLayoutUpdate(layoutDeferral, () => {
          cancelDeferredFocusSyncRef.current = null;
          if (isInputFocusedRef.current !== focused) return;
          setSessionInputFocused(focused);
          onFocusChange?.(focused);
        }) ?? null;
    });

    const forgetInputFocus = useStableEvent(() => {
      if (!isInputFocusedRef.current) return;
      isInputFocusedRef.current = false;
      scheduleFocusSync(false);
    });
    const boundSessionRef = useRef(editingSession);
    useLayoutEffect(() => {
      // A mounted composer can move to another conversation. Focus and caret belong to the
      // session it left, which recorded them just before this.
      if (boundSessionRef.current !== editingSession) {
        boundSessionRef.current = editingSession;
        textInputRef.current?.blur();
        forgetInputFocus();
      }
      focusIntentRef.current = false;
      retainedSelectionRef.current = null;
      const retained = editingSession.takeEditor();
      if (retained) {
        const text = textInputRef.current?.getText() ?? valueRef.current;
        const selection = resolveRetainedSelection(retained.selection, text.length);
        retainedSelectionRef.current = retained.selection;
        selectionRef.current = selection;
        textInputRef.current?.setSelection(selection);
        if (retained.focused && hasFinePointer()) {
          focusIntentRef.current = true;
          if (paneFocusedRef.current) textInputRef.current?.focus();
        }
      }
      return () => {
        editingSession.retainEditor({
          selection: readInputSnapshot().selection,
          focused: isInputFocusedRef.current || focusIntentRef.current,
        });
      };
    }, [editingSession, forgetInputFocus, readInputSnapshot]);

    const exitFullscreen = useCallback(() => editingSession.setFullscreen(false), [editingSession]);
    const enterFullscreen = useCallback(() => editingSession.setFullscreen(true), [editingSession]);

    // The conversation sizes itself against the inline composer; fullscreen covers it.
    const handleComposerLayout = useCallback(
      (event: LayoutChangeEvent) => {
        if (!isFullscreen) onHeightChange?.(event.nativeEvent.layout.height);
      },
      [isFullscreen, onHeightChange],
    );

    const replaceText = useCallback(
      (nextText: string, selection?: PromptSelection, options?: PromptReplaceOptions) => {
        valueRef.current = nextText;
        updateLiveTextPresence(nextText);
        selectionRef.current = selection ?? { start: nextText.length, end: nextText.length };
        // Clearing the composer starts a fresh history, unless the caller asked for a step.
        if (nextText === "" && options?.undoable !== true) {
          finishEditingActivity();
          textInputRef.current?.reset();
        } else {
          textInputRef.current?.replaceText(nextText, selectionRef.current, options);
        }
        onChangeText(nextText);
        // iOS does not emit a selection event for a programmatic text replacement.
        onSelectionChangeCallback?.(selectionRef.current);
      },
      [finishEditingActivity, onChangeText, onSelectionChangeCallback, updateLiveTextPresence],
    );

    useLayoutEffect(
      () =>
        editingSession.attachEditor({
          getText: () => textInputRef.current?.getText() ?? valueRef.current,
          replaceText,
          focus: () => textInputRef.current?.focus(),
        }),
      [editingSession, replaceText],
    );

    useImperativeHandle(ref, () => ({
      focus: () => {
        textInputRef.current?.focus();
      },
      isFocused: () => textInputRef.current?.isFocused() ?? false,
      blur: () => {
        textInputRef.current?.blur();
      },
      getText: () => textInputRef.current?.getText() ?? valueRef.current,
      getInputSnapshot: readInputSnapshot,
      replaceText,
      setSelection: (selection) => {
        const text = textInputRef.current?.getText() ?? valueRef.current;
        const clamped = resolveRetainedSelection(selection, text.length);
        selectionRef.current = clamped;
        textInputRef.current?.setSelection(clamped);
      },
      runKeyboardAction: (action) =>
        runMessageInputKeyboardAction(action, {
          focusInput: () => textInputRef.current?.focus(),
          dictationDecision: awaitsDecision
            ? {
                retry: () => {
                  sendAfterTranscriptRef.current = false;
                  return retryFailedDictation();
                },
                discard: () => {
                  editAfterTranscriptRef.current = true;
                  discardFailedDictation();
                },
              }
            : null,
          isDictationRecording: isDictationActive,
          isDictationProcessing: isDictationProcessingActive,
          markTranscriptForSend: () => {
            sendAfterTranscriptRef.current = true;
          },
          confirmDictation,
          cancelDictation,
          startDictation: startDictationIfAvailable,
          toggleRealtimeVoice: handleToggleRealtimeVoiceShortcut,
          isRealtimeVoiceActive: isRealtimeVoiceForCurrentAgent,
          toggleRealtimeVoiceMute: () => voice?.toggleMute(),
        }),
    }));
    const sendAfterTranscriptRef = useRef(false);
    const editAfterTranscriptRef = useRef(false);
    const dictationOriginal = useRef<ComposerInputSnapshot | null>(null);
    const serverInfo = useSessionStore(
      useCallback(
        (state) => {
          if (!voiceServerId) {
            return null;
          }
          return state.sessions[voiceServerId]?.serverInfo ?? null;
        },
        [voiceServerId],
      ),
    );

    // Before paint: a composer that moved to another draft must not act on the last one's text.
    useLayoutEffect(() => {
      if (appliedTextReplacementKeyRef.current === textReplacement.key) return;
      dictationOriginal.current = null;
      appliedTextReplacementKeyRef.current = textReplacement.key;
      valueRef.current = textReplacement.text;
      // `hasLiveText` was already synchronized for `textReplacement.key` during render above, so
      // this layout effect does not schedule a SyncLane state update when switching drafts.
      const retainedSelection =
        textReplacement.kind === "replace" ? null : retainedSelectionRef.current;
      // Another draft's initial text is followed by its hydrated text, which needs the caret too.
      if (textReplacement.kind !== "initial") retainedSelectionRef.current = null;
      if (textReplacement.text === "" && textReplacement.kind !== "hydrated") {
        finishEditingActivity();
      }
      if (textReplacement.kind === "replace") {
        // Explicit rewrites keep `resetKey` stable for undo history, so the composer applies them
        // imperatively; draft loads (`initial`/`hydrated`) flow through PromptEditor's keys.
        if (textReplacement.text === "") {
          textInputRef.current?.reset();
        } else {
          textInputRef.current?.replaceText(textReplacement.text);
        }
      } else {
        // The editor holds this text with a fresh history, from its keys.
        const selection = retainedSelection
          ? resolveRetainedSelection(retainedSelection, textReplacement.text.length)
          : { start: textReplacement.text.length, end: textReplacement.text.length };
        selectionRef.current = selection;
        if (retainedSelection && textReplacement.text !== "") {
          textInputRef.current?.setSelection(selection);
        }
      }
    }, [finishEditingActivity, textReplacement]);

    const reportUnmountFocusLoss = useStableEvent(() => {
      cancelDeferredFocusSyncRef.current?.();
      cancelDeferredFocusSyncRef.current = null;
      onFocusChange?.(false);
    });
    useEffect(() => () => reportUnmountFocusLoss(), [reportUnmountFocusLoss]);

    const handleDictationTranscript = useCallback(
      (text: string, _meta: { requestId: string }) => {
        const autoSend = sendAfterTranscriptRef.current;
        sendAfterTranscriptRef.current = false;
        const original = dictationOriginal.current;
        dictationOriginal.current = null;
        if (!original) return;
        applyDictationTranscript(text, {
          original,
          isSubmitDisabled,
          defaultSendBehavior,
          isAgentRunning,
          onQueue,
          onSubmit,
          replaceText,
          attachments,
          cwd,
          autoSend,
        });
      },
      [
        replaceText,
        onSubmit,
        onQueue,
        attachments,
        cwd,
        isAgentRunning,
        defaultSendBehavior,
        isSubmitDisabled,
      ],
    );

    const voicePreference = useVoiceInputPreference();
    const { isAppleLocalDictation } = voicePreference;
    const dictationUnavailableMessage = isAppleLocalDictation
      ? null
      : resolveVoiceUnavailableMessage({
          serverInfo,
          mode: "dictation",
        });

    const canStartDictation = useCallback(
      () =>
        computeCanStartDictation({
          isReadyForDictation,
          disabled,
          dictationUnavailableMessage,
          isLocalDictation: isAppleLocalDictation,
        }),
      [disabled, dictationUnavailableMessage, isAppleLocalDictation, isReadyForDictation],
    );

    const isConnected = client?.isConnected ?? false;
    const isDictationStartEnabled = computeIsDictationStartEnabled(
      isReadyForDictation,
      disabled,
      isAppleLocalDictation,
    );

    const voiceTargetKey = buildComposerTargetKey(voiceServerId, voiceAgentId);
    useLayoutEffect(() => {
      sendAfterTranscriptRef.current = false;
    }, [voiceTargetKey]);

    const {
      isRecording: isDictating,
      isRecordingActive: isDictationActive,
      isProcessing: isDictationProcessing,
      isProcessingActive: isDictationProcessingActive,
      activeSource: dictationSource,
      partialTranscript,
      volume: dictationVolume,
      duration: dictationDuration,
      startError: dictationStartError,
      clearStartError: clearDictationStartError,
      status: dictationStatus,
      startDictation,
      cancelDictation,
      confirmDictation,
      retryFailedDictation,
      discardFailedDictation,
    } = useDictationWithToasts({
      targetKey: voiceTargetKey,
      client,
      onTranscript: handleDictationTranscript,
      canStart: canStartDictation,
      enableDuration: true,
    });
    useDictationKeepAwake(isDictating || isDictationProcessing);
    const onDictationBusyChange = props.onDictationBusyChange;
    useEffect(() => {
      onDictationBusyChange?.(isDictating || isDictationProcessing);
      return () => onDictationBusyChange?.(false);
    }, [isDictating, isDictationProcessing, onDictationBusyChange]);

    const isRealtimeVoiceForCurrentAgent = computeIsRealtimeVoiceForAgent(
      voice,
      voiceServerId,
      voiceAgentId,
    );
    const awaitsDecision = awaitsDictationDecision(dictationStatus);
    const showDictationOverlay = computeShouldShowDictationOverlay(
      isDictating,
      isDictationProcessing,
      dictationStatus,
    );
    const showRealtimeOverlay = isRealtimeVoiceForCurrentAgent;
    const showOverlay = showDictationOverlay || showRealtimeOverlay;
    const surfacePresentation = resolveComposerSurfacePresentation(
      showOverlay,
      showDictationOverlay,
    );

    const original = dictationOriginal.current;
    const preview = useMemo(
      () =>
        original && dictationStatus.kind !== "idle"
          ? insertDictationTranscript(original, partialTranscript)
          : null,
      [original, dictationStatus.kind, partialTranscript],
    );
    const showDictationText = useCallback((snapshot: ComposerInputSnapshot) => {
      const input = textInputRef.current;
      if (!input) return;
      input.replaceText(snapshot.text, snapshot.selection);
      selectionRef.current = snapshot.selection;
    }, []);
    useLayoutEffect(() => {
      if (preview) showDictationText(preview);
    }, [preview, showDictationText]);

    useLayoutEffect(() => {
      if (dictationStatus.kind === "failed" || dictationStatus.kind === "empty") {
        sendAfterTranscriptRef.current = false;
      }
      if (dictationStatus.kind !== "idle") return;
      sendAfterTranscriptRef.current = false;
      if (dictationOriginal.current) {
        showDictationText(dictationOriginal.current);
        dictationOriginal.current = null;
      }
      if (editAfterTranscriptRef.current) {
        editAfterTranscriptRef.current = false;
        if (!isWeb || document.activeElement === document.body || isInputFocusedRef.current) {
          textInputRef.current?.focus();
        }
      }
    }, [dictationStatus.kind, showDictationText]);

    // Restore prior editing focus after navigation only for fine pointers.
    // Restoring touch focus would reopen the software keyboard.
    // Read pointer capability when restoring, without making a pointer change itself
    // a focus trigger.
    useLayoutEffect(() => {
      const finePointer = hasFinePointer();
      if (!isPaneFocused && isWeb && !finePointer) {
        // Hiding a retained tab only blurs its editor after the browser renders.
        // A quick return before that frame would otherwise keep touch focus.
        textInputRef.current?.blur();
      } else if (isPaneFocused && focusIntentRef.current && finePointer) {
        textInputRef.current?.focus();
      }
    }, [isPaneFocused]);

    useLayoutEffect(() => {
      if (showDictationOverlay || !paneFocusedRef.current || !focusIntentRef.current) return;
      if (!isWeb || !hasFinePointer()) return;
      // Hiding the editor can leave focus on the document. Respect any new focus target.
      if (document.activeElement === document.body) {
        textInputRef.current?.focus();
      } else if (!isInputFocusedRef.current) {
        focusIntentRef.current = false;
      }
    }, [showDictationOverlay]);

    useEffect(() => {
      if (showRealtimeOverlay) {
        clearDictationStartError();
      }
    }, [showRealtimeOverlay, clearDictationStartError]);

    const startDictationIfAvailable = useCallback(async () => {
      clearDictationStartError();
      if (dictationUnavailableMessage) {
        toast.error(dictationUnavailableMessage);
        return;
      }
      if (dictationStatus.kind !== "idle" || !canStartDictation()) return;
      dictationOriginal.current ??= readInputSnapshot();
      exitFullscreen();
      await startDictation();
    }, [
      canStartDictation,
      clearDictationStartError,
      dictationStatus.kind,
      dictationUnavailableMessage,
      readInputSnapshot,
      startDictation,
      toast,
      exitFullscreen,
    ]);

    const handleVoicePress = useStableEvent(() =>
      handleVoicePressImpl({
        isRealtimeVoiceForCurrentAgent,
        voice,
        isDictating,
        cancelDictation,
        startDictationIfAvailable,
      }),
    );

    const handleAcceptRecording = useCallback(async () => {
      sendAfterTranscriptRef.current = false;
      editAfterTranscriptRef.current = true;
      await confirmDictation();
    }, [confirmDictation]);

    const handleAcceptAndSendRecording = useCallback(async () => {
      sendAfterTranscriptRef.current = true;
      await confirmDictation();
    }, [confirmDictation]);

    const handleRetryFailedRecording = useCallback(() => {
      void retryFailedDictation();
    }, [retryFailedDictation]);

    const handleStopRealtimeVoice = useCallback(async () => {
      try {
        await stopRealtimeVoice({
          voice,
          isRealtimeVoiceForCurrentAgent,
          isAgentRunning,
          client,
          voiceAgentId,
        });
      } catch (error) {
        console.error("[MessageInput] Failed to stop realtime voice", error);
        const message = extractErrorMessage(error);
        if (message && message.trim().length > 0) {
          toast.error(message);
        }
      }
    }, [client, isAgentRunning, isRealtimeVoiceForCurrentAgent, toast, voice, voiceAgentId]);

    const handleToggleRealtimeVoiceShortcut = useCallback(() => {
      toggleRealtimeVoiceImpl({
        voice,
        voiceServerId,
        voiceAgentId,
        isConnected,
        disabled,
        isAgentRunning,
        handleStopRealtimeVoice,
        toast,
        interruptBeforeVoiceMessage: t("composer.voice.interruptBeforeVoice"),
        exitFullscreen,
      });
    }, [
      disabled,
      handleStopRealtimeVoice,
      exitFullscreen,
      isAgentRunning,
      isConnected,
      t,
      toast,
      voice,
      voiceAgentId,
      voiceServerId,
    ]);

    const handleSendMessage = useCallback(() => {
      finishEditingActivity();
      const liveValue = textInputRef.current?.getText() ?? valueRef.current;
      if (!preserveTextOnSubmit) {
        updateLiveTextPresence("");
      }
      sendMessageImpl({
        value: liveValue,
        attachments,
        hasExternalContent,
        allowEmptySubmit,
        cwd,
        isAgentRunning,
        onSubmit,
        exitFullscreen,
      });
    }, [
      allowEmptySubmit,
      attachments,
      cwd,
      onSubmit,
      isAgentRunning,
      hasExternalContent,
      preserveTextOnSubmit,
      updateLiveTextPresence,
      exitFullscreen,
      finishEditingActivity,
    ]);

    const handleQueueMessage = useCallback(
      () =>
        queueMessageImpl({
          value: textInputRef.current?.getText() ?? valueRef.current,
          attachments,
          hasExternalContent,
          cwd,
          onQueue,
          replaceText,
          exitFullscreen,
        }),
      [attachments, cwd, hasExternalContent, onQueue, replaceText, exitFullscreen],
    );

    const handleDefaultSendAction = useStableEvent(() => {
      runDefaultSendAction({
        defaultSendBehavior,
        isAgentRunning,
        onQueue,
        handleSendMessage,
        handleQueueMessage,
      });
      if (hasFinePointer()) {
        textInputRef.current?.focus();
      }
    });

    const handleAlternateSendAction = useCallback(() => {
      runAlternateSendAction({
        defaultSendBehavior,
        isAgentRunning,
        onQueue,
        handleSendMessage,
        handleQueueMessage,
      });
    }, [defaultSendBehavior, isAgentRunning, handleSendMessage, handleQueueMessage, onQueue]);

    const alternateSendAction = resolveAlternateSendAction({
      defaultSendBehavior,
      isAgentRunning,
      onQueue,
    });

    const handleLongPressSend = useStableEvent(() => {
      if (alternateSendAction && supportsTouchHaptics) {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      }
      handleAlternateSendAction();
    });

    const handlePaste = useComposerPaste({
      documentKey: textReplacement.documentKey,
      isConnected,
      isSubmitLoading,
      disabled,
      isDictating,
      isRealtimeVoiceForCurrentAgent,
      onPasteClipboardImages,
      onAddImages,
      onPasteFiles,
      onPasteImages,
    });

    const handleSelectionChange = useCallback(
      (selection: PromptSelection) => {
        selectionRef.current = selection;
        onSelectionChangeCallback?.(selection);
      },
      [onSelectionChangeCallback],
    );

    const hasHardwareKeyboard = useHardwareKeyboardPresent();
    const shouldHandleKeyPress = supportsConfigurableComposerSendKeys;
    const shouldSubmitOnEnter = resolveShouldSubmitOnEnter({
      supportsConfigurableComposerSendKeys,
      hasHardwareKeyboard,
      isElectron: getIsElectron(),
    });
    const composerSubmitBehavior = resolveComposerSubmitBehavior(
      shouldSubmitOnEnter,
      sendShortcut,
      isWeb,
    );

    const handleDesktopKeyPress = useCallback(
      (event: PromptKeyEvent) => {
        handleDesktopKeyPressImpl(event, {
          onKeyPressCallback,
          submitOnEnter: shouldSubmitOnEnter,
          sendShortcut,
          isAgentRunning,
          onQueue,
          isSubmitDisabled,
          isSubmitLoading,
          disabled,
          handleAlternateSendAction,
          handleDefaultSendAction,
        });
      },
      [
        onKeyPressCallback,
        shouldSubmitOnEnter,
        sendShortcut,
        isAgentRunning,
        onQueue,
        isSubmitDisabled,
        isSubmitLoading,
        disabled,
        handleAlternateSendAction,
        handleDefaultSendAction,
      ],
    );

    const primaryActionKind = resolvePrimaryActionKind({
      hasSendableContent: hasSendableComposerContent({
        hasText: hasLiveText,
        attachments,
        hasExternalContent,
      }),
      allowEmptySubmit,
      isAgentRunning,
      isSubmitLoading,
      offersVoiceMode: voiceModeContent != null,
    });
    const { canPressLoadingButton, isSendButtonDisabled, defaultActionQueues } =
      computeSendButtonState({
        disabled,
        isSubmitDisabled,
        isSubmitLoading,
        onSubmitLoadingPress,
        defaultSendBehavior,
        isAgentRunning,
      });
    const handleNativeSubmit = useStableEvent(() => {
      if (
        disabled ||
        isSubmitDisabled ||
        isSubmitLoading ||
        isDictating ||
        isRealtimeVoiceForCurrentAgent
      ) {
        return;
      }
      handleDefaultSendAction();
    });
    const onNativeSubmit =
      hasSoftwareKeyboard && inputMode !== "terminal" ? handleNativeSubmit : undefined;
    useIosHardwareKeyboardSubmit({
      isEnabled:
        isInputFocused &&
        !isSendButtonDisabled &&
        (inputMode === "terminal" || shouldSubmitOnEnter),
      onSubmit: handleDefaultSendAction,
    });
    const submitAccessibilityLabel = resolveSubmitAccessibilityLabel({
      submitButtonAccessibilityLabel,
      canPressLoadingButton,
      defaultActionQueues,
      defaultSendBehavior,
      isAgentRunning,
      t,
    });
    const submitAccessibilityHint = resolveSubmitAccessibilityHint({
      canPressLoadingButton,
      alternateSendAction,
      t,
    });

    const idleSource = resolveIdleDictationSource(isRealtimeVoiceForCurrentAgent, voicePreference);
    const voiceButtonAccessibilityLabel = resolveVoiceAccessibilityLabel({
      isRealtimeVoiceForCurrentAgent,
      isMuted: Boolean(voice?.isMuted),
      isDictating,
      source: idleSource,
      t,
    });
    const voiceTooltipText = resolveVoiceTooltipText({
      isRealtimeVoiceForCurrentAgent,
      isMuted: Boolean(voice?.isMuted),
      t,
    });

    const sendTooltipLabel = resolveSendTooltipLabel({
      submitButtonAccessibilityLabel,
      defaultActionQueues,
      t,
    });

    const handleInputChange = useCallback(
      (nextValue: string) => {
        if (nextValue !== valueRef.current) {
          if (nextValue === "") finishEditingActivity();
          else recordEditingActivity();
        }
        valueRef.current = nextValue;
        updateLiveTextPresence(nextValue);
        onChangeText(nextValue);
      },
      [finishEditingActivity, recordEditingActivity, onChangeText, updateLiveTextPresence],
    );

    const handleInputFocus = useCallback(() => {
      focusIntentRef.current = true;
      isInputFocusedRef.current = true;
      scheduleFocusSync(true);
    }, [scheduleFocusSync]);

    const handleInputBlur = useCallback(() => {
      // Hiding the editor for dictation or pane navigation preserves focus intent.
      if (paneFocusedRef.current && !showDictationOverlay && dictationStatus.kind === "idle") {
        focusIntentRef.current = false;
      }
      isInputFocusedRef.current = false;
      scheduleFocusSync(false);
    }, [dictationStatus.kind, scheduleFocusSync, showDictationOverlay]);

    const handlePasteError = useCallback(
      (message: string) => {
        console.error("[MessageInput] Native paste failed:", message);
        toast.error(t("composer.errors.pasteImageFailed"));
      },
      [t, toast],
    );

    const attachButtonStyle = useCallback(
      ({ hovered, pressed }: { hovered?: boolean; pressed?: boolean }) => [
        styles.attachButton,
        Boolean(hovered || pressed) && styles.iconButtonHovered,
        (!isConnected || disabled) && styles.buttonDisabled,
      ],
      [isConnected, disabled],
    );

    const voiceButtonStyle = useCallback(
      ({ hovered, pressed }: { hovered?: boolean; pressed?: boolean }) => [
        styles.voiceButton,
        Boolean(hovered || pressed) && !isDictating && styles.iconButtonHovered,
        Boolean(pressed) && isDictating && styles.discPressed,
        !isDictationStartEnabled && styles.buttonDisabled,
      ],
      [isDictating, isDictationStartEnabled],
    );

    const handleRealtimeVoiceStop = useCallback(() => {
      void handleStopRealtimeVoice();
    }, [handleStopRealtimeVoice]);

    const showFocusBorder = shouldShowInputFocusBorder(isInputFocused, readOnly, disabled);
    const inputWrapperCombinedStyle = useMemo(
      () =>
        buildInputWrapperCombinedStyle({
          isCompact,
          isFullscreen,
          readOnly,
          showFocusBorder,
          inputWrapperStyle,
          opacity: surfacePresentation.input.opacity,
        }),
      [
        inputWrapperStyle,
        isCompact,
        isFullscreen,
        readOnly,
        showFocusBorder,
        surfacePresentation.input.opacity,
      ],
    );
    // Static content grows with its own text instead of the editor's height bounds.
    const readOnlyTextStyle = useMemo(
      () => [styles.readOnlyText, mode.isMonospace && styles.readOnlyTextMonospace],
      [mode.isMonospace],
    );
    // Fullscreen always shows Send; without content it is disabled, and looks it.
    // With nothing to send and no voice mode, a disabled Send holds the trailing disc so the row
    // does not shift when typing starts.
    const rootContainerStyle = useMemo(
      () => resolveRootContainerStyle(isFullscreen, isCompact),
      [isFullscreen, isCompact],
    );
    const { sendStandsIn, presentedActionKind } = resolvePresentedActionState(
      isFullscreen,
      primaryActionKind,
    );
    const isPresentedSendDisabled = resolvePresentationSendDisabled({
      standsIn: sendStandsIn,
      disabled: isSendButtonDisabled,
      hasText: hasLiveText,
      attachments,
      hasExternalContent,
      allowEmpty: allowEmptySubmit,
    });
    const sendButtonCombinedStyle = useCallback(
      ({ pressed }: { pressed?: boolean }) => [
        styles.sendButton,
        Boolean(pressed) && styles.discPressed,
        isPresentedSendDisabled && styles.buttonDisabled,
      ],
      [isPresentedSendDisabled],
    );
    const overlayContainerStyle = useMemo(
      () => [styles.overlayContainer, { opacity: surfacePresentation.overlay.opacity }],
      [surfacePresentation.overlay.opacity],
    );

    const renderAttachButtonIcon = useCallback(
      ({ hovered }: { hovered?: boolean }) => (
        <AttachButtonIcon
          hovered={Boolean(hovered)}
          onAttachButtonRef={onAttachButtonRef}
          glyph={toolbarGlyph}
        />
      ),
      [onAttachButtonRef, toolbarGlyph],
    );

    const micColor = listeningMicColor(dictationVolume);
    const renderVoiceButtonIcon = useCallback(
      ({ hovered }: { hovered?: boolean }) => (
        <VoiceButtonIcon
          hovered={Boolean(hovered)}
          source={idleSource && (dictationSource ?? idleSource)}
          recordingColor={showDictationOverlay ? micColor : undefined}
          isMutedRealtime={Boolean(isRealtimeVoiceForCurrentAgent && voice?.isMuted)}
          glyph={toolbarGlyph}
          voiceGlyphSize={voiceGlyphSize}
        />
      ),
      [
        isRealtimeVoiceForCurrentAgent,
        voice?.isMuted,
        toolbarGlyph,
        voiceGlyphSize,
        idleSource,
        dictationSource,
        showDictationOverlay,
        micColor,
      ],
    );

    const isSendPrimaryAction = presentedActionKind === "send";
    const primaryActionSlotContent = resolvePrimaryActionSlotContent(
      presentedActionKind,
      activeActionContent,
      voiceModeContent,
    );
    const sendButton = useMemo(
      () => (
        <PrimaryAction
          isSend={isSendPrimaryAction}
          slotContent={primaryActionSlotContent}
          shouldShow
          canPressLoadingButton={canPressLoadingButton}
          onSubmitLoadingPress={onSubmitLoadingPress}
          onDefaultSendAction={handleDefaultSendAction}
          onLongPressSend={handleLongPressSend}
          isSendButtonDisabled={isPresentedSendDisabled}
          submitAccessibilityLabel={submitAccessibilityLabel}
          submitAccessibilityHint={submitAccessibilityHint}
          sendButtonCombinedStyle={sendButtonCombinedStyle}
          isSubmitLoading={isSubmitLoading}
          submitIcon={submitIcon}
          submitLabel={submitLabel}
          submitButtonTestID={submitButtonTestID}
          glyph={toolbarGlyph}
          sendKeys={resolveSendKeys(sendShortcut)}
          sendTooltipLabel={sendTooltipLabel}
        />
      ),
      [
        isSendPrimaryAction,
        primaryActionSlotContent,
        canPressLoadingButton,
        onSubmitLoadingPress,
        handleDefaultSendAction,
        handleLongPressSend,
        isPresentedSendDisabled,
        submitAccessibilityLabel,
        submitAccessibilityHint,
        sendButtonCombinedStyle,
        isSubmitLoading,
        submitIcon,
        submitLabel,
        submitButtonTestID,
        toolbarGlyph,
        sendShortcut,
        sendTooltipLabel,
      ],
    );
    const textSurface = useMemo(
      () => (
        <RenderProfile id="ComposerTextSurface">
          <ComposerTextSurface
            readOnly={readOnly}
            value={
              readOnly
                ? value
                : (preview?.text ??
                  resolveComposerSurfaceText(
                    valueRef.current,
                    textReplacement,
                    appliedTextReplacementKeyRef.current,
                  ))
            }
            dictationCaret={
              dictationStatus.kind === "recording" && preview ? preview.selection.start : undefined
            }
            resetKey={nextPromptResetKey}
            documentKey={textReplacement.documentKey}
            editorRef={textInputRef}
            monospace={mode.isMonospace}
            minHeight={MIN_INPUT_HEIGHT}
            maxHeight={maxInputHeight}
            readOnlyTextStyle={readOnlyTextStyle}
            placeholder={placeholder ?? t("composer.placeholders.fallback")}
            accessibilityLabel={t(mode.accessibilityLabelKey)}
            onChangeText={handleInputChange}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            editable={
              dictationStatus.kind === "idle" && !isRealtimeVoiceForCurrentAgent && !disabled
            }
            reserveEnter={composerSubmitBehavior === "submit"}
            onNativeSubmit={onNativeSubmit}
            onKeyPress={shouldHandleKeyPress ? handleDesktopKeyPress : undefined}
            onSelectionChange={handleSelectionChange}
            onPaste={handlePaste}
            onPasteError={handlePasteError}
            fullscreen={isFullscreen}
            compact={isCompact}
            onRenderedLinesChange={setRenderedLines}
            prompt={prompt}
            focusHintVisible={
              !isFullscreen &&
              supportsConfigurableComposerSendKeys &&
              !isInputFocused &&
              !hasLiveText &&
              !showDictationOverlay
            }
            focusInputKeys={focusInputKeys}
            focusHintLabel={t("composer.input.focusHint", {
              shortcut: focusInputKeys ? formatShortcut(focusInputKeys[0], getShortcutOs()) : "",
            })}
          />
        </RenderProfile>
      ),
      [
        readOnly,
        value,
        preview,
        textReplacement,
        dictationStatus.kind,
        nextPromptResetKey,
        mode.isMonospace,
        maxInputHeight,
        readOnlyTextStyle,
        placeholder,
        t,
        mode.accessibilityLabelKey,
        handleInputChange,
        handleInputFocus,
        handleInputBlur,
        isRealtimeVoiceForCurrentAgent,
        disabled,
        composerSubmitBehavior,
        onNativeSubmit,
        shouldHandleKeyPress,
        handleDesktopKeyPress,
        handleSelectionChange,
        handlePaste,
        handlePasteError,
        isFullscreen,
        isCompact,
        isInputFocused,
        hasLiveText,
        showDictationOverlay,
        focusInputKeys,
        prompt,
        setRenderedLines,
      ],
    );
    const leadingEdge = resolveComposerLeadingEdge({
      showsAttach: mode.showAttachments,
      showsAgentControls: leftContent != null,
    });
    // The trailing control is always a disc: voice mode, then Send or Stop.
    const trailingEdge = "disc";
    const buttonRowStyle = useMemo(
      () => [
        styles.buttonRow,
        {
          marginLeft: -composerToolbarOverhang(leadingEdge, controlSizing),
          marginRight: -composerToolbarOverhang(trailingEdge, controlSizing),
        },
      ],
      [controlSizing, leadingEdge, trailingEdge],
    );
    const toolbar = useMemo(
      () => (
        <>
          {!isFullscreen && !showOverlay && dictationStartError ? (
            <Text accessibilityRole="alert" style={styles.dictationStartError}>
              {t(`message.dictation.${dictationStartError}`)}
            </Text>
          ) : null}
          <View style={isFullscreen ? styles.hiddenToolbar : buttonRowStyle}>
            {/* Toolbar left: attachment button + agent controls */}
            <View style={styles.leftButtonGroup}>
              {!isFullscreen && (
                <AttachmentDropdown
                  visible={mode.showAttachments}
                  isConnected={isConnected}
                  disabled={disabled}
                  attachButtonStyle={attachButtonStyle}
                  renderAttachButtonIcon={renderAttachButtonIcon}
                  getAttachmentMenuItems={getAttachmentMenuItems}
                  addAttachmentLabel={t("composer.input.addAttachment")}
                />
              )}
              {leftContent}
            </View>

            {/* Right: dictation, then the trailing action (voice mode, send or stop) */}
            {!isFullscreen && (
              <View style={styles.rightButtonGroup}>
                {!showDictationOverlay && beforeVoiceContent}
                <ToolbarRightActionSlot
                  showDictationOverlay={showDictationOverlay}
                  dictationSource={dictationSource}
                  dictationDuration={dictationDuration}
                  isDictationProcessing={isDictationProcessing}
                  dictationStatus={dictationStatus}
                  onCancelRecording={cancelDictation}
                  onAcceptRecording={handleAcceptRecording}
                  onAcceptAndSendRecording={handleAcceptAndSendRecording}
                  onRetryFailedRecording={handleRetryFailedRecording}
                  onDiscardFailedRecording={discardFailedDictation}
                  showVoice={mode.showVoice}
                  onVoicePress={handleVoicePress}
                  isDictationStartEnabled={isDictationStartEnabled}
                  voiceButtonAccessibilityLabel={voiceButtonAccessibilityLabel}
                  voiceButtonStyle={voiceButtonStyle}
                  renderVoiceButtonIcon={renderVoiceButtonIcon}
                  voiceTooltipText={voiceTooltipText}
                  isRealtimeVoiceForCurrentAgent={isRealtimeVoiceForCurrentAgent}
                  voiceMuteToggleKeys={voiceMuteToggleKeys}
                  dictationToggleKeys={dictationToggleKeys}
                  sendButton={sendButton}
                />
              </View>
            )}
          </View>
        </>
      ),
      [
        buttonRowStyle,
        isFullscreen,
        mode.showAttachments,
        isConnected,
        disabled,
        attachButtonStyle,
        renderAttachButtonIcon,
        getAttachmentMenuItems,
        t,
        leftContent,
        beforeVoiceContent,
        mode.showVoice,
        showOverlay,
        dictationStartError,
        handleVoicePress,
        isDictationStartEnabled,
        voiceButtonAccessibilityLabel,
        voiceButtonStyle,
        renderVoiceButtonIcon,
        voiceTooltipText,
        isRealtimeVoiceForCurrentAgent,
        voiceMuteToggleKeys,
        dictationToggleKeys,
        sendButton,
        showDictationOverlay,
        dictationSource,
        dictationDuration,
        isDictationProcessing,
        dictationStatus,
        cancelDictation,
        handleAcceptRecording,
        handleAcceptAndSendRecording,
        handleRetryFailedRecording,
        discardFailedDictation,
      ],
    );
    const voiceOverlay = useMemo(
      () =>
        showRealtimeOverlay ? (
          <View
            style={overlayContainerStyle}
            pointerEvents={surfacePresentation.overlay.pointerEvents}
          >
            <MessageInputOverlay
              showRealtimeOverlay={showRealtimeOverlay}
              voice={voice}
              onRealtimeVoiceStop={handleRealtimeVoiceStop}
            />
          </View>
        ) : null,
      [
        overlayContainerStyle,
        surfacePresentation.overlay.pointerEvents,
        showRealtimeOverlay,
        voice,
        handleRealtimeVoiceStop,
      ],
    );
    return (
      <View
        ref={rootRef}
        style={rootContainerStyle}
        testID="message-input-root"
        // The editor's native parent is its nearest stacking-context ancestor. Inline
        // iOS styles here (shadow) and on the input wrapper (clipping) form one and the
        // fullscreen styles do not, so without these the toggle re-parents the editor
        // and UIKit drops its focus and keyboard.
        collapsable={false}
        onLayout={handleComposerLayout}
      >
        <MessageInputAutoFocus
          enabled={autoFocus}
          autoFocusKey={autoFocusKey}
          textInputRef={textInputRef}
        />
        <RealtimeVoiceStatus visible={showRealtimeOverlay} snapshot={voice} />
        <ComposerInputPresentation
          fullscreen={isFullscreen}
          controlSizing={controlSizing}
          surface={textSurface}
          toolbar={toolbar}
          send={sendButton}
          error={props.submissionError}
          onExit={exitFullscreen}
          inputWrapperRef={inputWrapperRef}
          inputWrapperStyle={inputWrapperCombinedStyle}
          inputPointerEvents={surfacePresentation.input.pointerEvents}
          showFrame={!showRealtimeOverlay}
          attachmentSlot={attachmentSlot}
          showFullscreenButton={shouldShowFullscreenControl(
            isCompact,
            readOnly,
            showOverlay,
            renderedLines,
          )}
          onEnter={enterFullscreen}
          overlay={voiceOverlay}
        />
      </View>
    );
  },
);

const styles = StyleSheet.create((theme: Theme) => ({
  container: {
    flexShrink: 1,
    position: "relative",
  },
  fullscreenContainer: {
    flex: 1,
    position: "relative",
  },
  inputWrapper: {
    ...(Platform.OS === "ios" ? { overflow: "hidden" as const } : {}),
    flexShrink: 1,
    flexDirection: "column",
    gap: COMPOSER_ROW_GAP,
    backgroundColor: theme.colors.surface1,
    borderWidth: COMPOSER_BORDER_WIDTH,
    borderColor: theme.colors.border,
    borderRadius: COMPOSER_CORNER_RADIUS,
    paddingTop: COMPOSER_PADDING_TOP,
    paddingBottom: COMPOSER_PADDING_BOTTOM,
    paddingHorizontal: COMPOSER_PADDING_HORIZONTAL,
    ...(isWeb
      ? {
          transitionProperty: "border-color",
          transitionDuration: "200ms",
          transitionTimingFunction: "ease-in-out",
        }
      : {}),
  },
  // Lifts the composer off the chat it sits under on phones.
  inputWrapperCompact: {
    ...theme.shadow.sm,
  },
  // Dotted says "this surface is the same box, but there is nothing to type
  // into it" without swapping the border colour, which reads as an error state.
  inputWrapperReadOnly: {
    borderStyle: "dotted",
  },
  // A neutral step up from the resting `border`, never the accent. There is no hover
  // step: `surface3` is fainter than the resting border in the pure black theme.
  inputWrapperFocused: {
    borderColor: theme.colors.borderFocus,
  },
  fullscreenTextSurface: { flex: 1, minHeight: 0 },
  previewedInput: {
    opacity: 0,
    ...(!isWeb && { position: "absolute" as const, left: 0, right: 0, top: 0 }),
  },
  textInputScrollWrapper: {
    flexShrink: 1,
    position: "relative",
  },
  focusHintText: {
    position: "absolute",
    top: 0,
    right: 0,
    paddingLeft: theme.spacing[2],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    opacity: 0.5,
  },
  unmeasuredFocusHint: { opacity: 0 },
  dictationPreviewText: {
    width: "100%",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    fontWeight: theme.fontWeight.normal,
    lineHeight: isWeb ? composerLineHeight(theme) : undefined,
  },
  dictationPreviewTextMonospace: {
    fontFamily: theme.fontFamily.mono,
  },
  // Matches the editor's text so a draft keeps its place when the composer turns read-only.
  readOnlyText: {
    flexShrink: 1,
    width: "100%",
    minHeight: MIN_INPUT_HEIGHT,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.content,
    fontWeight: theme.fontWeight.normal,
    // Native leaves the font's own line box, as the editor does.
    lineHeight: isWeb ? composerLineHeight(theme) : undefined,
  },
  readOnlyTextMonospace: {
    fontFamily: theme.fontFamily.mono,
  },
  hiddenToolbar: { display: "none" },
  // The row keeps a full touch target's height; its disc-sized controls centre in it.
  buttonRow: {
    minHeight: TOOLBAR_CONTROL_HEIGHT,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  dictationStartError: {
    alignSelf: "flex-end",
    textAlign: "right",
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  leftButtonGroup: {
    minWidth: 0,
    flexShrink: 1,
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: TOOLBAR_CONTROL_GAP,
  },
  rightButtonGroup: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: TOOLBAR_CONTROL_GAP,
  },
  // Touch-sized the plus is all thin arms, so beside the picker's glyph the same gap reads wider.
  // Its highlight can overlap the picker's: only one control is ever pressed.
  attachButton: {
    ...toolbarSlot(),
    marginRight: bySizing({ touch: -2, pointer: 0 }),
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  attachButtonAnchor: {
    width: TOOLBAR_DISC_SIZE,
    height: TOOLBAR_DISC_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceButton: {
    ...toolbarSlot(),
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceSourceIcon: {
    position: "absolute",
    bottom: -2,
    right: -6,
    borderRadius: 3,
    backgroundColor: theme.colors.surface0,
  },
  // Match the reference's 32px circle beside a 22px-tall microphone glyph.
  sendButton: {
    minWidth: TOOLBAR_DISC_SIZE,
    height: TOOLBAR_DISC_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonDisc: {
    width: TOOLBAR_DISC_SIZE,
    height: TOOLBAR_DISC_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foreground,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonDiscLabeled: {
    minWidth: TOOLBAR_DISC_SIZE,
    height: TOOLBAR_DISC_SIZE,
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonDiscIdle: {
    backgroundColor: theme.colors.surface3,
  },
  sendButtonLabel: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.accentForeground,
  },
  sendButtonLabelIdle: {
    color: theme.colors.foreground,
  },
  iconButtonHovered: {
    backgroundColor: theme.colors.surface2,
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
  overlayContainer: {
    position: "absolute",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    right: 0,
    bottom: 0,
  },
})) as unknown as Record<string, object>;

const ThemedPlus = withUnistyles(Plus);
const ThemedSmartphone = withUnistyles(Smartphone);
const ThemedMonitor = withUnistyles(Monitor);
const ThemedMic = withUnistyles(Mic);
const ThemedMicOff = withUnistyles(MicOff);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedCornerDownLeft = withUnistyles(CornerDownLeft);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const iconForegroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const iconAccentForegroundMapping = (theme: Theme) => ({ color: theme.colors.surface0 });
