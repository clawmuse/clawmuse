import { stat } from "node:fs/promises";
import {
  negotiateProviderCapabilities,
  requireProviderCapabilities,
  type ProviderCatalog,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderInput,
  type ProviderInstallationLaunch,
  type ProviderLaunch,
  type ProviderRegistration,
  type ProviderSessionSummary,
} from "@getpaseo/plugin/server/provider";
import { execCommand } from "@getpaseo/plugin/server";
import { runAcpProvider } from "@getpaseo/plugin/server/acp";
import {
  antigravityLoadReplayEndsAtResponse,
  createStatusProbe,
  getCatalog,
  launchCacheKey,
  inferModelContextWindowMaxTokens,
  modes,
  DEFAULT_MODE,
} from "./internal/catalog.js";
import { acpStdioArgs, DriverProcess } from "./internal/process.js";
import { Session } from "./internal/session.js";
import { CredentialMonitor } from "./internal/credentials.js";
import { resolveAntigravityDataDir } from "./internal/data-dir.js";
import { readReviewActivity } from "./internal/review-activity.js";
import {
  acpInitializeResultSchema,
  acpSessionListResultSchema,
  AntigravityError,
  isMethodNotFoundError,
} from "./internal/wire.js";

export { antigravityLoadReplayEndsAtResponse };

const capabilities = [
  "prompt.message",
  "prompt.command",
  "prompt.image",
  "prompt.steer",
  "session.can_stop_runtime",
  "session.activity",
  "session.configure",
  "session.list",
  "session.persistence",
  "session.subsession",
  "permission",
] as const;

export interface AntigravityProviderOptions {
  now?: () => number;
  statusCacheTtlMs?: number;
}

const VERSION_CACHE_LIMIT = 32;
const agyVersionCache = new Map<string, string>();
const agyVersionInFlight = new Map<string, Promise<string | undefined>>();

async function statSignature(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return null;
  }
}

async function agyVersionCacheKey(
  launch: Pick<ProviderInstallationLaunch, "command" | "args" | "env">,
  prefix: readonly string[],
): Promise<string | null> {
  const binarySignature = await statSignature(launch.command);
  if (!binarySignature) return null;
  // Wrappers or test harnesses may invoke `[node, script.cjs, "acp"]`; include the script stat
  // when the first prefix arg points to an existing file so edits invalidate the cache.
  const scriptSignature = prefix[0] ? await statSignature(prefix[0]) : null;
  const env = Object.entries(launch.env).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([launch.command, binarySignature, prefix, scriptSignature, env]);
}

/** The release `agy --version` reports, or its first line when it names no release. */
async function readAgyVersion(
  launch: Pick<ProviderInstallationLaunch, "command" | "args" | "env">,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // The launch ends with the `acp` subcommand and its flags; the version comes from the CLI itself.
  const acp = launch.args.indexOf("acp");
  const prefix = acp === -1 ? launch.args : launch.args.slice(0, acp);
  const cacheKey = await agyVersionCacheKey(launch, prefix);
  if (cacheKey !== null) {
    const cached = agyVersionCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const existing = agyVersionInFlight.get(cacheKey);
    if (existing) return existing;
  }
  const run = execCommand(launch.command, [...prefix, "--version"], {
    env: launch.env,
    timeout: 5000,
    maxBuffer: 8192,
    signal,
  }).then(({ stdout }) => {
    const firstLine = stdout.trim().split("\n")[0]?.trim();
    const version = /\b\d+\.\d+\.\d+\S*/.exec(stdout)?.[0] ?? (firstLine || undefined);
    // An empty answer is a failed probe, not a property of the binary, so the next check asks again.
    if (cacheKey !== null && version !== undefined) {
      if (agyVersionCache.size >= VERSION_CACHE_LIMIT) agyVersionCache.clear();
      agyVersionCache.set(cacheKey, version);
    }
    return version;
  });
  if (cacheKey !== null) {
    agyVersionInFlight.set(cacheKey, run);
    try {
      return await run;
    } finally {
      if (agyVersionInFlight.get(cacheKey) === run) agyVersionInFlight.delete(cacheKey);
    }
  }
  return run;
}

// agy 1.5.14 reads its sign-in from a token file when any of these is set, and from the OS keyring
// otherwise. https://github.com/google-antigravity/antigravity-cli/issues/1336
const sshSessionVariables = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

