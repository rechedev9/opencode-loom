import ui from "@opencode/ui";
import type {
  ActiveStepInfo,
  AttentionThreadItem,
  AutomationItem,
  AutomationsState,
  ContextItem,
  FileCollisionWarning,
  GroupSpec,
  ModelTier,
  ModelTiersConfig,
  PendingFormInfo,
  PendingPermission,
  PrCheckStatus,
  ProjectSnapshot,
  ProjectSummary,
  ProjectUsageState,
  ProjectUsageSummary,
  ThreadPrInfo,
  ThreadRecord,
  ThreadStatus,
  ThreadTimelineState,
  ThreadUsageEntry,
  TimelineMessage,
  TimelineTodo,
  TodoStatus,
  WorkspaceOverview,
} from "./types";

export const GROUP_ORDER: GroupSpec[] = [
  { status: "waiting_on_you", label: "Esperando tu respuesta", defaultOpen: true },
  { status: "ready_for_review", label: "Listos para revisar", defaultOpen: true },
  { status: "working", label: "Trabajando", defaultOpen: true },
  { status: "landing", label: "Integrando", defaultOpen: true },
  { status: "queued", label: "En cola", defaultOpen: true },
  { status: "idle", label: "Sin actividad", defaultOpen: true },
  { status: "snoozed", label: "Pospuestos", defaultOpen: false },
  { status: "resolved", label: "Resuelto", defaultOpen: false },
];

const PROJECT_FOLDER_COLORS: readonly SemanticToken[] = [
  "avatar-orange",
  "avatar-blue",
  "avatar-pink",
  "avatar-green",
  "avatar-purple",
];

export const PROJECT_ICON_CHOICES: readonly { icon: BuiltinIconName; label: string }[] = [
  { icon: "folder", label: "Carpeta" },
  { icon: "code", label: "Código" },
  { icon: "terminal", label: "Terminal" },
  { icon: "globe", label: "Web" },
  { icon: "cube", label: "Paquete" },
  { icon: "branch", label: "Rama" },
  { icon: "server", label: "Servidor" },
  { icon: "flask", label: "Experimento" },
  { icon: "brain", label: "IA" },
  { icon: "shield", label: "Seguridad" },
  { icon: "window-analytics", label: "Analítica" },
  { icon: "monitor", label: "App" },
  { icon: "extensions", label: "Plugin" },
  { icon: "workspace", label: "Workspace" },
  { icon: "mcp", label: "MCP" },
  { icon: "graduation-cap", label: "Estudio" },
];

export const PROJECT_COLOR_CHOICES: readonly { color: SemanticToken; label: string }[] = [
  { color: "avatar-orange", label: "Naranja" },
  { color: "avatar-yellow", label: "Amarillo" },
  { color: "avatar-cyan", label: "Cian" },
  { color: "avatar-green", label: "Verde" },
  { color: "avatar-red", label: "Rojo" },
  { color: "avatar-pink", label: "Rosa" },
  { color: "avatar-blue", label: "Azul" },
  { color: "avatar-purple", label: "Morado" },
];

export function getProjectFolderColor(name: string): SemanticToken {
  const normalized = name.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = (hash >>> 0) % PROJECT_FOLDER_COLORS.length;
  return PROJECT_FOLDER_COLORS[idx] ?? "avatar-blue";
}

export const LABEL_MUTED: UiTextProps = Object.freeze({
  size: 11,
  weight: "semibold",
  color: "text-muted",
});
export const LABEL_FIELD: UiTextProps = Object.freeze({
  size: 12,
  weight: "medium",
  color: "text-strong",
});
export const TEXT_HINT: UiTextProps = Object.freeze({ size: 11, color: "text-weak" });
export const TEXT_FAINT: UiTextProps = Object.freeze({ size: 11, color: "text-weaker" });

// Safe object accessors compatible with Psychoscript (zero Reflect, zero casts, zero !).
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

