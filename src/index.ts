import crypto from "node:crypto";
import { Plugin } from "@opencode/plugin";
import { hasDependencyCycle } from "./fsm.ts";
import { normalizeOptionalText } from "./forms.ts";
import {
  buildCoordinatorContextBlock, buildWorkerContextBlock,
  COORDINATOR_AGENT_ID, COORDINATOR_SYSTEM_PROMPT, WORKER_AGENT_ID, WORKER_SYSTEM_PROMPT,
} from "./prompts.ts";
import { deriveThreadTransitionFromPr, fetchPrInfo } from "./pr-watcher.ts";
import {
  areDependenciesSatisfied, buildFanInContext, findFileCollision, isSnoozeExpired,
  nextEscalationTier, normalizeRepoFilePath, pickRunnableQueuedThreads,
} from "./queue.ts";
import { registerProjectsRpc } from "./rpc-handlers.ts";
import { stripUndefinedJson } from "./rpc-sanitize.ts";
import { CrossProjectLoopGuard, NotifyCooldownGuard, redactSensitiveText } from "./security.ts";
import {
  createGitWorktree, DEFAULT_VERIFY_TIMEOUT_MS, extractPrUrlFromText, extractSessionID,
  formatModelRef as formatModelRefImpl, isSameDir as isSameDirImpl, makeId,
  normalizeDir as normalizeDirImpl, parseModelRef as parseModelRefImpl, parseThreadStatus,
  prop, readNumber, readString, removeCleanGitWorktree, runVerifyCommand,
  shortPath, slugify, summarizeToolActivity,
} from "./server-helpers.ts";
import {
  buildActiveStep as buildActiveStepImpl, extractSessionTokenUsage,
  extractTimelineAndTodos as extractTimelineAndTodosImpl,
} from "./server-timeline.ts";
import { ThreadNotificationBatcher } from "./server-usage.ts";
import { ProjectStore } from "./store.ts";
import { registerProjectTools, type CleanupThreadsParams, type SpawnThreadParams } from "./tools.ts";
import type {
  ActiveStepInfo, AttentionThreadItem, FileCollisionWarning, ModelSelection, ModelTier,
  ProjectAutomationInfo, ProjectRecord, ThreadRecord, ThreadStatus,
  ThreadTimelineMessage, ThreadTodoItem, TokenCostSummary, WorkspaceOverview,
} from "./types.ts";

const PROJECT_CONTEXT_KEY = "opencode-projects.state";
const MIN_RECONNECT_BACKOFF_MS = 1000;
const MAX_RECONNECT_BACKOFF_MS = 15000;
const NOTIFY_FALLBACK_DEDUP_MS = 30000;
const AUTO_RESOLVE_IDLE_HOURS = 7 * 24;
const AUTO_RESOLVE_INTERVAL_MS = 60 * 60 * 1000;
const PR_WATCHER_INTERVAL_MS = 90 * 1000;
const SNOOZE_CHECK_INTERVAL_MS = 30 * 1000;
const MAX_TOUCHED_FILES = 60;
const DEFAULT_RATE_LIMIT_DELAY_MS = 60 * 1000;
const DEFAULT_NOTIFICATION_BATCH_WINDOW_MS = 2500;
const URGENT_NOTIFICATION_PATTERN = /colisi|error|fall|failed|excepci|bloque|⚠/i;
const RATE_LIMIT_MESSAGE_PATTERN = /rate[\s_-]*limit|too many requests|quota|\b429\b/i;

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
type HostAutomationInfo = Awaited<ReturnType<Plugin.Context["experimental"]["automation"]["list"]>>[number];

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

function modelSelectionToRef(selection: ModelSelection | undefined): ModelRef | undefined {
  if (!selection) return undefined;
  return selection.variant
    ? { providerID: selection.providerID, id: selection.modelID, variant: selection.variant }
    : { providerID: selection.providerID, id: selection.modelID };
}

function resolveThreadModelRef(project: ProjectRecord | undefined, explicitModel?: string, tier?: ModelTier): ModelRef | undefined {
  const tierSelection = tier && project?.modelTiers ? project.modelTiers[tier] : undefined;
  return parseModelRef(explicitModel) ?? modelSelectionToRef(tierSelection) ?? modelSelectionToRef(project?.threadModel);
}

function cleanDependsOn(dependsOn?: readonly string[]): string[] {
  if (!dependsOn) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const dep of dependsOn) {
    const trimmed = dep.trim();
    if (trimmed && !seen.has(trimmed)) { seen.add(trimmed); cleaned.push(trimmed); }
  }
  return cleaned;
}

function parseAutomationTrigger(
  schedule: string,
): { readonly type: "at"; readonly at: string } | { readonly type: "every"; readonly every: string } | { readonly type: "cron"; readonly cron: string } {
  const trimmed = schedule.trim();
  if (/^every\s+/i.test(trimmed)) return { type: "every", every: trimmed.replace(/^every\s+/i, "").trim() };
  if (/^\d+\s*(ms|s|m|h|d|w)$/i.test(trimmed)) return { type: "every", every: trimmed };
  if (/^at\s+/i.test(trimmed)) return { type: "at", at: trimmed.replace(/^at\s+/i, "").trim() };
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(trimmed)) return { type: "at", at: trimmed };
  return { type: "cron", cron: trimmed };
}

function belongsToProject(info: HostAutomationInfo, project: ProjectRecord): boolean {
  const stateProjectID = readString(info.state, "projectID");
  return stateProjectID ? stateProjectID === project.id : info.sessionID === project.coordinatorSessionID || info.name.startsWith(`[${project.id}]`);
}

function toProjectAutomationInfo(info: HostAutomationInfo, projectID: string): ProjectAutomationInfo {
  const prefix = `[${projectID}]`;
  const name = info.name.startsWith(prefix) ? info.name.slice(prefix.length).trim() || info.name : info.name;
  const schedule =
    info.trigger.type === "cron" ? info.trigger.cron
      : info.trigger.type === "every" ? info.trigger.every
      : info.trigger.type === "at" ? info.trigger.at
      : `${info.trigger.server}:${info.trigger.event}`;
  const prompt =
    info.action.type === "prompt" ? info.action.prompt
      : info.action.type === "shell" ? info.action.command
      : info.action.code;
  return { id: info.id, name, schedule, prompt, enabled: info.status === "active" };
}

function isRateLimitError(error: unknown): boolean {
  if (readNumber(error, "status") === 429) return true;
  const message = readString(error, "message");
  if (message && RATE_LIMIT_MESSAGE_PATTERN.test(message)) return true;
  const body = readString(prop(error, "response"), "body");
  return Boolean(body && RATE_LIMIT_MESSAGE_PATTERN.test(body));
}

