export type ThreadStatus =
  | "waiting_on_you"
  | "ready_for_review"
  | "working"
  | "landing"
  | "idle"
  | "resolved"
  | "queued"
  | "snoozed";

export interface FileCollisionWarning {
  filePath: string;
  otherThreadID: string;
  otherThreadTitle: string;
  detectedAt: number;
}

export type ModelTier = "fast" | "standard" | "heavy";

export type ThreadStartMode = "auto" | "propose";

export type SetupRecommendationKind =
  | "verifyCommand"
  | "threadStartMode"
  | "maxConcurrentThreads"
  | "autoFixCi"
  | "autoEscalateTier"
  | "allowCrossProjectMessaging"
  | "instructions";

export interface SuggestedThread {
  id: string;
  title: string;
  prompt: string;
  reason?: string;
  tier?: ModelTier;
  isolate?: boolean;
  model?: string;
  dependsOn?: string[];
  createdAt: number;
}

export interface SetupRecommendation {
  kind: SetupRecommendationKind;
  label: string;
  value: string;
  enabled?: boolean;
}

export interface ModelTiersConfig {
  fast?: string;
  standard?: string;
  heavy?: string;
}

export interface ModelSelection {
  providerID?: string;
  modelID?: string;
  id?: string;
  variant?: string;
}

export interface PendingPermission {
  requestID: string;
  title: string;
  detail: string;
}

export interface PendingFormInfo {
  formID: string;
  title: string;
  question?: string;
  options?: string[];
  fieldKey?: string;
}

export type ThreadFilterMode = "all" | "waiting" | "working" | "pr" | "collisions";
export type ThreadSortMode = "recent" | "priority" | "oldest";

export interface TimelineMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: string[];
  createdAt?: number;
}

export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface TimelineTodo {
  id: string;
  content: string;
  status: TodoStatus;
}

export interface ActiveStepInfo {
  label: string;
  tool?: string;
  startedAt?: number;
}

export type PrCheckStatus = "passing" | "failing" | "pending" | "unknown";

export interface ThreadPrInfo {
  state: "OPEN" | "MERGED" | "CLOSED";
  checkStatus: PrCheckStatus;
  reviewDecision?: string;
  mergeQueue?: boolean;
  title?: string;
  headSha?: string;
  failingChecks?: string[];
  checkedAt: number;
}

export interface ThreadTimelineState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  sessionMissing: boolean;
  messages: TimelineMessage[];
  todos: TimelineTodo[];
  activeStep: ActiveStepInfo | null;
  pendingPermissions: PendingPermission[];
  pendingForms?: PendingFormInfo[];
  model: string;
  updatedAt: number;
  streamingText?: string;
  activeToolLabel?: string;
  streamingStartedAt?: number;
}

export type ListDensity = "comfortable" | "compact";

export interface ThreadViewCallbacks {
  onRefreshPrStatus?: (projectId: string, threadId: string, sessionId: string) => void;
  onSnoozeThread?: (thread: ThreadRecord, sessionId: string) => void;
  onUnsnoozeThread?: (thread: ThreadRecord, sessionId: string) => void;
  onPreviewArtifact?: (artifact: ArtifactRecord, projectID: string, sessionId: string) => void;
  getListDensity?: () => ListDensity;
  setListDensity?: (density: ListDensity) => void;
  onResolveCollision?: (
    threadID: string,
    action: "wait" | "isolate" | "dismiss",
    otherThreadID?: string,
  ) => void;
  onClearFilter?: () => void;
  getThreadFilterMode?: () => ThreadFilterMode;
  setThreadFilterMode?: (m: ThreadFilterMode) => void;
  getThreadSortMode?: () => ThreadSortMode;
  setThreadSortMode?: (m: ThreadSortMode) => void;
  onReplyForm?: (
    threadID: string,
    formID: string,
    answer: Record<string, unknown>,
    sessionId: string,
  ) => void;
  onRetryTimeline?: (threadId: string) => void;
  onStopThread?: (threadId: string, sessionId: string) => void;
  onResolveThread?: (threadId: string, sessionId: string) => void;
  onReopenThread?: (threadId: string, sessionId: string) => void;
}

export interface ThreadViewActions extends ThreadViewCallbacks {
  onSnoozeForMinutes?: (threadId: string, minutes: number) => void;
  onUnsnoozeById?: (threadId: string) => void;
}

export type ProjectNotificationSetting = "all" | "important" | "off";

export interface ProjectSummary {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  pinned: boolean;
  paused: boolean;
  icon?: string;
  color?: string;
  waitingCount: number;
  workingCount: number;
  reviewCount: number;
  totalThreads: number;
  updatedAt: number;
  archived?: boolean;
  archivedAt?: number;
  autoContinueAfterLimit?: boolean;
  notifications?: ProjectNotificationSetting;
}

