import type {
  FileCollisionWarning,
  ModelTier,
  PrCheckStatus,
  ProjectSnapshot,
  ProjectSummary,
  ThreadPrInfo,
  ThreadStatus,
} from "./types";

export function getProp(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) return undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) return v;
  }
  return undefined;
}

export function getString(obj: unknown, key: string): string | undefined {
  const value = getProp(obj, key);
  return typeof value === "string" ? value : undefined;
}

export function getNumber(obj: unknown, key: string): number | undefined {
  const value = getProp(obj, key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function getBool(obj: unknown, key: string): boolean | undefined {
  const value = getProp(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

export function getArray(obj: unknown, key: string): unknown[] | undefined {
  const value = getProp(obj, key);
  return Array.isArray(value) ? value : undefined;
}

export function isValidThreadStatus(value: unknown): value is ThreadStatus {
  return (
    value === "waiting_on_you" ||
    value === "ready_for_review" ||
    value === "working" ||
    value === "landing" ||
    value === "idle" ||
    value === "resolved" ||
    value === "queued" ||
    value === "snoozed"
  );
}

export function isModelTier(value: unknown): value is ModelTier {
  return value === "fast" || value === "standard" || value === "heavy";
}

export function unwrapRpc(json: unknown): unknown {
  const output = getProp(json, "output");
  return output !== undefined ? output : json;
}

export function isProjectSnapshot(value: unknown): value is ProjectSnapshot {
  const project = getProp(value, "project");
  const threads = getProp(value, "threads");
  return (
    typeof project === "object" &&
    project !== null &&
    typeof getProp(project, "coordinatorSessionID") === "string" &&
    Array.isArray(threads)
  );
}

export function isProjectSummaryList(value: unknown): value is ProjectSummary[] {
  return Array.isArray(value);
}

export function formatModelRef(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value !== "object" || value === null) return "";
  const providerID = getString(value, "providerID");
  const modelID = getString(value, "modelID") ?? getString(value, "id");
  const variant = getString(value, "variant");
  if (!providerID || !modelID) return "";
  return variant ? `${providerID}/${modelID}#${variant}` : `${providerID}/${modelID}`;
}

export function parsePrCheckStatus(value: unknown): PrCheckStatus {
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  if (normalized === "passing" || normalized === "success" || normalized === "pass") {
    return "passing";
  }
  if (
    normalized === "failing" ||
    normalized === "failure" ||
    normalized === "failed" ||
    normalized === "error"
  ) {
    return "failing";
  }
  if (
    normalized === "pending" ||
    normalized === "queued" ||
    normalized === "in_progress"
  ) {
    return "pending";
  }
  return "unknown";
}

export function parsePrInfo(raw: unknown): ThreadPrInfo | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const rawState = getString(raw, "state");
  if (!rawState) return undefined;
  const upperState = rawState.trim().toUpperCase();
  let state: "OPEN" | "MERGED" | "CLOSED" | undefined;
  if (upperState === "OPEN") {
    state = "OPEN";
  } else if (upperState === "MERGED") {
    state = "MERGED";
  } else if (upperState === "CLOSED") {
    state = "CLOSED";
  }
  if (!state) return undefined;

  const checkStatus = parsePrCheckStatus(getProp(raw, "checkStatus"));
  const reviewDecision = getString(raw, "reviewDecision");
  const mergeQueue = getBool(raw, "mergeQueue");
  const title = getString(raw, "title");
  const headSha = getString(raw, "headSha");
  const failingChecks = parseStringArray(getProp(raw, "failingChecks"));
  const checkedAt = getNumber(raw, "checkedAt") ?? 0;

  return {
    state,
    checkStatus,
    ...(reviewDecision !== undefined ? { reviewDecision } : {}),
    ...(mergeQueue !== undefined ? { mergeQueue } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(headSha !== undefined ? { headSha } : {}),
    ...(failingChecks !== undefined && failingChecks.length > 0 ? { failingChecks } : {}),
    checkedAt,
  };
}

export function extractEventSessionId(event: ServerEvent<unknown>): string | undefined {
  const data = event.data;
  const info = getProp(data, "info");
  const part = getProp(data, "part");
  const session = getProp(data, "session");
  return (
    getString(data, "sessionID") ??
    getString(data, "sessionId") ??
    getString(info, "sessionID") ??
    getString(info, "sessionId") ??
    getString(part, "sessionID") ??
    getString(part, "sessionId") ??
    getString(session, "id") ??
    getString(data, "id")
  );
}

export function parseStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim()) {
      items.push(entry);
    }
  }
  return items;
}

export function parseCollisions(raw: unknown): FileCollisionWarning[] {
  if (!Array.isArray(raw)) return [];
  const collisions: FileCollisionWarning[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const filePath = getString(item, "filePath");
    const otherThreadID = getString(item, "otherThreadID");
    if (!filePath || !otherThreadID) continue;
    const otherThreadTitle = getString(item, "otherThreadTitle") ?? otherThreadID;
    const detectedAt = getNumber(item, "detectedAt") ?? 0;
    collisions.push({
      filePath,
      otherThreadID,
      otherThreadTitle,
      detectedAt,
    });
  }
  return collisions;
}
