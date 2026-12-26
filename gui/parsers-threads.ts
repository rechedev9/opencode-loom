import {
  formatModelRef,
  getArray,
  getNumber,
  getProp,
  getString,
  isModelTier,
  isValidThreadStatus,
  parseCollisions,
  parsePrInfo,
  parseStringArray,
} from "./parsers-common";
import type { PendingFormInfo, PendingPermission, ThreadRecord, ThreadStatus } from "./types";

export function parseSinglePermission(raw: unknown): PendingPermission | null {
  if (typeof raw !== "object" || raw === null) return null;
  const requestID = getString(raw, "requestID") ?? getString(raw, "id");
  if (!requestID) return null;
  const title =
    getString(raw, "title") ??
    getString(raw, "permission") ??
    getString(raw, "action") ??
    getString(raw, "tool") ??
    "Permiso solicitado";

  const detailDirect =
    getString(raw, "message") ??
    getString(raw, "detail") ??
    getString(raw, "description") ??
    getString(raw, "command") ??
    getString(raw, "pattern");

  const patterns = getArray(raw, "resources") ?? getArray(raw, "patterns");
  const resourceParts: string[] = [];
  if (patterns && patterns.length > 0) {
    for (const item of patterns) {
      if (typeof item === "string" && item.trim()) resourceParts.push(item.trim());
    }
  }
  const resourcesText = resourceParts.join(", ");

  if (detailDirect && resourcesText && detailDirect !== resourcesText) {
    return { requestID, title, detail: `${detailDirect} · ${resourcesText}` };
  }
  if (detailDirect) {
    return { requestID, title, detail: detailDirect };
  }
  if (resourcesText) {
    return { requestID, title, detail: resourcesText };
  }

  const metadata = getProp(raw, "metadata");
  const metaDetail =
    getString(metadata, "command") ??
    getString(metadata, "path") ??
    getString(metadata, "description");

  return {
    requestID,
    title,
    detail: metaDetail ?? "",
  };
}

export function extractPendingPermissions(source: unknown): PendingPermission[] {
  if (typeof source !== "object" || source === null) return [];
  const found: PendingPermission[] = [];
  const seen = new Set<string>();

  const pushIfValid = (raw: unknown): void => {
    const parsed = parseSinglePermission(raw);
    if (!parsed || seen.has(parsed.requestID)) return;
    seen.add(parsed.requestID);
    found.push(parsed);
  };

  const single = getProp(source, "pendingPermission");
  if (single !== undefined) pushIfValid(single);

  const listKeys = ["pendingPermissions", "permissions"];
  for (const key of listKeys) {
    const arr = getArray(source, key);
    if (!arr) continue;
    for (const item of arr) {
      pushIfValid(item);
    }
  }

  return found;
}

export function mergePermissions(
  primary: PendingPermission[],
  secondary: PendingPermission[],
): PendingPermission[] {
  const merged: PendingPermission[] = [];
  const seen = new Set<string>();
  for (const perm of primary) {
    if (seen.has(perm.requestID)) continue;
    seen.add(perm.requestID);
    merged.push(perm);
  }
  for (const perm of secondary) {
    if (seen.has(perm.requestID)) continue;
    seen.add(perm.requestID);
    merged.push(perm);
  }
  return merged;
}

function parseFormOptionsList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (trimmed) options.push(trimmed);
    } else if (typeof entry === "object" && entry !== null) {
      const label = (
        getString(entry, "label") ??
        getString(entry, "title") ??
        getString(entry, "value") ??
        getString(entry, "text") ??
        ""
      ).trim();
      if (label) options.push(label);
    }
  }
  return options.length > 0 ? options : undefined;
}

