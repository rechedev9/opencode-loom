import { Plugin } from "@opencode/plugin";
import { createCrossProjectService } from "./cross-project.ts";
import { createEventHandler } from "./events.ts";
import {
  buildRateLimitWaitingPatch,
  isAutoContinueAfterLimitEnabled,
} from "./lifecycle.ts";
import { createLifecycleRuntime } from "./lifecycle-runtime.ts";
import {
  createCoordinatorNotifier,
} from "./notify.ts";
import {
  extractTextFromToolResult,
  isRateLimitError,
  sleepWithSignal,
} from "./plugin-helpers.ts";
import { createProjectRuntime } from "./project-runtime.ts";
import {
  buildCoordinatorContextBlock,
  buildWorkerContextBlock,
  COORDINATOR_AGENT_ID,
  COORDINATOR_SYSTEM_PROMPT,
  WORKER_AGENT_ID,
  WORKER_SYSTEM_PROMPT,
} from "./prompts.ts";
import { fetchPrInfo } from "./pr-watcher.ts";
import { findFileCollision, isSnoozeExpired, normalizeRepoFilePath } from "./queue.ts";
import { registerProjectsRpc } from "./rpc-handlers.ts";
import { stripUndefinedJson } from "./rpc-sanitize.ts";
import { CrossProjectLoopGuard } from "./security.ts";
import {
  extractPrUrlFromGhCommandOutput,
  isGhPrDetectionCommand,
  extractSessionID,
  formatModelRef as formatModelRefImpl,
  isSameDir as isSameDirImpl,
  normalizeDir as normalizeDirImpl,
  parseModelRef as parseModelRefImpl,
  prop,
  readString,
  shortPath,
  summarizeToolActivity,
} from "./server-helpers.ts";
import {
  buildActiveStep as buildActiveStepImpl,
  extractSessionTokenUsage,
  extractTimelineAndTodos as extractTimelineAndTodosImpl,
} from "./server-timeline.ts";
import { ProjectStore } from "./store.ts";
import {
  createThreadRuntime,
  createThreadRuntimeState,
} from "./thread-runtime.ts";
import { registerProjectTools } from "./tools.ts";
import { createSuggestionRuntime } from "./suggestions-runtime.ts";
import type {
  ActiveStepInfo,
  FileCollisionWarning,
  ProjectRecord,
  ThreadPrInfo,
  ThreadRecord,
  ThreadStatus,
  ThreadTimelineMessage,
  ThreadTodoItem,
  TokenCostSummary,
} from "./types.ts";

const PROJECT_CONTEXT_KEY = "opencode-projects.state";
const MIN_RECONNECT_BACKOFF_MS = 1000;
const MAX_RECONNECT_BACKOFF_MS = 15000;
const AUTO_RESOLVE_IDLE_HOURS = 7 * 24;
const AUTO_RESOLVE_INTERVAL_MS = 60 * 60 * 1000;
const PR_WATCHER_INTERVAL_MS = 90 * 1000;
const SNOOZE_CHECK_INTERVAL_MS = 30 * 1000;
const MAX_TOUCHED_FILES = 60;
const DEFAULT_RATE_LIMIT_DELAY_MS = 60 * 1000;
const DEFAULT_NOTIFICATION_BATCH_WINDOW_MS = 2500;

type TrackedEventType =
  | "session.execution.started" | "session.execution.succeeded" | "session.execution.failed"
  | "session.execution.interrupted" | "session.idle"
  | "permission.asked" | "permission.replied"
  | "form.created" | "form.replied" | "form.cancelled";

const TRACKED_EVENT_TYPES: ReadonlyArray<TrackedEventType> = [
  "session.execution.started", "session.execution.succeeded", "session.execution.failed",
  "session.execution.interrupted", "session.idle",
  "permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled",
];

type ModelRef = { providerID: string; id: string; variant?: string };