/**
 * Report rows that say whether agy runs in an SSH session, because that decides which sign-in it
 * uses. The report does not wrap, so each row stays short enough to read without scrolling.
 */
function describeSignIn(env: Readonly<Record<string, string>>): string {
  const variable = sshSessionVariables.find((name) => env[name]);
  return variable
    ? `SSH session: yes (${variable})\nSign-in: can differ from agy outside SSH`
    : "SSH session: no\nSign-in: can differ from agy over SSH";
}

export function createAntigravityProvider(
  options: AntigravityProviderOptions = {},
  credentials = new CredentialMonitor(),
): ProviderRegistration {
  const statusProbe = createStatusProbe({
    now: options.now,
    ttlMs: options.statusCacheTtlMs,
  });

  return {
    id: "antigravity",
    label: "Antigravity",
    icon: "icon.svg",
    command: ["agy", "acp", "--disable-telemetry"],
    description: "Antigravity CLI on your host",
    docsUrl: "https://paseo.sh/docs/supported-providers/antigravity#troubleshooting",
    installation: {
      installUrl: "https://antigravity.google/docs/getting-started?tab=cli",
      async inspect({ launch, signal }) {
        if (!launch?.resolved) return { status: "not_installed" };
        const version = await readAgyVersion(launch, signal);
        return version ? { status: "installed", version } : { status: "installed" };
      },
    },
    async status({ launch }) {
      if (!launch)
        return {
          available: false,
          diagnostic: "agy not found on PATH. Install Antigravity, then run `agy` and sign in.",
        };
      const status = await statusProbe.getStatus(launch);
      if (!status.available || sshSessionVariables.some((name) => launch.env[name])) {
        return {
          ...status,
          diagnostic: [status.diagnostic, describeSignIn(launch.env)].filter(Boolean).join("\n"),
        };
      }
      return status;
    },
    async getCatalogCacheKey({ launch }) {
      if (!launch) return undefined;
      const credential = await credentials.read(launch.env);
      return launchCacheKey(launch, credential);
    },
    async connect(request) {
      if (!request.versions.includes(1))
        throw new AntigravityError(
          "Provider protocol version 1 is required",
          "UNSUPPORTED_VERSION",
        );
      if (!request.launch)
        throw new AntigravityError(
          "The daemon must supply the Antigravity launch",
          "MISSING_LAUNCH",
        );
      const launch = request.launch;
      const negotiated = negotiateProviderCapabilities(request.capabilities, capabilities);
      return createConnection(launch, negotiated, credentials, () =>
        statusProbe.invalidate(launch),
      );
    },
  };
}

const acpCatalogProvider = runAcpProvider({
  id: "antigravity",
  label: "Antigravity",
  command: ["agy", "acp", "--disable-telemetry"],
  acpOptions: { perModelThinkingOptions: true },
});

async function discoverAcpCatalog(
  launch: ProviderLaunch,
  cwd?: string,
): Promise<ProviderCatalog | undefined> {
  const version = await readAgyVersion(launch).catch(() => undefined);
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  if (!match) return undefined;
  const [, major, minor, patch] = match.map(Number);
  if (major < 1 || (major === 1 && (minor < 5 || (minor === 5 && patch < 14)))) return undefined;
  const connection = await acpCatalogProvider.connect({
    launch: { ...launch, args: acpStdioArgs(launch.args) },
    versions: [1],
    capabilities: [],
  });
  try {
    const catalog = await new Promise<ProviderCatalog>((resolve, reject) => {
      const requestId = "antigravity-catalog";
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error("Antigravity ACP catalogue timed out"));
      }, 20_000);
      const unsubscribe = connection.onEvent((event) => {
        if (!("requestId" in event) || event.requestId !== requestId) return;
        if (event.type !== "catalog" && event.type !== "request.failed") return;
        clearTimeout(timeout);
        unsubscribe();
        if (event.type === "catalog") resolve(event.catalog);
        else reject(new Error(event.error.message));
      });
      void connection.send({ type: "catalog", requestId, cwd }).catch((error) => {
        clearTimeout(timeout);
        unsubscribe();
        reject(error);
      });
    });
    return catalog.models.length ? catalog : undefined;
  } finally {
    await connection.close();
  }
}

