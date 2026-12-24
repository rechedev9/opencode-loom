import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import { renderArtifactPreview } from "./artifact-viewer";
import {
  registerContextDialogs,
  renderAutomationsTab,
  renderContextTab,
  type ContextViewCallbacks,
} from "./context-view";
import { registerProjectDialogsAndMenus } from "./dialogs";
import { registerMessageFooterSlot } from "./footer";
import {
  TEXT_FAINT,
  emptyAutomationsState,
  emptyProjectUsageState,
  emptyTimelineState,
  extractEventSessionId,
  formatModelRef,
  getNumber,
  getProp,
  getString,
  isProjectSnapshot,
  mergeThreadFromPayload,
  parseModelTiers,
  parseThreadRecord,
  unwrapRpc,
} from "./helpers";
import { renderMissionControlView } from "./mission-control";
import {
  createRpcBridge,
  renderConnectionBanner,
  type GuiMaps,
  type GuiMutableState,
} from "./rpc-bridge";
import { registerProjectSettingsDialog } from "./settings";
import {
  registerProjectHeaderSlot,
  registerSidebarSlot,
  resolveProjectColor,
  resolveProjectIcon,
} from "./sidebar";
import { renderThreadDetail } from "./thread-detail";
import { registerNewThreadDialog, renderThreadsList } from "./thread-list";
import type {
  DiffCacheEntry,
  ListDensity,
  PanelTab,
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

  const changed = ctx.CreateSignal<[]>();
  const sidebarSignal = ctx.CreateSignal<[]>();
  const panelSignal = ctx.CreateSignal<[]>();
  const timelineSignal = ctx.CreateSignal<[]>();
  const missionControlSignal = ctx.CreateSignal<[]>();

  const fireSidebar = () => { sidebarSignal.Fire(); changed.Fire(); };
  const firePanel = () => { panelSignal.Fire(); };
  const fireTimeline = () => { timelineSignal.Fire(); };
  const fireMissionControl = () => { missionControlSignal.Fire(); };
  const fireAllUi = () => { sidebarSignal.Fire(); panelSignal.Fire(); changed.Fire(); };

  const UI_PREFS_FILE = "ui-prefs.json";
  const RPC_PROJECTS_DEBOUNCE_SEC = 0.15;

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
    settingsAutoFixCi: false,
    settingsAutoEscalateTier: false,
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
  const pendingRpcProjectIds = new Set<string>();
  let rpcProjectsDebounceTask: TaskHandle | null = null;
  let liveElapsedTask: TaskHandle | null = null;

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

  function updateAppBadge(): void {
    let totalWaiting = 0;
    if (state.projects.length > 0) {
      for (const project of state.projects) totalWaiting += Math.max(0, project.waitingCount);
    } else {
      for (const snap of maps.snapshotsByProject.values()) {
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you") totalWaiting += 1;
        }
      }
    }
    App.SetBadge(totalWaiting > 0 ? totalWaiting : 0);
  }

  function maybeNotifyThreadTransition(
    projectName: string,
    coordinatorSessionID: string,
    prevStatus: ThreadStatus | undefined,
    thread: ThreadRecord,
    projectInitialized: boolean,
  ): void {
    if (!projectInitialized) return;
    const becameWaiting = thread.status === "waiting_on_you" && prevStatus !== "waiting_on_you";
    const finishedAfterWorking =
      prevStatus === "working" &&
      (thread.status === "ready_for_review" || thread.status === "idle" || thread.status === "resolved");
    if ((!becameWaiting && !finishedAfterWorking) || state.windowVisible) return;

    Notifications.Notify({
      id: `thread-${thread.id}-${thread.status}-${thread.updatedAt}`,
      title: becameWaiting ? `${projectName}: ${thread.title}` : `${thread.title} completado`,
      body: becameWaiting
        ? thread.waitingReason ?? thread.subtitle ?? "Esperando tu respuesta"
        : thread.subtitle || "El hilo ha terminado su tarea.",
      sessionId: coordinatorSessionID,
      variant: "default",
      sound: true,
      onClick: () => openThreadInPanel(thread),
    });
  }

  function storeSnapshot(snapshot: ProjectSnapshot): void {
    const projectInitialized = maps.initializedProjects.has(snapshot.project.id);
    for (const thread of snapshot.threads) {
      maybeNotifyThreadTransition(
        snapshot.project.name,
        snapshot.project.coordinatorSessionID,
        maps.lastKnownThreadStatuses.get(thread.id),
        thread,
        projectInitialized,
      );
      maps.lastKnownThreadStatuses.set(thread.id, thread.status);
    }
    maps.initializedProjects.add(snapshot.project.id);
    maps.snapshotsByProject.set(snapshot.project.id, snapshot);
    maps.snapshotsBySession.set(snapshot.project.coordinatorSessionID, snapshot);
    Sessions.SetOwner(snapshot.project.coordinatorSessionID, { badge: "Proyecto", hideFromList: false });
    for (const thread of snapshot.threads) {
      maps.snapshotsBySession.set(thread.sessionID, snapshot);
      Sessions.SetOwner(thread.sessionID, { badge: snapshot.project.name, hideFromList: true });
    }
    updateAppBadge();
  }

  function findThreadById(threadID: string): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const match = routedSnap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    for (const snap of maps.snapshotsByProject.values()) {
      const match = snap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    return null;
  }

  function recomputeProjectSummaryFromSnapshot(snap: ProjectSnapshot): void {
    const idx = state.projects.findIndex((item) => item.id === snap.project.id);
    if (idx === -1) return;
    const prev = state.projects[idx];
    if (!prev) return;
    let waitingCount = 0;
    let workingCount = 0;
    let reviewCount = 0;
    let maxUpdatedAt = prev.updatedAt;
    for (const thread of snap.threads) {
      if (thread.status === "waiting_on_you") waitingCount += 1;
      else if (thread.status === "working") workingCount += 1;
      else if (thread.status === "ready_for_review") reviewCount += 1;
      if (thread.updatedAt > maxUpdatedAt) maxUpdatedAt = thread.updatedAt;
    }
    const nextSummary: ProjectSummary = {
      ...prev,
      name: snap.project.name,
      goal: snap.project.goal,
      pinned: snap.project.pinned,
      paused: snap.project.paused,
      ...(snap.project.icon !== undefined ? { icon: snap.project.icon } : {}),
      ...(snap.project.color !== undefined ? { color: snap.project.color } : {}),
      waitingCount,
      workingCount,
      reviewCount,
      totalThreads: snap.threads.length,
      updatedAt: maxUpdatedAt,
    };
    state.projects = state.projects.map((item, i) => (i === idx ? nextSummary : item));
  }

  function applyThreadSnapshotUpdate(threadID: string, rawThread: unknown): void {
    if (typeof rawThread !== "object" || rawThread === null) return;
    for (const [projectId, snap] of maps.snapshotsByProject.entries()) {
      const idx = snap.threads.findIndex((t) => t.id === threadID);
      if (idx === -1) continue;
      const prev = snap.threads[idx];
      if (!prev) continue;
      const merged = mergeThreadFromPayload(prev, rawThread);
      maybeNotifyThreadTransition(
        snap.project.name,
        snap.project.coordinatorSessionID,
        maps.lastKnownThreadStatuses.get(merged.id) ?? prev.status,
        merged,
        maps.initializedProjects.has(projectId),
      );
      maps.lastKnownThreadStatuses.set(merged.id, merged.status);
      const nextThreads = snap.threads.map((t, i) => (i === idx ? merged : t));
      const nextSnap: ProjectSnapshot = { project: snap.project, threads: nextThreads };
      maps.snapshotsByProject.set(projectId, nextSnap);
      maps.snapshotsBySession.set(nextSnap.project.coordinatorSessionID, nextSnap);
      for (const item of nextThreads) {
        if (item.sessionID) maps.snapshotsBySession.set(item.sessionID, nextSnap);
      }
      recomputeProjectSummaryFromSnapshot(nextSnap);
      updateAppBadge();
      if (
        prev.status !== merged.status ||
        prev.subtitle !== merged.subtitle ||
        prev.waitingReason !== merged.waitingReason ||
        prev.prNumber !== merged.prNumber
      ) {
        fireSidebar();
        firePanel();
      }
      return;
    }
  }

  function applyIncrementalThreadPatch(
    evProjectId: string | undefined,
    evThreadId: string | undefined,
    rawThread: unknown,
  ): boolean {
    if (typeof rawThread !== "object" || rawThread === null) return false;
    const threadId = evThreadId ?? getString(rawThread, "id");
    if (!threadId) return false;

    const targetProjectId = evProjectId ?? getString(rawThread, "projectID");
    let matchedProjectId: string | undefined;
    let matchedSnap: ProjectSnapshot | undefined;
    let matchedIdx = -1;

    if (targetProjectId) {
      const candidate = maps.snapshotsByProject.get(targetProjectId);
      if (candidate) {
        matchedProjectId = targetProjectId;
        matchedSnap = candidate;
        matchedIdx = candidate.threads.findIndex((t) => t.id === threadId);
      }
    }
    if (!matchedSnap) {
      for (const [projectId, snap] of maps.snapshotsByProject.entries()) {
        const idx = snap.threads.findIndex((t) => t.id === threadId);
        if (idx !== -1) {
          matchedProjectId = projectId;
          matchedSnap = snap;
          matchedIdx = idx;
          break;
        }
      }
    }
    if (!matchedSnap || !matchedProjectId) return false;

    let nextThreads: ThreadRecord[];
    let patchedThread: ThreadRecord;
    let prevStatus: ThreadStatus | undefined;

    if (matchedIdx !== -1) {
      const prev = matchedSnap.threads[matchedIdx];
      if (!prev) return false;
      prevStatus = maps.lastKnownThreadStatuses.get(prev.id) ?? prev.status;
      patchedThread = mergeThreadFromPayload(prev, rawThread);
      nextThreads = matchedSnap.threads.map((t, i) => (i === matchedIdx ? patchedThread : t));
    } else {
      const parsed = parseThreadRecord(rawThread, matchedProjectId);
      if (!parsed) return false;
      prevStatus = maps.lastKnownThreadStatuses.get(parsed.id);
      patchedThread = parsed;
      nextThreads = [...matchedSnap.threads, parsed];
      if (parsed.sessionID) {
        Sessions.SetOwner(parsed.sessionID, { badge: matchedSnap.project.name, hideFromList: true });
      }
    }

    maybeNotifyThreadTransition(
      matchedSnap.project.name,
      matchedSnap.project.coordinatorSessionID,
      prevStatus,
      patchedThread,
      maps.initializedProjects.has(matchedProjectId),
    );
    maps.lastKnownThreadStatuses.set(patchedThread.id, patchedThread.status);

    const nextSnap: ProjectSnapshot = { project: matchedSnap.project, threads: nextThreads };
    maps.snapshotsByProject.set(matchedProjectId, nextSnap);
    maps.snapshotsBySession.set(nextSnap.project.coordinatorSessionID, nextSnap);
    for (const item of nextThreads) {
      if (item.sessionID) maps.snapshotsBySession.set(item.sessionID, nextSnap);
    }
    recomputeProjectSummaryFromSnapshot(nextSnap);
    updateAppBadge();
    ensureLiveElapsedTicker();
    firePanel();
    fireSidebar();
    return true;
  }

  function getOpenThreadForActiveProject(): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const remembered = maps.selectedThreadByProject.get(routedSnap.project.id);
      return remembered ? (routedSnap.threads.find((t) => t.id === remembered) ?? null) : null;
    }
    return state.selectedThreadId ? findThreadById(state.selectedThreadId) : null;
  }

  function ensureLiveElapsedTicker(): void {
    const activeThread = getOpenThreadForActiveProject();
    if (!activeThread || activeThread.status !== "working") {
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
      state.liveElapsedTick += 1;
      fireTimeline();
      ensureLiveElapsedTicker();
    });
  }

  function getOrCreateThreadDiff(sessionId: string): DiffDocument | null {
    if (!sessionId) return null;
    const existing = diffCache.get(sessionId);
    if (existing) return existing.doc;
    const doc = Diff.Open({ sessionId, source: "git" });
    const conn = doc.Changed.Connect(() => {
      state.diffRevision += 1;
      fireTimeline();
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

  function openProjectSettings(snap: ProjectSnapshot): void {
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
    settingsVerifyCommandEditor.SetText(snap.project.verifyCommand ?? "");
    state.settingsAutoFixCi = Boolean(snap.project.autoFixCi);
    state.settingsAutoEscalateTier = Boolean(snap.project.autoEscalateTier);
    memoryKeyEditor.SetText("");
    memoryContentEditor.SetText("");
    changed.Fire();
    rpc.loadProjectUsage(snap.project.id, true);
    Dialog.Open("project-settings");
  }

  const rpc = createRpcBridge({
    services: { Server, Sessions, Layout, Dialog, Toast, Menu, Links, Models, Workspace, System },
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
    services: {
      Server, Sessions, Tabs, Layout, Dialog, Toast, Menu, Links, Models, App, Notifications, Diff, Workspace, System,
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
    getSettingsProjectId: () => state.settingsProjectId,
    getSettingsPinned: () => state.settingsPinned,
    setSettingsPinned: (value) => { state.settingsPinned = value; changed.Fire(); },
    getSettingsPaused: () => state.settingsPaused,
    setSettingsPaused: (value) => { state.settingsPaused = value; changed.Fire(); },
    getSettingsCrossProject: () => state.settingsCrossProject,
    setSettingsCrossProject: (value) => { state.settingsCrossProject = value; changed.Fire(); },
    isSavingSettings: () => state.savingSettings,
    isAddingMemory: () => state.addingMemory,
    getMemoryBusyKey: () => state.memoryBusyKey,
    getProjectUsageState: (projectID) => maps.usageByProject.get(projectID) ?? emptyProjectUsageState(),
    notifyChanged: () => fireAllUi(),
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
    handleToggleProjectPin: rpc.handleToggleProjectPin,
    handleToggleProjectPause: rpc.handleToggleProjectPause,
    handleDeleteProject: rpc.handleDeleteProject,
    handleDeleteThread: rpc.handleDeleteThread,
    openThreadModelPicker: rpc.openThreadModelPicker,
    handleReplyPermission: rpc.handleReplyPermission,
    handleCleanupIdle: rpc.handleCleanupIdle,
    handleDeleteResolved: rpc.handleDeleteResolved,
    submitThreadReply: rpc.submitThreadReply,
    handleSaveProjectSettings: rpc.handleSaveProjectSettings,
    handleWriteMemory: rpc.handleWriteMemory,
    handleDeleteMemory: rpc.handleDeleteMemory,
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

  function scheduleRpcRefresh(evProjectId?: string): void {
    if (evProjectId) pendingRpcProjectIds.add(evProjectId);
    if (rpcProjectsDebounceTask) rpcProjectsDebounceTask.cancel();
    rpcProjectsDebounceTask = task.delay(RPC_PROJECTS_DEBOUNCE_SEC, () => {
      rpcProjectsDebounceTask = null;
      const bgProjectIds = Array.from(pendingRpcProjectIds);
      pendingRpcProjectIds.clear();
      rpc.refreshAll();
      if (state.missionControlOverview !== null) rpc.loadWorkspaceOverview(true);
      const routedId = Sessions.Routed()?.id;
      const activeProjectId = routedId ? maps.snapshotsBySession.get(routedId)?.project.id : undefined;
      for (const projectId of bgProjectIds) {
        if (projectId !== activeProjectId) rpc.refreshBackgroundProject(projectId);
      }
    });
  }

  // Event wiring
  App.VisibilityChanged.Connect((visible) => { state.windowVisible = visible; });
  Server.Connected.Connect((connected) => { if (connected) rpc.refreshAll(); });

  Server.OnEvent("rpc.projects.", { allServers: true }).Connect((event) => {
    const evProjectId = getString(event.data, "projectID");
    const evThreadId = getString(event.data, "threadID");
    const rawThread = getProp(event.data, "thread");
    if (applyIncrementalThreadPatch(evProjectId, evThreadId, rawThread)) {
      return;
    }
    scheduleRpcRefresh(evProjectId);
  });

  Server.OnEvent("session.text.delta", { allServers: true }).Connect((event) => {
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;
    const data = event.data;
    const part = getProp(data, "part");
    const delta =
      getString(data, "delta") ??
      getString(data, "text") ??
      getString(part, "delta") ??
      getString(part, "text");
    if (!delta) return;
    const existing = maps.timelinesByThread.get(openThread.id) ?? emptyTimelineState();
    maps.timelinesByThread.set(openThread.id, {
      ...existing,
      streamingText: (existing.streamingText ?? "") + delta,
      streamingStartedAt: existing.streamingStartedAt ?? getNumber(data, "startedAt") ?? getNumber(data, "timestamp") ?? Date.now(),
    });
    state.timelineRevision += 1;
    fireTimeline();
  });

  Server.OnEvent("session.step.", { allServers: true }).Connect((event) => {
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;
    const data = event.data;
    const stepObj = getProp(data, "step");
    const toolName =
      getString(data, "tool") ??
      getString(data, "toolName") ??
      getString(data, "label") ??
      getString(data, "title") ??
      getString(stepObj, "label") ??
      getString(stepObj, "tool");
    const eventType = event.type.toLowerCase();
    const isStepEnd =
      eventType.endsWith(".finish") ||
      eventType.endsWith(".finished") ||
      eventType.endsWith(".done") ||
      eventType.endsWith(".completed") ||
      eventType.endsWith(".end") ||
      eventType.endsWith(".stop");
    const existing = maps.timelinesByThread.get(openThread.id) ?? emptyTimelineState();
    const startedAt = existing.streamingStartedAt ?? getNumber(data, "startedAt") ?? getNumber(data, "timestamp") ?? Date.now();
    if (isStepEnd) {
      maps.timelinesByThread.set(openThread.id, { ...existing, activeToolLabel: undefined });
      state.timelineRevision += 1;
      fireTimeline();
      rpc.scheduleLiveTimelineReload(openThread.id);
      return;
    }
    maps.timelinesByThread.set(openThread.id, {
      ...existing,
      activeStep: toolName
        ? { label: toolName, tool: getString(data, "tool") ?? getString(stepObj, "tool"), startedAt }
        : existing.activeStep,
      activeToolLabel: toolName ?? existing.activeToolLabel,
      streamingStartedAt: startedAt,
    });
    state.timelineRevision += 1;
    fireTimeline();
  });

  Server.OnEvent("session.", { allServers: true }).Connect((event) => {
    if (event.type === "session.text.delta" || event.type.startsWith("session.step.")) return;
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;
    rpc.scheduleLiveTimelineReload(openThread.id);
  });

  Models.Changed.Connect(() => { state.modelsCatalogVersion += 1; fireAllUi(); });
  Diff.Changed.Connect(() => { state.diffRevision += 1; fireTimeline(); });
  Sessions.RoutedChanged.Connect((session) => {
    const snap = session?.id ? maps.snapshotsBySession.get(session.id) : undefined;
    state.selectedThreadId = snap ? (maps.selectedThreadByProject.get(snap.project.id) ?? null) : null;
    clearArtifactPreview();
    ensureLiveElapsedTicker();
    rpc.refreshAll(session?.id);
  });

  ctx.Disposing.Connect(() => {
    if (rpcProjectsDebounceTask) { rpcProjectsDebounceTask.cancel(); rpcProjectsDebounceTask = null; }
    rpc.cancelPendingTimeline();
    if (liveElapsedTask) { liveElapsedTask.cancel(); liveElapsedTask = null; }
    for (const entry of diffCache.values()) { entry.conn.Disconnect(); entry.doc.Close(); }
    diffCache.clear();
  });

  // Commands
  ctx.AddCommand({ id: "new", title: "Proyectos: Nuevo proyecto", slash: { name: "new-project" }, run: openNewProjectDialog });
  ctx.AddCommand({
    id: "overview",
    title: "Proyectos: Abrir panel de hilos",
    bind: "mod+shift+p",
    run: () => { Layout.TogglePanel("overview"); rpc.refreshAll(); },
  });
  ctx.AddCommand({
    id: "mission-control",
    title: "Proyectos: Abrir Mission Control",
    bind: "mod+shift+m",
    run: () => { Layout.TogglePanel("mission-control"); rpc.loadWorkspaceOverview(false); },
  });
  ctx.AddCommand({
    id: "settings",
    title: "Proyectos: Ajustes del proyecto",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (!snap) { Toast.Show({ title: "Abre un proyecto para ver sus ajustes" }); return; }
      openProjectSettings(snap);
    },
  });
  ctx.AddCommand({
    id: "new-thread",
    title: "Proyectos: Nuevo hilo manual",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (!snap) { Toast.Show({ title: "Abre un proyecto para lanzar un hilo" }); return; }
      openNewThreadDialog(snap.project.id);
    },
  });
  ctx.AddCommand({
    id: "next-waiting",
    title: "Proyectos: Siguiente hilo esperando respuesta",
    bind: "mod+alt+w",
    editable: true,
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const activeSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      const waitingThreads: ThreadRecord[] = [];
      const seen = new Set<string>();
      const pushWaiting = (snap: ProjectSnapshot): void => {
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you" && !seen.has(thread.id)) {
            seen.add(thread.id);
            waitingThreads.push(thread);
          }
        }
      };
      if (activeSnap) pushWaiting(activeSnap);
      for (const snap of maps.snapshotsByProject.values()) {
        if (!activeSnap || snap.project.id !== activeSnap.project.id) pushWaiting(snap);
      }
      if (waitingThreads.length > 0) {
        const currentOpen = getOpenThreadForActiveProject();
        const currentIdx = currentOpen ? waitingThreads.findIndex((t) => t.id === currentOpen.id) : -1;
        const target = waitingThreads[currentIdx >= 0 ? (currentIdx + 1) % waitingThreads.length : 0];
        if (target) { openThreadInPanel(target); focusReplyEditorDeferred(); return; }
      }
      const projectWithWaiting = state.projects.find((p) => p.waitingCount > 0);
      if (!projectWithWaiting) { Toast.Show({ title: "No hay hilos esperando tu respuesta" }); return; }
      task.spawn(async () => {
        const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID: projectWithWaiting.id });
        if (res.ok) {
          const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
          if (isProjectSnapshot(rawSnap)) {
            storeSnapshot(rawSnap);
            const target = rawSnap.threads.find((t) => t.status === "waiting_on_you");
            if (target) { openThreadInPanel(target); focusReplyEditorDeferred(); return; }
          }
        }
        Toast.Show({ title: "No hay hilos esperando tu respuesta" });
      });
    },
  });
  ctx.AddCommand({
    id: "focus-search",
    title: "Proyectos: Buscar en hilos",
    bind: "mod+alt+f",
    editable: true,
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const activeSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (activeSnap) maps.selectedThreadByProject.delete(activeSnap.project.id);
      state.selectedThreadId = null;
      clearArtifactPreview();
      state.activeTab = "threads";
      Layout.OpenPanel("overview");
      ensureLiveElapsedTicker();
      firePanel();
      task.delay(0.02, () => filterEditor.Focus());
    },
  });
  ctx.AddCommand({
    id: "toggle-subtab",
    title: "Proyectos: Alternar Chat / Cambios en el hilo",
    bind: "mod+alt+c",
    editable: true,
    run: () => {
      if (!getOpenThreadForActiveProject()) {
        Toast.Show({ title: "Abre un hilo para alternar entre Chat y Cambios" });
        return;
      }
      state.threadSubTab = state.threadSubTab === "chat" ? "changes" : "chat";
      Layout.OpenPanel("overview");
      firePanel();
    },
  });
  ctx.AddCommand({
    id: "toggle-density",
    title: "Proyectos: Alternar densidad cómoda / compacta",
    bind: "mod+alt+d",
    editable: true,
    run: () => {
      const next: ListDensity = state.listDensity === "compact" ? "comfortable" : "compact";
      setListDensity(next);
      Toast.Show({ title: next === "compact" ? "Densidad compacta activada" : "Densidad cómoda activada" });
    },
  });

  // Register modular dialogs, menus & slots
  registerProjectDialogsAndMenus(ctx, {
    services: { Server, Sessions, Tabs, Layout, Dialog, Toast },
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
    getAutoFixCi: () => state.settingsAutoFixCi,
    setAutoFixCi: (value) => { state.settingsAutoFixCi = value; changed.Fire(); },
    getAutoEscalateTier: () => state.settingsAutoEscalateTier,
    setAutoEscalateTier: (value) => { state.settingsAutoEscalateTier = value; changed.Fire(); },
    getProjectIcon: () => state.settingsIcon,
    setProjectIcon: (value) => { state.settingsIcon = value; changed.Fire(); },
    getProjectColor: () => state.settingsColor,
    setProjectColor: (value) => { state.settingsColor = value; changed.Fire(); },
  });
  registerSidebarSlot(ctx, app, { onOpenMissionControl: openMissionControl });
  registerProjectHeaderSlot(ctx, app);
  registerMessageFooterSlot(ctx, app);

  // Home screen pinned projects card grid
  ctx.AddSlot({
    id: "projects-home",
    at: "home.main",
    order: 5,
    render: (view) => {
      const sideVer = sidebarSignal.Version();
      const projects = state.projects;
      const pinnedProjects = projects.filter((p) => p.pinned);
      const visibleProjects = pinnedProjects.length > 0 ? pinnedProjects : projects;
      const heading = pinnedProjects.length > 0 ? "Proyectos fijados" : "Proyectos";
      const digest = visibleProjects
        .map(
          (p) =>
            `${p.id}:${p.name}:${p.icon ?? ""}:${p.color ?? ""}:${p.workingCount}:${p.waitingCount}:${p.paused ? 1 : 0}:${p.totalThreads}`,
        )
        .join(",");

      return view.Memo(
        "home-projects",
        `${sideVer}:${digest}`,
        () =>
          ui.col({ w: "full", maxW: 760, px: 16, py: 12, gap: 10 }, [
            ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
              ui.row({ align: "center", gap: 6 }, [
                ui.icon("folder", { size: 13, color: "icon-weak" }),
                ui.text(heading, { size: 12, weight: "semibold", color: "text-muted" }),
              ]),
              ui.button({
                text: "+ Nuevo proyecto",
                size: "small",
                variant: "outline",
                onPress: view.Handler(openNewProjectDialog),
              }),
            ]),
            ...(visibleProjects.length === 0
              ? [
                  ui.frame(
                    {
                      direction: "row",
                      w: "full",
                      px: 14,
                      py: 12,
                      radius: 8,
                      fill: "surface-1",
                      border: "border-weak",
                      borderWidth: 1,
                      align: "center",
                      justify: "between",
                      gap: 10,
                    },
                    [
                      ui.col({ gap: 2, grow: 1, shrink: true, minW: 0 }, [
                        ui.text("Empieza creando un proyecto", {
                          size: 13,
                          weight: "medium",
                          color: "text-strong",
                        }),
                        ui.text(
                          "Coordina hilos en paralelo con memoria compartida, contexto y diffs.",
                          { size: 11, color: "text-weak", wrap: true },
                        ),
                      ]),
                      ui.button({
                        text: "Crear proyecto",
                        icon: "plus",
                        size: "small",
                        variant: "primary",
                        onPress: view.Handler(openNewProjectDialog),
                      }),
                    ],
                  ),
                ]
              : [
                  ui.row(
                    {
                      w: "full",
                      cols: visibleProjects.length === 1 ? 1 : 2,
                      gap: 8,
                      wrap: true,
                    },
                    visibleProjects.map((project) => {
                      const icon = resolveProjectIcon(project.icon);
                      const color = resolveProjectColor(project.color, project.name);
                      return ui.frame(
                        {
                          key: `home-project-${project.id}`,
                          direction: "col",
                          w: "full",
                          px: 12,
                          py: 10,
                          gap: 6,
                          radius: 8,
                          fill: "surface-1",
                          border: "border-weak",
                          borderWidth: 1,
                          hover: "surface-hover",
                          press: "surface-press",
                          cursor: "pointer",
                          help: project.directory || project.name,
                          onPress: view.Handler(() => openProject(project)),
                        },
                        [
                          ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                            ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                              ui.icon(icon, { size: 14, color, shrink: false }),
                              ui.text(project.name, {
                                size: 13,
                                weight: "medium",
                                color: "text-strong",
                                noWrap: true,
                                truncate: true,
                                grow: 1,
                                shrink: true,
                                minW: 0,
                              }),
                            ]),
                            ui.row({ align: "center", gap: 5, shrink: false }, [
                              ...(project.workingCount > 0
                                ? [
                                    ui.row({ align: "center", gap: 3 }, [
                                      ui.loader({ size: 10 }),
                                      ui.text(String(project.workingCount), {
                                        size: 11,
                                        color: "text-muted",
                                        tabular: true,
                                      }),
                                    ]),
                                  ]
                                : []),
                              ...(project.waitingCount > 0
                                ? [
                                    ui.badge({
                                      text: `${project.waitingCount} esperando`,
                                      variant: "warning",
                                    }),
                                  ]
                                : []),
                              ...(project.workingCount === 0 && project.waitingCount === 0
                                ? [
                                    ui.text(
                                      project.paused ? "pausado" : `${project.totalThreads} hilos`,
                                      TEXT_FAINT,
                                    ),
                                  ]
                                : []),
                            ]),
                          ]),
                          ...(project.goal
                            ? [
                                ui.text(project.goal, {
                                  size: 11,
                                  color: "text-weak",
                                  noWrap: true,
                                  truncate: true,
                                }),
                              ]
                            : []),
                        ],
                      );
                    }),
                  ),
                ]),
          ]),
      );
    },
  });

  // Mission Control panel
  ctx.AddPanel({
    id: "mission-control",
    title: "Mission Control",
    description: "Resumen global de proyectos, atención requerida, colas y hilos pospuestos",
    icon: "window-analytics",
    width: 400,
    enabled: true,
    tabTitle: () => {
      void missionControlSignal.Version();
      void sidebarSignal.Version();
      const totalWaiting = state.missionControlOverview
        ? state.missionControlOverview.totalWaiting
        : state.projects.reduce((acc, p) => acc + Math.max(0, p.waitingCount), 0);
      return totalWaiting > 0 ? `Mission Control (${totalWaiting})` : "Mission Control";
    },
    onFocus: () => rpc.loadWorkspaceOverview(state.missionControlOverview !== null),
    render: (view, props) => {
      const mcVer = missionControlSignal.Version();
      const sideVer = sidebarSignal.Version();
      const routedId = Sessions.Routed()?.id ?? props.sessionId;
      const activeProjectId = routedId ? (maps.snapshotsBySession.get(routedId)?.project.id ?? null) : null;
      if (!state.missionControlOverview && !state.missionControlLoading && !state.missionControlError) {
        rpc.loadWorkspaceOverview(false, true);
      }
      return view.Memo(
        "mission-control-panel",
        `${mcVer}:${sideVer}:${state.missionControlRevision}:${state.missionControlLoading}:${state.missionControlError ?? ""}:${activeProjectId ?? ""}`,
        () =>
          renderMissionControlView(
            view,
            {
              overview: state.missionControlOverview,
              loading: state.missionControlLoading,
              error: state.missionControlError,
              activeProjectID: activeProjectId,
            },
            {
              onRefresh: () => rpc.loadWorkspaceOverview(false),
              onNewProject: openNewProjectDialog,
              onOpenAttentionThread: (projectID, thread) => {
                if (maps.snapshotsByProject.has(projectID)) { openThreadInPanel(thread); return; }
                task.spawn(async () => {
                  const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID });
                  if (res.ok) {
                    const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
                    if (isProjectSnapshot(rawSnap)) {
                      storeSnapshot(rawSnap);
                      openThreadInPanel(thread);
                      return;
                    }
                  }
                  Toast.Show({ title: "No se pudo abrir el hilo seleccionado", variant: "error" });
                });
              },
              onOpenProject: openProject,
            },
          ),
      );
    },
  });

  // Right panel: Hilos | Contexto | Programadas + Embedded Thread Detail (Chat | Cambios)
  ctx.AddPanel({
    id: "overview",
    title: "Hilos",
    description: "Hilos paralelos, contexto, diffs y tareas programadas del proyecto",
    icon: "folder",
    first: true,
    width: 390,
    enabled: true,
    tabTitle: (sessionId) => {
      void panelSignal.Version();
      void sidebarSignal.Version();
      const snap = maps.snapshotsBySession.get(sessionId);
      if (!snap) return "Hilos";
      const waiting = snap.threads.filter((t) => t.status === "waiting_on_you").length;
      const working = snap.threads.filter((t) => t.status === "working").length;
      if (waiting > 0) return `Hilos (${waiting})`;
      if (working > 0) return `Hilos · ${working}`;
      return "Hilos";
    },
    render: (view, props) => {
      const panelVer = panelSignal.Version();
      const sideVer = sidebarSignal.Version();
      if (props.sessionId && props.sessionId !== state.lastLoadedSessionId && !state.loading) {
        rpc.refreshAll(props.sessionId);
      }
      const snap = maps.snapshotsBySession.get(props.sessionId);
      const activeSelectedId = snap ? (maps.selectedThreadByProject.get(snap.project.id) ?? null) : null;
      const selectedThread = snap && activeSelectedId ? (snap.threads.find((t) => t.id === activeSelectedId) ?? null) : null;
      const isPreviewOpen = Boolean(
        state.artifactPreview && snap && (!state.artifactPreviewProjectId || state.artifactPreviewProjectId === snap.project.id),
      );
      const isThreadDetailOpen = Boolean(selectedThread && !isPreviewOpen);
      const timelineVer = isThreadDetailOpen ? timelineSignal.Version() : 0;
      const workingTick = isThreadDetailOpen && selectedThread?.status === "working" ? state.liveElapsedTick : 0;
      const filterText = filterEditor.Text();
      const autoState = snap && state.activeTab === "automations" ? maps.automationsByProject.get(snap.project.id) : undefined;
      const autoKey = autoState
        ? `${autoState.loading}:${autoState.loaded}:${autoState.disabled}:${autoState.items.length}:${autoState.error ?? ""}`
        : "";
      const previewKey = state.artifactPreview
        ? `${state.artifactPreviewRevision}:${state.artifactPreview.artifact.id}:${state.artifactPreview.loading}:${state.artifactPreview.missing}:${state.artifactPreview.error ?? ""}`
        : "none";
      const bannerOpts = {
        rpcBlocked: state.rpcBlocked,
        lastError: state.lastError,
        onOpenSettings: () => Layout.OpenSettings(),
        onRetry: () => { state.rpcBlocked = false; rpc.refreshAll(props.sessionId); },
      };

      return view.Memo(
        "overview-panel",
        `${props.sessionId}:${snap?.project.id ?? ""}:${state.activeTab}:${state.threadSubTab}:${activeSelectedId ?? ""}:${state.listDensity}:${state.threadFilterMode}:${state.threadSortMode}:${previewKey}:${filterEditor.Version()}:${isThreadDetailOpen ? replyEditor.Version() : 0}:${panelVer}:${sideVer}:${timelineVer}:${isThreadDetailOpen ? state.timelineRevision : 0}:${state.modelsCatalogVersion}:${isThreadDetailOpen ? state.diffRevision : 0}:${isThreadDetailOpen ? Diff.Mode() : ""}:${workingTick}:${state.projects.length}:${state.loading}:${state.sendingReply}:${state.cleaningMode ?? ""}:${state.settingModelThreadId ?? ""}:${state.deletingThreadId ?? ""}:${state.removingContextId ?? ""}:${state.deletingAutomationId ?? ""}:${state.memoryBusyKey ?? ""}:${autoKey}:${maps.pendingPermissionBusy.size}:${state.rpcBlocked}:${state.lastError ?? ""}`,
        () => {
          if (!snap) {
            return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
              ui.col({ w: "full", shrink: false }, [
                ui.row({ w: "full", px: 12, py: 8, align: "center", justify: "between" }, [
                  ui.text("Proyectos", { size: 13, weight: "semibold", color: "text-strong" }),
                  ui.iconButton({
                    icon: "refresh", size: "small", variant: "ghost", label: "Refrescar",
                    help: "Refrescar lista de proyectos", disabled: state.loading,
                    onPress: view.Handler(() => rpc.refreshAll(props.sessionId)),
                  }),
                ]),
                ui.divider(),
              ]),
              ui.col({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 12, gap: 10 }, [
                renderConnectionBanner(view, bannerOpts),
                ui.text(
                  state.projects.length > 0 ? "Selecciona un proyecto o crea uno nuevo:" : "Esta sesión no pertenece a un proyecto todavía.",
                  { size: 12, color: "text-weak", wrap: true },
                ),
                ...state.projects.map((project) =>
                  ui.row(
                    {
                      key: project.id, w: "full", px: 8, py: 7, radius: 6,
                      align: "center", justify: "between", gap: 8,
                      hover: "surface-hover", cursor: "pointer",
                      onPress: view.Handler(() => openProject(project)),
                    },
                    [
                      ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                        ui.icon("folder", { size: 13, color: "icon-weak" }),
                        ui.text(project.name, { size: 12, weight: "medium", color: "text-strong", noWrap: true, truncate: true }),
                      ]),
                      ui.text(`${project.totalThreads} hilos`, TEXT_FAINT),
                    ],
                  ),
                ),
                ui.box({ pt: 4 }, [
                  ui.button({ text: "Nuevo proyecto", icon: "plus", variant: "outline", size: "small", onPress: view.Handler(openNewProjectDialog) }),
                ]),
              ]),
            ]);
          }

          if (state.artifactPreview && (!state.artifactPreviewProjectId || state.artifactPreviewProjectId === snap.project.id)) {
            const currentPreview = state.artifactPreview;
            return renderArtifactPreview(view, currentPreview, {
              onBack: () => { clearArtifactPreview(); state.artifactPreviewRevision += 1; firePanel(); },
              onCopy: (content) => { System.CopyText(content); Toast.Show({ title: "Contenido copiado al portapapeles", variant: "success" }); },
              onOpenFile: (art) => {
                if (art.path) {
                  rpc.handleOpenContextTarget(art.path, "file", snap.project.directory, state.artifactPreviewSessionId || props.sessionId);
                } else if (currentPreview.content) {
                  System.CopyText(currentPreview.content);
                  Toast.Show({ title: "Contenido copiado al portapapeles", variant: "success" });
                }
              },
            });
          }

          if (selectedThread) {
            return renderThreadDetail(view, app, snap, selectedThread, props.sessionId, threadViewCallbacks);
          }

          const idleCount = snap.threads.filter((t) => t.status === "idle").length;
          const resolvedCount = snap.threads.filter((t) => t.status === "resolved").length;
          const activeCount = snap.threads.filter((t) => t.status !== "resolved").length;
          const threadsLabel = activeCount > 0 ? `Hilos (${activeCount})` : `Hilos (${snap.threads.length})`;

          return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
            ui.col({ w: "full", shrink: false }, [
              ui.row({ w: "full", px: 10, pt: 4, pb: 0, align: "center", justify: "between", gap: 4 }, [
                ui.tabs({
                  value: state.activeTab,
                  variant: "underline",
                  size: "small",
                  items: [
                    { id: "threads", label: threadsLabel },
                    { id: "context", label: "Contexto" },
                    { id: "automations", label: "Programadas" },
                  ],
                  onChange: view.Handler((ev) => {
                    const nextTab: PanelTab = ev.value === "context" ? "context" : ev.value === "automations" ? "automations" : "threads";
                    state.activeTab = nextTab;
                    if (nextTab === "automations") rpc.loadAutomations(snap.project.id);
                    firePanel();
                  }),
                }),
                ui.row({ align: "center", gap: 1, pb: 4, shrink: false }, [
                  ui.iconButton({
                    icon: "plus", size: "small", variant: "ghost", label: "Nuevo hilo", help: "Lanzar nuevo hilo manual",
                    onPress: view.Handler(() => openNewThreadDialog(snap.project.id)),
                  }),
                  ui.iconButton({
                    icon: "refresh", size: "small", variant: "ghost", label: "Refrescar", help: "Refrescar proyecto", disabled: state.loading,
                    onPress: view.Handler(() => {
                      rpc.refreshAll(props.sessionId);
                      if (state.activeTab === "automations") rpc.loadAutomations(snap.project.id, true);
                    }),
                  }),
                  ui.iconButton({
                    icon: "settings-gear", size: "small", variant: "ghost", label: "Ajustes", help: "Ajustes del proyecto",
                    onPress: view.Handler(() => openProjectSettings(snap)),
                  }),
                  ui.iconButton({
                    key: "panel-more-menu", icon: "outline-dots", size: "small", variant: "ghost",
                    label: "Más acciones", help: "Acciones del proyecto", menuTrigger: true,
                    onPress: view.Handler(async () => {
                      const picked = await Menu.OpenAsync({
                        anchorKey: "panel-more-menu", side: "bottom", align: "end", label: "Acciones del proyecto",
                        items: [
                          { id: "new-thread", title: "Nuevo hilo manual", icon: "plus" },
                          { id: "settings", title: "Ajustes del proyecto", icon: "settings-gear" },
                          { id: "refresh", title: "Refrescar", icon: "refresh" },
                          { id: "toggle-density", title: state.listDensity === "compact" ? "Densidad: Cómoda" : "Densidad: Compacta", icon: "bullet-list" },
                          { kind: "separator" },
                          { id: "cleanup-idle", title: idleCount > 0 ? `Limpiar inactivos (${idleCount})` : "Limpiar inactivos", icon: "archive", enabled: idleCount > 0 && state.cleaningMode === null },
                          { id: "delete-resolved", title: resolvedCount > 0 ? `Borrar resueltos (${resolvedCount})` : "Borrar resueltos", icon: "trash", danger: true, enabled: resolvedCount > 0 && state.cleaningMode === null },
                        ],
                      });
                      if (picked === "new-thread") openNewThreadDialog(snap.project.id);
                      else if (picked === "settings") openProjectSettings(snap);
                      else if (picked === "refresh") rpc.refreshAll(props.sessionId);
                      else if (picked === "toggle-density") setListDensity(state.listDensity === "compact" ? "comfortable" : "compact");
                      else if (picked === "cleanup-idle") rpc.handleCleanupIdle(snap.project.id, props.sessionId);
                      else if (picked === "delete-resolved") rpc.handleDeleteResolved(snap.project.id, resolvedCount, props.sessionId);
                    }),
                  }),
                ]),
              ]),
              ui.divider(),
              ...(state.activeTab === "threads"
                ? [
                    ui.box({ w: "full", px: 10, pt: 8, pb: 4 }, [
                      ui.field({ key: "filter-threads", editor: filterEditor, placeholder: "Buscar hilos...", icon: "magnifying-glass", clearable: filterText.length > 0 }),
                    ]),
                  ]
                : []),
            ]),
            ui.col(
              { key: `panel-scroll-${state.activeTab}`, w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, px: 10, py: 8, gap: 10 },
              [
                renderConnectionBanner(view, bannerOpts),
                ...(state.activeTab === "threads"
                  ? renderThreadsList(view, app, snap, filterText, props.sessionId, threadViewCallbacks)
                  : state.activeTab === "context"
                    ? renderContextTab(view, app, snap, props.sessionId, contextViewCallbacks)
                    : renderAutomationsTab(view, app, snap)),
              ],
            ),
          ]);
        },
      );
    },
  });

  task.spawn(loadUiPrefs);
  rpc.refreshAll();
});
