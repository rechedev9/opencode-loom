import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

type ThreadStatus =
  | "waiting_on_you"
  | "ready_for_review"
  | "working"
  | "landing"
  | "idle"
  | "resolved";

interface ModelSelection {
  providerID?: string;
  modelID?: string;
  id?: string;
  variant?: string;
}

interface PendingPermission {
  requestID: string;
  title: string;
  detail: string;
}

interface TimelineMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: string[];
  createdAt?: number;
}

type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

interface TimelineTodo {
  id: string;
  content: string;
  status: TodoStatus;
}

interface ActiveStepInfo {
  label: string;
  tool?: string;
  startedAt?: number;
}

interface ThreadTimelineState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  sessionMissing: boolean;
  messages: TimelineMessage[];
  todos: TimelineTodo[];
  activeStep: ActiveStepInfo | null;
  pendingPermissions: PendingPermission[];
  model: string;
  updatedAt: number;
}

interface ProjectSummary {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  pinned: boolean;
  paused: boolean;
  waitingCount: number;
  workingCount: number;
  reviewCount: number;
  totalThreads: number;
  updatedAt: number;
}

interface ThreadRecord {
  id: string;
  projectID: string;
  sessionID: string;
  title: string;
  goal: string;
  status: ThreadStatus;
  subtitle: string;
  waitingReason?: string;
  directory: string;
  worktreeDirectory?: string;
  branch?: string;
  prUrl?: string;
  prNumber?: number;
  model?: string | ModelSelection;
  pendingPermission?: unknown;
  pendingPermissions?: unknown[];
  createdAt: number;
  updatedAt: number;
  lastReportedSummary?: string;
}

interface MemoryEntry {
  key: string;
  content: string;
  updatedAt: number;
}

interface ArtifactRecord {
  id: string;
  title: string;
  path: string;
  summary: string;
  createdAt: number;
}

interface ContextItem {
  id: string;
  kind: "repo" | "folder" | "file" | "url";
  label: string;
  target: string;
}

interface ProjectRecord {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  instructions: string;
  pinned: boolean;
  paused: boolean;
  coordinatorModel?: string | ModelSelection;
  threadModel?: string | ModelSelection;
  contextItems: ContextItem[];
  memory: MemoryEntry[];
  artifacts: ArtifactRecord[];
}

interface ProjectSnapshot {
  project: ProjectRecord;
  threads: ThreadRecord[];
}

interface GroupSpec {
  status: ThreadStatus;
  label: string;
  defaultOpen: boolean;
}

const GROUP_ORDER: GroupSpec[] = [
  { status: "waiting_on_you", label: "Esperando tu respuesta", defaultOpen: true },
  { status: "ready_for_review", label: "Listos para revisar", defaultOpen: true },
  { status: "working", label: "Trabajando", defaultOpen: true },
  { status: "landing", label: "Integrando", defaultOpen: true },
  { status: "idle", label: "Inactivos", defaultOpen: true },
  { status: "resolved", label: "Resueltos", defaultOpen: false },
];

const LABEL_MUTED: UiTextProps = Object.freeze({ size: 11, weight: "semibold", color: "text-muted" });
const LABEL_FIELD: UiTextProps = Object.freeze({ size: 12, weight: "medium", color: "text-strong" });
const TEXT_HINT: UiTextProps = Object.freeze({ size: 11, color: "text-weak" });
const TEXT_FAINT: UiTextProps = Object.freeze({ size: 11, color: "text-weaker" });

// Safe object accessors compatible with Psychoscript.
function getProp(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) return undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) return v;
  }
  return undefined;
}

function getString(obj: unknown, key: string): string | undefined {
  const value = getProp(obj, key);
  return typeof value === "string" ? value : undefined;
}

function getNumber(obj: unknown, key: string): number | undefined {
  const value = getProp(obj, key);
  return typeof value === "number" ? value : undefined;
}

function getBool(obj: unknown, key: string): boolean | undefined {
  const value = getProp(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

function getArray(obj: unknown, key: string): unknown[] | undefined {
  const value = getProp(obj, key);
  return Array.isArray(value) ? value : undefined;
}

function isValidThreadStatus(value: unknown): value is ThreadStatus {
  return (
    value === "waiting_on_you" ||
    value === "ready_for_review" ||
    value === "working" ||
    value === "landing" ||
    value === "idle" ||
    value === "resolved"
  );
}

function unwrapRpc(json: unknown): unknown {
  const output = getProp(json, "output");
  return output !== undefined ? output : json;
}

function isProjectSnapshot(value: unknown): value is ProjectSnapshot {
  const project = getProp(value, "project");
  const threads = getProp(value, "threads");
  return (
    typeof project === "object" &&
    project !== null &&
    typeof getProp(project, "coordinatorSessionID") === "string" &&
    Array.isArray(threads)
  );
}

function isProjectSummaryList(value: unknown): value is ProjectSummary[] {
  return Array.isArray(value);
}

function formatModelRef(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value !== "object" || value === null) return "";
  const providerID = getString(value, "providerID");
  const modelID = getString(value, "modelID") ?? getString(value, "id");
  const variant = getString(value, "variant");
  if (!providerID || !modelID) return "";
  return variant ? `${providerID}/${modelID}#${variant}` : `${providerID}/${modelID}`;
}

function formatShortModelName(modelRef: string, catalog: ModelEntry[]): string {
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

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "ahora";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.floor(diffHours / 24)}d`;
}

function formatElapsedTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs < 10 ? `0${secs}` : String(secs)}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins < 10 ? `0${remMins}` : String(remMins)}m`;
}