function createConnection(
  launch: ProviderLaunch,
  negotiated: readonly string[],
  credentials: CredentialMonitor,
  onInvalidateStatus: () => void,
): ProviderConnection {
  const sessions = new Map<string, Session>();
  const activityReaders = new Set<string>();
  const sessionQueues = new Map<string, Promise<void>>();
  const activeOpens = new Map<string, Promise<void>>();
  const inFlight = new Set<Promise<void>>();
  const listeners = new Set<(event: ProviderEvent) => void>();
  let discovered: ProviderCatalog | null = null;
  let catalogPromise: Promise<ProviderCatalog> | null = null;
  let catalogStale = false;
  let closed = false;

  function emit(event: ProviderEvent): void {
    if (closed) return;
    for (const listener of listeners) listener(event);
  }
  function catalog(): ProviderCatalog {
    if (discovered === null)
      throw new AntigravityError("Antigravity catalog has not been discovered", "MISSING_CATALOG");
    return discovered;
  }
  async function ensureCatalog(cwd?: string, forceRefresh = false): Promise<ProviderCatalog> {
    if (!forceRefresh && !catalogStale && discovered !== null) return discovered;
    if (!forceRefresh && catalogPromise) return catalogPromise;
    const request = (async () => {
      const modernCatalog = await discoverAcpCatalog(launch, cwd).catch(() => undefined);
      if (!modernCatalog) return await getCatalog(launch, cwd);
      for (const model of modernCatalog.models) {
        model.contextWindowMaxTokens ??= inferModelContextWindowMaxTokens(model.id);
      }
      return { ...modernCatalog, modes, defaultMode: DEFAULT_MODE };
    })().then((next) => {
      discovered = next;
      catalogStale = false;
      return next;
    });
    catalogPromise = request;
    try {
      return await request;
    } finally {
      if (catalogPromise === request) catalogPromise = null;
    }
  }
  async function resolveSession(id: string, waitForOpen = true): Promise<Session> {
    if (waitForOpen) {
      const pendingOpen = activeOpens.get(id);
      if (pendingOpen) await pendingOpen;
    }
    const existing = sessions.get(id);
    if (!existing)
      throw new AntigravityError(`Unknown Antigravity session: ${id}`, "UNKNOWN_SESSION");
    return existing;
  }
  async function openSession(
    input: Extract<ProviderInput, { type: "session.open" }>,
  ): Promise<void> {
    if (sessions.has(input.sessionId) || activityReaders.has(input.sessionId))
      throw new AntigravityError(`Session already exists: ${input.sessionId}`, "DUPLICATE_SESSION");
    if (input.activity) {
      const dataDir = resolveAntigravityDataDir(
        { ...launch.env, ...input.config.env },
        launch.args,
      );
      const messages = await readReviewActivity(
        dataDir,
        input.persistence,
        input.activity.lastUserMessageAt,
      );
      if (messages) {
        activityReaders.add(input.sessionId);
        emit({
          type: "session.opened",
          requestId: input.requestId,
          sessionId: input.sessionId,
          capabilities: [],
          restoration: "core",
          persistence: input.persistence,
          cwd: input.config.cwd,
        });
        for (const item of messages)
          emit({ type: "timeline.item", sessionId: input.sessionId, item });
        emit({ type: "session.ready", requestId: input.requestId, sessionId: input.sessionId });
        return;
      }
    }
    await ensureCatalog(input.config.cwd);
    if (sessions.has(input.sessionId))
      throw new AntigravityError(`Session already exists: ${input.sessionId}`, "DUPLICATE_SESSION");
    let opened: Session;
    const credentialWatch = credentials.watch({ ...launch.env, ...input.config.env }, (state) => {
      // Stop the observed old owner immediately, even while open/configure is awaiting an RPC.
      // Only starting the replacement belongs in the session lane; a later read cannot undo this change.
      const retirement = opened.invalidateCredentials(state);
      void retirement.catch(() => {});
      enqueueSessionTask(input.sessionId, async () => {
        await retirement;
      });
      catalogStale = true;
      onInvalidateStatus();
    });
    try {
      opened = new Session({
        id: input.sessionId,
        config: input.config,
        persistence: input.persistence,
        history: input.history,
        catalog,
        launch,
        emit,
        credentials: credentialWatch,
        refreshCatalog: () => ensureCatalog(input.config.cwd),
      });
    } catch (error) {
      credentialWatch.dispose();
      throw error;
    }
    sessions.set(input.sessionId, opened);
    try {
      await opened.open(input.requestId, negotiated);
    } catch (error) {
      sessions.delete(input.sessionId);
      await opened.close();
      throw error;
    }
  }
  async function dispatch(input: ProviderInput): Promise<void> {
    switch (input.type) {
      case "catalog":
        emit({
          type: "catalog",
          requestId: input.requestId,
          catalog: await ensureCatalog(input.cwd, true),
        });
        return;
      case "sessions":
        emit({
          type: "sessions",
          requestId: input.requestId,
          sessions: await listAntigravitySessions(launch, input),
        });
        return;
      case "session.can_stop_runtime":
        emit({
          type: "session.can_stop_runtime",
          requestId: input.requestId,
          sessionId: input.sessionId,
          canStop: (await resolveSession(input.sessionId)).canStopRuntime(),
        });
        return;
      case "session.open":
        await openSession(input);
        return;
      case "session.prompt": {
        const target = await resolveSession(input.sessionId, false);
        await target.prompt(input.prompt);
        return;
      }
      case "session.permission":
        (await resolveSession(input.sessionId)).respondToPermission(
          input.permissionId,
          input.response,
        );
        return;
      case "session.configure":
        await (await resolveSession(input.sessionId, false)).configure(input.changes);
        break;
      case "session.interrupt":
        await (await resolveSession(input.sessionId)).interrupt();
        break;
      case "session.close": {
        if (activityReaders.delete(input.sessionId)) {
          emit({ type: "session.closed", sessionId: input.sessionId });
          break;
        }
        const target = await resolveSession(input.sessionId);
        sessions.delete(input.sessionId);
        sessionQueues.delete(input.sessionId);
        await target.close();
        emit({ type: "session.closed", sessionId: input.sessionId });
        break;
      }
      default:
        throw new AntigravityError(
          `Unsupported Antigravity operation: ${input.type}`,
          "UNSUPPORTED_OPERATION",
        );
    }
    emit({ type: "request.completed", requestId: input.requestId });
  }
  function failed(input: ProviderInput, error: unknown): void {
    if (error instanceof AntigravityError) onInvalidateStatus?.();
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AntigravityError ? error.code : "ANTIGRAVITY_ERROR";
    if (input.type === "session.prompt")
      emit({
        type: "session.prompt_result",
        sessionId: input.sessionId,
        clientMessageId: input.prompt.clientMessageId,
        result: { type: "failed", error: { message, code } },
      });
    else if ("requestId" in input)
      emit({ type: "request.failed", requestId: input.requestId, error: { message, code } });
  }
  function trackTask(task: Promise<void>): void {
    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  }
  function enqueueSessionTask(id: string, action: () => Promise<void>): void {
    const previous = sessionQueues.get(id) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        if (!closed) await action();
        return undefined;
      })
      .catch(() => {
        if (!closed)
          emit({
            type: "session.runtime_failed",
            sessionId: id,
            error: {
              code: "CREDENTIAL_SYNC_FAILED",
              message:
                "Could not reload Antigravity after an account change. Reload the agent to retry.",
            },
          });
      });
    sessionQueues.set(id, next);
    trackTask(
      next.finally(() => {
        if (sessionQueues.get(id) === next) sessionQueues.delete(id);
      }),
    );
  }
  function scheduleInput(input: ProviderInput): void {
    const serializedForSession =
      input.type === "session.open" ||
      input.type === "session.configure" ||
      input.type === "session.prompt";
    if (!serializedForSession) {
      trackTask(
        Promise.resolve()
          .then(async () => {
            if (!closed) await dispatch(input);
            return undefined;
          })
          .catch((error) => failed(input, error)),
      );
      return;
    }
    const previous = sessionQueues.get(input.sessionId) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        if (!closed) await dispatch(input);
        return undefined;
      })
      .catch((error) => failed(input, error));
    if (input.type === "session.open" && !sessions.has(input.sessionId)) {
      activeOpens.set(input.sessionId, next);
      void next.finally(() => {
        if (activeOpens.get(input.sessionId) === next) {
          activeOpens.delete(input.sessionId);
        }
      });
    }
    sessionQueues.set(input.sessionId, next);
    trackTask(
      next.finally(() => {
        if (sessionQueues.get(input.sessionId) === next) {
          sessionQueues.delete(input.sessionId);
        }
      }),
    );
  }
  return {
    version: 1,
    capabilities: negotiated,
    async send(input) {
      if (closed) throw new AntigravityError("Antigravity connection is closed", "CLOSED");
      requireProviderCapabilities(negotiated, input);
      scheduleInput(input);
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled(inFlight);
      await Promise.all([...sessions.values()].map((opened) => opened.close()));
      sessions.clear();
      sessionQueues.clear();
      listeners.clear();
    },
  };
}

