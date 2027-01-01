import {
  getArray,
  getBool,
  getNumber,
  getProp,
  getString,
} from "./parsers-common";
import { t, type Translator } from "./i18n.ts";
import { parseThreadRecord } from "./parsers-threads";
import type {
  AttentionThreadItem,
  AutomationItem,
  ProjectSummary,
  ProjectUsageSummary,
  ThreadUsageEntry,
  WorkspaceOverview,
} from "./types";

export function parseProjectSummary(raw: unknown): ProjectSummary | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = getString(raw, "id");
  if (!id) return null;
  const name = getString(raw, "name") ?? id;
  const goal = getString(raw, "goal") ?? "";
  const directory = getString(raw, "directory") ?? "";
  const coordinatorSessionID = getString(raw, "coordinatorSessionID") ?? "";
  const pinned = getBool(raw, "pinned") ?? false;
  const paused = getBool(raw, "paused") ?? false;
  const icon = getString(raw, "icon");
  const color = getString(raw, "color");
  const waitingCount = getNumber(raw, "waitingCount") ?? 0;
  const workingCount = getNumber(raw, "workingCount") ?? 0;
  const reviewCount = getNumber(raw, "reviewCount") ?? 0;
  const totalThreads = getNumber(raw, "totalThreads") ?? 0;
  const updatedAt = getNumber(raw, "updatedAt") ?? 0;
  const archived = getBool(raw, "archived");
  const archivedAt = getNumber(raw, "archivedAt");
  const autoContinueAfterLimit = getBool(raw, "autoContinueAfterLimit");
  const rawNotifications = getString(raw, "notifications");
  const notifications =
    rawNotifications === "all" || rawNotifications === "important" || rawNotifications === "off"
      ? rawNotifications
      : undefined;
  return {
    id,
    name,
    goal,
    directory,
    coordinatorSessionID,
    pinned,
    paused,
    ...(icon !== undefined ? { icon } : {}),
    ...(color !== undefined ? { color } : {}),
    waitingCount,
    workingCount,
    reviewCount,
    totalThreads,
    updatedAt,
    ...(archived !== undefined ? { archived } : {}),
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    ...(autoContinueAfterLimit !== undefined ? { autoContinueAfterLimit } : {}),
    ...(notifications !== undefined ? { notifications } : {}),
  };
}

export function parseWorkspaceOverview(payload: unknown): WorkspaceOverview {
  const root = getProp(payload, "overview") ?? payload;
  const rawProjects = getArray(root, "projects") ?? [];
  const projects: ProjectSummary[] = [];
  const projectNameById = new Map<string, string>();
  for (const item of rawProjects) {
    const parsed = parseProjectSummary(item);
    if (!parsed) continue;
    projects.push(parsed);
    projectNameById.set(parsed.id, parsed.name);
  }

  const rawAttention = getArray(root, "attentionThreads") ?? [];
  const attentionThreads: AttentionThreadItem[] = [];
  for (const item of rawAttention) {
    if (typeof item !== "object" || item === null) continue;
    const rawThread = getProp(item, "thread") ?? item;
    const fallbackProjectID = getString(item, "projectID");
    const thread = parseThreadRecord(rawThread, fallbackProjectID);
    if (!thread) continue;
    const projectID = fallbackProjectID ?? thread.projectID;
    const projectName =
      getString(item, "projectName") ?? projectNameById.get(projectID) ?? projectID;
    attentionThreads.push({
      projectID,
      projectName,
      thread,
    });
  }

  let fallbackWorking = 0;
  let fallbackWaiting = 0;
  let fallbackReview = 0;
  for (const proj of projects) {
    fallbackWorking += proj.workingCount;
    fallbackWaiting += proj.waitingCount;
    fallbackReview += proj.reviewCount;
  }

  const totalProjects = getNumber(root, "totalProjects") ?? projects.length;
  const totalWorking = getNumber(root, "totalWorking") ?? fallbackWorking;
  const totalWaiting = getNumber(root, "totalWaiting") ?? fallbackWaiting;
  const totalReview = getNumber(root, "totalReview") ?? fallbackReview;
  const totalQueued = getNumber(root, "totalQueued") ?? 0;
  const totalSnoozed = getNumber(root, "totalSnoozed") ?? 0;

  return {
    totalProjects,
    totalWorking,
    totalWaiting,
    totalReview,
    totalQueued,
    totalSnoozed,
    projects,
    attentionThreads,
  };
}

