// Pure memo-key builders for the Rune panel regions. No runtime imports so this
// module can be unit tested with plain node:test (no Rune, no @opencode/ui).
// Inputs use minimal structural shapes so the Rune domain types fit without
// pulling ambient Rune types into the Node test type-check.

export interface MessageLike {
  id: string;
  role: string;
  text: string;
  tools: string[];
  createdAt?: number;
}

export interface TodoLike {
  id: string;
  content: string;
  status: string;
}

export interface PermissionLike {
  requestID: string;
  title: string;
  detail: string;
}

export interface FormLike {
  formID: string;
  title: string;
  question?: string;
  options?: string[];
  fieldKey?: string;
}

export interface CollisionLike {
  filePath: string;
  otherThreadID: string;
  otherThreadTitle: string;
  detectedAt?: number;
}

export interface PrInfoLike {
  state?: string;
  checkStatus?: string;
  reviewDecision?: string;
  mergeQueue?: boolean;
  title?: string;
  headSha?: string;
  failingChecks?: string[];
  checkedAt?: number;
}

export interface ThreadLike {
  id: string;
  sessionID: string;
  status: string;
  title: string;
  subtitle: string;
  waitingReason?: string;
  branch?: string;
  prNumber?: number;
  prUrl?: string;
  prInfo?: PrInfoLike;
  tier?: string;
  model?: unknown;
  snoozedUntil?: number;
  snoozeNote?: string;
  rateLimitedUntil?: number;
  collisions?: CollisionLike[];
  pendingPermission?: unknown;
  pendingPermissions?: unknown[];
  pendingForm?: unknown;
  pendingForms?: unknown[];
  lastReportedSummary?: string;
  goal?: string;
  launchedByMessageID?: string;
  touchedFiles?: string[];
  worktreeDirectory?: string;
  updatedAt: number;
}

export interface TimelinePendingLike {
  pendingPermissions?: PermissionLike[];
  pendingForms?: FormLike[];
}

export interface TimelineLookupLike {
  get(threadID: string): TimelinePendingLike | undefined;
}

export interface ArtifactLike {
  id: string;
  title: string;
  path: string;
  summary?: string;
  createdAt?: number;
}

export interface MemoryLike {
  key: string;
  content: string;
  updatedAt?: number;
}

export interface ContextItemLike {
  id: string;
  kind: string;
  label: string;
  target: string;
}

export interface SuggestionLike {
  id: string;
  title: string;
  tier?: string;
  isolate?: boolean;
  reason?: string;
  prompt?: string;
  model?: string;
  dependsOn?: string[];
}

export interface SetupRecommendationLike {
  kind: string;
  label: string;
  value: string;
  enabled?: boolean;
}

export interface CrossApprovalLike {
  id: string;
  kind: string;
  sourceProjectName: string;
  createdAt: number;
  sourceProjectID?: string;
  targetProjectID?: string;
  targetProjectName?: string;
  message?: string;
  action?: string;
  threadID?: string;
  threadTitle?: string;
  newTitle?: string;
}

export interface ModelTiersLike {
  fast?: string;
  standard?: string;
  heavy?: string;
}

export interface ProjectLike {
  id: string;
  name: string;
  paused: boolean;
  archived?: boolean;
  goal?: string;
  directory?: string;
  instructions?: string;
  coordinatorModel?: unknown;
  threadModel?: unknown;
  modelTiers?: ModelTiersLike;
  notifications?: string;
  artifacts: ArtifactLike[];
  memory?: readonly unknown[];
  contextItems?: readonly unknown[];
  suggestedThreads?: SuggestionLike[];
  setupRecommendations?: SetupRecommendationLike[];
  pendingCrossProjectApprovals?: CrossApprovalLike[];
}

export interface AutomationItemLike {
  id: string;
  name: string;
  status: string;
  triggerLabel: string;
  prompt: string;
  nextDueAt?: string;
  lastRunAt?: string;
  lastOutcome?: string;
  runCount?: number;
}