function extractTextFromToolResult(result: unknown): string {
  const parts: string[] = [];
  const content = prop(result, "content");
  if (typeof content === "string") parts.push(content);
  else if (Array.isArray(content)) {
    for (const item of content) {
      if (readString(item, "type") === "text") {
        const text = readString(item, "text");
        if (text) parts.push(text);
      }
    }
  }
  const output = prop(result, "output");
  if (typeof output === "string") parts.push(output);
  else if (typeof output === "object" && output !== null) {
    const stdout = readString(output, "stdout");
    if (stdout) parts.push(stdout);
    const outText = readString(output, "output");
    if (outText) parts.push(outText);
  }
  return parts.join("\n");
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function countActiveWorkingThreads(threads: readonly ThreadRecord[], now: number): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.status !== "working") continue;
    if (!(thread.rateLimitedUntil !== undefined && Number.isFinite(thread.rateLimitedUntil) && thread.rateLimitedUntil > now)) count += 1;
  }
  return count;
}

function findNextConfiguredEscalationTier(
  project: ProjectRecord,
  currentTier: ModelTier | undefined,
): { readonly tier: ModelTier; readonly model: ModelRef } | undefined {
  let candidate = nextEscalationTier(currentTier);
  while (candidate !== undefined) {
    const model = modelSelectionToRef(project.modelTiers?.[candidate]);
    if (model !== undefined) return { tier: candidate, model };
    candidate = nextEscalationTier(candidate);
  }
  return undefined;
}