function parseSinglePendingForm(raw: unknown): PendingFormInfo | null {
  if (typeof raw !== "object" || raw === null) return null;
  const formID = (getString(raw, "formID") ?? getString(raw, "id") ?? "").trim();
  if (!formID) return null;
  const title = (
    getString(raw, "title") ??
    getString(raw, "label") ??
    getString(raw, "name") ??
    "Pregunta pendiente"
  ).trim();

  const fields = getArray(raw, "fields");
  const firstField = fields && fields.length > 0 ? fields[0] : undefined;

  const questionRaw =
    getString(raw, "question") ??
    getString(raw, "prompt") ??
    getString(raw, "description") ??
    getString(raw, "message") ??
    getString(firstField, "label") ??
    getString(firstField, "title") ??
    getString(firstField, "question") ??
    getString(firstField, "description");
  const question = questionRaw?.trim();

  const fieldKeyRaw =
    getString(raw, "fieldKey") ??
    getString(raw, "key") ??
    getString(firstField, "key") ??
    getString(firstField, "name") ??
    getString(firstField, "id");
  const fieldKey = fieldKeyRaw?.trim();

  const options =
    parseFormOptionsList(getProp(raw, "options")) ??
    parseFormOptionsList(getProp(raw, "choices")) ??
    parseFormOptionsList(getProp(firstField, "options")) ??
    parseFormOptionsList(getProp(firstField, "choices"));

  return {
    formID,
    title: title || "Pregunta pendiente",
    ...(question ? { question } : {}),
    ...(options ? { options } : {}),
    ...(fieldKey ? { fieldKey } : {}),
  };
}

export function extractPendingForms(payload: unknown): PendingFormInfo[] {
  const candidates: unknown[] = [];
  if (Array.isArray(payload)) {
    for (const item of payload) candidates.push(item);
  } else if (typeof payload === "object" && payload !== null) {
    const single = getProp(payload, "pendingForm");
    if (single !== undefined) candidates.push(single);
    for (const key of ["pendingForms", "forms"]) {
      const list = getArray(payload, key);
      if (list) {
        for (const item of list) candidates.push(item);
      }
    }
  }

  const found: PendingFormInfo[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    const parsed = parseSinglePendingForm(item);
    if (!parsed || seen.has(parsed.formID)) continue;
    seen.add(parsed.formID);
    found.push(parsed);
  }
  return found;
}

export function mergePendingForms(
  primary: PendingFormInfo[],
  secondary: PendingFormInfo[],
): PendingFormInfo[] {
  const merged: PendingFormInfo[] = [];
  const seen = new Set<string>();
  for (const form of primary) {
    if (seen.has(form.formID)) continue;
    seen.add(form.formID);
    merged.push(form);
  }
  for (const form of secondary) {
    if (seen.has(form.formID)) continue;
    seen.add(form.formID);
    merged.push(form);
  }
  return merged;
}

export function parseThreadRecord(
  raw: unknown,
  fallbackProjectID?: string,
): ThreadRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = getString(raw, "id");
  const projectID = getString(raw, "projectID") ?? fallbackProjectID;
  if (!id || !projectID) return null;
  const sessionID = getString(raw, "sessionID") ?? "";
  const title = getString(raw, "title") ?? id;
  const goal = getString(raw, "goal") ?? "";
  const rawStatus = getProp(raw, "status");
  const status: ThreadStatus = isValidThreadStatus(rawStatus) ? rawStatus : "idle";
  const subtitle = getString(raw, "subtitle") ?? "";
  const waitingReason = getString(raw, "waitingReason");
  const directory = getString(raw, "directory") ?? "";
  const worktreeDirectory = getString(raw, "worktreeDirectory");
  const branch = getString(raw, "branch");
  const prUrl = getString(raw, "prUrl");
  const prNumber = getNumber(raw, "prNumber");
  const prInfo = parsePrInfo(getProp(raw, "prInfo"));
  const modelRef = formatModelRef(getProp(raw, "model"));
  const rawTier = getProp(raw, "tier");
  const tier = isModelTier(rawTier) ? rawTier : undefined;
  const launchedByMessageID = getString(raw, "launchedByMessageID");
  const pendingPermission = getProp(raw, "pendingPermission");
  const pendingPermissions = getArray(raw, "pendingPermissions");
  const createdAt = getNumber(raw, "createdAt") ?? 0;
  const updatedAt = getNumber(raw, "updatedAt") ?? createdAt;
  const lastReportedSummary = getString(raw, "lastReportedSummary");
  const dependsOn = parseStringArray(getProp(raw, "dependsOn"));
  const snoozedUntil = getNumber(raw, "snoozedUntil");
  const snoozeNote = getString(raw, "snoozeNote");
  const touchedFiles = parseStringArray(getProp(raw, "touchedFiles"));
  const rawCollisions = getProp(raw, "collisions");
  const collisions =
    rawCollisions !== undefined ? parseCollisions(rawCollisions) : undefined;
  const rateLimitedUntil = getNumber(raw, "rateLimitedUntil");

  return {
    id,
    projectID,
    sessionID,
    title,
    goal,
    status,
    subtitle,
    ...(waitingReason !== undefined ? { waitingReason } : {}),
    directory,
    ...(worktreeDirectory !== undefined ? { worktreeDirectory } : {}),
    ...(branch !== undefined ? { branch } : {}),
    ...(prUrl !== undefined ? { prUrl } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
    ...(prInfo !== undefined ? { prInfo } : {}),
    ...(modelRef ? { model: modelRef } : {}),
    ...(tier !== undefined ? { tier } : {}),
    ...(launchedByMessageID !== undefined ? { launchedByMessageID } : {}),
    ...(pendingPermission !== undefined ? { pendingPermission } : {}),
    ...(pendingPermissions !== undefined ? { pendingPermissions } : {}),
    createdAt,
    updatedAt,
    ...(lastReportedSummary !== undefined ? { lastReportedSummary } : {}),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(snoozedUntil !== undefined ? { snoozedUntil } : {}),
    ...(snoozeNote !== undefined ? { snoozeNote } : {}),
    ...(touchedFiles !== undefined ? { touchedFiles } : {}),
    ...(collisions !== undefined && collisions.length > 0 ? { collisions } : {}),
    ...(rateLimitedUntil !== undefined ? { rateLimitedUntil } : {}),
  };
}