export function parseModelTiers(value: unknown): ModelTiersConfig {
  if (typeof value !== "object" || value === null) return {};
  const fast = formatModelRef(getProp(value, "fast"));
  const standard = formatModelRef(getProp(value, "standard"));
  const heavy = formatModelRef(getProp(value, "heavy"));
  return {
    fast: fast || undefined,
    standard: standard || undefined,
    heavy: heavy || undefined,
  };
}

export function formatShortModelName(modelRef: string, catalog: ModelEntry[]): string {
  const trimmed = modelRef.trim();
  if (!trimmed) return "Modelo predeterminado";
  const hashIdx = trimmed.indexOf("#");
  const baseRef = hashIdx > 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const variant = hashIdx > 0 ? trimmed.slice(hashIdx + 1) : "";
  const slashIdx = baseRef.indexOf("/");
  if (slashIdx > 0 && slashIdx < baseRef.length - 1) {
    const providerId = baseRef.slice(0, slashIdx);
    const modelId = baseRef.slice(slashIdx + 1);
    const match = catalog.find(
      (entry) => entry.providerId === providerId && entry.modelId === modelId,
    );
    const label = match && match.name ? match.name : modelId;
    return variant ? `${label} · ${variant}` : label;
  }
  return trimmed;
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "ahora";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.floor(diffHours / 24)}d`;
}

export function formatDayTimeHeader(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));
  const timeStr = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);
  if (diffDays === 0) return `Hoy a las ${timeStr}`;
  if (diffDays === 1) return `Ayer a las ${timeStr}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)} a las ${timeStr}`;
  }
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} a las ${timeStr}`;
}

export function formatElapsedTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs < 10 ? `0${secs}` : String(secs)}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins < 10 ? `0${remMins}` : String(remMins)}m`;
}

export function formatCountdown(untilTimestamp: number): string {
  if (!Number.isFinite(untilTimestamp)) return "";
  const diffMs = untilTimestamp - Date.now();
  if (diffMs <= 0) return "ahora";
  const totalSec = Math.ceil(diffMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const remMins = totalMin % 60;
  if (hours < 24) {
    return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatTokens(count: number): string {
  const n = Math.max(0, Math.round(count));
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function formatCost(usd: number): string {
  const safe = Math.max(0, Number.isFinite(usd) ? usd : 0);
  if (safe === 0) return "$0.00";
  if (safe < 0.01) return `$${safe.toFixed(4)}`;
  return `$${safe.toFixed(2)}`;
}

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

export function formatPrBadgeText(prNumber?: number, prInfo?: ThreadPrInfo): string {
  const base = prNumber !== undefined ? `#${prNumber}` : "PR";
  if (!prInfo) return base;
  if (prInfo.state === "MERGED") return `${base} · merged`;
  if (prInfo.state === "CLOSED") return `${base} · cerrada`;

  const parts: string[] = [base];
  if (prInfo.checkStatus === "passing") {
    parts.push("CI ✓");
  } else if (prInfo.checkStatus === "failing") {
    parts.push("CI ✗");
  } else if (prInfo.checkStatus === "pending") {
    parts.push("CI …");
  }

  const review = prInfo.reviewDecision?.trim().toUpperCase();
  if (review === "APPROVED") {
    parts.push("aprobada");
  } else if (review === "CHANGES_REQUESTED") {
    parts.push("cambios");
  } else if (review === "REVIEW_REQUIRED") {
    parts.push("revisión");
  }

  if (prInfo.mergeQueue) {
    parts.push("cola");
  }

  return parts.join(" · ");
}

export function getPrStatusColor(prInfo?: ThreadPrInfo): SemanticToken {
  if (!prInfo) return "status-success";
  if (prInfo.state === "MERGED") return "avatar-purple";
  if (prInfo.state === "CLOSED") return "text-muted";
  if (prInfo.checkStatus === "failing") return "status-danger";
  if (prInfo.checkStatus === "pending") return "status-warning";
  return "status-success";
}

