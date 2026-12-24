import { formatModelRef, prop, readBool, readString } from "./server-helpers.ts";
import type {
  ActiveStepInfo,
  ThreadRecord,
  ThreadTimelineMessage,
  ThreadTodoItem,
  ThreadTodoStatus,
  TokenCostSummary,
} from "./types.ts";

const TECHNICAL_NOISE_PATTERNS = [/^Instructions updated\b/i, /^Herramientas:\s*/i];

export interface TimelineModelRef {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

export interface TimelineTokenUsage {
  readonly input?: number;
  readonly output?: number;
  readonly reasoning?: number;
  readonly cache?: {
    readonly read?: number;
    readonly write?: number;
  };
}

export interface TimelineAssistantPart {
  readonly type: string;
  readonly text?: string;
  readonly name?: string;
  readonly state?: unknown;
}

export type TimelineOtherMessageType =
  | "agent-switched"
  | "location-switched"
  | "synthetic"
  | "system"
  | "skill"
  | "shell"
  | "compaction"
  | "idle";

export type TimelineContextMessage =
  | {
      readonly id: string;
      readonly type: "user";
      readonly text: string;
      readonly time: { readonly created: number };
    }
  | {
      readonly id: string;
      readonly type: "assistant";
      readonly time: { readonly created: number };
      readonly model?: TimelineModelRef;
      readonly content: ReadonlyArray<TimelineAssistantPart>;
      readonly tokens?: TimelineTokenUsage;
      readonly cost?: number;
    }
  | {
      readonly id?: string;
      readonly type: "model-switched";
      readonly model: TimelineModelRef;
      readonly time?: { readonly created: number };
    }
  | {
      readonly type: TimelineOtherMessageType;
    };

export interface ExtractedTimelineResult {
  readonly messages: ThreadTimelineMessage[];
  readonly todos: ThreadTodoItem[];
  readonly latestModel?: string;
}

export interface SessionTokenUsage extends TokenCostSummary {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number;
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

export function extractTimelineAndTodos(
  contextMessages: ReadonlyArray<TimelineContextMessage>,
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
          if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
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

function addFiniteNonNegative(total: number, value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return total;
  }
  return total + value;
}

export function extractSessionTokenUsage(
  contextMessages: ReadonlyArray<TimelineContextMessage>,
): SessionTokenUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let costUsd = 0;

  for (const msg of contextMessages) {
    if (msg.type !== "assistant") continue;
    if (msg.tokens) {
      inputTokens = addFiniteNonNegative(inputTokens, msg.tokens.input);
      outputTokens = addFiniteNonNegative(outputTokens, msg.tokens.output);
      reasoningTokens = addFiniteNonNegative(reasoningTokens, msg.tokens.reasoning);
      if (msg.tokens.cache) {
        cacheReadTokens = addFiniteNonNegative(cacheReadTokens, msg.tokens.cache.read);
        cacheWriteTokens = addFiniteNonNegative(cacheWriteTokens, msg.tokens.cache.write);
      }
    }
    costUsd = addFiniteNonNegative(costUsd, msg.cost);
  }

  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    costUsd,
  };
}
