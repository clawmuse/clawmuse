import type {
  ProviderCatalog,
  ProviderCommand,
  ProviderConfigChanges,
  ProviderError,
  ProviderEvent,
  ProviderLaunch,
  ProviderMcpServerConfig,
  ProviderPermissionResponse,
  ProviderPersistence,
  ProviderPrompt,
  ProviderSessionConfig,
  ProviderToolCallDetail,
  ProviderUsage,
} from "@getpaseo/plugin/server/provider";
import {
  antigravityLoadReplayEndsAtResponse,
  DEFAULT_MODE,
  inferModelContextWindowMaxTokens,
  resolveModelSelection,
  splitModelEffort,
  validateSelection,
  type AntigravityModeId,
} from "./catalog.js";
import {
  resolveAntigravityDataDir,
  resolveConversationDatabasePath,
  resolveConversationTranscriptPath,
  unrefTimer,
} from "./data-dir.js";
import { DriverProcess } from "./process.js";
import { parseTurnError } from "../turn-error.js";
import { readQuotaLimit } from "../usage.js";
import type { CredentialState, CredentialWatch } from "./credentials.js";
import { PromptFiles } from "./prompt.js";
import { SubagentManager } from "./subagents.js";
import {
  extractBackgroundTaskKill,
  extractBackgroundTaskLaunch,
  extractBackgroundTaskListSnapshot,
  extractBackgroundTaskTerminalStatus,
  extractSubagentControlAction,
  extractSubagentLaunchInfo,
  extractSubagentListSnapshot,
  extractTargetPaths,
  inferToolName,
  isEditOrReadTool,
  isNativeReadTool,
  mapAcpToolCall,
  mapAcpToolCallTimeline,
  mapAcpToolDetail,
  mergeAcpToolCall,
  type BackgroundTaskInfo,
} from "./timeline.js";
import { AntigravityTokenSpeedObserver } from "./token-speed.js";
import {
  computeStepContextWindowTokens,
  extractTranscriptToolResultOutput,
  isConversationStepWaitingForApproval,
  isNonTerminalStepStatus,
  isWaitingStepStatus,
  JsonlTranscriptReader,
  parseSystemWakeupMessage,
  type SystemWakeupInfo,
  type TranscriptStep,
} from "./transcript.js";
import {
  acpElicitationParamsSchema,
  acpInitializeResultSchema,
  acpPromptResultSchema,
  acpRequestPermissionParamsSchema,
  acpSessionNotificationParamsSchema,
  acpSessionResultSchema,
  AntigravityError,
  buildElicitationResponse,
  buildToolPermissionQuestionResponse,
  isMethodNotFoundError,
  parseElicitationQuestions,
  parseToolPermissionQuestions,
  persistenceSchema,
  selectPermissionOption,
  summarizeQuestionPermissionOutcome,
  supportsSessionResume,
  type AcpElicitationParams,
  type AcpPermissionOption,
  type AcpRequestPermissionParams,
  type AcpSessionUpdate,
  type AcpToolCallPayload,
  type JsonValue,
  type ParsedElicitationQuestion,
} from "./wire.js";

const INTERRUPT_GRACE_MS = 350;
const ROOT_TRANSCRIPT_POLL_MS = 180;
const AUTONOMOUS_TRANSCRIPT_SETTLE_MS = 120;
const AUTONOMOUS_ORPHAN_ACP_SETTLE_MS = 1_500;
const AUTONOMOUS_TOOL_STALL_TIMEOUT_MS = 15_000;
const SESSION_LOAD_SKIP_QUIET_MS = 45;
const SESSION_LOAD_REPLAY_QUIET_MS = 150;
const SESSION_LOAD_MAX_DRAIN_MS = 5_000;
const MAX_CONCURRENT_PROMPTS = 2;

function offersAcpValue(options: unknown, value: string): boolean {
  return (
    Array.isArray(options) &&
    options.some((entry: unknown) => {
      if (!entry || typeof entry !== "object") return false;
      return (
        ("value" in entry && entry.value === value) ||
        ("options" in entry && offersAcpValue(entry.options, value))
      );
    })
  );
}

type TurnTokenUsage = Partial<
  Pick<ProviderUsage, "inputTokens" | "outputTokens" | "cachedInputTokens" | "totalCostUsd">
>;

const relayedSubagentToolCallId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:.+$/i;

type TurnOutcome =
  | { type: "complete" }
  | { type: "cancel" }
  | { type: "fail"; error: ProviderError };

function mergeTurnOutcome(current: TurnOutcome | null, next: TurnOutcome): TurnOutcome {
  if (current?.type === "cancel" || next.type === "cancel") return { type: "cancel" };
  return current?.type === "fail" ? current : next;
}

interface PendingSteer {
  nativeText: string;
  clientMessageId: string;
}

interface PromptResponseUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  totalCostUsd?: number;
}

interface TranscriptFinalUsage {
  outputTokens: number;
  thoughtTokens?: number;
}

interface ActiveTurn {
  lastAssistantMessage?: string;
  id: string;
  interrupted: boolean;
  settled: Promise<void>;
  resolveSettled: () => void;
  tokenSpeed: AntigravityTokenSpeedObserver;
  lastUsage: TurnTokenUsage;
  promptsInFlight: number;
  steerSequence: number;
  latestSteerReply: { sequence: number; outcome: TurnOutcome | null } | null;
  waitingSteers: PendingSteer[];
  outcome: TurnOutcome | null;
  finalUsage?: PromptResponseUsage;
  finalTranscriptUsage?: TranscriptFinalUsage;
  onDrained?: () => void;
}

interface PendingPromptStart {
  canceled: boolean;
  abort: () => void;
}

interface AutonomousTurn {
  id: string;
  source: "acp" | "transcript";
  receivedAcpUpdates: boolean;
  sawTranscriptActivity: boolean;
  awaitingPlannerResponse: boolean;
  sawTerminalPlannerResponse: boolean;
  lastActivityAt: number;
  lastPlannerStepIndex: number;
  transcriptReportedWaiting: boolean;
  waitingSince: number | null;
  pendingTranscriptTools: AcpToolCallPayload[];
  settleTimer: ReturnType<typeof setTimeout> | null;
  toolStallTimer: ReturnType<typeof setTimeout> | null;
  tokenSpeed: AntigravityTokenSpeedObserver;
  lastUsage: TurnTokenUsage;
  finalTranscriptUsage?: TranscriptFinalUsage;
}

type PendingPermission =
  | {
      id: string;
      rpcId: string | number;
      kind: "tool";
      toolCall: AcpToolCallPayload;
      detail: ProviderToolCallDetail;
      options: AcpPermissionOption[];
    }
  | {
      id: string;
      rpcId: string | number;
      kind: "question";
      transport: "elicitation";
      toolCallId?: string;
      questions: ParsedElicitationQuestion[];
    }
  | {
      id: string;
      rpcId: string | number;
      kind: "question";
      transport: "permission";
      toolCallId?: string;
      questions: ParsedElicitationQuestion[];
      rawInput?: Readonly<Record<string, JsonValue>>;
      options: AcpPermissionOption[];
    };

interface ActiveBackgroundTaskEntry {
  persistent: boolean;
  isSchedule?: boolean;
  prompt?: string;
  scheduleSignature?: string;
  timerCondition?: string;
  turnScope?: string;
  acpToolId?: string;
  transcriptToolId?: string;
}

const antigravityBuiltInCommands = new Set([
  "goal",
  "compact",
  "schedule",
  "browser",
  "plan",
  "grill-me",
  "teamwork",
  "learn",
  "boost",
]);

export class Session {
  private readonly id: string;
  private readonly files = new PromptFiles();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly chunkIds = new Map<string, string>();
  private readonly chunkTexts = new Map<string, string>();
  private readonly turnTools = new Map<string, AcpToolCallPayload>();
  private readonly activeBackgroundTasks = new Map<string, ActiveBackgroundTaskEntry>();
  private readonly seenRootSteps = new Set<number>();
  private readonly synthesizedWakeupToolIds = new Set<string>();
  private readonly unstreamedWakeupThoughts: string[] = [];
  private readonly unstreamedWakeupMessages: string[] = [];
  private readonly catchupChunkBuffers = new Map<string, string>();
  private readonly foregroundTranscriptTools: AcpToolCallPayload[] = [];
  private readonly idleTranscriptTools: AcpToolCallPayload[] = [];
  private readonly subagents: SubagentManager;
  private readonly dataDir: string;
  private readonly autonomousToolStallTimeoutMs: number;
  private readonly autonomousOrphanAcpSettleMs: number;

  private driver: DriverProcess | null = null;
  private driverCredential: CredentialState | null = null;
  private driverRetirement: Promise<void> | null = null;
  private driverInitPromise: Promise<DriverProcess> | null = null;
  private startingPrompt: PendingPromptStart | null = null;
  private rootTranscriptReader: JsonlTranscriptReader | null = null;
  private rootMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private rootTranscriptSyncPromise: Promise<void> | null = null;
  private rootTranscriptSyncRequested = false;
  private lastRootStepIndex = -1;
  private latestContextWindowUsedTokens: number | undefined;
  private latestContextWindowMaxTokens: { model: string | null; maxTokens: number } | null = null;
  private conversationId: string | null;
  private model: string | null;
  private thinkingOption: string | null;
  private thinkingDirty: boolean;
  private acpConfigOptions: ReadonlyArray<Record<string, unknown>> = [];
  private defaultModel: string | null = null;
  private mode: AntigravityModeId;
  private modelDirty = false;
  private availableCommands: ProviderCommand[] = [];
  private turn: ActiveTurn | null = null;
  private autonomousTurn: AutonomousTurn | null = null;
  private shouldReplayOnLoad: boolean;
  private replayWindow: "replay" | "skip" | null = null;
  private driverHasStartedPrompt = false;
  private suppressPostCancelWakeups = false;
  private sessionUpdateSeq = 0;
  private opened = false;
  private hasUnstreamedPostTurnSteps = false;
  private awaitingPostTurnCatchupEcho = false;
  private filteringSlashPostTurnCatchup = false;
  private turnSeq = 0;
  private wakeupSeq = 0;
  private lastActiveTurnScope = "initial";
  private chunkEpoch = 0;
  private itemSeq = 0;
  private permissionSeq = 0;
  private closed = false;

  constructor(
    private readonly options: {
      id: string;
      config: ProviderSessionConfig;
      persistence?: ProviderPersistence;
      history?: "replay" | "skip";
      catalog: () => ProviderCatalog;
      launch: ProviderLaunch;
      emit: (event: ProviderEvent) => void;
      credentials: CredentialWatch;
      refreshCatalog: () => Promise<ProviderCatalog>;
    },
  ) {
    this.id = options.id;
    const catalog = options.catalog();
    const selection = resolveModelSelection(
      options.config.model,
      options.config.thinkingOption,
      catalog,
    );
    const { thinkingOption } = selection;
    validateSelection({ ...selection, mode: options.config.mode, thinkingOption }, catalog);
    this.thinkingOption = thinkingOption ?? null;
    this.thinkingDirty = thinkingOption !== undefined;
    const mergedEnv = { ...options.launch.env, ...options.config.env };
    const customStallMs = Number(mergedEnv.AGY_AUTONOMOUS_TOOL_STALL_TIMEOUT_MS);
    this.autonomousToolStallTimeoutMs =
      Number.isFinite(customStallMs) && customStallMs > 0
        ? customStallMs
        : AUTONOMOUS_TOOL_STALL_TIMEOUT_MS;
    const customOrphanAcpSettleMs = Number(mergedEnv.AGY_AUTONOMOUS_ORPHAN_ACP_SETTLE_MS);
    this.autonomousOrphanAcpSettleMs =
      Number.isFinite(customOrphanAcpSettleMs) && customOrphanAcpSettleMs > 0
        ? customOrphanAcpSettleMs
        : AUTONOMOUS_ORPHAN_ACP_SETTLE_MS;
    this.dataDir = resolveAntigravityDataDir(mergedEnv, options.launch.args);
    this.subagents = new SubagentManager(this.id, options.config.cwd, this.dataDir, options.emit);
    this.conversationId = parsePersistenceId(options.persistence);
    this.shouldReplayOnLoad =
      this.conversationId !== null && (options.history ?? "replay") === "replay";
    this.model = selection.model ?? null;
    this.mode = (options.config.mode as AntigravityModeId | undefined) ?? DEFAULT_MODE;
  }

  canStopRuntime(): boolean {
    if (this.closed) return true;
    if (this.startingPrompt !== null) return false;
    if (this.turn !== null) return false;
    if (this.autonomousTurn !== null) return false;
    if (this.pendingPermissions.size > 0) return false;
    if (this.activeBackgroundTasks.size > 0) return false;
    if (this.subagents.hasRunning()) return false;
    return true;
  }

  async open(requestId: string, capabilities: readonly string[]): Promise<void> {
    const replaySubagents = this.shouldReplayOnLoad;
    this.subagents.setDeferOpens(true);
    await this.ensureDriver();
    if (this.closed) return;

    await this.initializeRootTranscriptCursor();

    this.options.emit({
      type: "session.opened",
      requestId,
      sessionId: this.id,
      capabilities,
      restoration: "core",
      persistence: this.currentPersistence(),
      title: this.options.config.title,
      cwd: this.options.config.cwd,
    });
    if (this.conversationId) {
      this.options.emit({
        type: "session.persistence",
        sessionId: this.id,
        persistence: { version: 1, data: { conversationId: this.conversationId } },
      });
    }
    this.emitConfig();
    this.emitRestoredContextUsage();
    if (this.availableCommands.length > 0) {
      this.options.emit({
        type: "session.commands",
        sessionId: this.id,
        commands: this.availableCommands,
      });
    }

    if (replaySubagents && this.conversationId) {
      await this.subagents.replayFromRootTranscript(
        resolveConversationTranscriptPath(this.dataDir, this.conversationId),
      );
    } else if (this.conversationId && (this.options.history ?? "replay") === "skip") {
      await this.subagents.seedBaselineFromRootTranscript(
        resolveConversationTranscriptPath(this.dataDir, this.conversationId),
      );
      this.subagents.setDeferOpens(false);
    } else {
      await this.subagents.flushDeferredOpens(true);
    }

    this.options.emit({
      type: "session.ready",
      requestId,
      sessionId: this.id,
    });

    this.opened = true;
    this.ensureRootMonitor();
  }

  async configure(changes: ProviderConfigChanges): Promise<void> {
    const catalog = this.options.catalog();
    const selection = resolveModelSelection(
      changes.model ?? undefined,
      changes.thinkingOption ?? undefined,
      catalog,
    );
    const thinkingOption = changes.thinkingOption === null ? null : selection.thinkingOption;
    validateSelection(
      {
        model:
          changes.model === undefined && thinkingOption
            ? (this.effectiveModelId() ?? undefined)
            : selection.model,
        mode: changes.mode ?? undefined,
        thinkingOption: thinkingOption ?? undefined,
      },
      catalog,
    );
    if (changes.mode !== undefined && changes.mode !== null) {
      await this.applyModeChange(changes.mode as AntigravityModeId);
    }
    if (changes.model !== undefined) {
      await this.applyModelChange(selection.model ?? null);
    }
    if (thinkingOption !== undefined) await this.applyThinkingChange(thinkingOption);
    this.emitConfig();
  }

