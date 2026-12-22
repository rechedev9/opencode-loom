import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin";
import {
  buildCoordinatorContextBlock,
  buildWorkerContextBlock,
  COORDINATOR_AGENT_ID,
  COORDINATOR_SYSTEM_PROMPT,
  WORKER_AGENT_ID,
  WORKER_SYSTEM_PROMPT,
} from "./prompts.ts";
import { ProjectsRpc } from "./rpc.ts";
import { ProjectStore } from "./store.ts";
import type {
  ActiveStepInfo,
  ArtifactRecord,
  ModelSelection,
  PendingFormInfo,
  PendingPermissionInfo,
  ProjectRecord,
  ThreadRecord,
  ThreadStatus,
  ThreadTimelineMessage,
  ThreadTodoItem,
  ThreadTodoStatus,
} from "./types.ts";

const execFileAsync = promisify(execFile);
const PROJECT_CONTEXT_KEY = "opencode-projects.state";
const PR_URL_PATTERN = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/;
const MIN_RECONNECT_BACKOFF_MS = 1000;
const MAX_RECONNECT_BACKOFF_MS = 15000;
const NOTIFY_FALLBACK_DEDUP_MS = 30000;
const AUTO_RESOLVE_IDLE_HOURS = 7 * 24;
const AUTO_RESOLVE_INTERVAL_MS = 60 * 60 * 1000;
const TECHNICAL_NOISE_PATTERNS = [/^Instructions updated\b/i, /^Herramientas:\s*/i];

type TrackedEventType =
  | "session.execution.started"
  | "session.execution.succeeded"
  | "session.execution.failed"
  | "session.execution.interrupted"
  | "session.idle"
  | "permission.asked"
  | "permission.replied"
  | "form.created"
  | "form.replied"
  | "form.cancelled";

export interface ProjectsPluginContext {
  readonly location: { readonly directory: string };
  readonly session: Pick<
    Plugin.Context["session"],
    | "create"
    | "get"
    | "remove"
    | "switchAgent"
    | "switchModel"
    | "prompt"
    | "synthetic"
    | "interrupt"
    | "update"
    | "context"
  > & {
    readonly form: Pick<Plugin.Context["session"]["form"], "list" | "get" | "reply">;
    readonly instructions: {
      readonly entry: Pick<Plugin.Context["session"]["instructions"]["entry"], "put">;
    };
  };
  readonly permission: Pick<Plugin.Context["permission"], "list" | "reply">;
  readonly agent: Pick<Plugin.Context["agent"], "transform">;
  readonly tool: Pick<Plugin.Context["tool"], "transform" | "hook">;
  readonly rpc: Pick<Plugin.Context["rpc"], "register">;
  readonly event: {
    readonly subscribe: (options?: {
      readonly types?: ReadonlyArray<TrackedEventType>;
      readonly signal?: AbortSignal;
    }) => AsyncIterable<{ readonly type: string }>;
  };
}

export function normalizeDir(dir: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = dir.trim();
  if (!trimmed) return "";
  const isWin = platform === "win32" || /^[a-zA-Z]:[\\/]/.test(trimmed);
  const pathMod = isWin ? path.win32 : path.posix;
  let normalized = pathMod.normalize(trimmed).replace(/\\/g, "/");
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return isWin ? normalized.toLowerCase() : normalized;
}

export function isSameDir(
  a: string | undefined,
  b: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!a || !b) return false;
  return normalizeDir(a, platform) === normalizeDir(b, platform);
}

export function threadLocation(
  thread: Pick<ThreadRecord, "directory" | "worktreeDirectory">,
): { readonly location: { readonly directory: string } } {
  return { location: { directory: thread.worktreeDirectory ?? thread.directory } };
}

export function projectLocation(
  project: Pick<ProjectRecord, "directory">,
): { readonly location: { readonly directory: string } } {
  return { location: { directory: project.directory } };
}

async function createGitWorktree(
  repoDir: string,
  worktreeName: string,
  branch: string,
): Promise<string> {
  const root = path.join(os.homedir(), ".local", "share", "opencode", "projects-worktrees", path.basename(repoDir));
  await fs.mkdir(root, { recursive: true });
  const targetDir = path.join(root, worktreeName);
  await execFileAsync("git", ["worktree", "add", "-b", branch, targetDir], { cwd: repoDir });
  return targetDir;
}

async function removeGitWorktree(repoDir: string, worktreeDir: string): Promise<void> {
  await execFileAsync("git", ["worktree", "remove", worktreeDir], { cwd: repoDir });
}

async function removeCleanGitWorktree(repoDir: string, worktreeDir: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: worktreeDir });
    if (stdout.trim().length > 0) {
      return false;
    }
    await removeGitWorktree(repoDir, worktreeDir);
    return true;
  } catch {
    return false;
  }
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "thread"
  );
}

function prop(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function readString(value: unknown, key: string): string | undefined {
  const field = prop(value, key);
  return typeof field === "string" ? field : undefined;
}

function readBool(value: unknown, key: string): boolean | undefined {
  const field = prop(value, key);
  return typeof field === "boolean" ? field : undefined;
}

function readNumber(value: unknown, key: string): number | undefined {
  const field = prop(value, key);
  return typeof field === "number" ? field : undefined;
}

function readStringArray(value: unknown, key: string): string[] | undefined {
  const field = prop(value, key);
  if (!Array.isArray(field)) return undefined;
  const items: string[] = [];
  for (const item of field) {
    if (typeof item === "string") {
      items.push(item);
    }
  }
  return items;
}

function shortPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts.slice(-2).join("/") || filePath;
}

function summarizeToolActivity(tool: string, input: unknown): string | undefined {
  const pathArg = readString(input, "path");
  if (tool === "read" && pathArg) {
    return `Leyendo ${shortPath(pathArg)}`;
  }
  if ((tool === "edit" || tool === "write") && pathArg) {
    return `Editando ${shortPath(pathArg)}`;
  }
  const patternArg = readString(input, "pattern");
  if (tool === "grep" && patternArg) {
    return `Buscando "${patternArg.slice(0, 40)}"`;
  }
  const commandArg = readString(input, "command");
  if (tool === "shell" && commandArg) {
    return `Ejecutando ${commandArg.slice(0, 52)}`;
  }
  const queryArg = readString(input, "query");
  if (tool === "websearch" && queryArg) {
    return `Buscando en web: ${queryArg.slice(0, 42)}`;
  }
  return undefined;
}

export function parseModelRef(
  value: string | undefined,
): { providerID: string; id: string; variant?: string } | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return undefined;
  const providerID = trimmed.slice(0, slash);
  const rest = trimmed.slice(slash + 1);
  const hash = rest.indexOf("#");
  if (hash > 0 && hash < rest.length - 1) {
    return {
      providerID,
      id: rest.slice(0, hash),
      variant: rest.slice(hash + 1),
    };
  }
  return { providerID, id: rest };
}

function toModelSelection(value: string): ModelSelection | undefined {
  const parsed = parseModelRef(value);
  if (!parsed) return undefined;
  return parsed.variant
    ? { providerID: parsed.providerID, modelID: parsed.id, variant: parsed.variant }
    : { providerID: parsed.providerID, modelID: parsed.id };
}

function modelSelectionToRef(
  selection: ModelSelection | undefined,
): { providerID: string; id: string; variant?: string } | undefined {
  if (!selection) return undefined;
  return selection.variant
    ? { providerID: selection.providerID, id: selection.modelID, variant: selection.variant }
    : { providerID: selection.providerID, id: selection.modelID };
}