export interface ThreadRecord {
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
  prInfo?: ThreadPrInfo;
  model?: string | ModelSelection;
  tier?: ModelTier;
  launchedByMessageID?: string;
  pendingPermission?: unknown;
  pendingPermissions?: unknown[];
  createdAt: number;
  updatedAt: number;
  lastReportedSummary?: string;
  dependsOn?: string[];
  snoozedUntil?: number;
  snoozeNote?: string;
  touchedFiles?: string[];
  collisions?: FileCollisionWarning[];
  rateLimitedUntil?: number;
  lastError?: string;
}

export interface MemoryEntry {
  key: string;
  content: string;
  updatedAt: number;
}

export interface ArtifactRecord {
  id: string;
  title: string;
  path: string;
  summary: string;
  createdAt: number;
}

export interface ContextItem {
  id: string;
  kind: "repo" | "folder" | "file" | "url";
  label: string;
  target: string;
}

export type CrossProjectApprovalKind = "message" | "read" | "manage";

export type CrossProjectApprovalDecision = "once" | "always" | "deny";

export interface CrossProjectApprovalInfo {
  id: string;
  kind: CrossProjectApprovalKind;
  sourceProjectID: string;
  sourceProjectName: string;
  targetProjectID: string;
  targetProjectName: string;
  message?: string;
  action?: string;
  threadID?: string;
  threadTitle?: string;
  newTitle?: string;
  createdAt: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  instructions: string;
  pinned: boolean;
  paused: boolean;
  icon?: string;
  color?: string;
  coordinatorModel?: string | ModelSelection;
  threadModel?: string | ModelSelection;
  modelTiers?: ModelTiersConfig;
  allowCrossProjectMessaging?: boolean;
  maxConcurrentThreads?: number;
  verifyCommand?: string;
  verifyTimeoutMs?: number;
  autoFixCi?: boolean;
  autoEscalateTier?: boolean;
  contextItems: ContextItem[];
  memory: MemoryEntry[];
  artifacts: ArtifactRecord[];
  allowExternalAccess?: boolean;
  crossProjectAllowList?: string[];
  pendingCrossProjectApprovals?: CrossProjectApprovalInfo[];
  archived?: boolean;
  archivedAt?: number;
  autoContinueAfterLimit?: boolean;
  notifications?: ProjectNotificationSetting;
  threadStartMode?: ThreadStartMode;
  suggestedThreads?: SuggestedThread[];
  setupRecommendations?: SetupRecommendation[];
  verifyCommandPendingConfirmation?: boolean;
}

export interface AttentionThreadItem {
  projectID: string;
  projectName: string;
  thread: ThreadRecord;
}

export interface WorkspaceOverview {
  totalProjects: number;
  totalWorking: number;
  totalWaiting: number;
  totalReview: number;
  totalQueued: number;
  totalSnoozed: number;
  projects: ProjectSummary[];
  attentionThreads: AttentionThreadItem[];
}

export interface MissionControlState {
  overview: WorkspaceOverview | null;
  loading: boolean;
  error: string | null;
  activeProjectID?: string | null;
}

export interface MissionControlCallbacks {
  onRefresh: () => void;
  onNewProject: () => void;
  onOpenAttentionThread: (projectID: string, thread: ThreadRecord) => void;
  onOpenProject: (project: ProjectSummary) => void;
  onBack?: () => void;
}

export interface ArtifactPreviewState {
  artifact: ArtifactRecord;
  content: string;
  truncated: boolean;
  missing: boolean;
  loading: boolean;
  error: string | null;
}

export interface ArtifactPreviewCallbacks {
  onBack: () => void;
  onCopy: (content: string) => void;
  onOpenFile: (artifact: ArtifactRecord) => void;
}

export interface ProjectSnapshot {
  project: ProjectRecord;
  threads: ThreadRecord[];
}

export type AutomationTriggerKind = "every" | "cron" | "at" | "event";

export interface AutomationItem {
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

export interface AutomationsState {
  loading: boolean;
  loaded: boolean;
  disabled: boolean;
  disabledReason: string | null;
  error: string | null;
  items: AutomationItem[];
}

export interface ThreadUsageEntry {
  threadID: string;
  title: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: number;
}

export interface ProjectUsageSummary {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  totalCost: number;
  coordinatorTokens: number;
  coordinatorCost: number;
  threads: ThreadUsageEntry[];
}

export interface ProjectUsageState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  usage: ProjectUsageSummary | null;
}

export type PanelTab = "threads" | "context" | "automations";
export type ThreadViewTab = "chat" | "changes";
export type ContextItemAddKind = "file" | "folder" | "url";