function formatAutomationTrigger(raw: unknown, translator?: Translator): string {
  if (typeof raw === "string") return raw;
  const say = (key: string, fallback: string, value?: string): string =>
    translator ? t(translator, `parse.trigger.${key}`, { value }) : fallback;
  if (typeof raw !== "object" || raw === null) return say("scheduled", "Programada");
  const type = getString(raw, "type");
  if (type === "every") {
    const every = getString(raw, "every");
    return every ? say("every", `Cada ${every}`, every) : say("interval", "Intervalo");
  }
  if (type === "cron") {
    const cron = getString(raw, "cron");
    return cron ? `Cron: ${cron}` : "Cron";
  }
  if (type === "at") {
    const at = getString(raw, "at");
    return at ? say("at", `En: ${at}`, at) : say("once", "Una vez");
  }
  if (type === "event") {
    const server = getString(raw, "server") ?? "";
    const name = getString(raw, "event") ?? "";
    const value = `${server ? `${server}/` : ""}${name}`;
    return name ? say("event", `Evento: ${value}`, value) : say("eventPlain", "Evento");
  }
  return getString(raw, "schedule") ?? getString(raw, "expression") ?? say("scheduled", "Programada");
}

export function parseAutomationsPayload(payload: unknown, translator?: Translator): {
  disabled: boolean;
  disabledReason: string | null;
  items: AutomationItem[];
} {
  const supported = getBool(payload, "supported");
  const enabled = getBool(payload, "enabled");
  const disabledFlag = getBool(payload, "disabled");
  const available = getBool(payload, "available");
  const disabled =
    supported === false || enabled === false || disabledFlag === true || available === false;
  const disabledReason =
    getString(payload, "reason") ??
    getString(payload, "message") ??
    (disabled
      ? translator ? t(translator, "parse.automationsDisabled") : "Las automatizaciones están desactivadas en este servidor o proyecto."
      : null);

  const rawList =
    getArray(payload, "automations") ??
    getArray(payload, "items") ??
    (Array.isArray(payload) ? payload : []);

  const items: AutomationItem[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const raw = rawList[i];
    if (typeof raw !== "object" || raw === null) continue;
    const id = getString(raw, "id") ?? `auto-${i}`;
    const name = getString(raw, "name") ?? getString(raw, "title") ?? (translator ? t(translator, "parse.automationFallback") : "Automatización");
    const itemEnabled = getBool(raw, "enabled");
    const status =
      getString(raw, "status") ??
      (itemEnabled === false ? "paused" : "active");
    const triggerRaw = getProp(raw, "trigger") ?? getString(raw, "schedule");
    const triggerLabel =
      getString(raw, "triggerLabel") ?? formatAutomationTrigger(triggerRaw, translator);
    const actionObj = getProp(raw, "action");
    const prompt =
      getString(raw, "prompt") ?? getString(actionObj, "prompt") ?? "";
    const nextDueAt = getString(raw, "nextDueAt") ?? getString(raw, "nextRunAt");
    const lastRunAt = getString(raw, "lastRunAt");
    const lastOutcome = getString(raw, "lastOutcome");
    const runCount = getNumber(raw, "runCount");

    items.push({
      id,
      name,
      status,
      triggerLabel,
      prompt,
      nextDueAt,
      lastRunAt,
      lastOutcome,
      runCount,
    });
  }

  return { disabled, disabledReason, items };
}