export function mergeThreadFromPayload(existing: ThreadRecord, raw: unknown): ThreadRecord {
  if (typeof raw !== "object" || raw === null) return existing;
  const nextStatusRaw = getProp(raw, "status");
  const status: ThreadStatus = isValidThreadStatus(nextStatusRaw) ? nextStatusRaw : existing.status;
  const subtitle = getString(raw, "subtitle") ?? existing.subtitle;
  const waitingReason = getString(raw, "waitingReason");
  const branch = getString(raw, "branch") ?? existing.branch;
  const prUrl = getString(raw, "prUrl") ?? existing.prUrl;
  const prNumber = getNumber(raw, "prNumber") ?? existing.prNumber;
  const prInfo = parsePrInfo(getProp(raw, "prInfo")) ?? existing.prInfo;
  const updatedAt = getNumber(raw, "updatedAt") ?? existing.updatedAt;
  const lastReportedSummary =
    getString(raw, "lastReportedSummary") ?? existing.lastReportedSummary;
  const sessionID = getString(raw, "sessionID") ?? existing.sessionID;
  const launchedByMessageID =
    getString(raw, "launchedByMessageID") ?? existing.launchedByMessageID;
  const rawTier = getProp(raw, "tier");
  const tier = isModelTier(rawTier) ? rawTier : existing.tier;
  const modelRef = formatModelRef(getProp(raw, "model"));
  const dependsOn = parseStringArray(getProp(raw, "dependsOn")) ?? existing.dependsOn;
  const snoozedUntil =
    getNumber(raw, "snoozedUntil") ??
    (status === "snoozed" ? existing.snoozedUntil : undefined);
  const snoozeNote =
    getString(raw, "snoozeNote") ??
    (status === "snoozed" ? existing.snoozeNote : undefined);
  const touchedFiles = parseStringArray(getProp(raw, "touchedFiles")) ?? existing.touchedFiles;
  const rawCollisions = getProp(raw, "collisions");
  const collisions =
    rawCollisions !== undefined ? parseCollisions(rawCollisions) : existing.collisions;
  const rateLimitedUntil =
    getNumber(raw, "rateLimitedUntil") ?? existing.rateLimitedUntil;

  return {
    ...existing,
    sessionID,
    status,
    subtitle,
    waitingReason:
      waitingReason !== undefined
        ? waitingReason
        : status === "waiting_on_you"
          ? existing.waitingReason
          : undefined,
    branch,
    prUrl,
    prNumber,
    prInfo,
    model: modelRef || undefined,
    tier,
    launchedByMessageID,
    updatedAt,
    lastReportedSummary,
    dependsOn,
    snoozedUntil,
    snoozeNote,
    touchedFiles,
    collisions,
    rateLimitedUntil,
  };
}