  private async applyThinkingChange(thinkingOption: string | null): Promise<void> {
    this.thinkingOption =
      thinkingOption ??
      this.options.catalog().models.find((model) => model.id === this.effectiveModelId())
        ?.defaultThinkingOptionId ??
      null;
    this.thinkingDirty = this.thinkingOption !== null;
    if (this.driver?.isAlive && !this.turn && !this.autonomousTurn) {
      await this.syncThinkingOption(this.driver);
    }
  }

  private async applyModeChange(nextMode: AntigravityModeId): Promise<void> {
    const nextSkipPermissions = nextMode === "full-access";
    if (
      this.driver?.isAlive &&
      this.driver.skipPermissions &&
      !nextSkipPermissions &&
      !this.canStopRuntime()
    ) {
      throw new AntigravityError(
        "Cannot switch out of Full access mode while a turn or background task is active",
        "TURN_ACTIVE",
      );
    }
    if (this.driver?.isAlive) {
      if (this.driver.skipPermissions !== nextSkipPermissions) {
        if (this.canStopRuntime()) {
          await this.retireDriver();
        }
      } else if (
        this.mode !== nextMode &&
        this.conversationId &&
        !this.turn &&
        !this.autonomousTurn
      ) {
        await this.syncNativeAcpMode(this.driver, nextMode);
      }
    }
    this.mode = nextMode;
    this.autoApproveEligiblePendingPermissions();
  }

  private async applyModelChange(nextModel: string | null): Promise<void> {
    const targetModel = nextModel ?? this.resolveDefaultModel();
    if (targetModel !== null && targetModel === this.model && !this.modelDirty) return;
    if (nextModel === null && this.model === null && !this.modelDirty) return;

    if (this.driver?.isAlive && this.conversationId && !this.turn && !this.autonomousTurn) {
      if (targetModel) {
        await this.selectModel(this.driver, targetModel);
        this.modelDirty = false;
        return;
      }
      await this.retireDriver();
      this.updateModelSelection(null);
      this.modelDirty = false;
      return;
    }

    this.updateModelSelection(targetModel);
    this.modelDirty = true;
  }

  private resolveDefaultModel(): string | null {
    return this.defaultModel ?? this.options.catalog().models[0]?.id ?? null;
  }

  private effectiveModelId(): string | null {
    return this.model ?? this.resolveDefaultModel();
  }

  private updateModelSelection(nextModel: string | null): void {
    const previousEffective = this.effectiveModelId();
    this.model = nextModel;
    const nextEffective = this.effectiveModelId();
    if (nextEffective !== previousEffective) {
      this.latestContextWindowMaxTokens = null;
      (this.turn ?? this.autonomousTurn)?.tokenSpeed.setModel(nextEffective);
    }
  }

  private resolveContextWindowMaxTokens(): number | undefined {
    const activeModel = this.effectiveModelId();
    if (
      this.latestContextWindowMaxTokens !== null &&
      this.latestContextWindowMaxTokens.model === activeModel
    ) {
      return this.latestContextWindowMaxTokens.maxTokens;
    }
    return inferModelContextWindowMaxTokens(activeModel);
  }

  async prompt(prompt: ProviderPrompt): Promise<void> {
    if (prompt.delivery === "steer") {
      await this.steerPrompt(prompt);
      return;
    }
    if (prompt.clearPendingPermissions) {
      this.cancelAllPermissions();
    }
    if (this.autonomousTurn) {
      await this.trySettleAutonomousTurn(this.autonomousTurn);
    }
    if (this.turn || this.autonomousTurn || this.startingPrompt) {
      throw new AntigravityError("Antigravity already has an active turn", "TURN_ACTIVE");
    }

    const prepared = await this.preparePromptTurn(prompt);
    if (!prepared) return;

    const { driver, encoded } = prepared;
    const turnId = `turn-${++this.turnSeq}`;
    const tokenSpeed = new AntigravityTokenSpeedObserver({
      model: this.effectiveModelId(),
    });
    tokenSpeed.beginTurn();
    const turn = this.createActiveTurn(turnId, tokenSpeed, {});
    this.turn = turn;
    this.driverHasStartedPrompt = true;
    this.suppressPostCancelWakeups = false;
    this.resetTurnState();
    this.armPostTurnCatchupFence(
      prompt.input.type === "command" || isSlashCommandPromptText(encoded.nativeText),
    );
    this.ensureRootMonitor();

    this.emitPromptStarted(prompt, encoded.text, turnId);
    void this.executeTurn(driver, turn, encoded.nativeText);
  }

  private createActiveTurn(
    id: string,
    tokenSpeed: AntigravityTokenSpeedObserver,
    lastUsage: TurnTokenUsage,
  ): ActiveTurn {
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    return {
      id,
      interrupted: false,
      settled,
      resolveSettled,
      tokenSpeed,
      lastUsage,
      promptsInFlight: 0,
      steerSequence: 0,
      latestSteerReply: null,
      waitingSteers: [],
      outcome: null,
    };
  }

  private canSteerForegroundTurn(turn: ActiveTurn | null): turn is ActiveTurn {
    return turn !== null && !turn.interrupted && turn.outcome === null && turn.promptsInFlight > 0;
  }

  private async steerPrompt(prompt: ProviderPrompt): Promise<void> {
    if (
      this.closed ||
      !this.driver?.isAlive ||
      !this.conversationId ||
      (!this.canSteerForegroundTurn(this.turn) && !this.autonomousTurn)
    ) {
      throw new AntigravityError("Antigravity has no active turn to steer", "NO_ACTIVE_TURN");
    }

    const encoded = await this.files.encode(prompt);
    const driver = this.driver;
    if (this.closed || !driver?.isAlive || !this.conversationId) {
      throw new AntigravityError("Antigravity has no active turn to steer", "NO_ACTIVE_TURN");
    }

    if (this.canSteerForegroundTurn(this.turn)) {
      const turn = this.turn;
      if (prompt.clearPendingPermissions) {
        this.cancelAllPermissions();
      }
      this.emitSteerAccepted(prompt, encoded.text, turn.id);
      this.chunkIds.clear();
      this.chunkEpoch += 1;
      turn.lastAssistantMessage = undefined;
      turn.waitingSteers.push({
        nativeText: encoded.nativeText,
        clientMessageId: prompt.clientMessageId,
      });
      this.dispatchSteers(driver, turn);
      return;
    }

    const auto = this.autonomousTurn;
    if (this.turn === null && auto) {
      this.clearAutonomousTimers(auto);
      this.autonomousTurn = null;
      if (prompt.clearPendingPermissions) {
        this.cancelAllPermissions();
      }
      const turn = this.createActiveTurn(auto.id, auto.tokenSpeed, { ...auto.lastUsage });
      this.turn = turn;
      this.lastActiveTurnScope = turn.id;
      this.emitSteerAccepted(prompt, encoded.text, turn.id);
      this.chunkIds.clear();
      this.chunkEpoch += 1;
      void this.executeTurn(driver, turn, encoded.nativeText);
      return;
    }

    throw new AntigravityError("Antigravity has no active turn to steer", "NO_ACTIVE_TURN");
  }

  private emitSteerAccepted(prompt: ProviderPrompt, text: string, turnId: string): void {
    this.options.emit({
      type: "timeline.item",
      sessionId: this.id,
      item: {
        type: "user_message",
        id: prompt.clientMessageId,
        text,
        clientMessageId: prompt.clientMessageId,
      },
    });
    this.options.emit({
      type: "session.prompt_result",
      sessionId: this.id,
      clientMessageId: prompt.clientMessageId,
      result: { type: "steer", turnId },
    });
  }

  private async preparePromptTurn(
    prompt: ProviderPrompt,
  ): Promise<{ driver: DriverProcess; encoded: { text: string; nativeText: string } } | null> {
    let abortStart!: () => void;
    const canceledSignal = new Promise<"canceled">((resolve) => {
      abortStart = () => resolve("canceled");
    });
    const token: PendingPromptStart = { canceled: false, abort: abortStart };
    this.startingPrompt = token;

    try {
      const encoded = await this.files.encode(prompt);
      if (token.canceled || this.closed) {
        this.emitCanceledPreTurnPrompt(prompt, encoded.text);
        return null;
      }

      const driverPromise = this.ensureDriver();
      // Prevent unhandled rejection if canceledSignal wins while driver continues warming.
      void driverPromise.catch(() => {});
      const raceResult = await Promise.race([
        driverPromise.then((driver) => ({ kind: "ready" as const, driver })),
        canceledSignal.then(() => ({ kind: "canceled" as const })),
      ]);
      if (raceResult.kind === "canceled" || token.canceled || this.closed) {
        this.emitCanceledPreTurnPrompt(prompt, encoded.text);
        return null;
      }
      if (!this.conversationId) {
        throw new AntigravityError(
          "Antigravity ACP session has no active conversation ID",
          "PROCESS_FAILED",
        );
      }

      await this.syncRootTranscript();
      if (token.canceled || this.closed) {
        this.emitCanceledPreTurnPrompt(prompt, encoded.text);
        return null;
      }

      if (this.autonomousTurn) {
        await this.trySettleAutonomousTurn(this.autonomousTurn);
      }
      if (this.turn || this.autonomousTurn) {
        throw new AntigravityError("Antigravity already has an active turn", "TURN_ACTIVE");
      }

      return { driver: raceResult.driver, encoded };
    } finally {
      if (this.startingPrompt === token) {
        this.startingPrompt = null;
      }
    }
  }

  private emitPromptStarted(prompt: ProviderPrompt, text: string, turnId: string): void {
    this.options.emit({
      type: "timeline.item",
      sessionId: this.id,
      item: {
        type: "user_message",
        id: prompt.clientMessageId,
        text,
        clientMessageId: prompt.clientMessageId,
      },
    });
    this.options.emit({
      type: "session.prompt_result",
      sessionId: this.id,
      clientMessageId: prompt.clientMessageId,
      result: { type: "turn", turnId },
    });
    this.lastActiveTurnScope = turnId;
    this.options.emit({
      type: "session.turn",
      sessionId: this.id,
      turnId,
      state: "started",
    });
  }

  private emitCanceledPreTurnPrompt(prompt: ProviderPrompt, text: string): void {
    if (this.closed) return;
    const turnId = `turn-${++this.turnSeq}`;
    this.emitPromptStarted(prompt, text, turnId);
    this.options.emit({
      type: "session.turn",
      sessionId: this.id,
      turnId,
      state: "canceled",
    });
  }

  respondToPermission(permissionId: string, response: ProviderPermissionResponse): void {
    const pending = this.pendingPermissions.get(permissionId);
    if (!pending) return;
    this.pendingPermissions.delete(permissionId);
    (this.turn ?? this.autonomousTurn)?.tokenSpeed.resumeInteraction(permissionId);

    if (pending.kind === "tool") {
      const option = selectPermissionOption(pending.options, response);
      this.driver?.respond(
        pending.rpcId,
        option
          ? { outcome: { outcome: "selected", optionId: option.optionId } }
          : { outcome: { outcome: "cancelled" } },
      );
    } else if (pending.transport === "permission") {
      const result = buildToolPermissionQuestionResponse(
        pending.questions,
        pending.rawInput,
        pending.options,
        response,
      );
      this.driver?.respond(pending.rpcId, result);
      this.recordQuestionToolCallOutcome(pending.toolCallId, pending.questions, response);
    } else {
      const result = buildElicitationResponse(pending.questions, response);
      this.driver?.respond(pending.rpcId, result);
      this.recordQuestionToolCallOutcome(pending.toolCallId, pending.questions, response);
    }

    if (response.behavior === "deny" && response.interrupt && this.conversationId) {
      if (this.turn) {
        this.turn.interrupted = true;
        this.turn.outcome = { type: "cancel" };
        this.rejectUnsentSteers(this.turn);
      }
      this.driver?.notify("session/cancel", { sessionId: this.conversationId });
      if (!this.turn && this.autonomousTurn) {
        this.subagents.settleAllRunning("canceled");
        this.activeBackgroundTasks.clear();
        this.suppressPostCancelWakeups = true;
        this.settleAutonomousTurn("canceled");
      }
    }

    this.options.emit({
      type: "session.permission_resolved",
      sessionId: this.id,
      permissionId,
    });

    if (this.autonomousTurn) {
      this.autonomousTurn.lastActivityAt = Date.now();
      this.syncAutonomousToolStallGuard(this.autonomousTurn);
      this.scheduleAutonomousSettleCheck();
    }
  }

  async interrupt(): Promise<void> {
    if (this.startingPrompt) {
      this.startingPrompt.canceled = true;
      this.startingPrompt.abort();
      this.cancelAllPermissions();
      return;
    }

    const activeTurn = this.turn;
    const driver = this.driver;
    if (!activeTurn && !this.autonomousTurn) {
      if (
        !this.subagents.hasRunning() &&
        this.pendingPermissions.size === 0 &&
        this.activeBackgroundTasks.size === 0
      ) {
        return;
      }
      this.cancelAllPermissions();
      if (driver && this.conversationId) {
        driver.notify("session/cancel", { sessionId: this.conversationId });
      }
      this.subagents.settleAllRunning("canceled");
      this.activeBackgroundTasks.clear();
      this.suppressPostCancelWakeups = true;
      return;
    }

    this.cancelAllPermissions();

    if (!activeTurn && this.autonomousTurn) {
      if (driver && this.conversationId) {
        driver.notify("session/cancel", { sessionId: this.conversationId });
      }
      this.subagents.settleAllRunning("canceled");
      this.activeBackgroundTasks.clear();
      this.suppressPostCancelWakeups = true;
      this.settleAutonomousTurn("canceled");
      return;
    }

    if (!activeTurn) return;
    if (!driver) {
      activeTurn.interrupted = true;
      this.handleForegroundTurnFailure(
        activeTurn,
        new AntigravityError("Antigravity ACP process is not running", "PROCESS_FAILED"),
      );
      activeTurn.resolveSettled();
      return;
    }
    await this.interruptForegroundTurn(activeTurn, driver);
  }

