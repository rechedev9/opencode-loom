import plugin from "@opencode/plugin";
import { registerContextDialogs, type ContextViewCallbacks } from "./context-view";
import { registerProjectDialogsAndMenus } from "./dialogs";
import { registerInitCommands } from "./init-commands";
import { registerInitEvents } from "./init-events";
import { registerInitSlots } from "./init-slots";
import { registerMessageFooterSlot } from "./footer";
import { emptyAutomationsState, emptyProjectUsageState, parseModelTiers } from "./format";
import { formatModelRef, getString } from "./parsers-common";
import { createDesktopNotifier } from "./desktop-notifications";
import { normalizeNotificationSetting } from "./notifications";
import { createRpcBridge, type GuiMaps, type GuiMutableState } from "./rpc-bridge";
import { createSnapshotPatches } from "./snapshot-patches";
import { registerProjectSettingsDialog } from "./settings";
import { createSettingsAppAccessors, createSettingsDialogAccessors } from "./settings-state";
import { registerHomeProjectsSlot } from "./home-projects";
import { registerProjectRowMenu } from "./project-row-menu";
import { createQuotaController } from "./quota-state";
import { registerQuotaUi } from "./quota-view";
import { registerProjectHeaderSlot } from "./sidebar";
import { rebaseDraftField } from "./settings-dirty";
import { registerNewThreadDialog } from "./thread-list";
import type {
  DiffCacheEntry,
  ListDensity,
  ProjectNotificationSetting,
  ProjectSnapshot,
  ProjectSummary,
  ProjectsApp,
  ThreadFilterMode,
  ThreadRecord,
  ThreadSortMode,
  ThreadStatus,
  ThreadViewActions,
} from "./types";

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
  const App = ctx.GetService("App");
  const Notifications = ctx.GetService("Notifications");
  const Diff = ctx.GetService("Diff");
  const Workspace = ctx.GetService("Workspace");
  const System = ctx.GetService("System");
  const I18n = ctx.GetService("I18n");

  const changed = ctx.CreateSignal<[]>();
  const sidebarSignal = ctx.CreateSignal<[]>();
  const panelSignal = ctx.CreateSignal<[]>();
  const timelineSignal = ctx.CreateSignal<[]>();
  const streamingSignal = ctx.CreateSignal<[]>();
  const liveSignal = ctx.CreateSignal<[]>();
  const missionControlSignal = ctx.CreateSignal<[]>();
  const quotaSignal = ctx.CreateSignal<[]>();

  // `changed` is reserved for local dialog/form state: sidebar/panel/streaming
  // updates never invalidate open dialogs, header or message footers.
  const fireSidebar = () => { sidebarSignal.Fire(); };
  const firePanel = () => { panelSignal.Fire(); };
  const fireTimeline = () => { timelineSignal.Fire(); };
  const fireStreaming = () => { streamingSignal.Fire(); };
  const fireLive = () => { liveSignal.Fire(); };
  const fireMissionControl = () => { missionControlSignal.Fire(); };
  const fireAllUi = () => { sidebarSignal.Fire(); panelSignal.Fire(); changed.Fire(); };
  // Drawn UI redraws on its own when the interface language changes; this
  // re-fires our signals so memoized regions and dialog state repaint too.
  I18n.Changed.Connect(() => { fireAllUi(); });

  const UI_PREFS_FILE = "ui-prefs.json";

  const state: GuiMutableState = {
    projects: [],
    listDensity: "comfortable",
    threadFilterMode: "all",
    threadSortMode: "recent",
    newProjectIcon: "folder",
    newProjectColor: "",
    settingsIcon: "folder",
    settingsColor: "",
    windowVisible: true,
    activeTab: "threads",
    threadSubTab: "chat",
    selectedThreadId: null,
    lastError: null,
    rpcBlocked: false,
    loading: false,
    lastLoadedSessionId: null,
    timelineRevision: 0,
    modelsCatalogVersion: 0,
    diffRevision: 0,
    liveElapsedTick: 0,
    cleaningMode: null,
    creatingProject: false,
    selectedTemplateId: "blank",
    sendingReply: false,
    settingModelThreadId: null,
    deletingThreadId: null,
    newThreadProjectId: null,
    newThreadTier: "standard",
    newThreadIsolate: true,
    spawningThread: false,
    suggestionBusyKey: null,
    suggestionsBusyProjectId: null,
    setupBusyProjectId: null,
    contextProjectId: null,
    contextKind: "file",
    addingContextItem: false,
    removingContextId: null,
    automationProjectId: null,
    automationTriggerKind: "every",
    creatingAutomation: false,
    deletingAutomationId: null,
    settingsProjectId: null,
    settingsPinned: true,
    settingsPaused: false,
    settingsCrossProject: false,
    settingsExternalAccess: false,
    settingsThreadStartMode: "auto",
    settingsAutoFixCi: false,
    settingsAutoEscalateTier: false,
    settingsAutoContinueAfterLimit: true,
    settingsNotifications: "important",
    savingSettings: false,
    addingMemory: false,
    memoryBusyKey: null,
    missionControlOverview: null,
    missionControlLoading: false,
    missionControlPendingRefresh: false,
    missionControlPendingSilent: true,
    missionControlError: null,
    missionControlRevision: 0,
    artifactPreview: null,
    artifactPreviewProjectId: null,
    artifactPreviewSessionId: null,
    artifactPreviewRevision: 0,
    localUiRevision: 0,
  };

  const maps: GuiMaps = {
    snapshotsBySession: new Map(),
    snapshotsByProject: new Map(),
    selectedThreadByProject: new Map(),
    timelinesByThread: new Map(),
    timelineInFlight: new Set(),
    pendingPermissionBusy: new Set(),
    automationsByProject: new Map(),
    usageByProject: new Map(),
    initializedProjects: new Set(),
    lastKnownThreadStatuses: new Map(),
  };

  const diffCache = new Map<string, DiffCacheEntry>();
  let windowFocused = true;

  if (ctx.FocusChanged && typeof ctx.FocusChanged.Connect === "function") {
    ctx.FocusChanged.Connect((focused: boolean) => {
      windowFocused = focused;
    });
  }

  const openGroups: Record<string, boolean> = {
    waiting_on_you: true,
    ready_for_review: true,
    working: true,
    landing: true,
    queued: true,
    idle: true,
    snoozed: false,
    resolved: false,
  };

  // Editors (created in deterministic order for hot-reload state preservation)
  const filterEditor = ctx.CreateEditor("");
  const replyEditor = ctx.CreateEditor("");
  const nameEditor = ctx.CreateEditor("");
  const goalEditor = ctx.CreateEditor("");
  const directoryEditor = ctx.CreateEditor("");
  const instructionsEditor = ctx.CreateEditor("");
  const settingsNameEditor = ctx.CreateEditor("");
  const settingsGoalEditor = ctx.CreateEditor("");
  const settingsInstructionsEditor = ctx.CreateEditor("");
  const settingsCoordinatorModelEditor = ctx.CreateEditor("");
  const settingsThreadModelEditor = ctx.CreateEditor("");
  const settingsTierFastEditor = ctx.CreateEditor("");
  const settingsTierStandardEditor = ctx.CreateEditor("");
  const settingsTierHeavyEditor = ctx.CreateEditor("");
  const settingsMaxConcurrentEditor = ctx.CreateEditor("0");
  const memoryKeyEditor = ctx.CreateEditor("");
  const memoryContentEditor = ctx.CreateEditor("");
  const newThreadTitleEditor = ctx.CreateEditor("");
  const newThreadPromptEditor = ctx.CreateEditor("");
  const contextTargetEditor = ctx.CreateEditor("");
  const contextLabelEditor = ctx.CreateEditor("");
  const automationNameEditor = ctx.CreateEditor("");
  const automationScheduleEditor = ctx.CreateEditor("");
  const automationPromptEditor = ctx.CreateEditor("");
  const settingsVerifyCommandEditor = ctx.CreateEditor("");

  async function loadUiPrefs(): Promise<void> {
    try {
      if (typeof App.ReadDataFileAsync !== "function") return;
      const raw = await App.ReadDataFileAsync(UI_PREFS_FILE);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      const savedDensity = getString(parsed, "listDensity");
      if ((savedDensity === "compact" || savedDensity === "comfortable") && state.listDensity !== savedDensity) {
        state.listDensity = savedDensity;
        firePanel();
      }
    } catch {
      // Safe fallback to default comfortable density
    }
  }

  async function saveUiPrefs(): Promise<void> {
    try {
      if (typeof App.WriteDataFileAsync !== "function") return;
      await App.WriteDataFileAsync(UI_PREFS_FILE, JSON.stringify({ listDensity: state.listDensity }, null, 2));
    } catch {
      // Ignore persistence failures on unsupported hosts
    }
  }

  function setListDensity(next: ListDensity): void {
    if (state.listDensity === next) return;
    state.listDensity = next;
    firePanel();
    task.spawn(saveUiPrefs);
  }

  function setThreadFilterMode(next: ThreadFilterMode): void {
    if (state.threadFilterMode === next) return;
    state.threadFilterMode = next;
    firePanel();
  }

  function setThreadSortMode(next: ThreadSortMode): void {
    if (state.threadSortMode === next) return;
    state.threadSortMode = next;
    firePanel();
  }

  const focusReplyEditorDeferred = () => {
    task.delay(0.02, () => replyEditor.Focus());
  };

  const desktopNotifier = createDesktopNotifier({
    state,
    maps,
    Sessions,
    Tabs,
    Layout,
    Notifications,
    I18n,
    openThreadInPanel,
    isWindowFocused: () => windowFocused,
  });
  function getOrCreateThreadDiff(sessionId: string): DiffDocument | null {
    if (!sessionId) return null;
    const existing = diffCache.get(sessionId);
    if (existing) return existing.doc;
    const doc = Diff.Open({ sessionId, source: "git" });
    const conn = doc.Changed.Connect(() => {
      state.diffRevision += 1;
      firePanel();
    });
    diffCache.set(sessionId, { sessionId, doc, conn });
    return doc;
  }

  function releaseThreadDiff(sessionId: string): void {
    const entry = diffCache.get(sessionId);
    if (!entry) return;
    entry.conn.Disconnect();
    entry.doc.Close();
    diffCache.delete(sessionId);
  }

  /** Keeps open settings from offering old values when the project changes elsewhere. */
  function rebaseSettingsDraft(previous: ProjectSnapshot, next: ProjectSnapshot): void {
    const before = previous.project;
    const after = next.project;
    const tiersBefore = parseModelTiers(before.modelTiers);
    const tiersAfter = parseModelTiers(after.modelTiers);
    const fields: [Editor, string, string][] = [
      [settingsNameEditor, before.name, after.name],
      [settingsGoalEditor, before.goal, after.goal],
      [settingsInstructionsEditor, before.instructions, after.instructions],
      [settingsCoordinatorModelEditor, formatModelRef(before.coordinatorModel), formatModelRef(after.coordinatorModel)],
      [settingsThreadModelEditor, formatModelRef(before.threadModel), formatModelRef(after.threadModel)],
      [settingsTierFastEditor, tiersBefore.fast ?? "", tiersAfter.fast ?? ""],
      [settingsTierStandardEditor, tiersBefore.standard ?? "", tiersAfter.standard ?? ""],
      [settingsTierHeavyEditor, tiersBefore.heavy ?? "", tiersAfter.heavy ?? ""],
      [settingsMaxConcurrentEditor, String(before.maxConcurrentThreads ?? 0), String(after.maxConcurrentThreads ?? 0)],
      [settingsVerifyCommandEditor, before.verifyCommand ?? "", after.verifyCommand ?? ""],
    ];
    for (const [editor, savedBefore, savedAfter] of fields) {
      if (savedBefore === savedAfter) continue;
      const text = editor.Text();
      const rebased = rebaseDraftField(text, savedBefore, savedAfter);
      if (rebased !== text) editor.SetText(rebased);
    }
  }

  function storeSnapshot(snapshot: ProjectSnapshot): void {
    const previous = maps.snapshotsByProject.get(snapshot.project.id);
    patches.storeSnapshot(snapshot);
    if (previous && state.settingsProjectId === snapshot.project.id) rebaseSettingsDraft(previous, snapshot);
  }

  function openProjectSettings(snap: ProjectSnapshot): void {
    Server.Invalidate("/api/model");
    Server.Invalidate("/api/provider");
    state.settingsProjectId = snap.project.id;
    maps.snapshotsByProject.set(snap.project.id, snap);
    settingsNameEditor.SetText(snap.project.name);
    settingsGoalEditor.SetText(snap.project.goal);
    settingsInstructionsEditor.SetText(snap.project.instructions);
    settingsCoordinatorModelEditor.SetText(formatModelRef(snap.project.coordinatorModel));
    settingsThreadModelEditor.SetText(formatModelRef(snap.project.threadModel));
    const tiers = parseModelTiers(snap.project.modelTiers);
    settingsTierFastEditor.SetText(tiers.fast ?? "");
    settingsTierStandardEditor.SetText(tiers.standard ?? "");
    settingsTierHeavyEditor.SetText(tiers.heavy ?? "");
    settingsMaxConcurrentEditor.SetText(
      snap.project.maxConcurrentThreads !== undefined ? String(snap.project.maxConcurrentThreads) : "0",
    );
    state.settingsPinned = snap.project.pinned;
    state.settingsPaused = snap.project.paused;
    state.settingsIcon = snap.project.icon ?? "folder";
    state.settingsColor = snap.project.color ?? "";
    state.settingsCrossProject = Boolean(snap.project.allowCrossProjectMessaging);
    state.settingsExternalAccess = Boolean(snap.project.allowExternalAccess);
    state.settingsThreadStartMode = snap.project.threadStartMode ?? "auto";
    settingsVerifyCommandEditor.SetText(snap.project.verifyCommand ?? "");
    state.settingsAutoFixCi = Boolean(snap.project.autoFixCi);
    state.settingsAutoEscalateTier = Boolean(snap.project.autoEscalateTier);
    state.settingsAutoContinueAfterLimit = snap.project.autoContinueAfterLimit !== false;
    state.settingsNotifications = normalizeNotificationSetting(snap.project.notifications);
    memoryKeyEditor.SetText("");
    memoryContentEditor.SetText("");
    changed.Fire();
    rpc.loadProjectUsage(snap.project.id, true);
    Dialog.Open("project-settings");
  }

  const patches = createSnapshotPatches({
    state,
    maps,
    App,
    Sessions,
    I18n,
    fireSidebar,
    firePanel,
    fireLive,
    notifyThreadTransition: desktopNotifier.notifyThreadTransition,
  });
  const {
    recomputeProjectSummaryFromSnapshot,
    applyThreadSnapshotUpdate,
    applyIncrementalThreadPatch,
    getOpenThreadForActiveProject,
    ensureLiveElapsedTicker,
    updateAppBadge,
  } = patches;
  // Session list badges are host state, not drawn UI: set them again in the new language.
  I18n.Changed.Connect(() => { updateAppBadge(); });

  const rpc = createRpcBridge({
    services: { Server, Sessions, Tabs, Layout, Dialog, Toast, Menu, Links, Models, Workspace, System, I18n },
    editors: {
      replyEditor,
      newThreadTitleEditor,
      newThreadPromptEditor,
      contextTargetEditor,
      contextLabelEditor,
      automationNameEditor,
      automationScheduleEditor,
      automationPromptEditor,
      settingsNameEditor,
      settingsGoalEditor,
      settingsInstructionsEditor,
      settingsCoordinatorModelEditor,
      settingsThreadModelEditor,
      settingsTierFastEditor,
      settingsTierStandardEditor,
      settingsTierHeavyEditor,
      settingsMaxConcurrentEditor,
      settingsVerifyCommandEditor,
      memoryKeyEditor,
      memoryContentEditor,
    },
    state,
    maps,
    signals: {
      changed: () => changed.Fire(),
      sidebar: fireSidebar,
      panel: firePanel,
      timeline: fireTimeline,
      missionControl: fireMissionControl,
      all: fireAllUi,
    },
    callbacks: {
      storeSnapshot,
      applyThreadSnapshotUpdate,
      updateAppBadge,
      ensureLiveElapsedTicker,
      releaseThreadDiff,
      openProjectSettings,
      isThreadOpen: (threadID) => getOpenThreadForActiveProject()?.id === threadID,
      recomputeProjectSummary: recomputeProjectSummaryFromSnapshot,
    },
  });

  function clearArtifactPreview(): void {
    state.artifactPreview = null;
    state.artifactPreviewProjectId = null;
  }

  function openProject(project: ProjectSummary): void {
    state.selectedThreadId = maps.selectedThreadByProject.get(project.id) ?? null;
    clearArtifactPreview();
    Tabs.Open({ sessionId: project.coordinatorSessionID, focus: true });
    Layout.OpenPanel("overview");
    ensureLiveElapsedTicker();
    fireAllUi();
    rpc.refreshAll(project.coordinatorSessionID);
  }

  function openThreadTab(thread: ThreadRecord): void {
    Tabs.Open({ sessionId: thread.sessionID, focus: true });
  }

  function activateThreadInState(thread: ThreadRecord): void {
    state.selectedThreadId = thread.id;
    maps.selectedThreadByProject.set(thread.projectID, thread.id);
    clearArtifactPreview();
    state.threadSubTab = "chat";
    replyEditor.SetText("");
    ensureLiveElapsedTicker();
  }

  function selectThread(thread: ThreadRecord): void {
    activateThreadInState(thread);
    firePanel();
    rpc.loadThreadTimeline(thread.id, false);
    if (thread.status === "waiting_on_you") focusReplyEditorDeferred();
  }

  function openThreadInPanel(thread: ThreadRecord): void {
    const snap = maps.snapshotsByProject.get(thread.projectID);
    if (snap && Sessions.Routed()?.id !== snap.project.coordinatorSessionID) {
      Tabs.Open({ sessionId: snap.project.coordinatorSessionID, focus: true });
    }
    state.activeTab = "threads";
    activateThreadInState(thread);
    Layout.OpenPanel("overview");
    fireAllUi();
    rpc.loadThreadTimeline(thread.id, false);
    if (thread.status === "waiting_on_you") focusReplyEditorDeferred();
  }

  function closeSelectedThread(projectId: string): void {
    maps.selectedThreadByProject.delete(projectId);
    state.selectedThreadId = null;
    state.threadSubTab = "chat";
    ensureLiveElapsedTicker();
    firePanel();
  }

  function openNewProjectDialog(): void {
    state.selectedTemplateId = "blank";
    state.newProjectIcon = "folder";
    state.newProjectColor = "";
    nameEditor.SetText("");
    goalEditor.SetText("");
    directoryEditor.SetText("");
    instructionsEditor.SetText("");
    changed.Fire();
    Dialog.Open("new-project");
  }

  function openNewThreadDialog(projectID: string): void {
    state.newThreadProjectId = projectID;
    state.newThreadTier = "standard";
    state.newThreadIsolate = true;
    newThreadTitleEditor.SetText("");
    newThreadPromptEditor.SetText("");
    changed.Fire();
    Dialog.Open("new-thread");
  }

  function openAddContextDialog(projectID: string): void {
    state.contextProjectId = projectID;
    state.contextKind = "file";
    contextTargetEditor.SetText("");
    contextLabelEditor.SetText("");
    changed.Fire();
    Dialog.Open("add-context-item");
  }

  function openNewAutomationDialog(projectID: string): void {
    state.automationProjectId = projectID;
    state.automationTriggerKind = "every";
    automationNameEditor.SetText("");
    automationScheduleEditor.SetText("");
    automationPromptEditor.SetText("");
    changed.Fire();
    Dialog.Open("new-automation");
  }

  function openMissionControl(): void {
    Layout.OpenPanel("mission-control");
    rpc.loadWorkspaceOverview(false);
  }

  function handleClearFilter(): void {
    filterEditor.SetText("");
    firePanel();
  }

  const threadViewCallbacks: ThreadViewActions = {
    onRefreshPrStatus: rpc.handleRefreshPrStatus,
    onRetryTimeline: (threadId) => rpc.loadThreadTimeline(threadId, false),
    onStopThread: (threadId, sessionId) => rpc.handleStopThread(threadId, sessionId),
    onResolveThread: (threadId, sessionId) => rpc.handleResolveThread(threadId, sessionId),
    onReopenThread: (threadId, sessionId) => rpc.handleReopenThread(threadId, sessionId),
    onSnoozeForMinutes: (threadId, minutes) => rpc.handleSnoozeThread(threadId, minutes, Sessions.Routed()?.id),
    onUnsnoozeById: (threadId) => rpc.handleUnsnoozeThread(threadId, Sessions.Routed()?.id),
    onPreviewArtifact: rpc.openArtifactPreview,
    getListDensity: () => state.listDensity,
    setListDensity,
    onResolveCollision: rpc.handleResolveCollision,
    onClearFilter: handleClearFilter,
    getThreadFilterMode: () => state.threadFilterMode,
    setThreadFilterMode,
    getThreadSortMode: () => state.threadSortMode,
    setThreadSortMode,
    onReplyForm: rpc.handleReplyForm,
  };

  const contextViewCallbacks: ContextViewCallbacks = {
    onPreviewArtifact: rpc.openArtifactPreview,
    onExportHandoff: rpc.handleExportHandoff,
  };

  const app: ProjectsApp = {
    getSidebarVersion: () => sidebarSignal.Version(),
    services: {
      Server, Sessions, Tabs, Layout, Dialog, Toast, Menu, Links, Models, App, Notifications, Diff, Workspace, System, I18n,
    },
    editors: {
      filterEditor, replyEditor, nameEditor, goalEditor, directoryEditor, instructionsEditor,
      settingsNameEditor, settingsGoalEditor, settingsInstructionsEditor,
      settingsCoordinatorModelEditor, settingsThreadModelEditor,
      settingsTierFastEditor, settingsTierStandardEditor, settingsTierHeavyEditor,
      memoryKeyEditor, memoryContentEditor,
      newThreadTitleEditor, newThreadPromptEditor,
      contextTargetEditor, contextLabelEditor,
      automationNameEditor, automationScheduleEditor, automationPromptEditor,
    },
    changed,
    getProjects: () => state.projects,
    snapshotsBySession: maps.snapshotsBySession,
    snapshotsByProject: maps.snapshotsByProject,
    selectedThreadByProject: maps.selectedThreadByProject,
    timelinesByThread: maps.timelinesByThread,
    pendingPermissionBusy: maps.pendingPermissionBusy,
    openGroups,
    getActiveTab: () => state.activeTab,
    setActiveTab: (tab) => { state.activeTab = tab; firePanel(); },
    getThreadSubTab: () => state.threadSubTab,
    setThreadSubTab: (tab) => { state.threadSubTab = tab; firePanel(); },
    getSelectedThreadId: () => state.selectedThreadId,
    getLastError: () => state.lastError,
    isLoading: () => state.loading,
    getLastLoadedSessionId: () => state.lastLoadedSessionId,
    getTimelineRevision: () => state.timelineRevision,
    getModelsCatalogVersion: () => state.modelsCatalogVersion,
    getLiveElapsedTick: () => state.liveElapsedTick,
    getDiffRevision: () => state.diffRevision,
    getCleaningMode: () => state.cleaningMode,
    isCreatingProject: () => state.creatingProject,
    setCreatingProject: (value) => { state.creatingProject = value; changed.Fire(); },
    isSendingReply: () => state.sendingReply,
    getSettingModelThreadId: () => state.settingModelThreadId,
    getDeletingThreadId: () => state.deletingThreadId,
    getNewThreadProjectId: () => state.newThreadProjectId,
    getNewThreadTier: () => state.newThreadTier,
    setNewThreadTier: (tier) => { state.newThreadTier = tier; changed.Fire(); },
    getNewThreadIsolate: () => state.newThreadIsolate,
    setNewThreadIsolate: (isolate) => { state.newThreadIsolate = isolate; changed.Fire(); },
    isSpawningThread: () => state.spawningThread,
    getContextKind: () => state.contextKind,
    setContextKind: (kind) => { state.contextKind = kind; changed.Fire(); },
    getContextProjectId: () => state.contextProjectId,
    isAddingContextItem: () => state.addingContextItem,
    getRemovingContextId: () => state.removingContextId,
    getAutomationsState: (projectID) => maps.automationsByProject.get(projectID) ?? emptyAutomationsState(),
    getAutomationProjectId: () => state.automationProjectId,
    getAutomationTriggerKind: () => state.automationTriggerKind,
    setAutomationTriggerKind: (kind) => { state.automationTriggerKind = kind; changed.Fire(); },
    isCreatingAutomation: () => state.creatingAutomation,
    getDeletingAutomationId: () => state.deletingAutomationId,
    ...createSettingsAppAccessors(state, () => changed.Fire()),
    isSavingSettings: () => state.savingSettings,
    isAddingMemory: () => state.addingMemory,
    getMemoryBusyKey: () => state.memoryBusyKey,
    getProjectUsageState: (projectID) => maps.usageByProject.get(projectID) ?? emptyProjectUsageState(),
    notifyChanged: () => {
      state.localUiRevision = (state.localUiRevision ?? 0) + 1;
      fireAllUi();
    },
    storeSnapshot,
    refreshAll: rpc.refreshAll,
    openProject,
    openThreadTab,
    selectThread,
    openThreadInPanel,
    closeSelectedThread,
    getOrCreateThreadDiff,
    openNewProjectDialog,
    openNewThreadDialog,
    openAddContextDialog,
    openNewAutomationDialog,
    openProjectSettings,
    openProjectSettingsBySummary: rpc.openProjectSettingsBySummary,
    handleCreateManualThread: rpc.handleCreateManualThread,
    handleAddContextItem: rpc.handleAddContextItem,
    handleRemoveContextItem: rpc.handleRemoveContextItem,
    handleOpenContextTarget: rpc.handleOpenContextTarget,
    loadAutomations: rpc.loadAutomations,
    handleCreateAutomation: rpc.handleCreateAutomation,
    handleDeleteAutomation: rpc.handleDeleteAutomation,
    loadProjectUsage: rpc.loadProjectUsage,
    handleToggleProjectPause: rpc.handleToggleProjectPause,
    handleArchiveProject: rpc.handleArchiveProject,
    handleUnarchiveProject: rpc.handleUnarchiveProject,
    handleProjectNotifications: rpc.handleProjectNotifications,
    handleRestartCoordinator: rpc.handleRestartCoordinator,
    handleDeleteProject: rpc.handleDeleteProject,
    handleDeleteThread: rpc.handleDeleteThread,
    openThreadModelPicker: rpc.openThreadModelPicker,
    handleReplyPermission: rpc.handleReplyPermission,
    handleDecideCrossProjectApproval: rpc.handleDecideCrossProjectApproval,
    handleCleanupIdle: rpc.handleCleanupIdle,
    handleDeleteResolved: rpc.handleDeleteResolved,
    submitThreadReply: rpc.submitThreadReply,
    handleSaveProjectSettings: rpc.handleSaveProjectSettings,
    applyProjectSettingPatch: rpc.applyProjectSettingPatch,
    handleWriteMemory: rpc.handleWriteMemory,
    handleDeleteMemory: rpc.handleDeleteMemory,
    getSuggestionBusyKey: () => state.suggestionBusyKey,
    isSuggestionsBusy: (projectID) =>
      state.suggestionsBusyProjectId === projectID ||
      Boolean(state.suggestionBusyKey && state.suggestionBusyKey.startsWith(`${projectID}:`)),
    isSetupBusy: (projectID) => state.setupBusyProjectId === projectID,
    startSuggestedThread: rpc.startSuggestedThread,
    startAllSuggestedThreads: rpc.startAllSuggestedThreads,
    dismissSuggestedThread: rpc.dismissSuggestedThread,
    dismissAllSuggestedThreads: rpc.dismissAllSuggestedThreads,
    applySetupRecommendations: rpc.applySetupRecommendations,
    dismissSetupRecommendations: rpc.dismissSetupRecommendations,
    onRefreshPrStatus: rpc.handleRefreshPrStatus,
    getListDensity: () => state.listDensity,
    setListDensity,
    onResolveCollision: rpc.handleResolveCollision,
    onClearFilter: handleClearFilter,
    getThreadFilterMode: () => state.threadFilterMode,
    setThreadFilterMode,
    getThreadSortMode: () => state.threadSortMode,
    setThreadSortMode,
    onReplyForm: rpc.handleReplyForm,
  };

  const initEvents = registerInitEvents({
    App,
    Server,
    Sessions,
    state,
    maps,
    refreshAll: rpc.refreshAll,
    refreshProject: rpc.refreshProject,
    loadWorkspaceOverview: rpc.loadWorkspaceOverview,
    refreshBackgroundProject: rpc.refreshBackgroundProject,
    scheduleLiveTimelineReload: rpc.scheduleLiveTimelineReload,
    applyIncrementalThreadPatch,
    getOpenThreadForActiveProject,
    fireTimeline,
    fireStreaming,
    fireLive,
    onSessionEvent: (sessionId, eventType) => {
      if (eventType === "session.idle" || eventType === "session.execution.succeeded") {
        desktopNotifier.notifyCoordinatorPublished(sessionId);
      }
    },
  });

  const reloadModelCatalog = () => { state.modelsCatalogVersion += 1; fireAllUi(); };
  Models.Changed.Connect(reloadModelCatalog);
  Server.OnEvent("model.updated").Connect(reloadModelCatalog);
  Server.OnEvent("provider.updated").Connect(reloadModelCatalog);
  Diff.Changed.Connect(() => { state.diffRevision += 1; firePanel(); });
  Sessions.RoutedChanged.Connect((session) => {
    const snap = session?.id ? maps.snapshotsBySession.get(session.id) : undefined;
    state.selectedThreadId = snap ? (maps.selectedThreadByProject.get(snap.project.id) ?? null) : null;
    clearArtifactPreview();
    ensureLiveElapsedTicker();
    rpc.refreshAll(session?.id);
  });

  const quota = createQuotaController(Server, () => { quotaSignal.Fire(); }, () => {
    const panelState = Layout.PanelState("quota");
    return panelState === "visible" || panelState === "selected";
  }, I18n);
  ctx.Disposing.Connect(() => {
    quota.dispose();
    initEvents.cancelPendingRefresh();
    rpc.cancelPendingTimeline();
    patches.disposeTicker();
    for (const entry of diffCache.values()) { entry.conn.Disconnect(); entry.doc.Close(); }
    diffCache.clear();
  });

  registerInitCommands(ctx, {
    I18n,
    Layout,
    Toast,
    Sessions,
    Server,
    state,
    maps,
    filterEditor,
    rpc,
    setListDensity,
    openNewProjectDialog,
    openProjectSettings,
    openNewThreadDialog,
    openThreadInPanel,
    getOpenThreadForActiveProject,
    focusReplyEditorDeferred,
    ensureLiveElapsedTicker,
    clearArtifactPreview,
    firePanel,
    storeSnapshot,
  });
  // Register modular dialogs, menus & slots
  registerProjectDialogsAndMenus(ctx, {
    services: { Server, Sessions, Tabs, Layout, Dialog, Toast, Models, I18n },
    editors: { nameEditor, goalEditor, directoryEditor, instructionsEditor },
    changed,
    state,
    maps: {
      snapshotsBySession: maps.snapshotsBySession,
      snapshotsByProject: maps.snapshotsByProject,
      selectedThreadByProject: maps.selectedThreadByProject,
    },
    callbacks: { storeSnapshot, refreshAll: rpc.refreshAll, loadThreadTimeline: rpc.loadThreadTimeline },
  });
  registerNewThreadDialog(ctx, app);
  registerContextDialogs(ctx, app);
  registerProjectSettingsDialog(ctx, app, {
    maxConcurrentEditor: settingsMaxConcurrentEditor,
    verifyCommandEditor: settingsVerifyCommandEditor,
    ...createSettingsDialogAccessors(state, () => changed.Fire()),
  });
  registerProjectRowMenu(ctx, app);
  registerQuotaUi(ctx, { I18n, controller: quota, signal: quotaSignal, Sessions, Layout, Dialog });
  registerHomeProjectsSlot(ctx, { app, sidebarSignal, openMissionControl });
  registerProjectHeaderSlot(ctx, app);
  registerMessageFooterSlot(ctx, app);

  registerInitSlots(ctx, {
    I18n,
    state,
    maps,
    sidebarSignal,
    panelSignal,
    timelineSignal,
    streamingSignal,
    liveSignal,
    missionControlSignal,
    Sessions,
    Server,
    Layout,
    Menu,
    Diff,
    System,
    Toast,
    rpc,
    app,
    filterEditor,
    replyEditor,
    threadViewCallbacks,
    contextViewCallbacks,
    openNewProjectDialog,
    openNewThreadDialog,
    openProjectSettings,
    openProject,
    openThreadInPanel,
    setListDensity,
    clearArtifactPreview,
    storeSnapshot,
    firePanel,
  });
  task.spawn(loadUiPrefs);
  rpc.refreshAll();
  quota.refresh(false);
});