export function formatModelRef(
  ref: { providerID: string; id: string; variant?: string } | undefined,
): string | undefined {
  if (!ref) return undefined;
  return ref.variant ? `${ref.providerID}/${ref.id}#${ref.variant}` : `${ref.providerID}/${ref.id}`;
}

function isTechnicalNoiseMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return TECHNICAL_NOISE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function parseTodoStatus(value: string | undefined, completedFlag?: boolean): ThreadTodoStatus {
  switch (value?.trim().toLowerCase()) {
    case "pending":
    case "todo":
      return "pending";
    case "in_progress":
    case "in-progress":
    case "working":
    case "running":
      return "in_progress";
    case "completed":
    case "done":
      return "completed";
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return completedFlag === true ? "completed" : "pending";
  }
}

function parseTodoList(raw: unknown): ThreadTodoItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: ThreadTodoItem[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index];
    if (typeof entry !== "object" || entry === null) continue;
    const content = (
      readString(entry, "content") ??
      readString(entry, "text") ??
      readString(entry, "title") ??
      readString(entry, "label") ??
      ""
    ).trim();
    if (!content) continue;
    const id = readString(entry, "id")?.trim() || `todo_${index + 1}`;
    const status = parseTodoStatus(readString(entry, "status"), readBool(entry, "completed"));
    items.push({ id, content, status });
  }
  return items;
}

function isTodoToolName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower === "todo" ||
    lower === "todowrite" ||
    lower === "todo_write" ||
    lower === "todo-write" ||
    lower === "todoread" ||
    lower === "todo_read" ||
    lower.endsWith(".todo") ||
    lower.endsWith(".todowrite") ||
    lower.endsWith(".todo_write") ||
    lower.endsWith("/todo") ||
    lower.endsWith("/todowrite")
  );
}

function extractTodosFromToolPart(part: unknown): ThreadTodoItem[] | undefined {
  const name = readString(part, "name");
  if (!name || !isTodoToolName(name)) return undefined;
  const state = prop(part, "state");
  if (typeof state !== "object" || state === null) return undefined;
  const status = readString(state, "status");
  if (status === "streaming") return undefined;

  const input = prop(state, "input");
  const fromInput = parseTodoList(prop(input, "todos") ?? prop(input, "items"));
  if (fromInput !== undefined) return fromInput;

  const metadata = prop(state, "metadata");
  const fromMeta = parseTodoList(prop(metadata, "todos") ?? prop(metadata, "items"));
  if (fromMeta !== undefined) return fromMeta;

  const content = prop(state, "content");
  if (Array.isArray(content)) {
    for (const item of content) {
      if (readString(item, "type") !== "text") continue;
      const text = readString(item, "text")?.trim();
      if (!text || (!text.startsWith("[") && !text.startsWith("{"))) continue;
      try {
        const parsed: unknown = JSON.parse(text);
        const list = Array.isArray(parsed)
          ? parseTodoList(parsed)
          : parseTodoList(prop(parsed, "todos") ?? prop(parsed, "items"));
        if (list !== undefined) return list;
      } catch {
        // Ignore non-JSON tool output text.
      }
    }
  }
  return undefined;
}

export interface ExtractedTimelineResult {
  readonly messages: ThreadTimelineMessage[];
  readonly todos: ThreadTodoItem[];
  readonly latestModel?: string;
}

export function extractTimelineAndTodos(
  contextMessages: Awaited<ReturnType<Plugin.Context["session"]["context"]>>,
): ExtractedTimelineResult {
  const messages: ThreadTimelineMessage[] = [];
  let todos: ThreadTodoItem[] = [];
  let latestModel: string | undefined;

  for (const msg of contextMessages) {
    switch (msg.type) {
      case "user": {
        const text = msg.text.trim();
        if (text && !isTechnicalNoiseMessage(text)) {
          messages.push({
            id: msg.id,
            role: "user",
            text,
            createdAt: msg.time.created,
          });
        }
        break;
      }
      case "assistant": {
        latestModel = formatModelRef(msg.model) ?? latestModel;
        const textParts: string[] = [];
        for (const part of msg.content) {
          if (part.type === "text" && part.text.trim()) {
            textParts.push(part.text.trim());
          } else if (part.type === "tool") {
            const extractedTodos = extractTodosFromToolPart(part);
            if (extractedTodos !== undefined) {
              todos = extractedTodos;
            }
          }
        }
        const text = textParts.join("\n\n").trim();
        if (text && !isTechnicalNoiseMessage(text)) {
          messages.push({
            id: msg.id,
            role: "assistant",
            text,
            createdAt: msg.time.created,
          });
        }
        break;
      }
      case "model-switched": {
        latestModel = formatModelRef(msg.model) ?? latestModel;
        break;
      }
      default:
        break;
    }
  }

  return { messages, todos, latestModel };
}

export function buildActiveStep(
  thread: Pick<ThreadRecord, "status" | "subtitle" | "updatedAt">,
  startedAt?: number,
): ActiveStepInfo | null {
  if (thread.status !== "working") return null;
  return {
    label: thread.subtitle.trim() || "Trabajando...",
    startedAt: startedAt ?? thread.updatedAt,
  };
}

function parseThreadStatus(value: unknown): ThreadStatus | undefined {
  switch (value) {
    case "waiting_on_you":
    case "ready_for_review":
    case "working":
    case "landing":
    case "idle":
    case "resolved":
      return value;
    default:
      return undefined;
  }
}

function parsePermissionDecision(value: string | undefined): "once" | "always" | "reject" | undefined {
  switch (value) {
    case "once":
    case "always":
    case "reject":
      return value;
    default:
      return undefined;
  }
}

function parseFormAnswer(
  value: unknown,
): Record<string, string | number | boolean | readonly string[]> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const result: Record<string, string | number | boolean | readonly string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
      result[key] = entry;
    } else if (Array.isArray(entry) && entry.every((item): item is string => typeof item === "string")) {
      result[key] = entry;
    } else {
      return undefined;
    }
  }
  return result;
}