export interface ProjectsPluginContext {
  readonly location: { readonly directory: string };
  readonly session: Pick<
    Plugin.Context["session"],
    "create" | "get" | "remove" | "switchAgent" | "switchModel" | "prompt" | "synthetic" | "interrupt" | "update" | "context"
  > & Partial<Pick<Plugin.Context["session"], "hook" | "move">> & {
    readonly form: Pick<Plugin.Context["session"]["form"], "list" | "get" | "reply"> &
      Partial<Pick<Plugin.Context["session"]["form"], "create">>;
    readonly instructions: {
      readonly entry: Pick<Plugin.Context["session"]["instructions"]["entry"], "put"> &
        Partial<Pick<Plugin.Context["session"]["instructions"]["entry"], "remove">>;
    };
  };
  readonly permission: Pick<Plugin.Context["permission"], "list" | "reply">;
  readonly agent: Pick<Plugin.Context["agent"], "transform">;
  readonly command?: Pick<Plugin.Context["command"], "transform">;
  readonly tool: Pick<Plugin.Context["tool"], "transform" | "hook">;
  readonly rpc: Pick<Plugin.Context["rpc"], "register">;
  readonly experimental?: {
    readonly automation?: Pick<Plugin.Context["experimental"]["automation"], "create" | "list" | "delete">;
  };
  readonly event: {
    readonly subscribe: (options?: {
      readonly types?: ReadonlyArray<TrackedEventType>;
      readonly signal?: AbortSignal;
    }) => AsyncIterable<{ readonly type: string }>;
  };
}

export interface ProjectsPluginOptions {
  readonly now?: () => number;
  readonly snoozeCheckIntervalMs?: number;
  readonly prWatcherIntervalMs?: number;
  readonly autoResolveIntervalMs?: number;
  readonly notificationBatchWindowMs?: number;
  readonly fetchPrInfo?: (repoDir: string, prRef: string) => Promise<ThreadPrInfo | undefined>;
  readonly firstTurnSetup?: boolean;
}

export interface ExtractedTimelineResult {
  readonly messages: ThreadTimelineMessage[];
  readonly todos: ThreadTodoItem[];
  readonly latestModel?: string;
}

export function normalizeDir(dir: string, platform: NodeJS.Platform = process.platform): string {
  return normalizeDirImpl(dir, platform);
}
export function isSameDir(a: string | undefined, b: string | undefined, platform: NodeJS.Platform = process.platform): boolean {
  return isSameDirImpl(a, b, platform);
}
export function threadLocation(thread: Pick<ThreadRecord, "directory" | "worktreeDirectory">): { readonly location: { readonly directory: string } } {
  return { location: { directory: thread.worktreeDirectory ?? thread.directory } };
}
export function projectLocation(project: Pick<ProjectRecord, "directory">): { readonly location: { readonly directory: string } } {
  return { location: { directory: project.directory } };
}
export function parseModelRef(value: string | undefined): ModelRef | undefined {
  const parsed = parseModelRefImpl(value);
  if (!parsed) return undefined;
  return parsed.variant ? { providerID: parsed.providerID, id: parsed.id, variant: parsed.variant } : { providerID: parsed.providerID, id: parsed.id };
}
export function formatModelRef(ref: ModelRef | undefined): string | undefined {
  return formatModelRefImpl(ref);
}
export function summarizeContextUsage(contextMessages: Awaited<ReturnType<Plugin.Context["session"]["context"]>>): TokenCostSummary {
  const usage = extractSessionTokenUsage(contextMessages);
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costUsd: usage.costUsd };
}
export function extractTimelineAndTodos(contextMessages: Awaited<ReturnType<Plugin.Context["session"]["context"]>>): ExtractedTimelineResult {
  return extractTimelineAndTodosImpl(contextMessages);
}
export function buildActiveStep(thread: Pick<ThreadRecord, "status" | "subtitle" | "updatedAt">, startedAt?: number): ActiveStepInfo | null {
  return buildActiveStepImpl(thread, startedAt);
}