export interface AutomationsStateLike {
  loading: boolean;
  loaded: boolean;
  disabled: boolean;
  disabledReason: string | null;
  error: string | null;
  items: readonly AutomationItemLike[];
}

export interface ProjectSummaryLike {
  id: string;
  name: string;
  goal?: string;
  icon?: string;
  color?: string;
  workingCount: number;
  waitingCount: number;
  paused: boolean;
  totalThreads: number;
  archived?: boolean;
  pinned: boolean;
}

export function hashText(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}:${value.length}`;
}

export function messagesSignature(messages: MessageLike[]): string {
  if (messages.length === 0) return "0";
  const parts: string[] = [];
  for (const msg of messages) {
    parts.push(`${msg.id}:${msg.role}:${msg.createdAt ?? 0}:${hashText(msg.text)}:${msg.tools.join(",")}`);
  }
  return `${messages.length}|${hashText(parts.join("|"))}`;
}

export interface MessagesSignatureCache {
  get(threadId: string, messages: MessageLike[]): string;
  clear(threadId?: string): void;
}

export function createMessagesSignatureCache(
  computeSignature: (messages: MessageLike[]) => string = messagesSignature,
  maxEntries = 128,
): MessagesSignatureCache {
  const entries = new Map<
    string,
    {
      ref: MessageLike[];
      length: number;
      lastId: string;
      lastTextLen: number;
      signature: string;
    }
  >();

  return {
    get(threadId: string, messages: MessageLike[]): string {
      const last = messages.length > 0 ? messages[messages.length - 1] : undefined;
      const lastId = last?.id ?? "";
      const lastTextLen = last?.text.length ?? 0;
      const hit = entries.get(threadId);
      if (
        hit &&
        hit.ref === messages &&
        hit.length === messages.length &&
        hit.lastId === lastId &&
        hit.lastTextLen === lastTextLen
      ) {
        return hit.signature;
      }
      const signature = computeSignature(messages);
      if (entries.size >= maxEntries && !entries.has(threadId)) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) entries.delete(oldestKey);
      }
      entries.set(threadId, { ref: messages, length: messages.length, lastId, lastTextLen, signature });
      return signature;
    },
    clear(threadId?: string): void {
      if (threadId !== undefined) entries.delete(threadId);
      else entries.clear();
    },
  };
}

const defaultMessagesSignatureCache = createMessagesSignatureCache();

export function cachedMessagesSignature(threadId: string, messages: MessageLike[]): string {
  return defaultMessagesSignatureCache.get(threadId, messages);
}

export function shouldRunLiveTicker(
  status: string,
  rateLimitedUntil: number | undefined,
  nowMs: number,
): boolean {
  if (status === "working") return true;
  return typeof rateLimitedUntil === "number" && rateLimitedUntil > nowMs;
}

export function todosSignature(todos: TodoLike[]): string {
  if (todos.length === 0) return "0";
  return todos.map((todo) => `${todo.id}:${todo.status}:${hashText(todo.content)}`).join("|");
}

export function permissionsDigest(permissions: PermissionLike[]): string {
  if (permissions.length === 0) return "0";
  return permissions.map((perm) => `${perm.requestID}:${hashText(perm.title)}:${hashText(perm.detail)}`).join("|");
}

export function formsDigest(forms: FormLike[]): string {
  if (forms.length === 0) return "0";
  return forms
    .map((form) => `${form.formID}:${hashText(form.title)}:${hashText(form.question ?? "")}:${(form.options ?? []).join(",")}:${form.fieldKey ?? ""}`)
    .join("|");
}

export function prDigest(thread: ThreadLike): string {
  const info = thread.prInfo;
  const infoKey = info
    ? `${info.state}:${info.checkStatus}:${info.reviewDecision ?? ""}:${info.mergeQueue ? 1 : 0}:${hashText(info.title ?? "")}:${info.headSha ?? ""}:${(info.failingChecks ?? []).join(",")}`
    : "";
  return `${thread.prNumber ?? ""}:${thread.prUrl ?? ""}:${infoKey}`;
}

export function collisionsDigest(thread: ThreadLike): string {
  const collisions = thread.collisions ?? [];
  if (collisions.length === 0) return "0";
  return collisions
    .map((c) => `${c.filePath}:${c.otherThreadID}:${c.otherThreadTitle}`)
    .join("|");
}

// Visible row digest: everything `renderThreadRow` paints (plus updatedAt so the
// relative timestamp and the recency sort stay fresh).
export function threadRowDigest(thread: ThreadLike): string {
  return [
    thread.id,
    thread.status,
    thread.title,
    thread.subtitle,
    thread.waitingReason ?? "",
    thread.branch ?? "",
    prDigest(thread),
    thread.tier ?? "",
    typeof thread.model === "string" ? thread.model : JSON.stringify(thread.model ?? ""),
    thread.snoozedUntil ?? "",
    thread.snoozeNote ?? "",
    thread.rateLimitedUntil ?? "",
    collisionsDigest(thread),
    extractRawPermissionsDigest(thread),
    thread.updatedAt,
  ].join(":");
}

// Raw pending permission/form JSON digest for thread rows (parsing lives in
// parsers-threads; the raw JSON is enough to detect changes for the list key).
function extractRawPermissionsDigest(thread: ThreadLike): string {
  const parts: string[] = [];
  if (thread.pendingPermission !== undefined) {
    parts.push(JSON.stringify(thread.pendingPermission));
  }
  if (thread.pendingPermissions !== undefined) {
    parts.push(JSON.stringify(thread.pendingPermissions));
  }
  if (thread.pendingForm !== undefined) {
    parts.push(JSON.stringify(thread.pendingForm));
  }
  if (thread.pendingForms !== undefined) {
    parts.push(JSON.stringify(thread.pendingForms));
  }
  return parts.join(";");
}

export function threadsDigest(threads: ThreadLike[]): string {
  return hashText(threads.map(threadRowDigest).join("|"));
}

export function timelinePendingDigest(
  threads: ThreadLike[],
  timelines: TimelineLookupLike,
): string {
  const parts: string[] = [];
  for (const thread of threads) {
    const timeline = timelines.get(thread.id);
    if (!timeline) continue;
    const perms = timeline.pendingPermissions ?? [];
    const forms = timeline.pendingForms ?? [];
    if (perms.length === 0 && forms.length === 0) continue;
    parts.push(`${thread.id}=${perms.map((p) => p.requestID).join(",")}/${forms.map((f) => f.formID).join(",")}`);
  }
  return hashText(parts.join("|"));
}

function modelRefDigest(value: unknown): string {
  if (typeof value === "string") return hashText(value);
  if (typeof value !== "object" || value === null) return "";
  return hashText(JSON.stringify(value));
}

function readField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [entryKey, entryValue] of Object.entries(value)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

function readFieldText(value: unknown, key: string): string {
  const raw = readField(value, key);
  return typeof raw === "string" ? raw : raw === undefined || raw === null ? "" : String(raw);
}

export function listProjectDigest(project: ProjectLike): string {
  const artifacts = project.artifacts
    .map((a) => `${a.id}:${hashText(a.title)}:${hashText(a.path)}:${hashText(a.summary ?? "")}:${a.createdAt ?? ""}`)
    .join(",");
  const memory = (project.memory ?? [])
    .map(
      (m) =>
        `${readFieldText(m, "key")}:${hashText(readFieldText(m, "content"))}:${readFieldText(m, "updatedAt")}`,
    )
    .join(",");
  const contextItems = (project.contextItems ?? [])
    .map(
      (c) =>
        `${readFieldText(c, "id")}:${readFieldText(c, "kind")}:${hashText(readFieldText(c, "label"))}:${hashText(readFieldText(c, "target"))}`,
    )
    .join(",");
  const suggestions = (project.suggestedThreads ?? [])
    .map(
      (s) =>
        `${s.id}:${hashText(s.title)}:${s.tier ?? ""}:${s.isolate ? 1 : 0}:${hashText(s.reason ?? "")}:${hashText(s.prompt ?? "")}:${hashText(s.model ?? "")}:${hashText((s.dependsOn ?? []).join(","))}`,
    )
    .join(",");
  const setup = (project.setupRecommendations ?? [])
    .map((r) => `${r.kind}:${hashText(r.label)}:${hashText(r.value)}:${r.enabled === false ? 0 : 1}`)
    .join(",");
  const approvals = (project.pendingCrossProjectApprovals ?? [])
    .map(
      (a) =>
        `${a.id}:${a.kind}:${hashText(a.sourceProjectName)}:${a.createdAt}:${a.sourceProjectID ?? ""}:${a.targetProjectID ?? ""}:${hashText(a.targetProjectName ?? "")}:${hashText(a.message ?? "")}:${a.action ?? ""}:${a.threadID ?? ""}:${hashText(a.threadTitle ?? "")}:${hashText(a.newTitle ?? "")}`,
    )
    .join(",");
  const tiers = project.modelTiers
    ? `${hashText(project.modelTiers.fast ?? "")}:${hashText(project.modelTiers.standard ?? "")}:${hashText(project.modelTiers.heavy ?? "")}`
    : "";
  return [
    project.id,
    hashText(project.name),
    project.paused ? 1 : 0,
    project.archived ? 1 : 0,
    hashText(project.goal ?? ""),
    hashText(project.instructions ?? ""),
    hashText(project.directory ?? ""),
    project.notifications ?? "",
    modelRefDigest(project.coordinatorModel),
    modelRefDigest(project.threadModel),
    tiers,
    artifacts,
    memory,
    contextItems,
    suggestions,
    setup,
    approvals,
  ].join("~");
}

export function automationsDigest(state: AutomationsStateLike): string {
  const items = state.items
    .map(
      (item) =>
        `${item.id}:${hashText(item.name)}:${item.status}:${hashText(item.triggerLabel)}:${hashText(item.prompt)}:${item.nextDueAt ?? ""}:${item.lastRunAt ?? ""}:${hashText(item.lastOutcome ?? "")}:${item.runCount ?? ""}`,
    )
    .join(",");
  return hashText(
    [
      state.loading ? 1 : 0,
      state.loaded ? 1 : 0,
      state.disabled ? 1 : 0,
      hashText(state.disabledReason ?? ""),
      hashText(state.error ?? ""),
      items,
    ].join("~"),
  );
}

export function homeProjectsDigest(projects: ProjectSummaryLike[]): string {
  return projects
    .map(
      (p) =>
        `${p.id}:${p.name}:${p.icon ?? ""}:${p.color ?? ""}:${p.workingCount}:${p.waitingCount}:${p.paused ? 1 : 0}:${p.totalThreads}:${p.archived === true ? 1 : 0}:${p.pinned ? 1 : 0}:${hashText(p.goal ?? "")}`,
    )
    .join(",");
}

export interface OverviewShellKeyInput {
  sessionId: string;
  projectId: string;
  activeTab: string;
  threadSubTab: string;
  selectedThreadId: string;
  previewKey: string;
  panelVersion: number;
  sidebarVersion: number;
  timelineVersion: number;
  streamingVersion: number;
  liveVersion: number;
  modelsCatalogVersion: number;
  diffRevision: number;
  diffMode: string;
  filterEditorVersion: number;
  replyEditorVersion: number;
  loading: boolean;
  sendingReply: boolean;
  cleaningMode: string;
  settingModelThreadId: string;
  deletingThreadId: string;
  removingContextId: string;
  deletingAutomationId: string;
  memoryBusyKey: string;
  autoKey: string;
  pendingPermissionBusy: number;
  rpcBlocked: boolean;
  lastError: string;
  projectsCount: number;
  locale?: string;
}

// Outer shell key: changes whenever any signal fires so the shell builder re-runs
// (cheap), while each region Memo below gates its own rebuild with its own key.
export function overviewShellKey(input: OverviewShellKeyInput): string {
  return [
    input.sessionId,
    input.projectId,
    input.activeTab,
    input.threadSubTab,
    input.selectedThreadId,
    input.previewKey,
    input.panelVersion,
    input.sidebarVersion,
    input.timelineVersion,
    input.streamingVersion,
    input.liveVersion,
    input.modelsCatalogVersion,
    input.diffRevision,
    input.diffMode,
    input.filterEditorVersion,
    input.replyEditorVersion,
    input.loading ? 1 : 0,
    input.sendingReply ? 1 : 0,
    input.cleaningMode,
    input.settingModelThreadId,
    input.deletingThreadId,
    input.removingContextId,
    input.deletingAutomationId,
    input.memoryBusyKey,
    input.autoKey,
    input.pendingPermissionBusy,
    input.rpcBlocked ? 1 : 0,
    input.lastError,
    input.projectsCount,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface PanelHeaderKeyInput {
  projectId: string;
  sessionId: string;
  activeTab: string;
  threadsLabel: string;
  idleCount: number;
  resolvedCount: number;
  loading: boolean;
  cleaningMode: string;
  listDensity: string;
  locale?: string;
}

export function panelHeaderKey(input: PanelHeaderKeyInput): string {
  return [
    input.projectId,
    input.sessionId,
    input.activeTab,
    input.threadsLabel,
    input.idleCount,
    input.resolvedCount,
    input.loading ? 1 : 0,
    input.cleaningMode,
    input.listDensity,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface ThreadFilterKeyInput {
  projectId: string;
  clearable: boolean;
  locale?: string;
}

export function threadFilterKey(input: ThreadFilterKeyInput): string {
  return input.locale ? `${input.projectId}:${input.clearable ? 1 : 0}:${input.locale}` : `${input.projectId}:${input.clearable ? 1 : 0}`;
}

export interface ThreadListRegionKeyInput {
  projectId: string;
  sessionId: string;
  threadsDigest: string;
  timelinePendingDigest: string;
  projectDigest: string;
  filterText: string;
  filterMode: string;
  sortMode: string;
  density: string;
  cleaningMode: string;
  pendingPermissionBusy: number;
  openGroupsDigest: string;
  localUiRevision: number;
  locale?: string;
}

export function threadListRegionKey(input: ThreadListRegionKeyInput): string {
  return [
    input.projectId,
    input.sessionId,
    input.threadsDigest,
    input.timelinePendingDigest,
    input.projectDigest,
    hashText(input.filterText),
    input.filterMode,
    input.sortMode,
    input.density,
    input.cleaningMode,
    input.pendingPermissionBusy,
    input.openGroupsDigest,
    input.localUiRevision,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface ContextTabKeyInput {
  projectId: string;
  sessionId: string;
  projectDigest: string;
  removingContextId: string;
  memoryBusyKey: string;
  modelsCatalogVersion: number;
  localUiRevision: number;
  locale?: string;
}

export function contextTabKey(input: ContextTabKeyInput): string {
  return [
    input.projectId,
    input.sessionId,
    input.projectDigest,
    input.removingContextId,
    input.memoryBusyKey,
    input.modelsCatalogVersion,
    input.localUiRevision,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface AutomationsTabKeyInput {
  projectId: string;
  autoKey: string;
  deletingAutomationId: string;
  localUiRevision: number;
  locale?: string;
}

export function automationsTabKey(input: AutomationsTabKeyInput): string {
  return input.locale ? `${input.projectId}|${input.autoKey}|${input.deletingAutomationId}|${input.localUiRevision}|${input.locale}` : `${input.projectId}|${input.autoKey}|${input.deletingAutomationId}|${input.localUiRevision}`;
}

export interface DetailHeaderKeyInput {
  threadId: string;
  sessionId: string;
  title: string;
  status: string;
  tier: string;
  threadSubTab: string;
  changesLabel: string;
  busyDeleting: boolean;
  prDigest: string;
  actionBusy: string;
  locale?: string;
}

export function detailHeaderKey(input: DetailHeaderKeyInput): string {
  return [
    input.threadId,
    input.sessionId,
    input.title,
    input.status,
    input.tier,
    input.threadSubTab,
    input.changesLabel,
    input.busyDeleting ? 1 : 0,
    input.prDigest,
    input.actionBusy,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface DetailMessagesKeyInput {
  threadId: string;
  messagesSignature: string;
  loading: boolean;
  loaded: boolean;
  error: string;
  hasStreamingText: boolean;
  lastReportedSummary: string;
  goal: string;
  dayTimeLabel: string;
  locale?: string;
}

export function detailMessagesKey(input: DetailMessagesKeyInput): string {
  return [
    input.threadId,
    input.messagesSignature,
    input.loading ? 1 : 0,
    input.loaded ? 1 : 0,
    hashText(input.error),
    input.hasStreamingText ? 1 : 0,
    hashText(input.lastReportedSummary),
    hashText(input.goal),
    input.dayTimeLabel,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface DetailErrorKeyInput {
  threadId: string;
  error: string;
  loading: boolean;
  hasMessages: boolean;
  locale?: string;
}

export function detailErrorKey(input: DetailErrorKeyInput): string {
  return [
    input.threadId,
    hashText(input.error),
    input.loading ? 1 : 0,
    input.hasMessages ? 1 : 0,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface DetailStreamingKeyInput {
  threadId: string;
  streamingText: string;
  locale?: string;
}

export function detailStreamingKey(input: DetailStreamingKeyInput): string {
  return input.locale ? `${input.threadId}|${hashText(input.streamingText)}|${input.locale}` : `${input.threadId}|${hashText(input.streamingText)}`;
}

export interface DetailLiveKeyInput {
  threadId: string;
  status: string;
  activeLabel: string;
  elapsedSince: number;
  liveElapsedTick: number;
  locale?: string;
}

export function detailLiveKey(input: DetailLiveKeyInput): string {
  return [
    input.threadId,
    input.status,
    hashText(input.activeLabel),
    input.elapsedSince,
    input.status === "working" ? input.liveElapsedTick : 0,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface DetailComposerKeyInput {
  threadId: string;
  sessionId: string;
  status: string;
  hasReplyText: boolean;
  sendingReply: boolean;
  branch: string;
  activeModelRef: string;
  projectDefaultModel: string;
  shortModelLabel: string;
  busyModel: boolean;
  prDigest: string;
  actionBusy: string;
  locale?: string;
}

export function detailComposerKey(input: DetailComposerKeyInput): string {
  return [
    input.threadId,
    input.sessionId,
    input.status,
    input.hasReplyText ? 1 : 0,
    input.sendingReply ? 1 : 0,
    input.branch,
    input.activeModelRef,
    input.projectDefaultModel,
    input.shortModelLabel,
    input.busyModel ? 1 : 0,
    input.prDigest,
    input.actionBusy,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface DetailBannersKeyInput {
  threadId: string;
  sessionId: string;
  status: string;
  waitingReason: string;
  collisionsDigest: string;
  rateLimitedUntil: number;
  snoozedUntil: number;
  snoozeNote: string;
  queuedLabel: string;
  todosDigest: string;
  permissionsCount: number;
  formsCount: number;
  actionBusy: string;
  liveElapsedTick?: number;
  nowMs?: number;
  locale?: string;
}

export function detailBannersKey(input: DetailBannersKeyInput): string {
  const hasActiveRateLimit =
    input.rateLimitedUntil > 0 &&
    (input.nowMs === undefined || input.rateLimitedUntil > input.nowMs);
  const rateLimitState =
    input.rateLimitedUntil <= 0
      ? "0"
      : hasActiveRateLimit
        ? `active:${input.rateLimitedUntil}:${input.liveElapsedTick ?? 0}:${input.nowMs !== undefined ? Math.floor(input.nowMs / 1000) : 0}`
        : `expired:${input.rateLimitedUntil}`;
  return [
    input.threadId,
    input.sessionId,
    input.status,
    input.waitingReason,
    input.collisionsDigest,
    rateLimitState,
    input.snoozedUntil,
    input.snoozeNote,
    input.queuedLabel,
    input.todosDigest,
    input.permissionsCount,
    input.formsCount,
    input.actionBusy,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface DetailCardsKeyInput {
  threadId: string;
  sessionId: string;
  permissionsDigest: string;
  formsDigest: string;
  pendingPermissionBusy?: string;
  locale?: string;
}

export function detailCardsKey(input: DetailCardsKeyInput): string {
  return input.locale ? `${input.threadId}|${input.sessionId}|${input.permissionsDigest}|${input.formsDigest}|${input.pendingPermissionBusy ?? ""}|${input.locale}` : `${input.threadId}|${input.sessionId}|${input.permissionsDigest}|${input.formsDigest}|${input.pendingPermissionBusy ?? ""}`;
}

export interface DetailChangesKeyInput {
  threadId: string;
  sessionId: string;
  diffRevision: number;
  diffMode: string;
  sessionMissing: boolean;
  locale?: string;
}

export function detailChangesKey(input: DetailChangesKeyInput): string {
  return [
    input.threadId,
    input.sessionId,
    input.diffRevision,
    input.diffMode,
    input.sessionMissing ? 1 : 0,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

export interface MissionControlKeyInput {
  mcVersion: number;
  revision: number;
  loading: boolean;
  error: string;
  activeProjectId: string;
  locale?: string;
}

export function missionControlKey(input: MissionControlKeyInput): string {
  return [
    input.mcVersion,
    input.revision,
    input.loading ? 1 : 0,
    input.error,
    input.activeProjectId,
  ].join("|") + (input.locale ? `|${input.locale}` : "");
}

// Fields a thread patch must change to be visible somewhere in the GUI.
// touchedFiles / worktreeDirectory are not painted, and updatedAt only matters
// at minute granularity for "hace Xm" labels.
export function threadPatchIsVisible(prev: ThreadLike, next: ThreadLike): boolean {
  if (prev.status !== next.status) return true;
  if (prev.title !== next.title) return true;
  if (prev.subtitle !== next.subtitle) return true;
  if ((prev.waitingReason ?? "") !== (next.waitingReason ?? "")) return true;
  if (prev.prNumber !== next.prNumber) return true;
  if ((prev.prUrl ?? "") !== (next.prUrl ?? "")) return true;
  if (prDigest(prev) !== prDigest(next)) return true;
  if ((prev.branch ?? "") !== (next.branch ?? "")) return true;
  if ((prev.tier ?? "") !== (next.tier ?? "")) return true;
  if (JSON.stringify(prev.model ?? null) !== JSON.stringify(next.model ?? null)) return true;
  if ((prev.snoozedUntil ?? 0) !== (next.snoozedUntil ?? 0)) return true;
  if ((prev.snoozeNote ?? "") !== (next.snoozeNote ?? "")) return true;
  if ((prev.rateLimitedUntil ?? 0) !== (next.rateLimitedUntil ?? 0)) return true;
  if (collisionsDigest(prev) !== collisionsDigest(next)) return true;
  if (extractRawPermissionsDigest(prev) !== extractRawPermissionsDigest(next)) return true;
  if (JSON.stringify(prev.pendingPermission ?? null) !== JSON.stringify(next.pendingPermission ?? null)) return true;
  if ((prev.lastReportedSummary ?? "") !== (next.lastReportedSummary ?? "")) return true;
  if ((prev.goal ?? "") !== (next.goal ?? "")) return true;
  if ((prev.launchedByMessageID ?? "") !== (next.launchedByMessageID ?? "")) return true;
  if (prev.sessionID !== next.sessionID) return true;
  if (Math.floor(prev.updatedAt / 60000) !== Math.floor(next.updatedAt / 60000)) return true;
  return false;
}