async function maybeCreateIsolatedWorktree(
  repoDir: string,
  title: string,
  requestedBranch: string | undefined,
): Promise<{ readonly worktreeDirectory?: string; readonly branch?: string }> {
  const worktreeName = `${slugify(title)}-${crypto.randomBytes(2).toString("hex")}`;
  const worktreeBranch = requestedBranch ?? `thread/${worktreeName}`;
  try {
    return { worktreeDirectory: await createGitWorktree(repoDir, worktreeName, worktreeBranch), branch: worktreeBranch };
  } catch {
    return { worktreeDirectory: undefined, branch: undefined };
  }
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
  const disposables: Array<() => Promise<void> | void> = [];
  const controller = new AbortController();
  disposables.push(() => controller.abort());
  const backgroundTasks = new Set<Promise<void>>();
  const trackBackground = (task: Promise<void>): void => {
    backgroundTasks.add(task);
    void task.finally(() => { backgroundTasks.delete(task); });
  };

  const notifiedInCurrentTurn = new Set<string>();
  const turnStartedAtByThread = new Map<string, number>();
  const stepStartedAtByThread = new Map<string, number>();
  const verifyInFlight = new Set<string>();
  const crossProjectLoopGuard = new CrossProjectLoopGuard();
  const notifyCooldownGuard = new NotifyCooldownGuard();
  const projectScheduleLocks = new Map<string, Promise<void>>();
  const cleanedLegacyContextSessions = new Set<string>();
  const activeDrains = new Map<string, Promise<ThreadRecord[]>>();
  const rerunDrain = new Set<string>();
  let rpcReg: Awaited<ReturnType<typeof registerProjectsRpc>> | undefined;

  const withProjectScheduleLock = async <T>(projectID: string, fn: () => Promise<T>): Promise<T> => {
    const previous = projectScheduleLocks.get(projectID) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const tail = previous.then(() => new Promise<void>((resolve) => { release = resolve; }));
    projectScheduleLocks.set(projectID, tail);
    await previous;
    try { return await fn(); } finally {
      if (projectScheduleLocks.get(projectID) === tail) projectScheduleLocks.delete(projectID);
      release?.();
    }
  };

  const markTurnStarted = (threadID: string, timestamp: number = nowMs()): void => {
    notifiedInCurrentTurn.delete(threadID);
    turnStartedAtByThread.set(threadID, timestamp);
    stepStartedAtByThread.set(threadID, timestamp);
  };

  const wasNotifiedInCurrentTurn = (thread: ThreadRecord): boolean => {
    if (notifiedInCurrentTurn.has(thread.id)) return true;
    if (thread.lastNotifiedAt === undefined) return false;
    const turnStartedAt = turnStartedAtByThread.get(thread.id);
    return turnStartedAt !== undefined ? thread.lastNotifiedAt >= turnStartedAt : nowMs() - thread.lastNotifiedAt < NOTIFY_FALLBACK_DEDUP_MS;
  };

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

  const notificationBatcher =
    notificationBatchWindowMs > 0
      ? new ThreadNotificationBatcher({
          windowMs: notificationBatchWindowMs,
          now: nowMs,
          onFlush: async (batch) => {
            const single = batch.items.length === 1 ? batch.items[0] : undefined;
            try {
              await ctx.session.synthetic({
                sessionID: batch.coordinatorSessionID,
                description: batch.description,
                text: batch.text,
                metadata: {
                  source: "opencode-projects",
                  kind: "thread_report",
                  projectID: batch.projectID,
                  ...(single !== undefined
                    ? { threadID: single.threadID, status: single.status }
                    : {}),
                  threadIDs: batch.items.map((item) => item.threadID),
                  batchSize: batch.items.length,
                },
                delivery: "queue",
                resume: true,
              });
            } catch {
              /* Ignore coordinator notification failures. */
            }
          },
        })
      : undefined;

  const markThreadNotified = async (threadID: string): Promise<void> => {
    const notifiedAt = nowMs();
    notifiedInCurrentTurn.add(threadID);
    await store.mutateThread(threadID, (current) => ({ ...current, lastNotifiedAt: notifiedAt }));
  };

  const isImmediateNotification = (thread: ThreadRecord, headline: string): boolean =>
    thread.status === "waiting_on_you" || URGENT_NOTIFICATION_PATTERN.test(headline);

  const notifyCoordinator = async (
    project: ProjectRecord,
    thread: ThreadRecord,
    headline: string,
    details?: string,
    notifyOptions?: { deduplicate?: boolean },
  ): Promise<boolean> => {
    if (project.paused || thread.status === "resolved") return false;
    if (notifyOptions?.deduplicate && wasNotifiedInCurrentTurn(thread)) return false;
    if (!notifyCooldownGuard.checkAndRecord(thread.id, thread.status, nowMs()).allowed) return false;

    if (notificationBatcher !== undefined && !isImmediateNotification(thread, headline)) {
      notificationBatcher.enqueue({
        projectID: project.id,
        coordinatorSessionID: project.coordinatorSessionID,
        threadID: thread.id,
        threadTitle: thread.title,
        status: thread.status,
        headline,
        ...(details !== undefined ? { details } : {}),
        ...(thread.branch ? { branch: thread.branch } : {}),
        ...(thread.prUrl ? { prUrl: thread.prUrl } : {}),
      });
      await markThreadNotified(thread.id);
      return true;
    }

    const lines = [`↩ Thread update: "${thread.title}" (${thread.id})`, `Status: ${thread.status}`, redactSensitiveText(headline)];
    if (thread.branch) lines.push(`Branch: ${thread.branch}`);
    if (thread.prUrl) lines.push(`PR: ${thread.prUrl}`);
    if (details !== undefined) lines.push("", redactSensitiveText(details));

    try {
      await ctx.session.synthetic({
        sessionID: project.coordinatorSessionID,
        description: `↩ ${thread.title}`,
        text: lines.join("\n"),
        metadata: {
          source: "opencode-projects", kind: "thread_report", projectID: project.id,
          threadID: thread.id, threadSessionID: thread.sessionID, status: thread.status,
        },
        delivery: "queue",
        resume: true,
      });
      await markThreadNotified(thread.id);
      return true;
    } catch { return false; }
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

  const clearCollisionsWithThread = async (projectID: string, finishedThreadIDs: readonly string[]): Promise<void> => {
    if (controller.signal.aborted || finishedThreadIDs.length === 0) return;
    const finishedSet = new Set(finishedThreadIDs);
    const threads = await store.listThreads(projectID);
    if (controller.signal.aborted) return;
    let clearedAny = false;
    for (const sibling of threads) {
      if (controller.signal.aborted) return;
      if (!sibling.collisions?.some((item) => finishedSet.has(item.otherThreadID))) continue;
      const updated = await store.mutateThread(sibling.id, (current) => {
        const existing = current.collisions ?? [];
        const remaining = existing.filter((item) => !finishedSet.has(item.otherThreadID));
        return remaining.length === existing.length ? undefined : { ...current, collisions: remaining.length > 0 ? remaining : undefined, updatedAt: nowMs() };
      });
      if (updated) { clearedAny = true; await emitChange(projectID, "collisions_cleared", updated.id, updated); }
    }
    if (clearedAny) await syncCoordinatorContext(projectID);
  };

  const createProject = async (input: { name: string; goal?: string; directory?: string; instructions?: string; pinned?: boolean; icon?: string; color?: string }) => {
    const directory = input.directory?.trim() || ctx.location.directory;
    const icon = normalizeOptionalText(input.icon);
    const color = normalizeOptionalText(input.color);
    const coordinator = await ctx.session.create({
      title: input.name.trim(),
      agent: COORDINATOR_AGENT_ID,
      ...projectLocation({ directory }),
      metadata: { source: "opencode-projects", role: "coordinator" },
    });
    const now = nowMs();
    const project: ProjectRecord = {
      id: makeId("proj"), name: input.name.trim(), goal: input.goal?.trim() ?? "", directory,
      coordinatorSessionID: coordinator.id, instructions: input.instructions?.trim() ?? "",
      pinned: input.pinned ?? true, paused: false,
      ...(icon !== undefined ? { icon } : {}),
      ...(color !== undefined ? { color } : {}),
      contextItems: [{ id: makeId("ctx"), kind: "repo", label: shortPath(directory), target: directory, addedAt: now }],
      memory: [], artifacts: [], createdAt: now, updatedAt: now,
    };
    await store.saveProject(project);
    await syncCoordinatorContext(project.id);
    await emitChange(project.id, "project_created");
    const threads: ThreadRecord[] = [];
    return { project, threads };
  };

  const createWorkerSession = (
    projectID: string, title: string, model: ModelRef | undefined, directory: string, worktreeDirectory?: string, recoveredFromSessionID?: string,
  ) =>
    ctx.session.create({
      title, agent: WORKER_AGENT_ID, model,
      ...threadLocation({ directory, worktreeDirectory }),
      metadata: {
        source: "opencode-projects", role: "worker", projectID,
        ...(recoveredFromSessionID !== undefined ? { recoveredFromSessionID } : {}),
      },
    });

  const recreateWorkerSession = async (thread: ThreadRecord, project: ProjectRecord | undefined): Promise<ThreadRecord> => {
    const parsedModel = resolveThreadModelRef(project, thread.model);
    const modelLabel = formatModelRef(parsedModel) ?? thread.model;
    let usedWorktree = thread.worktreeDirectory;
    let workerSession;
    try {
      workerSession = await createWorkerSession(thread.projectID, thread.title, parsedModel, thread.directory, usedWorktree, thread.sessionID);
    } catch (error) {
      if (!thread.worktreeDirectory) throw error;
      usedWorktree = undefined;
      workerSession = await createWorkerSession(thread.projectID, thread.title, parsedModel, thread.directory, undefined, thread.sessionID);
    }

    const recoveredAt = nowMs();
    const updated = await store.mutateThread(thread.id, (current) => ({
      ...current, sessionID: workerSession.id, worktreeDirectory: usedWorktree, model: modelLabel, updatedAt: recoveredAt,
    }));
    const recovered: ThreadRecord = updated ?? { ...thread, sessionID: workerSession.id, worktreeDirectory: usedWorktree, model: modelLabel, updatedAt: recoveredAt };

    const sections: string[] = [];
    if (project) sections.push(buildWorkerContextBlock(project, recovered));
    if (recovered.goal.trim()) sections.push(`## Original Thread Goal\n${recovered.goal.trim()}`);
    if (recovered.lastReportedSummary?.trim()) {
      sections.push(`## Last Reported Summary (from previous session)\n${recovered.lastReportedSummary.trim()}`);
    }
    if (sections.length > 0) {
      try {
        await ctx.session.instructions.entry.put({ sessionID: recovered.sessionID, key: PROJECT_CONTEXT_KEY, value: sections.join("\n\n") });
      } catch { /* Ignore if instructions entry injection fails. */ }
    }
    return recovered;
  };

  const promptWithSessionRecovery = async (thread: ThreadRecord, text: string, project?: ProjectRecord): Promise<ThreadRecord> => {
    if (!thread.sessionID) {
      const recovered = await recreateWorkerSession(thread, project ?? (await store.getProject(thread.projectID)));
      await ctx.session.prompt({ sessionID: recovered.sessionID, text });
      return recovered;
    }
    try {
      await ctx.session.prompt({ sessionID: thread.sessionID, text });
      return thread;
    } catch {
      const recovered = await recreateWorkerSession(thread, project ?? (await store.getProject(thread.projectID)));
      await ctx.session.prompt({ sessionID: recovered.sessionID, text });
      return recovered;
    }
  };

  const markThreadWaitingError = (threadID: string, waitingReason: string, subtitle: string, onlyIfStatus?: ThreadStatus) =>
    store.mutateThread(threadID, (current) =>
      onlyIfStatus && current.status !== onlyIfStatus
        ? undefined
        : { ...current, status: "waiting_on_you", waitingReason, subtitle, rateLimitedUntil: undefined, updatedAt: nowMs() },
    );

  const runDrainPass = async (projectID: string): Promise<ThreadRecord[]> => {
    type Claimed =
      | { readonly kind: "empty" }
      | { readonly kind: "failed"; readonly projectID: string; readonly threadID: string }
      | { readonly kind: "started"; readonly project: ProjectRecord; readonly thread: ThreadRecord; readonly fanInContext: string };

    const startedAll: ThreadRecord[] = [];
    let changedAny = false;
    try {
      while (true) {
        rerunDrain.delete(projectID);
        const claimed = await withProjectScheduleLock<Claimed>(projectID, async () => {
          const snapshot = await store.getSnapshot(projectID);
          if (!snapshot) return { kind: "empty" };
          const candidate = pickRunnableQueuedThreads(snapshot.project, snapshot.threads, nowMs())[0];
          if (!candidate) return { kind: "empty" };

          let worktreeDirectory = candidate.worktreeDirectory;
          let branch = candidate.branch;
          if (candidate.isolate && !worktreeDirectory) {
            const created = await maybeCreateIsolatedWorktree(snapshot.project.directory, candidate.title, branch);
            worktreeDirectory = created.worktreeDirectory;
            branch = created.branch;
          }

          const parsedModel = resolveThreadModelRef(snapshot.project, candidate.model, candidate.tier);
          const modelLabel = formatModelRef(parsedModel) ?? candidate.model;
          let sessionID = candidate.sessionID;
          if (!sessionID) {
            try {
              sessionID = (await createWorkerSession(snapshot.project.id, candidate.title, parsedModel, candidate.directory, worktreeDirectory)).id;
            } catch {
              const failed = await markThreadWaitingError(candidate.id, "Error al iniciar el hilo en cola", "Error al iniciar tarea", "queued");
              return failed ? { kind: "failed", projectID: snapshot.project.id, threadID: failed.id } : { kind: "empty" };
            }
          }

          const now = nowMs();
          const started = await store.mutateThread(candidate.id, (current) =>
            current.status !== "queued"
              ? undefined
              : { ...current, sessionID, status: "working", subtitle: "Iniciando tarea", worktreeDirectory, branch, model: modelLabel, rateLimitedUntil: undefined, updatedAt: now },
          );
          if (!started) return { kind: "empty" };

          markTurnStarted(started.id, now);
          const fanInContext = started.dependsOn && started.dependsOn.length > 0 ? buildFanInContext(started, snapshot.threads, snapshot.project.artifacts) : "";
          return { kind: "started", project: snapshot.project, thread: started, fanInContext };
        });

        if (claimed.kind === "empty") { if (rerunDrain.has(projectID)) continue; break; }
        if (claimed.kind === "failed") { changedAny = true; await emitChange(claimed.projectID, "thread_failed", claimed.threadID); continue; }

        await syncWorkerContext(claimed.project, claimed.thread);
        const initialPrompt = claimed.fanInContext ? `${claimed.fanInContext}\n\n${claimed.thread.goal}` : claimed.thread.goal;
        try {
          const activeThread = await promptWithSessionRecovery(claimed.thread, initialPrompt, claimed.project);
          changedAny = true;
          startedAll.push(activeThread);
          await emitChange(claimed.project.id, "thread_dequeued", activeThread.id, activeThread);
        } catch {
          const failed = await markThreadWaitingError(claimed.thread.id, "Error al iniciar el hilo en cola", "Error al iniciar tarea");
          if (failed) { changedAny = true; await emitChange(claimed.project.id, "thread_failed", failed.id, failed); }
        }
      }
      if (changedAny) await syncCoordinatorContext(projectID);
    } finally { activeDrains.delete(projectID); }
    return startedAll;
  };

  const drainProjectQueue = async (projectID: string): Promise<ThreadRecord[]> => {
    const existing = activeDrains.get(projectID);
    if (existing) { rerunDrain.add(projectID); return existing; }
    const promise = runDrainPass(projectID);
    activeDrains.set(projectID, promise);
    return promise;
  };

  const afterThreadStopped = async (
    thread: ThreadRecord,
    reason: string,
    notify?: { readonly project: ProjectRecord | undefined; readonly headline: string; readonly details?: string; readonly deduplicate?: boolean },
  ): Promise<void> => {
    await clearCollisionsWithThread(thread.projectID, [thread.id]);
    await syncCoordinatorContext(thread.projectID);
    await emitChange(thread.projectID, reason, thread.id, thread);
    if (notify?.project) {
      await notifyCoordinator(notify.project, thread, notify.headline, notify.details, notify.deduplicate ? { deduplicate: true } : undefined);
    }
    await drainProjectQueue(thread.projectID);
  };

  const spawnThread = async (input: SpawnThreadParams): Promise<ThreadRecord | undefined> => {
    const cleanedDeps = cleanDependsOn(input.dependsOn);
    const requestedBranch = input.branch?.trim() || undefined;
    type Scheduled =
      | { readonly kind: "queued"; readonly project: ProjectRecord; readonly thread: ThreadRecord }
      | { readonly kind: "working"; readonly project: ProjectRecord; readonly thread: ThreadRecord; readonly fanInContext: string };

    const scheduled = await withProjectScheduleLock<Scheduled | undefined>(input.projectID, async () => {
      const project = await store.getProject(input.projectID);
      if (!project) return undefined;

      const existingThreads = await store.listThreads(project.id);
      const threadID = makeId("thr");
      if (cleanedDeps.length > 0 && hasDependencyCycle(existingThreads, threadID, cleanedDeps)) {
        throw new Error("Dependency cycle detected in dependsOn");
      }

      const parsedModel = resolveThreadModelRef(project, input.model, input.tier);
      const modelLabel = formatModelRef(parsedModel);
      const now = nowMs();
      const hasPendingDeps = cleanedDeps.length > 0 && !areDependenciesSatisfied({ id: threadID, dependsOn: cleanedDeps }, existingThreads);
      const maxConcurrent =
        project.maxConcurrentThreads !== undefined && Number.isFinite(project.maxConcurrentThreads) && project.maxConcurrentThreads > 0
          ? Math.floor(project.maxConcurrentThreads)
          : undefined;
      const reachedMaxConcurrency = maxConcurrent !== undefined && countActiveWorkingThreads(existingThreads, now) >= maxConcurrent;

      const sharedFields = {
        id: threadID, projectID: project.id, title: input.title.trim(), goal: input.prompt.trim(), directory: project.directory,
        ...(input.isolate ? { isolate: true } : {}),
        ...(cleanedDeps.length > 0 ? { dependsOn: cleanedDeps } : {}),
        ...(modelLabel ? { model: modelLabel } : {}),
        ...(input.tier ? { tier: input.tier } : {}),
        ...(input.launchedByMessageID ? { launchedByMessageID: input.launchedByMessageID } : {}),
      };

      if (project.paused || hasPendingDeps || reachedMaxConcurrency) {
        const queuedThread: ThreadRecord = {
          ...sharedFields, sessionID: "", status: "queued",
          subtitle: project.paused ? "Proyecto en pausa" : hasPendingDeps ? "Esperando dependencias..." : "En cola...",
          ...(requestedBranch ? { branch: requestedBranch } : {}),
          createdAt: now, updatedAt: now,
        };
        await store.saveThread(queuedThread);
        await store.mutateProject(project.id, (current) => ({ ...current, updatedAt: now }));
        return { kind: "queued", project, thread: queuedThread };
      }

      const isolated = input.isolate
        ? await maybeCreateIsolatedWorktree(project.directory, input.title, requestedBranch)
        : { worktreeDirectory: undefined, branch: requestedBranch };
      const workerSession = await createWorkerSession(project.id, input.title.trim(), parsedModel, project.directory, isolated.worktreeDirectory);
      const startedAt = nowMs();
      const thread: ThreadRecord = {
        ...sharedFields, sessionID: workerSession.id, status: "working", subtitle: "Iniciando tarea",
        ...(isolated.worktreeDirectory ? { worktreeDirectory: isolated.worktreeDirectory } : {}),
        ...(isolated.branch ? { branch: isolated.branch } : {}),
        createdAt: startedAt, updatedAt: startedAt,
      };
      await store.saveThread(thread);
      markTurnStarted(thread.id, startedAt);
      await store.mutateProject(project.id, (current) => ({ ...current, updatedAt: startedAt }));
      const fanInContext = cleanedDeps.length > 0 ? buildFanInContext(thread, existingThreads, project.artifacts) : "";
      return { kind: "working", project, thread, fanInContext };
    });

    if (!scheduled) return undefined;
    if (scheduled.kind === "queued") {
      await syncCoordinatorContext(scheduled.project.id);
      await emitChange(scheduled.project.id, "thread_queued", scheduled.thread.id, scheduled.thread);
      return scheduled.thread;
    }

    let activeThread = scheduled.thread;
    await syncWorkerContext(scheduled.project, activeThread);
    await syncCoordinatorContext(scheduled.project.id);
    const initialPrompt = scheduled.fanInContext ? `${scheduled.fanInContext}\n\n${activeThread.goal}` : activeThread.goal;
    try {
      activeThread = await promptWithSessionRecovery(activeThread, initialPrompt, scheduled.project);
    } catch {
      const failed = await markThreadWaitingError(activeThread.id, "Error al iniciar el hilo", "Error al iniciar tarea");
      if (failed) {
        activeThread = failed;
        await syncCoordinatorContext(scheduled.project.id);
        await emitChange(scheduled.project.id, "thread_failed", failed.id, failed);
        await drainProjectQueue(scheduled.project.id);
      }
      return activeThread;
    }
    await emitChange(scheduled.project.id, "thread_spawned", activeThread.id, activeThread);
    return activeThread;
  };

  const deliverMessageToThread = async (threadID: string, message: string, workingSubtitle: string): Promise<ThreadRecord | undefined> => {
    const now = nowMs();
    const updated = await store.mutateThread(threadID, (current) => ({
      ...current, status: "working", subtitle: workingSubtitle,
      waitingReason: undefined, snoozedUntil: undefined, snoozeNote: undefined,
      rateLimitedUntil: undefined, verifyAttempts: undefined, updatedAt: now,
    }));
    if (!updated) return undefined;
    markTurnStarted(updated.id, now);
    try {
      const activeThread = await promptWithSessionRecovery(updated, message);
      await syncCoordinatorContext(activeThread.projectID);
      await emitChange(activeThread.projectID, "thread_messaged", activeThread.id, activeThread);
      return activeThread;
    } catch (error) {
      const failed = await markThreadWaitingError(updated.id, "Error al enviar mensaje al hilo", "Error al entregar mensaje");
      if (failed) {
        await syncCoordinatorContext(failed.projectID);
        await emitChange(failed.projectID, "thread_failed", failed.id, failed);
        await drainProjectQueue(failed.projectID);
      }
      throw error;
    }
  };

  const cleanupThreads = async (input: CleanupThreadsParams): Promise<{ affected: number; threadIDs: string[] } | undefined> => {
    const project = await store.getProject(input.projectID);
    if (!project) return undefined;
    const mode = input.mode === "delete" ? "delete" : "resolve";
    const parsedStatuses: ThreadStatus[] = [];
    if (input.statuses && input.statuses.length > 0) {
      for (const rawStatus of input.statuses) {
        const parsed = parseThreadStatus(rawStatus);
        if (parsed) parsedStatuses.push(parsed);
      }
    } else parsedStatuses.push("idle");
    if (parsedStatuses.length === 0) return { affected: 0, threadIDs: [] };

    const statusSet = new Set<ThreadStatus>(parsedStatuses);
    const cutoff = input.olderThanHours !== undefined && Number.isFinite(input.olderThanHours) && input.olderThanHours > 0
      ? nowMs() - input.olderThanHours * 60 * 60 * 1000
      : undefined;
    const threads = await store.listThreads(project.id);
    const matching = threads.filter((t) => statusSet.has(t.status) && (cutoff === undefined || t.updatedAt <= cutoff));
    if (matching.length === 0) return { affected: 0, threadIDs: [] };

    const finishCleanup = async (ids: string[], eventReason: string): Promise<void> => {
      const idSet = new Set(ids);
      if (threads.some((t) => t.collisions?.some((c) => idSet.has(c.otherThreadID)))) await clearCollisionsWithThread(project.id, ids);
      await syncCoordinatorContext(project.id);
      await emitChange(project.id, eventReason);
      await drainProjectQueue(project.id);
    };

    if (mode === "delete") {
      const deletedIDs: string[] = [];
      for (const thread of matching) {
        if (thread.worktreeDirectory) await removeCleanGitWorktree(thread.directory, thread.worktreeDirectory);
        if (input.removeSessions === true && thread.sessionID) {
          try { await ctx.session.remove({ sessionID: thread.sessionID }); } catch { /* ignore */ }
        }
        notifiedInCurrentTurn.delete(thread.id);
        turnStartedAtByThread.delete(thread.id);
        stepStartedAtByThread.delete(thread.id);
        notifyCooldownGuard.clear(thread.id);
        deletedIDs.push(thread.id);
      }
      const affected = await store.deleteThreads(deletedIDs);
      await finishCleanup(deletedIDs, "threads_deleted");
      return { affected, threadIDs: deletedIDs };
    }

    const resolvedIDs: string[] = [];
    const subtitle = input.resolvedSubtitle ?? "Resuelto (limpieza)";
    for (const thread of matching) {
      const removedWorktree = thread.worktreeDirectory ? await removeCleanGitWorktree(thread.directory, thread.worktreeDirectory) : false;
      const updated = await store.mutateThread(thread.id, (current) =>
        !statusSet.has(current.status) || (cutoff !== undefined && current.updatedAt > cutoff)
          ? undefined
          : { ...current, status: "resolved", subtitle, waitingReason: undefined, worktreeDirectory: removedWorktree ? undefined : current.worktreeDirectory, updatedAt: nowMs() },
      );
      if (updated) resolvedIDs.push(updated.id);
    }
    if (resolvedIDs.length > 0) await finishCleanup(resolvedIDs, "threads_cleaned");
    return { affected: resolvedIDs.length, threadIDs: resolvedIDs };
  };

  const snoozeThread = async (input: { threadID: string; durationMinutes: number; note?: string }): Promise<ThreadRecord | undefined> => {
    const now = nowMs();
    const note = input.note?.trim() || undefined;
    const subtitle = note ? `Pospuesto: ${note}`.slice(0, 120) : `Pospuesto (${Math.round(input.durationMinutes)}m)`;
    const updated = await store.mutateThread(input.threadID, (current) => ({
      ...current, status: "snoozed", snoozedUntil: now + input.durationMinutes * 60 * 1000,
      snoozeNote: note, waitingReason: undefined, subtitle, updatedAt: now,
    }));
    if (!updated) return undefined;
    await afterThreadStopped(updated, "thread_snoozed");
    return updated;
  };

  const unsnoozeThread = async (threadID: string): Promise<ThreadRecord | undefined> => {
    const updated = await store.mutateThread(threadID, (current) => {
      const wasSnoozed = current.status === "snoozed";
      return {
        ...current,
        status: wasSnoozed ? "idle" : current.status,
        subtitle: wasSnoozed ? "Recordatorio cancelado" : current.subtitle,
        snoozedUntil: undefined, snoozeNote: undefined,
        waitingReason: wasSnoozed ? undefined : current.waitingReason,
        updatedAt: nowMs(),
      };
    });
    if (!updated) return undefined;
    await syncCoordinatorContext(updated.projectID);
    await emitChange(updated.projectID, "thread_unsnoozed", updated.id, updated);
    await drainProjectQueue(updated.projectID);
    return updated;
  };

  const buildWorkspaceOverview = async (): Promise<WorkspaceOverview> => {
    const [projects, allThreads] = await Promise.all([store.listSummaries(), store.listAllThreads()]);
    const projectNameById = new Map<string, string>(projects.map((p) => [p.id, p.name]));
    let totalWorking = 0, totalWaiting = 0, totalReview = 0, totalQueued = 0, totalSnoozed = 0;
    const attentionThreads: AttentionThreadItem[] = [];

    for (const thread of allThreads) {
      const projectName = projectNameById.get(thread.projectID);
      if (projectName === undefined) continue;
      if (thread.status === "working") totalWorking += 1;
      else if (thread.status === "waiting_on_you") totalWaiting += 1;
      else if (thread.status === "ready_for_review") totalReview += 1;
      else if (thread.status === "queued") totalQueued += 1;
      else if (thread.status === "snoozed") totalSnoozed += 1;
      if (thread.status === "waiting_on_you" || thread.status === "ready_for_review" || (thread.collisions?.length ?? 0) > 0) {
        attentionThreads.push({ projectID: thread.projectID, projectName, thread: { ...thread } });
      }
    }
    const priority = (s: ThreadStatus): number => (s === "waiting_on_you" ? 0 : s === "ready_for_review" ? 1 : 2);
    attentionThreads.sort((a, b) => priority(a.thread.status) - priority(b.thread.status) || b.thread.updatedAt - a.thread.updatedAt);
    return {
      totalProjects: projects.length, totalWorking, totalWaiting, totalReview, totalQueued, totalSnoozed,
      projects: projects.map((item) => ({ ...item })), attentionThreads,
    };
  };

  const listProjectAutomations = async (project: ProjectRecord): Promise<{ automations: ProjectAutomationInfo[]; supported: boolean }> => {
    const automationApi = ctx.experimental?.automation;
    if (!automationApi) return { automations: [], supported: false };
    try {
      const all = await automationApi.list({ directory: project.directory });
      return { automations: all.filter((item) => belongsToProject(item, project)).map((item) => ({ ...toProjectAutomationInfo(item, project.id) })), supported: true };
    } catch { return { automations: [], supported: false }; }
  };

  const createProjectAutomation = async (input: { project: ProjectRecord; name: string; prompt: string; schedule: string }): Promise<ProjectAutomationInfo> => {
    const automationApi = ctx.experimental?.automation;
    if (!automationApi) throw new Error("Automations are not available in this host.");
    const created = await automationApi.create({
      sessionID: input.project.coordinatorSessionID, directory: input.project.directory,
      name: input.name.trim(), trigger: parseAutomationTrigger(input.schedule),
      action: { type: "prompt", prompt: input.prompt.trim(), to: { session: input.project.coordinatorSessionID } },
      state: { source: "opencode-projects", projectID: input.project.id },
    });
    await emitChange(input.project.id, "automation_created");
    return toProjectAutomationInfo(created, input.project.id);
  };

  const refreshProjectPrStatus = async (projectID: string, threadID?: string): Promise<{ updated: number; threads: ThreadRecord[] } | undefined> => {
    const project = await store.getProject(projectID);
    if (!project) return undefined;
    const targets = (await store.listThreads(project.id)).filter(
      (t) => (!threadID || t.id === threadID) && t.status !== "resolved" && Boolean(t.prUrl?.trim() || t.prNumber !== undefined),
    );
    if (targets.length === 0) return { updated: 0, threads: [] };

    const updatedThreads: ThreadRecord[] = [];
    const notifications: Array<{ thread: ThreadRecord; headline: string }> = [];

    for (const thread of targets) {
      const prRef = thread.prUrl?.trim() || (thread.prNumber !== undefined ? String(thread.prNumber) : undefined);
      if (!prRef) continue;
      const prInfo = await fetchPrInfo(thread.worktreeDirectory ?? thread.directory, prRef);
      if (!prInfo) continue;

      const prevState = thread.prInfo?.state;
      const prevCheckStatus = thread.prInfo?.checkStatus;
      const prevStatus = thread.status;
      const shouldAutoFixCi =
        project.autoFixCi === true && prInfo.state === "OPEN" && prInfo.checkStatus === "failing" &&
        prInfo.headSha !== undefined && prInfo.headSha !== thread.lastCiAutoFixSha && (thread.ciAutoFixAttempts ?? 0) < 2;

      const updated = await store.mutateThread(thread.id, (current) => {
        const transition = deriveThreadTransitionFromPr(current.status, prInfo, current.prNumber);
        const nextStatus = shouldAutoFixCi ? "working" : (transition.nextStatus ?? current.status);
        const nextSubtitle = shouldAutoFixCi ? "Auto-fix de CI en curso" : (transition.subtitle ?? current.subtitle);
        const nextWaitingReason = shouldAutoFixCi ? undefined : transition.nextStatus !== undefined ? transition.waitingReason : current.waitingReason;
        const nextAttempts = shouldAutoFixCi ? (current.ciAutoFixAttempts ?? 0) + 1 : current.ciAutoFixAttempts;
        const nextSha = shouldAutoFixCi ? prInfo.headSha : current.lastCiAutoFixSha;
        const changed =
          nextStatus !== current.status || nextSubtitle !== current.subtitle || nextWaitingReason !== current.waitingReason ||
          nextAttempts !== current.ciAutoFixAttempts || nextSha !== current.lastCiAutoFixSha ||
          current.prInfo?.state !== prInfo.state || current.prInfo?.checkStatus !== prInfo.checkStatus ||
          current.prInfo?.reviewDecision !== prInfo.reviewDecision || current.prInfo?.mergeQueue !== prInfo.mergeQueue ||
          current.prInfo?.title !== prInfo.title || current.prInfo?.headSha !== prInfo.headSha;
        return {
          ...current, status: nextStatus, subtitle: nextSubtitle, waitingReason: nextWaitingReason,
          ciAutoFixAttempts: nextAttempts, lastCiAutoFixSha: nextSha, prInfo, updatedAt: changed ? nowMs() : current.updatedAt,
        };
      });
      if (!updated) continue;

      let finalThread = updated;
      if (shouldAutoFixCi) {
        const prLabel = finalThread.prNumber !== undefined && Number.isFinite(finalThread.prNumber) ? `PR #${finalThread.prNumber}` : "PR";
        const checksList = prInfo.failingChecks && prInfo.failingChecks.length > 0
          ? prInfo.failingChecks.map((name) => `- ${name}`).join("\n")
          : "- (sin nombres de checks disponibles; revisa `gh pr checks`)";
        const fixPrompt = `Los checks de CI están fallando en ${prLabel}${prInfo.headSha ? ` (commit ${prInfo.headSha.slice(0, 7)})` : ""}:\n${checksList}\n\nInvestiga los fallos, corrige el código o los tests y haz push a la rama.`;
        try {
          markTurnStarted(finalThread.id);
          finalThread = await promptWithSessionRecovery(finalThread, fixPrompt, project);
        } catch {
          const reverted = await markThreadWaitingError(finalThread.id, `CI fallando en ${prLabel}`, "CI fallando");
          if (reverted) finalThread = reverted;
        }
      }

      updatedThreads.push(finalThread);
      if (finalThread.status === "resolved") await clearCollisionsWithThread(project.id, [finalThread.id]);

      const transition = deriveThreadTransitionFromPr(prevStatus, prInfo, finalThread.prNumber);
      const becameMerged = prInfo.state === "MERGED" && prevState !== "MERGED" && prevStatus !== "resolved";
      const becameFailing = prInfo.state === "OPEN" && prInfo.checkStatus === "failing" && prevCheckStatus !== "failing";
      if ((becameMerged || (becameFailing && finalThread.status === "waiting_on_you")) && transition.notifyHeadline) {
        notifications.push({ thread: finalThread, headline: transition.notifyHeadline });
      }
    }

    if (updatedThreads.length > 0) {
      await syncCoordinatorContext(project.id);
      const singleThread = updatedThreads.length === 1 ? updatedThreads[0] : undefined;
      await emitChange(project.id, "pr_status_refreshed", singleThread?.id, singleThread);
      for (const notice of notifications) await notifyCoordinator(project, notice.thread, notice.headline);
      await drainProjectQueue(project.id);
    }
    return { updated: updatedThreads.length, threads: updatedThreads.map((item) => ({ ...item })) };
  };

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
    store, nowMs, crossProjectLoopGuard,
    session: {
      context: ctx.session.context.bind(ctx.session),
      synthetic: ctx.session.synthetic.bind(ctx.session),
      formCreate: ctx.session.form.create ? ctx.session.form.create.bind(ctx.session.form) : undefined,
    },
    spawnThread, deliverMessageToThread, cleanupThreads, snoozeThread, buildWorkspaceOverview,
    createProjectAutomation, syncCoordinatorContext, emitChange, notifyCoordinator,
    clearCollisionsWithThread, drainProjectQueue,
    setStepStartedAt: (threadID, timestamp) => { stepStartedAtByThread.set(threadID, timestamp); },
  });
  disposables.push(() => toolReg.dispose());

  const toolBeforeReg = await ctx.tool.hook("execute.before", async (event) => {
    if (event.tool.startsWith("project_") || !event.sessionID) return;
    const found = await store.findThreadBySession(event.sessionID);
    if (!found || !isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;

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
    stepStartedAtByThread.set(updated.id, updated.updatedAt);
    await emitChange(updated.projectID, collisionWarning ? "thread_file_collision" : "thread_activity", updated.id, updated);
    if (collisionWarning && !hadCollisionsBefore) {
      const project = await store.getProject(updated.projectID);
      if (project) {
        await notifyCoordinator(project, updated, `⚠ Colisión en ${shortPath(collisionWarning.filePath)} con "${collisionWarning.otherThreadTitle}" (${collisionWarning.otherThreadID})`);
      }
    }
  });
  disposables.push(() => toolBeforeReg.dispose());

  if (ctx.session.hook) {
    const contextHookReg = await ctx.session.hook("context", async (event) => {
      try {
        if (!event.sessionID) return;
        const project = await store.findProjectBySession(event.sessionID);
        if (!project) return;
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
      if (!found || !isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
      if (!isRateLimitError(event.error)) return;
      const decisionDelay = event.decision.retry && Number.isFinite(event.decision.delay) ? Math.max(0, event.decision.delay) : undefined;
      const retryAfterDelay = event.error.retryAfterMs !== undefined && Number.isFinite(event.error.retryAfterMs) ? Math.max(0, event.error.retryAfterMs) : undefined;
      const now = nowMs();
      const rateLimitedUntil = now + (decisionDelay ?? retryAfterDelay ?? DEFAULT_RATE_LIMIT_DELAY_MS);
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
    const pr = extractPrUrlFromText(extractTextFromToolResult(event.result));
    if (!pr) return;
    const found = await store.findThreadBySession(event.sessionID);
    if (!found || !isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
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
    clearCollisionsWithThread, drainProjectQueue, markTurnStarted,
    setStepStartedAt: (threadID, timestamp) => { stepStartedAtByThread.set(threadID, timestamp); },
    getStepStartedAt: (threadID) => stepStartedAtByThread.get(threadID) ?? turnStartedAtByThread.get(threadID),
  });
  const registeredRpc = rpcReg;
  disposables.push(() => registeredRpc.dispose());

  const handleEvent = async (event: { readonly type: string }): Promise<void> => {
    const sessionID = extractSessionID(event);
    if (!sessionID) return;
    const found = await store.findThreadBySession(sessionID);
    if (!found || !isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;

    if (event.type === "session.execution.started") {
      const now = nowMs();
      markTurnStarted(found.id, now);
      const updated = await store.mutateThread(found.id, (current) =>
        current.status === "working" && current.rateLimitedUntil === undefined
          ? undefined
          : { ...current, status: "working", waitingReason: undefined, rateLimitedUntil: undefined, updatedAt: now },
      );
      if (updated) await emitChange(updated.projectID, "thread_started", updated.id, updated);
      return;
    }

    if (event.type === "permission.asked" || event.type === "form.created") {
      const reason = event.type === "permission.asked" ? "Esperando aprobación de permiso" : "Esperando tu respuesta a una pregunta";
      const updated = await store.mutateThread(found.id, (current) => ({
        ...current, status: "waiting_on_you", waitingReason: reason, subtitle: reason, updatedAt: nowMs(),
      }));
      if (!updated) return;
      await syncCoordinatorContext(updated.projectID);
      await emitChange(updated.projectID, "thread_waiting", updated.id, updated);
      const project = await store.getProject(updated.projectID);
      if (project) await notifyCoordinator(project, updated, reason);
      return;
    }

    if (event.type === "permission.replied" || event.type === "form.replied" || event.type === "form.cancelled") {
      const now = nowMs();
      const updated = await store.mutateThread(found.id, (current) =>
        current.status !== "waiting_on_you"
          ? undefined
          : { ...current, status: "working", waitingReason: undefined, subtitle: "Continuando trabajo", updatedAt: now },
      );
      if (updated) { markTurnStarted(updated.id, now); await emitChange(updated.projectID, "thread_resumed", updated.id, updated); }
      return;
    }

    if (event.type === "session.execution.failed") {
      const freshFailed = await store.getThread(found.id);
      if (!freshFailed || freshFailed.status === "resolved" || freshFailed.status === "queued" || freshFailed.status === "snoozed") return;
      const project = await store.getProject(freshFailed.projectID);
      const nextConfig = project && !project.paused && project.autoEscalateTier !== false && (freshFailed.escalationCount ?? 0) < 2
        ? findNextConfiguredEscalationTier(project, freshFailed.tier)
        : undefined;

      if (project && nextConfig !== undefined) {
        const canonicalModel = formatModelRef(nextConfig.model);
        try {
          await ctx.session.switchModel({ sessionID: freshFailed.sessionID, model: nextConfig.model });
          const now = nowMs();
          const escalated = await store.mutateThread(freshFailed.id, (current) =>
            current.status === "resolved" || current.status === "queued" || current.status === "snoozed" ||
            (current.escalationCount ?? 0) >= 2 || current.tier !== freshFailed.tier
              ? undefined
              : {
                  ...current, status: "working", tier: nextConfig.tier, model: canonicalModel ?? current.model,
                  escalationCount: (current.escalationCount ?? 0) + 1, subtitle: `Escalado a tier ${nextConfig.tier}`,
                  waitingReason: undefined, rateLimitedUntil: undefined, updatedAt: now,
                },
          );
          if (escalated) {
            markTurnStarted(escalated.id, now);
            await syncWorkerContext(project, escalated);
            await syncCoordinatorContext(project.id);
            await emitChange(project.id, "thread_escalated", escalated.id, escalated);
            await ctx.session.prompt({
              sessionID: escalated.sessionID,
              text: `La ejecución anterior falló y el hilo ha sido escalado automáticamente al tier "${nextConfig.tier}" (${canonicalModel ?? nextConfig.tier}). Reintenta completar el objetivo:\n\n${escalated.goal}`,
            });
            return;
          }
        } catch { /* Fall through to mark thread failed. */ }
      }

      const updated = await store.mutateThread(freshFailed.id, (current) =>
        current.status === "resolved" || current.status === "queued" || current.status === "snoozed"
          ? undefined
          : { ...current, status: "waiting_on_you", waitingReason: "La ejecución falló y requiere revisión", subtitle: "Error en la ejecución", rateLimitedUntil: undefined, updatedAt: nowMs() },
      );
      if (updated) await afterThreadStopped(updated, "thread_failed", { project, headline: "El hilo ha fallado durante su ejecución." });
      return;
    }

    if (event.type === "session.execution.interrupted") {
      const updated = await store.mutateThread(found.id, (current) =>
        current.status !== "working" ? undefined : { ...current, status: "idle", subtitle: "Interrumpido", rateLimitedUntil: undefined, updatedAt: nowMs() },
      );
      if (updated) await afterThreadStopped(updated, "thread_interrupted");
      return;
    }

    if (event.type === "session.execution.succeeded" || event.type === "session.idle") {
      if (verifyInFlight.has(found.id)) return;
      const freshBeforeVerify = await store.getThread(found.id);
      if (!freshBeforeVerify || freshBeforeVerify.status !== "working") return;

      let latestUsage: TokenCostSummary | undefined;
      try { latestUsage = summarizeContextUsage(await ctx.session.context({ sessionID: found.sessionID })); } catch { /* ignore */ }

      const project = await store.getProject(freshBeforeVerify.projectID);
      const verifyCommand = project?.verifyCommand?.trim();
      let verificationPassed = false;

      if (project && verifyCommand && (freshBeforeVerify.touchedFiles?.length ?? 0) > 0) {
        verifyInFlight.add(freshBeforeVerify.id);
        try {
          const timeoutMs = project.verifyTimeoutMs !== undefined && Number.isFinite(project.verifyTimeoutMs) && project.verifyTimeoutMs > 0
            ? project.verifyTimeoutMs
            : DEFAULT_VERIFY_TIMEOUT_MS;
          const result = await runVerifyCommand(verifyCommand, freshBeforeVerify.worktreeDirectory ?? freshBeforeVerify.directory, timeoutMs);
          if (!result.ok) {
            const latestProject = await store.getProject(project.id);
            const attempts = freshBeforeVerify.verifyAttempts ?? 0;
            let recordedAttempts = attempts;
            if (attempts < 2 && !latestProject?.paused) {
              const now = nowMs();
              const retried = await store.mutateThread(freshBeforeVerify.id, (current) =>
                current.status !== "working" ? undefined : {
                  ...current, status: "working", verifyAttempts: attempts + 1,
                  subtitle: `Verificación fallida (${attempts + 1}/2)`, rateLimitedUntil: undefined,
                  ...(latestUsage ? { usage: latestUsage } : {}), updatedAt: now,
                },
              );
              if (!retried) return;
              recordedAttempts = retried.verifyAttempts ?? attempts + 1;
              markTurnStarted(retried.id, now);
              await emitChange(project.id, "thread_verify_failed", retried.id, retried);
              const retryText = `El comando de verificación \`${verifyCommand}\` falló (intento ${attempts + 1}/2). Corrige los errores antes de finalizar:\n\n\`\`\`\n${result.output}\n\`\`\``;
              try { await promptWithSessionRecovery(retried, retryText, latestProject ?? project); return; } catch { /* fall through */ }
            }
            const reason = `verifyCommand "${verifyCommand}" falló tras ${recordedAttempts} reintentos`;
            const exhausted = await store.mutateThread(freshBeforeVerify.id, (current) =>
              current.status !== "working" ? undefined : {
                ...current, status: "waiting_on_you", waitingReason: reason, subtitle: "Verificación fallida",
                rateLimitedUntil: undefined, ...(latestUsage ? { usage: latestUsage } : {}), updatedAt: nowMs(),
              },
            );
            if (exhausted) await afterThreadStopped(exhausted, "thread_verify_exhausted", { project, headline: reason, details: result.output });
            return;
          }
          verificationPassed = true;
        } finally { verifyInFlight.delete(freshBeforeVerify.id); }
      }

      const updated = await store.mutateThread(found.id, (current) => {
        if (current.status !== "working") return undefined;
        const nextStatus: ThreadStatus = current.prUrl ? "ready_for_review" : "idle";
        return {
          ...current, status: nextStatus,
          subtitle: nextStatus === "ready_for_review" ? "PR lista para revisar" : "Turno terminado",
          rateLimitedUntil: undefined,
          ...(verificationPassed ? { verifyAttempts: undefined } : {}),
          ...(latestUsage ? { usage: latestUsage } : {}),
          updatedAt: nowMs(),
        };
      });
      if (updated) {
        await afterThreadStopped(updated, "thread_idle", {
          project, headline: updated.subtitle, details: updated.lastReportedSummary, deduplicate: true,
        });
      }
    }
  };

  void (async () => {
    let backoffMs = MIN_RECONNECT_BACKOFF_MS;
    while (!controller.signal.aborted) {
      try {
        for await (const event of ctx.event.subscribe({ types: TRACKED_EVENT_TYPES, signal: controller.signal })) {
          backoffMs = MIN_RECONNECT_BACKOFF_MS;
          try { await handleEvent(event); } catch { /* Isolate per-event errors. */ }
        }
        if (controller.signal.aborted) break;
      } catch { if (controller.signal.aborted) break; }
      await sleepWithSignal(backoffMs, controller.signal);
      backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
    }
  })();

  const forEachOwnedProject = async (fn: (project: ProjectRecord) => Promise<void>): Promise<void> => {
    if (controller.signal.aborted) return;
    try {
      for (const project of await store.listProjects()) {
        if (controller.signal.aborted) return;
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
          current.status !== "working" ? current : {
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
    if (notificationBatcher !== undefined) await notificationBatcher.dispose();
    for (const dispose of disposables.reverse()) await dispose();
    if (backgroundTasks.size > 0) await Promise.allSettled([...backgroundTasks]);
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