async function listAntigravitySessions(
  launch: ProviderLaunch,
  input: Extract<ProviderInput, { type: "sessions" }>,
): Promise<ProviderSessionSummary[]> {
  const cwd = input.cwd || process.cwd();
  const driver = new DriverProcess(
    { launch, cwd },
    {
      onNotification: () => {},
      onRequest: (id) => driver.respondError(id, -32601, "Unsupported client method"),
      onExit: () => {},
    },
  );
  const startedAt = performance.now();
  try {
    await driver.requestInit(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "paseo", version: "1.0.0" },
      },
      acpInitializeResultSchema,
    );
    const sessions = await scanAntigravitySessionPages(driver, input, startedAt);
    return sessions.map((entry) => {
      const summary: ProviderSessionSummary = {
        persistence: { version: 1, data: { conversationId: entry.sessionId } },
        cwd: entry.cwd || cwd,
      };
      if (entry.title) summary.title = entry.title;
      if (entry.updatedAt) summary.updatedAt = entry.updatedAt;
      return summary;
    });
  } catch (error) {
    if (isMethodNotFoundError(error)) return [];
    throw error;
  } finally {
    await driver.stop();
  }
}

const SESSION_SCAN_LIMIT = 500;
const SESSION_LIST_TIMEOUT_MS = 60_000;
const EXTRA_SESSION_SCAN_BUDGET_MS = 2_000;
type AntigravitySession = ReturnType<typeof acpSessionListResultSchema.parse>["sessions"][number];

