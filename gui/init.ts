import plugin from "@opencode/plugin";
import { registerContextDialogs, type ContextViewCallbacks } from "./context-view";
import { registerProjectDialogsAndMenus } from "./dialogs";
import { registerInitCommands } from "./init-commands";
import { registerInitEvents } from "./init-events";
import { registerInitSlots } from "./init-slots";
import { registerMessageFooterSlot } from "./footer";
import { emptyAutomationsState, emptyProjectUsageState, parseModelTiers } from "./format";
import { formatModelRef, getString } from "./parsers-common";
import { mergeThreadFromPayload, parseThreadRecord } from "./parsers-threads";
import { normalizeNotificationSetting, shouldNotifyThreadTransition } from "./notifications";
import { createRpcBridge, type GuiMaps, type GuiMutableState } from "./rpc-bridge";
import { registerProjectSettingsDialog } from "./settings";
import { registerProjectHeaderSlot, registerSidebarSlot } from "./sidebar";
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
    settingsExternalAccess: false,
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
  const lastCoordinatorNotifyAtBySession = new Map<string, number>();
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
      for (const project of state.projects) {
        if (project.notifications === "off") continue;
        totalWaiting += Math.max(0, project.waitingCount);
      }
    } else {
      for (const snap of maps.snapshotsByProject.values()) {
        if (snap.project.notifications === "off") continue;
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you") totalWaiting += 1;
        }
      }
    }
    App.SetBadge(totalWaiting > 0 ? totalWaiting : 0);
  }

  function maybeNotifyCoordinatorPublished(sessionId: string): void {
    const snap = maps.snapshotsBySession.get(sessionId);
    if (!snap || snap.project.coordinatorSessionID !== sessionId) return;
    if (snap.project.archived === true) return;
    const level = normalizeNotificationSetting(snap.project.notifications);
    if (level === "off" || state.windowVisible) return;
    const now = Date.now();
    const last = lastCoordinatorNotifyAtBySession.get(sessionId) ?? 0;
    if (now - last < 30000) return;
    lastCoordinatorNotifyAtBySession.set(sessionId, now);
    Notifications.Notify({
      id: `coordinator-${sessionId}-${now}`,
      title: `${snap.project.name}: Coordinador`,
      body: "El Coordinador ha publicado una actualización.",
      sessionId,
      variant: "default",
      sound: true,
      onClick: () => {
        Tabs.Open({ sessionId, focus: true });
        Layout.OpenPanel("overview");
      },
    });
  }

  function maybeNotifyThreadTransition(
    projectName: string,
    coordinatorSessionID: string,
    prevStatus: ThreadStatus | undefined,
    thread: ThreadRecord,
    projectInitialized: boolean,
    notificationSetting: ProjectNotificationSetting | undefined,
  ): void {
    if (!projectInitialized) return;
    const becameWaiting = thread.status === "waiting_on_you" && prevStatus !== "waiting_on_you";
    const finishedAfterWorking =
      prevStatus === "working" &&
      (thread.status === "ready_for_review" || thread.status === "idle" || thread.status === "resolved");
    if (!shouldNotifyThreadTransition(notificationSetting, becameWaiting, finishedAfterWorking)) return;
    if (state.windowVisible) return;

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
    const projectArchived = snapshot.project.archived === true;
    for (const thread of snapshot.threads) {
      if (!projectArchived) {
        maybeNotifyThreadTransition(
          snapshot.project.name,
          snapshot.project.coordinatorSessionID,
          maps.lastKnownThreadStatuses.get(thread.id),
          thread,
          projectInitialized,
          snapshot.project.notifications,
        );
      }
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
        snap.project.notifications,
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
      matchedSnap.project.notifications,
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
    state.settingsExternalAccess = Boolean(snap.project.allowExternalAccess);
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

  const rpc = createRpcBridge({
    services: { Server, Sessions, Tabs, Layout, Dialog, Toast, Menu, Links, Models, Workspace, System },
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
    getSettingsExternalAccess: () => state.settingsExternalAccess,
    setSettingsExternalAccess: (value) => { state.settingsExternalAccess = value; changed.Fire(); },
    getSettingsAutoContinueAfterLimit: () => state.settingsAutoContinueAfterLimit,
    setSettingsAutoContinueAfterLimit: (value) => { state.settingsAutoContinueAfterLimit = value; changed.Fire(); },
    getSettingsNotifications: () => state.settingsNotifications,
    setSettingsNotifications: (value) => { state.settingsNotifications = value; changed.Fire(); },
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

  const initEvents = registerInitEvents({
    App,
    Server,
    Sessions,
    state,
    maps,
    refreshAll: rpc.refreshAll,
    loadWorkspaceOverview: rpc.loadWorkspaceOverview,
    refreshBackgroundProject: rpc.refreshBackgroundProject,
    scheduleLiveTimelineReload: rpc.scheduleLiveTimelineReload,
    applyIncrementalThreadPatch,
    getOpenThreadForActiveProject,
    fireTimeline,
    onSessionEvent: (sessionId, eventType) => {
      if (eventType === "session.idle" || eventType === "session.execution.succeeded") {
        maybeNotifyCoordinatorPublished(sessionId);
      }
    },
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
    initEvents.cancelPendingRefresh();
    rpc.cancelPendingTimeline();
    if (liveElapsedTask) { liveElapsedTask.cancel(); liveElapsedTask = null; }
    for (const entry of diffCache.values()) { entry.conn.Disconnect(); entry.doc.Close(); }
    diffCache.clear();
  });

  registerInitCommands(ctx, {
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
    getAutoContinueAfterLimit: () => state.settingsAutoContinueAfterLimit,
    setAutoContinueAfterLimit: (value) => { state.settingsAutoContinueAfterLimit = value; changed.Fire(); },
    getNotifications: () => state.settingsNotifications,
    setNotifications: (value) => { state.settingsNotifications = value; changed.Fire(); },
    getProjectIcon: () => state.settingsIcon,
    setProjectIcon: (value) => { state.settingsIcon = value; changed.Fire(); },
    getProjectColor: () => state.settingsColor,
    setProjectColor: (value) => { state.settingsColor = value; changed.Fire(); },
  });
  registerSidebarSlot(ctx, app, { onOpenMissionControl: openMissionControl });
  registerProjectHeaderSlot(ctx, app);
  registerMessageFooterSlot(ctx, app);

  registerInitSlots(ctx, {
    state,
    maps,
    sidebarSignal,
    panelSignal,
    timelineSignal,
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
});