export function getPrStatusTone(prInfo?: ThreadPrInfo): Tone | undefined {
  if (!prInfo) return "success";
  if (prInfo.state === "MERGED" || prInfo.state === "CLOSED") {
    return undefined;
  }
  if (prInfo.checkStatus === "failing") return "danger";
  if (prInfo.checkStatus === "pending") return "warning";
  return "success";
}

export function getPrPillFill(prInfo?: ThreadPrInfo): SemanticToken {
  if (!prInfo) return "status-success-bg";
  if (prInfo.state === "MERGED" || prInfo.state === "CLOSED") {
    return "surface-1";
  }
  if (prInfo.checkStatus === "failing") return "status-danger-bg";
  if (prInfo.checkStatus === "pending") return "status-warning-bg";
  return "status-success-bg";
}

function parseStringArray(raw: unknown): string[] | undefined {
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
  };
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

function formatAutomationTrigger(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (typeof raw !== "object" || raw === null) return "Programada";
  const t = getString(raw, "type");
  if (t === "every") {
    const every = getString(raw, "every");
    return every ? `Cada ${every}` : "Intervalo";
  }
  if (t === "cron") {
    const cron = getString(raw, "cron");
    return cron ? `Cron: ${cron}` : "Cron";
  }
  if (t === "at") {
    const at = getString(raw, "at");
    return at ? `En: ${at}` : "Una vez";
  }
  if (t === "event") {
    const server = getString(raw, "server") ?? "";
    const event = getString(raw, "event") ?? "";
    return event ? `Evento: ${server ? `${server}/` : ""}${event}` : "Evento";
  }
  const expr = getString(raw, "schedule") ?? getString(raw, "expression");
  return expr ?? "Programada";
}