function matchesAntigravitySession(
  session: AntigravitySession,
  cwd: string | undefined,
  query: string | undefined,
): boolean {
  if (session.title?.trim() === "<chat-history-summary>") return false;
  if (cwd && session.cwd && session.cwd !== cwd) return false;
  return (
    !query ||
    session.sessionId.toLowerCase().includes(query) ||
    session.cwd.toLowerCase().includes(query) ||
    session.title?.toLowerCase().includes(query) === true
  );
}

async function scanAntigravitySessionPages(
  driver: DriverProcess,
  input: Extract<ProviderInput, { type: "sessions" }>,
  startedAt: number,
): Promise<AntigravitySession[]> {
  const query = input.query?.trim().toLowerCase();
  const wanted = Math.min(input.limit ?? SESSION_SCAN_LIMIT, SESSION_SCAN_LIMIT);
  const selected = new Map<string, AntigravitySession>();
  const requestedCursors = new Set<string | undefined>();
  let scanned = 0;
  let cursor: string | undefined;
  while (scanned < SESSION_SCAN_LIMIT && !requestedCursors.has(cursor)) {
    requestedCursors.add(cursor);
    const optionalPage = cursor !== undefined && selected.size >= wanted;
    const elapsedMs = performance.now() - startedAt;
    const budgetMs = optionalPage ? EXTRA_SESSION_SCAN_BUDGET_MS : SESSION_LIST_TIMEOUT_MS;
    const remainingMs = budgetMs - elapsedMs;
    if (remainingMs <= 0) break;

    const params = { ...(input.cwd ? { cwd: input.cwd } : {}), ...(cursor ? { cursor } : {}) };
    const result = await driver
      .request("session/list", params, acpSessionListResultSchema, remainingMs)
      .catch((error: unknown) => {
        if (optionalPage) return null;
        throw error;
      });
    if (!result) break;
    for (const session of result.sessions.slice(0, SESSION_SCAN_LIMIT - scanned)) {
      if (matchesAntigravitySession(session, input.cwd, query)) {
        selected.set(session.sessionId, session);
      }
    }
    scanned += result.sessions.length;
    cursor = result.nextCursor ?? undefined;
    if (!cursor) break;
  }
  const timestamp = (session: AntigravitySession) => Date.parse(session.updatedAt ?? "") || 0;
  return [...selected.values()].sort((a, b) => timestamp(b) - timestamp(a)).slice(0, wanted);
}