function extractTextFromToolResult(result: unknown): string {
  const parts: string[] = [];
  const content = prop(result, "content");
  if (typeof content === "string") {
    parts.push(content);
  } else if (Array.isArray(content)) {
    for (const item of content) {
      if (readString(item, "type") === "text") {
        const text = readString(item, "text");
        if (text) parts.push(text);
      }
    }
  }
  const output = prop(result, "output");
  if (typeof output === "string") {
    parts.push(output);
  } else if (typeof output === "object" && output !== null) {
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
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function extractSessionID(event: unknown): string | undefined {
  return readString(event, "sessionID") ?? readString(prop(event, "data"), "sessionID");
}

export async function setupProjectsPlugin(
  ctx: ProjectsPluginContext,
  store: ProjectStore = new ProjectStore(),
): Promise<() => Promise<void>> {
    const disposables: Array<() => Promise<void> | void> = [];
    const notifiedInCurrentTurn = new Set<string>();
    const turnStartedAtByThread = new Map<string, number>();
    const stepStartedAtByThread = new Map<string, number>();

    const markTurnStarted = (threadID: string, timestamp: number = Date.now()): void => {
      notifiedInCurrentTurn.delete(threadID);
      turnStartedAtByThread.set(threadID, timestamp);
      stepStartedAtByThread.set(threadID, timestamp);
    };

    const wasNotifiedInCurrentTurn = (thread: ThreadRecord): boolean => {
      if (notifiedInCurrentTurn.has(thread.id)) return true;
      if (thread.lastNotifiedAt === undefined) return false;
      const turnStartedAt = turnStartedAtByThread.get(thread.id);
      if (turnStartedAt !== undefined) {
        return thread.lastNotifiedAt >= turnStartedAt;
      }
      return Date.now() - thread.lastNotifiedAt < NOTIFY_FALLBACK_DEDUP_MS;
    };

    const syncCoordinatorContext = async (projectID: string): Promise<void> => {
      const snapshot = await store.getSnapshot(projectID);
      if (!snapshot) return;
      const value = buildCoordinatorContextBlock(snapshot.project, snapshot.threads);
      try {
        await ctx.session.instructions.entry.put({
          sessionID: snapshot.project.coordinatorSessionID,
          key: PROJECT_CONTEXT_KEY,
          value,
        });
      } catch {
        // Coordinator session may not be reachable yet or may have been deleted externally.
      }
    };

    const syncWorkerContext = async (project: ProjectRecord, thread: ThreadRecord): Promise<void> => {
      const value = buildWorkerContextBlock(project, thread);
      try {
        await ctx.session.instructions.entry.put({
          sessionID: thread.sessionID,
          key: PROJECT_CONTEXT_KEY,
          value,
        });
      } catch {
        // Worker session may have been removed.
      }
    };

    const notifyCoordinator = async (
      project: ProjectRecord,
      thread: ThreadRecord,
      headline: string,
      details?: string,
      options?: { deduplicate?: boolean },
    ): Promise<boolean> => {
      if (project.paused) return false;
      if (options?.deduplicate && wasNotifiedInCurrentTurn(thread)) {
        return false;
      }

      const lines = [
        `↩ Thread update: "${thread.title}" (${thread.id})`,
        `Status: ${thread.status}`,
        headline,
      ];
      if (thread.branch) lines.push(`Branch: ${thread.branch}`);
      if (thread.prUrl) lines.push(`PR: ${thread.prUrl}`);
      if (details) lines.push("", details);

      try {
        await ctx.session.synthetic({
          sessionID: project.coordinatorSessionID,
          description: `↩ ${thread.title}`,
          text: lines.join("\n"),
          metadata: {
            source: "opencode-projects",
            kind: "thread_report",
            projectID: project.id,
            threadID: thread.id,
            threadSessionID: thread.sessionID,
            status: thread.status,
          },
          delivery: "queue",
          resume: true,
        });
        const notifiedAt = Date.now();
        notifiedInCurrentTurn.add(thread.id);
        await store.mutateThread(thread.id, (current) => ({
          ...current,
          lastNotifiedAt: notifiedAt,
        }));
        return true;
      } catch {
        // Ignore if coordinator session is unavailable.
        return false;
      }
    };

    const emitChange = async (projectID: string, reason: string, threadID?: string): Promise<void> => {
      await rpcReg.events.emit("updated", threadID ? { projectID, threadID, reason } : { projectID, reason });
    };

    const createProject = async (input: {
      name: string;
      goal?: string;
      directory?: string;
      instructions?: string;
      pinned?: boolean;
    }) => {
      const directory = input.directory?.trim() || ctx.location.directory;
      const coordinator = await ctx.session.create({
        title: input.name.trim(),
        agent: COORDINATOR_AGENT_ID,
        ...projectLocation({ directory }),
        metadata: {
          source: "opencode-projects",
          role: "coordinator",
        },
      });

      const now = Date.now();
      const project: ProjectRecord = {
        id: makeId("proj"),
        name: input.name.trim(),
        goal: input.goal?.trim() ?? "",
        directory,
        coordinatorSessionID: coordinator.id,
        instructions: input.instructions?.trim() ?? "",
        pinned: input.pinned ?? true,
        paused: false,
        contextItems: [
          {
            id: makeId("ctx"),
            kind: "repo",
            label: shortPath(directory),
            target: directory,
            addedAt: now,
          },
        ],
        memory: [],
        artifacts: [],
        createdAt: now,
        updatedAt: now,
      };

      await store.saveProject(project);
      await syncCoordinatorContext(project.id);
      await emitChange(project.id, "project_created");
      const threads: ThreadRecord[] = [];
      return { project, threads };
    };

    const spawnThread = async (input: {
      projectID: string;
      title: string;
      prompt: string;
      isolate?: boolean;
      branch?: string;
      model?: string;
    }): Promise<ThreadRecord | undefined> => {
      const project = await store.getProject(input.projectID);
      if (!project) return undefined;

      let worktreeDirectory: string | undefined;
      let branch = input.branch?.trim() || undefined;

      if (input.isolate) {
        const worktreeName = `${slugify(input.title)}-${crypto.randomBytes(2).toString("hex")}`;
        const requestedBranch = branch ?? `thread/${worktreeName}`;
        try {
          worktreeDirectory = await createGitWorktree(project.directory, worktreeName, requestedBranch);
          branch = requestedBranch;
        } catch {
          branch = undefined;
          // Fall back to project directory if repository does not support worktrees.
        }
      }

      const parsedModel = parseModelRef(input.model) ?? modelSelectionToRef(project.threadModel);
      const modelLabel = formatModelRef(parsedModel);
      const workerSession = await ctx.session.create({
        title: input.title.trim(),
        agent: WORKER_AGENT_ID,
        model: parsedModel,
        ...threadLocation({ directory: project.directory, worktreeDirectory }),
        metadata: {
          source: "opencode-projects",
          role: "worker",
          projectID: project.id,
        },
      });

      const now = Date.now();
      const thread: ThreadRecord = {
        id: makeId("thr"),
        projectID: project.id,
        sessionID: workerSession.id,
        title: input.title.trim(),
        goal: input.prompt.trim(),
        status: "working",
        subtitle: "Iniciando tarea",
        directory: project.directory,
        worktreeDirectory,
        branch,
        model: modelLabel,
        createdAt: now,
        updatedAt: now,
      };

      await store.saveThread(thread);
      markTurnStarted(thread.id, now);
      await store.mutateProject(project.id, (current) => ({
        ...current,
        updatedAt: now,
      }));
      await syncWorkerContext(project, thread);
      await syncCoordinatorContext(project.id);

      await ctx.session.prompt({
        sessionID: workerSession.id,
        text: input.prompt.trim(),
      });

      await emitChange(project.id, "thread_spawned", thread.id);
      return thread;
    };

    const recreateWorkerSession = async (
      thread: ThreadRecord,
      project: ProjectRecord | undefined,
    ): Promise<ThreadRecord> => {
      const parsedModel = parseModelRef(thread.model) ?? modelSelectionToRef(project?.threadModel);
      const modelLabel = formatModelRef(parsedModel) ?? thread.model;
      let usedWorktree = thread.worktreeDirectory;
      let workerSession;
      try {
        workerSession = await ctx.session.create({
          title: thread.title,
          agent: WORKER_AGENT_ID,
          model: parsedModel,
          ...threadLocation(thread),
          metadata: {
            source: "opencode-projects",
            role: "worker",
            projectID: thread.projectID,
            recoveredFromSessionID: thread.sessionID,
          },
        });
      } catch (error) {
        if (!thread.worktreeDirectory) {
          throw error;
        }
        usedWorktree = undefined;
        workerSession = await ctx.session.create({
          title: thread.title,
          agent: WORKER_AGENT_ID,
          model: parsedModel,
          location: { directory: thread.directory },
          metadata: {
            source: "opencode-projects",
            role: "worker",
            projectID: thread.projectID,
            recoveredFromSessionID: thread.sessionID,
          },
        });
      }

      const recoveredAt = Date.now();
      const updated = await store.mutateThread(thread.id, (current) => ({
        ...current,
        sessionID: workerSession.id,
        worktreeDirectory: usedWorktree,
        model: modelLabel,
        updatedAt: recoveredAt,
      }));
      const recovered: ThreadRecord = updated ?? {
        ...thread,
        sessionID: workerSession.id,
        worktreeDirectory: usedWorktree,
        model: modelLabel,
        updatedAt: recoveredAt,
      };

      const contextSections: string[] = [];
      if (project) {
        contextSections.push(buildWorkerContextBlock(project, recovered));
      }
      if (recovered.goal.trim()) {
        contextSections.push(`## Original Thread Goal\n${recovered.goal.trim()}`);
      }
      if (recovered.lastReportedSummary?.trim()) {
        contextSections.push(
          `## Last Reported Summary (from previous session)\n${recovered.lastReportedSummary.trim()}`,
        );
      }
      if (contextSections.length > 0) {
        try {
          await ctx.session.instructions.entry.put({
            sessionID: recovered.sessionID,
            key: PROJECT_CONTEXT_KEY,
            value: contextSections.join("\n\n"),
          });
        } catch {
          // Ignore if instructions entry injection fails.
        }
      }

      return recovered;
    };

    const deliverMessageToThread = async (
      threadID: string,
      message: string,
      workingSubtitle: string,
    ): Promise<ThreadRecord | undefined> => {
      const now = Date.now();
      const updated = await store.mutateThread(threadID, (current) => ({
        ...current,
        status: "working",
        subtitle: workingSubtitle,
        waitingReason: undefined,
        updatedAt: now,
      }));
      if (!updated) return undefined;
      markTurnStarted(updated.id, now);

      let activeThread = updated;
      try {
        await ctx.session.prompt({
          sessionID: activeThread.sessionID,
          text: message,
        });
      } catch {
        const project = await store.getProject(activeThread.projectID);
        activeThread = await recreateWorkerSession(activeThread, project);
        await ctx.session.prompt({
          sessionID: activeThread.sessionID,
          text: message,
        });
      }

      await syncCoordinatorContext(activeThread.projectID);
      await emitChange(activeThread.projectID, "thread_messaged", activeThread.id);
      return activeThread;
    };

    const cleanupThreads = async (input: {
      projectID: string;
      statuses?: readonly string[];
      mode?: "resolve" | "delete";
      olderThanHours?: number;
      removeSessions?: boolean;
      resolvedSubtitle?: string;
    }): Promise<{ affected: number; threadIDs: string[] } | undefined> => {
      const project = await store.getProject(input.projectID);
      if (!project) return undefined;

      const mode = input.mode === "delete" ? "delete" : "resolve";
      const parsedStatuses: ThreadStatus[] = [];
      if (input.statuses && input.statuses.length > 0) {
        for (const rawStatus of input.statuses) {
          const parsed = parseThreadStatus(rawStatus);
          if (parsed) parsedStatuses.push(parsed);
        }
      } else {
        parsedStatuses.push("idle");
      }
      if (parsedStatuses.length === 0) {
        return { affected: 0, threadIDs: [] };
      }

      const statusSet = new Set<ThreadStatus>(parsedStatuses);
      const cutoff =
        input.olderThanHours !== undefined &&
        Number.isFinite(input.olderThanHours) &&
        input.olderThanHours > 0
          ? Date.now() - input.olderThanHours * 60 * 60 * 1000
          : undefined;

      const threads = await store.listThreads(project.id);
      const matching = threads.filter(
        (thread) =>
          statusSet.has(thread.status) && (cutoff === undefined || thread.updatedAt <= cutoff),
      );
      if (matching.length === 0) {
        return { affected: 0, threadIDs: [] };
      }

      if (mode === "delete") {
        const deletedIDs: string[] = [];
        for (const thread of matching) {
          if (thread.worktreeDirectory) {
            await removeCleanGitWorktree(thread.directory, thread.worktreeDirectory);
          }
          if (input.removeSessions === true) {
            try {
              await ctx.session.remove({ sessionID: thread.sessionID });
            } catch {
              // Session may already have been deleted externally.
            }
          }
          notifiedInCurrentTurn.delete(thread.id);
          turnStartedAtByThread.delete(thread.id);
          stepStartedAtByThread.delete(thread.id);
          deletedIDs.push(thread.id);
        }
        const affected = await store.deleteThreads(deletedIDs);
        await syncCoordinatorContext(project.id);
        await emitChange(project.id, "threads_deleted");
        return { affected, threadIDs: deletedIDs };
      }

      const resolvedIDs: string[] = [];
      const subtitle = input.resolvedSubtitle ?? "Resuelto (limpieza)";
      for (const thread of matching) {
        let removedWorktree = false;
        if (thread.worktreeDirectory) {
          removedWorktree = await removeCleanGitWorktree(thread.directory, thread.worktreeDirectory);
        }
        const updated = await store.mutateThread(thread.id, (current) => {
          if (!statusSet.has(current.status) || (cutoff !== undefined && current.updatedAt > cutoff)) {
            return undefined;
          }
          return {
            ...current,
            status: "resolved",
            subtitle,
            waitingReason: undefined,
            worktreeDirectory: removedWorktree ? undefined : current.worktreeDirectory,
            updatedAt: Date.now(),
          };
        });
        if (updated) {
          resolvedIDs.push(updated.id);
        }
      }
      if (resolvedIDs.length > 0) {
        await syncCoordinatorContext(project.id);
        await emitChange(project.id, "threads_cleaned");
      }
      return { affected: resolvedIDs.length, threadIDs: resolvedIDs };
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

    const toolReg = await ctx.tool.transform((editor) => {
      editor.add({
        name: "project_spawn_thread",
        description:
          "Start a parallel worker thread in the current project. Use isolate=true when the thread will edit git files.",
        input: {
          type: "object",
          properties: {
            title: { type: "string", description: "Short human-readable thread title" },
            prompt: { type: "string", description: "Complete task brief for the worker thread" },
            isolate: {
              type: "boolean",
              description: "Create an isolated git worktree and branch for this thread",
            },
            branch: { type: "string", description: "Optional git branch name when isolate=true" },
            model: {
              type: "string",
              description: "Optional model reference as providerID/modelID or providerID/modelID#variant",
            },
          },
          required: ["title", "prompt"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const title = readString(rawInput, "title");
          const prompt = readString(rawInput, "prompt");
          if (!title || !prompt) {
            return { content: "title and prompt are required." };
          }
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) {
            return {
              content: "Current session does not belong to a coordinated project. Create a project first.",
            };
          }
          const thread = await spawnThread({
            projectID: project.id,
            title,
            prompt,
            isolate: readBool(rawInput, "isolate"),
            branch: readString(rawInput, "branch"),
            model: readString(rawInput, "model"),
          });
          if (!thread) {
            return { content: "Failed to spawn thread." };
          }
          return {
            content: JSON.stringify(
              {
                threadID: thread.id,
                sessionID: thread.sessionID,
                title: thread.title,
                branch: thread.branch ?? null,
                model: thread.model ?? null,
                directory: thread.worktreeDirectory ?? thread.directory,
                status: thread.status,
              },
              null,
              2,
            ),
          };
        },
      });

      editor.add({
        name: "project_send_to_thread",
        description: "Send a follow-up instruction or context update to an existing project thread.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string" },
            message: { type: "string" },
          },
          required: ["threadID", "message"],
          additionalProperties: false,
        },
        execute: async (rawInput) => {
          const threadID = readString(rawInput, "threadID");
          const message = readString(rawInput, "message");
          if (!threadID || !message) return { content: "threadID and message are required." };
          const updated = await deliverMessageToThread(threadID, message, "Procesando seguimiento");
          if (!updated) return { content: `Thread ${threadID} not found.` };
          return { content: `Sent message to thread ${updated.title} (${updated.id}).` };
        },
      });

      editor.add({
        name: "project_read_thread",
        description: "Read the latest status and recent messages of a worker thread.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string" },
            limit: { type: "number" },
          },
          required: ["threadID"],
          additionalProperties: false,
        },
        execute: async (rawInput) => {
          const threadID = readString(rawInput, "threadID");
          if (!threadID) return { content: "threadID is required." };
          const thread = await store.getThread(threadID);
          if (!thread) return { content: `Thread ${threadID} not found.` };
          let sessionMissing = false;
          let messages: Awaited<ReturnType<Plugin.Context["session"]["context"]>> = [];
          try {
            messages = await ctx.session.context({ sessionID: thread.sessionID });
          } catch {
            sessionMissing = true;
          }
          const limit = readNumber(rawInput, "limit") ?? 6;
          const max = Math.max(1, Math.min(20, limit));
          const recent = messages.slice(-max);
          return {
            content: JSON.stringify(
              {
                thread,
                sessionMissing,
                recentMessageCount: recent.length,
                recent,
              },
              null,
              2,
            ),
          };
        },
      });

      editor.add({
        name: "project_report_status",
        description:
          "Update the current thread's live 1-line subtitle, PR link, and status, and optionally notify the Project Coordinator.",
        input: {
          type: "object",
          properties: {
            subtitle: { type: "string", description: "Short 1-line description of current progress" },
            status: {
              type: "string",
              enum: ["working", "waiting_on_you", "ready_for_review", "landing", "idle", "resolved"],
            },
            summary: { type: "string", description: "Concise report to send back to the coordinator" },
            waitingReason: { type: "string", description: "What input or decision is needed from the user" },
            prUrl: { type: "string" },
            notifyCoordinator: { type: "boolean" },
          },
          required: ["subtitle"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const subtitle = readString(rawInput, "subtitle");
          if (!subtitle) return { content: "subtitle is required." };
          const found = await store.findThreadBySession(context.sessionID);
          if (!found) return { content: "Current session is not a tracked project thread." };

          const requestedStatus = parseThreadStatus(readString(rawInput, "status"));
          const prUrl = readString(rawInput, "prUrl");
          const summary = readString(rawInput, "summary");
          const waitingReason = readString(rawInput, "waitingReason");
          const notifyFlag = readBool(rawInput, "notifyCoordinator");
          const prMatch = prUrl?.match(PR_URL_PATTERN);

          const updated = await store.mutateThread(found.id, (current) => {
            const nextStatus = requestedStatus ?? current.status;
            return {
              ...current,
              status: nextStatus,
              subtitle: subtitle.trim().slice(0, 120),
              waitingReason:
                waitingReason?.trim() || (nextStatus === "waiting_on_you" ? current.waitingReason : undefined),
              prUrl: prUrl?.trim() || current.prUrl,
              prNumber: prMatch ? Number(prMatch[1]) : current.prNumber,
              lastReportedSummary: summary?.trim() || current.lastReportedSummary,
              updatedAt: Date.now(),
            };
          });
          if (!updated) return { content: "Current session is not a tracked project thread." };

          if (updated.status === "working") {
            stepStartedAtByThread.set(updated.id, updated.updatedAt);
          }

          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_status_reported", updated.id);

          const shouldNotify =
            notifyFlag === true ||
            updated.status === "waiting_on_you" ||
            updated.status === "ready_for_review" ||
            updated.status === "idle" ||
            updated.status === "resolved";

          if (shouldNotify) {
            const project = await store.getProject(updated.projectID);
            if (project) {
              await notifyCoordinator(
                project,
                updated,
                updated.waitingReason ?? updated.subtitle,
                summary,
              );
            }
          }

          return { content: `Updated thread "${updated.title}" -> ${updated.status}: ${updated.subtitle}` };
        },
      });

      editor.add({
        name: "project_resolve_thread",
        description: "Mark a thread resolved and optionally remove its isolated git worktree.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string" },
            cleanupWorktree: { type: "boolean" },
          },
          required: ["threadID"],
          additionalProperties: false,
        },
        execute: async (rawInput) => {
          const threadID = readString(rawInput, "threadID");
          if (!threadID) return { content: "threadID is required." };
          const thread = await store.getThread(threadID);
          if (!thread) return { content: `Thread ${threadID} not found.` };

          let removedWorktree = false;
          if (readBool(rawInput, "cleanupWorktree") && thread.worktreeDirectory) {
            removedWorktree = await removeCleanGitWorktree(thread.directory, thread.worktreeDirectory);
          }

          const updated = await store.mutateThread(threadID, (current) => ({
            ...current,
            status: "resolved",
            subtitle: "Resuelto",
            waitingReason: undefined,
            worktreeDirectory: removedWorktree ? undefined : current.worktreeDirectory,
            updatedAt: Date.now(),
          }));
          if (!updated) return { content: `Thread ${threadID} not found.` };
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_resolved", updated.id);
          return { content: `Resolved thread ${updated.title} (${updated.id}).` };
        },
      });

      editor.add({
        name: "project_cleanup_threads",
        description:
          "Resolve or delete inactive/resolved threads in the current project, cleaning up clean git worktrees.",
        input: {
          type: "object",
          properties: {
            statuses: {
              type: "array",
              items: {
                type: "string",
                enum: ["waiting_on_you", "ready_for_review", "working", "landing", "idle", "resolved"],
              },
              description: "Thread statuses to match (defaults to [\"idle\"])",
            },
            mode: {
              type: "string",
              enum: ["resolve", "delete"],
              description: "Mark matching threads resolved (default) or delete them from the project store",
            },
            olderThanHours: {
              type: "number",
              description: "Only match threads untouched for at least this many hours",
            },
            removeSessions: {
              type: "boolean",
              description: "When mode=delete, also remove underlying OpenCode sessions",
            },
          },
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) return { content: "Current session does not belong to a project." };
          const rawMode = readString(rawInput, "mode");
          const result = await cleanupThreads({
            projectID: project.id,
            statuses: readStringArray(rawInput, "statuses"),
            mode: rawMode === "delete" ? "delete" : "resolve",
            olderThanHours: readNumber(rawInput, "olderThanHours"),
            removeSessions: readBool(rawInput, "removeSessions"),
          });
          if (!result) return { content: "Project not found." };
          return { content: JSON.stringify(result, null, 2) };
        },
      });

      editor.add({
        name: "project_memory_write",
        description: "Save or update a shared memory entry visible to the Coordinator and all project threads.",
        input: {
          type: "object",
          properties: {
            key: { type: "string", description: "Short topic key, e.g. release-cadence or thread-limit" },
            content: { type: "string", description: "Concise fact, decision, or preference to remember" },
          },
          required: ["key", "content"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const key = readString(rawInput, "key");
          const content = readString(rawInput, "content");
          if (!key || !content) return { content: "key and content are required." };
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) return { content: "Current session does not belong to a project." };
          await store.upsertMemory(project.id, {
            key: key.trim(),
            content: content.trim(),
            updatedAt: Date.now(),
            updatedBySessionID: context.sessionID,
          });
          await syncCoordinatorContext(project.id);
          await emitChange(project.id, "memory_updated");
          return { content: `Saved project memory "${key.trim()}".` };
        },
      });

      editor.add({
        name: "project_save_artifact",
        description: "Register a file or deliverable produced by a thread in the project's Artifacts and Context tab.",
        input: {
          type: "object",
          properties: {
            title: { type: "string" },
            path: { type: "string" },
            summary: { type: "string" },
          },
          required: ["title", "path", "summary"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const title = readString(rawInput, "title");
          const artifactPath = readString(rawInput, "path");
          const summary = readString(rawInput, "summary");
          if (!title || !artifactPath || !summary) {
            return { content: "title, path, and summary are required." };
          }
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) return { content: "Current session does not belong to a project." };
          const now = Date.now();
          const artifact: ArtifactRecord = {
            id: makeId("art"),
            title: title.trim(),
            path: artifactPath.trim(),
            summary: summary.trim(),
            threadSessionID: context.sessionID,
            createdAt: now,
            updatedAt: now,
          };
          await store.addArtifact(project.id, artifact);
          await emitChange(project.id, "artifact_added");
          return { content: `Saved artifact "${artifact.title}" (${artifact.path}).` };
        },
      });
    });
    disposables.push(() => toolReg.dispose());

    const toolBeforeReg = await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool.startsWith("project_")) return;
      const found = await store.findThreadBySession(event.sessionID);
      if (!found) return;
      if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
      const subtitle = summarizeToolActivity(event.tool, event.input);
      if (!subtitle) return;
      const updated = await store.mutateThread(found.id, (current) => {
        if (subtitle === current.subtitle) return undefined;
        return {
          ...current,
          status: current.status === "waiting_on_you" ? "waiting_on_you" : "working",
          subtitle,
          updatedAt: Date.now(),
        };
      });
      if (!updated) return;
      stepStartedAtByThread.set(updated.id, updated.updatedAt);
      await emitChange(updated.projectID, "thread_activity", updated.id);
    });
    disposables.push(() => toolBeforeReg.dispose());

    const toolAfterReg = await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return;
      if (event.tool !== "shell" && event.tool !== "bash") return;
      const text = extractTextFromToolResult(event.result);
      const match = text.match(PR_URL_PATTERN);
      if (!match) return;
      const prUrl = match[0];
      const prNumber = Number(match[1]);
      if (!Number.isFinite(prNumber)) return;

      const found = await store.findThreadBySession(event.sessionID);
      if (!found) return;
      if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
      const updated = await store.mutateThread(found.id, (current) => {
        if (current.prUrl === prUrl && current.prNumber === prNumber) {
          return undefined;
        }
        return {
          ...current,
          prUrl,
          prNumber,
          updatedAt: Date.now(),
        };
      });
      if (!updated) return;
      await syncCoordinatorContext(updated.projectID);
      await emitChange(updated.projectID, "thread_pr_detected", updated.id);
    });
    disposables.push(() => toolAfterReg.dispose());

    const rpcReg = await ctx.rpc.register(ProjectsRpc, {
      listProjects: async () => {
        const projects = await store.listSummaries();
        return { projects: projects.map((item) => ({ ...item })) };
      },
      getProject: async (rawInput) => {
        let projectID = readString(rawInput, "projectID");
        const sessionID = readString(rawInput, "sessionID");
        if (!projectID && sessionID) {
          const project = await store.findProjectBySession(sessionID);
          projectID = project?.id;
        }
        if (!projectID) return { snapshot: null };
        const snapshot = await store.getSnapshot(projectID);
        return { snapshot: snapshot ? { ...snapshot } : null };
      },
      createProject: async (rawInput, context) => {
        const name = readString(rawInput, "name");
        if (!name?.trim()) {
          return context.error("invalid_input", "Project name is required", { reason: "empty_name" });
        }
        const snapshot = await createProject({
          name,
          goal: readString(rawInput, "goal"),
          directory: readString(rawInput, "directory"),
          instructions: readString(rawInput, "instructions"),
          pinned: readBool(rawInput, "pinned"),
        });
        return { snapshot: { ...snapshot } };
      },
      updateProject: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const name = readString(rawInput, "name");
        const goal = readString(rawInput, "goal");
        const instructions = readString(rawInput, "instructions");
        const pinned = readBool(rawInput, "pinned");
        const paused = readBool(rawInput, "paused");
        const coordinatorModelInput = readString(rawInput, "coordinatorModel");
        const threadModelInput = readString(rawInput, "threadModel");

        const updated = await store.mutateProject(projectID, (project) => {
          const nextCoordinatorModel =
            coordinatorModelInput === undefined
              ? project.coordinatorModel
              : coordinatorModelInput.trim() === ""
                ? undefined
                : (toModelSelection(coordinatorModelInput) ?? project.coordinatorModel);
          const nextThreadModel =
            threadModelInput === undefined
              ? project.threadModel
              : threadModelInput.trim() === ""
                ? undefined
                : (toModelSelection(threadModelInput) ?? project.threadModel);
          return {
            ...project,
            name: name !== undefined ? name.trim() || project.name : project.name,
            goal: goal !== undefined ? goal.trim() : project.goal,
            instructions: instructions !== undefined ? instructions.trim() : project.instructions,
            pinned: pinned ?? project.pinned,
            paused: paused ?? project.paused,
            coordinatorModel: nextCoordinatorModel,
            threadModel: nextThreadModel,
            updatedAt: Date.now(),
          };
        });
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }

        if (coordinatorModelInput !== undefined && coordinatorModelInput.trim() !== "") {
          const parsedCoordModel = parseModelRef(coordinatorModelInput);
          if (parsedCoordModel) {
            try {
              await ctx.session.switchModel({
                sessionID: updated.coordinatorSessionID,
                model: parsedCoordModel,
              });
            } catch {
              // Ignore if coordinator session is unavailable.
            }
          }
        }

        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "project_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      deleteProject: async (rawInput) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const existing = await store.getProject(projectID);
        if (!existing) return { deleted: false };
        await store.deleteProject(projectID);
        await emitChange(projectID, "project_deleted");
        return { deleted: true };
      },
      spawnThread: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const title = readString(rawInput, "title") ?? "";
        const prompt = readString(rawInput, "prompt") ?? "";
        const thread = await spawnThread({
          projectID,
          title,
          prompt,
          isolate: readBool(rawInput, "isolate"),
          branch: readString(rawInput, "branch"),
          model: readString(rawInput, "model"),
        });
        if (!thread) {
          return context.error("not_found", "Project not found", { projectID });
        }
        return { thread: { ...thread } };
      },
      sendToThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const message = readString(rawInput, "message") ?? "";
        const updated = await deliverMessageToThread(threadID, message, "Recibiendo mensaje");
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        return { thread: { ...updated } };
      },
      stopThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        let interrupted = false;
        try {
          const res = await ctx.session.interrupt({ sessionID: thread.sessionID, resume: false });
          interrupted = res.interrupted;
        } catch {
          // Session may no longer exist; still mark thread idle cleanly.
        }
        const updated = await store.mutateThread(threadID, (current) => ({
          ...current,
          status: "idle",
          subtitle: "Detenido",
          updatedAt: Date.now(),
        }));
        if (updated) {
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_stopped", updated.id);
        }
        return { interrupted };
      },
      setThreadStatus: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const requestedStatus = parseThreadStatus(readString(rawInput, "status"));
        const subtitle = readString(rawInput, "subtitle");
        const updated = await store.mutateThread(threadID, (current) => {
          const status = requestedStatus ?? current.status;
          return {
            ...current,
            status,
            subtitle: subtitle?.trim() || current.subtitle,
            waitingReason: status === "waiting_on_you" ? current.waitingReason : undefined,
            updatedAt: Date.now(),
          };
        });
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        if (updated.status === "working") {
          stepStartedAtByThread.set(updated.id, updated.updatedAt);
        }
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_status_changed", updated.id);
        return { thread: { ...updated } };
      },
      setThreadModel: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const rawModel = readString(rawInput, "model") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        const trimmed = rawModel.trim();
        if (!trimmed) {
          const cleared = await store.mutateThread(thread.id, (current) => ({
            ...current,
            model: undefined,
            updatedAt: Date.now(),
          }));
          if (!cleared) {
            return context.error("not_found", "Thread not found", { threadID });
          }
          await syncCoordinatorContext(cleared.projectID);
          await emitChange(cleared.projectID, "thread_model_changed", cleared.id);
          return { thread: { ...cleared }, model: null };
        }

        const parsed = parseModelRef(trimmed);
        if (!parsed) {
          return context.error(
            "invalid_input",
            "Invalid model reference; expected providerID/modelID or providerID/modelID#variant",
            { reason: "invalid_model_ref" },
          );
        }

        const canonicalModel = formatModelRef(parsed) ?? trimmed;
        try {
          await ctx.session.switchModel({
            sessionID: thread.sessionID,
            model: parsed,
          });
        } catch {
          // Session may not exist yet or may have been deleted; persist selection on the thread anyway.
        }

        const updated = await store.mutateThread(thread.id, (current) => ({
          ...current,
          model: canonicalModel,
          updatedAt: Date.now(),
        }));
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_model_changed", updated.id);
        return { thread: { ...updated }, model: canonicalModel };
      },
      writeMemory: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const key = readString(rawInput, "key") ?? "";
        const content = readString(rawInput, "content") ?? "";
        const updated = await store.upsertMemory(projectID, {
          key: key.trim(),
          content: content.trim(),
          updatedAt: Date.now(),
        });
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "memory_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      deleteMemory: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const key = readString(rawInput, "key") ?? "";
        const updated = await store.removeMemory(projectID, key);
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "memory_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      getThreadTimeline: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        const rawLimit = readNumber(rawInput, "limit") ?? 20;
        const limit = Math.max(1, Math.min(100, Math.floor(rawLimit)));

        let sessionInfo: Awaited<ReturnType<Plugin.Context["session"]["get"]>> | undefined;
        let sessionMissing = false;
        try {
          sessionInfo = await ctx.session.get({ sessionID: thread.sessionID });
        } catch {
          sessionMissing = true;
        }

        if (sessionMissing) {
          return {
            thread: { ...thread },
            messages: [],
            todos: [],
            activeStep: null,
            pendingPermissions: [],
            pendingForms: [],
            model: thread.model ?? null,
            sessionMissing: true,
          };
        }

        const [contextMessages, permissionList, formList] = await Promise.all([
          ctx.session.context({ sessionID: thread.sessionID }).catch(() => []),
          ctx.permission.list({ sessionID: thread.sessionID }).catch(() => []),
          ctx.session.form.list({ sessionID: thread.sessionID }).catch(() => []),
        ]);

        const extracted = extractTimelineAndTodos(contextMessages);

        const pendingPermissions: PendingPermissionInfo[] = permissionList.map((req) => ({
          requestID: req.id,
          action: req.action,
          resources: [...req.resources],
          ...(req.message !== undefined ? { message: req.message } : {}),
        }));

        const pendingForms: PendingFormInfo[] = formList.map((form) => ({
          formID: form.id,
          title: form.title,
        }));

        const activeStep = buildActiveStep(
          thread,
          stepStartedAtByThread.get(thread.id) ?? turnStartedAtByThread.get(thread.id),
        );

        const model =
          formatModelRef(sessionInfo?.model) ?? extracted.latestModel ?? thread.model ?? null;

        return {
          thread: { ...thread },
          messages: extracted.messages.slice(-limit).map((item) => ({ ...item })),
          todos: extracted.todos.map((item) => ({ ...item })),
          activeStep: activeStep ? { ...activeStep } : null,
          pendingPermissions: pendingPermissions.map((item) => ({ ...item })),
          pendingForms: pendingForms.map((item) => ({ ...item })),
          model,
          sessionMissing: false,
        };
      },
      replyPermission: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const requestID = readString(rawInput, "requestID") ?? "";
        const decision = parsePermissionDecision(readString(rawInput, "decision"));
        const message = readString(rawInput, "message");
        if (!requestID.trim() || !decision) {
          return context.error("invalid_input", "requestID and valid decision are required", {
            reason: "invalid_permission_reply",
          });
        }
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        try {
          await ctx.permission.reply({
            sessionID: thread.sessionID,
            requestID,
            decision,
            ...(message !== undefined ? { message } : {}),
          });
        } catch {
          return { replied: false };
        }

        const now = Date.now();
        const updated = await store.mutateThread(thread.id, (current) => {
          if (current.status !== "waiting_on_you") return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            subtitle: "Permiso respondido",
            updatedAt: now,
          };
        });
        if (updated) {
          markTurnStarted(updated.id, now);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "permission_replied", updated.id);
        }
        return { replied: true };
      },
      replyForm: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const formID = readString(rawInput, "formID") ?? "";
        const rawAnswer = prop(rawInput, "answer");
        if (!formID.trim()) {
          return context.error("invalid_input", "formID is required", { reason: "empty_form_id" });
        }
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        let answer = parseFormAnswer(rawAnswer);
        if (!answer && typeof rawAnswer === "string") {
          try {
            const detail = await ctx.session.form.get({
              sessionID: thread.sessionID,
              formID,
            });
            const firstField = detail.fields[0];
            if (firstField) {
              answer = { [firstField.key]: rawAnswer };
            }
          } catch {
            return { replied: false };
          }
        }
        if (!answer) {
          return context.error("invalid_input", "answer must be a valid form answer object", {
            reason: "invalid_answer",
          });
        }

        try {
          await ctx.session.form.reply({
            sessionID: thread.sessionID,
            formID,
            answer,
          });
        } catch {
          return { replied: false };
        }

        const now = Date.now();
        const updated = await store.mutateThread(thread.id, (current) => {
          if (current.status !== "waiting_on_you") return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            subtitle: "Formulario respondido",
            updatedAt: now,
          };
        });
        if (updated) {
          markTurnStarted(updated.id, now);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "form_replied", updated.id);
        }
        return { replied: true };
      },
      adoptSession: async (rawInput, context) => {
        const sessionID = readString(rawInput, "sessionID")?.trim() ?? "";
        const name = readString(rawInput, "name")?.trim() ?? "";
        if (!sessionID || !name) {
          return context.error("invalid_input", "sessionID and name are required", {
            reason: "missing_required_fields",
          });
        }

        const existingProject = await store.findProjectBySession(sessionID);
        if (existingProject) {
          if (existingProject.coordinatorSessionID === sessionID) {
            const existingSnap = await store.getSnapshot(existingProject.id);
            if (existingSnap) {
              return { snapshot: { ...existingSnap } };
            }
          }
          return context.error("invalid_input", "Session already belongs to a project", {
            reason: "session_already_in_project",
          });
        }

        let sessionInfo;
        try {
          sessionInfo = await ctx.session.get({ sessionID });
        } catch {
          return context.error("not_found", "Session not found", { sessionID });
        }

        const directory =
          readString(rawInput, "directory")?.trim() ||
          sessionInfo.location.directory ||
          ctx.location.directory;
        const goal = readString(rawInput, "goal")?.trim() ?? "";
        const instructions = readString(rawInput, "instructions")?.trim() ?? "";

        try {
          await ctx.session.switchAgent({ sessionID, agent: COORDINATOR_AGENT_ID });
        } catch {
          // Ignore if agent switch fails.
        }
        try {
          await ctx.session.update({
            sessionID,
            title: name,
            metadata: {
              ...(sessionInfo.metadata ?? {}),
              source: "opencode-projects",
              role: "coordinator",
            },
          });
        } catch {
          // Ignore if session metadata update fails.
        }

        const now = Date.now();
        const project: ProjectRecord = {
          id: makeId("proj"),
          name,
          goal,
          directory,
          coordinatorSessionID: sessionID,
          instructions,
          pinned: true,
          paused: false,
          contextItems: [
            {
              id: makeId("ctx"),
              kind: "repo",
              label: shortPath(directory),
              target: directory,
              addedAt: now,
            },
          ],
          memory: [],
          artifacts: [],
          createdAt: now,
          updatedAt: now,
        };

        await store.saveProject(project);
        await syncCoordinatorContext(project.id);
        await emitChange(project.id, "project_adopted");
        const threads: ThreadRecord[] = [];
        return { snapshot: { project, threads } };
      },
      cleanupThreads: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const rawMode = readString(rawInput, "mode");
        const result = await cleanupThreads({
          projectID,
          statuses: readStringArray(rawInput, "statuses"),
          mode: rawMode === "delete" ? "delete" : "resolve",
          olderThanHours: readNumber(rawInput, "olderThanHours"),
          removeSessions: readBool(rawInput, "removeSessions"),
        });
        if (!result) {
          return context.error("not_found", "Project not found", { projectID });
        }
        return result;
      },
    });
    disposables.push(() => rpcReg.dispose());

    const controller = new AbortController();
    disposables.push(() => controller.abort());

    const handleEvent = async (event: { readonly type: string }): Promise<void> => {
      const sessionID = extractSessionID(event);
      if (!sessionID) return;
      const found = await store.findThreadBySession(sessionID);
      if (!found) return;
      if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;

      if (event.type === "session.execution.started") {
        const now = Date.now();
        markTurnStarted(found.id, now);
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status === "working") return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            updatedAt: now,
          };
        });
        if (updated) {
          await emitChange(updated.projectID, "thread_started", updated.id);
        }
      } else if (event.type === "permission.asked" || event.type === "form.created") {
        const reason =
          event.type === "permission.asked"
            ? "Esperando aprobación de permiso"
            : "Esperando tu respuesta a una pregunta";
        const updated = await store.mutateThread(found.id, (current) => ({
          ...current,
          status: "waiting_on_you",
          waitingReason: reason,
          subtitle: reason,
          updatedAt: Date.now(),
        }));
        if (!updated) return;
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_waiting", updated.id);
        const project = await store.getProject(updated.projectID);
        if (project) {
          await notifyCoordinator(project, updated, reason);
        }
      } else if (
        event.type === "permission.replied" ||
        event.type === "form.replied" ||
        event.type === "form.cancelled"
      ) {
        const now = Date.now();
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status !== "waiting_on_you") return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            subtitle: "Continuando trabajo",
            updatedAt: now,
          };
        });
        if (updated) {
          markTurnStarted(updated.id, now);
          await emitChange(updated.projectID, "thread_resumed", updated.id);
        }
      } else if (event.type === "session.execution.failed") {
        const updated = await store.mutateThread(found.id, (current) => ({
          ...current,
          status: "waiting_on_you",
          waitingReason: "La ejecución falló y requiere revisión",
          subtitle: "Error en la ejecución",
          updatedAt: Date.now(),
        }));
        if (!updated) return;
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_failed", updated.id);
        const project = await store.getProject(updated.projectID);
        if (project) {
          await notifyCoordinator(project, updated, "El hilo ha fallado durante su ejecución.");
        }
      } else if (event.type === "session.execution.interrupted") {
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status !== "working") return undefined;
          return {
            ...current,
            status: "idle",
            subtitle: "Interrumpido",
            updatedAt: Date.now(),
          };
        });
        if (updated) {
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_interrupted", updated.id);
        }
      } else if (event.type === "session.execution.succeeded" || event.type === "session.idle") {
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status !== "working") return undefined;
          const nextStatus: ThreadStatus = current.prUrl ? "ready_for_review" : "idle";
          return {
            ...current,
            status: nextStatus,
            subtitle: nextStatus === "ready_for_review" ? "PR lista para revisar" : "Turno terminado",
            updatedAt: Date.now(),
          };
        });
        if (!updated) return;
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_idle", updated.id);
        const project = await store.getProject(updated.projectID);
        if (project) {
          await notifyCoordinator(project, updated, updated.subtitle, updated.lastReportedSummary, {
            deduplicate: true,
          });
        }
      }
    };

    void (async () => {
      let backoffMs = MIN_RECONNECT_BACKOFF_MS;
      while (!controller.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({
            types: [
              "session.execution.started",
              "session.execution.succeeded",
              "session.execution.failed",
              "session.execution.interrupted",
              "session.idle",
              "permission.asked",
              "permission.replied",
              "form.created",
              "form.replied",
              "form.cancelled",
            ],
            signal: controller.signal,
          })) {
            backoffMs = MIN_RECONNECT_BACKOFF_MS;
            try {
              await handleEvent(event);
            } catch {
              // Isolate per-event errors so one failure does not tear down the stream.
            }
          }
          if (controller.signal.aborted) break;
        } catch {
          if (controller.signal.aborted) break;
        }
        await sleepWithSignal(backoffMs, controller.signal);
        backoffMs = Math.min(MAX_RECONNECT_BACKOFF_MS, backoffMs * 2);
      }
    })();

    const autoResolveStaleIdleThreads = async (): Promise<void> => {
      if (controller.signal.aborted) return;
      try {
        const projects = await store.listProjects();
        for (const project of projects) {
          if (controller.signal.aborted) return;
          if (!isSameDir(ctx.location.directory, project.directory)) continue;
          try {
            await cleanupThreads({
              projectID: project.id,
              statuses: ["idle"],
              mode: "resolve",
              olderThanHours: AUTO_RESOLVE_IDLE_HOURS,
              resolvedSubtitle: "Resuelto automáticamente (>7d inactivo)",
            });
          } catch {
            // Continue checking remaining projects.
          }
        }
      } catch {
        // Store unavailable or corrupted; skip background auto-resolve.
      }
    };

    void autoResolveStaleIdleThreads();
    const autoResolveTimer = setInterval(() => {
      void autoResolveStaleIdleThreads();
    }, AUTO_RESOLVE_INTERVAL_MS);
    autoResolveTimer.unref?.();
    disposables.push(() => clearInterval(autoResolveTimer));

    return async () => {
      for (const dispose of disposables.reverse()) {
        await dispose();
      }
    };
}

export default Plugin.define({
  id: "opencode-projects",
  setup(ctx) {
    return setupProjectsPlugin(ctx);
  },
});