function parseSinglePermission(raw: unknown): PendingPermission | null {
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

function extractPendingPermissions(source: unknown): PendingPermission[] {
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

function mergePermissions(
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

function parseTimelineMessages(payload: unknown): TimelineMessage[] {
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
        const name = typeof entry === "string" ? entry : getString(entry, "name") ?? getString(entry, "tool");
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

function parseTimelineTodos(payload: unknown): TimelineTodo[] {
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

function parseActiveStep(payload: unknown): ActiveStepInfo | null {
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

function extractEventSessionId(event: ServerEvent<unknown>): string | undefined {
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

function mergeThreadFromPayload(existing: ThreadRecord, raw: unknown): ThreadRecord {
  if (typeof raw !== "object" || raw === null) return existing;
  const nextStatusRaw = getProp(raw, "status");
  const status: ThreadStatus = isValidThreadStatus(nextStatusRaw) ? nextStatusRaw : existing.status;
  const subtitle = getString(raw, "subtitle") ?? existing.subtitle;
  const waitingReason = getString(raw, "waitingReason");
  const branch = getString(raw, "branch") ?? existing.branch;
  const prUrl = getString(raw, "prUrl") ?? existing.prUrl;
  const prNumber = getNumber(raw, "prNumber") ?? existing.prNumber;
  const updatedAt = getNumber(raw, "updatedAt") ?? existing.updatedAt;
  const lastReportedSummary =
    getString(raw, "lastReportedSummary") ?? existing.lastReportedSummary;
  const sessionID = getString(raw, "sessionID") ?? existing.sessionID;
  const modelRef = formatModelRef(getProp(raw, "model"));

  return {
    ...existing,
    sessionID,
    status,
    subtitle,
    waitingReason: waitingReason !== undefined ? waitingReason : status === "waiting_on_you" ? existing.waitingReason : undefined,
    branch,
    prUrl,
    prNumber,
    model: modelRef || undefined,
    updatedAt,
    lastReportedSummary,
  };
}

function statusIcon(status: ThreadStatus): UiNode {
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
  if (status === "resolved") {
    return ui.icon("check", { size: 13, color: "icon-weaker" });
  }
  return ui.icon("clock", { size: 13, color: "icon-weak" });
}

function contextItemIcon(kind: ContextItem["kind"]): IconName {
  if (kind === "repo") return "branch";
  if (kind === "folder") return "folder";
  if (kind === "file") return "file-document";
  return "link";
}

function emptyTimelineState(): ThreadTimelineState {
  return {
    loading: false,
    loaded: false,
    error: null,
    sessionMissing: false,
    messages: [],
    todos: [],
    activeStep: null,
    pendingPermissions: [],
    model: "",
    updatedAt: 0,
  };
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const Menu = ctx.GetService("Menu");
  const Links = ctx.GetService("Links");
  const Models = ctx.GetService("Models");
  const changed = ctx.CreateSignal();

  let projects: ProjectSummary[] = [];
  const snapshotsBySession = new Map<string, ProjectSnapshot>();
  const snapshotsByProject = new Map<string, ProjectSnapshot>();
  const selectedThreadByProject = new Map<string, string>();
  const timelinesByThread = new Map<string, ThreadTimelineState>();
  const timelineInFlight = new Set<string>();
  const pendingPermissionBusy = new Set<string>();

  let activeTab: "threads" | "context" = "threads";
  let selectedThreadId: string | null = null;
  let lastError: string | null = null;
  let loading = false;
  let lastLoadedSessionId: string | null = null;
  let timelineRevision = 0;
  let modelsCatalogVersion = 0;

  // Live thread updates (throttled ~500ms) + working elapsed ticker
  const LIVE_TIMELINE_THROTTLE_MS = 500;
  let lastLiveTimelineFetchAt = 0;
  let pendingLiveTimelineTask: TaskHandle | null = null;
  let pendingLiveTimelineThreadId: string | null = null;
  let liveElapsedTick = 0;
  let liveElapsedTask: TaskHandle | null = null;

  let cleaningMode: "idle" | "resolved" | null = null;
  let creatingProject = false;
  let sendingReply = false;
  let settingModelThreadId: string | null = null;
  let deletingThreadId: string | null = null;

  // Settings dialog state
  let settingsProjectId: string | null = null;
  let settingsPinned = true;
  let settingsPaused = false;
  let savingSettings = false;
  let addingMemory = false;
  let memoryBusyKey: string | null = null;

  const openGroups: Record<string, boolean> = {
    waiting_on_you: true,
    ready_for_review: true,
    working: true,
    landing: true,
    idle: true,
    resolved: false,
  };

  // Panel & reply editors
  const filterEditor = ctx.CreateEditor("");
  const replyEditor = ctx.CreateEditor("");

  // New project dialog editors
  const nameEditor = ctx.CreateEditor("");
  const goalEditor = ctx.CreateEditor("");
  const directoryEditor = ctx.CreateEditor("");
  const instructionsEditor = ctx.CreateEditor("");

  // Project settings dialog editors
  const settingsNameEditor = ctx.CreateEditor("");
  const settingsGoalEditor = ctx.CreateEditor("");
  const settingsInstructionsEditor = ctx.CreateEditor("");
  const settingsCoordinatorModelEditor = ctx.CreateEditor("");
  const settingsThreadModelEditor = ctx.CreateEditor("");
  const memoryKeyEditor = ctx.CreateEditor("");
  const memoryContentEditor = ctx.CreateEditor("");

  function applySessionOwnership(snapshot: ProjectSnapshot): void {
    Sessions.SetOwner(snapshot.project.coordinatorSessionID, {
      badge: "Proyecto",
      hideFromList: false,
    });
    for (const thread of snapshot.threads) {
      Sessions.SetOwner(thread.sessionID, {
        badge: snapshot.project.name,
        hideFromList: true,
      });
    }
  }

  function storeSnapshot(snapshot: ProjectSnapshot): void {
    snapshotsByProject.set(snapshot.project.id, snapshot);
    snapshotsBySession.set(snapshot.project.coordinatorSessionID, snapshot);
    for (const thread of snapshot.threads) {
      snapshotsBySession.set(thread.sessionID, snapshot);
    }
    applySessionOwnership(snapshot);
  }

  function findThreadById(threadID: string): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const match = routedSnap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    for (const snap of snapshotsByProject.values()) {
      const match = snap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    return null;
  }

  function applyThreadSnapshotUpdate(threadID: string, rawThread: unknown): void {
    if (typeof rawThread !== "object" || rawThread === null) return;
    for (const [projectId, snap] of snapshotsByProject.entries()) {
      const idx = snap.threads.findIndex((t) => t.id === threadID);
      if (idx === -1) continue;
      const prev = snap.threads[idx];
      if (!prev) continue;
      const merged = mergeThreadFromPayload(prev, rawThread);
      const nextThreads = snap.threads.map((t, i) => (i === idx ? merged : t));
      const nextSnap: ProjectSnapshot = { project: snap.project, threads: nextThreads };
      snapshotsByProject.set(projectId, nextSnap);
      snapshotsBySession.set(nextSnap.project.coordinatorSessionID, nextSnap);
      for (const item of nextThreads) {
        snapshotsBySession.set(item.sessionID, nextSnap);
      }
      return;
    }
  }

  function getOpenThreadForActiveProject(): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const remembered = selectedThreadByProject.get(routedSnap.project.id);
      if (!remembered) return null;
      return routedSnap.threads.find((t) => t.id === remembered) ?? null;
    }
    return selectedThreadId ? findThreadById(selectedThreadId) : null;
  }

  function ensureLiveElapsedTicker(): void {
    const activeThread = getOpenThreadForActiveProject();
    const shouldTick = Boolean(activeThread && activeThread.status === "working");
    if (!shouldTick) {
      if (liveElapsedTask) {
        liveElapsedTask.cancel();
        liveElapsedTask = null;
      }
      return;
    }
    if (liveElapsedTask) return;
    liveElapsedTask = task.delay(1, () => {
      liveElapsedTask = null;
      const current = getOpenThreadForActiveProject();
      if (!current || current.status !== "working") return;
      liveElapsedTick += 1;
      changed.Fire();
      ensureLiveElapsedTicker();
    });
  }

  function loadThreadTimeline(threadID: string, silent = false): void {
    if (timelineInFlight.has(threadID)) return;
    timelineInFlight.add(threadID);
    const existing = timelinesByThread.get(threadID) ?? emptyTimelineState();
    if (!silent) {
      timelinesByThread.set(threadID, {
        ...existing,
        loading: true,
        error: null,
      });
      timelineRevision += 1;
      changed.Fire();
    }

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getThreadTimeline", {
          threadID,
          limit: 30,
        });
        const current = timelinesByThread.get(threadID) ?? emptyTimelineState();
        if (!res.ok) {
          timelinesByThread.set(threadID, {
            ...current,
            loading: false,
            loaded: true,
            error: res.error ?? `Error ${res.status}`,
            sessionMissing: res.status === 404 ? true : current.sessionMissing,
            updatedAt: Date.now(),
          });
        } else {
          const payload = unwrapRpc(res.json);
          const messages = parseTimelineMessages(payload);
          const todos = parseTimelineTodos(payload);
          const activeStep = parseActiveStep(payload);
          const sessionMissing = getBool(payload, "sessionMissing") ?? false;
          const threadObj = getProp(payload, "thread");
          const payloadPerms = mergePermissions(
            extractPendingPermissions(payload),
            extractPendingPermissions(threadObj),
          );
          const model =
            formatModelRef(getProp(payload, "model")) ||
            formatModelRef(getProp(threadObj, "model")) ||
            current.model;

          if (threadObj) {
            applyThreadSnapshotUpdate(threadID, threadObj);
          }

          timelinesByThread.set(threadID, {
            loading: false,
            loaded: true,
            error: null,
            sessionMissing,
            messages,
            todos,
            activeStep,
            pendingPermissions: payloadPerms,
            model,
            updatedAt: Date.now(),
          });
        }
      } catch (err) {
        const current = timelinesByThread.get(threadID) ?? emptyTimelineState();
        timelinesByThread.set(threadID, {
          ...current,
          loading: false,
          loaded: true,
          error: String(err),
          updatedAt: Date.now(),
        });
      } finally {
        timelineInFlight.delete(threadID);
        timelineRevision += 1;
        ensureLiveElapsedTicker();
        changed.Fire();
      }
    });
  }

  function scheduleLiveTimelineReload(threadID: string): void {
    const now = Date.now();
    const elapsed = now - lastLiveTimelineFetchAt;
    if (elapsed >= LIVE_TIMELINE_THROTTLE_MS && !timelineInFlight.has(threadID)) {
      if (pendingLiveTimelineTask) {
        pendingLiveTimelineTask.cancel();
        pendingLiveTimelineTask = null;
      }
      pendingLiveTimelineThreadId = null;
      lastLiveTimelineFetchAt = now;
      loadThreadTimeline(threadID, true);
      return;
    }

    pendingLiveTimelineThreadId = threadID;
    if (pendingLiveTimelineTask) return;
    const waitMs = Math.max(120, LIVE_TIMELINE_THROTTLE_MS - elapsed);
    pendingLiveTimelineTask = task.delay(waitMs / 1000, () => {
      pendingLiveTimelineTask = null;
      const targetId = pendingLiveTimelineThreadId;
      pendingLiveTimelineThreadId = null;
      if (!targetId || targetId !== selectedThreadId) return;
      lastLiveTimelineFetchAt = Date.now();
      loadThreadTimeline(targetId, true);
    });
  }

  function refreshAll(explicitSessionId?: string): void {
    loading = true;
    lastError = null;
    task.spawn(async () => {
      try {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (!listRes.ok) {
          lastError = `RPC listProjects falló (${listRes.status}): ${listRes.error ?? listRes.text}`;
        } else {
          const listPayload = unwrapRpc(listRes.json);
          const rawProjects = getProp(listPayload, "projects");
          if (isProjectSummaryList(rawProjects)) {
            projects = rawProjects;
          }
        }

        const targetSessionId = explicitSessionId ?? Sessions.Routed()?.id;
        if (targetSessionId) {
          lastLoadedSessionId = targetSessionId;
          const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
            sessionID: targetSessionId,
          });
          if (!snapRes.ok) {
            lastError = `RPC getProject falló (${snapRes.status}): ${snapRes.error ?? snapRes.text}`;
          } else {
            const snapPayload = unwrapRpc(snapRes.json);
            const rawSnap = getProp(snapPayload, "snapshot");
            if (isProjectSnapshot(rawSnap)) {
              storeSnapshot(rawSnap);
              const rememberedId = selectedThreadByProject.get(rawSnap.project.id) ?? null;
              if (rememberedId) {
                if (rawSnap.threads.some((t) => t.id === rememberedId)) {
                  selectedThreadId = rememberedId;
                } else {
                  selectedThreadByProject.delete(rawSnap.project.id);
                  if (selectedThreadId === rememberedId) {
                    selectedThreadId = null;
                  }
                }
              } else if (
                selectedThreadId &&
                !rawSnap.threads.some((t) => t.id === selectedThreadId)
              ) {
                selectedThreadId = null;
              }
              for (const thread of rawSnap.threads) {
                if (thread.status === "waiting_on_you") {
                  loadThreadTimeline(thread.id, true);
                }
              }
            }
          }
        }
      } catch (err) {
        lastError = String(err);
      } finally {
        loading = false;
        ensureLiveElapsedTicker();
        changed.Fire();
        if (selectedThreadId) {
          loadThreadTimeline(selectedThreadId, true);
        }
      }
    });
  }

  function openProject(project: ProjectSummary): void {
    const remembered = selectedThreadByProject.get(project.id) ?? null;
    selectedThreadId = remembered;
    Tabs.Open({ sessionId: project.coordinatorSessionID, focus: true });
    Layout.OpenPanel("overview");
    ensureLiveElapsedTicker();
    changed.Fire();
    refreshAll(project.coordinatorSessionID);
  }

  function openThreadTab(thread: ThreadRecord): void {
    Tabs.Open({ sessionId: thread.sessionID, focus: true });
  }

  function selectThread(thread: ThreadRecord): void {
    selectedThreadId = thread.id;
    selectedThreadByProject.set(thread.projectID, thread.id);
    replyEditor.SetText("");
    ensureLiveElapsedTicker();
    changed.Fire();
    loadThreadTimeline(thread.id, false);
  }

  function closeSelectedThread(projectId: string): void {
    selectedThreadByProject.delete(projectId);
    selectedThreadId = null;
    ensureLiveElapsedTicker();
    changed.Fire();
  }

  function openNewProjectDialog(): void {
    nameEditor.SetText("");
    goalEditor.SetText("");
    directoryEditor.SetText("");
    instructionsEditor.SetText("");
    Dialog.Open("new-project");
  }

  function openProjectSettings(snap: ProjectSnapshot): void {
    settingsProjectId = snap.project.id;
    snapshotsByProject.set(snap.project.id, snap);
    settingsNameEditor.SetText(snap.project.name);
    settingsGoalEditor.SetText(snap.project.goal);
    settingsInstructionsEditor.SetText(snap.project.instructions);
    settingsCoordinatorModelEditor.SetText(formatModelRef(snap.project.coordinatorModel));
    settingsThreadModelEditor.SetText(formatModelRef(snap.project.threadModel));
    settingsPinned = snap.project.pinned;
    settingsPaused = snap.project.paused;
    memoryKeyEditor.SetText("");
    memoryContentEditor.SetText("");
    changed.Fire();
    Dialog.Open("project-settings");
  }

  function openProjectSettingsBySummary(project: ProjectSummary): void {
    const cached = snapshotsByProject.get(project.id);
    if (cached) {
      openProjectSettings(cached);
      return;
    }
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "getProject", {
        projectID: project.id,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudieron cargar los ajustes del proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
        openProjectSettings(rawSnap);
      } else {
        Toast.Show({ title: "No se encontró el proyecto", variant: "error" });
      }
    });
  }

  function handleToggleProjectPin(project: ProjectSummary): void {
    const nextPinned = !project.pinned;
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
        projectID: project.id,
        pinned: nextPinned,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo actualizar el proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
      }
      Toast.Show({
        title: nextPinned ? "Proyecto fijado" : "Proyecto desfijado",
        variant: "success",
      });
      refreshAll();
    });
  }

  function handleToggleProjectPause(project: ProjectSummary): void {
    const nextPaused = !project.paused;
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
        projectID: project.id,
        paused: nextPaused,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo cambiar el estado del proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
      }
      Toast.Show({
        title: nextPaused ? "Proyecto pausado" : "Proyecto reanudado",
        variant: "success",
      });
      refreshAll();
    });
  }

  function handleDeleteProject(project: ProjectSummary): void {
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: `Eliminar "${project.name}"`,
        body: "Se eliminará el proyecto y su lista de hilos registrados. Esta acción no se puede deshacer.",
        confirmLabel: "Eliminar proyecto",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;

      const res = await Server.RpcAsync<unknown>("projects", "deleteProject", {
        projectID: project.id,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo eliminar el proyecto",
          variant: "error",
        });
        return;
      }

      const deletedSnap = snapshotsByProject.get(project.id);
      if (deletedSnap) {
        snapshotsBySession.delete(deletedSnap.project.coordinatorSessionID);
        for (const t of deletedSnap.threads) {
          snapshotsBySession.delete(t.sessionID);
          timelinesByThread.delete(t.id);
          if (selectedThreadId === t.id) {
            selectedThreadId = null;
          }
        }
      }
      snapshotsByProject.delete(project.id);
      selectedThreadByProject.delete(project.id);
      projects = projects.filter((item) => item.id !== project.id);
      ensureLiveElapsedTicker();
      changed.Fire();
      Toast.Show({ title: `Proyecto "${project.name}" eliminado`, variant: "success" });
      refreshAll();
    });
  }

  function handleDeleteThread(thread: ThreadRecord, sessionId: string): void {
    if (deletingThreadId === thread.id) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: "Borrar hilo",
        body: `Se eliminará "${thread.title}" y su sesión asociada. Esta acción no se puede deshacer.`,
        confirmLabel: "Borrar hilo",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;

      deletingThreadId = thread.id;
      changed.Fire();
      try {
        let res = await Server.RpcAsync<unknown>("projects", "deleteThread", {
          threadID: thread.id,
          removeSession: true,
        });
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "deleteThread", {
            threadID: thread.id,
          });
        }
        if (!res.ok && res.status === 404) {
          res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
            projectID: thread.projectID,
            threadIDs: [thread.id],
            mode: "delete",
            removeSessions: true,
          });
        }
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo borrar el hilo",
            variant: "error",
          });
        } else {
          if (selectedThreadByProject.get(thread.projectID) === thread.id) {
            selectedThreadByProject.delete(thread.projectID);
          }
          if (selectedThreadId === thread.id) {
            selectedThreadId = null;
          }
          timelinesByThread.delete(thread.id);
          Toast.Show({ title: "Hilo eliminado", variant: "success" });
          refreshAll(sessionId);
        }
      } finally {
        deletingThreadId = null;
        ensureLiveElapsedTicker();
        changed.Fire();
      }
    });
  }

  function handleSetThreadModel(thread: ThreadRecord, model: string, sessionId: string): void {
    if (settingModelThreadId === thread.id) return;
    settingModelThreadId = thread.id;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "setThreadModel", {
          threadID: thread.id,
          model,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo cambiar el modelo del hilo",
            variant: "error",
          });
        } else {
          const cached = timelinesByThread.get(thread.id);
          if (cached) {
            timelinesByThread.set(thread.id, {
              ...cached,
              model,
            });
            timelineRevision += 1;
          }
          const payload = unwrapRpc(res.json);
          const updatedThread = getProp(payload, "thread");
          if (updatedThread) {
            applyThreadSnapshotUpdate(thread.id, updatedThread);
          }
          Toast.Show({
            title: model
              ? `Modelo actualizado: ${formatShortModelName(model, Models.List())}`
              : "Modelo restablecido al predeterminado",
            variant: "success",
          });
          refreshAll(sessionId);
          loadThreadTimeline(thread.id, true);
        }
      } finally {
        settingModelThreadId = null;
        changed.Fire();
      }
    });
  }

  function openThreadModelPicker(
    thread: ThreadRecord,
    currentModelRef: string,
    projectDefaultModel: string,
    anchorKey: string,
    sessionId: string,
  ): void {
    task.spawn(async () => {
      const catalog = Models.List();
      const normalizedCurrent = currentModelRef.includes("#")
        ? currentModelRef.slice(0, currentModelRef.indexOf("#"))
        : currentModelRef;

      const byProvider = new Map<string, { label: string; entries: ModelEntry[] }>();
      for (const entry of catalog) {
        const key = entry.providerId;
        const existing = byProvider.get(key);
        if (existing) {
          existing.entries.push(entry);
        } else {
          byProvider.set(key, {
            label: entry.providerName || entry.providerId,
            entries: [entry],
          });
        }
      }

      const providerGroups = Array.from(byProvider.entries()).sort((a, b) => {
        const aSelected = normalizedCurrent.startsWith(`${a[0]}/`) ? 0 : 1;
        const bSelected = normalizedCurrent.startsWith(`${b[0]}/`) ? 0 : 1;
        if (aSelected !== bSelected) return aSelected - bSelected;
        return a[1].label.localeCompare(b[1].label);
      });

      const items: MenuEntry[] = [
        {
          id: "__default__",
          title: "Predeterminado del proyecto",
          detail: projectDefaultModel
            ? formatShortModelName(projectDefaultModel, catalog)
            : undefined,
          checked: !formatModelRef(thread.model) && !currentModelRef,
        },
      ];

      if (providerGroups.length > 0) {
        items.push({ kind: "separator" });
        const useSubmenus = catalog.length > 18 && providerGroups.length > 1;
        for (const [, group] of providerGroups) {
          const sortedEntries = [...group.entries].sort((a, b) =>
            (a.name || a.modelId).localeCompare(b.name || b.modelId),
          );
          if (useSubmenus) {
            const hasActive = sortedEntries.some(
              (entry) => `${entry.providerId}/${entry.modelId}` === normalizedCurrent,
            );
            items.push({
              id: `provider:${group.label}`,
              title: group.label,
              detail: String(sortedEntries.length),
              checked: hasActive,
              children: sortedEntries.map((entry) => {
                const ref = `${entry.providerId}/${entry.modelId}`;
                return {
                  id: ref,
                  title: entry.name || entry.modelId,
                  detail: entry.free ? "gratis" : undefined,
                  checked: normalizedCurrent === ref,
                };
              }),
            });
          } else {
            items.push({ kind: "group", title: group.label });
            for (const entry of sortedEntries) {
              const ref = `${entry.providerId}/${entry.modelId}`;
              items.push({
                id: ref,
                title: entry.name || entry.modelId,
                detail: entry.free ? "gratis" : undefined,
                checked: normalizedCurrent === ref,
              });
            }
          }
        }
      }

      items.push({ kind: "separator" });
      items.push({
        id: "__custom__",
        title: "Escribir modelo manualmente...",
        icon: "edit",
      });

      const picked = await Menu.OpenAsync({
        anchorKey,
        side: "top",
        align: "end",
        minWidth: 240,
        label: "Modelo del hilo",
        items,
      });

      if (!picked) return;
      if (picked === "__default__") {
        handleSetThreadModel(thread, "", sessionId);
        return;
      }
      if (picked === "__custom__") {
        const entered = await Dialog.PromptAsync({
          title: "Modelo del hilo",
          body: "Introduce la referencia del modelo (ej. provider/model o provider/model#high).",
          initial: currentModelRef,
          placeholder: "google-ai-plan/gemini-4-neon#high",
          confirmLabel: "Aplicar",
          cancelLabel: "Cancelar",
        });
        if (entered === null) return;
        const trimmed = entered.trim();
        if (!trimmed) return;
        handleSetThreadModel(thread, trimmed, sessionId);
        return;
      }
      if (picked.startsWith("provider:")) return;
      handleSetThreadModel(thread, picked, sessionId);
    });
  }

  function handleReplyPermission(
    threadID: string,
    requestID: string,
    decision: "once" | "reject",
    sessionId?: string,
  ): void {
    if (pendingPermissionBusy.has(requestID)) return;
    pendingPermissionBusy.add(requestID);
    changed.Fire();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "replyPermission", {
          threadID,
          requestID,
          decision,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo responder al permiso",
            variant: "error",
          });
        } else {
          const cached = timelinesByThread.get(threadID);
          if (cached) {
            timelinesByThread.set(threadID, {
              ...cached,
              pendingPermissions: cached.pendingPermissions.filter(
                (item) => item.requestID !== requestID,
              ),
            });
            timelineRevision += 1;
          }
          Toast.Show({
            title: decision === "once" ? "Permiso aprobado" : "Permiso denegado",
            variant: "success",
          });
          refreshAll(sessionId);
          if (selectedThreadId === threadID) {
            loadThreadTimeline(threadID, true);
          }
        }
      } finally {
        pendingPermissionBusy.delete(requestID);
        changed.Fire();
      }
    });
  }

  function handleCleanupIdle(projectID: string, sessionId?: string): void {
    if (cleaningMode !== null) return;
    cleaningMode = "idle";
    changed.Fire();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["idle"],
          mode: "resolve",
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudieron archivar los hilos inactivos",
            variant: "error",
          });
        } else {
          const payload = unwrapRpc(res.json);
          const affected = getNumber(payload, "affected");
          Toast.Show({
            title:
              affected !== undefined
                ? `${affected} ${affected === 1 ? "hilo inactivo archivado" : "hilos inactivos archivados"}`
                : "Hilos inactivos archivados",
            variant: "success",
          });
          refreshAll(sessionId);
        }
      } finally {
        cleaningMode = null;
        changed.Fire();
      }
    });
  }

  function handleDeleteResolved(
    projectID: string,
    resolvedCount: number,
    sessionId?: string,
  ): void {
    if (cleaningMode !== null) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: "Borrar hilos resueltos",
        body:
          resolvedCount === 1
            ? "Se eliminará 1 hilo resuelto y su sesión asociada. Esta acción no se puede deshacer."
            : `Se eliminarán ${resolvedCount} hilos resueltos y sus sesiones asociadas. Esta acción no se puede deshacer.`,
        confirmLabel: "Borrar resueltos",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;

      cleaningMode = "resolved";
      changed.Fire();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["resolved"],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudieron borrar los hilos resueltos",
            variant: "error",
          });
        } else {
          const payload = unwrapRpc(res.json);
          const affected = getNumber(payload, "affected");
          Toast.Show({
            title:
              affected !== undefined
                ? `${affected} ${affected === 1 ? "hilo resuelto eliminado" : "hilos resueltos eliminados"}`
                : "Hilos resueltos eliminados",
            variant: "success",
          });
          refreshAll(sessionId);
        }
      } finally {
        cleaningMode = null;
        changed.Fire();
      }
    });
  }

  function submitThreadReply(thread: ThreadRecord, sessionId: string): void {
    const msg = replyEditor.Text().trim();
    if (!msg || sendingReply) return;
    sendingReply = true;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "sendToThread", {
          threadID: thread.id,
          message: msg,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo enviar el mensaje al hilo",
            variant: "error",
          });
        } else {
          replyEditor.SetText("");
          const payload = unwrapRpc(res.json);
          const updatedThread = getProp(payload, "thread");
          if (updatedThread) {
            applyThreadSnapshotUpdate(thread.id, updatedThread);
          }
          const cached = timelinesByThread.get(thread.id);
          if (cached && (cached.sessionMissing || cached.error)) {
            timelinesByThread.set(thread.id, {
              ...cached,
              sessionMissing: false,
              error: null,
            });
            timelineRevision += 1;
          }
          refreshAll(sessionId);
          loadThreadTimeline(thread.id, true);
        }
      } finally {
        sendingReply = false;
        changed.Fire();
      }
    });
  }

  function handleSaveProjectSettings(snap: ProjectSnapshot): void {
    const name = settingsNameEditor.Text().trim();
    if (!name) {
      Toast.Show({ title: "El nombre del proyecto no puede estar vacío", variant: "error" });
      return;
    }
    if (savingSettings) return;
    savingSettings = true;
    changed.Fire();

    const goal = settingsGoalEditor.Text().trim();
    const instructions = settingsInstructionsEditor.Text().trim();
    const coordinatorModel = settingsCoordinatorModelEditor.Text().trim();
    const threadModel = settingsThreadModelEditor.Text().trim();

    task.spawn(async () => {
      try {
        let res = await Server.RpcAsync<unknown>("projects", "updateProject", {
          projectID: snap.project.id,
          name,
          goal,
          instructions,
          pinned: settingsPinned,
          paused: settingsPaused,
          coordinatorModel,
          threadModel,
        });

        // Fallback if connected to a v0.1 server whose schema rejects model fields.
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID: snap.project.id,
            name,
            goal,
            instructions,
            pinned: settingsPinned,
            paused: settingsPaused,
          });
        }

        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (res.ok && isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
          Toast.Show({ title: "Ajustes del proyecto guardados", variant: "success" });
          Dialog.Close();
          refreshAll(Sessions.Routed()?.id);
        } else {
          Toast.Show({
            title: res.error ?? "No se pudieron guardar los ajustes",
            variant: "error",
          });
        }
      } finally {
        savingSettings = false;
        changed.Fire();
      }
    });
  }

  function handleWriteMemory(projectID: string): void {
    const key = memoryKeyEditor.Text().trim();
    const content = memoryContentEditor.Text().trim();
    if (!key || !content || addingMemory) return;

    addingMemory = true;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "writeMemory", {
          projectID,
          key,
          content,
        });
        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (res.ok && isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
          memoryKeyEditor.SetText("");
          memoryContentEditor.SetText("");
          Toast.Show({ title: `Memoria "${key}" guardada`, variant: "success" });
        } else {
          Toast.Show({
            title: res.error ?? "No se pudo guardar la memoria",
            variant: "error",
          });
        }
      } finally {
        addingMemory = false;
        changed.Fire();
      }
    });
  }

  function handleDeleteMemory(projectID: string, key: string): void {
    if (memoryBusyKey === key) return;
    memoryBusyKey = key;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteMemory", {
          projectID,
          key,
        });
        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (res.ok && isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
          Toast.Show({ title: `Memoria "${key}" eliminada`, variant: "success" });
        } else {
          Toast.Show({
            title: res.error ?? "No se pudo borrar la entrada de memoria",
            variant: "error",
          });
        }
      } finally {
        memoryBusyKey = null;
        changed.Fire();
      }
    });
  }

  function renderPermissionCard(
    view: View,
    threadID: string,
    perm: PendingPermission,
    sessionId: string,
    compact: boolean,
  ): UiNode {
    const busy = pendingPermissionBusy.has(perm.requestID);
    return ui.frame(
      {
        key: `perm-${threadID}-${perm.requestID}`,
        direction: "col",
        w: "full",
        px: compact ? 8 : 10,
        py: compact ? 6 : 8,
        gap: 6,
        radius: 6,
        fill: "status-warning-bg",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        ui.row({ w: "full", align: "center", gap: 6 }, [
          ui.icon("shield", { size: 12, tone: "warning" }),
          ui.text(perm.title, {
            size: 11,
            weight: "semibold",
            color: "text-strong",
            noWrap: true,
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ...(perm.detail
          ? [
              ui.text(perm.detail, {
                size: 11,
                color: "text-base",
                mono: true,
                maxLines: compact ? 2 : 4,
              }),
            ]
          : []),
        ui.row({ w: "full", align: "center", gap: 6 }, [
          ui.button({
            text: busy ? "..." : "Aprobar",
            icon: "check",
            size: "small",
            variant: "primary",
            disabled: busy,
            onPress: view.Handler(() =>
              handleReplyPermission(threadID, perm.requestID, "once", sessionId),
            ),
          }),
          ui.button({
            text: "Denegar",
            icon: "close",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() =>
              handleReplyPermission(threadID, perm.requestID, "reject", sessionId),
            ),
          }),
        ]),
      ],
    );
  }

  function renderChecklistCard(todos: TimelineTodo[]): UiNode {
    const completedCount = todos.filter((item) => item.status === "completed").length;
    return ui.frame(
      {
        key: "thread-checklist-card",
        direction: "col",
        w: "full",
        px: 10,
        py: 8,
        gap: 6,
        radius: 8,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
          ui.row({ align: "center", gap: 5 }, [
            ui.icon("checklist", { size: 12, color: "icon-weak" }),
            ui.text("Pasos", LABEL_MUTED),
          ]),
          ui.text(`${completedCount}/${todos.length}`, {
            size: 11,
            color: "text-faint",
            tabular: true,
            noWrap: true,
          }),
        ]),
        ui.col({ w: "full", gap: 5 }, [
          ...todos.map((item) => {
            const indicator =
              item.status === "completed"
                ? ui.icon("circle-check", { size: 13, tone: "success" })
                : item.status === "in_progress"
                  ? ui.loader({ size: 12 })
                  : item.status === "cancelled"
                    ? ui.icon("circle-x", { size: 13, color: "icon-weaker" })
                    : ui.box({
                        w: 11,
                        h: 11,
                        mt: 2,
                        radius: 6,
                        border: "icon-weaker",
                        borderWidth: 1,
                        shrink: false,
                      });

            return ui.row({ key: item.id, w: "full", align: "start", gap: 7 }, [
              ui.box({ pt: 1, shrink: false }, [indicator]),
              ui.text(item.content, {
                size: 12,
                weight: item.status === "in_progress" ? "medium" : "regular",
                color:
                  item.status === "in_progress"
                    ? "text-strong"
                    : item.status === "cancelled"
                      ? "text-weaker"
                      : "text-weak",
                wrap: true,
                grow: 1,
                shrink: true,
                minW: 0,
              }),
            ]);
          }),
        ]),
      ],
    );
  }

  function renderThreadDetail(
    view: View,
    snap: ProjectSnapshot,
    thread: ThreadRecord,
    sessionId: string,
  ): UiNode {
    const timeline = timelinesByThread.get(thread.id) ?? emptyTimelineState();
    const combinedPermissions = mergePermissions(
      extractPendingPermissions(thread),
      timeline.pendingPermissions,
    );
    const projectDefaultModel = formatModelRef(snap.project.threadModel);
    const activeModelRef =
      formatModelRef(thread.model) || timeline.model || projectDefaultModel;
    const modelCatalog = Models.List();
    const shortModelLabel = formatShortModelName(activeModelRef, modelCatalog);
    const modelAnchorKey = `thread-model-btn-${thread.id}`;
    const menuAnchorKey = `thread-more-menu-${thread.id}`;

    const timelineNodes: UiNode[] = [];

    if (timeline.messages.length > 0) {
      for (const msg of timeline.messages) {
        if (msg.role === "user") {
          timelineNodes.push(
            ui.frame(
              {
                key: msg.id,
                direction: "col",
                w: "full",
                px: 10,
                py: 8,
                gap: 4,
                radius: 8,
                fill: "surface-1",
                border: "border-weak",
                borderWidth: 1,
              },
              [
                ui.row({ w: "full", align: "center", justify: "between" }, [
                  ui.text("Tú", { size: 11, weight: "semibold", color: "text-muted" }),
                  ...(msg.createdAt
                    ? [
                        ui.text(formatRelativeTime(msg.createdAt), {
                          size: 10,
                          color: "text-weaker",
                          tabular: true,
                        }),
                      ]
                    : []),
                ]),
                ui.text(msg.text, {
                  size: 12,
                  color: "text-strong",
                  wrap: true,
                  selectable: true,
                }),
              ],
            ),
          );
        } else {
          timelineNodes.push(
            ui.col({ key: msg.id, w: "full", gap: 4, py: 2 }, [
              ...(msg.tools.length > 0
                ? [
                    ui.row({ align: "center", gap: 4, wrap: true }, [
                      ui.icon("code", { size: 11, color: "icon-weaker" }),
                      ui.text(msg.tools.join(" · "), {
                        size: 10,
                        color: "text-weaker",
                        mono: true,
                      }),
                    ]),
                  ]
                : []),
              ...(msg.text
                ? [
                    ui.markdown({
                      source: msg.text,
                      size: "small",
                      selectable: true,
                    }),
                  ]
                : []),
            ]),
          );
        }
      }
    } else {
      if (timeline.loading && !timeline.loaded) {
        timelineNodes.push(
          ui.row({ w: "full", align: "center", gap: 8, py: 6 }, [
            ui.loader({ size: 12 }),
            ui.text("Cargando conversación...", TEXT_HINT),
          ]),
        );
      }

      if (thread.lastReportedSummary) {
        timelineNodes.push(
          ui.frame(
            {
              key: `summary-${thread.id}`,
              direction: "col",
              w: "full",
              px: 10,
              py: 8,
              gap: 6,
              radius: 8,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            [
              ui.text("Último resumen", LABEL_MUTED),
              ui.markdown({
                source: thread.lastReportedSummary,
                size: "small",
                selectable: true,
              }),
            ],
          ),
        );
      } else if (!timeline.loading) {
        timelineNodes.push(
          ui.frame(
            {
              key: `goal-${thread.id}`,
              direction: "col",
              w: "full",
              px: 10,
              py: 8,
              gap: 4,
              radius: 8,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            [
              ui.text("Objetivo del hilo", LABEL_MUTED),
              ui.text(thread.goal || "Sin mensajes recientes todavía.", {
                size: 12,
                color: "text-weak",
                wrap: true,
                selectable: true,
              }),
            ],
          ),
        );
      }
    }

    if (timeline.sessionMissing) {
      timelineNodes.push(
        ui.row({ key: `session-archived-${thread.id}`, w: "full", align: "center", gap: 6, py: 2 }, [
          ui.icon("info", { size: 11, color: "icon-weaker" }),
          ui.text("Sesión archivada · escribe abajo para continuar este hilo.", {
            size: 11,
            color: "text-weaker",
            wrap: true,
          }),
        ]),
      );
    }

    const hasReplyText = replyEditor.Text().trim().length > 0;
    const canSend = !sendingReply && hasReplyText;
    const showStopAction = thread.status === "working" && !hasReplyText;
    const activeLabel =
      timeline.activeStep?.label || thread.subtitle || "Trabajando...";
    const elapsedSince = timeline.activeStep?.startedAt ?? thread.updatedAt;
    const busyModel = settingModelThreadId === thread.id;
    const busyDeleting = deletingThreadId === thread.id;

    return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
      // ZONE 1: Fixed slim header (shrink: false)
      ui.col({ w: "full", shrink: false }, [
        ui.row({ w: "full", px: 8, py: 7, align: "center", justify: "between", gap: 6 }, [
          ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
            ui.iconButton({
              icon: "chevron-left",
              size: "small",
              variant: "ghost",
              label: "Volver a hilos",
              help: "Volver a la lista de hilos",
              onPress: view.Handler(() => closeSelectedThread(snap.project.id)),
            }),
            statusIcon(thread.status),
            ui.text(thread.title, {
              size: 12,
              weight: "semibold",
              color: "text-strong",
              noWrap: true,
              truncate: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ]),
          ui.iconButton({
            key: menuAnchorKey,
            icon: "outline-dots",
            size: "small",
            variant: "ghost",
            label: "Opciones del hilo",
            help: "Opciones del hilo",
            disabled: busyDeleting,
            menuTrigger: true,
            onPress: view.Handler(async () => {
              const items: MenuEntry[] = [
                {
                  id: "open-tab",
                  title: "Abrir en pestaña",
                  icon: "square-arrow-top-right",
                },
              ];

              if (thread.status === "working") {
                items.push({
                  id: "stop",
                  title: "Parar",
                  icon: "stop",
                });
              }

              if (thread.status !== "resolved") {
                items.push({
                  id: "resolve",
                  title: "Resolver",
                  icon: "check",
                });
              } else {
                items.push({
                  id: "reopen",
                  title: "Reabrir",
                  icon: "refresh",
                });
              }

              items.push({ kind: "separator" });
              items.push({
                id: "delete",
                title: "Borrar hilo",
                icon: "trash",
                danger: true,
              });

              const picked = await Menu.OpenAsync({
                anchorKey: menuAnchorKey,
                side: "bottom",
                align: "end",
                label: "Opciones del hilo",
                items,
              });

              if (picked === "open-tab") {
                openThreadTab(thread);
              } else if (picked === "stop") {
                await Server.RpcAsync("projects", "stopThread", { threadID: thread.id });
                refreshAll(sessionId);
              } else if (picked === "resolve") {
                await Server.RpcAsync("projects", "setThreadStatus", {
                  threadID: thread.id,
                  status: "resolved",
                  subtitle: "Resuelto",
                });
                refreshAll(sessionId);
              } else if (picked === "reopen") {
                await Server.RpcAsync("projects", "setThreadStatus", {
                  threadID: thread.id,
                  status: "idle",
                  subtitle: "Reabierto",
                });
                refreshAll(sessionId);
              } else if (picked === "delete") {
                handleDeleteThread(thread, sessionId);
              }
            }),
          }),
        ]),
        ui.divider(),
      ]),

      // ZONE 2: Scrollable middle timeline (grow: 1, shrink: true, minH: 0, scrollY: true, stickBottom: true)
      ui.col(
        {
          key: `thread-timeline-${thread.id}`,
          w: "full",
          grow: 1,
          shrink: true,
          minH: 0,
          scrollY: true,
          stickBottom: true,
          px: 12,
          py: 10,
          gap: 10,
        },
        [
          // Waiting reason callout if waiting on user (and no permission cards already explain it)
          ...(thread.status === "waiting_on_you" && thread.waitingReason && combinedPermissions.length === 0
            ? [
                ui.frame(
                  {
                    key: `waiting-${thread.id}`,
                    direction: "row",
                    w: "full",
                    px: 10,
                    py: 7,
                    gap: 6,
                    radius: 6,
                    align: "center",
                    fill: "status-warning-bg",
                    border: "border-weak",
                    borderWidth: 1,
                  },
                  [
                    ui.icon("circle-exclamation", { size: 12, tone: "warning" }),
                    ui.text(thread.waitingReason, {
                      size: 11,
                      color: "text-strong",
                      wrap: true,
                      grow: 1,
                      shrink: true,
                      minW: 0,
                    }),
                  ],
                ),
              ]
            : []),

          // Checklist / todos card
          ...(timeline.todos.length > 0 ? [renderChecklistCard(timeline.todos)] : []),

          // Conversation messages or elegant summary fallback
          ...timelineNodes,

          // Pending permissions cards (near bottom so always visible with stickBottom)
          ...combinedPermissions.map((perm) =>
            renderPermissionCard(view, thread.id, perm, sessionId, false),
          ),

          // Live working status indicator at bottom
          ...(thread.status === "working"
            ? [
                ui.row(
                  {
                    key: `live-status-${thread.id}`,
                    w: "full",
                    align: "center",
                    justify: "between",
                    gap: 8,
                    px: 8,
                    py: 6,
                    radius: 6,
                    fill: "surface-1",
                  },
                  [
                    ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
                      ui.loader({ size: 12 }),
                      ui.text(activeLabel, {
                        size: 11,
                        color: "text-weak",
                        noWrap: true,
                        truncate: true,
                        grow: 1,
                        shrink: true,
                        minW: 0,
                      }),
                    ]),
                    ui.text(formatElapsedTime(elapsedSince), {
                      size: 11,
                      color: "text-weaker",
                      tabular: true,
                      noWrap: true,
                      shrink: false,
                    }),
                  ],
                ),
              ]
            : []),
        ],
      ),

      // ZONE 3: Fixed bottom (floating green #PR pill + compact composer + model selector)
      ui.col({ w: "full", shrink: false, fill: "bg-base" }, [
        ...(thread.prNumber
          ? [
              ui.row({ w: "full", px: 10, pt: 6, pb: 4, align: "center", justify: "start" }, [
                ui.row(
                  {
                    key: `pr-pill-${thread.id}`,
                    align: "center",
                    gap: 5,
                    px: 9,
                    py: 3,
                    radius: 12,
                    fill: "status-success-bg",
                    border: "border-weak",
                    borderWidth: 1,
                    hover: thread.prUrl ? "surface-hover" : undefined,
                    cursor: thread.prUrl ? "pointer" : "default",
                    help: thread.prUrl ?? `Pull Request #${thread.prNumber}`,
                    onPress: thread.prUrl
                      ? view.Handler(() => {
                          const url = thread.prUrl;
                          if (url) Links.Open({ href: url, sessionId });
                        })
                      : undefined,
                  },
                  [
                    ui.icon("github", { size: 12, tone: "success" }),
                    ui.text(`#${thread.prNumber}`, {
                      size: 11,
                      weight: "semibold",
                      color: "status-success",
                      mono: true,
                      noWrap: true,
                    }),
                    ...(thread.prUrl
                      ? [ui.icon("arrow-up-right", { size: 11, tone: "success" })]
                      : []),
                  ],
                ),
              ]),
            ]
          : []),
        ui.divider(),
        ui.col({ w: "full", px: 10, py: 8, gap: 6 }, [
          ui.row({ w: "full", align: "end", gap: 6 }, [
            ui.box({ grow: 1, shrink: true, minW: 0 }, [
              ui.field({
                key: `thread-reply-${thread.id}`,
                editor: replyEditor,
                placeholder: "Responder en el hilo...",
                size: "small",
                multiline: true,
                maxH: 96,
                onSubmit: view.Handler(() => submitThreadReply(thread, sessionId)),
              }),
            ]),
            ...(showStopAction
              ? [
                  ui.button({
                    text: "Parar",
                    icon: "stop",
                    size: "small",
                    variant: "outline",
                    help: "Detener ejecución del hilo",
                    onPress: view.Handler(() => {
                      task.spawn(async () => {
                        await Server.RpcAsync("projects", "stopThread", {
                          threadID: thread.id,
                        });
                        refreshAll(sessionId);
                      });
                    }),
                  }),
                ]
              : [
                  ui.button({
                    text: sendingReply ? "..." : "Enviar",
                    icon: "arrow-up",
                    size: "small",
                    variant: "primary",
                    disabled: !canSend,
                    loading: sendingReply,
                    onPress: view.Handler(() => submitThreadReply(thread, sessionId)),
                  }),
                ]),
          ]),
          ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
            ...(thread.branch
              ? [
                  ui.row({ align: "center", gap: 4, grow: 1, shrink: true, minW: 0 }, [
                    ui.icon("branch", { size: 10, color: "icon-weaker" }),
                    ui.text(thread.branch, {
                      size: 10,
                      color: "text-weaker",
                      mono: true,
                      noWrap: true,
                      truncate: true,
                      grow: 1,
                      shrink: true,
                      minW: 0,
                    }),
                  ]),
                ]
              : [ui.text("Ctrl+Enter", { size: 10, color: "text-weaker", noWrap: true })]),
            ui.row(
              {
                key: modelAnchorKey,
                align: "center",
                gap: 4,
                px: 6,
                py: 3,
                radius: 5,
                hover: "surface-hover",
                cursor: busyModel ? "default" : "pointer",
                disabled: busyModel,
                menuTrigger: true,
                shrink: false,
                help: activeModelRef || "Seleccionar modelo del hilo",
                onPress: view.Handler(() =>
                  openThreadModelPicker(
                    thread,
                    activeModelRef,
                    projectDefaultModel,
                    modelAnchorKey,
                    sessionId,
                  ),
                ),
              },
              [
                busyModel
                  ? ui.loader({ size: 10 })
                  : ui.icon("models", { size: 11, color: "icon-weaker" }),
                ui.text(shortModelLabel, {
                  size: 11,
                  color: "text-weak",
                  noWrap: true,
                  truncate: true,
                  maxW: 170,
                }),
                ui.icon("chevron-down", { size: 10, color: "icon-weaker" }),
              ],
            ),
          ]),
        ]),
      ]),
    ]);
  }

  function renderThreadsList(
    view: View,
    snap: ProjectSnapshot,
    filterText: string,
    sessionId: string,
  ): UiNode[] {
    const query = filterText.trim().toLowerCase();
    const filteredThreads = query
      ? snap.threads.filter(
          (t) =>
            t.title.toLowerCase().includes(query) ||
            t.subtitle.toLowerCase().includes(query) ||
            (t.waitingReason ?? "").toLowerCase().includes(query) ||
            (t.branch ?? "").toLowerCase().includes(query),
        )
      : snap.threads;

    const nodes: UiNode[] = [];

    for (const group of GROUP_ORDER) {
      const items = filteredThreads.filter((t) => t.status === group.status);
      if (items.length === 0) continue;

      const isOpen = openGroups[group.status] ?? group.defaultOpen;
      const isIdleGroup = group.status === "idle";
      const isResolvedGroup = group.status === "resolved";

      const groupAction = isIdleGroup
        ? ui.button({
            text: cleaningMode === "idle" ? "Limpiando..." : "Limpiar inactivos",
            size: "small",
            variant: "ghost-muted",
            disabled: cleaningMode !== null,
            help: "Archivar los hilos inactivos como resueltos",
            onPress: view.Handler(() => handleCleanupIdle(snap.project.id, sessionId)),
          })
        : isResolvedGroup
          ? ui.button({
              text: cleaningMode === "resolved" ? "Borrando..." : "Borrar resueltos",
              size: "small",
              variant: "ghost-muted",
              disabled: cleaningMode !== null,
              help: "Eliminar hilos resueltos y sus sesiones",
              onPress: view.Handler(() =>
                handleDeleteResolved(snap.project.id, items.length, sessionId),
              ),
            })
          : null;

      nodes.push(
        ui.col({ key: `group-${group.status}`, w: "full", gap: 2 }, [
          // Clean collapsible header with optional right action
          ui.row({ w: "full", align: "center", justify: "between", gap: 4, py: 2 }, [
            ui.row(
              {
                align: "center",
                gap: 5,
                px: 4,
                py: 3,
                radius: 5,
                hover: "surface-hover",
                cursor: "pointer",
                onPress: view.Handler(() => {
                  openGroups[group.status] = !isOpen;
                  changed.Fire();
                }),
              },
              [
                ui.text(group.label, LABEL_MUTED),
                ui.text(String(items.length), {
                  size: 11,
                  color: "text-faint",
                  tabular: true,
                }),
                ui.icon(isOpen ? "chevron-down" : "chevron-right", {
                  size: 11,
                  color: "icon-weaker",
                }),
              ],
            ),
            ...(groupAction ? [groupAction] : []),
          ]),

          ...(isOpen
            ? items.map((thread) => {
                const cachedPerms = timelinesByThread.get(thread.id)?.pendingPermissions ?? [];
                const threadPerms = mergePermissions(
                  extractPendingPermissions(thread),
                  cachedPerms,
                );
                const subtitleText = thread.waitingReason ?? thread.subtitle;
                const hasGitLine = Boolean(thread.prNumber || thread.branch);

                return ui.col({ key: thread.id, w: "full", gap: 4 }, [
                  ui.box(
                    {
                      w: "full",
                      px: 8,
                      py: 6,
                      radius: 6,
                      hover: "surface-hover",
                      press: "surface-press",
                      cursor: "pointer",
                      onPress: view.Handler(() => selectThread(thread)),
                    },
                    [
                      ui.col({ w: "full", gap: 2 }, [
                        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                          ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                            statusIcon(thread.status),
                            ui.text(thread.title, {
                              size: 12,
                              weight: "medium",
                              color: thread.status === "resolved" ? "text-weak" : "text-strong",
                              noWrap: true,
                              truncate: true,
                              grow: 1,
                              shrink: true,
                              minW: 0,
                            }),
                          ]),
                          ui.text(formatRelativeTime(thread.updatedAt), {
                            size: 11,
                            color: "text-weaker",
                            tabular: true,
                            noWrap: true,
                            shrink: false,
                          }),
                        ]),
                        ui.box({ pl: 20 }, [
                          ui.text(subtitleText, {
                            size: 11,
                            color:
                              thread.status === "waiting_on_you"
                                ? "status-warning"
                                : "text-weak",
                            noWrap: true,
                            truncate: true,
                          }),
                        ]),
                        ...(hasGitLine
                          ? [
                              ui.box({ pl: 20, pt: 1 }, [
                                ui.row({ align: "center", gap: 5 }, [
                                  ui.text("└", { size: 11, color: "text-weaker" }),
                                  ...(thread.prNumber
                                    ? [
                                        ui.text(`#${thread.prNumber}`, {
                                          size: 11,
                                          weight: "medium",
                                          color: "status-success",
                                          mono: true,
                                          noWrap: true,
                                        }),
                                      ]
                                    : []),
                                  ...(thread.prNumber && thread.branch
                                    ? [ui.text("/", { size: 11, color: "text-weaker" })]
                                    : []),
                                  ...(thread.branch
                                    ? [
                                        ui.text(thread.branch, {
                                          size: 11,
                                          color: "text-weaker",
                                          mono: true,
                                          noWrap: true,
                                          truncate: true,
                                          shrink: true,
                                          minW: 0,
                                        }),
                                      ]
                                    : []),
                                ]),
                              ]),
                            ]
                          : []),
                      ]),
                    ],
                  ),
                  ...(thread.status === "waiting_on_you" && threadPerms.length > 0
                    ? [
                        ui.col({ w: "full", pl: 20, pr: 4, gap: 4 }, [
                          ...threadPerms.map((perm) =>
                            renderPermissionCard(view, thread.id, perm, sessionId, true),
                          ),
                        ]),
                      ]
                    : []),
                ]);
              })
            : []),
        ]),
      );
    }

    if (filteredThreads.length === 0) {
      nodes.push(
        ui.col({ w: "full", py: 24, px: 12, align: "center", gap: 6 }, [
          ui.icon(query ? "magnifying-glass" : "branch", { size: 18, color: "icon-weaker" }),
          ui.text(
            query ? `Sin hilos que coincidan con "${filterText.trim()}"` : "Todavía no hay hilos",
            { size: 12, weight: "medium", color: "text-weak", textAlign: "center" },
          ),
          ...(!query
            ? [
                ui.text(
                  "Pídele al coordinador que delegue tareas en paralelo y aparecerán aquí en vivo.",
                  { size: 11, color: "text-weaker", textAlign: "center", wrap: true },
                ),
              ]
            : []),
        ]),
      );
    }

    return nodes;
  }

  function renderContextTab(view: View, snap: ProjectSnapshot, sessionId: string): UiNode[] {
    const coordModel = formatModelRef(snap.project.coordinatorModel);
    const threadModel = formatModelRef(snap.project.threadModel);

    return [
      // Goal & Instructions
      ui.col({ w: "full", gap: 6 }, [
        ui.row({ w: "full", align: "center", justify: "between" }, [
          ui.text("Instrucciones", LABEL_MUTED),
          ui.button({
            text: "Editar",
            size: "small",
            variant: "ghost-muted",
            onPress: view.Handler(() => openProjectSettings(snap)),
          }),
        ]),
        ...(snap.project.goal
          ? [
              ui.text(snap.project.goal, {
                size: 12,
                weight: "medium",
                color: "text-strong",
                wrap: true,
              }),
            ]
          : []),
        ui.frame(
          {
            direction: "col",
            w: "full",
            px: 10,
            py: 8,
            radius: 6,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.text(
              snap.project.instructions || "Sin instrucciones permanentes configuradas.",
              {
                size: 12,
                color: snap.project.instructions ? "text-base" : "text-weaker",
                wrap: true,
                selectable: true,
              },
            ),
          ],
        ),
      ]),

      // Models summary (if configured)
      ...(coordModel || threadModel
        ? [
            ui.col({ w: "full", gap: 6 }, [
              ui.text("Modelos por defecto", LABEL_MUTED),
              ui.frame(
                {
                  direction: "col",
                  w: "full",
                  px: 10,
                  py: 8,
                  gap: 4,
                  radius: 6,
                  fill: "surface-1",
                  border: "border-weak",
                  borderWidth: 1,
                },
                [
                  ...(coordModel
                    ? [
                        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                          ui.text("Coordinador", TEXT_HINT),
                          ui.text(coordModel, {
                            size: 11,
                            color: "text-strong",
                            mono: true,
                            noWrap: true,
                            truncate: true,
                          }),
                        ]),
                      ]
                    : []),
                  ...(threadModel
                    ? [
                        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                          ui.text("Hilos", TEXT_HINT),
                          ui.text(threadModel, {
                            size: 11,
                            color: "text-strong",
                            mono: true,
                            noWrap: true,
                            truncate: true,
                          }),
                        ]),
                      ]
                    : []),
                ],
              ),
            ]),
          ]
        : []),

      // Artifacts
      ...(snap.project.artifacts.length > 0
        ? [
            ui.col({ w: "full", gap: 6 }, [
              ui.text(`Artefactos (${snap.project.artifacts.length})`, LABEL_MUTED),
              ...snap.project.artifacts.map((artifact) =>
                ui.frame(
                  {
                    key: artifact.id,
                    direction: "col",
                    w: "full",
                    px: 10,
                    py: 7,
                    gap: 2,
                    radius: 6,
                    fill: "surface-1",
                    hover: "surface-hover",
                    border: "border-weak",
                    borderWidth: 1,
                    cursor: "pointer",
                    onPress: view.Handler(() => {
                      Links.Open({
                        href: artifact.path,
                        base: snap.project.directory,
                        sessionId,
                      });
                    }),
                  },
                  [
                    ui.row({ w: "full", align: "center", gap: 6 }, [
                      ui.icon("file-document", { size: 12, color: "icon-weak" }),
                      ui.text(artifact.title, {
                        size: 12,
                        weight: "medium",
                        color: "text-strong",
                        noWrap: true,
                        truncate: true,
                      }),
                    ]),
                    ui.text(artifact.summary, {
                      size: 11,
                      color: "text-weak",
                      maxLines: 2,
                    }),
                    ui.text(artifact.path, {
                      size: 10,
                      color: "text-weaker",
                      mono: true,
                      noWrap: true,
                      truncate: true,
                    }),
                  ],
                ),
              ),
            ]),
          ]
        : []),

      // Shared memory
      ui.col({ w: "full", gap: 6 }, [
        ui.row({ w: "full", align: "center", justify: "between" }, [
          ui.text(`Memoria compartida (${snap.project.memory.length})`, LABEL_MUTED),
          ui.button({
            text: "Gestionar",
            size: "small",
            variant: "ghost-muted",
            onPress: view.Handler(() => openProjectSettings(snap)),
          }),
        ]),
        ...(snap.project.memory.length === 0
          ? [ui.text("Sin recuerdos guardados todavía.", TEXT_FAINT)]
          : snap.project.memory.map((entry) =>
              ui.frame(
                {
                  key: entry.key,
                  direction: "col",
                  w: "full",
                  px: 10,
                  py: 7,
                  gap: 2,
                  radius: 6,
                  fill: "surface-1",
                  border: "border-weak",
                  borderWidth: 1,
                },
                [
                  ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                    ui.text(entry.key, {
                      size: 11,
                      weight: "semibold",
                      color: "text-strong",
                      mono: true,
                      noWrap: true,
                      truncate: true,
                    }),
                    ui.iconButton({
                      icon: "trash",
                      size: "small",
                      variant: "ghost",
                      label: `Borrar ${entry.key}`,
                      help: "Borrar entrada de memoria",
                      disabled: memoryBusyKey === entry.key,
                      onPress: view.Handler(() => handleDeleteMemory(snap.project.id, entry.key)),
                    }),
                  ]),
                  ui.text(entry.content, {
                    size: 11,
                    color: "text-weak",
                    wrap: true,
                    selectable: true,
                  }),
                ],
              ),
            )),
      ]),

      // Linked context items
      ui.col({ w: "full", gap: 6 }, [
        ui.text(`Contexto vinculado (${snap.project.contextItems.length})`, LABEL_MUTED),
        ...(snap.project.contextItems.length === 0
          ? [ui.text("Sin rutas ni enlaces vinculados.", TEXT_FAINT)]
          : snap.project.contextItems.map((item) =>
              ui.row(
                {
                  key: item.id,
                  w: "full",
                  align: "center",
                  gap: 8,
                  px: 8,
                  py: 5,
                  radius: 6,
                  hover: "surface-hover",
                  cursor: "pointer",
                  onPress: view.Handler(() => {
                    Links.Open({
                      href: item.target,
                      base: snap.project.directory,
                      sessionId,
                    });
                  }),
                },
                [
                  ui.icon(contextItemIcon(item.kind), { size: 13, color: "icon-weak" }),
                  ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
                    ui.text(item.label, {
                      size: 12,
                      weight: "medium",
                      color: "text-strong",
                      noWrap: true,
                      truncate: true,
                    }),
                    ui.text(item.target, {
                      size: 10,
                      color: "text-weaker",
                      mono: true,
                      noWrap: true,
                      truncate: true,
                    }),
                  ]),
                ],
              ),
            )),
      ]),
    ];
  }

  // Event wiring
  Server.Connected.Connect((connected) => {
    if (connected) refreshAll();
  });

  Server.OnEvent("rpc.projects.", { allServers: true }).Connect(() => {
    refreshAll();
  });

  Server.OnEvent("session.", { allServers: true }).Connect((event) => {
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;
    scheduleLiveTimelineReload(openThread.id);
  });

  Models.Changed.Connect(() => {
    modelsCatalogVersion += 1;
    changed.Fire();
  });

  Sessions.RoutedChanged.Connect((session) => {
    const snap = session?.id ? snapshotsBySession.get(session.id) : undefined;
    selectedThreadId = snap ? (selectedThreadByProject.get(snap.project.id) ?? null) : null;
    ensureLiveElapsedTicker();
    refreshAll(session?.id);
  });

  // Commands
  ctx.AddCommand({
    id: "new",
    title: "Proyectos: Nuevo proyecto",
    slash: { name: "new-project" },
    run: () => openNewProjectDialog(),
  });

  ctx.AddCommand({
    id: "overview",
    title: "Proyectos: Abrir panel de hilos",
    bind: "mod+shift+p",
    run: () => {
      Layout.TogglePanel("overview");
      refreshAll();
    },
  });

  ctx.AddCommand({
    id: "settings",
    title: "Proyectos: Ajustes del proyecto",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? snapshotsBySession.get(routedId) : undefined;
      if (!snap) {
        Toast.Show({ title: "Abre un proyecto para ver sus ajustes" });
        return;
      }
      openProjectSettings(snap);
    },
  });

  // Dialog: New project
  ctx.AddDialog({
    id: "new-project",
    title: "Nuevo proyecto",
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-project-dialog",
        `${changed.Version()}:${creatingProject}:${nameEditor.Version()}:${goalEditor.Version()}:${directoryEditor.Version()}:${instructionsEditor.Version()}`,
        () =>
          ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: "Nuevo proyecto",
              description: "Crea un coordinador con hilos paralelos y memoria compartida.",
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Nombre del proyecto", LABEL_FIELD),
                ui.field({
                  key: "project-name",
                  editor: nameEditor,
                  placeholder: "Ej. ClipHub",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Objetivo principal (opcional)", LABEL_FIELD),
                ui.field({
                  key: "project-goal",
                  editor: goalEditor,
                  placeholder: "Ej. Coordinar issues, PRs y mejoras",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Carpeta del repositorio (opcional)", LABEL_FIELD),
                ui.field({
                  key: "project-dir",
                  editor: directoryEditor,
                  placeholder: "C:\\Users\\...\\mi-repo",
                  mono: true,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Instrucciones permanentes", LABEL_FIELD),
                ui.field({
                  key: "project-instructions",
                  editor: instructionsEditor,
                  placeholder: "Reglas de ramas, tests obligatorios, convenciones...",
                  multiline: true,
                  minH: 72,
                  maxH: 140,
                }),
              ]),
            ]),
            ui.divider(),
            ui.row({ w: "full", px: 16, py: 12, justify: "end", gap: 8 }, [
              ui.button({
                text: "Cancelar",
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: creatingProject ? "Creando..." : "Crear proyecto",
                variant: "primary",
                disabled: creatingProject || !nameEditor.Text().trim(),
                loading: creatingProject,
                onPress: view.Handler(() => {
                  const name = nameEditor.Text().trim();
                  if (!name) {
                    Toast.Show({ title: "Escribe un nombre para el proyecto" });
                    return;
                  }
                  creatingProject = true;
                  changed.Fire();
                  task.spawn(async () => {
                    try {
                      const res = await Server.RpcAsync<unknown>("projects", "createProject", {
                        name,
                        goal: goalEditor.Text().trim() || undefined,
                        directory: directoryEditor.Text().trim() || undefined,
                        instructions: instructionsEditor.Text().trim() || undefined,
                        pinned: true,
                      });
                      const payload = unwrapRpc(res.json);
                      const rawSnap = getProp(payload, "snapshot");
                      if (res.ok && isProjectSnapshot(rawSnap)) {
                        storeSnapshot(rawSnap);
                        Dialog.Close();
                        Tabs.Open({ sessionId: rawSnap.project.coordinatorSessionID, focus: true });
                        Layout.OpenPanel("overview");
                        refreshAll(rawSnap.project.coordinatorSessionID);
                      } else {
                        Toast.Show({
                          title: res.error ?? "No se pudo crear el proyecto",
                          variant: "error",
                        });
                      }
                    } finally {
                      creatingProject = false;
                      changed.Fire();
                    }
                  });
                }),
              }),
            ]),
          ]),
      ),
  });

  // Dialog: Project Settings (v0.2)
  ctx.AddDialog({
    id: "project-settings",
    title: "Ajustes del proyecto",
    size: "large",
    render: (view) =>
      view.Memo(
        "project-settings-dialog",
        `${changed.Version()}:${settingsProjectId ?? ""}:${savingSettings}:${addingMemory}:${memoryBusyKey ?? ""}:${settingsPinned}:${settingsPaused}:${settingsNameEditor.Version()}:${settingsGoalEditor.Version()}:${settingsInstructionsEditor.Version()}:${settingsCoordinatorModelEditor.Version()}:${settingsThreadModelEditor.Version()}:${memoryKeyEditor.Version()}:${memoryContentEditor.Version()}`,
        () => {
          const snap = settingsProjectId ? snapshotsByProject.get(settingsProjectId) : undefined;
          if (!snap) {
            return ui.col({ w: "full", pad: 16, gap: 10 }, [
              ui.dialogHeader({ title: "Ajustes del proyecto" }),
              ui.text("No se encontró el proyecto activo.", TEXT_HINT),
            ]);
          }

          const canAddMemory =
            !addingMemory &&
            memoryKeyEditor.Text().trim().length > 0 &&
            memoryContentEditor.Text().trim().length > 0;

          return ui.col({ w: "full", h: "full" }, [
            // Fixed header
            ui.col({ w: "full", shrink: false }, [
              ui.dialogHeader({
                title: "Ajustes del proyecto",
                description: snap.project.directory,
                badge: settingsPaused ? "Pausado" : undefined,
              }),
              ui.divider(),
            ]),

            // Scrollable settings body
            ui.col(
              {
                w: "full",
                grow: 1,
                shrink: true,
                minH: 0,
                scrollY: true,
                px: 16,
                py: 14,
                gap: 16,
              },
              [
                // General fields
                ui.col({ w: "full", gap: 10 }, [
                  ui.text("General", LABEL_MUTED),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Nombre", LABEL_FIELD),
                    ui.field({
                      key: "settings-name",
                      editor: settingsNameEditor,
                      placeholder: "Nombre del proyecto",
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Objetivo", LABEL_FIELD),
                    ui.field({
                      key: "settings-goal",
                      editor: settingsGoalEditor,
                      placeholder: "Objetivo principal del proyecto",
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Instrucciones permanentes", LABEL_FIELD),
                    ui.field({
                      key: "settings-instructions",
                      editor: settingsInstructionsEditor,
                      placeholder: "Convenciones, tests, política de worktrees...",
                      multiline: true,
                      minH: 76,
                      maxH: 150,
                    }),
                  ]),
                ]),

                ui.divider(),

                // Models
                ui.col({ w: "full", gap: 10 }, [
                  ui.text("Modelos por defecto", LABEL_MUTED),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Modelo del Coordinador", LABEL_FIELD),
                    ui.field({
                      key: "settings-coord-model",
                      editor: settingsCoordinatorModelEditor,
                      placeholder: "google-ai-plan/gemini-4-neon#high",
                      mono: true,
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Modelo de los Hilos", LABEL_FIELD),
                    ui.field({
                      key: "settings-thread-model",
                      editor: settingsThreadModelEditor,
                      placeholder: "opencode/deepseek-v4.1-flash-free#high",
                      mono: true,
                    }),
                  ]),
                ]),

                ui.divider(),

                // Toggles: Pinned & Paused
                ui.settingsList({ title: "Comportamiento" }, [
                  ui.settingsRow(
                    {
                      id: "project-pinned",
                      title: "Fijar proyecto",
                      description: "Mantiene el proyecto destacado en la barra lateral.",
                    },
                    ui.switch({
                      checked: settingsPinned,
                      onChange: view.Handler((ev) => {
                        settingsPinned = Boolean(ev.checked);
                        changed.Fire();
                      }),
                    }),
                  ),
                  ui.settingsRow(
                    {
                      id: "project-paused",
                      title: settingsPaused ? "Coordinador pausado" : "Pausar coordinador",
                      description:
                        "Cuando está pausado, los reportes de los hilos no reactivan al coordinador automáticamente.",
                    },
                    ui.switch({
                      checked: settingsPaused,
                      onChange: view.Handler((ev) => {
                        settingsPaused = Boolean(ev.checked);
                        changed.Fire();
                      }),
                    }),
                  ),
                ]),

                ui.divider(),

                // Shared memory manager
                ui.col({ w: "full", gap: 8 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text(
                      `Memoria compartida (${snap.project.memory.length})`,
                      LABEL_MUTED,
                    ),
                    ui.text("Se guarda al instante", TEXT_FAINT),
                  ]),
                  ...(snap.project.memory.length === 0
                    ? [
                        ui.text(
                          "Aún no hay entradas de memoria compartida en este proyecto.",
                          TEXT_HINT,
                        ),
                      ]
                    : snap.project.memory.map((entry) =>
                        ui.frame(
                          {
                            key: `mem-${entry.key}`,
                            direction: "col",
                            w: "full",
                            px: 10,
                            py: 8,
                            gap: 4,
                            radius: 6,
                            fill: "surface-1",
                            border: "border-weak",
                            borderWidth: 1,
                          },
                          [
                            ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                              ui.text(entry.key, {
                                size: 12,
                                weight: "semibold",
                                color: "text-strong",
                                mono: true,
                                noWrap: true,
                                truncate: true,
                              }),
                              ui.iconButton({
                                icon: "trash",
                                size: "small",
                                variant: "ghost",
                                label: `Borrar ${entry.key}`,
                                help: "Borrar entrada de memoria",
                                disabled: memoryBusyKey === entry.key,
                                onPress: view.Handler(() =>
                                  handleDeleteMemory(snap.project.id, entry.key),
                                ),
                              }),
                            ]),
                            ui.text(entry.content, {
                              size: 11,
                              color: "text-weak",
                              wrap: true,
                              selectable: true,
                            }),
                          ],
                        ),
                      )),

                  // Add memory inline card
                  ui.frame(
                    {
                      direction: "col",
                      w: "full",
                      px: 10,
                      py: 10,
                      gap: 8,
                      radius: 6,
                      fill: "surface-1",
                      border: "border-weak",
                      borderWidth: 1,
                    },
                    [
                      ui.text("Añadir o actualizar entrada", LABEL_FIELD),
                      ui.field({
                        key: "settings-mem-key",
                        editor: memoryKeyEditor,
                        placeholder: "Clave (ej. worktree-policy)",
                        size: "small",
                        mono: true,
                      }),
                      ui.field({
                        key: "settings-mem-content",
                        editor: memoryContentEditor,
                        placeholder: "Regla, decisión o contexto compartido...",
                        size: "small",
                        multiline: true,
                        maxH: 88,
                      }),
                      ui.row({ w: "full", justify: "end" }, [
                        ui.button({
                          text: addingMemory ? "Añadiendo..." : "Añadir memoria",
                          icon: "plus",
                          size: "small",
                          variant: "outline",
                          disabled: !canAddMemory,
                          loading: addingMemory,
                          onPress: view.Handler(() => handleWriteMemory(snap.project.id)),
                        }),
                      ]),
                    ],
                  ),
                ]),
              ],
            ),

            // Fixed footer
            ui.col({ w: "full", shrink: false }, [
              ui.divider(),
              ui.row({ w: "full", px: 16, py: 12, align: "center", justify: "between", gap: 8 }, [
                ui.button({
                  text: settingsPaused ? "Reanudar proyecto" : "Pausar proyecto",
                  size: "small",
                  variant: "ghost-muted",
                  onPress: view.Handler(() => {
                    settingsPaused = !settingsPaused;
                    changed.Fire();
                  }),
                }),
                ui.row({ align: "center", gap: 8 }, [
                  ui.button({
                    text: "Cancelar",
                    variant: "ghost",
                    onPress: view.Handler(() => Dialog.Close()),
                  }),
                  ui.button({
                    text: savingSettings ? "Guardando..." : "Guardar cambios",
                    variant: "primary",
                    disabled: savingSettings || !settingsNameEditor.Text().trim(),
                    loading: savingSettings,
                    onPress: view.Handler(() => handleSaveProjectSettings(snap)),
                  }),
                ]),
              ]),
            ]),
          ]);
        },
      ),
  });

  // Slot: Sidebar projects list
  ctx.AddSlot({
    id: "projects-sidebar",
    at: "sidebar.section",
    order: 5,
    render: (view) => {
      const routedId = Sessions.Routed()?.id;
      const activeProjectId = routedId ? snapshotsBySession.get(routedId)?.project.id : undefined;
      return view.Memo(
        "sidebar-projects",
        `${changed.Version()}:${projects.length}:${activeProjectId ?? ""}`,
        () =>
          ui.col({ w: "full", px: 8, py: 6, gap: 3 }, [
            ui.row({ w: "full", align: "center", justify: "between", px: 4, pb: 2 }, [
              ui.text("Proyectos", LABEL_MUTED),
              ui.iconButton({
                icon: "plus",
                size: "small",
                variant: "ghost",
                label: "Nuevo proyecto",
                help: "Nuevo proyecto",
                onPress: view.Handler(() => openNewProjectDialog()),
              }),
            ]),
            ...(projects.length === 0
              ? [ui.box({ px: 6, py: 4 }, [ui.text("Sin proyectos", TEXT_FAINT)])]
              : projects.map((project) => {
                  const isActive = project.id === activeProjectId;
                  const menuAnchorKey = `sidebar-project-menu-${project.id}`;
                  return ui.row(
                    {
                      key: project.id,
                      w: "full",
                      pl: 2,
                      pr: 2,
                      py: 1,
                      radius: 6,
                      align: "center",
                      justify: "between",
                      gap: 2,
                      selected: isActive,
                      hover: "surface-hover",
                      hoverGroup: true,
                    },
                    [
                      ui.row(
                        {
                          align: "center",
                          justify: "between",
                          gap: 6,
                          grow: 1,
                          shrink: true,
                          minW: 0,
                          px: 4,
                          py: 4,
                          radius: 5,
                          press: "surface-press",
                          cursor: "pointer",
                          help: project.directory || project.name,
                          onPress: view.Handler(() => openProject(project)),
                        },
                        [
                          ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                            ui.icon("folder", {
                              size: 13,
                              color: isActive ? "icon-strong" : "icon-weak",
                            }),
                            ui.text(project.name, {
                              size: 12,
                              weight: isActive ? "semibold" : "regular",
                              color: isActive ? "text-strong" : "text-chrome",
                              noWrap: true,
                              truncate: true,
                              grow: 1,
                              shrink: true,
                              minW: 0,
                            }),
                          ]),
                          ui.row({ align: "center", gap: 4, shrink: false }, [
                            ...(project.waitingCount > 0
                              ? [
                                  ui.badge({
                                    text: String(project.waitingCount),
                                    variant: "warning",
                                  }),
                                ]
                              : []),
                            ...(project.workingCount > 0
                              ? [
                                  ui.loader({ size: 10 }),
                                  ui.text(String(project.workingCount), {
                                    size: 11,
                                    color: "text-weaker",
                                    tabular: true,
                                  }),
                                ]
                              : []),
                            ...(project.waitingCount === 0 &&
                            project.workingCount === 0 &&
                            project.paused
                              ? [ui.badge({ text: "Pausa", variant: "subtle" })]
                              : []),
                          ]),
                        ],
                      ),
                      ui.iconButton({
                        key: menuAnchorKey,
                        icon: "outline-dots",
                        size: "small",
                        variant: "ghost",
                        label: `Acciones de ${project.name}`,
                        help: "Acciones del proyecto",
                        menuTrigger: true,
                        shrink: false,
                        onPress: view.Handler(async () => {
                          const picked = await Menu.OpenAsync({
                            anchorKey: menuAnchorKey,
                            side: "right",
                            align: "start",
                            label: project.name,
                            items: [
                              {
                                id: "open",
                                title: "Abrir",
                                icon: "folder",
                              },
                              {
                                id: "settings",
                                title: "Ajustes",
                                icon: "settings-gear",
                              },
                              { kind: "separator" },
                              {
                                id: "toggle-pin",
                                title: project.pinned ? "Desfijar" : "Fijar",
                                icon: "status",
                              },
                              {
                                id: "toggle-pause",
                                title: project.paused ? "Reanudar" : "Pausar",
                                icon: project.paused ? "refresh" : "stop",
                              },
                              { kind: "separator" },
                              {
                                id: "delete",
                                title: "Eliminar",
                                icon: "trash",
                                danger: true,
                              },
                            ],
                          });
                          if (picked === "open") {
                            openProject(project);
                          } else if (picked === "settings") {
                            openProjectSettingsBySummary(project);
                          } else if (picked === "toggle-pin") {
                            handleToggleProjectPin(project);
                          } else if (picked === "toggle-pause") {
                            handleToggleProjectPause(project);
                          } else if (picked === "delete") {
                            handleDeleteProject(project);
                          }
                        }),
                      }),
                    ],
                  );
                })),
          ]),
      );
    },
  });

  // Slot: Clean native project header (no blue pill, no clashing gray bar)
  ctx.AddSlot({
    id: "project-header",
    at: "session.header",
    order: 10,
    render: (view, props) => {
      const version = changed.Version();
      if (!props.sessionId) return null;
      const snap = snapshotsBySession.get(props.sessionId);
      if (!snap) return null;
      const isWorker = props.sessionId !== snap.project.coordinatorSessionID;
      return view.Memo(
        "project-header",
        `${props.sessionId}:${props.compact ? 1 : 0}:${version}`,
        () =>
          ui.row({ align: "center", gap: 4, shrink: false }, [
            ui.row(
              {
                align: "center",
                gap: 6,
                px: 6,
                py: 3,
                radius: 5,
                hover: "surface-hover",
                cursor: "pointer",
                help: "Abrir panel de hilos del proyecto",
                onPress: view.Handler(() => Layout.TogglePanel("overview")),
              },
              [
                ui.icon("folder", { size: 13, color: "icon-weak" }),
                ui.text(snap.project.name, {
                  size: 12,
                  weight: "medium",
                  color: "text-chrome",
                  noWrap: true,
                  truncate: true,
                  maxW: props.compact ? 120 : 200,
                }),
                ...(snap.project.paused
                  ? [ui.badge({ text: "Pausado", variant: "subtle" })]
                  : []),
              ],
            ),
            ui.iconButton({
              icon: "settings-gear",
              size: "small",
              variant: "ghost",
              label: "Ajustes",
              help: "Ajustes del proyecto",
              onPress: view.Handler(() => openProjectSettings(snap)),
            }),
            ...(isWorker
              ? [
                  ui.button({
                    text: "← Coordinador",
                    size: "small",
                    variant: "ghost-muted",
                    help: "Volver al chat del coordinador",
                    onPress: view.Handler(() => {
                      Tabs.Open({ sessionId: snap.project.coordinatorSessionID, focus: true });
                      Layout.OpenPanel("overview");
                    }),
                  }),
                ]
              : []),
          ]),
      );
    },
  });

  // Right panel: Hilos | Contexto + Embedded 3-zone Thread Detail
  ctx.AddPanel({
    id: "overview",
    title: "Hilos",
    description: "Hilos paralelos, contexto y artefactos del proyecto",
    icon: "folder",
    first: true,
    width: 390,
    enabled: true,
    tabTitle: (sessionId) => {
      void changed.Version();
      const snap = snapshotsBySession.get(sessionId);
      if (!snap) return "Hilos";
      const waiting = snap.threads.filter((t) => t.status === "waiting_on_you").length;
      const working = snap.threads.filter((t) => t.status === "working").length;
      if (waiting > 0) return `Hilos (${waiting})`;
      if (working > 0) return `Hilos · ${working}`;
      return "Hilos";
    },
    render: (view, props) => {
      const version = changed.Version();
      if (props.sessionId && props.sessionId !== lastLoadedSessionId && !loading) {
        refreshAll(props.sessionId);
      }
      const snap = snapshotsBySession.get(props.sessionId);
      const activeSelectedId = snap
        ? (selectedThreadByProject.get(snap.project.id) ?? null)
        : null;
      const selectedThread =
        snap && activeSelectedId
          ? (snap.threads.find((t) => t.id === activeSelectedId) ?? null)
          : null;
      const workingTick = selectedThread && selectedThread.status === "working" ? liveElapsedTick : 0;
      const filterText = filterEditor.Text();

      return view.Memo(
        "overview-panel",
        `${props.sessionId}:${activeTab}:${activeSelectedId ?? ""}:${filterEditor.Version()}:${replyEditor.Version()}:${version}:${timelineRevision}:${modelsCatalogVersion}:${workingTick}:${projects.length}:${loading}:${sendingReply}:${cleaningMode ?? ""}:${settingModelThreadId ?? ""}:${deletingThreadId ?? ""}:${pendingPermissionBusy.size}:${lastError ?? ""}`,
        () => {
          // Non-project session fallback
          if (!snap) {
            return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
              ui.col({ w: "full", shrink: false }, [
                ui.row({ w: "full", px: 12, py: 8, align: "center", justify: "between" }, [
                  ui.text("Proyectos", { size: 13, weight: "semibold", color: "text-strong" }),
                  ui.iconButton({
                    icon: "refresh",
                    size: "small",
                    variant: "ghost",
                    label: "Refrescar",
                    help: "Refrescar lista de proyectos",
                    disabled: loading,
                    onPress: view.Handler(() => refreshAll(props.sessionId)),
                  }),
                ]),
                ui.divider(),
              ]),
              ui.col({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 12, gap: 10 }, [
                ...(lastError
                  ? [
                      ui.frame(
                        {
                          direction: "col",
                          w: "full",
                          px: 10,
                          py: 8,
                          radius: 6,
                          fill: "status-danger-bg",
                        },
                        [ui.text(lastError, { size: 11, color: "status-danger-strong", wrap: true })],
                      ),
                    ]
                  : []),
                ui.text(
                  projects.length > 0
                    ? "Selecciona un proyecto o crea uno nuevo:"
                    : "Esta sesión no pertenece a un proyecto todavía.",
                  { size: 12, color: "text-weak", wrap: true },
                ),
                ...projects.map((project) =>
                  ui.row(
                    {
                      key: project.id,
                      w: "full",
                      px: 8,
                      py: 7,
                      radius: 6,
                      align: "center",
                      justify: "between",
                      gap: 8,
                      hover: "surface-hover",
                      cursor: "pointer",
                      onPress: view.Handler(() => openProject(project)),
                    },
                    [
                      ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                        ui.icon("folder", { size: 13, color: "icon-weak" }),
                        ui.text(project.name, {
                          size: 12,
                          weight: "medium",
                          color: "text-strong",
                          noWrap: true,
                          truncate: true,
                        }),
                      ]),
                      ui.text(`${project.totalThreads} hilos`, TEXT_FAINT),
                    ],
                  ),
                ),
                ui.box({ pt: 4 }, [
                  ui.button({
                    text: "Nuevo proyecto",
                    icon: "plus",
                    variant: "outline",
                    size: "small",
                    onPress: view.Handler(() => openNewProjectDialog()),
                  }),
                ]),
              ]),
            ]);
          }

          // Embedded thread view (strict 3-zone layout)
          if (selectedThread) {
            return renderThreadDetail(view, snap, selectedThread, props.sessionId);
          }

          // Main panel: Hilos | Contexto
          const idleCount = snap.threads.filter((t) => t.status === "idle").length;
          const resolvedCount = snap.threads.filter((t) => t.status === "resolved").length;
          const activeCount = snap.threads.filter((t) => t.status !== "resolved").length;
          const threadsLabel =
            activeCount > 0 ? `Hilos (${activeCount})` : `Hilos (${snap.threads.length})`;

          return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
            // Fixed top bar
            ui.col({ w: "full", shrink: false }, [
              ui.row({ w: "full", px: 10, pt: 4, pb: 0, align: "center", justify: "between" }, [
                ui.tabs({
                  value: activeTab,
                  variant: "underline",
                  size: "small",
                  items: [
                    { id: "threads", label: threadsLabel },
                    { id: "context", label: "Contexto" },
                  ],
                  onChange: view.Handler((ev) => {
                    activeTab = ev.value === "context" ? "context" : "threads";
                    changed.Fire();
                  }),
                }),
                ui.row({ align: "center", gap: 2, pb: 4, shrink: false }, [
                  ui.iconButton({
                    icon: "refresh",
                    size: "small",
                    variant: "ghost",
                    label: "Refrescar",
                    help: "Refrescar proyecto",
                    disabled: loading,
                    onPress: view.Handler(() => refreshAll(props.sessionId)),
                  }),
                  ui.iconButton({
                    icon: "settings-gear",
                    size: "small",
                    variant: "ghost",
                    label: "Ajustes",
                    help: "Ajustes del proyecto",
                    onPress: view.Handler(() => openProjectSettings(snap)),
                  }),
                  ui.iconButton({
                    key: "panel-more-menu",
                    icon: "outline-dots",
                    size: "small",
                    variant: "ghost",
                    label: "Más acciones",
                    help: "Acciones del proyecto",
                    menuTrigger: true,
                    onPress: view.Handler(async () => {
                      const picked = await Menu.OpenAsync({
                        anchorKey: "panel-more-menu",
                        side: "bottom",
                        align: "end",
                        label: "Acciones del proyecto",
                        items: [
                          {
                            id: "settings",
                            title: "Ajustes del proyecto",
                            icon: "settings-gear",
                          },
                          {
                            id: "refresh",
                            title: "Refrescar",
                            icon: "refresh",
                          },
                          { kind: "separator" },
                          {
                            id: "cleanup-idle",
                            title:
                              idleCount > 0
                                ? `Limpiar inactivos (${idleCount})`
                                : "Limpiar inactivos",
                            icon: "archive",
                            enabled: idleCount > 0 && cleaningMode === null,
                          },
                          {
                            id: "delete-resolved",
                            title:
                              resolvedCount > 0
                                ? `Borrar resueltos (${resolvedCount})`
                                : "Borrar resueltos",
                            icon: "trash",
                            danger: true,
                            enabled: resolvedCount > 0 && cleaningMode === null,
                          },
                        ],
                      });
                      if (picked === "settings") {
                        openProjectSettings(snap);
                      } else if (picked === "refresh") {
                        refreshAll(props.sessionId);
                      } else if (picked === "cleanup-idle") {
                        handleCleanupIdle(snap.project.id, props.sessionId);
                      } else if (picked === "delete-resolved") {
                        handleDeleteResolved(snap.project.id, resolvedCount, props.sessionId);
                      }
                    }),
                  }),
                ]),
              ]),
              ui.divider(),
              ...(activeTab === "threads"
                ? [
                    ui.box({ w: "full", px: 10, pt: 8, pb: 4 }, [
                      ui.field({
                        key: "filter-threads",
                        editor: filterEditor,
                        placeholder: "Buscar hilos...",
                        size: "small",
                        icon: "magnifying-glass",
                        clearable: filterText.length > 0,
                      }),
                    ]),
                  ]
                : []),
            ]),

            // Scrollable content area
            ui.col(
              {
                key: `panel-scroll-${activeTab}`,
                w: "full",
                grow: 1,
                shrink: true,
                minH: 0,
                scrollY: true,
                px: 10,
                py: 8,
                gap: 10,
              },
              [
                ...(lastError
                  ? [
                      ui.frame(
                        {
                          direction: "col",
                          w: "full",
                          px: 10,
                          py: 8,
                          radius: 6,
                          fill: "status-danger-bg",
                        },
                        [
                          ui.text(lastError, {
                            size: 11,
                            color: "status-danger-strong",
                            wrap: true,
                          }),
                        ],
                      ),
                    ]
                  : []),
                ...(activeTab === "threads"
                  ? renderThreadsList(view, snap, filterText, props.sessionId)
                  : renderContextTab(view, snap, props.sessionId)),
              ],
            ),
          ]);
        },
      );
    },
  });

  refreshAll();
});