export interface GroupSpec {
  status: ThreadStatus;
  label: string;
  defaultOpen: boolean;
}

export interface DiffCacheEntry {
  sessionId: string;
  doc: DiffDocument;
  conn: Connection;
}

export interface ProjectsServices {
  Server: ServerService;
  Sessions: SessionsService;
  Tabs: TabsService;
  Layout: LayoutService;
  Dialog: DialogService;
  Toast: ToastService;
  Menu: MenuService;
  Links: LinksService;
  Models: ModelsService;
  App: AppService;
  Notifications: NotificationsService;
  Diff: DiffService;
  Workspace: WorkspaceService;
  System: SystemService;
  I18n: I18nService;
}

export interface ProjectsEditors {
  filterEditor: Editor;
  replyEditor: Editor;
  nameEditor: Editor;
  goalEditor: Editor;
  directoryEditor: Editor;
  instructionsEditor: Editor;
  settingsNameEditor: Editor;
  settingsGoalEditor: Editor;
  settingsInstructionsEditor: Editor;
  settingsCoordinatorModelEditor: Editor;
  settingsThreadModelEditor: Editor;
  settingsTierFastEditor: Editor;
  settingsTierStandardEditor: Editor;
  settingsTierHeavyEditor: Editor;
  memoryKeyEditor: Editor;
  memoryContentEditor: Editor;
  newThreadTitleEditor: Editor;
  newThreadPromptEditor: Editor;
  contextTargetEditor: Editor;
  contextLabelEditor: Editor;
  automationNameEditor: Editor;
  automationScheduleEditor: Editor;
  automationPromptEditor: Editor;
}

export interface ProjectsApp {
  services: ProjectsServices;
  editors: ProjectsEditors;
  changed: ScriptSignal<[]>;

  getProjects(): ProjectSummary[];
  snapshotsBySession: Map<string, ProjectSnapshot>;
  snapshotsByProject: Map<string, ProjectSnapshot>;
  selectedThreadByProject: Map<string, string>;
  timelinesByThread: Map<string, ThreadTimelineState>;
  pendingPermissionBusy: Set<string>;
  openGroups: Record<string, boolean>;

  getActiveTab(): PanelTab;
  setActiveTab(tab: PanelTab): void;
  getThreadSubTab(): ThreadViewTab;
  setThreadSubTab(tab: ThreadViewTab): void;
  getSelectedThreadId(): string | null;
  getLastError(): string | null;
  isLoading(): boolean;
  getLastLoadedSessionId(): string | null;
  getTimelineRevision(): number;
  getModelsCatalogVersion(): number;
  getLiveElapsedTick(): number;
  getDiffRevision(): number;

  getCleaningMode(): "idle" | "resolved" | null;
  isCreatingProject(): boolean;
  setCreatingProject(value: boolean): void;
  isSendingReply(): boolean;
  getSettingModelThreadId(): string | null;
  getDeletingThreadId(): string | null;

  // New thread dialog state
  getNewThreadProjectId(): string | null;
  getNewThreadTier(): ModelTier;
  setNewThreadTier(tier: ModelTier): void;
  getNewThreadIsolate(): boolean;
  setNewThreadIsolate(isolate: boolean): void;
  isSpawningThread(): boolean;

  // Context & automations state
  getContextKind(): ContextItemAddKind;
  setContextKind(kind: ContextItemAddKind): void;
  getContextProjectId(): string | null;
  isAddingContextItem(): boolean;
  getRemovingContextId(): string | null;
  getAutomationsState(projectID: string): AutomationsState;
  getAutomationProjectId(): string | null;
  getAutomationTriggerKind(): "every" | "cron" | "at";
  setAutomationTriggerKind(kind: "every" | "cron" | "at"): void;
  isCreatingAutomation(): boolean;
  getDeletingAutomationId(): string | null;

  // Settings dialog state
  getSettingsProjectId(): string | null;
  getSettingsPinned(): boolean;
  setSettingsPinned(value: boolean): void;
  getSettingsPaused(): boolean;
  setSettingsPaused(value: boolean): void;
  getSettingsCrossProject(): boolean;
  setSettingsCrossProject(value: boolean): void;
  getSettingsExternalAccess(): boolean;
  setSettingsExternalAccess(value: boolean): void;
  getSettingsAutoContinueAfterLimit(): boolean;
  setSettingsAutoContinueAfterLimit(value: boolean): void;
  getSettingsNotifications(): ProjectNotificationSetting;
  setSettingsNotifications(value: ProjectNotificationSetting): void;
  getSettingsThreadStartMode(): ThreadStartMode;
  setSettingsThreadStartMode(value: ThreadStartMode): void;
  isSavingSettings(): boolean;
  isAddingMemory(): boolean;
  getMemoryBusyKey(): string | null;
  getProjectUsageState(projectID: string): ProjectUsageState;

