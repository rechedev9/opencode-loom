import { exec, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin";
import { buildProjectHandoffMarkdown } from "./handoff.ts";
import {
  buildCoordinatorContextBlock,
  buildWorkerContextBlock,
  COORDINATOR_AGENT_ID,
  COORDINATOR_SYSTEM_PROMPT,
  WORKER_AGENT_ID,
  WORKER_SYSTEM_PROMPT,
} from "./prompts.ts";
import { deriveThreadTransitionFromPr, fetchPrInfo } from "./pr-watcher.ts";
import {
  areDependenciesSatisfied,
  buildFanInContext,
  findFileCollision,
  isSnoozeExpired,
  nextEscalationTier,
  normalizeRepoFilePath,
  pickRunnableQueuedThreads,
} from "./queue.ts";
import { stripUndefinedJson } from "./rpc-sanitize.ts";
import { ProjectsRpc } from "./rpc.ts";
import {
  CrossProjectLoopGuard,
  isCoordinatorOnlyTool,
  NotifyCooldownGuard,
  redactSensitiveText,
  resolveSafeArtifactPath,
} from "./security.ts";
import { ProjectStore } from "./store.ts";
import type {
  ActiveStepInfo,
  ArtifactRecord,
  AttentionThreadItem,
  ContextItem,
  FileCollisionWarning,
  ModelSelection,
  ModelTier,
  PendingFormInfo,
  PendingPermissionInfo,
  ProjectAutomationInfo,
  ProjectModelTiers,
  ProjectRecord,
  ThreadRecord,
  ThreadStatus,
  ThreadTimelineMessage,
  ThreadTodoItem,
  ThreadTodoStatus,
  TokenCostSummary,
  WorkspaceOverview,
} from "./types.ts";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const PROJECT_CONTEXT_KEY = "opencode-projects.state";
const PR_URL_PATTERN = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/;
const MIN_RECONNECT_BACKOFF_MS = 1000;
const MAX_RECONNECT_BACKOFF_MS = 15000;
const NOTIFY_FALLBACK_DEDUP_MS = 30000;
const AUTO_RESOLVE_IDLE_HOURS = 7 * 24;
const AUTO_RESOLVE_INTERVAL_MS = 60 * 60 * 1000;
const PR_WATCHER_INTERVAL_MS = 90 * 1000;
const SNOOZE_CHECK_INTERVAL_MS = 30 * 1000;
const MAX_TOUCHED_FILES = 60;
const MAX_ARTIFACT_BYTES = 65536;
const DEFAULT_VERIFY_TIMEOUT_MS = 120 * 1000;
const MAX_VERIFY_ERROR_CHARS = 4000;
const DEFAULT_RATE_LIMIT_DELAY_MS = 60 * 1000;
const RATE_LIMIT_MESSAGE_PATTERN = /rate[\s_-]*limit|too many requests|quota|\b429\b/i;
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
  > &
    Partial<Pick<Plugin.Context["session"], "hook" | "move">> & {
      readonly form: Pick<Plugin.Context["session"]["form"], "list" | "get" | "reply"> &
        Partial<Pick<Plugin.Context["session"]["form"], "create">>;
      readonly instructions: {
        readonly entry: Pick<Plugin.Context["session"]["instructions"]["entry"], "put">;
      };
    };
  readonly permission: Pick<Plugin.Context["permission"], "list" | "reply">;
  readonly agent: Pick<Plugin.Context["agent"], "transform">;
  readonly command?: Pick<Plugin.Context["command"], "transform">;
  readonly tool: Pick<Plugin.Context["tool"], "transform" | "hook">;
  readonly rpc: Pick<Plugin.Context["rpc"], "register">;
  readonly experimental?: {
    readonly automation?: Pick<
      Plugin.Context["experimental"]["automation"],
      "create" | "list" | "delete"
    >;
  };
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
  const pathArg = readString(input, "path") ?? readString(input, "filePath");
  if (tool === "read" && pathArg) {
    return `Leyendo ${shortPath(pathArg)}`;
  }
  if ((tool === "edit" || tool === "write" || tool === "patch") && pathArg) {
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

function parseModelTier(value: string | undefined): ModelTier | undefined {
  switch (value?.trim()) {
    case "fast":
    case "standard":
    case "heavy":
      return value.trim() === "fast"
        ? "fast"
        : value.trim() === "standard"
          ? "standard"
          : "heavy";
    default:
      return undefined;
  }
}

function parseContextKind(value: string | undefined): ContextItem["kind"] | undefined {
  switch (value?.trim()) {
    case "repo":
      return "repo";
    case "folder":
      return "folder";
    case "file":
      return "file";
    case "url":
      return "url";
    default:
      return undefined;
  }
}

function resolveTierModelSelection(
  project: ProjectRecord,
  tier: ModelTier | undefined,
): ModelSelection | undefined {
  if (!tier || !project.modelTiers) return undefined;
  return project.modelTiers[tier];
}

function mergeProjectModelTiers(
  current: ProjectModelTiers | undefined,
  raw: unknown,
): ProjectModelTiers | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return current;
  }
  const resolveTier = (tier: ModelTier): ModelSelection | undefined => {
    const val = readString(raw, tier);
    const existing = current?.[tier];
    if (val === undefined) return existing;
    if (val.trim() === "") return undefined;
    return toModelSelection(val) ?? existing;
  };
  const fast = resolveTier("fast");
  const standard = resolveTier("standard");
  const heavy = resolveTier("heavy");
  const next: ProjectModelTiers = {
    ...(fast ? { fast } : {}),
    ...(standard ? { standard } : {}),
    ...(heavy ? { heavy } : {}),
  };
  return next.fast || next.standard || next.heavy ? next : undefined;
}

export function summarizeContextUsage(
  contextMessages: Awaited<ReturnType<Plugin.Context["session"]["context"]>>,
): TokenCostSummary {
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  for (const msg of contextMessages) {
    if (msg.type !== "assistant") continue;
    if (msg.tokens) {
      if (Number.isFinite(msg.tokens.input)) inputTokens += msg.tokens.input;
      if (Number.isFinite(msg.tokens.output)) outputTokens += msg.tokens.output;
    }
    if (typeof msg.cost === "number" && Number.isFinite(msg.cost)) {
      costUsd += msg.cost;
    }
  }
  return { inputTokens, outputTokens, costUsd };
}

interface ParsedDecisionOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

function parseDecisionOptions(raw: unknown): ParsedDecisionOption[] {
  if (!Array.isArray(raw)) return [];
  const options: ParsedDecisionOption[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) {
        options.push({ value: trimmed, label: trimmed });
      }
      continue;
    }
    if (typeof item === "object" && item !== null) {
      const label = readString(item, "label")?.trim();
      if (!label) continue;
      const value = readString(item, "value")?.trim() || label;
      const description = readString(item, "description")?.trim();
      options.push(description ? { value, label, description } : { value, label });
    }
  }
  return options;
}

type HostAutomationInfo = Awaited<
  ReturnType<Plugin.Context["experimental"]["automation"]["list"]>
>[number];

function parseAutomationTrigger(schedule: string):
  | { readonly type: "at"; readonly at: string }
  | { readonly type: "every"; readonly every: string }
  | { readonly type: "cron"; readonly cron: string } {
  const trimmed = schedule.trim();
  if (/^every\s+/i.test(trimmed)) {
    return { type: "every", every: trimmed.replace(/^every\s+/i, "").trim() };
  }
  if (/^\d+\s*(ms|s|m|h|d|w)$/i.test(trimmed)) {
    return { type: "every", every: trimmed };
  }
  if (/^at\s+/i.test(trimmed)) {
    return { type: "at", at: trimmed.replace(/^at\s+/i, "").trim() };
  }
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(trimmed)) {
    return { type: "at", at: trimmed };
  }
  return { type: "cron", cron: trimmed };
}

function formatAutomationTrigger(trigger: HostAutomationInfo["trigger"]): string {
  switch (trigger.type) {
    case "cron":
      return trigger.cron;
    case "every":
      return trigger.every;
    case "at":
      return trigger.at;
    case "event":
      return `${trigger.server}:${trigger.event}`;
  }
}

function formatAutomationActionPrompt(action: HostAutomationInfo["action"]): string {
  switch (action.type) {
    case "prompt":
      return action.prompt;
    case "shell":
      return action.command;
    case "code":
      return action.code;
  }
}

function belongsToProject(info: HostAutomationInfo, project: ProjectRecord): boolean {
  const stateProjectID = readString(info.state, "projectID");
  if (stateProjectID) {
    return stateProjectID === project.id;
  }
  if (info.sessionID === project.coordinatorSessionID) {
    return true;
  }
  return info.name.startsWith(`[${project.id}]`);
}

function cleanAutomationName(name: string, projectID: string): string {
  const prefix = `[${projectID}]`;
  if (name.startsWith(prefix)) {
    return name.slice(prefix.length).trim() || name;
  }
  return name;
}

function toProjectAutomationInfo(info: HostAutomationInfo, projectID: string): ProjectAutomationInfo {
  return {
    id: info.id,
    name: cleanAutomationName(info.name, projectID),
    schedule: formatAutomationTrigger(info.trigger),
    prompt: formatAutomationActionPrompt(info.action),
    enabled: info.status === "active",
  };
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
    case "queued":
    case "idle":
    case "snoozed":
    case "resolved":
      return value;
    default:
      return undefined;
  }
}

function isRateLimitError(error: unknown): boolean {
  const status = readNumber(error, "status");
  if (status === 429) return true;
  const message = readString(error, "message");
  if (message && RATE_LIMIT_MESSAGE_PATTERN.test(message)) return true;
  const response = prop(error, "response");
  const body = readString(response, "body");
  if (body && RATE_LIMIT_MESSAGE_PATTERN.test(body)) return true;
  return false;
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

async function runVerifyCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly output: string }> {
  try {
    await execAsync(command, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    return { ok: true };
  } catch (error) {
    const stdout = readString(error, "stdout")?.trim() ?? "";
    const stderr = readString(error, "stderr")?.trim() ?? "";
    const message = error instanceof Error ? error.message.trim() : String(error).trim();
    const parts = [stderr, stdout].filter(Boolean);
    const rawOutput =
      parts.length > 0 ? parts.join("\n\n") : message || "Verification command failed";
    const redacted = redactSensitiveText(rawOutput);
    const truncated =
      redacted.length > MAX_VERIFY_ERROR_CHARS
        ? `${redacted.slice(0, MAX_VERIFY_ERROR_CHARS - 16)}\n...[truncado]`
        : redacted;
    return { ok: false, output: truncated };
  }
}

export interface ProjectsPluginOptions {
  readonly now?: () => number;
  readonly snoozeCheckIntervalMs?: number;
  readonly prWatcherIntervalMs?: number;
  readonly autoResolveIntervalMs?: number;
}

function countActiveWorkingThreads(threads: readonly ThreadRecord[], now: number): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.status !== "working") continue;
    const isRateLimited =
      thread.rateLimitedUntil !== undefined &&
      Number.isFinite(thread.rateLimitedUntil) &&
      thread.rateLimitedUntil > now;
    if (!isRateLimited) {
      count += 1;
    }
  }
  return count;
}

function wouldCreateDependencyCycle(
  threadID: string,
  newDepID: string,
  threads: readonly ThreadRecord[],
): boolean {
  if (threadID === newDepID) return true;
  const byId = new Map<string, ThreadRecord>();
  for (const item of threads) {
    byId.set(item.id, item);
  }
  const visited = new Set<string>();
  const stack: string[] = [newDepID];
  while (stack.length > 0) {
    const currentID = stack.pop();
    if (!currentID || visited.has(currentID)) continue;
    if (currentID === threadID) return true;
    visited.add(currentID);
    const current = byId.get(currentID);
    if (!current?.dependsOn) continue;
    for (const nextDep of current.dependsOn) {
      if (!visited.has(nextDep)) {
        stack.push(nextDep);
      }
    }
  }
  return false;
}

function findNextConfiguredEscalationTier(
  project: ProjectRecord,
  currentTier: ModelTier | undefined,
): { readonly tier: ModelTier; readonly model: { providerID: string; id: string; variant?: string } } | undefined {
  let candidate = nextEscalationTier(currentTier);
  while (candidate !== undefined) {
    const selection = resolveTierModelSelection(project, candidate);
    const model = modelSelectionToRef(selection);
    if (model !== undefined) {
      return { tier: candidate, model };
    }
    candidate = nextEscalationTier(candidate);
  }
  return undefined;
}

