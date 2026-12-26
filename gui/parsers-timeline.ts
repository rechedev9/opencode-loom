import { getArray, getNumber, getProp, getString } from "./parsers-common";
import type { ActiveStepInfo, TimelineMessage, TimelineTodo, TodoStatus } from "./types";

function extractPartTextAndTools(parts: unknown[]): { text: string; tools: string[] } {
  const chunks: string[] = [];
  const tools: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      if (part.trim()) chunks.push(part);
      continue;
    }
    if (typeof part !== "object" || part === null) continue;
    const partType = getString(part, "type");
    if (partType === "text" || partType === undefined) {
      const text = getString(part, "text") ?? getString(part, "content");
      if (text && text.trim()) chunks.push(text.trim());
    } else if (partType === "tool-call" || partType === "tool" || partType === "tool_use") {
      const toolName =
        getString(part, "toolName") ??
        getString(part, "tool") ??
        getString(part, "name");
      if (toolName && !tools.includes(toolName)) {
        tools.push(toolName);
      }
    }
  }
  return { text: chunks.join("\n\n"), tools };
}

export function parseTimelineMessages(payload: unknown): TimelineMessage[] {
  const rawList =
    getArray(payload, "messages") ??
    getArray(payload, "timeline") ??
    getArray(payload, "items") ??
    getArray(payload, "entries") ??
    (Array.isArray(payload) ? payload : []);

  const result: TimelineMessage[] = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (typeof item !== "object" || item === null) continue;

    const info = getProp(item, "info");
    const rawRole = getString(item, "role") ?? getString(info, "role");
    if (rawRole !== "user" && rawRole !== "assistant") continue;

    let text = getString(item, "text") ?? getString(item, "body") ?? "";
    const tools: string[] = [];

    const directContent = getProp(item, "content");
    if (typeof directContent === "string" && !text) {
      text = directContent;
    } else if (Array.isArray(directContent)) {
      const parsed = extractPartTextAndTools(directContent);
      if (!text) text = parsed.text;
      for (const tool of parsed.tools) {
        if (!tools.includes(tool)) tools.push(tool);
      }
    }

    const parts = getArray(item, "parts");
    if (parts) {
      const parsed = extractPartTextAndTools(parts);
      if (!text) text = parsed.text;
      for (const tool of parsed.tools) {
        if (!tools.includes(tool)) tools.push(tool);
      }
    }

    const rawTools = getArray(item, "tools");
    if (rawTools) {
      for (const entry of rawTools) {
        const name =
          typeof entry === "string"
            ? entry
            : getString(entry, "name") ?? getString(entry, "tool");
        if (name && !tools.includes(name)) tools.push(name);
      }
    }

    const trimmedText = text.trim();
    if (!trimmedText && tools.length === 0) continue;

    const id = getString(item, "id") ?? getString(info, "id") ?? `msg-${i}`;
    const infoTime = getProp(info, "time");
    const createdAt =
      getNumber(item, "createdAt") ??
      getNumber(item, "timestamp") ??
      getNumber(infoTime, "created");

    result.push({
      id,
      role: rawRole,
      text: trimmedText,
      tools,
      createdAt,
    });
  }

  return result;
}

export function parseTimelineTodos(payload: unknown): TimelineTodo[] {
  const threadObj = getProp(payload, "thread");
  const rawList = getArray(payload, "todos") ?? getArray(threadObj, "todos") ?? [];
  const result: TimelineTodo[] = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (typeof item !== "object" || item === null) continue;
    const content = (
      getString(item, "content") ??
      getString(item, "title") ??
      getString(item, "text") ??
      getString(item, "label") ??
      ""
    ).trim();
    if (!content) continue;

    const rawStatus = (getString(item, "status") ?? "pending").toLowerCase();
    let status: TodoStatus = "pending";
    if (rawStatus === "completed" || rawStatus === "done") {
      status = "completed";
    } else if (
      rawStatus === "in_progress" ||
      rawStatus === "in-progress" ||
      rawStatus === "running" ||
      rawStatus === "active"
    ) {
      status = "in_progress";
    } else if (rawStatus === "cancelled" || rawStatus === "canceled") {
      status = "cancelled";
    }

    const id = getString(item, "id") ?? `todo-${i}`;
    result.push({ id, content, status });
  }

  return result;
}

export function parseActiveStep(payload: unknown): ActiveStepInfo | null {
  const threadObj = getProp(payload, "thread");
  const raw = getProp(payload, "activeStep") ?? getProp(threadObj, "activeStep");
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? { label: trimmed } : null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const label = (
    getString(raw, "label") ??
    getString(raw, "title") ??
    getString(raw, "detail") ??
    getString(raw, "tool") ??
    ""
  ).trim();
  if (!label) return null;
  const tool = getString(raw, "tool");
  const startedAt =
    getNumber(raw, "startedAt") ??
    getNumber(raw, "since") ??
    getNumber(raw, "timestamp");
  return { label, tool, startedAt };
}