export function parseAutomationsPayload(payload: unknown): {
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
      ? "Las automatizaciones están desactivadas en este servidor o proyecto."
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
    const name = getString(raw, "name") ?? getString(raw, "title") ?? "Automatización";
    const itemEnabled = getBool(raw, "enabled");
    const status =
      getString(raw, "status") ??
      (itemEnabled === false ? "paused" : "active");
    const triggerRaw = getProp(raw, "trigger") ?? getString(raw, "schedule");
    const triggerLabel =
      getString(raw, "triggerLabel") ?? formatAutomationTrigger(triggerRaw);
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

export function deriveContextLabel(target: string): string {
  const trimmed = target.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "Elemento";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const withoutProto = trimmed.replace(/^https?:\/\//, "");
    return withoutProto.length > 48 ? withoutProto.slice(0, 48) : withoutProto;
  }
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (slashIdx >= 0 && slashIdx < trimmed.length - 1) {
    return trimmed.slice(slashIdx + 1);
  }
  return trimmed;
}

export function formatSnoozedUntilLabel(snoozedUntil?: number): string {
  if (!snoozedUntil || !Number.isFinite(snoozedUntil)) return "Pospuesto";
  const d = new Date(snoozedUntil);
  const hh = d.getHours();
  const mm = d.getMinutes();
  const timeStr = `${hh < 10 ? `0${hh}` : String(hh)}:${mm < 10 ? `0${mm}` : String(mm)}`;
  const countdown = formatCountdown(snoozedUntil);
  return countdown && countdown !== "ahora"
    ? `Pospuesto hasta ${timeStr} (${countdown})`
    : `Pospuesto hasta ${timeStr}`;
}

export function formatQueuedLabel(thread: ThreadRecord, allThreads: ThreadRecord[]): string {
  const deps = thread.dependsOn ?? [];
  if (deps.length === 0) return "En cola esperando turno";
  const names = deps.map((depId) => {
    const match = allThreads.find((t) => t.id === depId);
    return match ? match.title : depId;
  });
  return `En cola · esperando a: ${names.join(", ")}`;
}

export function statusIcon(status: ThreadStatus): UiNode {
  if (status === "working") {
    return ui.loader({ size: 12 });
  }
  if (status === "waiting_on_you") {
    return ui.icon("circle-exclamation", { size: 13, tone: "warning" });
  }
  if (status === "ready_for_review") {
    return ui.icon("circle-check", { size: 13, tone: "success" });
  }
  if (status === "landing") {
    return ui.icon("branch", { size: 13, tone: "accent" });
  }
  if (status === "queued") {
    return ui.icon("bullet-list", { size: 12, color: "icon-weak" });
  }
  if (status === "snoozed") {
    return ui.icon("clock", { size: 12, color: "icon-weak" });
  }
  if (status === "resolved") {
    return ui.icon("check", { size: 12, color: "icon-weaker" });
  }
  return ui.icon("clock", { size: 12, color: "icon-weaker" });
}

export function statusLabel(status: ThreadStatus): string {
  if (status === "waiting_on_you") return "Esperando tu respuesta";
  if (status === "ready_for_review") return "Listo para revisar";
  if (status === "working") return "Trabajando";
  if (status === "landing") return "Integrando";
  if (status === "queued") return "En cola";
  if (status === "snoozed") return "Pospuesto";
  if (status === "resolved") return "Resuelto";
  return "Sin actividad";
}

export function contextItemIcon(kind: ContextItem["kind"]): IconName {
  if (kind === "repo") return "branch";
  if (kind === "folder") return "folder";
  if (kind === "file") return "file-document";
  return "link";
}

export function emptyTimelineState(): ThreadTimelineState {
  return {
    loading: false,
    loaded: false,
    error: null,
    sessionMissing: false,
    messages: [],
    todos: [],
    activeStep: null,
    pendingPermissions: [],
    pendingForms: [],
    model: "",
    updatedAt: 0,
  };
}

export function emptyAutomationsState(): AutomationsState {
  return {
    loading: false,
    loaded: false,
    disabled: false,
    disabledReason: null,
    error: null,
    items: [],
  };
}

export function emptyProjectUsageState(): ProjectUsageState {
  return {
    loading: false,
    loaded: false,
    error: null,
    usage: null,
  };
}

export function renderEmptyState(opts: {
  icon: IconName;
  title: string;
  body: string;
  actionLabel?: string;
  actionIcon?: IconName;
  onAction?: UiHandler;
  secondaryLabel?: string;
  onSecondary?: UiHandler;
}): UiNode {
  const actions: UiNode[] = [];
  if (opts.actionLabel && opts.onAction) {
    actions.push(
      ui.button({
        text: opts.actionLabel,
        ...(opts.actionIcon ? { icon: opts.actionIcon } : {}),
        size: "small",
        variant: "primary",
        onPress: opts.onAction,
      }),
    );
  }
  if (opts.secondaryLabel && opts.onSecondary) {
    actions.push(
      ui.button({
        text: opts.secondaryLabel,
        size: "small",
        variant: "ghost",
        onPress: opts.onSecondary,
      }),
    );
  }

  return ui.col({ w: "full", py: 20, px: 12, align: "center", gap: 8 }, [
    ui.icon(opts.icon, { size: 20, color: "icon-weaker" }),
    ui.text(opts.title, {
      size: 12,
      weight: "medium",
      color: "text-weak",
      textAlign: "center",
    }),
    ...(opts.body
      ? [
          ui.text(opts.body, {
            size: 11,
            color: "text-weaker",
            textAlign: "center",
            wrap: true,
          }),
        ]
      : []),
    ...(actions.length > 0
      ? [
          ui.row({ align: "center", justify: "center", gap: 6, pt: 2, wrap: true }, actions),
        ]
      : []),
  ]);
}

export function resolveTargetPath(target: string, baseDir: string): string {
  const trimmed = target.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("/") ||
    (trimmed.length >= 2 && trimmed[1] === ":") ||
    trimmed.startsWith("\\\\")
  ) {
    return trimmed;
  }
  const cleanBase = baseDir.replace(/[\\/]+$/, "");
  if (!cleanBase) return trimmed;
  const sep = cleanBase.includes("\\") ? "\\" : "/";
  const cleanTarget = trimmed.replace(/^[.\\/]+/, "");
  return `${cleanBase}${sep}${cleanTarget}`;
}