function wrapSanitizedRpcMethod(fn: Function): Function {
  return async function (this: unknown, input: unknown, context: unknown): Promise<unknown> {
    const returnedErrors = new WeakSet<object>();
    let effectiveContext = context;
    if (typeof context === "object" && context !== null) {
      const rawError = Reflect.get(context, "error");
      if (typeof rawError === "function") {
        const wrappedError = new Proxy(rawError, {
          apply(target, thisArg, argArray) {
            const sanitizedArgs =
              argArray.length >= 3 && argArray[2] !== undefined
                ? [argArray[0], argArray[1], stripUndefinedJson(argArray[2]), ...argArray.slice(3)]
                : argArray;
            const err: unknown = Reflect.apply(target, thisArg, sanitizedArgs);
            if (typeof err === "object" && err !== null) {
              returnedErrors.add(err);
            }
            return err;
          },
        });
        effectiveContext = new Proxy(context, {
          get(target, propKey, receiver) {
            if (propKey === "error") return wrappedError;
            return Reflect.get(target, propKey, receiver);
          },
        });
      }
    }
    const result: unknown = await Reflect.apply(fn, this, [input, effectiveContext]);
    if (typeof result === "object" && result !== null && returnedErrors.has(result)) {
      return result;
    }
    return stripUndefinedJson(result);
  };
}