  private async interruptForegroundTurn(
    activeTurn: ActiveTurn,
    driver: DriverProcess,
  ): Promise<void> {
    activeTurn.interrupted = true;
    activeTurn.outcome = { type: "cancel" };
    this.rejectUnsentSteers(activeTurn);

    if (this.conversationId) {
      driver.notify("session/cancel", { sessionId: this.conversationId });
    }

    const graceResult = await Promise.race([
      activeTurn.settled.then(() => "settled" as const),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), INTERRUPT_GRACE_MS)),
    ]);

    if (graceResult === "settled") return;

    await driver.interrupt();
    const signalResult = await Promise.race([
      activeTurn.settled.then(() => "settled" as const),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), INTERRUPT_GRACE_MS)),
    ]);

    if (signalResult === "timeout") {
      await this.retireDriver();
    }
    await activeTurn.settled;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.options.credentials.dispose();
    this.stopRootMonitor();
    this.clearPostTurnCatchupState();
    if (this.startingPrompt) {
      this.startingPrompt.canceled = true;
      this.startingPrompt.abort();
      this.startingPrompt = null;
    }
    if (this.turn) {
      this.turn.interrupted = true;
      this.turn.outcome = { type: "cancel" };
      this.rejectUnsentSteers(this.turn);
      this.turn.tokenSpeed.dispose();
    }
    if (this.autonomousTurn) {
      this.autonomousTurn.tokenSpeed.dispose();
      this.clearAutonomousTimers(this.autonomousTurn);
      this.autonomousTurn = null;
    }
    this.activeBackgroundTasks.clear();
    this.cancelAllPermissions();
    this.subagents.close();
    await this.retireDriver();
    await this.files.close();
  }

  private emitSteerFailure(clientMessageId: string, description: string): void {
    this.options.emit({
      type: "session.notice",
      sessionId: this.id,
      notice: {
        id: `acp:steer-error:${clientMessageId}`,
        severity: "error",
        title: "Follow-up prompt failed",
        description,
      },
    });
  }

  private rejectUnsentSteers(turn: ActiveTurn): void {
    for (const { clientMessageId } of turn.waitingSteers.splice(0)) {
      this.emitSteerFailure(clientMessageId, "The turn ended before this follow-up was sent.");
    }
  }

  private dispatchSteers(driver: DriverProcess, turn: ActiveTurn): void {
    if (this.turn !== turn || turn.interrupted || this.closed || !driver.isAlive || turn.outcome) {
      this.rejectUnsentSteers(turn);
      return;
    }
    // agy hands off by answering the older request. Keeping at most two prompts in flight
    // preserves submission order across additional follow-ups.
    while (turn.promptsInFlight < MAX_CONCURRENT_PROMPTS) {
      const next = turn.waitingSteers.shift();
      if (!next) return;
      void this.sendPrompt(driver, turn, next.nativeText, next.clientMessageId);
    }
  }

  private promptOutcome(turn: ActiveTurn, stopReason: string): TurnOutcome | null {
    if (turn.interrupted || stopReason === "cancelled") return { type: "cancel" };
    if (stopReason === "end_turn" && turn.lastAssistantMessage) {
      const turnError = parseTurnError(turn.lastAssistantMessage);
      if (turnError) {
        return {
          type: "fail",
          error: toProviderError(new AntigravityError(turnError, "EXECUTOR_ERROR")),
        };
      }
    }
    return stopReason === "end_turn" ? null : { type: "complete" };
  }

  private recordPromptReply(
    turn: ActiveTurn,
    steerId: string | undefined,
    sequence: number,
    stopReason: string,
  ): void {
    const outcome = this.promptOutcome(turn, stopReason);
    if (steerId !== undefined && (!outcome || outcome.type === "complete")) {
      if (!turn.latestSteerReply || sequence > turn.latestSteerReply.sequence) {
        turn.latestSteerReply = { sequence, outcome };
      }
      return;
    }
    if (!outcome) return;
    turn.outcome = mergeTurnOutcome(turn.outcome, outcome);
    if (turn.outcome.type === "cancel" || turn.outcome.type === "fail") {
      this.rejectUnsentSteers(turn);
    }
  }

  private releasePrompt(driver: DriverProcess, turn: ActiveTurn): void {
    turn.promptsInFlight = Math.max(0, turn.promptsInFlight - 1);
    if (this.turn !== turn) {
      if (turn.promptsInFlight === 0) turn.onDrained?.();
      return;
    }
    this.dispatchSteers(driver, turn);
    if (turn.promptsInFlight > 0) return;
    const latest = turn.latestSteerReply;
    turn.latestSteerReply = null;
    if (latest?.outcome) {
      turn.outcome = mergeTurnOutcome(turn.outcome, latest.outcome);
    }
    turn.onDrained?.();
  }

  private async sendPrompt(
    driver: DriverProcess,
    turn: ActiveTurn,
    nativeText: string,
    steerId?: string,
  ): Promise<void> {
    const sequence = steerId === undefined ? 0 : ++turn.steerSequence;
    turn.promptsInFlight += 1;
    turn.lastAssistantMessage = undefined;
    this.chunkIds.clear();
    this.chunkEpoch += 1;
    try {
      const response = await driver.request(
        "session/prompt",
        {
          sessionId: this.conversationId,
          prompt: [{ type: "text", text: nativeText }],
        },
        acpPromptResultSchema,
      );
      if (this.turn !== turn || this.closed) return;
      if (response.usage) {
        turn.finalUsage = response.usage;
        recordTurnUsageFromResponse(turn.lastUsage, response.usage);
      }
      this.recordPromptReply(turn, steerId, sequence, response.stopReason);
    } catch (error) {
      if (this.turn !== turn || this.closed) return;
      if (steerId !== undefined && driver.isAlive && !turn.interrupted) {
        this.emitSteerFailure(steerId, toProviderError(error).message);
      } else {
        turn.outcome = mergeTurnOutcome(turn.outcome, {
          type: "fail",
          error: toProviderError(error),
        });
        this.rejectUnsentSteers(turn);
      }
    } finally {
      this.releasePrompt(driver, turn);
    }
  }

  private async executeTurn(
    driver: DriverProcess,
    turn: ActiveTurn,
    nativeText: string,
  ): Promise<void> {
    try {
      await new Promise<void>((resolve) => {
        turn.onDrained = resolve;
        void this.sendPrompt(driver, turn, nativeText);
      });
      if (this.turn !== turn) return;
      await this.finalizeForegroundTurn(turn);
    } catch (error) {
      this.handleForegroundTurnFailure(turn, error);
    } finally {
      if (this.awaitingPostTurnCatchupEcho) {
        this.hasUnstreamedPostTurnSteps = true;
      }
      this.releasePostTurnCatchupFence();
      turn.resolveSettled();
    }
  }

  private async finalizeForegroundTurn(turn: ActiveTurn): Promise<void> {
    await this.syncRootTranscript();
    await this.subagents.settleSyntheticChildrenAfterForegroundTurn();
    if (this.turn !== turn) return;

    this.turn = null;
    this.rejectUnsentSteers(turn);

    if (turn.interrupted || turn.outcome?.type === "cancel") {
      this.suppressPostCancelWakeups = true;
      this.cancelAllPermissions();
      turn.tokenSpeed.dispose();
      this.settleTurnTools("failed");
      this.options.emit({
        type: "session.turn",
        sessionId: this.id,
        turnId: turn.id,
        state: "canceled",
      });
      return;
    }

    if (turn.outcome?.type === "fail") {
      turn.tokenSpeed.dispose();
      this.cancelAllPermissions();
      this.settleTurnTools("failed");
      this.reportQuotaLimit(turn.outcome.error.message, turn.id);
      this.options.emit({
        type: "session.turn",
        sessionId: this.id,
        turnId: turn.id,
        state: "failed",
        error: turn.outcome.error,
      });
      return;
    }

    const finalSpeedUsage = resolveFinalSpeedUsage(
      turn.finalUsage,
      turn.finalTranscriptUsage,
      turn.lastUsage.outputTokens,
      turn.tokenSpeed.settledOutputTokens,
    );
    turn.tokenSpeed.finishTurn(finalSpeedUsage);
    this.emitForegroundTurnUsage(turn, turn.finalUsage);
    this.settleTurnTools("completed");
    this.options.emit({
      type: "session.turn",
      sessionId: this.id,
      turnId: turn.id,
      state: "completed",
    });

    // Check immediately in case a wakeup landed right as session/prompt returned.
    void this.syncRootTranscript();
  }

  private emitForegroundTurnUsage(
    turn: ActiveTurn,
    usage:
      | {
          inputTokens?: number;
          outputTokens?: number;
          cachedInputTokens?: number;
          cachedReadTokens?: number;
          totalCostUsd?: number;
        }
      | undefined,
  ): void {
    const usagePayload = this.buildForegroundUsagePayload(turn, usage);
    if (Object.keys(usagePayload).length === 0) return;
    this.options.emit({
      type: "session.usage",
      sessionId: this.id,
      turnId: turn.id,
      usage: usagePayload,
    });
  }

  private buildForegroundUsagePayload(
    turn: ActiveTurn,
    usage:
      | {
          inputTokens?: number;
          outputTokens?: number;
          cachedInputTokens?: number;
          cachedReadTokens?: number;
          totalCostUsd?: number;
        }
      | undefined,
  ): ProviderUsage {
    const payload: ProviderUsage = { ...turn.lastUsage };
    if (usage?.inputTokens !== undefined) payload.inputTokens = usage.inputTokens;
    if (usage?.outputTokens !== undefined) payload.outputTokens = usage.outputTokens;
    const cached = usage?.cachedInputTokens ?? usage?.cachedReadTokens;
    if (cached !== undefined) payload.cachedInputTokens = cached;
    if (usage?.totalCostUsd !== undefined) payload.totalCostUsd = usage.totalCostUsd;
    if (this.latestContextWindowUsedTokens !== undefined) {
      payload.contextWindowUsedTokens = this.latestContextWindowUsedTokens;
      const maxTokens = this.resolveContextWindowMaxTokens();
      if (maxTokens !== undefined) {
        payload.contextWindowMaxTokens = maxTokens;
      }
    }
    const speedSnapshot = turn.tokenSpeed.snapshot();
    if (speedSnapshot) payload.tokenSpeed = speedSnapshot;
    return payload;
  }

  private emitRestoredContextUsage(): void {
    if (this.latestContextWindowUsedTokens === undefined) return;
    const maxTokens = this.resolveContextWindowMaxTokens();
    this.options.emit({
      type: "session.usage",
      sessionId: this.id,
      usage: {
        contextWindowUsedTokens: this.latestContextWindowUsedTokens,
        ...(maxTokens !== undefined ? { contextWindowMaxTokens: maxTokens } : {}),
      },
    });
  }

  private handleForegroundTurnFailure(turn: ActiveTurn, error: unknown): void {
    if (this.turn !== turn) return;
    this.turn = null;
    this.rejectUnsentSteers(turn);
    turn.onDrained?.();
    turn.tokenSpeed.dispose();
    this.cancelAllPermissions();
    this.settleTurnTools("failed");
    if (turn.interrupted) {
      this.suppressPostCancelWakeups = true;
      this.options.emit({
        type: "session.turn",
        sessionId: this.id,
        turnId: turn.id,
        state: "canceled",
      });
      return;
    }
    const failure = toProviderError(error);
    this.reportQuotaLimit(failure.message, turn.id);
    this.options.emit({
      type: "session.turn",
      sessionId: this.id,
      turnId: turn.id,
      state: "failed",
      error: failure,
    });
  }

  private canRecycleDriver(): boolean {
    if (this.closed) return true;
    if (this.turn !== null || this.autonomousTurn !== null) return false;
    if (this.pendingPermissions.size > 0) return false;
    if (this.activeBackgroundTasks.size > 0) return false;
    if (this.subagents.hasRunning()) return false;
    return true;
  }

  async syncCredentials(): Promise<CredentialState> {
    const current = await this.options.credentials.read();
    await this.invalidateCredentials(current);
    await this.driverRetirement;
    return current;
  }

  async invalidateCredentials(current: CredentialState): Promise<void> {
    if (this.closed || current.status === "unavailable" || !this.driver) return;
    if (this.driverCredential?.status === "unavailable" && current.status === "available") {
      this.driverCredential = current;
      return;
    }
    if (JSON.stringify(current) === JSON.stringify(this.driverCredential)) return;

    const failure = new AntigravityError(
      "Antigravity account changed. The old runtime was stopped; send your message again to continue with the current account.",
      "ACCOUNT_CHANGED",
    );
    if (this.conversationId)
      this.driver.notify("session/cancel", { sessionId: this.conversationId });
    if (this.turn) this.handleForegroundTurnFailure(this.turn, failure);
    if (this.autonomousTurn) this.settleAutonomousTurn("failed", toProviderError(failure));
    else if (this.activeBackgroundTasks.size > 0 || this.subagents.hasRunning()) {
      this.options.emit({
        type: "session.runtime_failed",
        sessionId: this.id,
        error: toProviderError(failure),
      });
    }
    this.cancelAllPermissions();
    await this.retireDriver();
  }

  private async ensureDriver(): Promise<DriverProcess> {
    await this.driverRetirement;
    const credential = await this.syncCredentials();
    if (credential.status === "signed-out") {
      throw new AntigravityError(
        "Antigravity is signed out. Run `agy` and sign in, then retry.",
        "AUTH_REQUIRED",
      );
    }
    await this.options.refreshCatalog();
    if (this.driverInitPromise) {
      const warmed = await this.driverInitPromise;
      if (
        warmed.isAlive &&
        warmed.skipPermissions === (this.mode === "full-access") &&
        !this.closed
      ) {
        await this.syncDirtyModel(warmed);
        return warmed;
      }
    }

    if (
      this.driver?.isAlive &&
      this.driver.skipPermissions !== (this.mode === "full-access") &&
      this.canRecycleDriver()
    ) {
      await this.retireDriver();
    }

    if (this.driver?.isAlive) {
      await this.syncDirtyModel(this.driver);
      return this.driver;
    }

    const initTask = this.startFreshDriver(credential);
    this.driverInitPromise = initTask;
    try {
      return await initTask;
    } finally {
      if (this.driverInitPromise === initTask) {
        this.driverInitPromise = null;
      }
    }
  }

  private async startFreshDriver(credential: CredentialState): Promise<DriverProcess> {
    const driver = this.spawnDriver();
    this.driver = driver;
    this.driverCredential = credential;

    try {
      await this.initializeAcpSession(driver);
      if (this.closed || this.driver !== driver) {
        await driver.stop();
        throw new AntigravityError("Session closed during driver startup", "CLOSED");
      }
      await this.initializeRootTranscriptCursor();
      if (this.closed || this.driver !== driver) {
        await driver.stop();
        throw new AntigravityError("Session closed during driver startup", "CLOSED");
      }
      this.ensureRootMonitor();
      return driver;
    } catch (error) {
      if (this.driver === driver) this.driver = null;
      await driver.stop();
      throw error;
    }
  }

  private spawnDriver(): DriverProcess {
    this.driverHasStartedPrompt = false;
    this.suppressPostCancelWakeups = false;
    const launch: ProviderLaunch = {
      ...this.options.launch,
      env: { ...this.options.launch.env, ...this.options.config.env },
    };
    const driver = new DriverProcess(
      {
        launch,
        cwd: this.options.config.cwd,
        additionalDirectories: this.files.additionalDirectories,
        skipPermissions: this.mode === "full-access",
      },
      {
        onNotification: (method, params) => this.handleNotification(driver, method, params),
        onRequest: (id, method, params) => this.handleServerRequest(driver, id, method, params),
        onExit: (failure) => {
          if (this.driver !== driver) return;
          this.driver = null;
          this.driverHasStartedPrompt = false;
          this.stopRootMonitor();
          const hadBackgroundWork =
            this.activeBackgroundTasks.size > 0 || this.subagents.hasRunning();
          this.activeBackgroundTasks.clear();
          this.subagents.settleAllRunning("failed");
          if (!this.turn) {
            this.cancelAllPermissions();
            if (this.autonomousTurn) {
              this.settleAutonomousTurn("failed", toProviderError(failure));
            } else if (hadBackgroundWork && !this.closed) {
              this.options.emit({
                type: "session.runtime_failed",
                sessionId: this.id,
                error: toProviderError(failure),
              });
            }
          }
        },
      },
    );
    return driver;
  }

  private async syncDirtyModel(driver: DriverProcess): Promise<void> {
    if (!this.conversationId) return;
    if (!this.modelDirty) {
      await this.syncThinkingOption(driver);
      return;
    }
    const targetModel = this.model ?? this.resolveDefaultModel();
    if (!targetModel) {
      this.modelDirty = false;
      return;
    }
    await this.selectModel(driver, targetModel);
    this.modelDirty = false;
    await this.syncThinkingOption(driver);
    this.emitConfig();
  }

  private async initializeAcpSession(driver: DriverProcess): Promise<void> {
    const initResult = await driver.requestInit(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          elicitation: { form: {} },
        },
        clientInfo: {
          name: "paseo",
          version: "1.0.0",
        },
      },
      acpInitializeResultSchema,
    );

    const sessionResult = await this.openOrLoadAcpSession(
      driver,
      supportsSessionResume(initResult),
      antigravityLoadReplayEndsAtResponse(initResult.agentInfo),
    );
    this.acpConfigOptions = sessionResult.configOptions ?? [];
    const acpModel = this.acpConfigOptions.find((option) => option.category === "model");
    const reportedModel =
      (typeof acpModel?.currentValue === "string" ? acpModel.currentValue : null) ??
      sessionResult.models?.currentModelId ??
      null;
    await this.reconcileInitialModel(driver, reportedModel);
    if (this.thinkingOption !== null) this.thinkingDirty = true;
    await this.syncThinkingOption(driver);
    if (this.mode === "accept-edits" || this.mode === "plan" || this.mode === "auto") {
      await this.syncNativeAcpMode(driver);
    }
  }

  private async reconcileInitialModel(
    driver: DriverProcess,
    reportedModel: string | null,
  ): Promise<void> {
    if (!this.defaultModel) {
      this.defaultModel =
        (this.options.config.model ? null : reportedModel) ??
        this.options.catalog().models[0]?.id ??
        reportedModel;
    }
    const targetModel = this.model ?? (this.modelDirty ? this.resolveDefaultModel() : null);
    if (targetModel && targetModel !== reportedModel) {
      await this.selectModel(driver, targetModel);
    } else if (reportedModel) {
      this.updateModelSelection(reportedModel);
    }
    this.modelDirty = false;
  }

  private async selectModel(driver: DriverProcess, model: string): Promise<void> {
    const options = this.acpConfigOptions.filter((option) => option.category === "model");
    const option = options.find((candidate) => candidate.id === "model") ?? options[0];
    if (typeof option?.id === "string") {
      // A failed ACP catalog probe can leave us with flat CLI IDs while the live session
      // still has separate model and thought_level controls.
      const parts = splitModelEffort(model);
      const split =
        parts &&
        this.acpConfigOptions.some((entry) => entry.category === "thought_level") &&
        !offersAcpValue(option.options, model) &&
        offersAcpValue(option.options, parts.model)
          ? parts
          : null;
      const nativeModel = split?.model ?? model;
      const result = await driver.requestInit(
        "session/set_config_option",
        {
          sessionId: this.conversationId,
          configId: option.id,
          value: nativeModel,
        },
        acpSessionResultSchema,
      );
      this.acpConfigOptions = result.configOptions ?? this.acpConfigOptions;
      const committed = this.acpConfigOptions.find((candidate) => candidate.id === option.id);
      this.updateModelSelection(
        typeof committed?.currentValue === "string" ? committed.currentValue : nativeModel,
      );
      if (split) {
        this.thinkingOption = split.effort;
        this.thinkingDirty = true;
        await this.syncThinkingOption(driver);
      } else if (!this.thinkingDirty) this.readThinkingOption();
      return;
    }
    const result = await driver.requestInit(
      "session/set_model",
      {
        sessionId: this.conversationId,
        modelId: model,
      },
      acpSessionResultSchema,
    );
    this.updateModelSelection(result.models?.currentModelId ?? model);
  }

  private readThinkingOption(): void {
    const option = this.acpConfigOptions.find(
      (candidate) => candidate.category === "thought_level",
    );
    this.thinkingOption = typeof option?.currentValue === "string" ? option.currentValue : null;
  }

  private async syncThinkingOption(driver: DriverProcess): Promise<void> {
    if (!this.thinkingDirty || this.thinkingOption === null) {
      this.readThinkingOption();
      return;
    }
    const option = this.acpConfigOptions.find(
      (candidate) => candidate.category === "thought_level",
    );
    if (typeof option?.id === "string" && option.currentValue !== this.thinkingOption) {
      const result = await driver.requestInit(
        "session/set_config_option",
        {
          sessionId: this.conversationId,
          configId: option.id,
          value: this.thinkingOption,
        },
        acpSessionResultSchema,
      );
      this.acpConfigOptions = result.configOptions ?? this.acpConfigOptions;
    }
    this.thinkingDirty = false;
    this.readThinkingOption();
  }

  private async syncNativeAcpMode(
    driver: DriverProcess,
    mode: AntigravityModeId = this.mode,
  ): Promise<void> {
    if (!this.conversationId || driver.skipPermissions) return;
    const nativeMode = toNativeAcpModeId(mode);
    const modeOption = this.acpConfigOptions.find((candidate) => candidate.category === "mode");
    if (typeof modeOption?.id === "string") {
      const result = await driver.requestInit(
        "session/set_config_option",
        { sessionId: this.conversationId, configId: modeOption.id, value: nativeMode },
        acpSessionResultSchema,
      );
      this.acpConfigOptions = result.configOptions ?? this.acpConfigOptions;
      return;
    }
    try {
      await driver.requestInit(
        "session/set_mode",
        { sessionId: this.conversationId, modeId: nativeMode },
        acpSessionResultSchema,
      );
    } catch (error) {
      // Older agy builds may not implement session/set_mode; client-side permission rules remain active.
      if (isMethodNotFoundError(error)) return;
      throw error;
    }
  }

  private async openOrLoadAcpSession(
    driver: DriverProcess,
    canResumeWithoutReplay = false,
    loadReplayEndsAtResponse = false,
  ) {
    this.clearPostTurnCatchupState();
    const mcpServers = toAcpMcpServers(this.options.config.mcpServers);
    const systemPrompt = this.options.config.systemPrompt?.trim();
    const meta = systemPrompt
      ? { antigravity: { systemPrompt: { append: systemPrompt } } }
      : undefined;

    if (this.conversationId) {
      return await this.restoreExistingAcpSession(
        driver,
        {
          sessionId: this.conversationId,
          cwd: this.options.config.cwd,
          mcpServers,
          ...(meta ? { _meta: meta } : {}),
        },
        canResumeWithoutReplay,
        loadReplayEndsAtResponse,
      );
    }

    const sessionResult = await driver.requestInit(
      "session/new",
      {
        cwd: this.options.config.cwd,
        mcpServers,
        ...(meta ? { _meta: meta } : {}),
      },
      acpSessionResultSchema,
    );
    if (!sessionResult.sessionId) {
      throw new AntigravityError(
        "Antigravity ACP session/new did not return a sessionId",
        "WIRE_PARSE_ERROR",
      );
    }
    this.conversationId = sessionResult.sessionId;
    return sessionResult;
  }

  private async restoreExistingAcpSession(
    driver: DriverProcess,
    loadParams: Record<string, unknown>,
    canResumeWithoutReplay: boolean,
    loadReplayEndsAtResponse = false,
  ) {
    const replay = this.shouldReplayOnLoad;
    this.shouldReplayOnLoad = false;
    this.replayWindow = replay ? "replay" : "skip";
    this.resetTurnState();
    try {
      if (!replay && canResumeWithoutReplay) {
        const resumed = await trySessionResume(driver, loadParams);
        if (resumed) return resumed;
      }
      const loaded = await driver.requestInit("session/load", loadParams, acpSessionResultSchema);
      if (!loadReplayEndsAtResponse) {
        await this.drainSessionLoadUpdates(
          driver,
          replay ? SESSION_LOAD_REPLAY_QUIET_MS : SESSION_LOAD_SKIP_QUIET_MS,
        );
      }
      return loaded;
    } finally {
      this.replayWindow = null;
      this.resetTurnState();
    }
  }

  private async drainSessionLoadUpdates(driver: DriverProcess, quietMs: number): Promise<void> {
    const deadline = Date.now() + SESSION_LOAD_MAX_DRAIN_MS;
    while (!this.closed && this.driver === driver && driver.isAlive) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      const seqBefore = this.sessionUpdateSeq;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(quietMs, remaining));
        unrefTimer(timer);
      });
      if (this.sessionUpdateSeq === seqBefore) {
        return;
      }
    }
  }

  private bindRootTranscriptReader(): void {
    if (!this.conversationId) return;
    const expectedPath = resolveConversationTranscriptPath(this.dataDir, this.conversationId);
    if (!this.rootTranscriptReader || this.rootTranscriptReader.filePath !== expectedPath) {
      this.rootTranscriptReader = new JsonlTranscriptReader(expectedPath);
      this.seenRootSteps.clear();
      this.lastRootStepIndex = -1;
    }
  }

  private async initializeRootTranscriptCursor(): Promise<void> {
    if (this.rootTranscriptSyncPromise) {
      await this.rootTranscriptSyncPromise;
    }
    this.bindRootTranscriptReader();
    if (!this.rootTranscriptReader) return;
    const existingSteps = await this.rootTranscriptReader.readNewSteps({
      allowTrailingWithoutNewline: true,
      advancePastUnfinished: true,
    });
    for (const step of existingSteps) {
      this.seenRootSteps.add(step.stepIndex);
      if (step.stepIndex > this.lastRootStepIndex) {
        this.lastRootStepIndex = step.stepIndex;
      }
      const contextUsed = computeStepContextWindowTokens(step);
      if (contextUsed !== undefined) {
        this.latestContextWindowUsedTokens = contextUsed;
      }
    }
  }

  private ensureRootMonitor(): void {
    if (!this.opened || this.rootMonitorTimer || this.closed || !this.driver?.isAlive) return;
    const timer = setInterval(() => {
      void this.syncRootTranscript();
    }, ROOT_TRANSCRIPT_POLL_MS);
    unrefTimer(timer);
    this.rootMonitorTimer = timer;
  }

  private stopRootMonitor(): void {
    if (this.rootMonitorTimer) {
      clearInterval(this.rootMonitorTimer);
      this.rootMonitorTimer = null;
    }
  }

  private async syncRootTranscript(): Promise<void> {
    if (this.closed || !this.rootTranscriptReader) return;
    this.rootTranscriptSyncRequested = true;
    if (this.rootTranscriptSyncPromise) {
      await this.rootTranscriptSyncPromise;
      return;
    }
    this.rootTranscriptSyncPromise = (async () => {
      try {
        while (this.rootTranscriptSyncRequested && !this.closed && this.rootTranscriptReader) {
          this.rootTranscriptSyncRequested = false;
          const steps = await this.rootTranscriptReader.readNewSteps({
            allowTrailingWithoutNewline: false,
          });
          for (const step of steps) {
            if (this.seenRootSteps.has(step.stepIndex)) continue;
            if (this.shouldDeferRootTranscriptStep(step)) continue;
            this.seenRootSteps.add(step.stepIndex);
            if (step.stepIndex > this.lastRootStepIndex) {
              this.lastRootStepIndex = step.stepIndex;
            }
            await this.applyRootTranscriptStep(step);
          }
        }
      } finally {
        this.rootTranscriptSyncPromise = null;
      }
    })();
    await this.rootTranscriptSyncPromise;
  }

  private shouldDeferRootTranscriptStep(step: TranscriptStep): boolean {
    if (step.type === "PLANNER_RESPONSE" && isNonTerminalStepStatus(step.status)) {
      if (this.turn === null && this.autonomousTurn) {
        this.autonomousTurn.sawTranscriptActivity = true;
        this.autonomousTurn.lastActivityAt = Date.now();
      }
      return true;
    }
    if (step.type === "GENERIC" && isWaitingStepStatus(step.status)) {
      if (this.turn === null && this.autonomousTurn) {
        this.autonomousTurn.sawTranscriptActivity = true;
        this.autonomousTurn.lastActivityAt = Date.now();
        this.autonomousTurn.transcriptReportedWaiting = true;
        this.syncAutonomousToolStallGuard(this.autonomousTurn);
      }
      return true;
    }
    return false;
  }

  private async applyRootTranscriptStep(step: TranscriptStep): Promise<void> {
    const contextUsed = computeStepContextWindowTokens(step);
    if (contextUsed !== undefined) {
      this.latestContextWindowUsedTokens = contextUsed;
    }

    const wakeup = parseSystemWakeupMessage(step);

    if (this.turn !== null) {
      await this.applyInTurnTranscriptStep(step, wakeup);
      return;
    }

    await this.applyPostTurnTranscriptStep(step, wakeup);
  }

  private async applyInTurnTranscriptStep(
    step: TranscriptStep,
    wakeup: SystemWakeupInfo | null,
  ): Promise<void> {
    if (wakeup) {
      if (!wakeup.allTasksAndSubagentsStopped && !wakeup.lowPriority) {
        // Split assistant message bubbles across in-turn background/subagent wakeups.
        this.chunkIds.clear();
        this.chunkEpoch += 1;
      }
      this.acknowledgeWakeupTask(wakeup);
      if (!wakeup.allTasksAndSubagentsStopped) {
        await this.subagents.handleParentWakeupSender(wakeup.sender);
      }
      return;
    }

    if (step.type === "PLANNER_RESPONSE") {
      for (const pending of this.foregroundTranscriptTools.splice(0)) {
        this.inspectToolSideEffects({ ...pending, status: "failed" }, "transcript");
      }
      if (this.turn) {
        this.recordTranscriptPlannerSpeedUsage(this.turn, step);
        const usagePayload = this.buildTranscriptStepUsagePayload(step, this.turn);
        if (Object.keys(usagePayload).length > 0) {
          this.options.emit({
            type: "session.usage",
            sessionId: this.id,
            turnId: this.turn.id,
            usage: usagePayload,
          });
        }
      }
      if (step.toolCalls.length > 0) {
        step.toolCalls.forEach((call, index) => {
          const payload: AcpToolCallPayload = {
            toolCallId: call.id ?? `fg-tool-${step.stepIndex}-${index}`,
            title: call.name,
            status: "in_progress",
            rawInput: call.args,
          };
          this.foregroundTranscriptTools.push(payload);
          this.inspectToolSideEffects(payload, "transcript");
        });
      }
      return;
    }

    if (step.type === "GENERIC" && this.foregroundTranscriptTools.length > 0) {
      const pending = this.foregroundTranscriptTools.shift()!;
      const output = extractTranscriptToolResultOutput(step);
      const completed: AcpToolCallPayload = {
        ...pending,
        status: step.status === "ERROR" ? "failed" : "completed",
        ...(output !== undefined ? { rawOutput: { output } } : {}),
      };
      this.inspectToolSideEffects(completed, "transcript");
    }
  }

  private async applyPostTurnTranscriptStep(
    step: TranscriptStep,
    wakeup: SystemWakeupInfo | null,
  ): Promise<void> {
    if (wakeup?.allTasksAndSubagentsStopped || wakeup?.lowPriority) {
      this.acknowledgeWakeupTask(wakeup);
      if (wakeup.sender && !wakeup.allTasksAndSubagentsStopped) {
        await this.subagents.handleParentWakeupSender(wakeup.sender);
      }
      return;
    }

    if (this.suppressPostCancelWakeups) {
      if (wakeup) {
        this.acknowledgeWakeupTask(wakeup);
      }
      return;
    }

    const auto = this.autonomousTurn;
    if (!wakeup && !auto) {
      await this.applyIdleRootTranscriptSubagentStep(step);
      return;
    }

    if (!this.autonomousTurn?.receivedAcpUpdates && step.type !== "USER_INPUT") {
      this.hasUnstreamedPostTurnSteps = true;
    }

    if (wakeup) {
      this.acknowledgeWakeupTask(wakeup);
      await this.subagents.handleParentWakeupSender(wakeup.sender);
      const nextAuto = this.ensureAutonomousTurn("transcript");
      nextAuto.sawTranscriptActivity = true;
      nextAuto.lastActivityAt = Date.now();
      nextAuto.awaitingPlannerResponse = true;
      nextAuto.sawTerminalPlannerResponse = false;
      nextAuto.lastPlannerStepIndex = Math.max(nextAuto.lastPlannerStepIndex, step.stepIndex);
      return;
    }

    if (!auto) return;

    if (step.type === "PLANNER_RESPONSE") {
      auto.sawTranscriptActivity = true;
      auto.lastActivityAt = Date.now();
      this.applyAutonomousPlannerStep(auto, step);
      return;
    }
    if (step.type === "GENERIC" && auto.pendingTranscriptTools.length > 0) {
      auto.sawTranscriptActivity = true;
      auto.lastActivityAt = Date.now();
      this.applyAutonomousToolResultStep(auto, step);
    }
  }

  private async applyIdleRootTranscriptSubagentStep(step: TranscriptStep): Promise<void> {
    if (step.type === "PLANNER_RESPONSE") {
      for (const pending of this.idleTranscriptTools.splice(0)) {
        this.inspectSubagentOnlySideEffects({ ...pending, status: "failed" });
      }
      step.toolCalls.forEach((call, index) => {
        const payload: AcpToolCallPayload = {
          toolCallId: call.id ?? `idle-tool-${step.stepIndex}-${index}`,
          title: call.name,
          status: "in_progress",
          rawInput: call.args,
        };
        this.idleTranscriptTools.push(payload);
      });
      return;
    }

    if (step.type === "GENERIC" && this.idleTranscriptTools.length > 0) {
      const pending = this.idleTranscriptTools.shift()!;
      const output = extractTranscriptToolResultOutput(step);
      const completed: AcpToolCallPayload = {
        ...pending,
        status: step.status === "ERROR" ? "failed" : "completed",
        ...(output !== undefined ? { rawOutput: { output } } : {}),
      };
      const triggeredControl = this.inspectSubagentOnlySideEffects(completed);
      if (triggeredControl) {
        await this.subagents.pollAll(false);
      }
    }
  }

  private inspectSubagentOnlySideEffects(tool: AcpToolCallPayload): boolean {
    const launchInfo = extractSubagentLaunchInfo(tool, this.options.config.cwd);
    if (launchInfo) {
      this.subagents.registerLaunch(this.id, launchInfo);
    }
    const control = extractSubagentControlAction(tool);
    if (control) {
      this.subagents.applyControlAction(control);
    }
    const listSnapshot = extractSubagentListSnapshot(tool);
    if (listSnapshot) {
      void this.subagents.reconcileActiveList(listSnapshot);
    }
    return Boolean(control);
  }

  private applyAutonomousPlannerStep(auto: AutonomousTurn, step: TranscriptStep): void {
    this.flushUnpairedAutonomousTranscriptTools(auto, step.createdAt);
    auto.lastPlannerStepIndex = Math.max(auto.lastPlannerStepIndex, step.stepIndex);
    auto.transcriptReportedWaiting = false;
    auto.waitingSince = null;
    auto.awaitingPlannerResponse = false;

    this.recordTranscriptPlannerSpeedUsage(auto, step);
    if (!auto.receivedAcpUpdates) {
      this.emitAutonomousPlannerTextAndUsage(auto, step);
    }

    if (step.toolCalls.length > 0) {
      this.enqueueAutonomousToolCalls(auto, step);
      return;
    }

    if (step.status === "ERROR") {
      this.failAutonomousPlannerStep(auto, step);
      return;
    }

    if (
      step.status === "CANCELED" ||
      step.status === "CANCELLED" ||
      step.status === "INTERRUPTED"
    ) {
      this.settleAutonomousTurn("canceled");
      return;
    }

    auto.sawTerminalPlannerResponse = true;
    this.scheduleAutonomousSettleCheck(AUTONOMOUS_TRANSCRIPT_SETTLE_MS);
  }

  private flushUnpairedAutonomousTranscriptTools(auto: AutonomousTurn, timestamp?: string): void {
    if (auto.pendingTranscriptTools.length === 0) return;
    for (const pending of auto.pendingTranscriptTools.splice(0)) {
      const settledPayload: AcpToolCallPayload = {
        ...pending,
        status: "failed",
      };
      if (!auto.receivedAcpUpdates) {
        auto.tokenSpeed.observeToolCall(settledPayload.toolCallId, "failed");
        this.synthesizedWakeupToolIds.add(settledPayload.toolCallId);
        this.emitToolCallTimeline(settledPayload, timestamp);
      }
      this.inspectToolSideEffects(settledPayload, "transcript");
    }
    this.syncAutonomousToolStallGuard(auto);
  }

  private emitAutonomousPlannerTextAndUsage(auto: AutonomousTurn, step: TranscriptStep): void {
    if (step.thinking?.trim()) {
      this.unstreamedWakeupThoughts.push(step.thinking);
      this.options.emit({
        type: "timeline.item",
        sessionId: this.id,
        item: {
          type: "reasoning",
          id: `wakeup-thought-${step.stepIndex}`,
          text: step.thinking,
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
    }
    if (step.content?.trim()) {
      this.unstreamedWakeupMessages.push(step.content);
      this.options.emit({
        type: "timeline.item",
        sessionId: this.id,
        item: {
          type: "assistant_message",
          id: `wakeup-assistant-${step.stepIndex}`,
          text: step.content,
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
    }
    const usagePayload = this.buildTranscriptStepUsagePayload(step, auto);
    if (Object.keys(usagePayload).length > 0) {
      this.options.emit({
        type: "session.usage",
        sessionId: this.id,
        turnId: auto.id,
        usage: usagePayload,
      });
    }
  }

  private recordTranscriptPlannerSpeedUsage(
    activeTurn: ActiveTurn | AutonomousTurn,
    step: TranscriptStep,
  ): void {
    if (
      step.outputTokens === undefined ||
      !Number.isFinite(step.outputTokens) ||
      step.outputTokens <= 0
    ) {
      return;
    }
    const outputTokens = Math.floor(step.outputTokens);
    const thoughtTokens =
      step.thoughtTokens !== undefined &&
      Number.isFinite(step.thoughtTokens) &&
      step.thoughtTokens >= 0
        ? Math.floor(step.thoughtTokens)
        : undefined;
    // Intermediate tool-calling steps settle per-request immediately (like Cindy's
    // agy-request-usage relay); the final non-tool step is kept as fallback for turn end so
    // PromptResponse.usage supplies authoritative turn totals and thoughtTokens.
    if (step.toolCalls.length > 0) {
      activeTurn.tokenSpeed.observeRequestUsage({
        outputTokens,
        ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
      });
    } else {
      activeTurn.finalTranscriptUsage = {
        outputTokens,
        ...(thoughtTokens !== undefined ? { thoughtTokens } : {}),
      };
    }
  }

  private buildTranscriptStepUsagePayload(
    step: TranscriptStep,
    activeTurn?: ActiveTurn | AutonomousTurn,
  ): ProviderUsage {
    if (activeTurn) {
      if (step.inputTokens !== undefined) activeTurn.lastUsage.inputTokens = step.inputTokens;
      if (step.cacheReadTokens !== undefined)
        activeTurn.lastUsage.cachedInputTokens = step.cacheReadTokens;
      if (step.outputTokens !== undefined) activeTurn.lastUsage.outputTokens = step.outputTokens;
    }
    const payload: ProviderUsage = { ...activeTurn?.lastUsage };
    if (step.inputTokens !== undefined) payload.inputTokens = step.inputTokens;
    if (step.cacheReadTokens !== undefined) payload.cachedInputTokens = step.cacheReadTokens;
    if (step.outputTokens !== undefined) payload.outputTokens = step.outputTokens;
    if (this.latestContextWindowUsedTokens !== undefined) {
      payload.contextWindowUsedTokens = this.latestContextWindowUsedTokens;
      const maxTokens = this.resolveContextWindowMaxTokens();
      if (maxTokens !== undefined) {
        payload.contextWindowMaxTokens = maxTokens;
      }
    }
    const speedSnapshot = activeTurn?.tokenSpeed.snapshot();
    if (speedSnapshot) payload.tokenSpeed = speedSnapshot;
    return payload;
  }

  private enqueueAutonomousToolCalls(auto: AutonomousTurn, step: TranscriptStep): void {
    auto.awaitingPlannerResponse = true;
    auto.sawTerminalPlannerResponse = false;
    auto.lastPlannerStepIndex = Math.max(auto.lastPlannerStepIndex, step.stepIndex);
    auto.transcriptReportedWaiting = false;
    auto.waitingSince = null;
    step.toolCalls.forEach((call, index) => {
      const payload: AcpToolCallPayload = {
        toolCallId: call.id ?? `wakeup-tool-${step.stepIndex}-${index}`,
        title: call.name,
        status: "in_progress",
        rawInput: call.args,
      };
      auto.pendingTranscriptTools.push(payload);
      if (!auto.receivedAcpUpdates) {
        auto.tokenSpeed.observeToolCall(payload.toolCallId, "in_progress");
        this.synthesizedWakeupToolIds.add(payload.toolCallId);
        this.emitToolCallTimeline(payload, step.createdAt);
      }
      this.inspectToolSideEffects(payload, "transcript");
    });
    this.syncAutonomousToolStallGuard(auto);
  }

  private failAutonomousPlannerStep(auto: AutonomousTurn, step: TranscriptStep): void {
    const message = step.error || "Autonomous wakeup turn failed";
    if (!auto.receivedAcpUpdates) {
      this.options.emit({
        type: "timeline.item",
        sessionId: this.id,
        item: {
          type: "error",
          id: `wakeup-err-${step.stepIndex}`,
          message,
        },
        ...(step.createdAt ? { timestamp: step.createdAt } : {}),
      });
    }
    this.settleAutonomousTurn("failed", { message, code: "PROCESS_FAILED" });
  }

  private applyAutonomousToolResultStep(auto: AutonomousTurn, step: TranscriptStep): void {
    auto.transcriptReportedWaiting = false;
    auto.waitingSince = null;
    const pending = auto.pendingTranscriptTools.shift()!;
    const output = extractTranscriptToolResultOutput(step);
    const isFailed = step.status === "ERROR";
    const updatedPayload: AcpToolCallPayload = {
      ...pending,
      status: isFailed ? "failed" : "completed",
      ...(output !== undefined ? { rawOutput: isFailed ? { error: output } : { output } } : {}),
    };
    if (!auto.receivedAcpUpdates) {
      auto.tokenSpeed.observeToolCall(updatedPayload.toolCallId, isFailed ? "failed" : "completed");
      this.synthesizedWakeupToolIds.add(updatedPayload.toolCallId);
      this.emitToolCallTimeline(updatedPayload, step.createdAt);
    }
    this.inspectToolSideEffects(updatedPayload, "transcript");
    this.syncAutonomousToolStallGuard(auto);
    if (!auto.awaitingPlannerResponse) {
      this.scheduleAutonomousSettleCheck(AUTONOMOUS_TRANSCRIPT_SETTLE_MS);
    }
  }

  private acknowledgeWakeupTask(wakeup: SystemWakeupInfo): void {
    if (wakeup.allTasksAndSubagentsStopped) {
      this.activeBackgroundTasks.clear();
      this.subagents.settleAllRunning("canceled");
      return;
    }
    this.clearConditionalTimers(wakeup);
    const candidates = [wakeup.finishedTaskId, wakeup.failedTaskId, wakeup.sender].filter(
      (id): id is string => Boolean(id),
    );
    for (const candidate of candidates) {
      const exact = this.activeBackgroundTasks.get(candidate);
      if (exact) {
        if (!exact.persistent || Boolean(wakeup.failedTaskId)) {
          this.activeBackgroundTasks.delete(candidate);
        }
        return;
      }
    }
    // Also clear any synthetic one-shot schedule:<key> if a schedule/timer wakeup arrived
    if (
      wakeup.sender === "scheduler" ||
      wakeup.sender?.includes("schedule") ||
      (candidates.length === 0 && this.activeBackgroundTasks.size > 0)
    ) {
      this.clearScheduleWakeupTask(wakeup.message);
    }
  }

  private clearConditionalTimers(wakeup: SystemWakeupInfo): void {
    const matchedSenders = [wakeup.sender, wakeup.finishedTaskId, wakeup.failedTaskId].filter(
      (id): id is string => Boolean(id),
    );
    if (matchedSenders.length === 0) return;
    for (const [taskId, entry] of this.activeBackgroundTasks) {
      if (entry.persistent || !entry.timerCondition) continue;
      if (entry.timerCondition === "any" || matchedSenders.includes(entry.timerCondition)) {
        this.activeBackgroundTasks.delete(taskId);
      }
    }
  }

  private clearScheduleWakeupTask(wakeupMessage: string): void {
    let fallbackTaskId: string | null = null;
    for (const [taskId, entry] of this.activeBackgroundTasks) {
      if ((!entry.isSchedule && !taskId.startsWith("schedule:")) || entry.persistent) continue;
      if (entry.prompt && wakeupMessage.includes(entry.prompt)) {
        this.activeBackgroundTasks.delete(taskId);
        return;
      }
      fallbackTaskId ??= taskId;
    }
    if (fallbackTaskId) {
      this.activeBackgroundTasks.delete(fallbackTaskId);
    }
  }

  private ensureAutonomousTurn(source: "acp" | "transcript"): AutonomousTurn {
    if (this.autonomousTurn) return this.autonomousTurn;
    this.resetTurnState();
    const turnId = `wakeup-${++this.wakeupSeq}`;
    this.lastActiveTurnScope = turnId;
    const tokenSpeed = new AntigravityTokenSpeedObserver({
      model: this.effectiveModelId(),
    });
    tokenSpeed.beginTurn();
    const auto: AutonomousTurn = {
      id: turnId,
      source,
      receivedAcpUpdates: source === "acp",
      sawTranscriptActivity: source === "transcript",
      awaitingPlannerResponse: true,
      sawTerminalPlannerResponse: false,
      lastActivityAt: Date.now(),
      lastPlannerStepIndex: this.lastRootStepIndex,
      transcriptReportedWaiting: false,
      waitingSince: null,
      pendingTranscriptTools: [],
      settleTimer: null,
      toolStallTimer: null,
      tokenSpeed,
      lastUsage: {},
    };
    this.autonomousTurn = auto;
    this.options.emit({
      type: "session.turn",
      sessionId: this.id,
      turnId,
      state: "started",
    });
    return auto;
  }

  private isAutonomousToolWaitingForApproval(auto: AutonomousTurn): boolean {
    if (auto.transcriptReportedWaiting) return true;
    if (!this.conversationId) return false;
    return isConversationStepWaitingForApproval(
      resolveConversationDatabasePath(this.dataDir, this.conversationId),
      auto.lastPlannerStepIndex,
    );
  }

  private syncAutonomousToolStallGuard(auto: AutonomousTurn): void {
    const shouldMonitor =
      this.autonomousTurn === auto &&
      !this.driver?.skipPermissions &&
      auto.pendingTranscriptTools.length > 0 &&
      this.pendingPermissions.size === 0;
    if (!shouldMonitor) {
      auto.waitingSince = null;
      this.clearAutonomousToolStallTimeout(auto);
      return;
    }
    this.clearAutonomousToolStallTimeout(auto);
    const pollMs = Math.min(250, Math.max(25, Math.floor(this.autonomousToolStallTimeoutMs / 3)));
    const timer = setTimeout(() => {
      auto.toolStallTimer = null;
      if (this.autonomousTurn !== auto || this.closed) return;
      if (
        auto.pendingTranscriptTools.length === 0 ||
        this.pendingPermissions.size > 0 ||
        this.driver?.skipPermissions
      ) {
        auto.waitingSince = null;
        return;
      }
      if (this.isAutonomousToolWaitingForApproval(auto)) {
        const now = Date.now();
        if (auto.waitingSince === null) {
          auto.waitingSince = now;
        }
        if (now - auto.waitingSince >= this.autonomousToolStallTimeoutMs) {
          void this.abortStalledAutonomousTools(
            auto,
            "Background wakeup cannot prompt for interactive tool approval after a turn has ended. Switch session mode to Full access for unattended background tool execution.",
          );
          return;
        }
      } else {
        auto.waitingSince = null;
      }
      this.syncAutonomousToolStallGuard(auto);
    }, pollMs);
    unrefTimer(timer);
    auto.toolStallTimer = timer;
  }

  private clearAutonomousToolStallTimeout(auto: AutonomousTurn): void {
    if (auto.toolStallTimer) {
      clearTimeout(auto.toolStallTimer);
      auto.toolStallTimer = null;
    }
  }

  private async abortStalledAutonomousTools(auto: AutonomousTurn, reason: string): Promise<void> {
    if (this.conversationId) {
      this.driver?.notify("session/cancel", { sessionId: this.conversationId });
    }
    const emittedFailedIds = new Set<string>();
    for (const pending of auto.pendingTranscriptTools.splice(0)) {
      const failedPayload: AcpToolCallPayload = {
        ...pending,
        status: "failed",
        rawOutput: { error: reason },
      };
      const existingAcp = this.turnTools.get(pending.toolCallId);
      if (existingAcp) {
        const merged = mergeAcpToolCall(existingAcp, failedPayload);
        this.turnTools.set(pending.toolCallId, merged);
        emittedFailedIds.add(pending.toolCallId);
        this.emitToolCallTimeline(merged);
      } else if (!auto.receivedAcpUpdates) {
        emittedFailedIds.add(pending.toolCallId);
        this.emitToolCallTimeline(failedPayload);
      }
    }
    if (auto.receivedAcpUpdates) {
      for (const [id, tool] of this.turnTools) {
        if (emittedFailedIds.has(id) || tool.status === "completed" || tool.status === "failed") {
          continue;
        }
        const failedTool: AcpToolCallPayload = {
          ...tool,
          status: "failed",
          rawOutput: { error: reason },
        };
        this.turnTools.set(id, failedTool);
        this.emitToolCallTimeline(failedTool);
      }
    }
    auto.awaitingPlannerResponse = false;
    await this.retireDriver();
    if (this.autonomousTurn === auto) {
      this.settleAutonomousTurn("completed");
    }
  }

  private clearAutonomousTimers(auto: AutonomousTurn): void {
    if (auto.settleTimer) {
      clearTimeout(auto.settleTimer);
      auto.settleTimer = null;
    }
    this.clearAutonomousToolStallTimeout(auto);
  }

  private scheduleAutonomousSettleCheck(delayMs = AUTONOMOUS_TRANSCRIPT_SETTLE_MS): void {
    const auto = this.autonomousTurn;
    if (!auto || this.closed) return;
    if (auto.settleTimer) {
      clearTimeout(auto.settleTimer);
      auto.settleTimer = null;
    }
    const timer = setTimeout(() => {
      void this.trySettleAutonomousTurn(auto);
    }, delayMs);
    unrefTimer(timer);
    auto.settleTimer = timer;
  }

  private async trySettleAutonomousTurn(auto: AutonomousTurn): Promise<void> {
    if (this.closed || this.autonomousTurn !== auto) return;
    await this.syncRootTranscript();
    if (this.closed || this.autonomousTurn !== auto) return;

    if (this.pendingPermissions.size > 0) return;
    if (auto.pendingTranscriptTools.length > 0) return;
    const hasUnfinishedAcpTools = [...this.turnTools.values()].some(
      (tool) => tool.status !== "completed" && tool.status !== "failed",
    );

    if (auto.awaitingPlannerResponse) {
      const canSettleOrphanAcp =
        auto.source === "acp" && !auto.sawTranscriptActivity && !hasUnfinishedAcpTools;
      if (!canSettleOrphanAcp) return;
      const elapsedMs = Date.now() - auto.lastActivityAt;
      if (elapsedMs < this.autonomousOrphanAcpSettleMs) {
        this.scheduleAutonomousSettleCheck(
          Math.max(20, this.autonomousOrphanAcpSettleMs - elapsedMs),
        );
        return;
      }
    } else if (!auto.sawTerminalPlannerResponse && hasUnfinishedAcpTools) {
      return;
    }

    this.settleAutonomousTurn("completed");
  }

  private settleAutonomousTurn(
    state: "completed" | "failed" | "canceled",
    error?: ProviderError,
  ): void {
    const auto = this.autonomousTurn;
    if (!auto) return;
    this.clearAutonomousTimers(auto);
    this.autonomousTurn = null;
    if (state === "completed") {
      const finalSpeedUsage = resolveFinalSpeedUsage(
        undefined,
        auto.finalTranscriptUsage,
        auto.lastUsage.outputTokens,
        auto.tokenSpeed.settledOutputTokens,
      );
      const speedSnapshot = auto.tokenSpeed.finishTurn(finalSpeedUsage);
      if (speedSnapshot) {
        const maxTokens =
          this.latestContextWindowUsedTokens !== undefined
            ? this.resolveContextWindowMaxTokens()
            : undefined;
        this.options.emit({
          type: "session.usage",
          sessionId: this.id,
          turnId: auto.id,
          usage: {
            ...auto.lastUsage,
            ...(this.latestContextWindowUsedTokens !== undefined
              ? { contextWindowUsedTokens: this.latestContextWindowUsedTokens }
              : {}),
            ...(maxTokens !== undefined ? { contextWindowMaxTokens: maxTokens } : {}),
            tokenSpeed: speedSnapshot,
          },
        });
      }
    } else {
      auto.tokenSpeed.dispose();
    }
    this.settleTurnTools(state === "completed" ? "completed" : "failed");
    this.options.emit({
      type: "session.turn",
      sessionId: this.id,
      turnId: auto.id,
      state,
      ...(error ? { error } : {}),
    });
  }

  private inspectToolSideEffects(tool: AcpToolCallPayload, source: "acp" | "transcript"): void {
    const launchInfo = extractSubagentLaunchInfo(tool, this.options.config.cwd);
    if (launchInfo) {
      this.subagents.registerLaunch(this.id, launchInfo);
    }
    const control = extractSubagentControlAction(tool);
    if (control) {
      this.subagents.applyControlAction(control);
    }
    const listSnapshot = extractSubagentListSnapshot(tool);
    if (listSnapshot) {
      void this.subagents.reconcileActiveList(listSnapshot);
    }
    this.recordBackgroundTaskSides(tool, source);
  }

  private recordBackgroundTaskSides(tool: AcpToolCallPayload, source: "acp" | "transcript"): void {
    if (this.replayWindow !== null) return;
    if (tool.status === "failed") {
      this.removeFailedScheduleLaunch(tool.toolCallId, source);
      const killedTask = extractBackgroundTaskKill(tool);
      if (killedTask) {
        this.activeBackgroundTasks.delete(killedTask);
      }
      return;
    }
    const bgLaunch = extractBackgroundTaskLaunch(tool);
    if (bgLaunch) {
      this.upsertBackgroundTaskLaunch(tool.toolCallId, bgLaunch, source);
    }
    const killedTask = extractBackgroundTaskKill(tool);
    if (killedTask) {
      this.activeBackgroundTasks.delete(killedTask);
    }
    const terminalStatusTask = extractBackgroundTaskTerminalStatus(tool);
    if (terminalStatusTask) {
      this.activeBackgroundTasks.delete(terminalStatusTask);
    }
    const taskListSnapshot = extractBackgroundTaskListSnapshot(tool);
    if (taskListSnapshot) {
      this.reconcileActiveBackgroundTasks(taskListSnapshot);
    }
  }

  private reconcileActiveBackgroundTasks(runningTaskIds: readonly string[]): void {
    const runningSet = new Set(runningTaskIds);
    for (const taskId of this.activeBackgroundTasks.keys()) {
      if (runningSet.has(taskId)) continue;
      if (taskId.startsWith("schedule:") && runningSet.size > 0) continue;
      this.activeBackgroundTasks.delete(taskId);
    }
  }

  private removeFailedScheduleLaunch(toolCallId: string, source: "acp" | "transcript"): void {
    for (const [key, entry] of this.activeBackgroundTasks) {
      const matched =
        source === "acp" ? entry.acpToolId === toolCallId : entry.transcriptToolId === toolCallId;
      if (matched) {
        this.activeBackgroundTasks.delete(key);
        return;
      }
    }
  }

  private upsertBackgroundTaskLaunch(
    toolCallId: string,
    bgLaunch: BackgroundTaskInfo,
    source: "acp" | "transcript",
  ): void {
    if (!bgLaunch.isSchedule) {
      this.activeBackgroundTasks.set(bgLaunch.taskId, { persistent: bgLaunch.persistent });
      return;
    }
    const matchedKey = this.findMatchingScheduleTaskKey(toolCallId, bgLaunch, source);
    const existing = matchedKey ? this.activeBackgroundTasks.get(matchedKey) : undefined;
    if (matchedKey && matchedKey !== bgLaunch.taskId && !bgLaunch.taskId.startsWith("schedule:")) {
      this.activeBackgroundTasks.delete(matchedKey);
    }
    const targetKey =
      matchedKey && bgLaunch.taskId.startsWith("schedule:") ? matchedKey : bgLaunch.taskId;
    const timerCondition = bgLaunch.timerCondition ?? existing?.timerCondition;
    this.activeBackgroundTasks.set(targetKey, {
      ...existing,
      persistent: bgLaunch.persistent,
      isSchedule: true,
      ...(bgLaunch.prompt ? { prompt: bgLaunch.prompt } : {}),
      ...(bgLaunch.scheduleSignature ? { scheduleSignature: bgLaunch.scheduleSignature } : {}),
      ...(timerCondition ? { timerCondition } : {}),
      turnScope: existing?.turnScope ?? this.lastActiveTurnScope,
      ...(source === "acp" ? { acpToolId: toolCallId } : { transcriptToolId: toolCallId }),
    });
  }

  private findMatchingScheduleTaskKey(
    toolCallId: string,
    bgLaunch: BackgroundTaskInfo,
    source: "acp" | "transcript",
  ): string | undefined {
    for (const [key, entry] of this.activeBackgroundTasks) {
      const sameTool =
        source === "acp" ? entry.acpToolId === toolCallId : entry.transcriptToolId === toolCallId;
      if (sameTool) return key;
    }
    if (this.activeBackgroundTasks.has(bgLaunch.taskId)) {
      return bgLaunch.taskId;
    }
    for (const [key, entry] of this.activeBackgroundTasks) {
      if (!entry.isSchedule) continue;
      if (entry.turnScope !== this.lastActiveTurnScope) continue;
      if (entry.scheduleSignature !== bgLaunch.scheduleSignature) continue;
      const channelFree = source === "acp" ? !entry.acpToolId : !entry.transcriptToolId;
      if (channelFree) return key;
    }
    return undefined;
  }

  private isPostTurnLive(): boolean {
    return (
      this.turn === null &&
      this.replayWindow === null &&
      this.driverHasStartedPrompt &&
      !this.suppressPostCancelWakeups
    );
  }

  private shouldDropSessionUpdate(): boolean {
    if (this.replayWindow === "skip") return true;
    if (this.replayWindow === null && this.turn === null) {
      if (!this.driverHasStartedPrompt || this.suppressPostCancelWakeups) return true;
    }
    return false;
  }

  private markAutonomousAcpActivity(auto: AutonomousTurn): void {
    auto.receivedAcpUpdates = true;
    auto.lastActivityAt = Date.now();
    auto.waitingSince = null;
    this.syncAutonomousToolStallGuard(auto);
    if (!auto.awaitingPlannerResponse) {
      this.scheduleAutonomousSettleCheck(AUTONOMOUS_TRANSCRIPT_SETTLE_MS);
    } else if (auto.source === "acp" && !auto.sawTranscriptActivity) {
      this.scheduleAutonomousSettleCheck(this.autonomousOrphanAcpSettleMs);
    }
  }

  private handleNotification(driver: DriverProcess, method: string, params: unknown): void {
    if (this.driver !== driver || this.closed || method !== "session/update") return;
    this.sessionUpdateSeq += 1;
    const parsed = acpSessionNotificationParamsSchema.safeParse(params);
    if (!parsed.success) return;
    if (this.conversationId && parsed.data.sessionId !== this.conversationId) return;

    this.applySessionUpdate(parsed.data.update);
  }

  private applySessionUpdate(update: AcpSessionUpdate): void {
    if (update.sessionUpdate === "available_commands_update") {
      this.applyAvailableCommandsUpdate(update);
      return;
    }

    if (this.shouldDropSessionUpdate()) return;
    const filteredUpdate = this.filterPostTurnCatchupUpdate(update);
    if (!filteredUpdate) return;
    update = filteredUpdate;

    const isPostTurnLive = this.isPostTurnLive();

    if (update.sessionUpdate === "usage_update") {
      if (isPostTurnLive && this.autonomousTurn) {
        this.markAutonomousAcpActivity(this.autonomousTurn);
      }
      this.emitUsageUpdate(update);
      return;
    }

    if (
      update.sessionUpdate === "agent_message_chunk" ||
      update.sessionUpdate === "agent_thought_chunk" ||
      update.sessionUpdate === "user_message_chunk"
    ) {
      this.applyChunkSessionUpdate(update, isPostTurnLive);
      return;
    }

    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      this.applyToolSessionUpdate(update, isPostTurnLive);
    }
  }

  private applyAvailableCommandsUpdate(
    update: Extract<AcpSessionUpdate, { sessionUpdate: "available_commands_update" }>,
  ): void {
    this.availableCommands = update.availableCommands.map((cmd) => ({
      name: cmd.name,
      kind: antigravityBuiltInCommands.has(cmd.name) ? ("command" as const) : ("skill" as const),
      description: cmd.description,
      ...(cmd.input?.hint ? { argumentHint: cmd.input.hint } : {}),
    }));
    this.options.emit({
      type: "session.commands",
      sessionId: this.id,
      commands: this.availableCommands,
    });
  }

  private applyChunkSessionUpdate(
    update: Extract<
      AcpSessionUpdate,
      {
        sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk";
      }
    >,
    isPostTurnLive: boolean,
  ): void {
    if (
      isPostTurnLive &&
      update.sessionUpdate !== "user_message_chunk" &&
      update.content.type === "text" &&
      Boolean(update.content.text)
    ) {
      this.markAutonomousAcpActivity(this.ensureAutonomousTurn("acp"));
    }
    this.applyChunkUpdate(update);
  }

  private applyToolSessionUpdate(
    update: Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>,
    isPostTurnLive: boolean,
  ): void {
    if (relayedSubagentToolCallId.test(update.toolCallId)) return;
    if (this.turn) this.turn.lastAssistantMessage = undefined;
    if (isPostTurnLive) {
      this.markPostTurnToolActivity(update);
    }
    this.chunkIds.clear();
    this.chunkEpoch += 1;
    const merged = mergeAcpToolCall(this.turnTools.get(update.toolCallId), update);
    this.turnTools.set(update.toolCallId, merged);
    const activeTurn = this.turn ?? this.autonomousTurn;
    const speedRefreshDue =
      activeTurn?.tokenSpeed.observeToolCall(merged.toolCallId, merged.status ?? undefined) ??
      false;
    this.inspectToolSideEffects(merged, "acp");
    this.emitToolCallTimeline(merged);
    if (speedRefreshDue && activeTurn) {
      this.emitLiveTokenSpeedUsage(activeTurn);
    }
  }

  private emitToolCallTimeline(tool: AcpToolCallPayload, timestamp?: string): void {
    const mcpServerNames = Object.keys(this.options.config.mcpServers ?? {});
    for (const item of mapAcpToolCallTimeline(tool, mcpServerNames)) {
      this.options.emit({
        type: "timeline.item",
        sessionId: this.id,
        item,
        ...(timestamp ? { timestamp } : {}),
      });
    }
  }

  private markPostTurnToolActivity(
    update: Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>,
  ): void {
    if (this.autonomousTurn) {
      if (
        update.sessionUpdate === "tool_call" &&
        !this.turnTools.has(update.toolCallId) &&
        update.status !== "completed" &&
        update.status !== "failed"
      ) {
        this.autonomousTurn.sawTerminalPlannerResponse = false;
      }
      this.markAutonomousAcpActivity(this.autonomousTurn);
      return;
    }
    const isTerminalTool = update.status === "completed" || update.status === "failed";
    const isExistingTurnToolUpdate =
      update.sessionUpdate === "tool_call_update" && this.turnTools.has(update.toolCallId);
    if (!isTerminalTool && !isExistingTurnToolUpdate) {
      this.markAutonomousAcpActivity(this.ensureAutonomousTurn("acp"));
    }
  }

  private emitUsageUpdate(
    update: Extract<AcpSessionUpdate, { sessionUpdate: "usage_update" }>,
  ): void {
    if (update.used !== undefined) {
      this.latestContextWindowUsedTokens = update.used;
    }
    if (update.size !== undefined && update.size > 0) {
      this.latestContextWindowMaxTokens = {
        model: this.effectiveModelId(),
        maxTokens: update.size,
      };
    }
    const activeTurn = this.turn ?? this.autonomousTurn;
    if (activeTurn) {
      recordTurnUsageFromUpdate(activeTurn.lastUsage, update);
    }
    const resolvedMaxTokens =
      update.size ?? (update.used !== undefined ? this.resolveContextWindowMaxTokens() : undefined);
    this.options.emit({
      type: "session.usage",
      sessionId: this.id,
      ...(activeTurn ? { turnId: activeTurn.id } : {}),
      usage: buildUsageUpdatePayload(update, activeTurn, resolvedMaxTokens),
    });
  }

  private emitLiveTokenSpeedUsage(activeTurn: ActiveTurn | AutonomousTurn): void {
    const speedSnapshot = activeTurn.tokenSpeed.snapshot();
    if (!speedSnapshot) return;
    const maxTokens =
      this.latestContextWindowUsedTokens !== undefined
        ? this.resolveContextWindowMaxTokens()
        : undefined;
    this.options.emit({
      type: "session.usage",
      sessionId: this.id,
      turnId: activeTurn.id,
      usage: {
        ...activeTurn.lastUsage,
        ...(this.latestContextWindowUsedTokens !== undefined
          ? { contextWindowUsedTokens: this.latestContextWindowUsedTokens }
          : {}),
        ...(maxTokens !== undefined ? { contextWindowMaxTokens: maxTokens } : {}),
        tokenSpeed: speedSnapshot,
      },
    });
  }

  private reportQuotaLimit(text: string, turnId: string): void {
    const quotaLimit = readQuotaLimit(text, this.effectiveModelId(), Date.now());
    if (quotaLimit) {
      this.options.emit({
        type: "session.usage",
        sessionId: this.id,
        turnId,
        usage: {},
        quotaLimit,
      });
    }
  }

  private recordLastAssistantMessage(
    updateKind: AcpSessionUpdate["sessionUpdate"],
    text: string,
  ): void {
    if (this.replayWindow !== null || updateKind !== "agent_message_chunk") return;
    if (this.turn) this.turn.lastAssistantMessage = text;
    const active = this.turn ?? this.autonomousTurn;
    if (active && !this.turn?.interrupted && text.length <= 512 && text.includes("⚠")) {
      this.reportQuotaLimit(text, active.id);
    }
  }

  private applyChunkUpdate(
    update: Extract<
      AcpSessionUpdate,
      {
        sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk";
      }
    >,
  ): void {
    if (update.sessionUpdate === "user_message_chunk") {
      if (this.replayWindow !== "replay") {
        this.chunkIds.clear();
        return;
      }
      this.chunkIds.delete("agent_message_chunk");
      this.chunkIds.delete("agent_thought_chunk");
      if (update.content.type !== "text" || !update.content.text) return;
      const itemId = this.resolveChunkId("user_message_chunk", update.messageId);
      const nextText = `${this.chunkTexts.get(itemId) ?? ""}${update.content.text}`;
      this.chunkTexts.set(itemId, nextText);
      this.options.emit({
        type: "timeline.item",
        sessionId: this.id,
        item: {
          type: "user_message",
          id: itemId,
          text: nextText,
          ...(update.messageId ? { messageId: update.messageId } : {}),
        },
      });
      return;
    }
    this.chunkIds.delete(
      update.sessionUpdate === "agent_message_chunk"
        ? "agent_thought_chunk"
        : "agent_message_chunk",
    );
    this.chunkIds.delete("user_message_chunk");
    if (update.content.type !== "text" || !update.content.text) return;
    const activeTurn = this.replayWindow === null ? (this.turn ?? this.autonomousTurn) : null;
    const chunkKind = update.sessionUpdate === "agent_thought_chunk" ? "thinking" : "visible";
    const refreshDue = activeTurn
      ? activeTurn.tokenSpeed.observeChunk(chunkKind, update.content.text)
      : false;
    const itemId = this.resolveChunkId(update.sessionUpdate, update.messageId);
    const nextText = `${this.chunkTexts.get(itemId) ?? ""}${update.content.text}`;
    this.chunkTexts.set(itemId, nextText);
    this.recordLastAssistantMessage(update.sessionUpdate, nextText);
    this.options.emit({
      type: "timeline.item",
      sessionId: this.id,
      item:
        update.sessionUpdate === "agent_thought_chunk"
          ? { type: "reasoning", id: itemId, text: nextText }
          : {
              type: "assistant_message",
              id: itemId,
              text: nextText,
              ...(update.messageId ? { messageId: update.messageId } : {}),
            },
    });
    if (refreshDue && activeTurn) {
      this.emitLiveTokenSpeedUsage(activeTurn);
    }
  }

  private handleServerRequest(
    driver: DriverProcess,
    rpcId: string | number,
    method: string,
    params: unknown,
  ): void {
    if (this.driver !== driver || this.closed) {
      driver.respondError(rpcId, -32603, "Session is closed");
      return;
    }

    if (method === "session/request_permission") {
      const parsed = acpRequestPermissionParamsSchema.safeParse(params);
      if (!parsed.success) {
        driver.respondError(rpcId, -32602, "Invalid session/request_permission params");
        return;
      }
      this.handleToolPermissionRequest(driver, rpcId, parsed.data);
      return;
    }

    if (method === "elicitation/create") {
      const parsed = acpElicitationParamsSchema.safeParse(params);
      if (!parsed.success) {
        driver.respondError(rpcId, -32602, "Invalid elicitation/create params");
        return;
      }
      this.handleElicitationRequest(rpcId, parsed.data);
      return;
    }

    driver.respondError(rpcId, -32601, `Unsupported client method: ${method}`);
  }

  private handleToolPermissionRequest(
    driver: DriverProcess,
    rpcId: string | number,
    request: AcpRequestPermissionParams,
  ): void {
    const isRootSession = !this.conversationId || request.sessionId === this.conversationId;
    const mergedTool = isRootSession
      ? mergeAcpToolCall(this.turnTools.get(request.toolCall.toolCallId), request.toolCall)
      : request.toolCall;
    if (isRootSession) {
      this.turnTools.set(request.toolCall.toolCallId, mergedTool);
    }
    const name = inferToolName(mergedTool);
    const input = asJsonRecord(mergedTool.rawInput);
    const questions = parseToolPermissionQuestions(mergedTool, name, request.options);
    if (questions) {
      this.handleToolQuestionPermissionRequest(
        rpcId,
        isRootSession,
        mergedTool,
        input,
        request.options,
        questions,
      );
      return;
    }

    const detail = mapAcpToolDetail(mergedTool, name, input);

    if (this.shouldAutoApproveTool(mergedTool, detail)) {
      const allowOption = selectPermissionOption(request.options, { behavior: "allow" });
      driver.respond(
        rpcId,
        allowOption
          ? { outcome: { outcome: "selected", optionId: allowOption.optionId } }
          : { outcome: { outcome: "cancelled" } },
      );
      return;
    }

    if (this.isPostTurnLive() && isRootSession) {
      this.ensureAutonomousTurn("acp");
    }

    const permissionId = `perm-${++this.permissionSeq}`;
    this.pendingPermissions.set(permissionId, {
      id: permissionId,
      rpcId,
      kind: "tool",
      toolCall: mergedTool,
      detail,
      options: request.options,
    });
    if (this.autonomousTurn) {
      this.syncAutonomousToolStallGuard(this.autonomousTurn);
    }

    const activeTurn = this.turn ?? this.autonomousTurn;
    const speedRefreshDue = activeTurn?.tokenSpeed.pauseInteraction(permissionId) ?? false;
    if (speedRefreshDue && activeTurn) {
      this.emitLiveTokenSpeedUsage(activeTurn);
    }
    this.options.emit({
      type: "session.permission",
      sessionId: this.id,
      request: {
        id: permissionId,
        name,
        kind: "tool",
        ...(mergedTool.title ? { title: mergedTool.title } : {}),
        ...(input ? { input } : {}),
        detail,
        actions: request.options.map((option) => {
          const behavior = option.kind.startsWith("allow") ? ("allow" as const) : ("deny" as const);
          return {
            id: option.optionId,
            label: option.name,
            behavior,
            variant: behavior === "allow" ? ("primary" as const) : ("danger" as const),
          };
        }),
      },
    });
  }

  private handleToolQuestionPermissionRequest(
    rpcId: string | number,
    isRootSession: boolean,
    mergedTool: AcpToolCallPayload,
    input: Record<string, JsonValue> | undefined,
    options: AcpPermissionOption[],
    questions: ParsedElicitationQuestion[],
  ): void {
    if (this.isPostTurnLive() && isRootSession) {
      this.ensureAutonomousTurn("acp");
    }

    const permissionId = `question-${++this.permissionSeq}`;
    this.pendingPermissions.set(permissionId, {
      id: permissionId,
      rpcId,
      kind: "question",
      transport: "permission",
      ...(isRootSession ? { toolCallId: mergedTool.toolCallId } : {}),
      questions,
      ...(input ? { rawInput: input } : {}),
      options,
    });
    if (this.autonomousTurn) {
      this.syncAutonomousToolStallGuard(this.autonomousTurn);
    }

    const customTitle =
      mergedTool.title && !/ask[_-]?questions?/i.test(mergedTool.title.trim())
        ? mergedTool.title
        : undefined;
    this.emitQuestionPermission(permissionId, questions, customTitle);
  }

  private handleElicitationRequest(rpcId: string | number, params: AcpElicitationParams): void {
    const isRootSession =
      !this.conversationId || !params.sessionId || params.sessionId === this.conversationId;
    if (this.isPostTurnLive() && isRootSession) {
      this.ensureAutonomousTurn("acp");
    }

    const questions = parseElicitationQuestions(params);
    const permissionId = `question-${++this.permissionSeq}`;
    this.pendingPermissions.set(permissionId, {
      id: permissionId,
      rpcId,
      kind: "question",
      transport: "elicitation",
      ...(isRootSession && params.toolCallId ? { toolCallId: params.toolCallId } : {}),
      questions,
    });
    if (this.autonomousTurn) {
      this.syncAutonomousToolStallGuard(this.autonomousTurn);
    }

    this.emitQuestionPermission(permissionId, questions, params.message);
  }

  private recordQuestionToolCallOutcome(
    toolCallId: string | undefined,
    questions: ParsedElicitationQuestion[],
    response: ProviderPermissionResponse,
  ): void {
    if (!toolCallId) return;
    const existing = this.turnTools.get(toolCallId);
    if (!existing) return;
    const updated: AcpToolCallPayload = {
      ...existing,
      rawOutput: { output: summarizeQuestionPermissionOutcome(questions, response) },
    };
    this.turnTools.set(toolCallId, updated);
    this.options.emit({
      type: "timeline.item",
      sessionId: this.id,
      item: mapAcpToolCall(updated, Object.keys(this.options.config.mcpServers ?? {})),
    });
  }

  private emitQuestionPermission(
    permissionId: string,
    questions: ParsedElicitationQuestion[],
    title?: string,
  ): void {
    const activeTurn = this.turn ?? this.autonomousTurn;
    const speedRefreshDue = activeTurn?.tokenSpeed.pauseInteraction(permissionId) ?? false;
    if (speedRefreshDue && activeTurn) {
      this.emitLiveTokenSpeedUsage(activeTurn);
    }
    this.options.emit({
      type: "session.permission",
      sessionId: this.id,
      request: {
        id: permissionId,
        name: "ask_question",
        kind: "question",
        ...(title ? { title } : {}),
        input: {
          questions: questions.map((question) => ({
            id: question.id,
            header: question.header,
            question: question.question,
            options: question.options.map(
              (option): Record<string, JsonValue> =>
                option.description
                  ? { label: option.label, description: option.description }
                  : { label: option.label },
            ),
            multiSelect: question.multiSelect,
            allowOther: question.allowOther,
            allowEmpty: question.allowEmpty,
          })),
        },
      },
    });
  }

  private shouldAutoApproveTool(
    toolCall: AcpToolCallPayload,
    detail: ProviderToolCallDetail,
  ): boolean {
    if (this.mode === "full-access") return true;
    if (this.isSessionImageRead(toolCall, detail)) return true;
    if (this.mode === "accept-edits" && isEditOrReadTool(toolCall)) return true;
    return false;
  }

  private isSessionImageRead(
    toolCall: AcpToolCallPayload,
    detail: ProviderToolCallDetail,
  ): boolean {
    if (!isNativeReadTool(toolCall)) return false;
    const targets = extractTargetPaths(toolCall, detail);
    if (targets.length === 0) return false;
    return targets.every((target) => this.files.ownsPath(target));
  }

  private autoApproveEligiblePendingPermissions(): void {
    for (const [id, pending] of this.pendingPermissions) {
      if (pending.kind !== "tool") continue;
      if (!this.shouldAutoApproveTool(pending.toolCall, pending.detail)) continue;
      this.pendingPermissions.delete(id);
      (this.turn ?? this.autonomousTurn)?.tokenSpeed.resumeInteraction(id);
      const allowOption = selectPermissionOption(pending.options, { behavior: "allow" });
      this.driver?.respond(
        pending.rpcId,
        allowOption
          ? { outcome: { outcome: "selected", optionId: allowOption.optionId } }
          : { outcome: { outcome: "cancelled" } },
      );
      this.options.emit({
        type: "session.permission_resolved",
        sessionId: this.id,
        permissionId: id,
      });
    }
    if (this.autonomousTurn) {
      this.autonomousTurn.lastActivityAt = Date.now();
      this.syncAutonomousToolStallGuard(this.autonomousTurn);
      this.scheduleAutonomousSettleCheck();
    }
  }

  private cancelAllPermissions(): void {
    (this.turn ?? this.autonomousTurn)?.tokenSpeed.resumeAllInteractions();
    for (const [id, pending] of this.pendingPermissions) {
      this.pendingPermissions.delete(id);
      if (pending.kind === "tool" || pending.transport === "permission") {
        this.driver?.respond(pending.rpcId, { outcome: { outcome: "cancelled" } });
      } else {
        this.driver?.respond(pending.rpcId, { action: "cancel" });
      }
      this.options.emit({
        type: "session.permission_resolved",
        sessionId: this.id,
        permissionId: id,
      });
    }
  }

  private resetTurnState(): void {
    this.chunkIds.clear();
    this.chunkTexts.clear();
    this.chunkEpoch = 0;
    this.turnTools.clear();
    this.foregroundTranscriptTools.length = 0;
  }

  private settleTurnTools(terminalStatus: "completed" | "failed"): void {
    for (const [id, tool] of this.turnTools) {
      if (tool.status === "completed" || tool.status === "failed") continue;
      const settled: AcpToolCallPayload = { ...tool, status: terminalStatus };
      this.turnTools.set(id, settled);
      this.emitToolCallTimeline(settled);
    }
  }

  private resolveChunkId(kind: string, messageId: string | null | undefined): string {
    if (messageId) {
      this.chunkIds.delete(kind);
      return this.chunkEpoch > 0
        ? `${kind}:${messageId}:${this.chunkEpoch}`
        : `${kind}:${messageId}`;
    }
    let existing = this.chunkIds.get(kind);
    if (!existing) {
      existing = `item-${++this.itemSeq}`;
      this.chunkIds.set(kind, existing);
    }
    return existing;
  }

  private currentPersistence(): ProviderPersistence | undefined {
    return this.conversationId
      ? { version: 1, data: { conversationId: this.conversationId } }
      : this.options.persistence;
  }

  private emitConfig(): void {
    const catalog = this.options.catalog();
    const selection = resolveModelSelection(
      this.model ?? undefined,
      this.thinkingOption ?? undefined,
      catalog,
    );
    this.options.emit({
      type: "session.config",
      sessionId: this.id,
      config: {
        ...(selection.model ? { model: selection.model } : {}),
        mode: this.mode,
        models: catalog.models,
        modes: catalog.modes,
        ...(selection.thinkingOption ? { thinkingOption: selection.thinkingOption } : {}),
        thinkingOptions:
          catalog.models.find((model) => model.id === this.effectiveModelId())?.thinkingOptions ??
          catalog.thinkingOptions ??
          [],
        settings: [],
      },
    });
  }

  private filterPostTurnCatchupUpdate(update: AcpSessionUpdate): AcpSessionUpdate | null {
    if (this.replayWindow !== null) return update;
    if (update.sessionUpdate === "user_message_chunk") {
      this.releasePostTurnCatchupFence();
      return update;
    }
    if (this.awaitingPostTurnCatchupEcho) {
      return null;
    }
    if (
      (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
      this.synthesizedWakeupToolIds.has(update.toolCallId)
    ) {
      return null;
    }
    if (!this.filteringSlashPostTurnCatchup || this.turn === null) {
      return update;
    }
    if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update" ||
      update.sessionUpdate === "usage_update"
    ) {
      return null;
    }
    if (
      update.sessionUpdate !== "agent_message_chunk" &&
      update.sessionUpdate !== "agent_thought_chunk"
    ) {
      return update;
    }
    return this.filterPreEchoWakeupChunk(update);
  }

  private filterPreEchoWakeupChunk(
    update: Extract<
      AcpSessionUpdate,
      { sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk" }
    >,
  ): AcpSessionUpdate | null {
    if (update.content.type !== "text" || !update.content.text) return update;
    const bufferKey = `${update.sessionUpdate}:${update.messageId ?? "default"}`;
    const previousBuffer = this.catchupChunkBuffers.get(bufferKey) ?? "";

    if (previousBuffer.length === 0 && update.content.text.trim().length === 0) {
      return null;
    }

    const candidates =
      update.sessionUpdate === "agent_thought_chunk"
        ? this.unstreamedWakeupThoughts
        : this.unstreamedWakeupMessages;
    if (candidates.length === 0) {
      this.releasePostTurnCatchupFence();
      return update;
    }

    const combined = `${previousBuffer}${update.content.text}`;

    if (matchesRecordedWakeupPrefix(candidates, combined)) {
      if (consumeExactWakeupMatch(candidates, combined)) {
        this.catchupChunkBuffers.delete(bufferKey);
      } else {
        this.catchupChunkBuffers.set(bufferKey, combined);
      }
      return null;
    }

    this.catchupChunkBuffers.delete(bufferKey);
    this.releasePostTurnCatchupFence();
    return {
      ...update,
      content: { ...update.content, text: combined },
    };
  }

  private armPostTurnCatchupFence(isSlashPrompt: boolean): void {
    this.catchupChunkBuffers.clear();
    if (!this.hasUnstreamedPostTurnSteps) {
      this.releasePostTurnCatchupFence();
      return;
    }
    this.hasUnstreamedPostTurnSteps = false;
    if (isSlashPrompt) {
      this.awaitingPostTurnCatchupEcho = false;
      this.filteringSlashPostTurnCatchup = true;
    } else {
      this.awaitingPostTurnCatchupEcho = true;
      this.filteringSlashPostTurnCatchup = false;
      this.unstreamedWakeupThoughts.length = 0;
      this.unstreamedWakeupMessages.length = 0;
    }
  }

  private releasePostTurnCatchupFence(): void {
    this.awaitingPostTurnCatchupEcho = false;
    this.filteringSlashPostTurnCatchup = false;
    this.unstreamedWakeupThoughts.length = 0;
    this.unstreamedWakeupMessages.length = 0;
    this.catchupChunkBuffers.clear();
  }

  private clearPostTurnCatchupState(): void {
    this.hasUnstreamedPostTurnSteps = false;
    this.releasePostTurnCatchupFence();
    this.synthesizedWakeupToolIds.clear();
  }

  private async retireDriver(): Promise<void> {
    if (this.driverRetirement) await this.driverRetirement;
    this.stopRootMonitor();
    this.driverHasStartedPrompt = false;
    this.suppressPostCancelWakeups = false;
    this.clearPostTurnCatchupState();
    this.driverInitPromise = null;
    this.activeBackgroundTasks.clear();
    this.subagents.settleAllRunning("canceled");
    const driver = this.driver;
    this.driver = null;
    this.driverCredential = null;
    if (!driver) return;
    const retirement = driver.stop();
    this.driverRetirement = retirement;
    await retirement;
    if (this.driverRetirement === retirement) this.driverRetirement = null;
  }
}

function matchesRecordedWakeupPrefix(candidates: readonly string[], accumulated: string): boolean {
  const trimmed = accumulated.trim();
  return candidates.some(
    (candidate) =>
      candidate.startsWith(accumulated) ||
      (trimmed.length > 0 && candidate.trim().startsWith(trimmed)),
  );
}

function isSlashCommandPromptText(nativeText: string): boolean {
  return /^\/[a-zA-Z0-9_:-]+(?:\s|$)/.test(nativeText.trimStart());
}

function consumeExactWakeupMatch(candidates: string[], accumulated: string): boolean {
  const trimmed = accumulated.trim();
  const index = candidates.findIndex(
    (candidate) =>
      candidate === accumulated || (trimmed.length > 0 && candidate.trim() === trimmed),
  );
  if (index < 0) return false;
  candidates.splice(index, 1);
  return true;
}

function parsePersistenceId(persistence: ProviderPersistence | undefined): string | null {
  if (!persistence) return null;
  const parsed = persistenceSchema.safeParse(persistence.data);
  if (!parsed.success) {
    throw new AntigravityError(
      "Invalid Antigravity session persistence state",
      "INVALID_PERSISTENCE",
    );
  }
  return parsed.data.conversationId ?? parsed.data.sessionId ?? null;
}

function toAcpMcpServers(
  mcpServers: Readonly<Record<string, ProviderMcpServerConfig>> | undefined,
): Array<Record<string, unknown>> {
  if (!mcpServers) return [];
  return Object.entries(mcpServers).map(([name, server]) => {
    if (server.type === "stdio") {
      return {
        name,
        command: server.command,
        args: server.args ?? [],
        env: Object.entries(server.env ?? {}).map(([envName, value]) => ({
          name: envName,
          value,
        })),
      };
    }
    return {
      type: server.type,
      name,
      url: server.url,
      headers: Object.entries(server.headers ?? {}).map(([headerName, value]) => ({
        name: headerName,
        value,
      })),
    };
  });
}

function asJsonRecord(value: unknown): Record<string, JsonValue> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, JsonValue>)
    : undefined;
}

function toNativeAcpModeId(mode: AntigravityModeId): "accept-edits" | "auto" | "plan" | "default" {
  if (mode === "accept-edits") return "accept-edits";
  if (mode === "auto") return "auto";
  if (mode === "plan") return "plan";
  return "default";
}

async function trySessionResume(driver: DriverProcess, loadParams: Record<string, unknown>) {
  try {
    return await driver.requestInit("session/resume", loadParams, acpSessionResultSchema);
  } catch (error) {
    if (isMethodNotFoundError(error)) return null;
    throw error;
  }
}

function recordTurnUsageFromResponse(target: TurnTokenUsage, usage: PromptResponseUsage): void {
  const cachedInputTokens = usage.cachedInputTokens ?? usage.cachedReadTokens;
  if (usage.inputTokens !== undefined) target.inputTokens = usage.inputTokens;
  if (usage.outputTokens !== undefined) target.outputTokens = usage.outputTokens;
  if (cachedInputTokens !== undefined) target.cachedInputTokens = cachedInputTokens;
  if (usage.totalCostUsd !== undefined) target.totalCostUsd = usage.totalCostUsd;
}

function resolveFinalSpeedUsage(
  promptUsage: PromptResponseUsage | undefined,
  finalTranscriptUsage: TranscriptFinalUsage | undefined,
  lastOutputTokens: number | undefined,
  settledOutputTokens: number,
) {
  if (promptUsage?.outputTokens !== undefined) {
    return promptUsage;
  }
  if (finalTranscriptUsage) {
    return {
      outputTokens: settledOutputTokens + finalTranscriptUsage.outputTokens,
      ...(finalTranscriptUsage.thoughtTokens !== undefined
        ? { thoughtTokens: finalTranscriptUsage.thoughtTokens }
        : {}),
    };
  }
  if (lastOutputTokens !== undefined && settledOutputTokens === 0) {
    return { outputTokens: lastOutputTokens };
  }
  return undefined;
}

function recordTurnUsageFromUpdate(
  target: TurnTokenUsage,
  update: Extract<AcpSessionUpdate, { sessionUpdate: "usage_update" }>,
): void {
  const cachedInputTokens = update.cachedInputTokens ?? update.cachedReadTokens;
  if (update.inputTokens !== undefined) target.inputTokens = update.inputTokens;
  if (update.outputTokens !== undefined) target.outputTokens = update.outputTokens;
  if (cachedInputTokens !== undefined) target.cachedInputTokens = cachedInputTokens;
  if (update.cost?.amount !== undefined) target.totalCostUsd = update.cost.amount;
}

function buildUsageUpdatePayload(
  update: Extract<AcpSessionUpdate, { sessionUpdate: "usage_update" }>,
  activeTurn: ActiveTurn | AutonomousTurn | null,
  resolvedMaxTokens: number | undefined,
): ProviderUsage {
  const cachedInputTokens = update.cachedInputTokens ?? update.cachedReadTokens;
  const payload: ProviderUsage = { ...activeTurn?.lastUsage };
  if (update.inputTokens !== undefined) payload.inputTokens = update.inputTokens;
  if (update.outputTokens !== undefined) payload.outputTokens = update.outputTokens;
  if (cachedInputTokens !== undefined) payload.cachedInputTokens = cachedInputTokens;
  if (update.used !== undefined) payload.contextWindowUsedTokens = update.used;
  if (resolvedMaxTokens !== undefined) payload.contextWindowMaxTokens = resolvedMaxTokens;
  if (update.cost?.amount !== undefined) payload.totalCostUsd = update.cost.amount;
  const speedSnapshot = activeTurn?.tokenSpeed.snapshot();
  if (speedSnapshot) payload.tokenSpeed = speedSnapshot;
  return payload;
}

export function toProviderError(error: unknown): ProviderError {
  if (error instanceof AntigravityError) {
    return {
      message: error.message,
      code: error.code,
      ...(error.diagnostic ? { diagnostic: error.diagnostic } : {}),
    };
  }
  return {
    message: error instanceof Error ? error.message : String(error),
    code: "ANTIGRAVITY_ERROR",
  };
}