  // Actions
  notifyChanged(): void;
  storeSnapshot(snapshot: ProjectSnapshot): void;
  refreshAll(explicitSessionId?: string): void;
  openProject(project: ProjectSummary): void;
  openThreadTab(thread: ThreadRecord): void;
  selectThread(thread: ThreadRecord): void;
  openThreadInPanel(thread: ThreadRecord): void;
  closeSelectedThread(projectId: string): void;
  getOrCreateThreadDiff(sessionId: string): DiffDocument | null;

  openNewProjectDialog(): void;
  openNewThreadDialog(projectID: string): void;
  openAddContextDialog(projectID: string): void;
  openNewAutomationDialog(projectID: string): void;
  openProjectSettings(snap: ProjectSnapshot): void;
  openProjectSettingsBySummary(project: ProjectSummary): void;

  handleCreateManualThread(): void;
  handleAddContextItem(): void;
  handleRemoveContextItem(projectID: string, itemId: string, sessionId: string): void;
  handleOpenContextTarget(target: string, kind: ContextItem["kind"], baseDir: string, sessionId: string): void;
  loadAutomations(projectID: string, force?: boolean): void;
  handleCreateAutomation(): void;
  handleDeleteAutomation(projectID: string, automationId: string): void;
  loadProjectUsage(projectID: string, force?: boolean): void;

  handleToggleProjectPause(project: ProjectSummary): void;
  handleArchiveProject(project: ProjectSummary): void;
  handleUnarchiveProject(project: ProjectSummary): void;
  handleProjectNotifications(project: ProjectSummary): void;
  handleRestartCoordinator(snap: ProjectSnapshot): void;
  handleDeleteProject(project: ProjectSummary): void;
  handleDeleteThread(thread: ThreadRecord, sessionId: string): void;
  openThreadModelPicker(
    thread: ThreadRecord,
    currentModelRef: string,
    projectDefaultModel: string,
    anchorKey: string,
    sessionId: string,
  ): void;
  handleReplyPermission(
    threadID: string,
    requestID: string,
    decision: "once" | "reject",
    sessionId?: string,
  ): void;
  handleDecideCrossProjectApproval(
    approvalID: string,
    decision: CrossProjectApprovalDecision,
    sessionId?: string,
  ): void;
  handleCleanupIdle(projectID: string, sessionId?: string): void;
  handleDeleteResolved(projectID: string, resolvedCount: number, sessionId?: string): void;
  submitThreadReply(thread: ThreadRecord, sessionId: string): void;
  handleSaveProjectSettings(snap: ProjectSnapshot): void;
  handleWriteMemory(projectID: string): void;
  handleDeleteMemory(projectID: string, key: string): void;
  getSuggestionBusyKey(): string | null;
  isSuggestionsBusy(projectID: string): boolean;
  isSetupBusy(projectID: string): boolean;
  startSuggestedThread(projectID: string, suggestionID: string): void;
  startAllSuggestedThreads(projectID: string): void;
  dismissSuggestedThread(projectID: string, suggestionID: string): void;
  dismissAllSuggestedThreads(projectID: string): void;
  applySetupRecommendations(projectID: string): void;
  dismissSetupRecommendations(projectID: string): void;
  onRefreshPrStatus?: (projectId: string, threadId: string, sessionId: string) => void;
  getListDensity?: () => ListDensity;
  setListDensity?: (density: ListDensity) => void;
  onResolveCollision?: (
    threadID: string,
    action: "wait" | "isolate" | "dismiss",
    otherThreadID?: string,
  ) => void;
  onClearFilter?: () => void;
  getThreadFilterMode?: () => ThreadFilterMode;
  setThreadFilterMode?: (m: ThreadFilterMode) => void;
  getThreadSortMode?: () => ThreadSortMode;
  setThreadSortMode?: (m: ThreadSortMode) => void;
  onReplyForm?: (
    threadID: string,
    formID: string,
    answer: Record<string, unknown>,
    sessionId: string,
  ) => void;
  getSidebarVersion?: () => number;
  applyProjectSettingPatch?: (projectID: string, patch: ProjectSettingFieldPatch) => void;
}

export interface ProjectSettingFieldPatch {
  pinned?: boolean;
  paused?: boolean;
  allowCrossProjectMessaging?: boolean;
  allowExternalAccess?: boolean;
  autoFixCi?: boolean;
  autoEscalateTier?: boolean;
  autoContinueAfterLimit?: boolean;
  notifications?: ProjectNotificationSetting;
  icon?: string;
  color?: string;
}