export async function setupProjectsPlugin(
  ctx: ProjectsPluginContext,
  store: ProjectStore = new ProjectStore(),
  options?: ProjectsPluginOptions,
): Promise<() => Promise<void>> {
  const nowMs = options?.now ?? (() => Date.now());
  const snoozeCheckIntervalMs = options?.snoozeCheckIntervalMs ?? SNOOZE_CHECK_INTERVAL_MS;
  const prWatcherIntervalMs = options?.prWatcherIntervalMs ?? PR_WATCHER_INTERVAL_MS;
  const autoResolveIntervalMs = options?.autoResolveIntervalMs ?? AUTO_RESOLVE_INTERVAL_MS;
  const notificationBatchWindowMs =
    options?.notificationBatchWindowMs ??
    (options === undefined || options.now !== undefined ? 0 : DEFAULT_NOTIFICATION_BATCH_WINDOW_MS);
  const fetchPrInfoImpl = options?.fetchPrInfo ?? fetchPrInfo;
  const firstTurnSetupEnabled = options?.firstTurnSetup ?? options?.now === undefined;
  const disposables: Array<() => Promise<void> | void> = [];
  const controller = new AbortController();
  disposables.push(() => controller.abort());
  const backgroundTasks = new Set<Promise<void>>();
  const trackBackground = (task: Promise<void>): void => {
    backgroundTasks.add(task);
    void task.finally(() => { backgroundTasks.delete(task); });
  };

  const crossProjectLoopGuard = new CrossProjectLoopGuard();
  const cleanedLegacyContextSessions = new Set<string>();
  const state = createThreadRuntimeState(nowMs);
  let rpcReg: Awaited<ReturnType<typeof registerProjectsRpc>> | undefined;

  const sendSyntheticNotice = async (sessionID: string, description: string, text: string): Promise<void> => {
    try { await ctx.session.synthetic({ sessionID, description, text, delivery: "queue", resume: false }); } catch { /* ignore */ }
  };

  const clearLegacyContextEntryOnce = async (sessionID: string): Promise<void> => {
    if (!sessionID || cleanedLegacyContextSessions.has(sessionID)) return;
    cleanedLegacyContextSessions.add(sessionID);
    try {
      await ctx.session.instructions.entry.remove?.({ sessionID, key: PROJECT_CONTEXT_KEY });
    } catch {
      /* Entry may not exist or session may be unavailable. */
    }
  };

  const syncCoordinatorContext = async (projectID: string): Promise<void> => {
    const project = await store.getProject(projectID);
    if (!project) return;
    await clearLegacyContextEntryOnce(project.coordinatorSessionID);
  };

  const syncWorkerContext = async (_project: ProjectRecord, thread: ThreadRecord): Promise<void> => {
    await clearLegacyContextEntryOnce(thread.sessionID);
  };

  const emitChange = async (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ): Promise<void> => {
    if (!rpcReg) return;
    const payload: Record<string, unknown> = threadID
      ? { projectID, threadID, reason }
      : { projectID, reason };
    if (threadPatch !== undefined) {
      payload.thread = threadPatch;
    }
    await rpcReg.events.emit("updated", stripUndefinedJson(payload));
  };

  const notifier = createCoordinatorNotifier({
    ctx,
    store,
    nowMs,
    state,
    notificationBatchWindowMs,
  });
  const notifyCoordinator = notifier.notifyCoordinator;

  const threadRuntime = createThreadRuntime({
    ctx,
    store,
    nowMs,
    state,
    signal: controller.signal,
    emitChange,
    syncCoordinatorContext,
    syncWorkerContext,
    notifyCoordinator,
    clearNotifyCooldown: notifier.clearThread,
  });
  const {
    spawnThread,
    deliverMessageToThread,
    cleanupThreads,
    snoozeThread,
    unsnoozeThread,
    clearCollisionsWithThread,
    afterThreadStopped,
    drainProjectQueue,
    promptWithSessionRecovery,
    markThreadWaitingError,
  } = threadRuntime;

  const projectRuntime = createProjectRuntime({
    ctx,
    store,
    nowMs,
    state,
    emitChange,
    syncCoordinatorContext,
    notifyCoordinator,
    clearCollisionsWithThread,
    drainProjectQueue,
    promptWithSessionRecovery,
    markThreadWaitingError,
    fetchPrInfo: fetchPrInfoImpl,
    setupFirstTurnEnabled: firstTurnSetupEnabled,
  });
  const {
    createProject,
    buildWorkspaceOverview,
    listProjectAutomations,
    createProjectAutomation,
    refreshProjectPrStatus,
  } = projectRuntime;

  const crossProject = createCrossProjectService({
    store,
    nowMs,
    loopGuard: crossProjectLoopGuard,
    session: ctx.session,
    syncCoordinatorContext,
    emitChange,
    clearCollisionsWithThread,
    drainProjectQueue,
  });
  const lifecycleRuntime = createLifecycleRuntime({
    ctx,
    store,
    nowMs,
    emitChange,
    syncCoordinatorContext,
    automation: ctx.experimental?.automation,
  });
  const { archiveProject, unarchiveProject, restartCoordinator } = lifecycleRuntime;
  const suggestionRuntime = createSuggestionRuntime({
    store,
    nowMs,
    spawnThread,
    syncCoordinatorContext,
    emitChange,
  });

  const agentReg = await ctx.agent.transform((editor) => {
    editor.update(COORDINATOR_AGENT_ID, (agent) => {
      agent.description = "Project Coordinator that orchestrates parallel worker threads";
      agent.mode = "primary";
      agent.system = COORDINATOR_SYSTEM_PROMPT;
    });
    editor.update(WORKER_AGENT_ID, (agent) => {
      agent.description = "Focused project worker thread executing one delegated goal";
      agent.mode = "subagent";
      agent.system = WORKER_SYSTEM_PROMPT;
    });
  });
  disposables.push(() => agentReg.dispose());

  if (ctx.command) {
    const commandReg = await ctx.command.transform((editor) => {
      editor.add({
        name: "btw",
        description: "Launch a parallel background thread in the current project without cluttering this conversation",
        execute: async (invocation) => {
          const rawText = invocation.prompt.text.trim().replace(/^\/btw\b\s*/i, "").trim();
          const project = await store.findProjectBySession(invocation.sessionID);
          if (!project) return sendSyntheticNotice(invocation.sessionID, "/btw", "Current session does not belong to an OpenCode Project.");
          if (!rawText) return sendSyntheticNotice(invocation.sessionID, "/btw", "Usage: /btw <task or question to run in a parallel thread>");
          const title = (rawText.split(/\r?\n/)[0] ?? "").slice(0, 48).trim() || "Parallel task";
          await spawnThread({ projectID: project.id, title, prompt: rawText });
        },
      });
      editor.add({
        name: "fork",
        description: "Create a new thread in the current project from the summary/context of the current session",
        execute: async (invocation) => {
          const extraInstruction = invocation.prompt.text.trim().replace(/^\/fork\b\s*/i, "").trim();
          const project = await store.findProjectBySession(invocation.sessionID);
          if (!project) return sendSyntheticNotice(invocation.sessionID, "/fork", "Current session does not belong to an OpenCode Project.");
          const sourceThread = await store.findThreadBySession(invocation.sessionID);
          const recentMessages = extractTimelineAndTodos(
            await ctx.session.context({ sessionID: invocation.sessionID }).catch(() => []),
          ).messages.slice(-10);

          const sections: string[] = [
            sourceThread
              ? `Forked from thread "${sourceThread.title}" (${sourceThread.id}) in project "${project.name}".`
              : `Forked from coordinator session of project "${project.name}".`,
          ];
          if (sourceThread?.goal.trim()) sections.push(`## Source Goal\n${sourceThread.goal.trim()}`);
          if (sourceThread?.lastReportedSummary?.trim()) sections.push(`## Latest Summary\n${sourceThread.lastReportedSummary.trim()}`);
          if (recentMessages.length > 0) {
            sections.push(`## Recent Context\n${recentMessages.map((m) => `- [${m.role}] ${m.text.length > 600 ? `${m.text.slice(0, 600)}...` : m.text}`).join("\n")}`);
          }
          sections.push(`## Task\n${extraInstruction || "Continue and explore next steps from the forked context above."}`);
          const titleSeed = (extraInstruction.split(/\r?\n/)[0] ?? "").trim() || sourceThread?.title || project.name;
          await spawnThread({
            projectID: project.id,
            title: `Fork: ${titleSeed.slice(0, 42).trim()}`,
            prompt: sections.join("\n\n"),
            isolate: Boolean(sourceThread?.worktreeDirectory),
            model: sourceThread?.model,
          });
        },
      });
    });
    disposables.push(() => commandReg.dispose());
  }

  const toolReg = await registerProjectTools(ctx.tool, {
    store, nowMs, crossProject,
    session: {
      context: ctx.session.context.bind(ctx.session),
      synthetic: ctx.session.synthetic.bind(ctx.session),
      formCreate: ctx.session.form.create ? ctx.session.form.create.bind(ctx.session.form) : undefined,
    },
    spawnThread, deliverMessageToThread, cleanupThreads, snoozeThread, buildWorkspaceOverview,
    createProjectAutomation, syncCoordinatorContext, emitChange, notifyCoordinator,
    clearCollisionsWithThread, drainProjectQueue,
    setStepStartedAt: state.setStepStartedAt,
    fetchPrInfo: fetchPrInfoImpl,
    suggestThreads: suggestionRuntime.suggestThreads,
    proposeSetup: suggestionRuntime.proposeSetup,
  });
  disposables.push(() => toolReg.dispose());

  const toolBeforeReg = await ctx.tool.hook("execute.before", async (event) => {
    if (event.tool.startsWith("project_") || !event.sessionID) return;
    const found = await store.findThreadBySession(event.sessionID);
    if (!found || found.status === "resolved") return;
    if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;

    const isEditTool = event.tool === "edit" || event.tool === "write" || event.tool === "patch";
    const rawPath = readString(event.input, "path") ?? readString(event.input, "filePath");
    let normalizedPath: string | undefined;
    let collisionWarning: FileCollisionWarning | undefined;

    if (isEditTool && rawPath?.trim()) {
      normalizedPath = normalizeRepoFilePath(rawPath, found.worktreeDirectory ?? found.directory);
      if (normalizedPath) {
        const colliding = findFileCollision(found, normalizedPath, await store.listThreads(found.projectID));
        if (colliding) {
          collisionWarning = { filePath: normalizedPath, otherThreadID: colliding.id, otherThreadTitle: colliding.title, detectedAt: nowMs() };
        }
      }
    }

    const nextSubtitle = collisionWarning
      ? `⚠ Colisión en ${shortPath(collisionWarning.filePath)} con ${collisionWarning.otherThreadTitle}`.slice(0, 120)
      : summarizeToolActivity(event.tool, event.input);
    if (!normalizedPath && !nextSubtitle) return;

    const hadCollisionsBefore = (found.collisions?.length ?? 0) > 0;
    const needsStatusChange = found.status !== "working" && found.status !== "waiting_on_you";
    const useDurableMutation = collisionWarning !== undefined || needsStatusChange;
    const updater = (current: ThreadRecord): ThreadRecord | undefined => {
      let nextTouched = current.touchedFiles;
      let touchedChanged = false;
      if (normalizedPath) {
        const prev = current.touchedFiles ?? [];
        const candidate = [...prev.filter((item) => item !== normalizedPath), normalizedPath].slice(-MAX_TOUCHED_FILES);
        nextTouched = candidate;
        touchedChanged = prev.length !== candidate.length || prev.some((item, idx) => item !== candidate[idx]);
      }
      let nextCollisions = current.collisions;
      let collisionsChanged = false;
      if (collisionWarning) {
        const filtered = (current.collisions ?? []).filter(
          (item) => !(item.filePath === collisionWarning.filePath && item.otherThreadID === collisionWarning.otherThreadID),
        );
        nextCollisions = [...filtered, collisionWarning].slice(-20);
        collisionsChanged = true;
      }
      const resolvedSubtitle = nextSubtitle ?? current.subtitle;
      if (!touchedChanged && !collisionsChanged && resolvedSubtitle === current.subtitle && current.rateLimitedUntil === undefined) return undefined;
      return {
        ...current,
        status: current.status === "waiting_on_you" ? "waiting_on_you" : "working",
        subtitle: resolvedSubtitle,
        ...(nextTouched !== undefined ? { touchedFiles: nextTouched } : {}),
        ...(nextCollisions !== undefined ? { collisions: nextCollisions } : {}),
        rateLimitedUntil: undefined,
        updatedAt: nowMs(),
      };
    };
    const updated = useDurableMutation
      ? await store.mutateThread(found.id, updater)
      : await store.mutateThreadSoft(found.id, updater);
    if (!updated) return;
    state.setStepStartedAt(updated.id, updated.updatedAt);
    await emitChange(updated.projectID, collisionWarning ? "thread_file_collision" : "thread_activity", updated.id, updated);
    if (collisionWarning && !hadCollisionsBefore) {
      const project = await store.getProject(updated.projectID);
      if (project) {
        await notifyCoordinator(
          project,
          updated,
          `⚠ Colisión en ${shortPath(collisionWarning.filePath)} con "${collisionWarning.otherThreadTitle}" (${collisionWarning.otherThreadID})`,
          undefined,
          { otherThreadID: collisionWarning.otherThreadID },
        );
      }
    }
  });
  disposables.push(() => toolBeforeReg.dispose());

  if (ctx.session.hook) {
    const contextHookReg = await ctx.session.hook("context", async (event) => {
      try {
        if (!event.sessionID) return;
        const project = await store.findProjectBySession(event.sessionID);
        if (!project || project.archived === true) return;
        if (event.sessionID === project.coordinatorSessionID) {
          const snapshot = await store.getSnapshot(project.id);
          if (!snapshot) return;
          event.system.push({
            type: "text",
            text: buildCoordinatorContextBlock(snapshot.project, snapshot.threads),
          });
          return;
        }
        const thread = await store.findThreadBySession(event.sessionID);
        if (!thread) return;
        event.system.push({
          type: "text",
          text: buildWorkerContextBlock(project, thread),
        });
      } catch {
        /* Never block model calls if project context lookup fails. */
      }
    });
    disposables.push(() => contextHookReg.dispose());

    const retryHookReg = await ctx.session.hook("retry", async (event) => {
      if (!event.sessionID) return;
      const found = await store.findThreadBySession(event.sessionID);
      if (!found || found.status === "resolved") return;
      if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
      if (!isRateLimitError(event.error)) return;
      const decisionDelay = event.decision.retry && Number.isFinite(event.decision.delay) ? Math.max(0, event.decision.delay) : undefined;
      const retryAfterDelay = event.error.retryAfterMs !== undefined && Number.isFinite(event.error.retryAfterMs) ? Math.max(0, event.error.retryAfterMs) : undefined;
      const now = nowMs();
      const rateLimitedUntil = now + (decisionDelay ?? retryAfterDelay ?? DEFAULT_RATE_LIMIT_DELAY_MS);
      const project = await store.getProject(found.projectID);
      if (project && !isAutoContinueAfterLimitEnabled(project)) {
        event.decision = { retry: false };
        const pausedForLimit = await store.mutateThread(found.id, (current) =>
          buildRateLimitWaitingPatch(current, now, rateLimitedUntil),
        );
        if (!pausedForLimit) return;
        await emitChange(pausedForLimit.projectID, "thread_rate_limited", pausedForLimit.id, pausedForLimit);
        return;
      }
      const updated = await store.mutateThread(found.id, (current) =>
        current.status !== "working" ? undefined : { ...current, rateLimitedUntil, subtitle: "Esperando reset de cuota (429)", updatedAt: now },
      );
      if (!updated) return;
      await emitChange(updated.projectID, "thread_rate_limited", updated.id, updated);
      if (rateLimitedUntil > now) await drainProjectQueue(updated.projectID);
    });
    disposables.push(() => retryHookReg.dispose());
  }

  const toolAfterReg = await ctx.tool.hook("execute.after", async (event) => {
    if (event.status !== "completed" || (event.tool !== "shell" && event.tool !== "bash")) return;
    if (!event.sessionID) return;
    const command = readString(event.input, "command");
    if (!isGhPrDetectionCommand(command)) return;
    const pr = extractPrUrlFromGhCommandOutput(command, extractTextFromToolResult(event.result));
    if (!pr) return;
    const found = await store.findThreadBySession(event.sessionID);
    if (!found || found.status === "resolved") return;
    if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
    const verified = await fetchPrInfoImpl(found.worktreeDirectory ?? found.directory, pr.prUrl).catch(() => undefined);
    if (!verified) return;
    const updated = await store.mutateThread(found.id, (current) =>
      current.prUrl === pr.prUrl && current.prNumber === pr.prNumber
        ? undefined
        : { ...current, prUrl: pr.prUrl, prNumber: pr.prNumber, updatedAt: nowMs() },
    );
    if (!updated) return;
    await syncCoordinatorContext(updated.projectID);
    await emitChange(updated.projectID, "thread_pr_detected", updated.id, updated);
  });
  disposables.push(() => toolAfterReg.dispose());

  const automationApi = ctx.experimental?.automation;
  rpcReg = await registerProjectsRpc(ctx.rpc, {
    locationDirectory: ctx.location.directory, store, nowMs, session: ctx.session, permission: ctx.permission,
    automationDelete: automationApi ? automationApi.delete.bind(automationApi) : undefined,
    createProject, spawnThread, deliverMessageToThread, cleanupThreads, snoozeThread, unsnoozeThread,
    buildWorkspaceOverview, listProjectAutomations, createProjectAutomation, refreshProjectPrStatus,
    summarizeContextUsage, syncCoordinatorContext, syncWorkerContext, emitChange,
    clearCollisionsWithThread, drainProjectQueue, markTurnStarted: state.markTurnStarted,
    setStepStartedAt: state.setStepStartedAt,
    getStepStartedAt: state.getStepStartedAt,
    crossProject,
    archiveProject, unarchiveProject, restartCoordinator,
    suggestions: suggestionRuntime,
  });
  const registeredRpc = rpcReg;
  disposables.push(() => registeredRpc.dispose());

  const handleEvent = createEventHandler({
    ctx,
    store,
    nowMs,
    state,
    locationDirectory: ctx.location.directory,
    emitChange,
    syncCoordinatorContext,
    syncWorkerContext,
    notifyCoordinator,
    afterThreadStopped,
    promptWithSessionRecovery,
  });

  let disposed = false;
  const inFlightEvents = new Set<Promise<void>>();
  const handleEventTracked = async (event: { readonly type: string }): Promise<void> => {
    if (disposed) return;
    const promise = (async () => {
      try {
        await handleEvent(event);
      } catch {
        /* Isolate per-event errors. */
      }
    })();
    inFlightEvents.add(promise);
    try {
      await promise;
    } finally {
      inFlightEvents.delete(promise);
    }
  };

  void (async () => {
    let backoffMs = MIN_RECONNECT_BACKOFF_MS;
    while (!disposed && !controller.signal.aborted) {
      try {
        for await (const event of ctx.event.subscribe({ types: TRACKED_EVENT_TYPES, signal: controller.signal })) {
          backoffMs = MIN_RECONNECT_BACKOFF_MS;
          if (disposed || controller.signal.aborted) break;
          await handleEventTracked(event);
          if (disposed || controller.signal.aborted) break;
        }
        if (disposed || controller.signal.aborted) break;
      } catch {
        if (disposed || controller.signal.aborted) break;
      }
      await sleepWithSignal(backoffMs, controller.signal);
      backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
    }
  })();

  const forEachOwnedProject = async (fn: (project: ProjectRecord) => Promise<void>): Promise<void> => {
    if (disposed || controller.signal.aborted) return;
    try {
      for (const project of await store.listProjects()) {
        if (disposed || controller.signal.aborted) return;
        if (project.archived === true) continue;
        if (!isSameDir(ctx.location.directory, project.directory)) continue;
        try { await fn(project); } catch { /* Continue checking remaining projects. */ }
      }
    } catch { /* Store unavailable; skip background pass. */ }
  };

  const autoResolveStaleIdleThreads = () =>
    forEachOwnedProject(async (project) => {
      await cleanupThreads({
        projectID: project.id, statuses: ["idle"], mode: "resolve",
        olderThanHours: AUTO_RESOLVE_IDLE_HOURS, resolvedSubtitle: "Resuelto automáticamente (>7d inactivo)",
      });
    });

  let prWatchInFlight = false;
  const pollOpenProjectPrs = async (): Promise<void> => {
    if (controller.signal.aborted || prWatchInFlight) return;
    prWatchInFlight = true;
    try { await forEachOwnedProject(async (project) => { await refreshProjectPrStatus(project.id); }); }
    finally { prWatchInFlight = false; }
  };

  let snoozeCheckInFlight = false;
  const wakeExpiredSnoozedThreads = async (): Promise<void> => {
    if (controller.signal.aborted || snoozeCheckInFlight) return;
    snoozeCheckInFlight = true;
    try {
      await forEachOwnedProject(async (project) => {
        const now = nowMs();
        for (const thread of await store.listThreads(project.id)) {
          if (!isSnoozeExpired(thread, now)) continue;
          const reason = thread.snoozeNote?.trim() ? `Recordatorio: ${thread.snoozeNote.trim()}` : `Recordatorio: revisar hilo "${thread.title}"`;
          const woken = await store.mutateThread(thread.id, (current) =>
            !isSnoozeExpired(current, now)
              ? undefined
              : { ...current, status: "waiting_on_you", waitingReason: reason, subtitle: reason.slice(0, 120), snoozedUntil: undefined, snoozeNote: undefined, updatedAt: nowMs() },
          );
          if (!woken) continue;
          await syncCoordinatorContext(project.id);
          await emitChange(project.id, "thread_snooze_woken", woken.id, woken);
          await notifyCoordinator(project, woken, reason);
        }
      });
    } finally { snoozeCheckInFlight = false; }
  };

  const reconcileStaleWorkingThreads = () =>
    forEachOwnedProject(async (project) => {
      let changedAny = false;
      for (const thread of await store.listThreads(project.id)) {
        if (controller.signal.aborted) return;
        if (thread.status !== "working" || !thread.sessionID) continue;
        const messages = await ctx.session.context({ sessionID: thread.sessionID }).catch(() => undefined);
        if (!messages || messages.length === 0) continue;
        const last = messages[messages.length - 1];
        if (!last || last.type !== "idle") continue;
        const failed = prop(last, "outcome") === "failed";
        const nextStatus: ThreadStatus = failed ? "waiting_on_you" : thread.prUrl ? "ready_for_review" : "idle";
        const updated = await store.mutateThread(thread.id, (current) =>
          current.status !== "working" ? undefined : {
            ...current, status: nextStatus,
            subtitle: failed ? "Interrumpido (reinicio)" : nextStatus === "ready_for_review" ? "PR lista para revisar" : "Turno terminado",
            waitingReason: failed ? "Hilo interrumpido tras reinicio del servidor" : undefined,
            updatedAt: nowMs(),
          },
        );
        if (updated && updated.status !== "working") {
          changedAny = true;
          await emitChange(project.id, "thread_reconciled", updated.id, updated);
        }
      }
      if (changedAny) await syncCoordinatorContext(project.id);
    });

  const scheduleInterval = (fn: () => Promise<void>, intervalMs: number): void => {
    const timer = setInterval(() => { trackBackground(fn()); }, intervalMs);
    timer.unref?.();
    disposables.push(() => clearInterval(timer));
  };

  trackBackground(autoResolveStaleIdleThreads());
  trackBackground(reconcileStaleWorkingThreads());
  trackBackground(wakeExpiredSnoozedThreads());
  scheduleInterval(autoResolveStaleIdleThreads, autoResolveIntervalMs);
  scheduleInterval(pollOpenProjectPrs, prWatcherIntervalMs);
  scheduleInterval(wakeExpiredSnoozedThreads, snoozeCheckIntervalMs);

  return async () => {
    if (disposed) {
      if (inFlightEvents.size > 0) await Promise.allSettled([...inFlightEvents]);
      return;
    }
    disposed = true;
    controller.abort();
    if (inFlightEvents.size > 0) await Promise.allSettled([...inFlightEvents]);
    for (const dispose of disposables.reverse()) await dispose();
    if (backgroundTasks.size > 0) await Promise.allSettled([...backgroundTasks]);
    await notifier.dispose();
    try { await store.flush(); } catch { /* Ignore trailing soft flush errors on shutdown. */ }
  };
}

export default Plugin.define({
  id: "opencode-projects",
  setup(ctx) {
    return setupProjectsPlugin(ctx, new ProjectStore(), {
      notificationBatchWindowMs: DEFAULT_NOTIFICATION_BATCH_WINDOW_MS,
    });
  },
});