export function parseProjectUsagePayload(payload: unknown): ProjectUsageSummary {
  const root = getProp(payload, "usage") ?? payload;
  const rawThreads =
    getArray(root, "threads") ??
    getArray(root, "byThread") ??
    getArray(payload, "threads") ??
    [];

  const threads: ThreadUsageEntry[] = [];
  let sumInput = 0;
  let sumOutput = 0;
  let sumReasoning = 0;
  let sumCacheRead = 0;
  let sumCacheWrite = 0;
  let sumTotal = 0;
  let sumCost = 0;

  for (let i = 0; i < rawThreads.length; i += 1) {
    const item = rawThreads[i];
    if (typeof item !== "object" || item === null) continue;
    const threadID = getString(item, "threadID") ?? getString(item, "id") ?? `thread-${i}`;
    const title = getString(item, "title") ?? getString(item, "name") ?? threadID;
    const model = getString(item, "model") ?? undefined;
    const inputTokens = getNumber(item, "inputTokens") ?? getNumber(item, "input") ?? 0;
    const outputTokens = getNumber(item, "outputTokens") ?? getNumber(item, "output") ?? 0;
    const reasoningTokens =
      getNumber(item, "reasoningTokens") ?? getNumber(item, "reasoning") ?? 0;
    const cacheReadTokens =
      getNumber(item, "cacheReadTokens") ?? getNumber(item, "cacheRead") ?? 0;
    const cacheWriteTokens =
      getNumber(item, "cacheWriteTokens") ?? getNumber(item, "cacheWrite") ?? 0;
    const totalTokens =
      getNumber(item, "totalTokens") ??
      inputTokens + outputTokens + reasoningTokens + cacheReadTokens + cacheWriteTokens;
    const cost =
      getNumber(item, "costUsd") ??
      getNumber(item, "cost") ??
      getNumber(item, "totalCost") ??
      0;

    sumInput += inputTokens;
    sumOutput += outputTokens;
    sumReasoning += reasoningTokens;
    sumCacheRead += cacheReadTokens;
    sumCacheWrite += cacheWriteTokens;
    sumTotal += totalTokens;
    sumCost += cost;

    threads.push({
      threadID,
      title,
      model,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      cost,
    });
  }

  const coordObj = getProp(root, "coordinator");
  const coordInput = getNumber(coordObj, "inputTokens") ?? 0;
  const coordOutput = getNumber(coordObj, "outputTokens") ?? 0;
  const coordinatorTokens = coordInput + coordOutput;
  const coordinatorCost =
    getNumber(coordObj, "costUsd") ?? getNumber(coordObj, "cost") ?? 0;

  const totalsObj = getProp(root, "totals") ?? getProp(root, "total") ?? root;
  const inputTokens =
    getNumber(totalsObj, "totalInputTokens") ??
    getNumber(totalsObj, "inputTokens") ??
    sumInput + coordInput;
  const outputTokens =
    getNumber(totalsObj, "totalOutputTokens") ??
    getNumber(totalsObj, "outputTokens") ??
    sumOutput + coordOutput;
  const reasoningTokens = getNumber(totalsObj, "reasoningTokens") ?? sumReasoning;
  const cacheReadTokens = getNumber(totalsObj, "cacheReadTokens") ?? sumCacheRead;
  const cacheWriteTokens = getNumber(totalsObj, "cacheWriteTokens") ?? sumCacheWrite;
  const totalTokens =
    getNumber(totalsObj, "totalTokens") ??
    inputTokens + outputTokens + reasoningTokens + cacheReadTokens + cacheWriteTokens;
  const totalCost =
    getNumber(totalsObj, "totalCostUsd") ??
    getNumber(totalsObj, "totalCost") ??
    getNumber(totalsObj, "cost") ??
    sumCost + coordinatorCost;

  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    totalCost,
    coordinatorTokens,
    coordinatorCost,
    threads,
  };
}