function wrapSanitizedRpcHandlers<THandlers extends object>(handlers: THandlers): THandlers {
  const wrappedCache = new Map<PropertyKey, Function>();
  const getWrapped = (propKey: PropertyKey, value: unknown): unknown => {
    if (typeof value !== "function") return value;
    const cached = wrappedCache.get(propKey);
    if (cached) return cached;
    const wrapped = wrapSanitizedRpcMethod(value);
    wrappedCache.set(propKey, wrapped);
    return wrapped;
  };
  return new Proxy(handlers, {
    get(target, propKey, receiver) {
      return getWrapped(propKey, Reflect.get(target, propKey, receiver));
    },
    getOwnPropertyDescriptor(target, propKey) {
      const desc = Reflect.getOwnPropertyDescriptor(target, propKey);
      if (!desc || !("value" in desc)) return desc;
      return {
        ...desc,
        value: getWrapped(propKey, desc.value),
      };
    },
  });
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
    const disposables: Array<() => Promise<void> | void> = [];
    const controller = new AbortController();
    disposables.push(() => controller.abort());
    const backgroundTasks = new Set<Promise<void>>();
    const trackBackground = (task: Promise<void>): void => {
      backgroundTasks.add(task);
      void task.finally(() => {
        backgroundTasks.delete(task);
      });
    };
    const notifiedInCurrentTurn = new Set<string>();
    const turnStartedAtByThread = new Map<string, number>();
    const stepStartedAtByThread = new Map<string, number>();
    const verifyInFlight = new Set<string>();
    const crossProjectLoopGuard = new CrossProjectLoopGuard();
    const notifyCooldownGuard = new NotifyCooldownGuard();
    const projectScheduleLocks = new Map<string, Promise<void>>();

    const withProjectScheduleLock = async <T>(projectID: string, fn: () => Promise<T>): Promise<T> => {
      const previous = projectScheduleLocks.get(projectID) ?? Promise.resolve();
      let release: (() => void) | undefined;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = previous.then(() => current);
      projectScheduleLocks.set(projectID, tail);
      await previous;
      try {
        return await fn();
      } finally {
        if (projectScheduleLocks.get(projectID) === tail) {
          projectScheduleLocks.delete(projectID);
        }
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
      if (turnStartedAt !== undefined) {
        return thread.lastNotifiedAt >= turnStartedAt;
      }
      return nowMs() - thread.lastNotifiedAt < NOTIFY_FALLBACK_DEDUP_MS;
    };

    const activeCoordinatorSyncs = new Map<string, Promise<void>>();
    const rerunCoordinatorSync = new Set<string>();

    const runCoordinatorSync = async (projectID: string): Promise<void> => {
      try {
        while (true) {
          rerunCoordinatorSync.delete(projectID);
          const snapshot = await store.getSnapshot(projectID);
          if (snapshot) {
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
          }
          if (!rerunCoordinatorSync.has(projectID)) {
            break;
          }
        }
      } finally {
        activeCoordinatorSyncs.delete(projectID);
      }
    };

    const syncCoordinatorContext = async (projectID: string): Promise<void> => {
      const existing = activeCoordinatorSyncs.get(projectID);
      if (existing) {
        rerunCoordinatorSync.add(projectID);
        return existing;
      }
      const promise = runCoordinatorSync(projectID);
      activeCoordinatorSyncs.set(projectID, promise);
      return promise;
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
      if (thread.status === "resolved") return false;
      if (options?.deduplicate && wasNotifiedInCurrentTurn(thread)) {
        return false;
      }
      const cooldown = notifyCooldownGuard.checkAndRecord(thread.id, thread.status, nowMs());
      if (!cooldown.allowed) {
        return false;
      }

      const safeHeadline = redactSensitiveText(headline);
      const safeDetails = details !== undefined ? redactSensitiveText(details) : undefined;
      const lines = [
        `↩ Thread update: "${thread.title}" (${thread.id})`,
        `Status: ${thread.status}`,
        safeHeadline,
      ];
      if (thread.branch) lines.push(`Branch: ${thread.branch}`);
      if (thread.prUrl) lines.push(`PR: ${thread.prUrl}`);
      if (safeDetails) lines.push("", safeDetails);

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
        const notifiedAt = nowMs();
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
      const payload = stripUndefinedJson(
        threadID ? { projectID, threadID, reason } : { projectID, reason },
      );
      await rpcReg.events.emit("updated", payload);
    };

    const clearCollisionsWithThread = async (
      projectID: string,
      finishedThreadIDs: readonly string[],
    ): Promise<void> => {
      if (controller.signal.aborted || finishedThreadIDs.length === 0) return;
      const finishedSet = new Set(finishedThreadIDs);
      const threads = await store.listThreads(projectID);
      if (controller.signal.aborted) return;
      let clearedAny = false;
      for (const sibling of threads) {
        if (controller.signal.aborted) return;
        const hasTargetCollision =
          sibling.collisions !== undefined &&
          sibling.collisions.some((item) => finishedSet.has(item.otherThreadID));
        if (!hasTargetCollision) continue;

        const updated = await store.mutateThread(sibling.id, (current) => {
          const existing = current.collisions ?? [];
          const remaining = existing.filter((item) => !finishedSet.has(item.otherThreadID));
          if (remaining.length === existing.length) return undefined;
          return {
            ...current,
            collisions: remaining.length > 0 ? remaining : undefined,
            updatedAt: nowMs(),
          };
        });
        if (updated) {
          clearedAny = true;
          await emitChange(projectID, "collisions_cleared", updated.id);
        }
      }
      if (clearedAny) {
        await syncCoordinatorContext(projectID);
      }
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

      const now = nowMs();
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
      tier?: ModelTier;
      dependsOn?: readonly string[];
      launchedByMessageID?: string;
    }): Promise<ThreadRecord | undefined> => {
      const cleanedDeps: string[] = [];
      if (input.dependsOn) {
        const seen = new Set<string>();
        for (const dep of input.dependsOn) {
          const trimmed = dep.trim();
          if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            cleanedDeps.push(trimmed);
          }
        }
      }

      const requestedBranch = input.branch?.trim() || undefined;
      type ScheduledSpawnResult =
        | { readonly kind: "queued"; readonly project: ProjectRecord; readonly thread: ThreadRecord }
        | {
            readonly kind: "working";
            readonly project: ProjectRecord;
            readonly thread: ThreadRecord;
            readonly fanInContext: string;
          };
      const scheduled = await withProjectScheduleLock<ScheduledSpawnResult | undefined>(
        input.projectID,
        async () => {
          const project = await store.getProject(input.projectID);
          if (!project) return undefined;

          const tierSelection = resolveTierModelSelection(project, input.tier);
          const parsedModel =
            parseModelRef(input.model) ??
            modelSelectionToRef(tierSelection) ??
            modelSelectionToRef(project.threadModel);
          const modelLabel = formatModelRef(parsedModel);

          const existingThreads = await store.listThreads(project.id);
          const now = nowMs();
          const hasPendingDeps =
            cleanedDeps.length > 0 &&
            !areDependenciesSatisfied({ id: "__pending__", dependsOn: cleanedDeps }, existingThreads);
          const workingCount = countActiveWorkingThreads(existingThreads, now);
          const maxConcurrent =
            project.maxConcurrentThreads !== undefined &&
            Number.isFinite(project.maxConcurrentThreads) &&
            project.maxConcurrentThreads > 0
              ? Math.floor(project.maxConcurrentThreads)
              : undefined;
          const reachedMaxConcurrency = maxConcurrent !== undefined && workingCount >= maxConcurrent;

          if (project.paused || hasPendingDeps || reachedMaxConcurrency) {
            const queuedThread: ThreadRecord = {
              id: makeId("thr"),
              projectID: project.id,
              sessionID: "",
              title: input.title.trim(),
              goal: input.prompt.trim(),
              status: "queued",
              subtitle: project.paused
                ? "Proyecto en pausa"
                : hasPendingDeps
                  ? "Esperando dependencias..."
                  : "En cola...",
              directory: project.directory,
              ...(requestedBranch ? { branch: requestedBranch } : {}),
              ...(input.isolate ? { isolate: true } : {}),
              ...(cleanedDeps.length > 0 ? { dependsOn: cleanedDeps } : {}),
              ...(modelLabel ? { model: modelLabel } : {}),
              ...(input.tier ? { tier: input.tier } : {}),
              ...(input.launchedByMessageID ? { launchedByMessageID: input.launchedByMessageID } : {}),
              createdAt: now,
              updatedAt: now,
            };
            await store.saveThread(queuedThread);
            await store.mutateProject(project.id, (current) => ({
              ...current,
              updatedAt: now,
            }));
            return { kind: "queued", project, thread: queuedThread };
          }

          let worktreeDirectory: string | undefined;
          let branch = requestedBranch;

          if (input.isolate) {
            const worktreeName = `${slugify(input.title)}-${crypto.randomBytes(2).toString("hex")}`;
            const worktreeBranch = branch ?? `thread/${worktreeName}`;
            try {
              worktreeDirectory = await createGitWorktree(
                project.directory,
                worktreeName,
                worktreeBranch,
              );
              branch = worktreeBranch;
            } catch {
              branch = undefined;
              // Fall back to project directory if repository does not support worktrees.
            }
          }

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

          const startedAt = nowMs();
          const thread: ThreadRecord = {
            id: makeId("thr"),
            projectID: project.id,
            sessionID: workerSession.id,
            title: input.title.trim(),
            goal: input.prompt.trim(),
            status: "working",
            subtitle: "Iniciando tarea",
            directory: project.directory,
            ...(worktreeDirectory ? { worktreeDirectory } : {}),
            ...(branch ? { branch } : {}),
            ...(modelLabel ? { model: modelLabel } : {}),
            ...(input.isolate ? { isolate: true } : {}),
            ...(cleanedDeps.length > 0 ? { dependsOn: cleanedDeps } : {}),
            ...(input.tier ? { tier: input.tier } : {}),
            ...(input.launchedByMessageID ? { launchedByMessageID: input.launchedByMessageID } : {}),
            createdAt: startedAt,
            updatedAt: startedAt,
          };

          await store.saveThread(thread);
          markTurnStarted(thread.id, startedAt);
          await store.mutateProject(project.id, (current) => ({
            ...current,
            updatedAt: startedAt,
          }));
          const fanInContext =
            cleanedDeps.length > 0
              ? buildFanInContext(thread, existingThreads, project.artifacts)
              : "";
          return { kind: "working", project, thread, fanInContext };
        },
      );

      if (!scheduled) return undefined;

      if (scheduled.kind === "queued") {
        await syncCoordinatorContext(scheduled.project.id);
        await emitChange(scheduled.project.id, "thread_queued", scheduled.thread.id);
        return scheduled.thread;
      }

      let activeThread = scheduled.thread;
      await syncWorkerContext(scheduled.project, activeThread);
      await syncCoordinatorContext(scheduled.project.id);

      const initialPrompt = scheduled.fanInContext
        ? `${scheduled.fanInContext}\n\n${activeThread.goal}`
        : activeThread.goal;
      try {
        await ctx.session.prompt({
          sessionID: activeThread.sessionID,
          text: initialPrompt,
        });
      } catch {
        try {
          activeThread = await recreateWorkerSession(activeThread, scheduled.project);
          await ctx.session.prompt({
            sessionID: activeThread.sessionID,
            text: initialPrompt,
          });
        } catch {
          const failed = await store.mutateThread(activeThread.id, (current) => ({
            ...current,
            status: "waiting_on_you",
            waitingReason: "Error al iniciar el hilo",
            subtitle: "Error al iniciar tarea",
            rateLimitedUntil: undefined,
            updatedAt: nowMs(),
          }));
          if (failed) {
            activeThread = failed;
            await syncCoordinatorContext(scheduled.project.id);
            await emitChange(scheduled.project.id, "thread_failed", failed.id);
            await drainProjectQueue(scheduled.project.id);
          }
          return activeThread;
        }
      }

      await emitChange(scheduled.project.id, "thread_spawned", activeThread.id);
      return activeThread;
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

      const recoveredAt = nowMs();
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

    const activeDrains = new Map<string, Promise<ThreadRecord[]>>();
    const rerunDrain = new Set<string>();

    const runDrainPass = async (projectID: string): Promise<ThreadRecord[]> => {
      type ClaimedDrainCandidate =
        | { readonly kind: "empty" }
        | { readonly kind: "failed"; readonly projectID: string; readonly threadID: string }
        | {
            readonly kind: "started";
            readonly project: ProjectRecord;
            readonly thread: ThreadRecord;
            readonly fanInContext: string;
          };

      const startedAll: ThreadRecord[] = [];
      let changedAny = false;
      try {
        while (true) {
          rerunDrain.delete(projectID);
          const claimed = await withProjectScheduleLock<ClaimedDrainCandidate>(projectID, async () => {
            const snapshot = await store.getSnapshot(projectID);
            if (!snapshot) return { kind: "empty" };
            const runnable = pickRunnableQueuedThreads(snapshot.project, snapshot.threads, nowMs());
            const candidate = runnable[0];
            if (!candidate) return { kind: "empty" };

            let worktreeDirectory = candidate.worktreeDirectory;
            let branch = candidate.branch;
            if (candidate.isolate && !worktreeDirectory) {
              const worktreeName = `${slugify(candidate.title)}-${crypto.randomBytes(2).toString("hex")}`;
              const worktreeBranch = branch ?? `thread/${worktreeName}`;
              try {
                worktreeDirectory = await createGitWorktree(
                  snapshot.project.directory,
                  worktreeName,
                  worktreeBranch,
                );
                branch = worktreeBranch;
              } catch {
                branch = undefined;
              }
            }

            const tierSelection = resolveTierModelSelection(snapshot.project, candidate.tier);
            const parsedModel =
              parseModelRef(candidate.model) ??
              modelSelectionToRef(tierSelection) ??
              modelSelectionToRef(snapshot.project.threadModel);
            const modelLabel = formatModelRef(parsedModel) ?? candidate.model;

            let sessionID = candidate.sessionID;
            if (!sessionID) {
              try {
                const workerSession = await ctx.session.create({
                  title: candidate.title,
                  agent: WORKER_AGENT_ID,
                  model: parsedModel,
                  ...threadLocation({ directory: candidate.directory, worktreeDirectory }),
                  metadata: {
                    source: "opencode-projects",
                    role: "worker",
                    projectID: snapshot.project.id,
                  },
                });
                sessionID = workerSession.id;
              } catch {
                const failed = await store.mutateThread(candidate.id, (current) => {
                  if (current.status !== "queued") return undefined;
                  return {
                    ...current,
                    status: "waiting_on_you",
                    waitingReason: "Error al iniciar el hilo en cola",
                    subtitle: "Error al iniciar tarea",
                    rateLimitedUntil: undefined,
                    updatedAt: nowMs(),
                  };
                });
                if (failed) {
                  return { kind: "failed", projectID: snapshot.project.id, threadID: failed.id };
                }
                return { kind: "empty" };
              }
            }

            const now = nowMs();
            const started = await store.mutateThread(candidate.id, (current) => {
              if (current.status !== "queued") return undefined;
              return {
                ...current,
                sessionID,
                status: "working",
                subtitle: "Iniciando tarea",
                worktreeDirectory,
                branch,
                model: modelLabel,
                rateLimitedUntil: undefined,
                updatedAt: now,
              };
            });
            if (!started) return { kind: "empty" };

            markTurnStarted(started.id, now);
            const fanInContext =
              started.dependsOn && started.dependsOn.length > 0
                ? buildFanInContext(started, snapshot.threads, snapshot.project.artifacts)
                : "";
            return {
              kind: "started",
              project: snapshot.project,
              thread: started,
              fanInContext,
            };
          });

          if (claimed.kind === "empty") {
            if (rerunDrain.has(projectID)) continue;
            break;
          }

          if (claimed.kind === "failed") {
            changedAny = true;
            await emitChange(claimed.projectID, "thread_failed", claimed.threadID);
            continue;
          }

          await syncWorkerContext(claimed.project, claimed.thread);
          let activeThread = claimed.thread;
          const initialPrompt = claimed.fanInContext
            ? `${claimed.fanInContext}\n\n${activeThread.goal}`
            : activeThread.goal;
          try {
            await ctx.session.prompt({
              sessionID: activeThread.sessionID,
              text: initialPrompt,
            });
          } catch {
            try {
              activeThread = await recreateWorkerSession(activeThread, claimed.project);
              await ctx.session.prompt({
                sessionID: activeThread.sessionID,
                text: initialPrompt,
              });
            } catch {
              const failed = await store.mutateThread(activeThread.id, (current) => ({
                ...current,
                status: "waiting_on_you",
                waitingReason: "Error al iniciar el hilo en cola",
                subtitle: "Error al iniciar tarea",
                rateLimitedUntil: undefined,
                updatedAt: nowMs(),
              }));
              if (failed) {
                changedAny = true;
                await emitChange(claimed.project.id, "thread_failed", failed.id);
              }
              continue;
            }
          }

          changedAny = true;
          startedAll.push(activeThread);
          await emitChange(claimed.project.id, "thread_dequeued", activeThread.id);
        }

        if (changedAny) {
          await syncCoordinatorContext(projectID);
        }
      } finally {
        activeDrains.delete(projectID);
      }
      return startedAll;
    };

    const drainProjectQueue = async (projectID: string): Promise<ThreadRecord[]> => {
      const existing = activeDrains.get(projectID);
      if (existing) {
        rerunDrain.add(projectID);
        return existing;
      }
      const promise = runDrainPass(projectID);
      activeDrains.set(projectID, promise);
      return promise;
    };

    const deliverMessageToThread = async (
      threadID: string,
      message: string,
      workingSubtitle: string,
    ): Promise<ThreadRecord | undefined> => {
      const now = nowMs();
      const updated = await store.mutateThread(threadID, (current) => ({
        ...current,
        status: "working",
        subtitle: workingSubtitle,
        waitingReason: undefined,
        snoozedUntil: undefined,
        snoozeNote: undefined,
        rateLimitedUntil: undefined,
        verifyAttempts: undefined,
        updatedAt: now,
      }));
      if (!updated) return undefined;
      markTurnStarted(updated.id, now);

      let activeThread = updated;
      try {
        if (!activeThread.sessionID) {
          const project = await store.getProject(activeThread.projectID);
          activeThread = await recreateWorkerSession(activeThread, project);
          await ctx.session.prompt({
            sessionID: activeThread.sessionID,
            text: message,
          });
        } else {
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
        }
      } catch (error) {
        const failed = await store.mutateThread(activeThread.id, (current) => ({
          ...current,
          status: "waiting_on_you",
          waitingReason: "Error al enviar mensaje al hilo",
          subtitle: "Error al entregar mensaje",
          rateLimitedUntil: undefined,
          updatedAt: nowMs(),
        }));
        if (failed) {
          await syncCoordinatorContext(failed.projectID);
          await emitChange(failed.projectID, "thread_failed", failed.id);
          await drainProjectQueue(failed.projectID);
        }
        throw error;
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
          ? nowMs() - input.olderThanHours * 60 * 60 * 1000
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
          if (input.removeSessions === true && thread.sessionID) {
            try {
              await ctx.session.remove({ sessionID: thread.sessionID });
            } catch {
              // Session may already have been deleted externally.
            }
          }
          notifiedInCurrentTurn.delete(thread.id);
          turnStartedAtByThread.delete(thread.id);
          stepStartedAtByThread.delete(thread.id);
          notifyCooldownGuard.clear(thread.id);
          deletedIDs.push(thread.id);
        }
        const affected = await store.deleteThreads(deletedIDs);
        const deletedSet = new Set(deletedIDs);
        if (
          threads.some((t) => t.collisions?.some((c) => deletedSet.has(c.otherThreadID)))
        ) {
          await clearCollisionsWithThread(project.id, deletedIDs);
        }
        await syncCoordinatorContext(project.id);
        await emitChange(project.id, "threads_deleted");
        await drainProjectQueue(project.id);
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
            updatedAt: nowMs(),
          };
        });
        if (updated) {
          resolvedIDs.push(updated.id);
        }
      }
      if (resolvedIDs.length > 0) {
        const resolvedSet = new Set(resolvedIDs);
        if (
          threads.some((t) => t.collisions?.some((c) => resolvedSet.has(c.otherThreadID)))
        ) {
          await clearCollisionsWithThread(project.id, resolvedIDs);
        }
        await syncCoordinatorContext(project.id);
        await emitChange(project.id, "threads_cleaned");
        await drainProjectQueue(project.id);
      }
      return { affected: resolvedIDs.length, threadIDs: resolvedIDs };
    };

    const snoozeThread = async (input: {
      threadID: string;
      durationMinutes: number;
      note?: string;
    }): Promise<ThreadRecord | undefined> => {
      const now = nowMs();
      const snoozedUntil = now + input.durationMinutes * 60 * 1000;
      const note = input.note?.trim() || undefined;
      const subtitle = note
        ? `Pospuesto: ${note}`.slice(0, 120)
        : `Pospuesto (${Math.round(input.durationMinutes)}m)`;

      const updated = await store.mutateThread(input.threadID, (current) => ({
        ...current,
        status: "snoozed",
        snoozedUntil,
        snoozeNote: note,
        waitingReason: undefined,
        subtitle,
        updatedAt: now,
      }));
      if (!updated) return undefined;

      await clearCollisionsWithThread(updated.projectID, [updated.id]);
      await syncCoordinatorContext(updated.projectID);
      await emitChange(updated.projectID, "thread_snoozed", updated.id);
      await drainProjectQueue(updated.projectID);
      return updated;
    };

    const unsnoozeThread = async (threadID: string): Promise<ThreadRecord | undefined> => {
      const updated = await store.mutateThread(threadID, (current) => {
        const wasSnoozed = current.status === "snoozed";
        return {
          ...current,
          status: wasSnoozed ? "idle" : current.status,
          subtitle: wasSnoozed ? "Recordatorio cancelado" : current.subtitle,
          snoozedUntil: undefined,
          snoozeNote: undefined,
          waitingReason: wasSnoozed ? undefined : current.waitingReason,
          updatedAt: nowMs(),
        };
      });
      if (!updated) return undefined;

      await syncCoordinatorContext(updated.projectID);
      await emitChange(updated.projectID, "thread_unsnoozed", updated.id);
      await drainProjectQueue(updated.projectID);
      return updated;
    };

    const buildWorkspaceOverview = async (): Promise<WorkspaceOverview> => {
      const [projects, allThreads] = await Promise.all([
        store.listSummaries(),
        store.listAllThreads(),
      ]);
      const projectNameById = new Map<string, string>();
      for (const project of projects) {
        projectNameById.set(project.id, project.name);
      }

      let totalWorking = 0;
      let totalWaiting = 0;
      let totalReview = 0;
      let totalQueued = 0;
      let totalSnoozed = 0;
      const attentionThreads: AttentionThreadItem[] = [];

      for (const thread of allThreads) {
        const projectName = projectNameById.get(thread.projectID);
        if (projectName === undefined) continue;

        switch (thread.status) {
          case "working":
            totalWorking += 1;
            break;
          case "waiting_on_you":
            totalWaiting += 1;
            break;
          case "ready_for_review":
            totalReview += 1;
            break;
          case "queued":
            totalQueued += 1;
            break;
          case "snoozed":
            totalSnoozed += 1;
            break;
          default:
            break;
        }

        const hasCollision = thread.collisions !== undefined && thread.collisions.length > 0;
        if (
          thread.status === "waiting_on_you" ||
          thread.status === "ready_for_review" ||
          hasCollision
        ) {
          attentionThreads.push({
            projectID: thread.projectID,
            projectName,
            thread: { ...thread },
          });
        }
      }

      const attentionPriority = (status: ThreadStatus): number => {
        if (status === "waiting_on_you") return 0;
        if (status === "ready_for_review") return 1;
        return 2;
      };
      attentionThreads.sort((a, b) => {
        const diff = attentionPriority(a.thread.status) - attentionPriority(b.thread.status);
        if (diff !== 0) return diff;
        return b.thread.updatedAt - a.thread.updatedAt;
      });

      return {
        totalProjects: projects.length,
        totalWorking,
        totalWaiting,
        totalReview,
        totalQueued,
        totalSnoozed,
        projects: projects.map((item) => ({ ...item })),
        attentionThreads,
      };
    };

    const createProjectAutomation = async (input: {
      project: ProjectRecord;
      name: string;
      prompt: string;
      schedule: string;
    }): Promise<ProjectAutomationInfo> => {
      const automationApi = ctx.experimental?.automation;
      if (!automationApi) {
        throw new Error("Automations are not available in this host.");
      }
      const created = await automationApi.create({
        sessionID: input.project.coordinatorSessionID,
        directory: input.project.directory,
        name: input.name.trim(),
        trigger: parseAutomationTrigger(input.schedule),
        action: {
          type: "prompt",
          prompt: input.prompt.trim(),
          to: {
            session: input.project.coordinatorSessionID,
          },
        },
        state: {
          source: "opencode-projects",
          projectID: input.project.id,
        },
      });
      await emitChange(input.project.id, "automation_created");
      return toProjectAutomationInfo(created, input.project.id);
    };

    const refreshProjectPrStatus = async (
      projectID: string,
      threadID?: string,
    ): Promise<{ updated: number; threads: ThreadRecord[] } | undefined> => {
      const project = await store.getProject(projectID);
      if (!project) return undefined;

      const allThreads = await store.listThreads(project.id);
      const targets = allThreads.filter((thread) => {
        if (threadID && thread.id !== threadID) return false;
        if (thread.status === "resolved") return false;
        return Boolean(thread.prUrl?.trim() || thread.prNumber !== undefined);
      });

      if (targets.length === 0) {
        return { updated: 0, threads: [] };
      }

      const updatedThreads: ThreadRecord[] = [];
      const notifications: Array<{ thread: ThreadRecord; headline: string }> = [];

      for (const thread of targets) {
        const prRef =
          thread.prUrl?.trim() ||
          (thread.prNumber !== undefined ? String(thread.prNumber) : undefined);
        if (!prRef) continue;

        const prInfo = await fetchPrInfo(thread.worktreeDirectory ?? thread.directory, prRef);
        if (!prInfo) continue;

        const prevState = thread.prInfo?.state;
        const prevCheckStatus = thread.prInfo?.checkStatus;
        const prevStatus = thread.status;

        const shouldAutoFixCi =
          project.autoFixCi === true &&
          prInfo.state === "OPEN" &&
          prInfo.checkStatus === "failing" &&
          prInfo.headSha !== undefined &&
          prInfo.headSha !== thread.lastCiAutoFixSha &&
          (thread.ciAutoFixAttempts ?? 0) < 2;

        const updated = await store.mutateThread(thread.id, (current) => {
          const transition = deriveThreadTransitionFromPr(
            current.status,
            prInfo,
            current.prNumber,
          );
          const nextStatus = shouldAutoFixCi
            ? "working"
            : (transition.nextStatus ?? current.status);
          const nextSubtitle = shouldAutoFixCi
            ? "Auto-fix de CI en curso"
            : (transition.subtitle ?? current.subtitle);
          const nextWaitingReason = shouldAutoFixCi
            ? undefined
            : transition.nextStatus !== undefined
              ? transition.waitingReason
              : current.waitingReason;
          const nextAttempts = shouldAutoFixCi
            ? (current.ciAutoFixAttempts ?? 0) + 1
            : current.ciAutoFixAttempts;
          const nextSha = shouldAutoFixCi ? prInfo.headSha : current.lastCiAutoFixSha;
          const changed =
            nextStatus !== current.status ||
            nextSubtitle !== current.subtitle ||
            nextWaitingReason !== current.waitingReason ||
            nextAttempts !== current.ciAutoFixAttempts ||
            nextSha !== current.lastCiAutoFixSha ||
            current.prInfo?.state !== prInfo.state ||
            current.prInfo?.checkStatus !== prInfo.checkStatus ||
            current.prInfo?.reviewDecision !== prInfo.reviewDecision ||
            current.prInfo?.mergeQueue !== prInfo.mergeQueue ||
            current.prInfo?.title !== prInfo.title ||
            current.prInfo?.headSha !== prInfo.headSha;
          return {
            ...current,
            status: nextStatus,
            subtitle: nextSubtitle,
            waitingReason: nextWaitingReason,
            ciAutoFixAttempts: nextAttempts,
            lastCiAutoFixSha: nextSha,
            prInfo,
            updatedAt: changed ? nowMs() : current.updatedAt,
          };
        });

        if (!updated) continue;

        let finalThread = updated;
        if (shouldAutoFixCi) {
          const prLabel =
            finalThread.prNumber !== undefined && Number.isFinite(finalThread.prNumber)
              ? `PR #${finalThread.prNumber}`
              : "PR";
          const checksList =
            prInfo.failingChecks && prInfo.failingChecks.length > 0
              ? prInfo.failingChecks.map((name) => `- ${name}`).join("\n")
              : "- (sin nombres de checks disponibles; revisa `gh pr checks`)";
          const fixPrompt = `Los checks de CI están fallando en ${prLabel}${prInfo.headSha ? ` (commit ${prInfo.headSha.slice(0, 7)})` : ""}:\n${checksList}\n\nInvestiga los fallos, corrige el código o los tests y haz push a la rama.`;
          try {
            markTurnStarted(finalThread.id);
            if (!finalThread.sessionID) {
              finalThread = await recreateWorkerSession(finalThread, project);
            }
            try {
              await ctx.session.prompt({
                sessionID: finalThread.sessionID,
                text: fixPrompt,
              });
            } catch {
              finalThread = await recreateWorkerSession(finalThread, project);
              await ctx.session.prompt({
                sessionID: finalThread.sessionID,
                text: fixPrompt,
              });
            }
          } catch {
            const reverted = await store.mutateThread(finalThread.id, (current) => ({
              ...current,
              status: "waiting_on_you",
              waitingReason: `CI fallando en ${prLabel}`,
              subtitle: "CI fallando",
              updatedAt: nowMs(),
            }));
            if (reverted) {
              finalThread = reverted;
            }
          }
        }

        updatedThreads.push(finalThread);

        if (finalThread.status === "resolved") {
          await clearCollisionsWithThread(project.id, [finalThread.id]);
        }

        const transition = deriveThreadTransitionFromPr(prevStatus, prInfo, finalThread.prNumber);
        const becameMerged =
          prInfo.state === "MERGED" && prevState !== "MERGED" && prevStatus !== "resolved";
        const becameFailing =
          prInfo.state === "OPEN" &&
          prInfo.checkStatus === "failing" &&
          prevCheckStatus !== "failing";

        if (
          (becameMerged || (becameFailing && finalThread.status === "waiting_on_you")) &&
          transition.notifyHeadline
        ) {
          notifications.push({ thread: finalThread, headline: transition.notifyHeadline });
        }
      }

      if (updatedThreads.length > 0) {
        await syncCoordinatorContext(project.id);
        const singleThreadID = updatedThreads.length === 1 ? updatedThreads[0]?.id : undefined;
        await emitChange(project.id, "pr_status_refreshed", singleThreadID);
        for (const notice of notifications) {
          await notifyCoordinator(project, notice.thread, notice.headline);
        }
        await drainProjectQueue(project.id);
      }

      return {
        updated: updatedThreads.length,
        threads: updatedThreads.map((item) => ({ ...item })),
      };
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
          description:
            "Launch a parallel background thread in the current project without cluttering this conversation",
          execute: async (invocation) => {
            const rawText = invocation.prompt.text.trim().replace(/^\/btw\b\s*/i, "").trim();
            const project = await store.findProjectBySession(invocation.sessionID);
            if (!project) {
              try {
                await ctx.session.synthetic({
                  sessionID: invocation.sessionID,
                  description: "/btw",
                  text: "Current session does not belong to an OpenCode Project.",
                  delivery: "queue",
                  resume: false,
                });
              } catch {
                // Ignore if session cannot receive synthetic notice.
              }
              return;
            }
            if (!rawText) {
              try {
                await ctx.session.synthetic({
                  sessionID: invocation.sessionID,
                  description: "/btw",
                  text: "Usage: /btw <task or question to run in a parallel thread>",
                  delivery: "queue",
                  resume: false,
                });
              } catch {
                // Ignore if session cannot receive synthetic notice.
              }
              return;
            }
            const firstLine = rawText.split(/\r?\n/)[0] ?? "";
            const title = firstLine.slice(0, 48).trim() || "Parallel task";
            await spawnThread({
              projectID: project.id,
              title,
              prompt: rawText,
            });
          },
        });

        editor.add({
          name: "fork",
          description:
            "Create a new thread in the current project from the summary/context of the current session",
          execute: async (invocation) => {
            const extraInstruction = invocation.prompt.text
              .trim()
              .replace(/^\/fork\b\s*/i, "")
              .trim();
            const project = await store.findProjectBySession(invocation.sessionID);
            if (!project) {
              try {
                await ctx.session.synthetic({
                  sessionID: invocation.sessionID,
                  description: "/fork",
                  text: "Current session does not belong to an OpenCode Project.",
                  delivery: "queue",
                  resume: false,
                });
              } catch {
                // Ignore if session cannot receive synthetic notice.
              }
              return;
            }

            const sourceThread = await store.findThreadBySession(invocation.sessionID);
            const contextMessages = await ctx.session
              .context({ sessionID: invocation.sessionID })
              .catch(() => []);
            const extracted = extractTimelineAndTodos(contextMessages);
            const recentMessages = extracted.messages.slice(-10);

            const sections: string[] = [
              sourceThread
                ? `Forked from thread "${sourceThread.title}" (${sourceThread.id}) in project "${project.name}".`
                : `Forked from coordinator session of project "${project.name}".`,
            ];
            if (sourceThread?.goal.trim()) {
              sections.push(`## Source Goal\n${sourceThread.goal.trim()}`);
            }
            if (sourceThread?.lastReportedSummary?.trim()) {
              sections.push(`## Latest Summary\n${sourceThread.lastReportedSummary.trim()}`);
            }
            if (recentMessages.length > 0) {
              const historyLines = recentMessages.map((msg) => {
                const body = msg.text.length > 600 ? `${msg.text.slice(0, 600)}...` : msg.text;
                return `- [${msg.role}] ${body}`;
              });
              sections.push(`## Recent Context\n${historyLines.join("\n")}`);
            }
            sections.push(
              `## Task\n${extraInstruction || "Continue and explore next steps from the forked context above."}`,
            );

            const titleSeed =
              (extraInstruction.split(/\r?\n/)[0] ?? "").trim() ||
              sourceThread?.title ||
              project.name;
            const title = `Fork: ${titleSeed.slice(0, 42).trim()}`;

            await spawnThread({
              projectID: project.id,
              title,
              prompt: sections.join("\n\n"),
              isolate: Boolean(sourceThread?.worktreeDirectory),
              model: sourceThread?.model,
            });
          },
        });
      });
      disposables.push(() => commandReg.dispose());
    }

    const rejectIfWorkerSession = async (
      toolName: string,
      sessionID: string,
    ): Promise<{ content: string } | undefined> => {
      if (!isCoordinatorOnlyTool(toolName)) return undefined;
      const workerThread = await store.findThreadBySession(sessionID);
      if (!workerThread) return undefined;
      return {
        content: `Tool "${toolName}" is restricted to the Project Coordinator and cannot be called by worker thread "${workerThread.title}" (${workerThread.id}).`,
      };
    };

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
            tier: {
              type: "string",
              enum: ["fast", "standard", "heavy"],
              description: "Optional model tier (fast, standard, heavy) configured in the project",
            },
            dependsOn: {
              type: "array",
              items: { type: "string" },
              description:
                "Optional threadIDs that must reach idle, ready_for_review, or resolved before this thread starts",
            },
          },
          required: ["title", "prompt"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const denied = await rejectIfWorkerSession("project_spawn_thread", context.sessionID);
          if (denied) return denied;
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
            tier: parseModelTier(readString(rawInput, "tier")),
            dependsOn: readStringArray(rawInput, "dependsOn"),
            launchedByMessageID: context.messageID,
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
                tier: thread.tier ?? null,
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
        execute: async (rawInput, context) => {
          const denied = await rejectIfWorkerSession("project_send_to_thread", context.sessionID);
          if (denied) return denied;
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
          let sessionMissing = !thread.sessionID;
          let messages: Awaited<ReturnType<Plugin.Context["session"]["context"]>> = [];
          if (!sessionMissing) {
            try {
              messages = await ctx.session.context({ sessionID: thread.sessionID });
            } catch {
              sessionMissing = true;
            }
          }
          const rawLimit = readNumber(rawInput, "limit");
          const safeLimit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : 6;
          const max = Math.max(1, Math.min(20, Math.floor(safeLimit)));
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
              updatedAt: nowMs(),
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

          if (updated.status !== "working") {
            await clearCollisionsWithThread(updated.projectID, [updated.id]);
            await drainProjectQueue(updated.projectID);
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
        execute: async (rawInput, context) => {
          const denied = await rejectIfWorkerSession("project_resolve_thread", context.sessionID);
          if (denied) return denied;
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
            snoozedUntil: undefined,
            snoozeNote: undefined,
            rateLimitedUntil: undefined,
            worktreeDirectory: removedWorktree ? undefined : current.worktreeDirectory,
            updatedAt: nowMs(),
          }));
          if (!updated) return { content: `Thread ${threadID} not found.` };
          await clearCollisionsWithThread(updated.projectID, [updated.id]);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_resolved", updated.id);
          await drainProjectQueue(updated.projectID);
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
                enum: [
                  "waiting_on_you",
                  "ready_for_review",
                  "working",
                  "landing",
                  "queued",
                  "snoozed",
                  "idle",
                  "resolved",
                ],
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
          const denied = await rejectIfWorkerSession("project_cleanup_threads", context.sessionID);
          if (denied) return denied;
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
            updatedAt: nowMs(),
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
          const safePath = await resolveSafeArtifactPath(project.directory, artifactPath);
          if ("error" in safePath) {
            return { content: `Invalid artifact path: ${safePath.error}` };
          }
          const now = nowMs();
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

      editor.add({
        name: "project_ask_decision",
        description:
          "Ask the user for a quick structured decision using a form with clear selectable options.",
        input: {
          type: "object",
          properties: {
            title: { type: "string", description: "Short form title" },
            question: { type: "string", description: "Question or prompt for the decision" },
            options: {
              type: "array",
              minItems: 1,
              description: "Selectable choices as strings or { value, label, description } objects",
              items: {
                anyOf: [
                  { type: "string" },
                  {
                    type: "object",
                    properties: {
                      value: { type: "string" },
                      label: { type: "string" },
                      description: { type: "string" },
                    },
                    required: ["label"],
                    additionalProperties: false,
                  },
                ],
              },
            },
          },
          required: ["title", "question", "options"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const title = readString(rawInput, "title")?.trim();
          const question = readString(rawInput, "question")?.trim();
          const parsedOptions = parseDecisionOptions(prop(rawInput, "options"));
          if (!title || !question || parsedOptions.length === 0) {
            return { content: "title, question, and at least one option are required." };
          }
          const createForm = ctx.session.form.create;
          if (!createForm) {
            return { content: "Structured forms are not supported in this host." };
          }
          try {
            const form = await createForm({
              sessionID: context.sessionID,
              title,
              metadata: {
                source: "opencode-projects",
                kind: "decision",
              },
              fields: [
                {
                  key: "decision",
                  title: question,
                  required: true,
                  type: "string",
                  options: parsedOptions,
                  custom: true,
                },
              ],
            });
            const thread = await store.findThreadBySession(context.sessionID);
            if (thread) {
              await emitChange(thread.projectID, "form_created", thread.id);
            } else {
              const project = await store.findProjectBySession(context.sessionID);
              if (project) {
                await emitChange(project.id, "form_created");
              }
            }
            return {
              content: JSON.stringify(
                {
                  formID: form.id,
                  title: form.title,
                  question,
                  options: parsedOptions,
                },
                null,
                2,
              ),
            };
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { content: `Failed to create decision form: ${reason}` };
          }
        },
      });

      editor.add({
        name: "project_message_project",
        description:
          "Send a synthetic coordination message to another project's Coordinator when cross-project messaging is allowed on both projects.",
        input: {
          type: "object",
          properties: {
            targetProjectNameOrID: {
              type: "string",
              description: "Target project ID or exact project name",
            },
            message: {
              type: "string",
              description: "Message content to deliver to the target project's Coordinator",
            },
          },
          required: ["targetProjectNameOrID", "message"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const denied = await rejectIfWorkerSession("project_message_project", context.sessionID);
          if (denied) return denied;
          const targetRef = readString(rawInput, "targetProjectNameOrID")?.trim();
          const message = readString(rawInput, "message")?.trim();
          if (!targetRef || !message) {
            return { content: "targetProjectNameOrID and message are required." };
          }
          const sourceProject = await store.findProjectBySession(context.sessionID);
          if (!sourceProject) {
            return { content: "Current session does not belong to a project." };
          }
          if (sourceProject.allowCrossProjectMessaging === false) {
            return {
              content: `Project "${sourceProject.name}" has cross-project messaging disabled.`,
            };
          }

          const allProjects = await store.listProjects();
          const lowerTarget = targetRef.toLowerCase();
          const targetProject =
            allProjects.find((item) => item.id === targetRef) ??
            allProjects.find((item) => item.name.trim().toLowerCase() === lowerTarget);
          if (!targetProject) {
            return { content: `Target project "${targetRef}" not found.` };
          }
          if (targetProject.id === sourceProject.id) {
            return { content: "Target project must be a different project." };
          }
          if (targetProject.allowCrossProjectMessaging === false) {
            return {
              content: `Target project "${targetProject.name}" has cross-project messaging disabled.`,
            };
          }

          const loopCheck = crossProjectLoopGuard.checkAndRecord(
            sourceProject.id,
            targetProject.id,
            nowMs(),
          );
          if (!loopCheck.allowed) {
            return {
              content: `Cross-project message blocked: ${loopCheck.reason}`,
            };
          }

          try {
            await ctx.session.synthetic({
              sessionID: targetProject.coordinatorSessionID,
              description: `⇄ Mensaje desde ${sourceProject.name}`,
              text: [
                `⇄ Cross-project message from "${sourceProject.name}" (${sourceProject.id}):`,
                "",
                message,
              ].join("\n"),
              metadata: {
                source: "opencode-projects",
                kind: "cross_project_message",
                fromProjectID: sourceProject.id,
                fromProjectName: sourceProject.name,
                toProjectID: targetProject.id,
                fromSessionID: context.sessionID,
              },
              delivery: "queue",
              resume: true,
            });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return {
              content: `Failed to deliver cross-project message to "${targetProject.name}": ${reason}`,
            };
          }

          await store.mutateProject(targetProject.id, (current) => ({
            ...current,
            updatedAt: nowMs(),
          }));
          await syncCoordinatorContext(targetProject.id);
          await syncCoordinatorContext(sourceProject.id);
          await emitChange(targetProject.id, "cross_project_message");
          return {
            content: `Sent cross-project message from "${sourceProject.name}" to "${targetProject.name}" (${targetProject.id}).`,
          };
        },
      });

      editor.add({
        name: "project_schedule_task",
        description:
          "Schedule a recurring or timed automation task for the current project.",
        input: {
          type: "object",
          properties: {
            name: { type: "string", description: "Short name for the scheduled task" },
            prompt: { type: "string", description: "Prompt to execute on schedule" },
            schedule: {
              type: "string",
              description: "Cron expression (e.g. '0 9 * * 1-5'), interval (e.g. '1h', 'every 30m'), or ISO timestamp",
            },
          },
          required: ["name", "prompt", "schedule"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const denied = await rejectIfWorkerSession("project_schedule_task", context.sessionID);
          if (denied) return denied;
          const name = readString(rawInput, "name")?.trim();
          const prompt = readString(rawInput, "prompt")?.trim();
          const schedule = readString(rawInput, "schedule")?.trim();
          if (!name || !prompt || !schedule) {
            return { content: "name, prompt, and schedule are required." };
          }
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) {
            return { content: "Current session does not belong to a project." };
          }
          try {
            const automation = await createProjectAutomation({
              project,
              name,
              prompt,
              schedule,
            });
            return { content: JSON.stringify(automation, null, 2) };
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { content: `Failed to schedule task: ${reason}` };
          }
        },
      });

      editor.add({
        name: "project_snooze_thread",
        description:
          "Snooze a thread for a number of minutes and wake it with a reminder for the Coordinator when the timer expires.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string", description: "Target thread ID to snooze" },
            durationMinutes: {
              type: "number",
              description: "Minutes until the reminder wakes the thread",
            },
            note: { type: "string", description: "Optional reminder note" },
          },
          required: ["threadID", "durationMinutes"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const denied = await rejectIfWorkerSession("project_snooze_thread", context.sessionID);
          if (denied) return denied;
          const threadID = readString(rawInput, "threadID")?.trim();
          const durationMinutes = readNumber(rawInput, "durationMinutes");
          const note = readString(rawInput, "note");
          if (!threadID) return { content: "threadID is required." };
          if (durationMinutes === undefined || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
            return { content: "durationMinutes must be a positive number." };
          }
          const updated = await snoozeThread({ threadID, durationMinutes, note });
          if (!updated) return { content: `Thread ${threadID} not found.` };
          return { content: JSON.stringify(updated, null, 2) };
        },
      });

      editor.add({
        name: "project_workspace_overview",
        description:
          "Return Mission Control overview across all projects in the workspace, including thread counts and threads needing attention.",
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execute: async () => {
          const overview = await buildWorkspaceOverview();
          return { content: JSON.stringify(overview, null, 2) };
        },
      });
    });
    disposables.push(() => toolReg.dispose());

    const toolBeforeReg = await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool.startsWith("project_")) return;
      if (!event.sessionID) return;
      const found = await store.findThreadBySession(event.sessionID);
      if (!found) return;
      if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;

      const isEditTool = event.tool === "edit" || event.tool === "write" || event.tool === "patch";
      const rawPath = readString(event.input, "path") ?? readString(event.input, "filePath");
      let normalizedPath: string | undefined;
      let collisionWarning: FileCollisionWarning | undefined;

      if (isEditTool && rawPath && rawPath.trim()) {
        const effectiveDir = found.worktreeDirectory ?? found.directory;
        normalizedPath = normalizeRepoFilePath(rawPath, effectiveDir);
        if (normalizedPath) {
          const siblings = await store.listThreads(found.projectID);
          const colliding = findFileCollision(found, normalizedPath, siblings);
          if (colliding) {
            collisionWarning = {
              filePath: normalizedPath,
              otherThreadID: colliding.id,
              otherThreadTitle: colliding.title,
              detectedAt: nowMs(),
            };
          }
        }
      }

      const activitySubtitle = summarizeToolActivity(event.tool, event.input);
      const nextSubtitle = collisionWarning
        ? `⚠ Colisión en ${shortPath(collisionWarning.filePath)} con ${collisionWarning.otherThreadTitle}`.slice(
            0,
            120,
          )
        : activitySubtitle;

      if (!normalizedPath && !nextSubtitle) return;

      const hadCollisionsBefore = (found.collisions?.length ?? 0) > 0;
      const updated = await store.mutateThread(found.id, (current) => {
        let nextTouched = current.touchedFiles;
        let touchedChanged = false;
        if (normalizedPath) {
          const prev = current.touchedFiles ?? [];
          const filtered = prev.filter((item) => item !== normalizedPath);
          const candidateTouched = [...filtered, normalizedPath].slice(-MAX_TOUCHED_FILES);
          nextTouched = candidateTouched;
          touchedChanged =
            prev.length !== candidateTouched.length ||
            prev.some((item, idx) => item !== candidateTouched[idx]);
        }

        let nextCollisions = current.collisions;
        let collisionsChanged = false;
        if (collisionWarning) {
          const prev = current.collisions ?? [];
          const filtered = prev.filter(
            (item) =>
              !(
                item.filePath === collisionWarning.filePath &&
                item.otherThreadID === collisionWarning.otherThreadID
              ),
          );
          nextCollisions = [...filtered, collisionWarning].slice(-20);
          collisionsChanged = true;
        }

        const resolvedSubtitle = nextSubtitle ?? current.subtitle;
        const subtitleChanged = resolvedSubtitle !== current.subtitle;
        const rateLimitCleared = current.rateLimitedUntil !== undefined;

        if (!touchedChanged && !collisionsChanged && !subtitleChanged && !rateLimitCleared) {
          return undefined;
        }

        return {
          ...current,
          status: current.status === "waiting_on_you" ? "waiting_on_you" : "working",
          subtitle: resolvedSubtitle,
          ...(nextTouched !== undefined ? { touchedFiles: nextTouched } : {}),
          ...(nextCollisions !== undefined ? { collisions: nextCollisions } : {}),
          rateLimitedUntil: undefined,
          updatedAt: nowMs(),
        };
      });
      if (!updated) return;
      stepStartedAtByThread.set(updated.id, updated.updatedAt);
      await emitChange(
        updated.projectID,
        collisionWarning ? "thread_file_collision" : "thread_activity",
        updated.id,
      );
      if (collisionWarning && !hadCollisionsBefore) {
        const project = await store.getProject(updated.projectID);
        if (project) {
          await notifyCoordinator(
            project,
            updated,
            `⚠ Colisión en ${shortPath(collisionWarning.filePath)} con "${collisionWarning.otherThreadTitle}" (${collisionWarning.otherThreadID})`,
          );
        }
      }
    });
    disposables.push(() => toolBeforeReg.dispose());

    if (ctx.session.hook) {
      const retryHookReg = await ctx.session.hook("retry", async (event) => {
        if (!event.sessionID) return;
        const found = await store.findThreadBySession(event.sessionID);
        if (!found) return;
        if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;
        if (!isRateLimitError(event.error)) return;
        const decisionDelay =
          event.decision.retry && Number.isFinite(event.decision.delay)
            ? Math.max(0, event.decision.delay)
            : undefined;
        const retryAfterDelay =
          event.error.retryAfterMs !== undefined && Number.isFinite(event.error.retryAfterMs)
            ? Math.max(0, event.error.retryAfterMs)
            : undefined;
        const delayMs = decisionDelay ?? retryAfterDelay ?? DEFAULT_RATE_LIMIT_DELAY_MS;
        const now = nowMs();
        const rateLimitedUntil = now + delayMs;
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status !== "working") return undefined;
          return {
            ...current,
            rateLimitedUntil,
            subtitle: "Esperando reset de cuota (429)",
            updatedAt: now,
          };
        });
        if (!updated) return;
        await emitChange(updated.projectID, "thread_rate_limited", updated.id);
        if (rateLimitedUntil > now) {
          await drainProjectQueue(updated.projectID);
        }
      });
      disposables.push(() => retryHookReg.dispose());
    }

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
          updatedAt: nowMs(),
        };
      });
      if (!updated) return;
      await syncCoordinatorContext(updated.projectID);
      await emitChange(updated.projectID, "thread_pr_detected", updated.id);
    });
    disposables.push(() => toolAfterReg.dispose());

    const rpcReg = await ctx.rpc.register(
      ProjectsRpc,
      wrapSanitizedRpcHandlers({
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
        const rawModelTiers = prop(rawInput, "modelTiers");
        const allowCrossProjectMessaging = readBool(rawInput, "allowCrossProjectMessaging");
        const maxConcurrentRaw = readNumber(rawInput, "maxConcurrentThreads");
        const verifyCommandInput = readString(rawInput, "verifyCommand");
        const verifyTimeoutRaw = readNumber(rawInput, "verifyTimeoutMs");
        const autoFixCi = readBool(rawInput, "autoFixCi");
        const autoEscalateTier = readBool(rawInput, "autoEscalateTier");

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
          const nextModelTiers =
            rawModelTiers === undefined
              ? project.modelTiers
              : mergeProjectModelTiers(project.modelTiers, rawModelTiers);
          const nextAllowCrossProjectMessaging =
            allowCrossProjectMessaging !== undefined
              ? allowCrossProjectMessaging
              : project.allowCrossProjectMessaging;
          const nextMaxConcurrentThreads =
            maxConcurrentRaw === undefined
              ? project.maxConcurrentThreads
              : Number.isFinite(maxConcurrentRaw) && maxConcurrentRaw > 0
                ? Math.floor(maxConcurrentRaw)
                : undefined;
          const nextVerifyCommand =
            verifyCommandInput === undefined
              ? project.verifyCommand
              : verifyCommandInput.trim() === ""
                ? undefined
                : verifyCommandInput.trim();
          const nextVerifyTimeoutMs =
            verifyTimeoutRaw === undefined
              ? project.verifyTimeoutMs
              : Number.isFinite(verifyTimeoutRaw) && verifyTimeoutRaw > 0
                ? Math.floor(verifyTimeoutRaw)
                : undefined;
          const nextAutoFixCi = autoFixCi !== undefined ? autoFixCi : project.autoFixCi;
          const nextAutoEscalateTier =
            autoEscalateTier !== undefined ? autoEscalateTier : project.autoEscalateTier;
          return {
            ...project,
            name: name !== undefined ? name.trim() || project.name : project.name,
            goal: goal !== undefined ? goal.trim() : project.goal,
            instructions: instructions !== undefined ? instructions.trim() : project.instructions,
            pinned: pinned ?? project.pinned,
            paused: paused ?? project.paused,
            maxConcurrentThreads: nextMaxConcurrentThreads,
            coordinatorModel: nextCoordinatorModel,
            threadModel: nextThreadModel,
            modelTiers: nextModelTiers,
            allowCrossProjectMessaging: nextAllowCrossProjectMessaging,
            verifyCommand: nextVerifyCommand,
            verifyTimeoutMs: nextVerifyTimeoutMs,
            autoFixCi: nextAutoFixCi,
            autoEscalateTier: nextAutoEscalateTier,
            updatedAt: nowMs(),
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
        if (maxConcurrentRaw !== undefined || paused === false) {
          await drainProjectQueue(updated.id);
        }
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
          tier: parseModelTier(readString(rawInput, "tier")),
          dependsOn: readStringArray(rawInput, "dependsOn"),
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
        if (thread.sessionID) {
          try {
            const res = await ctx.session.interrupt({ sessionID: thread.sessionID, resume: false });
            interrupted = res.interrupted;
          } catch {
            // Session may no longer exist; still mark thread idle cleanly.
          }
        }
        const updated = await store.mutateThread(threadID, (current) => ({
          ...current,
          status: "idle",
          subtitle: "Detenido",
          waitingReason: undefined,
          snoozedUntil: undefined,
          snoozeNote: undefined,
          rateLimitedUntil: undefined,
          updatedAt: nowMs(),
        }));
        if (updated) {
          await clearCollisionsWithThread(updated.projectID, [updated.id]);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_stopped", updated.id);
          await drainProjectQueue(updated.projectID);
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
            ...(status !== "snoozed" ? { snoozedUntil: undefined, snoozeNote: undefined } : {}),
            ...(status !== "working" ? { rateLimitedUntil: undefined } : {}),
            updatedAt: nowMs(),
          };
        });
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        if (updated.status === "working") {
          stepStartedAtByThread.set(updated.id, updated.updatedAt);
        }
        if (updated.status !== "working") {
          await clearCollisionsWithThread(updated.projectID, [updated.id]);
        }
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_status_changed", updated.id);
        if (updated.status !== "working") {
          await drainProjectQueue(updated.projectID);
        }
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
            updatedAt: nowMs(),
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
        if (thread.sessionID) {
          try {
            await ctx.session.switchModel({
              sessionID: thread.sessionID,
              model: parsed,
            });
          } catch {
            // Session may not exist yet or may have been deleted; persist selection on the thread anyway.
          }
        }

        const updated = await store.mutateThread(thread.id, (current) => ({
          ...current,
          model: canonicalModel,
          updatedAt: nowMs(),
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
          updatedAt: nowMs(),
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

        const rawLimit = readNumber(rawInput, "limit");
        const safeRawLimit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : 20;
        const limit = Math.max(1, Math.min(100, Math.floor(safeRawLimit)));

        let sessionInfo: Awaited<ReturnType<Plugin.Context["session"]["get"]>> | undefined;
        let sessionMissing = !thread.sessionID;
        if (!sessionMissing) {
          try {
            sessionInfo = await ctx.session.get({ sessionID: thread.sessionID });
          } catch {
            sessionMissing = true;
          }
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

        const now = nowMs();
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

        const now = nowMs();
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

        const now = nowMs();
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
      getProjectUsage: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const snapshot = await store.getSnapshot(projectID);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID });
        }

        const readSessionUsage = async (
          sessionID: string,
          fallback?: TokenCostSummary,
        ): Promise<TokenCostSummary> => {
          try {
            const messages = await ctx.session.context({ sessionID });
            return summarizeContextUsage(messages);
          } catch {
            return fallback ?? { inputTokens: 0, outputTokens: 0, costUsd: 0 };
          }
        };

        const coordinator = await readSessionUsage(snapshot.project.coordinatorSessionID);
        const threads = await Promise.all(
          snapshot.threads.map(async (thread) => {
            const usage = await readSessionUsage(thread.sessionID, thread.usage);
            return {
              threadID: thread.id,
              title: thread.title,
              model: thread.model ?? null,
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              costUsd: usage.costUsd,
            };
          }),
        );

        let totalInputTokens = coordinator.inputTokens;
        let totalOutputTokens = coordinator.outputTokens;
        let totalCostUsd = coordinator.costUsd;
        for (const item of threads) {
          totalInputTokens += item.inputTokens;
          totalOutputTokens += item.outputTokens;
          totalCostUsd += item.costUsd;
        }

        return {
          projectID: snapshot.project.id,
          totalInputTokens,
          totalOutputTokens,
          totalCostUsd,
          coordinator: { ...coordinator },
          threads,
        };
      },
      addContextItem: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const kind = parseContextKind(readString(rawInput, "kind"));
        const label = readString(rawInput, "label")?.trim() ?? "";
        const target = readString(rawInput, "target")?.trim() ?? "";
        if (!kind || !label || !target) {
          return context.error("invalid_input", "kind, label, and target are required", {
            reason: "invalid_context_item",
          });
        }
        const item: ContextItem = {
          id: makeId("ctx"),
          kind,
          label,
          target,
          addedAt: nowMs(),
        };
        const updated = await store.addContextItem(projectID, item);
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "context_item_added");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      removeContextItem: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const itemID = readString(rawInput, "itemID")?.trim() ?? "";
        const updated = await store.removeContextItem(projectID, itemID);
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "context_item_removed");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      listAutomations: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) {
          return context.error("not_found", "Project not found", { projectID });
        }
        const automationApi = ctx.experimental?.automation;
        if (!automationApi) {
          return { automations: [], supported: false };
        }
        try {
          const all = await automationApi.list({ directory: project.directory });
          const automations = all
            .filter((item) => belongsToProject(item, project))
            .map((item) => ({ ...toProjectAutomationInfo(item, project.id) }));
          return { automations, supported: true };
        } catch {
          return { automations: [], supported: false };
        }
      },
      createAutomation: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) {
          return context.error("not_found", "Project not found", { projectID });
        }
        const name = readString(rawInput, "name")?.trim() ?? "";
        const prompt = readString(rawInput, "prompt")?.trim() ?? "";
        const schedule = readString(rawInput, "schedule")?.trim() ?? "";
        if (!name || !prompt || !schedule) {
          return context.error("invalid_input", "name, prompt, and schedule are required", {
            reason: "missing_required_fields",
          });
        }
        try {
          const automation = await createProjectAutomation({ project, name, prompt, schedule });
          return { automation: { ...automation } };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return context.error("unavailable", reason, { reason: "automation_create_failed" });
        }
      },
      deleteAutomation: async (rawInput) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const automationID = readString(rawInput, "automationID")?.trim() ?? "";
        const automationApi = ctx.experimental?.automation;
        if (!automationApi || !automationID) {
          return { deleted: false };
        }
        try {
          await automationApi.delete({ automationID });
          if (projectID) {
            await emitChange(projectID, "automation_deleted");
          }
          return { deleted: true };
        } catch {
          return { deleted: false };
        }
      },
      refreshPrStatus: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const threadID = readString(rawInput, "threadID")?.trim() || undefined;
        const result = await refreshProjectPrStatus(projectID, threadID);
        if (!result) {
          return context.error("not_found", "Project not found", { projectID });
        }
        return result;
      },
      moveSessionToProject: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID")?.trim() ?? "";
        const sessionID = readString(rawInput, "sessionID")?.trim() ?? "";
        const requestedTitle = readString(rawInput, "title")?.trim();
        if (!projectID || !sessionID) {
          return context.error("invalid_input", "projectID and sessionID are required", {
            reason: "missing_required_fields",
          });
        }

        const project = await store.getProject(projectID);
        if (!project) {
          return context.error("not_found", "Project not found", { projectID });
        }

        if (project.coordinatorSessionID === sessionID) {
          return context.error("invalid_input", "Session is already this project's coordinator", {
            reason: "session_is_coordinator",
          });
        }

        const existingThread = await store.findThreadBySession(sessionID);
        if (existingThread && existingThread.projectID === project.id) {
          return { thread: { ...existingThread } };
        }

        const existingProject = await store.findProjectBySession(sessionID);
        if (existingProject && existingProject.coordinatorSessionID === sessionID) {
          return context.error("invalid_input", "Session is another project's coordinator", {
            reason: "session_is_coordinator",
          });
        }

        if (existingThread) {
          const previousProjectID = existingThread.projectID;
          const moved = await store.mutateThread(existingThread.id, (current) => ({
            ...current,
            projectID: project.id,
            ...(requestedTitle ? { title: requestedTitle } : {}),
            updatedAt: nowMs(),
          }));
          if (!moved) {
            return context.error("not_found", "Session not found", { sessionID });
          }
          await clearCollisionsWithThread(previousProjectID, [moved.id]);
          await syncWorkerContext(project, moved);
          await syncCoordinatorContext(previousProjectID);
          await syncCoordinatorContext(project.id);
          await emitChange(previousProjectID, "thread_moved_out", moved.id);
          await emitChange(project.id, "thread_moved_in", moved.id);
          await drainProjectQueue(previousProjectID);
          return { thread: { ...moved } };
        }

        let sessionInfo;
        try {
          sessionInfo = await ctx.session.get({ sessionID });
        } catch {
          return context.error("not_found", "Session not found", { sessionID });
        }

        const sessionTitle = readString(sessionInfo, "title")?.trim() ?? "";
        const title = requestedTitle || sessionTitle || `Sesión ${sessionID.slice(0, 8)}`;
        const model = formatModelRef(sessionInfo.model);
        const now = nowMs();
        const thread: ThreadRecord = {
          id: makeId("thr"),
          projectID: project.id,
          sessionID,
          title,
          goal: title,
          status: "idle",
          subtitle: "Sesión movida al proyecto",
          directory: sessionInfo.location.directory || project.directory,
          ...(model ? { model } : {}),
          createdAt: now,
          updatedAt: now,
        };

        await store.saveThread(thread);
        await store.mutateProject(project.id, (current) => ({
          ...current,
          updatedAt: now,
        }));
        await syncWorkerContext(project, thread);
        await syncCoordinatorContext(project.id);
        await emitChange(project.id, "thread_moved_in", thread.id);
        return { thread: { ...thread } };
      },
      getWorkspaceOverview: async () => {
        const overview = await buildWorkspaceOverview();
        return {
          totalProjects: overview.totalProjects,
          totalWorking: overview.totalWorking,
          totalWaiting: overview.totalWaiting,
          totalReview: overview.totalReview,
          totalQueued: overview.totalQueued,
          totalSnoozed: overview.totalSnoozed,
          projects: overview.projects.map((item) => ({ ...item })),
          attentionThreads: overview.attentionThreads.map((item) => ({ ...item })),
        };
      },
      snoozeThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const durationMinutes = readNumber(rawInput, "durationMinutes");
        const note = readString(rawInput, "note");
        if (durationMinutes === undefined || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
          return context.error("invalid_input", "durationMinutes must be a positive number", {
            reason: "invalid_duration",
          });
        }
        const updated = await snoozeThread({ threadID, durationMinutes, note });
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        return { thread: { ...updated } };
      },
      unsnoozeThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const updated = await unsnoozeThread(threadID);
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        return { thread: { ...updated } };
      },
      readArtifactContent: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const artifactID = readString(rawInput, "artifactID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) {
          return context.error("not_found", "Project not found", { projectID });
        }
        const artifact = project.artifacts.find((item) => item.id === artifactID);
        if (!artifact) {
          return context.error("not_found", "Artifact not found", { projectID, artifactID });
        }
        const safePath = await resolveSafeArtifactPath(project.directory, artifact.path);
        if ("error" in safePath) {
          return {
            artifact: { ...artifact },
            content: "",
            truncated: false,
            missing: true,
          };
        }

        let handle: fs.FileHandle | undefined;
        try {
          handle = await fs.open(safePath.resolvedPath, "r");
          const stat = await handle.stat();
          const totalBytes = stat.size;
          const bytesToRead = Math.min(totalBytes, MAX_ARTIFACT_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
          const content = buffer.subarray(0, bytesRead).toString("utf8");
          return {
            artifact: { ...artifact },
            content,
            truncated: totalBytes > MAX_ARTIFACT_BYTES,
            missing: false,
          };
        } catch {
          return {
            artifact: { ...artifact },
            content: "",
            truncated: false,
            missing: true,
          };
        } finally {
          await handle?.close().catch(() => undefined);
        }
      },
      exportProjectHandoff: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const snapshot = await store.getSnapshot(projectID);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID });
        }
        const markdown = buildProjectHandoffMarkdown(snapshot.project, snapshot.threads);
        const suggestedFilename = `HANDOFF-${slugify(snapshot.project.name)}.md`;
        return { markdown, suggestedFilename };
      },
      resolveCollision: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID")?.trim() ?? "";
        const action = readString(rawInput, "action")?.trim();
        const otherThreadID = readString(rawInput, "otherThreadID")?.trim() || undefined;
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        if (action !== "wait" && action !== "isolate" && action !== "dismiss") {
          return context.error("invalid_input", "action must be wait, isolate, or dismiss", {
            reason: "invalid_action",
          });
        }

        if (action === "dismiss") {
          const updated = await store.mutateThread(thread.id, (current) => {
            const existing = current.collisions ?? [];
            const remaining = otherThreadID
              ? existing.filter((item) => item.otherThreadID !== otherThreadID)
              : [];
            return {
              ...current,
              collisions: remaining.length > 0 ? remaining : undefined,
              updatedAt: nowMs(),
            };
          });
          if (!updated) {
            return context.error("not_found", "Thread not found", { threadID });
          }
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "collision_resolved", updated.id);
          return { thread: { ...updated } };
        }

        if (action === "wait") {
          const depID = otherThreadID ?? thread.collisions?.[0]?.otherThreadID;
          if (!depID) {
            return context.error(
              "invalid_input",
              "otherThreadID is required for wait action when thread has no active collision",
              { reason: "missing_other_thread" },
            );
          }
          if (depID === thread.id) {
            return context.error("invalid_input", "Thread cannot wait on itself", {
              reason: "self_dependency",
            });
          }
          const projectThreads = await store.listThreads(thread.projectID);
          if (wouldCreateDependencyCycle(thread.id, depID, projectThreads)) {
            return context.error(
              "invalid_input",
              "Adding this dependency would create a dependency cycle",
              { reason: "dependency_cycle" },
            );
          }

          if (thread.sessionID) {
            try {
              await ctx.session.interrupt({ sessionID: thread.sessionID, resume: false });
            } catch {
              // Session may not be active or may be missing.
            }
          }

          const updated = await store.mutateThread(thread.id, (current) => {
            const nextDeps = new Set<string>(current.dependsOn ?? []);
            nextDeps.add(depID);
            const remainingCollisions = (current.collisions ?? []).filter(
              (item) => item.otherThreadID !== depID,
            );
            return {
              ...current,
              status: "queued",
              subtitle: "Esperando fin de hilo en colisión",
              waitingReason: undefined,
              rateLimitedUntil: undefined,
              dependsOn: [...nextDeps],
              collisions: remainingCollisions.length > 0 ? remainingCollisions : undefined,
              updatedAt: nowMs(),
            };
          });
          if (!updated) {
            return context.error("not_found", "Thread not found", { threadID });
          }
          await clearCollisionsWithThread(updated.projectID, [updated.id]);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "collision_resolved", updated.id);
          await drainProjectQueue(updated.projectID);
          const latest = (await store.getThread(updated.id)) ?? updated;
          return { thread: { ...latest } };
        }

        const project = await store.getProject(thread.projectID);
        const repoDir = project?.directory ?? thread.directory;
        const worktreeName = `${slugify(thread.title)}-${crypto.randomBytes(2).toString("hex")}`;
        const worktreeBranch = thread.branch?.trim() || `thread/${worktreeName}`;
        let worktreeDirectory: string;
        try {
          worktreeDirectory = await createGitWorktree(repoDir, worktreeName, worktreeBranch);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return context.error("invalid_input", `Failed to create git worktree: ${reason}`, {
            reason: "worktree_create_failed",
          });
        }

        const updated = await store.mutateThread(thread.id, (current) => ({
          ...current,
          worktreeDirectory,
          branch: worktreeBranch,
          isolate: true,
          collisions: undefined,
          subtitle: "Aislado en worktree",
          updatedAt: nowMs(),
        }));
        if (!updated) {
          return context.error("not_found", "Thread not found", { threadID });
        }

        if (updated.sessionID) {
          if (ctx.session.move) {
            try {
              await ctx.session.move({
                sessionID: updated.sessionID,
                directory: worktreeDirectory,
              });
            } catch {
              // Ignore if session move fails; worktreeDirectory is still persisted and thread notified.
            }
          }
          if (project) {
            await syncWorkerContext(project, updated);
          }
          try {
            await ctx.session.synthetic({
              sessionID: updated.sessionID,
              description: "Worktree aislado",
              text: `Este hilo se ha aislado en un nuevo git worktree para resolver una colisión de archivos:\n- Directorio: ${worktreeDirectory}\n- Rama: ${worktreeBranch}\nContinúa tus ediciones dentro de ese directorio.`,
              delivery: "queue",
              resume: false,
            });
          } catch {
            // Ignore if session cannot receive synthetic notice.
          }
        }

        await clearCollisionsWithThread(updated.projectID, [updated.id]);
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "collision_resolved", updated.id);
        return { thread: { ...updated } };
      },
      }),
    );
    disposables.push(() => rpcReg.dispose());

    const handleEvent = async (event: { readonly type: string }): Promise<void> => {
      const sessionID = extractSessionID(event);
      if (!sessionID) return;
      const found = await store.findThreadBySession(sessionID);
      if (!found) return;
      if (!isSameDir(ctx.location.directory, found.worktreeDirectory ?? found.directory)) return;

      if (event.type === "session.execution.started") {
        const now = nowMs();
        markTurnStarted(found.id, now);
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status === "working" && current.rateLimitedUntil === undefined) return undefined;
          return {
            ...current,
            status: "working",
            waitingReason: undefined,
            rateLimitedUntil: undefined,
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
          updatedAt: nowMs(),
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
        const now = nowMs();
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
        const freshFailed = await store.getThread(found.id);
        if (
          !freshFailed ||
          freshFailed.status === "resolved" ||
          freshFailed.status === "queued" ||
          freshFailed.status === "snoozed"
        ) {
          return;
        }
        const project = await store.getProject(freshFailed.projectID);
        const currentEscalations = freshFailed.escalationCount ?? 0;
        const nextConfig =
          project &&
          !project.paused &&
          project.autoEscalateTier !== false &&
          currentEscalations < 2
            ? findNextConfiguredEscalationTier(project, freshFailed.tier)
            : undefined;

        if (project && nextConfig !== undefined) {
          const nextTier = nextConfig.tier;
          const nextModelRef = nextConfig.model;
          const canonicalModel = formatModelRef(nextModelRef);
          let escalatedOk = false;
          try {
            await ctx.session.switchModel({
              sessionID: freshFailed.sessionID,
              model: nextModelRef,
            });
            const now = nowMs();
            const escalated = await store.mutateThread(freshFailed.id, (current) => {
              if (
                current.status === "resolved" ||
                current.status === "queued" ||
                current.status === "snoozed" ||
                (current.escalationCount ?? 0) >= 2 ||
                current.tier !== freshFailed.tier
              ) {
                return undefined;
              }
              return {
                ...current,
                status: "working",
                tier: nextTier,
                model: canonicalModel ?? current.model,
                escalationCount: (current.escalationCount ?? 0) + 1,
                subtitle: `Escalado a tier ${nextTier}`,
                waitingReason: undefined,
                rateLimitedUntil: undefined,
                updatedAt: now,
              };
            });
            if (escalated) {
              markTurnStarted(escalated.id, now);
              await syncWorkerContext(project, escalated);
              await syncCoordinatorContext(project.id);
              await emitChange(project.id, "thread_escalated", escalated.id);
              await ctx.session.prompt({
                sessionID: escalated.sessionID,
                text: `La ejecución anterior falló y el hilo ha sido escalado automáticamente al tier "${nextTier}" (${canonicalModel ?? nextTier}). Reintenta completar el objetivo:\n\n${escalated.goal}`,
              });
              escalatedOk = true;
            }
          } catch {
            escalatedOk = false;
          }
          if (escalatedOk) return;
        }

        const updated = await store.mutateThread(freshFailed.id, (current) => {
          if (
            current.status === "resolved" ||
            current.status === "queued" ||
            current.status === "snoozed"
          ) {
            return undefined;
          }
          return {
            ...current,
            status: "waiting_on_you",
            waitingReason: "La ejecución falló y requiere revisión",
            subtitle: "Error en la ejecución",
            rateLimitedUntil: undefined,
            updatedAt: nowMs(),
          };
        });
        if (!updated) return;
        await clearCollisionsWithThread(updated.projectID, [updated.id]);
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_failed", updated.id);
        if (project) {
          await notifyCoordinator(project, updated, "El hilo ha fallado durante su ejecución.");
        }
        await drainProjectQueue(updated.projectID);
      } else if (event.type === "session.execution.interrupted") {
        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status !== "working") return undefined;
          return {
            ...current,
            status: "idle",
            subtitle: "Interrumpido",
            rateLimitedUntil: undefined,
            updatedAt: nowMs(),
          };
        });
        if (updated) {
          await clearCollisionsWithThread(updated.projectID, [updated.id]);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_interrupted", updated.id);
          await drainProjectQueue(updated.projectID);
        }
      } else if (event.type === "session.execution.succeeded" || event.type === "session.idle") {
        if (verifyInFlight.has(found.id)) return;
        const freshBeforeVerify = await store.getThread(found.id);
        if (!freshBeforeVerify || freshBeforeVerify.status !== "working") return;

        let latestUsage: TokenCostSummary | undefined;
        try {
          const messages = await ctx.session.context({ sessionID: found.sessionID });
          latestUsage = summarizeContextUsage(messages);
        } catch {
          // Ignore if session context is unavailable.
        }

        const project = await store.getProject(freshBeforeVerify.projectID);
        const verifyCommand = project?.verifyCommand?.trim();
        const hasTouchedFiles = (freshBeforeVerify.touchedFiles?.length ?? 0) > 0;
        let verificationPassed = false;

        if (project && verifyCommand && hasTouchedFiles) {
          verifyInFlight.add(freshBeforeVerify.id);
          try {
            const timeoutMs =
              project.verifyTimeoutMs !== undefined &&
              Number.isFinite(project.verifyTimeoutMs) &&
              project.verifyTimeoutMs > 0
                ? project.verifyTimeoutMs
                : DEFAULT_VERIFY_TIMEOUT_MS;
            const effectiveCwd =
              freshBeforeVerify.worktreeDirectory ?? freshBeforeVerify.directory;
            const result = await runVerifyCommand(verifyCommand, effectiveCwd, timeoutMs);
            if (!result.ok) {
              const latestProject = await store.getProject(project.id);
              const attempts = freshBeforeVerify.verifyAttempts ?? 0;
              let recordedAttempts = attempts;
              if (attempts < 2 && !latestProject?.paused) {
                const now = nowMs();
                const retried = await store.mutateThread(freshBeforeVerify.id, (current) => {
                  if (current.status !== "working") return undefined;
                  return {
                    ...current,
                    status: "working",
                    verifyAttempts: attempts + 1,
                    subtitle: `Verificación fallida (${attempts + 1}/2)`,
                    rateLimitedUntil: undefined,
                    ...(latestUsage ? { usage: latestUsage } : {}),
                    updatedAt: now,
                  };
                });
                if (!retried) return;
                recordedAttempts = retried.verifyAttempts ?? attempts + 1;
                markTurnStarted(retried.id, now);
                await emitChange(project.id, "thread_verify_failed", retried.id);
                const retryText = `El comando de verificación \`${verifyCommand}\` falló (intento ${attempts + 1}/2). Corrige los errores antes de finalizar:\n\n\`\`\`\n${result.output}\n\`\`\``;
                try {
                  await ctx.session.prompt({
                    sessionID: retried.sessionID,
                    text: retryText,
                  });
                  return;
                } catch {
                  try {
                    const recovered = await recreateWorkerSession(retried, latestProject ?? project);
                    await ctx.session.prompt({
                      sessionID: recovered.sessionID,
                      text: retryText,
                    });
                    return;
                  } catch {
                    // Fall through to mark waiting_on_you if prompt recovery fails.
                  }
                }
              }

              const reason = `verifyCommand "${verifyCommand}" falló tras ${recordedAttempts} reintentos`;
              const exhausted = await store.mutateThread(freshBeforeVerify.id, (current) => {
                if (current.status !== "working") return undefined;
                return {
                  ...current,
                  status: "waiting_on_you",
                  waitingReason: reason,
                  subtitle: "Verificación fallida",
                  rateLimitedUntil: undefined,
                  ...(latestUsage ? { usage: latestUsage } : {}),
                  updatedAt: nowMs(),
                };
              });
              if (!exhausted) return;
              await clearCollisionsWithThread(exhausted.projectID, [exhausted.id]);
              await syncCoordinatorContext(exhausted.projectID);
              await emitChange(exhausted.projectID, "thread_verify_exhausted", exhausted.id);
              await notifyCoordinator(project, exhausted, reason, result.output);
              await drainProjectQueue(exhausted.projectID);
              return;
            }
            verificationPassed = true;
          } finally {
            verifyInFlight.delete(freshBeforeVerify.id);
          }
        }

        const updated = await store.mutateThread(found.id, (current) => {
          if (current.status !== "working") return undefined;
          const nextStatus: ThreadStatus = current.prUrl ? "ready_for_review" : "idle";
          return {
            ...current,
            status: nextStatus,
            subtitle: nextStatus === "ready_for_review" ? "PR lista para revisar" : "Turno terminado",
            rateLimitedUntil: undefined,
            ...(verificationPassed ? { verifyAttempts: undefined } : {}),
            ...(latestUsage ? { usage: latestUsage } : {}),
            updatedAt: nowMs(),
          };
        });
        if (!updated) return;
        await clearCollisionsWithThread(updated.projectID, [updated.id]);
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_idle", updated.id);
        if (project) {
          await notifyCoordinator(project, updated, updated.subtitle, updated.lastReportedSummary, {
            deduplicate: true,
          });
        }
        await drainProjectQueue(updated.projectID);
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

    trackBackground(autoResolveStaleIdleThreads());
    const autoResolveTimer = setInterval(() => {
      trackBackground(autoResolveStaleIdleThreads());
    }, autoResolveIntervalMs);
    autoResolveTimer.unref?.();
    disposables.push(() => clearInterval(autoResolveTimer));

    let prWatchInFlight = false;
    const pollOpenProjectPrs = async (): Promise<void> => {
      if (controller.signal.aborted || prWatchInFlight) return;
      prWatchInFlight = true;
      try {
        const projects = await store.listProjects();
        for (const project of projects) {
          if (controller.signal.aborted) return;
          if (!isSameDir(ctx.location.directory, project.directory)) continue;
          try {
            await refreshProjectPrStatus(project.id);
          } catch {
            // Continue checking remaining projects.
          }
        }
      } catch {
        // Store unavailable; skip background PR poll.
      } finally {
        prWatchInFlight = false;
      }
    };

    const prWatcherTimer = setInterval(() => {
      trackBackground(pollOpenProjectPrs());
    }, prWatcherIntervalMs);
    prWatcherTimer.unref?.();
    disposables.push(() => clearInterval(prWatcherTimer));

    let snoozeCheckInFlight = false;
    const wakeExpiredSnoozedThreads = async (): Promise<void> => {
      if (controller.signal.aborted || snoozeCheckInFlight) return;
      snoozeCheckInFlight = true;
      try {
        const projects = await store.listProjects();
        for (const project of projects) {
          if (controller.signal.aborted) return;
          if (!isSameDir(ctx.location.directory, project.directory)) continue;
          try {
            const threads = await store.listThreads(project.id);
            const now = nowMs();
            for (const thread of threads) {
              if (!isSnoozeExpired(thread, now)) continue;
              const reason = thread.snoozeNote?.trim()
                ? `Recordatorio: ${thread.snoozeNote.trim()}`
                : `Recordatorio: revisar hilo "${thread.title}"`;
              const woken = await store.mutateThread(thread.id, (current) => {
                if (!isSnoozeExpired(current, now)) return undefined;
                return {
                  ...current,
                  status: "waiting_on_you",
                  waitingReason: reason,
                  subtitle: reason.slice(0, 120),
                  snoozedUntil: undefined,
                  snoozeNote: undefined,
                  updatedAt: nowMs(),
                };
              });
              if (!woken) continue;
              await syncCoordinatorContext(project.id);
              await emitChange(project.id, "thread_snooze_woken", woken.id);
              await notifyCoordinator(project, woken, reason);
            }
          } catch {
            // Continue checking remaining projects.
          }
        }
      } catch {
        // Store unavailable; skip background snooze wake check.
      } finally {
        snoozeCheckInFlight = false;
      }
    };

    const reconcileStaleWorkingThreads = async (): Promise<void> => {
      if (controller.signal.aborted) return;
      try {
        const projects = await store.listProjects();
        for (const project of projects) {
          if (controller.signal.aborted) return;
          if (!isSameDir(ctx.location.directory, project.directory)) continue;
          const threads = await store.listThreads(project.id);
          let changedAny = false;
          for (const thread of threads) {
            if (controller.signal.aborted) return;
            if (thread.status !== "working" || !thread.sessionID) continue;
            const messages = await ctx.session
              .context({ sessionID: thread.sessionID })
              .catch(() => undefined);
            if (!messages || messages.length === 0) continue;
            const last = messages[messages.length - 1];
            if (!last || last.type !== "idle") continue;
            const failed = prop(last, "outcome") === "failed";
            const nextStatus: ThreadStatus = failed
              ? "waiting_on_you"
              : thread.prUrl
                ? "ready_for_review"
                : "idle";
            const reason = failed
              ? "Hilo interrumpido tras reinicio del servidor"
              : undefined;
            const updated = await store.mutateThread(thread.id, (current) => {
              if (current.status !== "working") return current;
              return {
                ...current,
                status: nextStatus,
                subtitle: failed
                  ? "Interrumpido (reinicio)"
                  : nextStatus === "ready_for_review"
                    ? "PR lista para revisar"
                    : "Turno terminado",
                waitingReason: reason,
                updatedAt: nowMs(),
              };
            });
            if (updated && updated.status !== "working") {
              changedAny = true;
              await emitChange(project.id, "thread_reconciled", updated.id);
            }
          }
          if (changedAny) {
            await syncCoordinatorContext(project.id);
          }
        }
      } catch {
        // Store unavailable; skip startup reconcile.
      }
    };

    trackBackground(reconcileStaleWorkingThreads());
    trackBackground(wakeExpiredSnoozedThreads());
    const snoozeTimer = setInterval(() => {
      trackBackground(wakeExpiredSnoozedThreads());
    }, snoozeCheckIntervalMs);
    snoozeTimer.unref?.();
    disposables.push(() => clearInterval(snoozeTimer));

    return async () => {
      for (const dispose of disposables.reverse()) {
        await dispose();
      }
      if (backgroundTasks.size > 0) {
        await Promise.allSettled([...backgroundTasks]);
      }
    };
}

export default Plugin.define({
  id: "opencode-projects",
  setup(ctx) {
    return setupProjectsPlugin(ctx);
  },
});
